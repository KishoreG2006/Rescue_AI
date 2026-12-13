import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  HeartPulse,
  MapPin,
  Navigation,
  RefreshCw,
  Truck,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type {
  Ambulance,
  FirstAidReportRecord,
  Hospital,
  HospitalRecommendation,
  Incident,
  OrchestrationWorkflow,
  SafeRouteAssignment,
} from '../types';
import { RouteMapPanel } from './RouteMapPanel';

interface Props {
  token: string;
  userAmbulanceId: string | null;
  canRegisterAmbulance?: boolean;
  ambulances: Ambulance[];
  onRefresh: () => void;
}

const DRIVER_STEPS = [
  { action: 'ACCEPTED', label: '1. ACCEPTED' },
  { action: 'EN_ROUTE', label: '2. EN_ROUTE' },
  { action: 'ARRIVED', label: '3. ARRIVED' },
  { action: 'PATIENT_PICKED_UP', label: '4. PATIENT_PICKED_UP' },
  { action: 'COMPLETED', label: '5. COMPLETED (At Hospital)' },
];

export function DriverPortal({ token, userAmbulanceId, canRegisterAmbulance = false, ambulances, onRefresh }: Props) {
  const [selectedUnit, setSelectedUnit] = useState<string>(
    userAmbulanceId || ambulances[0]?.ambulance_id || '',
  );
  const [data, setData] = useState<{
    ambulance: Ambulance;
    incident: Incident | null;
    assignment: SafeRouteAssignment | null;
    hospital: Hospital | null;
    orchestration: OrchestrationWorkflow | null;
    first_aid_reports: FirstAidReportRecord[];
  } | null>(null);
  const [recommendations, setRecommendations] = useState<HospitalRecommendation[]>([]);
  const [recLimitNote, setRecLimitNote] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [newCallsign, setNewCallsign] = useState('');
  const [newRegNo, setNewRegNo] = useState('');
  const [newUnitType, setNewUnitType] = useState('ALS');
  const [newDriverName, setNewDriverName] = useState('');
  const [newAmbLat, setNewAmbLat] = useState('');
  const [newAmbLon, setNewAmbLon] = useState('');
  const [creatingAmb, setCreatingAmb] = useState(false);

  useEffect(() => {
    if (userAmbulanceId) {
      setSelectedUnit(userAmbulanceId);
    } else if (ambulances.length > 0 && !ambulances.some((a) => a.ambulance_id === selectedUnit)) {
      setSelectedUnit(ambulances[0].ambulance_id);
    } else if (ambulances.length === 0) {
      setSelectedUnit('');
    }
  }, [userAmbulanceId, ambulances, selectedUnit]);

  const loadAssignment = useCallback(async () => {
    if (!token || !selectedUnit) {
      setData(null);
      return;
    }
    try {
      setError(null);
      const res = await apiRequest<NonNullable<typeof data>>(`/api/driver/${selectedUnit}/assignment`, {
        token,
      });
      setData(res);
      if (res.incident) {
        const recRes = await apiRequest<{
          recommendations: HospitalRecommendation[];
          limitations: string[];
        }>(`/api/safe-route/hospitals/recommend?incident_id=${encodeURIComponent(res.incident.incident_id)}`, {
          token,
        });
        setRecommendations(recRes.recommendations);
        setRecLimitNote(recRes.limitations[0] || null);
      } else {
        setRecommendations([]);
        setRecLimitNote(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch driver assignment.');
    }
  }, [token, selectedUnit]);

  useEffect(() => {
    loadAssignment();
  }, [loadAssignment]);

  const handleRegisterAmbulance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCallsign.trim() || !newRegNo.trim()) return;
    setCreatingAmb(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ ambulance: Ambulance }>('/api/ambulances', {
        method: 'POST',
        token,
        body: {
          callsign: newCallsign.trim(),
          registration_number: newRegNo.trim(),
          ambulance_type: newUnitType,
          driver_name: newDriverName.trim() || undefined,
          latitude: newAmbLat.trim() ? Number(newAmbLat) : 0,
          longitude: newAmbLon.trim() ? Number(newAmbLon) : 0,
        },
      });
      setNewCallsign('');
      setNewRegNo('');
      setNewDriverName('');
      setSelectedUnit(res.ambulance.ambulance_id);
      setMessage(`Registered ambulance unit ${res.ambulance.callsign} (${res.ambulance.ambulance_id}).`);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ambulance registration failed.');
    } finally {
      setCreatingAmb(false);
    }
  };

  const handleStep = async (action: string, lat?: number, lon?: number) => {
    setMessage(null);
    setError(null);
    try {
      await apiRequest(`/api/driver/${selectedUnit}/status`, {
        method: 'POST',
        token,
        body: {
          action,
          latitude: lat,
          longitude: lon,
          reason: action === 'REJECTED' ? rejectReason : undefined,
        },
      });
      setMessage(`Updated ${selectedUnit} status: ${action}.`);
      await loadAssignment();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Status update failed.');
    }
  };

  const handleShareGps = () => {
    if (!navigator.geolocation) {
      setError('Geolocation unavailable in browser.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        void handleStep(
          'LOCATION_PING',
          Number(pos.coords.latitude.toFixed(5)),
          Number(pos.coords.longitude.toFixed(5)),
        );
      },
      () => setError('Location permission denied.'),
    );
  };

  const handleSelectHospital = async (hospitalId: string) => {
    setMessage(null);
    setError(null);
    try {
      const res = await apiRequest<{ hospital: Hospital; route: { eta_minutes: number; route_provider: string } }>(
        `/api/driver/${selectedUnit}/select-hospital`,
        {
          method: 'POST',
          token,
          body: { hospital_id: hospitalId },
        },
      );
      setMessage(
        `Hospital ${res.hospital.name} selected & notified (ETA ${res.route.eta_minutes}m via ${res.route.route_provider}).`,
      );
      await loadAssignment();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Hospital selection failed.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div className="flex items-center gap-3">
          <label className="text-xs font-medium text-slate-600">Assigned Unit</label>
          <select
            value={selectedUnit}
            disabled={Boolean(userAmbulanceId) || ambulances.length === 0}
            onChange={(e) => setSelectedUnit(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs font-semibold text-slate-900 disabled:bg-slate-100"
          >
            {ambulances.length === 0 ? (
              <option value="">No units registered</option>
            ) : (
              ambulances.map((a) => (
                <option key={a.ambulance_id} value={a.ambulance_id}>
                  {a.ambulance_id} — {a.callsign} ({a.status})
                </option>
              ))
            )}
          </select>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!selectedUnit}
            onClick={handleShareGps}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <MapPin className="h-3.5 w-3.5" /> Share Live GPS
          </button>
          <button
            type="button"
            disabled={!selectedUnit}
            onClick={loadAssignment}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Sync Unit State
          </button>
        </div>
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

      {ambulances.length === 0 && (
        <div className="rounded-lg border border-slate-200 bg-white p-6">
          <h2 className="text-base font-semibold text-slate-900">No Ambulance Units Registered Yet</h2>
          <p className="mt-1 text-sm text-slate-600">
            Register an Ambulance Driver account or add your first fleet unit below to receive dispatches and live SafeRoute navigation.
          </p>
          {canRegisterAmbulance && (
            <form onSubmit={handleRegisterAmbulance} className="mt-5 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
              <input
                type="text"
                required
                placeholder="Unit Callsign (e.g. Unit-1)"
                value={newCallsign}
                onChange={(e) => setNewCallsign(e.target.value)}
                className="rounded-lg border border-slate-200 px-3 py-2"
              />
              <input
                type="text"
                required
                placeholder="Vehicle Registration No."
                value={newRegNo}
                onChange={(e) => setNewRegNo(e.target.value)}
                className="rounded-lg border border-slate-200 px-3 py-2 font-mono"
              />
              <select
                value={newUnitType}
                onChange={(e) => setNewUnitType(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2"
              >
                <option value="ALS">ALS Trauma</option>
                <option value="BLS">BLS Rapid</option>
                <option value="ICU">Mobile ICU</option>
              </select>
              <input
                type="text"
                placeholder="Driver Name"
                value={newDriverName}
                onChange={(e) => setNewDriverName(e.target.value)}
                className="rounded-lg border border-slate-200 px-3 py-2"
              />
              <div className="flex gap-2">
                <input
                  type="number"
                  step="0.0001"
                  placeholder="Latitude"
                  value={newAmbLat}
                  onChange={(e) => setNewAmbLat(e.target.value)}
                  className="w-1/2 rounded-lg border border-slate-200 px-2.5 py-2 font-mono"
                />
                <input
                  type="number"
                  step="0.0001"
                  placeholder="Longitude"
                  value={newAmbLon}
                  onChange={(e) => setNewAmbLon(e.target.value)}
                  className="w-1/2 rounded-lg border border-slate-200 px-2.5 py-2 font-mono"
                />
              </div>
              <button
                type="submit"
                disabled={creatingAmb}
                className="rounded-lg bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {creatingAmb ? 'Registering...' : 'Register Ambulance'}
              </button>
            </form>
          )}
        </div>
      )}

      {data && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-5">
            <div className="rounded-lg border border-slate-200 bg-white p-6">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div>
                  <div className="text-xs text-slate-500">
                    {data.ambulance.registration_number} · {data.ambulance.ambulance_type}
                  </div>
                  <div className="text-base font-semibold text-slate-900">
                    {data.ambulance.callsign} ({data.ambulance.ambulance_id})
                  </div>
                </div>
                <span className="font-mono text-xs font-semibold text-blue-700">{data.ambulance.status}</span>
              </div>
              <div className="mt-2 text-xs text-slate-500">Capabilities: {data.ambulance.capabilities}</div>

              {data.incident ? (
                <div className="mt-4 space-y-4">
                  <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
                    <div className="flex justify-between font-mono text-xs font-semibold">
                      <span className="text-red-700">{data.incident.incident_id}</span>
                      <span>{data.incident.priority}</span>
                    </div>
                    <div className="mt-1 text-xs text-slate-600">{data.incident.notes}</div>
                    <div className="mt-2 font-mono text-xs text-slate-700 tabular-nums">
                      Scene: {data.incident.latitude.toFixed(4)}, {data.incident.longitude.toFixed(4)}
                    </div>
                    {data.hospital && (
                      <div className="mt-1 text-xs font-medium text-emerald-800">
                        Selected Hospital: {data.hospital.name} ({data.hospital.hospital_id})
                      </div>
                    )}
                  </div>

                  {/* Victim Medical Profile Snapshot */}
                  {data.incident.victim_snapshot && (
                    <div className="rounded-md border border-slate-200 bg-white p-3 text-xs">
                      <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                        <HeartPulse className="h-3.5 w-3.5 text-red-600" />
                        Victim Medical Information
                      </div>
                      <div className="mt-1.5 grid grid-cols-2 gap-1 text-slate-700">
                        <span><strong>Name:</strong> {data.incident.victim_snapshot.full_name}</span>
                        <span><strong>Blood:</strong> {data.incident.victim_snapshot.blood_group}</span>
                        <span><strong>Allergies:</strong> {data.incident.victim_snapshot.allergies}</span>
                        <span><strong>Conditions:</strong> {data.incident.victim_snapshot.conditions}</span>
                      </div>
                    </div>
                  )}

                  {data.first_aid_reports.length > 0 && (
                    <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs">
                      <div className="font-semibold text-amber-950">FirstAid Bystander Report</div>
                      <div className="mt-1 text-amber-900">
                        {data.first_aid_reports[0].structured_summary.concise_condition}
                      </div>
                    </div>
                  )}

                  <div>
                    <div className="mb-2 text-xs font-medium text-slate-700">Driver Transport Workflow</div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {DRIVER_STEPS.map((s) => (
                        <button
                          key={s.action}
                          type="button"
                          onClick={() => handleStep(s.action)}
                          className={`rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors ${
                            data.assignment?.status === s.action
                              ? 'border-blue-600 bg-blue-50 text-blue-900'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {s.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="border-t border-slate-100 pt-3">
                    <label className="block text-xs font-medium text-slate-600">
                      Reject Dispatch (Auto-Reassigns Next Nearest Unit)
                    </label>
                    <div className="mt-1.5 flex gap-2">
                      <input
                        type="text"
                        placeholder="Optional rejection reason"
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        className="flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => handleStep('REJECTED')}
                        className="whitespace-nowrap rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100"
                      >
                        Reject
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="mt-6 space-y-3">
                  <div className="flex items-center gap-2 text-sm text-slate-600">
                    <Truck className="h-4 w-4 text-slate-400" />
                    <span>No active incident assigned to {data.ambulance.ambulance_id}.</span>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleStep('AVAILABLE')}
                      className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Go ONLINE (Available)
                    </button>
                    <button
                      type="button"
                      onClick={() => handleStep('OFFLINE')}
                      className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Go OFFLINE
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="space-y-4 lg:col-span-7">
            <RouteMapPanel
              ambulances={[data.ambulance]}
              hospitals={data.hospital ? [data.hospital] : []}
              incidents={data.incident ? [data.incident] : []}
              assignments={data.assignment ? [data.assignment] : []}
            />

            {data.assignment && (
              <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-2 font-medium text-slate-800">
                    <Navigation className="h-4 w-4 text-blue-600" />
                    <span>
                      Provider: {data.assignment.route_provider}
                      {data.assignment.is_fallback
                        ? ' (Fallback — No Live Traffic Data)'
                        : ' (Road Geometry)'}
                    </span>
                  </div>
                  <div className="font-mono text-slate-700 tabular-nums">
                    {data.assignment.distance_km} km · ETA {data.assignment.eta_minutes} min
                  </div>
                </div>
                {data.assignment.alternative_routes && data.assignment.alternative_routes.length > 0 && (
                  <div className="mt-2 border-t border-slate-100 pt-2 text-[11px] text-slate-500">
                    Alternatives:{' '}
                    {data.assignment.alternative_routes
                      .map((a) => `${a.label} (${a.distance_km}km, ${a.eta_minutes}m)`)
                      .join(' · ')}
                  </div>
                )}
              </div>
            )}

            {/* Facility-Aware Hospital Recommendations & Selection */}
            {data.incident && (
              <div className="rounded-lg border border-slate-200 bg-white p-5">
                <div className="flex items-center justify-between">
                  <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <Building2 className="h-4 w-4 text-emerald-700" />
                    Facility-Matched Hospital Recommendations
                  </h3>
                  <span className="text-[11px] text-slate-500">Ranked by facilities, beds &amp; ETA</span>
                </div>

                {recLimitNote && <p className="mt-2 text-xs text-amber-700">{recLimitNote}</p>}

                <div className="mt-3 space-y-2.5">
                  {recommendations.map((rec) => {
                    const isSelected = data.hospital?.hospital_id === rec.hospital.hospital_id;
                    return (
                      <div
                        key={rec.hospital.hospital_id}
                        className={`rounded-lg border p-3 text-xs ${
                          isSelected ? 'border-emerald-500 bg-emerald-50/40' : 'border-slate-200'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="font-semibold text-slate-900">
                              {rec.hospital.name} ({rec.hospital.hospital_id})
                            </div>
                            <div className="mt-0.5 font-mono text-[11px] text-slate-600 tabular-nums">
                              {rec.distance_km} km · ETA {rec.eta_minutes}m · Score {rec.suitability_score} · Trauma Bays {rec.hospital.trauma_bays_available} · ICU {rec.hospital.icu_available} · Vent {rec.hospital.ventilators_available}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleSelectHospital(rec.hospital.hospital_id)}
                            className={`whitespace-nowrap rounded-md px-3 py-1.5 font-medium ${
                              isSelected
                                ? 'bg-emerald-700 text-white'
                                : 'bg-slate-900 text-white hover:bg-slate-800'
                            }`}
                          >
                            {isSelected ? 'Selected & Notified' : 'Select & Notify Hospital'}
                          </button>
                        </div>
                        <div className="mt-1.5 text-[11px] text-emerald-800">
                          Match: {rec.recommendation_reasons.join(' · ') || 'Registered facility'}
                        </div>
                        {rec.limitations.length > 0 && (
                          <div className="mt-0.5 text-[11px] text-amber-700">
                            Notes: {rec.limitations.join(' · ')}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
