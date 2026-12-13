import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  HeartHandshake,
  MapPin,
  Navigation,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { FirstAidResponse, VolunteerAssignment, VolunteerProfile } from '../types';

interface Props {
  token: string;
  onRefresh: () => void;
}

export function VolunteerPortal({ token, onRefresh }: Props) {
  const [profile, setProfile] = useState<VolunteerProfile | null>(null);
  const [assignments, setAssignments] = useState<VolunteerAssignment[]>([]);
  const [lat, setLat] = useState(0);
  const [lon, setLon] = useState(0);
  const [skills, setSkills] = useState('');
  const [phone, setPhone] = useState('');
  const [consent, setConsent] = useState(false);
  const [faCondition, setFaCondition] = useState('');
  const [faReport, setFaReport] = useState<FirstAidResponse | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadVolunteerData = useCallback(async () => {
    if (!token) return;
    try {
      setError(null);
      const [meRes, assRes] = await Promise.all([
        apiRequest<{ volunteer: VolunteerProfile }>('/api/volunteers/me', { token }),
        apiRequest<{ assignments: VolunteerAssignment[] }>('/api/volunteers/assignments', { token }),
      ]);
      setProfile(meRes.volunteer);
      setLat(meRes.volunteer.latitude);
      setLon(meRes.volunteer.longitude);
      setSkills(meRes.volunteer.skills);
      setPhone(meRes.volunteer.phone);
      setConsent(meRes.volunteer.location_consent);
      setAssignments(assRes.assignments);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Volunteer portal requires VOLUNTEER or dispatcher permissions.');
    }
  }, [token]);

  useEffect(() => {
    loadVolunteerData();
  }, [loadVolunteerData]);

  const handleUpdateVolunteer = async (nextAvail?: 'ONLINE' | 'OFFLINE' | 'BUSY') => {
    setMessage(null);
    setError(null);
    try {
      const res = await apiRequest<{ volunteer: VolunteerProfile }>('/api/volunteers/me', {
        method: 'PATCH',
        token,
        body: {
          availability: nextAvail || profile?.availability || 'ONLINE',
          latitude: lat,
          longitude: lon,
          location_consent: consent,
          skills,
          phone,
        },
      });
      setProfile(res.volunteer);
      setMessage(`Volunteer status updated: ${res.volunteer.availability}`);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed.');
    }
  };

  const handleUseGps = () => {
    if (!navigator.geolocation) {
      setError('Geolocation unavailable in browser.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLat(Number(pos.coords.latitude.toFixed(5)));
        setLon(Number(pos.coords.longitude.toFixed(5)));
        setMessage('Captured current GPS coordinates. Click Save Location to publish.');
      },
      () => setError('Browser geolocation permission denied.'),
    );
  };

  const handleRespond = async (
    assignmentId: string,
    status: 'ACCEPTED' | 'REJECTED' | 'ARRIVED' | 'COMPLETED',
  ) => {
    setMessage(null);
    setError(null);
    try {
      await apiRequest(`/api/volunteers/assignments/${assignmentId}/respond`, {
        method: 'POST',
        token,
        body: { status },
      });
      setMessage(`Updated volunteer request ${assignmentId} -> ${status}.`);
      await loadVolunteerData();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Response update failed.');
    }
  };

  const handleSubmitCondition = async (incidentId: string) => {
    setMessage(null);
    setError(null);
    try {
      const res = await apiRequest<FirstAidResponse>('/api/ai/first-aid', {
        method: 'POST',
        token,
        body: {
          query: faCondition,
          preferred_language: 'en',
          incident_id: incidentId,
          incident_context: 'Bystander volunteer scene assessment',
        },
      });
      setFaReport(res);
      setMessage(`Structured patient condition forwarded to Driver & Hospital for ${incidentId}.`);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to forward FirstAid report.');
    }
  };

  const activeAccepted = assignments.find((a) => a.status === 'ACCEPTED' || a.status === 'ARRIVED');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">RescueMesh Emergency Volunteer Network</h2>
          <p className="text-xs text-slate-500">
            Safe bystander first-aid and scene visibility before ambulance arrival. Volunteers are non-clinical responders unless verified.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleUseGps}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <MapPin className="h-3.5 w-3.5" /> Browser GPS
          </button>
          <button
            type="button"
            onClick={loadVolunteerData}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Sync Alerts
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

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Profile & Consent */}
        <div className="rounded-lg border border-slate-200 bg-white p-6 lg:col-span-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2">
              <HeartHandshake className="h-4 w-4 text-emerald-700" />
              <span className="font-semibold text-slate-900">{profile?.full_name || 'Volunteer Unit'}</span>
            </div>
            <span className="font-mono text-xs font-semibold text-slate-700">
              {profile?.availability || 'ONLINE'} · {profile?.verified_responder ? 'Verified' : 'Community Responder'}
            </span>
          </div>

          <div className="mt-4 flex gap-2">
            {(['ONLINE', 'OFFLINE'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => handleUpdateVolunteer(st)}
                className={`flex-1 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                  profile?.availability === st
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                Go {st}
              </button>
            ))}
          </div>

          <div className="mt-4 space-y-3 text-xs">
            <label className="flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 p-2.5">
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
              />
              <span className="text-slate-700">
                Consent to share live GPS coordinates for nearby crash discovery
              </span>
            </label>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-slate-600">Latitude</label>
                <input
                  type="number"
                  step="0.0001"
                  value={lat}
                  onChange={(e) => setLat(Number(e.target.value))}
                  className="mt-1 w-full rounded border border-slate-200 px-2.5 py-1.5 font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="text-slate-600">Longitude</label>
                <input
                  type="number"
                  step="0.0001"
                  value={lon}
                  onChange={(e) => setLon(Number(e.target.value))}
                  className="mt-1 w-full rounded border border-slate-200 px-2.5 py-1.5 font-mono tabular-nums"
                />
              </div>
            </div>
            <div>
              <label className="text-slate-600">Contact Phone</label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="mt-1 w-full rounded border border-slate-200 px-2.5 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="text-slate-600">Training / Skills</label>
              <input
                type="text"
                value={skills}
                onChange={(e) => setSkills(e.target.value)}
                className="mt-1 w-full rounded border border-slate-200 px-2.5 py-1.5"
              />
            </div>
            <button
              type="button"
              onClick={() => handleUpdateVolunteer()}
              className="w-full rounded-lg bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800"
            >
              Save Location & Profile
            </button>
          </div>
        </div>

        {/* Incoming Alerts & Active Assistance */}
        <div className="space-y-6 lg:col-span-7">
          <div className="rounded-lg border border-slate-200 bg-white p-6">
            <h3 className="text-base font-semibold text-slate-900">Nearby Emergency Assistance Alerts</h3>
            {assignments.length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">
                No nearby volunteer alerts dispatched yet. Ensure status is ONLINE with location consent enabled.
              </p>
            ) : (
              <div className="mt-4 space-y-3">
                {assignments.map((a) => (
                  <div key={a.assignment_id} className="rounded-lg border border-slate-200 p-4 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-mono font-semibold text-slate-900">{a.incident_id}</span>
                        <span className="text-slate-500">
                          {' '}· {a.distance_km} km away · ETA {a.eta_minutes} min · Status <strong>{a.status}</strong>
                        </span>
                      </div>
                      <span className="font-mono font-semibold text-red-700">
                        {a.incident?.priority || 'HIGH'}
                      </span>
                    </div>

                    {a.incident && (
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-slate-600">
                        <span className="font-mono tabular-nums">
                          GPS: {a.incident.latitude.toFixed(4)}, {a.incident.longitude.toFixed(4)}
                        </span>
                        <a
                          href={`https://maps.google.com/?q=${a.incident.latitude},${a.incident.longitude}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-blue-700 hover:underline"
                        >
                          <Navigation className="h-3 w-3" /> Open Maps
                        </a>
                      </div>
                    )}

                    <p className="mt-1.5 text-slate-600">{a.incident?.notes || a.notes}</p>

                    <div className="mt-3 flex flex-wrap gap-2">
                      {a.status === 'NOTIFIED' && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleRespond(a.assignment_id, 'ACCEPTED')}
                            className="rounded-md bg-emerald-600 px-3 py-1.5 font-medium text-white hover:bg-emerald-700"
                          >
                            Accept Request
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRespond(a.assignment_id, 'REJECTED')}
                            className="rounded-md border border-red-200 bg-red-50 px-3 py-1.5 font-medium text-red-700 hover:bg-red-100"
                          >
                            Decline
                          </button>
                        </>
                      )}
                      {a.status === 'ACCEPTED' && (
                        <button
                          type="button"
                          onClick={() => handleRespond(a.assignment_id, 'ARRIVED')}
                          className="rounded-md bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-700"
                        >
                          Confirm Scene Arrival
                        </button>
                      )}
                      {(a.status === 'ACCEPTED' || a.status === 'ARRIVED') && (
                        <button
                          type="button"
                          onClick={() => handleRespond(a.assignment_id, 'COMPLETED')}
                          className="rounded-md bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-800"
                        >
                          Mark Assistance Complete
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {activeAccepted && (
            <div className="rounded-lg border border-slate-200 bg-white p-6">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <ShieldAlert className="h-4 w-4 text-amber-600" />
                Forward Scene Condition to Ambulance & Hospital ({activeAccepted.incident_id})
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Safe bystander triage only: describe consciousness, breathing, bleeding, or entrapment. Do not move patient unless fire/immediate danger.
              </p>
              <div className="mt-3 flex gap-2">
                <input
                  type="text"
                  value={faCondition}
                  onChange={(e) => setFaCondition(e.target.value)}
                  className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs"
                />
                <button
                  type="button"
                  onClick={() => handleSubmitCondition(activeAccepted.incident_id)}
                  className="whitespace-nowrap rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
                >
                  Generate & Forward Report
                </button>
              </div>
              {faReport && (
                <div className="mt-3 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs">
                  <div className="font-semibold text-slate-900">
                    Structured Summary Forwarded ({faReport.provider})
                  </div>
                  <div className="mt-1 text-slate-700">{faReport.structured_summary.concise_condition}</div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
