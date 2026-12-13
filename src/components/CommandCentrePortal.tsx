import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  FileText,
  Radio,
  RefreshCw,
  ShieldAlert,
  Truck,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type {
  Ambulance,
  Hospital,
  Incident,
  IncidentSummaryResult,
  OrchestrationWorkflow,
  SafeRouteAssignment,
  SmsNotificationRecord,
  TraumaHandoverResult,
  VolunteerAssignment,
} from '../types';
import { RouteMapPanel } from './RouteMapPanel';

interface Props {
  token: string;
  incidents: Incident[];
  ambulances: Ambulance[];
  hospitals: Hospital[];
  assignments: SafeRouteAssignment[];
  workflows: OrchestrationWorkflow[];
  onRefresh: () => void;
}

export function CommandCentrePortal({
  token,
  incidents,
  ambulances,
  hospitals,
  assignments,
  workflows,
  onRefresh,
}: Props) {
  const [selectedOrchId, setSelectedOrchId] = useState<string | null>(
    workflows[0]?.orchestration_id || null,
  );
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'CLOSED'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [overrideAmb, setOverrideAmb] = useState(ambulances[0]?.ambulance_id || '');
  const [overrideHosp, setOverrideHosp] = useState(hospitals[0]?.hospital_id || '');
  const [aiBrief, setAiBrief] = useState<IncidentSummaryResult | null>(null);
  const [aiHandover, setAiHandover] = useState<TraumaHandoverResult | null>(null);
  const [volAssignments, setVolAssignments] = useState<VolunteerAssignment[]>([]);
  const [smsLogs, setSmsLogs] = useState<SmsNotificationRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    apiRequest<{ assignments: VolunteerAssignment[] }>('/api/volunteers/assignments', { token })
      .then((d) => setVolAssignments(d.assignments))
      .catch(() => {});
    apiRequest<{ notifications: SmsNotificationRecord[] }>('/api/sms-notifications', { token })
      .then((d) => setSmsLogs(d.notifications))
      .catch(() => {});
  }, [token, workflows.length, incidents.length]);

  const activeWorkflow =
    workflows.find((w) => w.orchestration_id === selectedOrchId) || workflows[0] || null;

  const filteredIncidents = incidents.filter((inc) => {
    if (statusFilter === 'ACTIVE' && (inc.status === 'RESOLVED' || inc.status === 'CANCELLED')) {
      return false;
    }
    if (statusFilter === 'CLOSED' && inc.status !== 'RESOLVED' && inc.status !== 'CANCELLED') {
      return false;
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      return (
        inc.incident_id.toLowerCase().includes(q) ||
        (inc.notes || '').toLowerCase().includes(q) ||
        inc.priority.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const handleOverrideAmbulance = async () => {
    if (!activeWorkflow || !overrideAmb) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/orchestration/${activeWorkflow.orchestration_id}/override-ambulance`, {
        method: 'POST',
        token,
        body: { ambulance_id: overrideAmb },
      });
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ambulance override failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleOverrideHospital = async () => {
    if (!activeWorkflow || !overrideHosp) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/orchestration/${activeWorkflow.orchestration_id}/override-hospital`, {
        method: 'POST',
        token,
        body: { hospital_id: overrideHosp },
      });
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Hospital override failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelOrch = async () => {
    if (!activeWorkflow) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/orchestration/${activeWorkflow.orchestration_id}/cancel`, {
        method: 'POST',
        token,
        body: { reason: 'Cancelled from Command Centre console' },
      });
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cancel failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateBrief = async (incidentId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<IncidentSummaryResult>('/api/ai/incident-summary', {
        method: 'POST',
        token,
        body: { incident_id: incidentId },
      });
      setAiBrief(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'RescueIQ brief failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateHandover = async (incidentId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<TraumaHandoverResult>('/api/ai/trauma-handover', {
        method: 'POST',
        token,
        body: { incident_id: incidentId },
      });
      setAiHandover(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'TraumaBridge generation failed.');
    } finally {
      setBusy(false);
    }
  };

  const activeCount = incidents.filter((i) => i.status !== 'RESOLVED' && i.status !== 'CANCELLED').length;
  const availableAmbs = ambulances.filter((a) => a.status === 'AVAILABLE').length;
  const readyHosps = hospitals.filter((h) => h.readiness === 'READY').length;

  return (
    <div className="space-y-6">
      {/* KPI strip */}
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Active Incidents</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">{activeCount}</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Available Ambulances</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {availableAmbs} / {ambulances.length}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Ready Hospitals</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {readyHosps} / {hospitals.length}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Volunteer / SMS Alerts</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {volAssignments.length} / {smsLogs.length}
          </div>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-900">
          <AlertTriangle className="h-4 w-4 text-red-600" />
          <span>{error}</span>
        </div>
      )}

      {/* Map + Orchestration Monitor */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-7">
          <RouteMapPanel
            ambulances={ambulances}
            hospitals={hospitals}
            incidents={incidents}
            assignments={assignments}
          />

          {/* Incident Table */}
          <div className="rounded-lg border border-slate-200 bg-white p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                {(['ALL', 'ACTIVE', 'CLOSED'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setStatusFilter(f)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                      statusFilter === f ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    {f === 'ALL' ? 'All Cases' : f === 'ACTIVE' ? 'Active' : 'Closed'}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="search"
                  placeholder="Search ID or notes..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
                />
                <button
                  type="button"
                  onClick={onRefresh}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3 font-medium">Incident ID</th>
                    <th className="py-2 pr-3 font-medium">Priority</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 pr-3 font-medium">Unit / Hospital</th>
                    <th className="py-2 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredIncidents.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-slate-500">
                        No incidents match the current filter.
                      </td>
                    </tr>
                  ) : (
                    filteredIncidents.map((inc) => (
                      <tr key={inc.incident_id} className="border-b border-slate-100 hover:bg-slate-50">
                        <td className="py-2.5 pr-3 font-mono font-medium text-slate-900">{inc.incident_id}</td>
                        <td className="py-2.5 pr-3">
                          <span
                            className={`font-semibold ${
                              inc.priority === 'CRITICAL'
                                ? 'text-red-700'
                                : inc.priority === 'HIGH'
                                  ? 'text-amber-700'
                                  : 'text-slate-700'
                            }`}
                          >
                            {inc.priority}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-slate-700">{inc.status}</td>
                        <td className="py-2.5 pr-3 font-mono text-slate-600">
                          {inc.assigned_ambulance_id || '—'} · {inc.assigned_hospital_id || 'Pending'}
                        </td>
                        <td className="py-2.5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleGenerateBrief(inc.incident_id)}
                              className="rounded border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                            >
                              RescueIQ
                            </button>
                            <button
                              type="button"
                              onClick={() => handleGenerateHandover(inc.incident_id)}
                              className="rounded border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                            >
                              SBAR
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="rounded-lg border border-slate-200 bg-white p-4 text-xs">
              <div className="font-semibold text-slate-900">Nearby Volunteer Responses</div>
              <div className="mt-2 max-h-36 space-y-1.5 overflow-y-auto">
                {volAssignments.slice(0, 6).map((v) => (
                  <div key={v.assignment_id} className="flex justify-between border-b border-slate-100 py-1">
                    <span className="font-mono text-slate-800">{v.volunteer_name || v.volunteer_id}</span>
                    <span className="font-mono text-slate-600">{v.incident_id} · {v.status}</span>
                  </div>
                ))}
                {volAssignments.length === 0 && <p className="text-slate-500">No volunteer alerts sent yet.</p>}
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-4 text-xs">
              <div className="font-semibold text-slate-900">Contact &amp; Admin Alert Relay</div>
              <div className="mt-2 max-h-36 space-y-1.5 overflow-y-auto">
                {smsLogs.slice(0, 6).map((s) => (
                  <div key={s.notification_id} className="flex justify-between border-b border-slate-100 py-1">
                    <span className="truncate text-slate-800">{s.recipient_name}</span>
                    <span className="shrink-0 font-mono text-slate-600">{s.delivery_status}</span>
                  </div>
                ))}
                {smsLogs.length === 0 && <p className="text-slate-500">No alerts sent yet.</p>}
              </div>
            </div>
          </div>
        </div>

        {/* Right: Autonomous Orchestrator & Overrides */}
        <div className="space-y-4 lg:col-span-5">
          <div className="rounded-lg border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-900">Autonomous Orchestration</h2>
              <select
                value={activeWorkflow?.orchestration_id || ''}
                onChange={(e) => setSelectedOrchId(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs"
              >
                {workflows.map((w) => (
                  <option key={w.orchestration_id} value={w.orchestration_id}>
                    {w.incident_id} ({w.current_stage})
                  </option>
                ))}
              </select>
            </div>

            {activeWorkflow ? (
              <div className="mt-4 space-y-4">
                <div className="rounded-md bg-slate-50 p-3 text-xs">
                  <div className="flex items-center justify-between font-mono font-semibold text-slate-900">
                    <span>{activeWorkflow.current_stage}</span>
                    <span>{activeWorkflow.orchestration_id}</span>
                  </div>
                  <div className="mt-1 text-slate-600">
                    Trigger: {activeWorkflow.trigger_type} · Unit: {activeWorkflow.assigned_ambulance_id || 'None'} ·
                    Hospital: {activeWorkflow.assigned_hospital_id || 'Pending Driver Selection'}
                  </div>
                </div>

                {/* Dispatcher overrides */}
                <div className="space-y-2 border-t border-slate-100 pt-3 text-xs">
                  <div className="font-medium text-slate-700">Dispatcher Manual Overrides</div>
                  <div className="flex gap-2">
                    <select
                      value={overrideAmb}
                      onChange={(e) => setOverrideAmb(e.target.value)}
                      className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                    >
                      {ambulances.map((a) => (
                        <option key={a.ambulance_id} value={a.ambulance_id}>
                          {a.ambulance_id} ({a.status})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleOverrideAmbulance}
                      className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-50"
                    >
                      <Truck className="h-3.5 w-3.5" /> Assign Unit
                    </button>
                  </div>

                  <div className="flex gap-2">
                    <select
                      value={overrideHosp}
                      onChange={(e) => setOverrideHosp(e.target.value)}
                      className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                    >
                      {hospitals.map((h) => (
                        <option key={h.hospital_id} value={h.hospital_id}>
                          {h.hospital_id} ({h.readiness})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleOverrideHospital}
                      className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-50"
                    >
                      <ShieldAlert className="h-3.5 w-3.5" /> Route Hospital
                    </button>
                  </div>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleCancelOrch}
                    className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 font-medium text-red-700 hover:bg-red-100"
                  >
                    <XCircle className="h-3.5 w-3.5" /> Cancel Workflow
                  </button>
                </div>

                <div className="border-t border-slate-100 pt-3">
                  <div className="mb-2 text-xs font-medium text-slate-700">Event Audit Timeline</div>
                  <div className="max-h-52 space-y-2 overflow-y-auto text-xs">
                    {activeWorkflow.events.map((ev) => (
                      <div key={ev.event_id} className="border-b border-slate-100 pb-2">
                        <div className="flex justify-between font-mono text-[11px] font-semibold text-slate-800">
                          <span>{ev.to_stage}</span>
                          <span className="text-slate-400">{ev.created_at.slice(11, 19)}</span>
                        </div>
                        <div className="mt-0.5 text-slate-600">{ev.details}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <p className="mt-4 text-sm text-slate-500">No active orchestrations found.</p>
            )}
          </div>

          {aiBrief && (
            <div className="rounded-lg border border-slate-200 bg-white p-4 text-xs">
              <div className="flex items-center justify-between font-semibold text-slate-900">
                <span className="inline-flex items-center gap-1.5">
                  <Radio className="h-3.5 w-3.5 text-blue-600" />
                  RescueIQ Brief ({aiBrief.incident_id})
                </span>
                <span className="font-mono text-slate-500">{aiBrief.provider}</span>
              </div>
              <p className="mt-2 text-slate-700">{aiBrief.executive_summary}</p>
              <ul className="mt-2 list-disc space-y-1 pl-4 text-slate-600">
                {aiBrief.recommended_next_checks.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
          )}

          {aiHandover && (
            <div className="rounded-lg border border-slate-200 bg-white p-4 text-xs">
              <div className="flex items-center justify-between font-semibold text-slate-900">
                <span className="inline-flex items-center gap-1.5">
                  <FileText className="h-3.5 w-3.5 text-emerald-600" />
                  TraumaBridge SBAR ({aiHandover.incident_id})
                </span>
                <span className="font-mono text-slate-500">{aiHandover.provider}</span>
              </div>
              <dl className="mt-2 space-y-1.5 text-slate-700">
                <div><strong>S:</strong> {aiHandover.sbar_summary.situation}</div>
                <div><strong>B:</strong> {aiHandover.sbar_summary.background}</div>
                <div><strong>A:</strong> {aiHandover.sbar_summary.assessment}</div>
                <div><strong>R:</strong> {aiHandover.sbar_summary.recommendation}</div>
              </dl>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
