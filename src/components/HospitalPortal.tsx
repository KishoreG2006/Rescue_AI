import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, BedDouble, CheckCircle2, FileText, HeartPulse, RefreshCw } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type {
  Ambulance,
  Hospital,
  HospitalIncomingCase,
  Incident,
  SafeRouteAssignment,
  TraumaHandoverResult,
} from '../types';
import { RouteMapPanel } from './RouteMapPanel';

interface Props {
  token: string;
  userHospitalId: string | null;
  canRegisterHospital?: boolean;
  hospitals: Hospital[];
  ambulances?: Ambulance[];
  incidents?: Incident[];
  assignments?: SafeRouteAssignment[];
  onRefresh: () => void;
}

export function HospitalPortal({
  token,
  userHospitalId,
  canRegisterHospital = false,
  hospitals,
  ambulances = [],
  incidents = [],
  assignments = [],
  onRefresh,
}: Props) {
  const [selectedHospId, setSelectedHospId] = useState(
    userHospitalId || hospitals[0]?.hospital_id || '',
  );
  const [incoming, setIncoming] = useState<HospitalIncomingCase[]>([]);
  const [rejectReason, setRejectReason] = useState('');
  const [generatedSbar, setGeneratedSbar] = useState<Record<string, TraumaHandoverResult>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // First-run hospital creation form when database is fresh
  const [newHospName, setNewHospName] = useState('');
  const [newHospAddress, setNewHospAddress] = useState('');
  const [newHospZone, setNewHospZone] = useState('');
  const [newHospPhone, setNewHospPhone] = useState('');
  const [newHospLat, setNewHospLat] = useState('');
  const [newHospLon, setNewHospLon] = useState('');
  const [creatingHosp, setCreatingHosp] = useState(false);

  const activeHospital = hospitals.find((h) => h.hospital_id === selectedHospId) || hospitals[0];

  const [readiness, setReadiness] = useState<'READY' | 'LIMITED' | 'DIVERT'>(
    activeHospital?.readiness || 'READY',
  );
  const [edStatus, setEdStatus] = useState<'OPEN' | 'BUSY' | 'DIVERT'>(
    activeHospital?.ed_status || 'OPEN',
  );
  const [availBeds, setAvailBeds] = useState(activeHospital?.available_beds || 0);
  const [icuBeds, setIcuBeds] = useState(activeHospital?.icu_available || 0);
  const [traumaBays, setTraumaBays] = useState(activeHospital?.trauma_bays_available || 0);
  const [ventilators, setVentilators] = useState(activeHospital?.ventilators_available || 0);
  const [oxygenAvail, setOxygenAvail] = useState(activeHospital?.oxygen_available ?? true);
  const [otAvail, setOtAvail] = useState(activeHospital?.ot_available ?? true);
  const [bloodBankAvail, setBloodBankAvail] = useState(activeHospital?.blood_bank_available ?? true);

  useEffect(() => {
    if (userHospitalId) {
      setSelectedHospId(userHospitalId);
    } else if (hospitals.length > 0 && !hospitals.some((h) => h.hospital_id === selectedHospId)) {
      setSelectedHospId(hospitals[0].hospital_id);
    } else if (hospitals.length === 0) {
      setSelectedHospId('');
    }
  }, [userHospitalId, hospitals, selectedHospId]);

  useEffect(() => {
    if (activeHospital) {
      setReadiness(activeHospital.readiness);
      setEdStatus(activeHospital.ed_status);
      setAvailBeds(activeHospital.available_beds);
      setIcuBeds(activeHospital.icu_available);
      setTraumaBays(activeHospital.trauma_bays_available);
      setVentilators(activeHospital.ventilators_available);
      setOxygenAvail(activeHospital.oxygen_available);
      setOtAvail(activeHospital.ot_available);
      setBloodBankAvail(activeHospital.blood_bank_available);
    }
  }, [activeHospital]);

  const loadIncoming = useCallback(async () => {
    if (!token || !selectedHospId) {
      setIncoming([]);
      return;
    }
    try {
      setError(null);
      const res = await apiRequest<{ incoming: HospitalIncomingCase[] }>(
        `/api/hospitals/${selectedHospId}/incoming`,
        { token },
      );
      setIncoming(res.incoming);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load hospital queue.');
    }
  }, [token, selectedHospId]);

  useEffect(() => {
    loadIncoming();
  }, [loadIncoming]);

  const handleCreateFirstHospital = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newHospName.trim() || !newHospAddress.trim()) return;
    setCreatingHosp(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ hospital: Hospital }>('/api/hospitals', {
        method: 'POST',
        token,
        body: {
          name: newHospName.trim(),
          address: newHospAddress.trim(),
          zone: newHospZone.trim() || undefined,
          contact_phone: newHospPhone.trim() || undefined,
          latitude: newHospLat.trim() ? Number(newHospLat) : 0,
          longitude: newHospLon.trim() ? Number(newHospLon) : 0,
        },
      });
      setNewHospName('');
      setNewHospAddress('');
      setNewHospZone('');
      setNewHospPhone('');
      setSelectedHospId(res.hospital.hospital_id);
      setMessage(`Registered ${res.hospital.name} (${res.hospital.hospital_id}).`);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Hospital registration failed.');
    } finally {
      setCreatingHosp(false);
    }
  };

  const handleCaptureHospGps = () => {
    if (!navigator.geolocation) {
      setError('Browser geolocation unavailable.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setNewHospLat(pos.coords.latitude.toFixed(5));
        setNewHospLon(pos.coords.longitude.toFixed(5));
      },
      () => setError('Location permission denied.'),
    );
  };

  const handleSaveCapacity = async () => {
    setMessage(null);
    setError(null);
    try {
      await apiRequest(`/api/hospitals/${selectedHospId}/capacity`, {
        method: 'PATCH',
        token,
        body: {
          readiness,
          ed_status: edStatus,
          available_beds: availBeds,
          icu_available: icuBeds,
          trauma_bays_available: traumaBays,
          ventilators_available: ventilators,
          oxygen_available: oxygenAvail,
          ot_available: otAvail,
          blood_bank_available: bloodBankAvail,
        },
      });
      setMessage(`Updated facility, equipment, and ED readiness for ${selectedHospId}.`);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Capacity update failed.');
    }
  };

  const handleRespond = async (
    incidentId: string,
    responseStatus: 'ACKNOWLEDGED' | 'ACCEPTED' | 'REJECTED',
  ) => {
    setMessage(null);
    setError(null);
    try {
      await apiRequest(`/api/hospitals/${selectedHospId}/incidents/${incidentId}/respond`, {
        method: 'POST',
        token,
        body: {
          response_status: responseStatus,
          rejection_reason: responseStatus === 'REJECTED' ? rejectReason : undefined,
        },
      });
      setMessage(`Recorded ${responseStatus} for ${incidentId}.`);
      await loadIncoming();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Hospital response failed.');
    }
  };

  const handlePrepareSbar = async (incidentId: string) => {
    try {
      const res = await apiRequest<TraumaHandoverResult>('/api/ai/trauma-handover', {
        method: 'POST',
        token,
        body: { incident_id: incidentId },
      });
      setGeneratedSbar((prev) => ({ ...prev, [incidentId]: res }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'SBAR generation failed.');
    }
  };

  const handleAckHandover = async (incidentId: string) => {
    const sbar = generatedSbar[incidentId]?.sbar_summary || {
      situation: `Handover acknowledged for ${incidentId}`,
      background: 'Clinician reviewed incoming EMS details.',
      assessment: 'Patient transferred to ED intake.',
      recommendation: 'Proceed with trauma bay stabilization.',
    };
    try {
      await apiRequest(`/api/hospitals/${selectedHospId}/incidents/${incidentId}/handover-ack`, {
        method: 'POST',
        token,
        body: { sbar_summary: sbar },
      });
      setMessage(`Clinician acknowledged SBAR handover; incident ${incidentId} resolved.`);
      await loadIncoming();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Handover acknowledgement failed.');
    }
  };

  const activeIncoming = incoming.filter((c) => c.incident.status !== 'RESOLVED');
  const historicalRecords = incoming.filter((c) => c.incident.status === 'RESOLVED');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div className="flex items-center gap-3">
          <label className="text-xs font-medium text-slate-600">Hospital Facility</label>
          <select
            value={selectedHospId}
            disabled={Boolean(userHospitalId) || hospitals.length === 0}
            onChange={(e) => setSelectedHospId(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-900 disabled:bg-slate-100"
          >
            {hospitals.length === 0 ? (
              <option value="">No hospitals registered</option>
            ) : (
              hospitals.map((h) => (
                <option key={h.hospital_id} value={h.hospital_id}>
                  {h.hospital_id} — {h.name} ({h.readiness})
                </option>
              ))
            )}
          </select>
        </div>

        <button
          type="button"
          onClick={loadIncoming}
          disabled={!selectedHospId}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Sync Incoming Cases
        </button>
      </div>

      {message && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-900">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          <span>{message}</span>
        </div>
      )}
      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-900">
          <AlertTriangle className="h-4 w-4 text-red-600" />
          <span>{error}</span>
        </div>
      )}

      {hospitals.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-6">
          <h2 className="text-base font-semibold text-slate-900">No Hospital Facilities Registered Yet</h2>
          <p className="mt-1 text-sm text-slate-600">
            This is a fresh workspace. Register your first hospital facility or sign up with a Hospital Clinician account to manage TraumaReady capacity and incoming handovers.
          </p>
          {canRegisterHospital && (
            <form onSubmit={handleCreateFirstHospital} className="mt-5 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
              <input
                type="text"
                required
                placeholder="Hospital Name"
                value={newHospName}
                onChange={(e) => setNewHospName(e.target.value)}
                className="rounded-lg border border-slate-200 px-3 py-2"
              />
              <input
                type="text"
                required
                placeholder="Street Address"
                value={newHospAddress}
                onChange={(e) => setNewHospAddress(e.target.value)}
                className="rounded-lg border border-slate-200 px-3 py-2"
              />
              <input
                type="text"
                placeholder="Zone / District"
                value={newHospZone}
                onChange={(e) => setNewHospZone(e.target.value)}
                className="rounded-lg border border-slate-200 px-3 py-2"
              />
              <input
                type="text"
                placeholder="Emergency Desk Phone"
                value={newHospPhone}
                onChange={(e) => setNewHospPhone(e.target.value)}
                className="rounded-lg border border-slate-200 px-3 py-2 font-mono"
              />
              <div className="flex gap-2">
                <input
                  type="number"
                  step="0.0001"
                  placeholder="Latitude"
                  value={newHospLat}
                  onChange={(e) => setNewHospLat(e.target.value)}
                  className="w-1/2 rounded-lg border border-slate-200 px-2.5 py-2 font-mono"
                />
                <input
                  type="number"
                  step="0.0001"
                  placeholder="Longitude"
                  value={newHospLon}
                  onChange={(e) => setNewHospLon(e.target.value)}
                  className="w-1/2 rounded-lg border border-slate-200 px-2.5 py-2 font-mono"
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleCaptureHospGps}
                  className="rounded-lg border border-slate-200 px-3 py-2 font-medium text-slate-700 hover:bg-slate-50"
                >
                  Use GPS
                </button>
                <button
                  type="submit"
                  disabled={creatingHosp}
                  className="flex-1 rounded-lg bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {creatingHosp ? 'Registering...' : 'Register Hospital'}
                </button>
              </div>
            </form>
          )}
        </div>
      ) : (
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Readiness, Equipment & Bed Capacity */}
        <div className="rounded-lg border border-slate-200 bg-white p-6 lg:col-span-4">
          <div className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <BedDouble className="h-4 w-4 text-emerald-700" />
            TraumaReady Facilities &amp; Equipment
          </div>
          {activeHospital && (
            <div className="mt-1 text-xs text-slate-500">
              <div>{activeHospital.address} · {activeHospital.contact_phone}</div>
              <div>{activeHospital.trauma_level} · {activeHospital.specialties}</div>
            </div>
          )}

          <div className="mt-4 space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="font-medium text-slate-700">Operating Status</label>
                <select
                  value={readiness}
                  onChange={(e) => setReadiness(e.target.value as typeof readiness)}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2"
                >
                  <option value="READY">READY</option>
                  <option value="LIMITED">LIMITED</option>
                  <option value="DIVERT">DIVERT</option>
                </select>
              </div>
              <div>
                <label className="font-medium text-slate-700">ED Availability</label>
                <select
                  value={edStatus}
                  onChange={(e) => setEdStatus(e.target.value as typeof edStatus)}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2"
                >
                  <option value="OPEN">OPEN</option>
                  <option value="BUSY">BUSY</option>
                  <option value="DIVERT">DIVERT</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-slate-600">Ward Beds</label>
                <input
                  type="number"
                  value={availBeds}
                  onChange={(e) => setAvailBeds(Number(e.target.value))}
                  className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="text-slate-600">ICU Available</label>
                <input
                  type="number"
                  value={icuBeds}
                  onChange={(e) => setIcuBeds(Number(e.target.value))}
                  className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="text-slate-600">Trauma Bays</label>
                <input
                  type="number"
                  value={traumaBays}
                  onChange={(e) => setTraumaBays(Number(e.target.value))}
                  className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="text-slate-600">Ventilators</label>
                <input
                  type="number"
                  value={ventilators}
                  onChange={(e) => setVentilators(Number(e.target.value))}
                  className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 font-mono tabular-nums"
                />
              </div>
            </div>

            <div className="space-y-1.5 rounded-md border border-slate-200 bg-slate-50 p-2.5">
              <label className="flex items-center gap-2 text-slate-700">
                <input type="checkbox" checked={oxygenAvail} onChange={(e) => setOxygenAvail(e.target.checked)} />
                Central Oxygen Supply Available
              </label>
              <label className="flex items-center gap-2 text-slate-700">
                <input type="checkbox" checked={otAvail} onChange={(e) => setOtAvail(e.target.checked)} />
                Emergency Operation Theatre (OT) Ready
              </label>
              <label className="flex items-center gap-2 text-slate-700">
                <input type="checkbox" checked={bloodBankAvail} onChange={(e) => setBloodBankAvail(e.target.checked)} />
                Blood Bank Stocked
              </label>
            </div>

            <button
              type="button"
              onClick={handleSaveCapacity}
              className="mt-2 w-full rounded-lg bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800"
            >
              Update Equipment &amp; Readiness
            </button>
          </div>
        </div>

        {/* Incoming Patients, Live Map & Historical Records */}
        <div className="space-y-6 lg:col-span-8">
          <RouteMapPanel
            ambulances={ambulances}
            hospitals={activeHospital ? [activeHospital] : hospitals}
            incidents={Array.from(
              new globalThis.Map(
                [
                  ...activeIncoming.map((c) => c.incident),
                  ...incidents.filter((i) => i.assigned_hospital_id === selectedHospId),
                ].map((inc) => [inc.incident_id, inc]),
              ).values(),
            )}
            assignments={assignments}
          />

          <div className="rounded-lg border border-slate-200 bg-white p-6">
            <h2 className="text-base font-semibold text-slate-900">Incoming Ambulance Cases &amp; SBAR Handover</h2>

            {activeIncoming.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">
                No active incoming emergencies currently routed to {selectedHospId}.
              </p>
            ) : (
              <div className="mt-4 space-y-4">
                {activeIncoming.map((item) => {
                  const inc = item.incident;
                  const sbar = generatedSbar[inc.incident_id]?.sbar_summary || item.handover_sbar;
                  return (
                    <div key={inc.incident_id} className="rounded-lg border border-slate-200 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-mono text-sm font-semibold text-slate-900">
                            {inc.incident_id}
                          </span>
                          <span className="text-xs text-slate-500">
                            {' '}· {inc.priority} · Unit {inc.assigned_ambulance_id || 'Unassigned'} · Response{' '}
                            <strong>{item.response_status}</strong>
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleRespond(inc.incident_id, 'ACCEPTED')}
                            className="rounded-md bg-emerald-600 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-700"
                          >
                            Confirm Readiness &amp; Accept
                          </button>
                          <button
                            type="button"
                            onClick={() => handlePrepareSbar(inc.incident_id)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            <FileText className="h-3.5 w-3.5" /> Prepare SBAR
                          </button>
                          <button
                            type="button"
                            onClick={() => handleAckHandover(inc.incident_id)}
                            className="rounded-md bg-slate-900 px-3 py-1 text-xs font-medium text-white hover:bg-slate-800"
                          >
                            Acknowledge Arrival &amp; Resolve
                          </button>
                        </div>
                      </div>

                      <p className="mt-2 text-xs text-slate-600">{inc.notes}</p>

                      {inc.victim_snapshot && (
                        <div className="mt-2.5 rounded-md border border-slate-200 bg-slate-50 p-2.5 text-xs">
                          <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                            <HeartPulse className="h-3.5 w-3.5 text-red-600" />
                            Patient Medical Summary: {inc.victim_snapshot.full_name} ({inc.victim_snapshot.blood_group})
                          </div>
                          <div className="mt-1 text-slate-600">
                            Allergies: {inc.victim_snapshot.allergies} · Conditions: {inc.victim_snapshot.conditions} · Meds: {inc.victim_snapshot.medications}
                          </div>
                        </div>
                      )}

                      {item.first_aid_reports && item.first_aid_reports.length > 0 && (
                        <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-950">
                          <strong>Pre-Arrival FirstAid Condition:</strong>{' '}
                          {item.first_aid_reports[0].structured_summary.concise_condition}
                        </div>
                      )}

                      {sbar && (
                        <div className="mt-3 rounded-md bg-slate-50 p-3 text-xs text-slate-700">
                          <div><strong>Situation:</strong> {sbar.situation}</div>
                          <div><strong>Background:</strong> {sbar.background}</div>
                          <div><strong>Assessment:</strong> {sbar.assessment}</div>
                          <div><strong>Recommendation:</strong> {sbar.recommendation}</div>
                        </div>
                      )}

                      {item.response_status !== 'ARRIVED' && item.response_status !== 'REJECTED' && (
                        <div className="mt-3 flex items-center gap-2 border-t border-slate-100 pt-2">
                          <input
                            type="text"
                            placeholder="Optional diversion or rejection reason"
                            value={rejectReason}
                            onChange={(e) => setRejectReason(e.target.value)}
                            className="flex-1 rounded border border-slate-200 px-2.5 py-1 text-xs"
                          />
                          <button
                            type="button"
                            onClick={() => handleRespond(inc.incident_id, 'REJECTED')}
                            className="rounded border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-100"
                          >
                            Reject &amp; Reroute
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-6">
            <h3 className="text-sm font-semibold text-slate-900">Historical Completed Cases</h3>
            {historicalRecords.length === 0 ? (
              <p className="mt-2 text-xs text-slate-500">No completed hospital intake records yet.</p>
            ) : (
              <div className="mt-3 space-y-2 text-xs">
                {historicalRecords.map((h) => (
                  <div key={h.incident.incident_id} className="flex justify-between border-b border-slate-100 py-2">
                    <span className="font-mono font-semibold text-slate-800">{h.incident.incident_id}</span>
                    <span className="text-slate-600">
                      Unit {h.incident.assigned_ambulance_id || '—'} · Acknowledged {h.handover_acknowledged_at?.slice(0, 19) || 'Yes'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
      )}
    </div>
  );
}
