import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Building2,
  FileVideo,
  FlaskConical,
  HeartHandshake,
  Hospital as HospitalIcon,
  Lock,
  Menu,
  Radio,
  ShieldAlert,
  Truck,
  UserCheck,
  X,
} from 'lucide-react';
import { AdminPortal } from './components/AdminPortal';
import { CommandCentrePortal } from './components/CommandCentrePortal';
import { DemoWalkthroughModal } from './components/DemoWalkthroughModal';
import { DriverPortal } from './components/DriverPortal';
import { HospitalPortal } from './components/HospitalPortal';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PublicPortal } from './components/PublicPortal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { VolunteerPortal } from './components/VolunteerPortal';
import { WorkbenchPortal } from './components/WorkbenchPortal';
import { apiRequest } from './lib/api';
import type {
  Ambulance,
  AuthSession,
  Hospital,
  Incident,
  OrchestrationWorkflow,
  PortalKey,
  SafeRouteAssignment,
  UserProfile,
} from './types';

interface BootstrapStatus {
  environment: string;
  is_production: boolean;
  demo_mode_enabled: boolean;
  admin_password_claimed: boolean;
  has_users?: boolean;
  organizations: Array<{ organization_id: string; name: string; region: string }>;
}

const SESSION_STORAGE_KEY = 'rescuenet_session_v1';

const PORTAL_NAV: Array<{
  key: PortalKey;
  label: string;
  shortLabel: string;
  icon: typeof ShieldAlert;
}> = [
  {
    key: 'public',
    label: 'Public Responder',
    shortLabel: 'Public SOS',
    icon: ShieldAlert,
  },
  {
    key: 'volunteer',
    label: 'Volunteer Network',
    shortLabel: 'Volunteer',
    icon: HeartHandshake,
  },
  {
    key: 'driver',
    label: 'Ambulance Driver',
    shortLabel: 'Driver',
    icon: Truck,
  },
  {
    key: 'command',
    label: 'Command Centre',
    shortLabel: 'Command',
    icon: Radio,
  },
  {
    key: 'hospital',
    label: 'Hospital Portal',
    shortLabel: 'Hospital',
    icon: HospitalIcon,
  },
  {
    key: 'admin',
    label: 'Admin & Tenants',
    shortLabel: 'Admin',
    icon: Building2,
  },
  {
    key: 'workbench',
    label: 'AI Workbench',
    shortLabel: 'AI Eval',
    icon: FlaskConical,
  },
];

function getInitialPortal(): PortalKey {
  if (typeof window !== 'undefined') {
    const param = new URLSearchParams(window.location.search).get('portal') as PortalKey | null;
    if (param && ['public', 'volunteer', 'driver', 'command', 'hospital', 'admin', 'workbench'].includes(param)) {
      return param;
    }
  }
  return 'hospital';
}

export function App() {
  const [portal, setPortal] = useState<PortalKey>(getInitialPortal);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);

  const [bootstrap, setBootstrap] = useState<BootstrapStatus | null>(null);
  const [session, setSession] = useState<AuthSession | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [demoModalOpen, setDemoModalOpen] = useState(true);

  // Sign-in / Register / First-run Bootstrap forms (fresh empty defaults)
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [setupOrgName, setSetupOrgName] = useState('');
  const [setupOrgRegion, setSetupOrgRegion] = useState('');
  const [setupAdminName, setSetupAdminName] = useState('');
  const [setupAdminEmail, setSetupAdminEmail] = useState('');
  const [claimPassword, setClaimPassword] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regName, setRegName] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regRole, setRegRole] = useState<'PUBLIC_USER' | 'VOLUNTEER' | 'AMBULANCE_DRIVER' | 'HOSPITAL_CLINICIAN'>('PUBLIC_USER');
  const [regOrg, setRegOrg] = useState('');
  const [regNewOrgName, setRegNewOrgName] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regBloodGroup, setRegBloodGroup] = useState('');
  const [regSkills, setRegSkills] = useState('');
  const [regAmbReg, setRegAmbReg] = useState('');
  const [regAmbType, setRegAmbType] = useState('ALS');
  const [regHospName, setRegHospName] = useState('');
  const [regHospAddr, setRegHospAddr] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  // Live workspace data
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [ambulances, setAmbulances] = useState<Ambulance[]>([]);
  const [hospitals, setHospitals] = useState<Hospital[]>([]);
  const [assignments, setAssignments] = useState<SafeRouteAssignment[]>([]);
  const [workflows, setWorkflows] = useState<OrchestrationWorkflow[]>([]);
  const [wsConnected, setWsConnected] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);

  const loadWorkspaceData = useCallback(async (activeSession: AuthSession) => {
    const token = activeSession.access_token;
    const perms = activeSession.user.permissions;
    try {
      const [incRes, orchRes] = await Promise.all([
        apiRequest<{ incidents: Incident[] }>('/api/incidents', { token }),
        perms.includes('orchestration:read')
          ? apiRequest<{ workflows: OrchestrationWorkflow[] }>('/api/orchestration', { token })
          : Promise.resolve({ workflows: [] }),
      ]);
      setIncidents(incRes.incidents);
      setWorkflows(orchRes.workflows);

      if (perms.includes('ambulance:read')) {
        const ambRes = await apiRequest<{ ambulances: Ambulance[] }>('/api/ambulances', { token });
        setAmbulances(ambRes.ambulances);
      } else {
        setAmbulances([]);
      }

      if (perms.includes('hospital:read')) {
        const hospRes = await apiRequest<{ hospitals: Hospital[] }>('/api/hospitals', { token });
        setHospitals(hospRes.hospitals);
      } else {
        setHospitals([]);
      }

      if (perms.includes('safe_route:read')) {
        const rteRes = await apiRequest<{ assignments: SafeRouteAssignment[] }>(
          '/api/safe-route/assignments',
          { token },
        );
        setAssignments(rteRes.assignments);
      } else {
        setAssignments([]);
      }
    } catch {
      // Errors handled inside respective portals
    }
  }, []);

  const refreshBootstrap = useCallback(async () => {
    const status = await apiRequest<BootstrapStatus>('/api/auth/bootstrap-status');
    setBootstrap(status);
    if (status.organizations.length > 0) {
      setRegOrg((prev) => prev || status.organizations[0].organization_id);
    }
    return status;
  }, []);

  // Initialize bootstrap status and restore verified active session if present
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await refreshBootstrap();
        const storedRaw = sessionStorage.getItem(SESSION_STORAGE_KEY);
        if (storedRaw) {
          const parsed = JSON.parse(storedRaw) as AuthSession;
          if (parsed?.access_token) {
            try {
              const me = await apiRequest<{ user: UserProfile }>('/api/auth/me', {
                token: parsed.access_token,
              });
              if (active) {
                setSession({ ...parsed, user: me.user });
              }
            } catch {
              sessionStorage.removeItem(SESSION_STORAGE_KEY);
            }
          }
        }
      } catch {
        // Fallback to manual login / setup view
      }
    })();
    return () => {
      active = false;
    };
  }, [refreshBootstrap]);

  useEffect(() => {
    if (!session) return;
    loadWorkspaceData(session);
  }, [session, loadWorkspaceData]);

  useEffect(() => {
    const onQuotaExceeded = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  // Live WebSocket connection tied strictly to short-lived single-use server ticket
  useEffect(() => {
    if (!session) return;
    let disposed = false;
    let activeWs: WebSocket | null = null;

    (async () => {
      try {
        const ticketRes = await apiRequest<{ ticket: string }>('/api/auth/ws-ticket', {
          method: 'POST',
          token: session.access_token,
          body: { channel: 'general' },
        });
        if (disposed) return;
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${protocol}//${window.location.host}/ws?ticket=${encodeURIComponent(ticketRes.ticket)}`;
        const ws = new WebSocket(wsUrl);
        activeWs = ws;
        wsRef.current = ws;

        ws.onopen = () => {
          if (disposed) {
            ws.close();
            return;
          }
          setWsConnected(true);
        };
        ws.onerror = () => setWsConnected(false);
        ws.onclose = () => setWsConnected(false);
        ws.onmessage = () => {
          loadWorkspaceData(session);
        };
      } catch {
        setWsConnected(false);
      }
    })();

    return () => {
      disposed = true;
      if (activeWs && activeWs.readyState === WebSocket.OPEN) {
        activeWs.close();
      }
      wsRef.current = null;
      setWsConnected(false);
    };
  }, [session, loadWorkspaceData]);

  const saveSession = (sess: AuthSession) => {
    sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(sess));
    setSession(sess);
  };

  const handleSignOut = () => {
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    setSession(null);
    setIncidents([]);
    setAmbulances([]);
    setHospitals([]);
    setAssignments([]);
    setWorkflows([]);
    setAuthModalOpen(false);
    void refreshBootstrap();
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      const sess = await apiRequest<AuthSession>('/api/auth/login', {
        method: 'POST',
        body: { email: loginEmail, password: loginPassword },
      });
      saveSession(sess);
      setLoginPassword('');
      setAuthModalOpen(false);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed.');
    }
  };

  const handleClaimAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      const sess = await apiRequest<AuthSession>('/api/auth/bootstrap-admin', {
        method: 'POST',
        body: {
          password: claimPassword,
          email: setupAdminEmail || undefined,
          display_name: setupAdminName || undefined,
          organization_name: setupOrgName || undefined,
          organization_region: setupOrgRegion || undefined,
        },
      });
      saveSession(sess);
      await refreshBootstrap();
      setClaimPassword('');
      setAuthModalOpen(false);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Admin setup failed.');
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      const sess = await apiRequest<AuthSession>('/api/auth/register', {
        method: 'POST',
        body: {
          email: regEmail,
          display_name: regName,
          password: regPassword,
          role: regRole,
          organization_id: regOrg && regOrg !== '__NEW__' ? regOrg : undefined,
          organization_name: regOrg === '__NEW__' || !bootstrap?.organizations.length ? regNewOrgName || undefined : undefined,
          phone: regPhone,
          blood_group: regBloodGroup,
          skills: regSkills,
          ambulance_registration: regAmbReg,
          ambulance_type: regAmbType,
          hospital_name: regHospName,
          hospital_address: regHospAddr,
        },
      });
      saveSession(sess);
      await refreshBootstrap();
      setRegPassword('');
      setAuthModalOpen(false);
      if (regRole === 'VOLUNTEER') setPortal('volunteer');
      else if (regRole === 'AMBULANCE_DRIVER') setPortal('driver');
      else if (regRole === 'HOSPITAL_CLINICIAN') setPortal('hospital');
      else setPortal('public');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Account registration failed.');
    }
  };

  const currentPortalMeta = PORTAL_NAV.find((p) => p.key === portal) || PORTAL_NAV[0];

  // Unauthenticated view (fresh first-run platform setup, sign in, or registration)
  if (!session) {
    const needsAdminBootstrap = Boolean(bootstrap && !bootstrap.admin_password_claimed);
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-12">
        <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-8">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-lg font-bold text-slate-900">
              <Activity className="h-5 w-5 text-red-600" />
              <span>RescueNet AI</span>
            </div>
            <PWAInstallButton />
          </div>
          <p className="mt-1 text-sm text-slate-600">
            Emergency Detection &amp; Coordination Platform
          </p>

          {authError && (
            <div className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              {authError}
            </div>
          )}

          {needsAdminBootstrap && authMode !== 'register' ? (
            <form onSubmit={handleClaimAdmin} className="mt-6 space-y-3.5">
              <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                Fresh installation detected. Initialize your organization and primary administrator account to begin.
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Organization Name</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. City Metro EMS"
                    value={setupOrgName}
                    onChange={(e) => setSetupOrgName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Operating Region</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Central District"
                    value={setupOrgRegion}
                    onChange={(e) => setSetupOrgRegion(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Admin Name</label>
                  <input
                    type="text"
                    required
                    placeholder="Full name"
                    value={setupAdminName}
                    onChange={(e) => setSetupAdminName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Admin Email</label>
                  <input
                    type="email"
                    required
                    placeholder="admin@organization.org"
                    value={setupAdminEmail}
                    onChange={(e) => setSetupAdminEmail(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Administrator Password (min 8 characters)
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  placeholder="Create password"
                  value={claimPassword}
                  onChange={(e) => setClaimPassword(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <button
                type="submit"
                className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800"
              >
                Initialize Organization &amp; Enter
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('register');
                  setAuthError(null);
                }}
                className="w-full text-center text-xs font-medium text-slate-600 underline hover:text-slate-900"
              >
                Or register as Hospital Clinician, Driver, Volunteer, or Public User
              </button>
            </form>
          ) : (
            <div className="mt-5">
              <div className="flex gap-2 border-b border-slate-200 pb-3">
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('login');
                    setAuthError(null);
                  }}
                  className={`flex-1 rounded-md py-1.5 text-xs font-medium ${
                    authMode === 'login' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {needsAdminBootstrap ? 'Platform Setup' : 'Sign In'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('register');
                    setAuthError(null);
                  }}
                  className={`flex-1 rounded-md py-1.5 text-xs font-medium ${
                    authMode === 'register' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  Create Account
                </button>
              </div>

              {authMode === 'login' ? (
                <form onSubmit={handleLogin} className="mt-4 space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Email</label>
                    <input
                      type="email"
                      required
                      placeholder="you@organization.org"
                      value={loginEmail}
                      onChange={(e) => setLoginEmail(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Password</label>
                    <input
                      type="password"
                      required
                      placeholder="Enter password"
                      value={loginPassword}
                      onChange={(e) => setLoginPassword(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                    />
                  </div>
                  <button
                    type="submit"
                    className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800"
                  >
                    Sign In
                  </button>
                </form>
              ) : (
                <form onSubmit={handleRegister} className="mt-4 space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium text-slate-700">Full Name</label>
                      <input
                        type="text"
                        required
                        placeholder="Full name"
                        value={regName}
                        onChange={(e) => setRegName(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700">Role</label>
                      <select
                        value={regRole}
                        onChange={(e) =>
                          setRegRole(
                            e.target.value as
                              | 'PUBLIC_USER'
                              | 'VOLUNTEER'
                              | 'AMBULANCE_DRIVER'
                              | 'HOSPITAL_CLINICIAN',
                          )
                        }
                        className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-xs"
                      >
                        <option value="PUBLIC_USER">Public User</option>
                        <option value="VOLUNTEER">Volunteer Responder</option>
                        <option value="AMBULANCE_DRIVER">Ambulance Driver</option>
                        <option value="HOSPITAL_CLINICIAN">Hospital Clinician</option>
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium text-slate-700">Email</label>
                      <input
                        type="email"
                        required
                        placeholder="you@organization.org"
                        value={regEmail}
                        onChange={(e) => setRegEmail(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700">Password (8+ chars)</label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        placeholder="Min 8 characters"
                        value={regPassword}
                        onChange={(e) => setRegPassword(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium text-slate-700">Phone</label>
                      <input
                        type="text"
                        placeholder="Contact phone"
                        value={regPhone}
                        onChange={(e) => setRegPhone(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700">Organization</label>
                      {bootstrap && bootstrap.organizations.length > 0 ? (
                        <select
                          value={regOrg || bootstrap.organizations[0].organization_id}
                          onChange={(e) => setRegOrg(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-xs"
                        >
                          {bootstrap.organizations.map((org) => (
                            <option key={org.organization_id} value={org.organization_id}>
                              {org.name} ({org.organization_id})
                            </option>
                          ))}
                          <option value="__NEW__">+ New Organization</option>
                        </select>
                      ) : (
                        <input
                          type="text"
                          placeholder="Organization name"
                          value={regNewOrgName}
                          onChange={(e) => setRegNewOrgName(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                        />
                      )}
                    </div>
                  </div>
                  {regOrg === '__NEW__' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700">New Organization Name</label>
                      <input
                        type="text"
                        required
                        placeholder="e.g. Regional Trauma EMS"
                        value={regNewOrgName}
                        onChange={(e) => setRegNewOrgName(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                      />
                    </div>
                  )}
                  {regRole === 'PUBLIC_USER' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700">Blood Group</label>
                      <input
                        type="text"
                        placeholder="e.g. O+, A-, B+"
                        value={regBloodGroup}
                        onChange={(e) => setRegBloodGroup(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                      />
                    </div>
                  )}
                  {regRole === 'VOLUNTEER' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700">First-Aid Skills</label>
                      <input
                        type="text"
                        placeholder="e.g. CPR, First Aid"
                        value={regSkills}
                        onChange={(e) => setRegSkills(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                      />
                    </div>
                  )}
                  {regRole === 'AMBULANCE_DRIVER' && (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700">Vehicle Reg No.</label>
                        <input
                          type="text"
                          placeholder="Registration number"
                          value={regAmbReg}
                          onChange={(e) => setRegAmbReg(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700">Unit Type</label>
                        <select
                          value={regAmbType}
                          onChange={(e) => setRegAmbType(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-xs"
                        >
                          <option value="ALS">ALS</option>
                          <option value="BLS">BLS</option>
                          <option value="ICU">ICU</option>
                        </select>
                      </div>
                    </div>
                  )}
                  {regRole === 'HOSPITAL_CLINICIAN' && (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700">Hospital Name</label>
                        <input
                          type="text"
                          value={regHospName}
                          onChange={(e) => setRegHospName(e.target.value)}
                          placeholder="Hospital name"
                          className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700">Address</label>
                        <input
                          type="text"
                          value={regHospAddr}
                          onChange={(e) => setRegHospAddr(e.target.value)}
                          placeholder="Hospital street address"
                          className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                        />
                      </div>
                    </div>
                  )}
                  <button
                    type="submit"
                    className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800"
                  >
                    Register &amp; Enter Portal
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      <OfflineIndicator />
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="flex h-16 items-center border-b border-slate-200 px-6">
          <span className="font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            RescueNet AI
          </span>
        </div>

        <nav className="flex-1 space-y-1 p-3" aria-label="Portal Navigation">
          {PORTAL_NAV.map((item) => {
            const Icon = item.icon;
            const active = portal === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setPortal(item.key)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-4 text-xs text-slate-600">
          <div className="font-medium text-slate-900">{session.user.display_name}</div>
          <div className="mt-0.5 font-mono text-[11px] text-slate-500">
            {session.user.role} · {session.user.organization_id}
          </div>
          <div className="mt-2 flex items-center gap-1.5 text-[11px] text-slate-500">
            <span
              className={`inline-block h-2 w-2 rounded-full ${
                wsConnected ? 'bg-emerald-600' : 'bg-slate-300'
              }`}
            />
            <span>{wsConnected ? 'Live sync connected' : 'Sync reconnecting'}</span>
          </div>
        </div>
      </aside>

      {/* Mobile Sidebar Drawer */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="fixed inset-0 bg-slate-900/40" onClick={() => setSidebarOpen(false)} />
          <div className="relative flex w-64 flex-col bg-white p-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <span className="font-display text-base font-bold text-slate-900">RescueNet AI</span>
              <button type="button" onClick={() => setSidebarOpen(false)} aria-label="Close navigation">
                <X className="h-5 w-5 text-slate-600" />
              </button>
            </div>
            <nav className="mt-4 space-y-1">
              {PORTAL_NAV.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => {
                      setPortal(item.key);
                      setSidebarOpen(false);
                    }}
                    className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium ${
                      portal === item.key ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar Contract: 3 zones */}
        <header className="flex h-16 items-center justify-between gap-8 border-b border-slate-200 bg-white px-4 sm:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="rounded-md p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden"
              aria-label="Open navigation"
            >
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="truncate text-base font-semibold text-slate-900 whitespace-nowrap">
              {currentPortalMeta.label}
            </h1>
          </div>

          <nav className="hidden items-center gap-5 text-sm font-medium text-slate-600 xl:flex">
            {PORTAL_NAV.slice(0, 6).map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setPortal(item.key)}
                className={`whitespace-nowrap shrink-0 transition-colors hover:text-slate-900 ${
                  portal === item.key ? 'text-slate-900 underline underline-offset-4' : ''
                }`}
              >
                {item.shortLabel}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setDemoModalOpen(true)}
              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-red-600 px-3 py-2 text-xs font-medium text-white hover:bg-red-500 shadow-sm"
            >
              <FileVideo className="h-3.5 w-3.5 animate-pulse" />
              Demo Video Guide
            </button>
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => setAuthModalOpen(true)}
              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
            >
              <UserCheck className="h-3.5 w-3.5" />
              Account
            </button>
          </div>
        </header>

        {mapsQuotaExceeded && (
          <div className="sticky top-0 z-50 border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-center text-xs text-amber-900 shadow-sm md:text-sm">
            <span>
              Google Maps Platform quota reached. If you are the app owner, visit{' '}
              <a
                href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-amber-950 underline hover:text-amber-800"
              >
                maps developer site
              </a>{' '}
              for instructions to update your account.
            </span>
          </div>
        )}

        {/* Active Portal Content */}
        <main className="mx-auto w-full max-w-[1320px] flex-1 p-4 sm:p-8">
          <div className="mb-6 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <span>
              Organization: <strong className="font-mono text-slate-800">{session.user.organization_id}</strong> ·
              Role: <strong className="font-mono text-slate-800">{session.user.role}</strong>
            </span>
            <span>Academic Prototype · Simulated Telemetry & Deterministic AI Fallbacks</span>
          </div>

          {portal === 'public' && (
            <PublicPortal
              token={session.access_token}
              organizationId={session.user.organization_id}
              incidents={incidents}
              workflows={workflows}
              onRefresh={() => loadWorkspaceData(session)}
            />
          )}

          {portal === 'volunteer' && (
            <VolunteerPortal
              token={session.access_token}
              onRefresh={() => loadWorkspaceData(session)}
            />
          )}

          {portal === 'driver' && (
            <DriverPortal
              token={session.access_token}
              userAmbulanceId={session.user.ambulance_id}
              canRegisterAmbulance={session.user.permissions.includes('ambulance:register')}
              ambulances={ambulances}
              onRefresh={() => loadWorkspaceData(session)}
            />
          )}

          {portal === 'command' && (
            <CommandCentrePortal
              token={session.access_token}
              incidents={incidents}
              ambulances={ambulances}
              hospitals={hospitals}
              assignments={assignments}
              workflows={workflows}
              onRefresh={() => loadWorkspaceData(session)}
            />
          )}

          {portal === 'hospital' && (
            <HospitalPortal
              token={session.access_token}
              userHospitalId={session.user.hospital_id}
              canRegisterHospital={session.user.permissions.includes('hospital:register')}
              hospitals={hospitals}
              ambulances={ambulances}
              incidents={incidents}
              assignments={assignments}
              onRefresh={() => loadWorkspaceData(session)}
            />
          )}

          {portal === 'admin' && (
            <AdminPortal
              token={session.access_token}
              currentUser={session.user as UserProfile}
              assignments={assignments}
              onRefresh={() => loadWorkspaceData(session)}
            />
          )}

          {portal === 'workbench' && <WorkbenchPortal token={session.access_token} />}
        </main>
      </div>

      {/* Account Authentication & Registration Modal */}
      {authModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-lg border border-slate-200 bg-white p-6">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
                <Lock className="h-4 w-4 text-slate-700" />
                Account &amp; Session
              </h2>
              <button type="button" onClick={() => setAuthModalOpen(false)} aria-label="Close modal">
                <X className="h-4 w-4 text-slate-500" />
              </button>
            </div>

            {authError && (
              <div className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                {authError}
              </div>
            )}

            <div className="mt-4 flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
              <div>
                <div className="font-semibold text-slate-900">{session.user.display_name}</div>
                <div className="font-mono text-[11px] text-slate-600">
                  {session.user.email} · {session.user.role} · {session.user.organization_id}
                </div>
              </div>
              <button
                type="button"
                onClick={handleSignOut}
                className="rounded-md border border-red-200 bg-white px-3 py-1.5 font-medium text-red-700 hover:bg-red-50"
              >
                Sign Out
              </button>
            </div>

            <div className="mt-5 border-t border-slate-200 pt-4">
              <div className="mb-3 flex items-center justify-between">
                <span className="text-xs font-medium text-slate-700">
                  {authMode === 'login' ? 'Sign In to Another Account' : 'Create New Account'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode(authMode === 'login' ? 'register' : 'login');
                    setAuthError(null);
                  }}
                  className="text-xs font-medium text-slate-700 underline hover:text-slate-900"
                >
                  {authMode === 'login' ? 'Need an account? Register' : 'Already registered? Sign In'}
                </button>
              </div>

              {authMode === 'login' ? (
                <form onSubmit={handleLogin} className="space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <input
                      type="email"
                      required
                      placeholder="Email"
                      value={loginEmail}
                      onChange={(e) => setLoginEmail(e.target.value)}
                      className="rounded-lg border border-slate-200 px-3 py-2 text-xs"
                    />
                    <input
                      type="password"
                      required
                      placeholder="Password"
                      value={loginPassword}
                      onChange={(e) => setLoginPassword(e.target.value)}
                      className="rounded-lg border border-slate-200 px-3 py-2 text-xs"
                    />
                  </div>
                  <button
                    type="submit"
                    className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
                  >
                    Authenticate
                  </button>
                </form>
              ) : (
                <form onSubmit={handleRegister} className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      required
                      placeholder="Full Name"
                      value={regName}
                      onChange={(e) => setRegName(e.target.value)}
                      className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
                    />
                    <select
                      value={regRole}
                      onChange={(e) =>
                        setRegRole(
                          e.target.value as
                            | 'PUBLIC_USER'
                            | 'VOLUNTEER'
                            | 'AMBULANCE_DRIVER'
                            | 'HOSPITAL_CLINICIAN',
                        )
                      }
                      className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs"
                    >
                      <option value="PUBLIC_USER">Public User</option>
                      <option value="VOLUNTEER">Volunteer</option>
                      <option value="AMBULANCE_DRIVER">Driver</option>
                      <option value="HOSPITAL_CLINICIAN">Hospital</option>
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="email"
                      required
                      placeholder="Email"
                      value={regEmail}
                      onChange={(e) => setRegEmail(e.target.value)}
                      className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
                    />
                    <input
                      type="password"
                      required
                      minLength={8}
                      placeholder="Password (min 8 chars)"
                      value={regPassword}
                      onChange={(e) => setRegPassword(e.target.value)}
                      className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      placeholder="Phone"
                      value={regPhone}
                      onChange={(e) => setRegPhone(e.target.value)}
                      className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
                    />
                    {bootstrap && bootstrap.organizations.length > 0 ? (
                      <select
                        value={regOrg || bootstrap.organizations[0].organization_id}
                        onChange={(e) => setRegOrg(e.target.value)}
                        className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs"
                      >
                        {bootstrap.organizations.map((org) => (
                          <option key={org.organization_id} value={org.organization_id}>
                            {org.organization_id} — {org.name}
                          </option>
                        ))}
                        <option value="__NEW__">+ New Organization</option>
                      </select>
                    ) : (
                      <input
                        type="text"
                        placeholder="Organization Name"
                        value={regNewOrgName}
                        onChange={(e) => setRegNewOrgName(e.target.value)}
                        className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
                      />
                    )}
                  </div>
                  {regOrg === '__NEW__' && (
                    <input
                      type="text"
                      required
                      placeholder="New Organization Name"
                      value={regNewOrgName}
                      onChange={(e) => setRegNewOrgName(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
                    />
                  )}
                  {regRole === 'VOLUNTEER' && (
                    <input
                      type="text"
                      placeholder="First-Aid Skills"
                      value={regSkills}
                      onChange={(e) => setRegSkills(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
                    />
                  )}
                  {regRole === 'AMBULANCE_DRIVER' && (
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        placeholder="Vehicle Reg No."
                        value={regAmbReg}
                        onChange={(e) => setRegAmbReg(e.target.value)}
                        className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
                      />
                      <select
                        value={regAmbType}
                        onChange={(e) => setRegAmbType(e.target.value)}
                        className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs"
                      >
                        <option value="ALS">ALS</option>
                        <option value="BLS">BLS</option>
                        <option value="ICU">ICU</option>
                      </select>
                    </div>
                  )}
                  {regRole === 'HOSPITAL_CLINICIAN' && (
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        placeholder="Hospital Name"
                        value={regHospName}
                        onChange={(e) => setRegHospName(e.target.value)}
                        className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
                      />
                      <input
                        type="text"
                        placeholder="Hospital Address"
                        value={regHospAddr}
                        onChange={(e) => setRegHospAddr(e.target.value)}
                        className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
                      />
                    </div>
                  )}
                  <button
                    type="submit"
                    className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
                  >
                    Create Account &amp; Switch
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
      )}
      <DemoWalkthroughModal
        isOpen={demoModalOpen}
        onClose={() => setDemoModalOpen(false)}
        onJumpToPortal={(p: PortalKey) => setPortal(p)}
      />
    </div>
  );
}
export default App;
