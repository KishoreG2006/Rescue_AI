import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Building2,
  CheckCircle2,
  Lock,
  MessageSquare,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  Users,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type {
  Ambulance,
  AuditLogEntry,
  Hospital,
  Incident,
  Organization,
  RoleMatrixEntry,
  SafeRouteAssignment,
  SecurityEventEntry,
  SmsNotificationRecord,
  UserProfile,
  VolunteerAssignment,
  VolunteerProfile,
} from '../types';
import { RouteMapPanel } from './RouteMapPanel';

interface Props {
  token: string;
  currentUser: UserProfile;
  assignments: SafeRouteAssignment[];
  onRefresh: () => void;
}

type AdminTab = 'monitor' | 'sms' | 'hospitals' | 'users' | 'tenants' | 'roles' | 'security' | 'audit';

interface MonitoringPayload {
  health: { status: string; environment: string; ws_clients_count: number; checked_at: string };
  incidents: Incident[];
  ambulances: Ambulance[];
  hospitals: Hospital[];
  volunteers: VolunteerProfile[];
  volunteer_assignments: VolunteerAssignment[];
  sms_notifications: SmsNotificationRecord[];
}

export function AdminPortal({ token, currentUser, assignments, onRefresh }: Props) {
  const [tab, setTab] = useState<AdminTab>('monitor');
  const [monitoring, setMonitoring] = useState<MonitoringPayload | null>(null);
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [roles, setRoles] = useState<RoleMatrixEntry[]>([]);
  const [securityEvents, setSecurityEvents] = useState<SecurityEventEntry[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);

  const [newOrgId, setNewOrgId] = useState('');
  const [newOrgName, setNewOrgName] = useState('');
  const [newOrgRegion, setNewOrgRegion] = useState('');

  const [newEmail, setNewEmail] = useState('');
  const [newName, setNewName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState('DISPATCHER');
  const [newUserOrg, setNewUserOrg] = useState(currentUser.organization_id);

  // Register Hospital form
  const [hospName, setHospName] = useState('');
  const [hospAddr, setHospAddr] = useState('');
  const [hospPhone, setHospPhone] = useState('');
  const [hospLat, setHospLat] = useState('');
  const [hospLon, setHospLon] = useState('');

  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setError(null);
    try {
      const [monRes, oRes, uRes, rRes, sRes, aRes] = await Promise.all([
        apiRequest<MonitoringPayload>('/api/admin/monitoring', { token }),
        apiRequest<{ organizations: Organization[] }>('/api/admin/organizations', { token }),
        apiRequest<{ users: UserProfile[] }>('/api/admin/users', { token }),
        apiRequest<{ roles: RoleMatrixEntry[] }>('/api/admin/roles', { token }),
        apiRequest<{ events: SecurityEventEntry[] }>('/api/admin/security-events', { token }),
        apiRequest<{ logs: AuditLogEntry[] }>('/api/admin/audit-logs', { token }),
      ]);
      setMonitoring(monRes);
      setOrgs(oRes.organizations);
      setUsers(uRes.users);
      setRoles(rRes.roles);
      setSecurityEvents(sRes.events);
      setAuditLogs(aRes.logs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Admin data requires ORG_ADMIN or SUPER_ADMIN permissions.');
    }
  }, [token]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // 10-second polling fallback required by Section 3B & 15
  useEffect(() => {
    const timer = setInterval(() => {
      loadData();
    }, 10_000);
    return () => clearInterval(timer);
  }, [loadData]);

  const handleAckSms = async (notificationId: string) => {
    try {
      await apiRequest(`/api/admin/sms/${notificationId}/acknowledge`, { method: 'POST', token });
      setMessage(`Acknowledged alert ${notificationId}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to acknowledge notification.');
    }
  };

  const handleUseGpsHospital = () => {
    if (!navigator.geolocation) {
      setError('Browser geolocation is unavailable.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setHospLat(pos.coords.latitude.toFixed(5));
        setHospLon(pos.coords.longitude.toFixed(5));
      },
      () => setError('Location permission denied.'),
      { timeout: 5000 },
    );
  };

  const handleRegisterHospital = async () => {
    const parsedLat = Number(hospLat);
    const parsedLon = Number(hospLon);
    if (!hospName.trim() || !hospAddr.trim()) {
      setError('Hospital name and address are required.');
      return;
    }
    if (!hospLat.trim() || !hospLon.trim() || !Number.isFinite(parsedLat) || !Number.isFinite(parsedLon)) {
      setError('Valid hospital latitude and longitude are required.');
      return;
    }
    setMessage(null);
    setError(null);
    try {
      await apiRequest('/api/hospitals', {
        method: 'POST',
        token,
        body: {
          name: hospName,
          address: hospAddr,
          contact_phone: hospPhone,
          latitude: parsedLat,
          longitude: parsedLon,
        },
      });
      setHospName('');
      setHospAddr('');
      setHospPhone('');
      setHospLat('');
      setHospLon('');
      setMessage('Registered hospital facility.');
      await loadData();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Hospital registration failed.');
    }
  };

  const handleCreateOrg = async () => {
    if (!newOrgId.trim() || !newOrgName.trim()) {
      setError('Organization ID and name are required.');
      return;
    }
    setMessage(null);
    setError(null);
    try {
      await apiRequest('/api/admin/organizations', {
        method: 'POST',
        token,
        body: { organization_id: newOrgId, name: newOrgName, region: newOrgRegion },
      });
      setMessage(`Created organization tenant ${newOrgId}.`);
      setNewOrgId('');
      setNewOrgName('');
      setNewOrgRegion('');
      await loadData();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create organization.');
    }
  };

  const handleCreateUser = async () => {
    setMessage(null);
    setError(null);
    try {
      await apiRequest('/api/admin/users', {
        method: 'POST',
        token,
        body: {
          email: newEmail,
          display_name: newName,
          password: newPassword,
          role: newRole,
          organization_id: newUserOrg,
        },
      });
      setNewEmail('');
      setNewName('');
      setNewPassword('');
      setMessage('Created user account.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'User creation failed.');
    }
  };

  const handleToggleStatus = async (user: UserProfile) => {
    const next = user.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    try {
      await apiRequest(`/api/admin/users/${user.user_id}/status`, {
        method: 'PATCH',
        token,
        body: { status: next },
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Status update failed.');
    }
  };

  const handleDeleteUser = async (user: UserProfile) => {
    try {
      await apiRequest(`/api/admin/users/${user.user_id}`, { method: 'DELETE', token });
      setMessage(`Deactivated account ${user.email}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
          {[
            { key: 'monitor', label: 'Live Monitor (10s)', icon: Activity },
            { key: 'sms', label: 'SMS & Alerts', icon: MessageSquare },
            { key: 'hospitals', label: 'Hospitals', icon: Building2 },
            { key: 'users', label: 'Users', icon: Users },
            { key: 'tenants', label: 'Organizations', icon: Building2 },
            { key: 'roles', label: 'RBAC', icon: Shield },
            { key: 'security', label: 'Security', icon: Lock },
            { key: 'audit', label: 'Audit Logs', icon: Shield },
          ].map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key as AdminTab)}
              className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                tab === t.key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={loadData}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Sync Now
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

      {tab === 'monitor' && monitoring && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Backend &amp; WS Clients</div>
              <div className="mt-1 font-mono text-xl font-semibold text-emerald-700 tabular-nums">
                {monitoring.health.status.toUpperCase()} · {monitoring.health.ws_clients_count}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Active Incidents</div>
              <div className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
                {monitoring.incidents.filter((i) => i.status !== 'RESOLVED' && i.status !== 'CANCELLED').length}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Ambulances Ready</div>
              <div className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
                {monitoring.ambulances.filter((a) => a.status === 'AVAILABLE').length} / {monitoring.ambulances.length}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Volunteers Online</div>
              <div className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
                {monitoring.volunteers.filter((v) => v.availability === 'ONLINE').length} / {monitoring.volunteers.length}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Alert Relay Logs</div>
              <div className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
                {monitoring.sms_notifications.length}
              </div>
            </div>
          </div>

          <RouteMapPanel
            ambulances={monitoring.ambulances}
            hospitals={monitoring.hospitals}
            incidents={monitoring.incidents}
            assignments={assignments}
          />

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-lg border border-slate-200 bg-white p-5 text-xs">
              <h3 className="text-sm font-semibold text-slate-900">Active &amp; Recent Incident Lifecycle</h3>
              <div className="mt-3 max-h-60 space-y-2 overflow-y-auto">
                {monitoring.incidents.length === 0 ? (
                  <p className="text-slate-500">No incidents recorded yet.</p>
                ) : (
                  monitoring.incidents.map((inc) => (
                    <div key={inc.incident_id} className="flex items-center justify-between border-b border-slate-100 py-2">
                      <div>
                        <span className="font-mono font-semibold text-slate-900">{inc.incident_id}</span>
                        <span className="text-slate-500"> · {inc.priority} · {inc.assigned_ambulance_id || 'Unassigned'} → {inc.assigned_hospital_id || 'Pending'}</span>
                      </div>
                      <span className="font-mono font-semibold text-slate-700">{inc.status}</span>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-5 text-xs">
              <h3 className="text-sm font-semibold text-slate-900">Admin Mobile Device Alert Queue</h3>
              <div className="mt-3 max-h-60 space-y-2 overflow-y-auto">
                {monitoring.sms_notifications.length === 0 ? (
                  <p className="text-slate-500">No alert relay notifications recorded yet.</p>
                ) : (
                  monitoring.sms_notifications.slice(0, 10).map((s) => (
                    <div key={s.notification_id} className="rounded border border-slate-100 p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-slate-900">
                          {s.incident_id} · {s.recipient_name}
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] text-slate-600">{s.delivery_status}</span>
                          {s.delivery_status !== 'ACKNOWLEDGED' && (
                            <button
                              type="button"
                              onClick={() => handleAckSms(s.notification_id)}
                              className="rounded border border-slate-200 px-2 py-0.5 text-[11px] font-medium hover:bg-slate-50"
                            >
                              Acknowledge
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="mt-1 text-slate-600">{s.message_body}</div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'sms' && monitoring && (
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <h2 className="text-base font-semibold text-slate-900">Emergency SMS &amp; Admin Relay History</h2>
          <p className="mt-1 text-xs text-slate-500">
            Simulated SMS Relay is clearly marked when no external SMS webhook (`RESCUENET_SMS_WEBHOOK_URL`) is configured.
          </p>
          <div className="mt-4 space-y-2.5 text-xs">
            {monitoring.sms_notifications.map((s) => (
              <div key={s.notification_id} className="rounded-md border border-slate-200 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-slate-900">
                    {s.notification_id} · {s.recipient_name} ({s.recipient_phone})
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-slate-600">{s.channel} · {s.delivery_status}</span>
                    {s.delivery_status !== 'ACKNOWLEDGED' && (
                      <button
                        type="button"
                        onClick={() => handleAckSms(s.notification_id)}
                        className="rounded bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800"
                      >
                        Acknowledge
                      </button>
                    )}
                  </div>
                </div>
                <p className="mt-1 text-slate-700">{s.message_body}</p>
                <a href={s.maps_link} target="_blank" rel="noreferrer" className="mt-1 inline-block text-blue-700 hover:underline">
                  {s.maps_link}
                </a>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'hospitals' && monitoring && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-8">
            <h2 className="text-base font-semibold text-slate-900">Registered Hospitals</h2>
            <div className="mt-4 space-y-2 text-xs">
              {monitoring.hospitals.length === 0 ? (
                <p className="text-slate-500">No hospitals registered yet.</p>
              ) : (
                monitoring.hospitals.map((h) => (
                  <div key={h.hospital_id} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 py-2">
                    <div>
                      <div className="font-semibold text-slate-900">{h.name} ({h.hospital_id})</div>
                      <div className="text-slate-500">{h.address} · {h.contact_phone}</div>
                    </div>
                    <div className="font-mono text-slate-700 tabular-nums">
                      {h.readiness}/{h.ed_status} · ICU {h.icu_available} · Trauma {h.trauma_bays_available} · Vent {h.ventilators_available}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-4">
            <h2 className="text-base font-semibold text-slate-900">Register Hospital</h2>
            <div className="mt-4 space-y-3 text-xs">
              <input type="text" placeholder="Hospital Name" value={hospName} onChange={(e) => setHospName(e.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2" />
              <input type="text" placeholder="Street Address" value={hospAddr} onChange={(e) => setHospAddr(e.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2" />
              <input type="text" placeholder="Contact Phone" value={hospPhone} onChange={(e) => setHospPhone(e.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono" />
              <div className="grid grid-cols-2 gap-2">
                <input type="number" step="0.0001" placeholder="Latitude" value={hospLat} onChange={(e) => setHospLat(e.target.value)} className="rounded-lg border border-slate-200 px-2.5 py-2 font-mono" />
                <input type="number" step="0.0001" placeholder="Longitude" value={hospLon} onChange={(e) => setHospLon(e.target.value)} className="rounded-lg border border-slate-200 px-2.5 py-2 font-mono" />
              </div>
              <button type="button" onClick={handleUseGpsHospital} className="w-full rounded-lg border border-slate-200 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50">
                Use Device GPS
              </button>
              <button type="button" onClick={handleRegisterHospital} className="w-full rounded-lg bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800">
                Register Facility
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === 'tenants' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-7">
            <h2 className="text-base font-semibold text-slate-900">Registered Organizations (Tenant Isolation)</h2>
            <table className="mt-4 w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3">Organization ID</th>
                  <th className="py-2 pr-3">Name</th>
                  <th className="py-2">Region</th>
                </tr>
              </thead>
              <tbody>
                {orgs.map((o) => (
                  <tr key={o.organization_id} className="border-b border-slate-100">
                    <td className="py-2.5 pr-3 font-mono font-semibold text-slate-900">{o.organization_id}</td>
                    <td className="py-2.5 pr-3 text-slate-800">{o.name}</td>
                    <td className="py-2.5 text-slate-600">{o.region}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-5">
            <h2 className="text-base font-semibold text-slate-900">Provision Tenant (SUPER_ADMIN)</h2>
            <div className="mt-4 space-y-3 text-xs">
              <input type="text" placeholder="ORG-ID" value={newOrgId} onChange={(e) => setNewOrgId(e.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono" />
              <input type="text" placeholder="Organization Name" value={newOrgName} onChange={(e) => setNewOrgName(e.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2" />
              <input type="text" placeholder="Operating Region" value={newOrgRegion} onChange={(e) => setNewOrgRegion(e.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2" />
              <button type="button" onClick={handleCreateOrg} className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800">
                <Plus className="h-3.5 w-3.5" /> Create Organization
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === 'users' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-8">
            <h2 className="text-base font-semibold text-slate-900">Users ({currentUser.role === 'SUPER_ADMIN' ? 'All Tenants' : currentUser.organization_id})</h2>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3">Email</th>
                    <th className="py-2 pr-3">Role</th>
                    <th className="py-2 pr-3">Tenant</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.user_id} className="border-b border-slate-100">
                      <td className="py-2.5 pr-3 font-mono text-slate-900">{u.email}</td>
                      <td className="py-2.5 pr-3 text-slate-700">{u.role}</td>
                      <td className="py-2.5 pr-3 font-mono text-slate-600">{u.organization_id}</td>
                      <td className="py-2.5 pr-3 font-mono">{u.status}</td>
                      <td className="py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button type="button" onClick={() => handleToggleStatus(u)} className="rounded border border-slate-200 px-2 py-1 text-[11px] font-medium hover:bg-slate-50">
                            {u.status === 'ACTIVE' ? 'Suspend' : 'Activate'}
                          </button>
                          {u.user_id !== currentUser.user_id && u.status !== 'DELETED' && (
                            <button type="button" onClick={() => handleDeleteUser(u)} className="rounded border border-red-200 p-1 text-red-600 hover:bg-red-50" aria-label="Deactivate user">
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-4">
            <h2 className="text-base font-semibold text-slate-900">Create User</h2>
            <div className="mt-4 space-y-3 text-xs">
              <input type="email" placeholder="user@organization.local" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2" />
              <input type="text" placeholder="Full Name" value={newName} onChange={(e) => setNewName(e.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2" />
              <input type="password" placeholder="Password (min 8 chars)" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2" />
              <select value={newRole} onChange={(e) => setNewRole(e.target.value)} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2">
                {roles.map((r) => (
                  <option key={r.role_name} value={r.role_name}>{r.role_name}</option>
                ))}
              </select>
              {orgs.length > 0 && (
                <select value={newUserOrg} disabled={currentUser.role !== 'SUPER_ADMIN'} onChange={(e) => setNewUserOrg(e.target.value)} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono disabled:bg-slate-100">
                  {orgs.map((o) => (
                    <option key={o.organization_id} value={o.organization_id}>{o.organization_id}</option>
                  ))}
                </select>
              )}
              <button type="button" onClick={handleCreateUser} className="w-full rounded-lg bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800">
                Provision Account
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === 'roles' && (
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <h2 className="text-base font-semibold text-slate-900">8-Role RBAC Matrix</h2>
          <div className="mt-4 divide-y divide-slate-100 text-xs">
            {roles.map((r) => (
              <div key={r.role_name} className="py-3">
                <div className="font-mono font-semibold text-slate-900">
                  {r.role_name} <span className="font-sans font-normal text-slate-500">— {r.description}</span>
                </div>
                <div className="mt-1 font-mono text-[11px] text-slate-600">{r.permissions.join(' · ')}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'security' && (
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <h2 className="text-base font-semibold text-slate-900">Security Events</h2>
          <div className="mt-4 space-y-2 text-xs">
            {securityEvents.length === 0 ? (
              <p className="text-slate-500">No security events recorded.</p>
            ) : (
              securityEvents.map((ev) => (
                <div key={ev.id} className="flex justify-between gap-4 border-b border-slate-100 py-2">
                  <div>
                    <span className="font-mono font-semibold text-red-700">{ev.event_type}</span>
                    <span className="text-slate-600"> — {ev.details}</span>
                  </div>
                  <span className="shrink-0 font-mono text-slate-400 tabular-nums">{ev.created_at.slice(0, 19)}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {tab === 'audit' && (
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <h2 className="text-base font-semibold text-slate-900">Audit Logs</h2>
          <div className="mt-4 space-y-2 text-xs">
            {auditLogs.length === 0 ? (
              <p className="text-slate-500">No audit entries recorded yet.</p>
            ) : (
              auditLogs.map((log) => (
                <div key={log.id} className="flex justify-between gap-4 border-b border-slate-100 py-2">
                  <div>
                    <span className="font-mono font-semibold text-slate-900">{log.event_type}</span>
                    <span className="text-slate-600"> ({log.entity_id} · {log.actor}) — {log.details}</span>
                  </div>
                  <span className="shrink-0 font-mono text-slate-400 tabular-nums">{log.created_at.slice(0, 19)}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
