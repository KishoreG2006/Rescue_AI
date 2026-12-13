import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import {
  generateFirstAidGuidance,
  generateIncidentSummary,
  generateTraumaHandover,
  translateEmergencyText,
} from './server/ai.ts';
import {
  db,
  ENVIRONMENT,
  getUserProfileByRow,
  getVictimSnapshot,
  hashPassword,
  initDatabase,
  insertAuditLog,
  insertSecurityEvent,
  IS_PRODUCTION,
  type JwtPayload,
  ROLE_PERMISSION_MATRIX,
  signToken,
  verifyPassword,
  verifyToken,
} from './server/db.ts';
import {
  addOrchestrationEvent,
  computeRoute,
  escalateExpiredCrashConfirmations,
  evaluateCrashSense,
  findBestAmbulance,
  findBestHospital,
  formatCrashEvent,
  getOrchestrationWithEvents,
  haversineKm,
  recommendHospitals,
  triggerEmergencyOrchestration,
} from './server/engines.ts';

dotenv.config();
initDatabase();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '1mb' }));

// In-memory login rate limiter (5 failed attempts per 60s window per email/IP)
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(key: string): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || entry.resetAt < now) {
    return true;
  }
  return entry.count < 5;
}

function recordFailedLogin(key: string): void {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || entry.resetAt < now) {
    loginAttempts.set(key, { count: 1, resetAt: now + 60_000 });
  } else {
    entry.count += 1;
  }
}

interface AuthedRequest extends Request {
  authUser?: ReturnType<typeof getUserProfileByRow>;
}

function requireAuth(permission?: string) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const decoded = verifyToken(token);
    if (!decoded) {
      insertSecurityEvent('INVALID_TOKEN', 'Rejected invalid or expired Bearer token.');
      res.status(401).json({ error: 'Invalid or expired token.' });
      return;
    }
    const row = db
      .prepare('SELECT * FROM users WHERE user_id = ?')
      .get(decoded.sub) as Record<string, unknown> | undefined;
    if (!row || String(row.status) !== 'ACTIVE') {
      res.status(401).json({ error: 'Account inactive or not found.' });
      return;
    }
    const profile = getUserProfileByRow(row);
    if (permission && !profile.permissions.includes(permission)) {
      insertSecurityEvent(
        'RBAC_FORBIDDEN',
        `User ${profile.user_id} (${profile.role}) denied permission ${permission}`,
        profile.organization_id,
        profile.user_id,
        profile.email,
      );
      res.status(403).json({ error: `Permission ${permission} is required.` });
      return;
    }
    req.authUser = profile;
    next();
  };
}

function resolveTargetOrg(req: AuthedRequest): string {
  const user = req.authUser!;
  const requestedOrg =
    (typeof req.query.organization_id === 'string' && req.query.organization_id.trim()) ||
    (typeof req.body?.organization_id === 'string' && req.body.organization_id.trim()) ||
    '';
  if (user.role === 'SUPER_ADMIN' && requestedOrg) {
    return requestedOrg;
  }
  return user.organization_id;
}

function assertOrgAccess(
  user: NonNullable<AuthedRequest['authUser']>,
  recordOrgId: string,
  resourceName: string,
): boolean {
  if (user.role === 'SUPER_ADMIN') return true;
  if (user.organization_id !== recordOrgId) {
    insertSecurityEvent(
      'TENANT_ACCESS_DENIED',
      `Cross-organization access blocked on ${resourceName} (${recordOrgId}) for user in ${user.organization_id}`,
      user.organization_id,
      user.user_id,
      user.email,
    );
    return false;
  }
  return true;
}

function formatHospitalRow(r: Record<string, unknown>) {
  return {
    ...r,
    oxygen_available: Boolean(r.oxygen_available),
    ot_available: Boolean(r.ot_available),
    blood_bank_available: Boolean(r.blood_bank_available),
  };
}

function formatIncidentRow(r: Record<string, unknown>) {
  const victimUserId = r.victim_user_id ? String(r.victim_user_id) : null;
  return {
    ...r,
    is_simulation: Boolean(r.is_simulation),
    crash_sensor_triggered: Boolean(r.crash_sensor_triggered),
    victim_snapshot: getVictimSnapshot(victimUserId),
  };
}

function getFirstAidReportsForIncident(incidentId: string) {
  const rows = db
    .prepare('SELECT * FROM first_aid_reports WHERE incident_id = ? ORDER BY created_at DESC LIMIT 10')
    .all(incidentId) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    ...r,
    structured_summary: JSON.parse(String(r.structured_summary_json || '{}')),
    safe_actions: JSON.parse(String(r.safe_actions_json || '[]')),
  }));
}

// --- WebSocket Server ---
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
const wsClients = new Map<WebSocket, { userId: string; role: string; organizationId: string }>();

server.on('upgrade', (req, socket, head) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname === '/ws') {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    } else if (IS_PRODUCTION) {
      socket.destroy();
    }
  } catch {
    socket.destroy();
  }
});

wss.on('connection', (ws, req) => {
  try {
    const url = new URL(req.url || '/ws', 'http://localhost');
    const token = url.searchParams.get('token') || '';
    const decoded: JwtPayload | null = token ? verifyToken(token) : null;
    if (!decoded) {
      ws.close(4001, 'Unauthorized');
      return;
    }
    wsClients.set(ws, {
      userId: decoded.sub,
      role: decoded.role,
      organizationId: decoded.organization_id,
    });
    ws.send(JSON.stringify({ type: 'ws:connected', organization_id: decoded.organization_id }));
    ws.on('close', () => wsClients.delete(ws));
  } catch {
    ws.close(4000, 'Bad WebSocket request');
  }
});

function broadcastOrgEvent(organizationId: string, type: string, payload: Record<string, unknown> = {}) {
  const message = JSON.stringify({
    type,
    organization_id: organizationId,
    timestamp: new Date().toISOString(),
    ...payload,
  });
  for (const [client, meta] of wsClients.entries()) {
    if (client.readyState === WebSocket.OPEN) {
      if (meta.role === 'SUPER_ADMIN' || meta.organizationId === organizationId) {
        client.send(message);
      }
    }
  }
}

// Background watchdog for medium-severity / possible-crash countdown auto-escalation
setInterval(() => {
  void escalateExpiredCrashConfirmations((orgId, incidentId) => {
    broadcastOrgEvent(orgId, 'incident:updated', { incident_id: incidentId, auto_escalated: true });
    broadcastOrgEvent(orgId, 'orchestration:updated', { incident_id: incidentId });
  });
}, 10_000);

// --- System & Auth Routes ---
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'RescueNet AI Platform',
    version: '2.0.0',
    environment: ENVIRONMENT,
    database: 'sqlite_ready',
    ws_clients: wsClients.size,
    gemini_configured: Boolean((process.env.GEMINI_API_KEY || '').trim() && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
    google_maps_configured: Boolean(
      (process.env.GOOGLE_MAPS_API_KEY || '').trim() && process.env.GOOGLE_MAPS_API_KEY !== 'MY_GOOGLE_MAPS_API_KEY',
    ),
    sms_webhook_configured: Boolean((process.env.RESCUENET_SMS_WEBHOOK_URL || '').trim()),
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/auth/bootstrap-status', (_req, res) => {
  const userCount = (db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number }).cnt;
  const superAdmin = db
    .prepare("SELECT 1 FROM users WHERE role = 'SUPER_ADMIN' AND status = 'ACTIVE' LIMIT 1")
    .get();
  const orgs = db.prepare('SELECT * FROM organizations ORDER BY created_at ASC').all();
  res.json({
    environment: ENVIRONMENT,
    is_production: IS_PRODUCTION,
    demo_mode_enabled: false,
    admin_password_claimed: Boolean(superAdmin),
    has_users: userCount > 0,
    organizations: orgs,
  });
});

app.post('/api/auth/bootstrap-admin', (req, res) => {
  const {
    password,
    email,
    display_name,
    organization_name,
    organization_region,
  } = req.body as {
    password?: string;
    email?: string;
    display_name?: string;
    organization_name?: string;
    organization_region?: string;
  };
  if (!password || password.length < 8) {
    res.status(400).json({ error: 'Choose an admin password of at least 8 characters.' });
    return;
  }

  const existingSuper = db
    .prepare("SELECT 1 FROM users WHERE role = 'SUPER_ADMIN' AND status = 'ACTIVE' LIMIT 1")
    .get();
  if (existingSuper) {
    res.status(409).json({ error: 'Platform administrator has already been initialized.' });
    return;
  }

  const cleanEmail = (email || 'admin@rescuenet.local').trim().toLowerCase();
  if (!cleanEmail.includes('@')) {
    res.status(400).json({ error: 'Valid administrator email is required.' });
    return;
  }
  const cleanName = (display_name || 'Platform Administrator').trim();
  const now = new Date().toISOString();

  let orgRow = db.prepare('SELECT organization_id FROM organizations ORDER BY created_at ASC LIMIT 1').get() as
    | { organization_id: string }
    | undefined;
  let orgId = orgRow?.organization_id;
  if (!orgId) {
    orgId = 'ORG-MAIN';
    db.prepare('INSERT INTO organizations (organization_id, name, region, created_at) VALUES (?, ?, ?, ?)').run(
      orgId,
      (organization_name || 'Primary EMS Network').trim(),
      (organization_region || 'Primary Region').trim(),
      now,
    );
  }

  const dup = db.prepare('SELECT 1 FROM users WHERE LOWER(email) = ?').get(cleanEmail);
  if (dup) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }

  const userId = `USR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const hashed = hashPassword(password);
  db.prepare(
    `INSERT INTO users (
      user_id, email, display_name, password_hash, organization_id, role, ambulance_id, hospital_id, volunteer_id, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'SUPER_ADMIN', NULL, NULL, NULL, 'ACTIVE', ?, ?)`,
  ).run(userId, cleanEmail, cleanName, hashed, orgId, now, now);

  insertSecurityEvent('ADMIN_BOOTSTRAPPED', `Initial platform administrator ${cleanEmail} initialized.`, orgId, userId, cleanEmail);
  const updated = db.prepare('SELECT * FROM users WHERE user_id = ?').get(userId) as Record<string, unknown>;
  const profile = getUserProfileByRow(updated);
  const token = signToken({
    sub: profile.user_id,
    email: profile.email,
    role: profile.role,
    organization_id: profile.organization_id,
    ambulance_id: profile.ambulance_id,
    hospital_id: profile.hospital_id,
    volunteer_id: profile.volunteer_id,
  });
  res.json({
    access_token: token,
    token_type: 'Bearer',
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    user: profile,
  });
});

app.post('/api/auth/register', (req, res) => {
  const {
    email,
    display_name,
    password,
    role,
    organization_id,
    organization_name,
    organization_region,
    phone,
    blood_group,
    ambulance_registration,
    ambulance_type,
    ambulance_capabilities,
    hospital_name,
    hospital_address,
    latitude,
    longitude,
    skills,
  } = req.body as {
    email?: string;
    display_name?: string;
    password?: string;
    role?: string;
    organization_id?: string;
    organization_name?: string;
    organization_region?: string;
    phone?: string;
    blood_group?: string;
    ambulance_registration?: string;
    ambulance_type?: string;
    ambulance_capabilities?: string;
    hospital_name?: string;
    hospital_address?: string;
    latitude?: number;
    longitude?: number;
    skills?: string;
  };

  const cleanEmail = (email || '').trim().toLowerCase();
  const cleanName = (display_name || '').trim();
  const targetRole = (role || 'PUBLIC_USER').trim().toUpperCase();
  const allowedSelfRoles = ['PUBLIC_USER', 'VOLUNTEER', 'AMBULANCE_DRIVER', 'HOSPITAL_CLINICIAN'];

  if (!cleanEmail || !cleanEmail.includes('@') || !cleanName || !password || password.length < 8) {
    res.status(400).json({ error: 'Valid email, full name, and password (>= 8 chars) are required.' });
    return;
  }
  if (!allowedSelfRoles.includes(targetRole)) {
    res.status(403).json({ error: `Self-registration is not allowed for privileged role ${targetRole}.` });
    return;
  }

  const now = new Date().toISOString();
  let orgId = (organization_id || '').trim();
  if (!orgId || orgId === '__NEW__') {
    const cleanOrgName = (organization_name || '').trim();
    if (cleanOrgName) {
      orgId = `ORG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      db.prepare('INSERT INTO organizations (organization_id, name, region, created_at) VALUES (?, ?, ?, ?)').run(
        orgId,
        cleanOrgName,
        (organization_region || 'Primary Region').trim(),
        now,
      );
    } else {
      const existingOrg = db.prepare('SELECT organization_id FROM organizations ORDER BY created_at ASC LIMIT 1').get() as
        | { organization_id: string }
        | undefined;
      if (existingOrg) {
        orgId = existingOrg.organization_id;
      } else {
        orgId = 'ORG-MAIN';
        db.prepare('INSERT INTO organizations (organization_id, name, region, created_at) VALUES (?, ?, ?, ?)').run(
          orgId,
          'Primary EMS Network',
          'Primary Region',
          now,
        );
      }
    }
  } else {
    const orgExists = db.prepare('SELECT 1 FROM organizations WHERE organization_id = ?').get(orgId);
    if (!orgExists) {
      res.status(400).json({ error: 'Selected organization does not exist.' });
      return;
    }
  }

  const dup = db.prepare('SELECT 1 FROM users WHERE LOWER(email) = ?').get(cleanEmail);
  if (dup) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }

  const userId = `USR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const cleanPhone = (phone || '').trim();
  const lat = typeof latitude === 'number' && Number.isFinite(latitude) ? latitude : 0;
  const lon = typeof longitude === 'number' && Number.isFinite(longitude) ? longitude : 0;

  let ambulanceId: string | null = null;
  let hospitalId: string | null = null;
  let volunteerId: string | null = null;

  if (targetRole === 'AMBULANCE_DRIVER') {
    ambulanceId = `AMB-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    db.prepare(
      `INSERT INTO ambulances (
        ambulance_id, organization_id, callsign, registration_number, ambulance_type, capabilities,
        contact_phone, status, latitude, longitude, driver_name, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'AVAILABLE', ?, ?, ?, ?)`,
    ).run(
      ambulanceId,
      orgId,
      `Unit-${ambulanceId.slice(-4)}`,
      (ambulance_registration || ambulanceId).trim(),
      (ambulance_type || 'ALS').trim(),
      (ambulance_capabilities || 'Oxygen, Defibrillator, Trauma Kit').trim(),
      cleanPhone,
      lat,
      lon,
      cleanName,
      now,
    );
  } else if (targetRole === 'HOSPITAL_CLINICIAN') {
    hospitalId = `HOSP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    db.prepare(
      `INSERT INTO hospitals (
        hospital_id, organization_id, name, address, zone, contact_phone, latitude, longitude,
        readiness, ed_status, trauma_level, specialties, total_beds, available_beds, icu_total,
        icu_available, trauma_bays_total, trauma_bays_available, ventilators_available,
        oxygen_available, ot_available, blood_bank_available, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'READY', 'OPEN', 'LEVEL_2_TRAUMA', 'Emergency & Trauma Care', 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, ?)`,
    ).run(
      hospitalId,
      orgId,
      (hospital_name || `${cleanName} Medical Center`).trim(),
      (hospital_address || 'Address pending update').trim(),
      'Primary Zone',
      cleanPhone,
      lat,
      lon,
      now,
    );
  } else if (targetRole === 'VOLUNTEER') {
    volunteerId = `VOL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  }

  db.prepare(
    `INSERT INTO users (
      user_id, email, display_name, password_hash, organization_id, role, ambulance_id, hospital_id, volunteer_id, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
  ).run(
    userId,
    cleanEmail,
    cleanName,
    hashPassword(password),
    orgId,
    targetRole,
    ambulanceId,
    hospitalId,
    volunteerId,
    now,
    now,
  );

  if (targetRole === 'PUBLIC_USER') {
    db.prepare(
      `INSERT INTO medical_profiles (
        user_id, full_name, phone, blood_group, allergies, conditions, medications, medical_notes, location_consent, updated_at
      ) VALUES (?, ?, ?, ?, 'None reported', 'None reported', 'None reported', '', 1, ?)`,
    ).run(userId, cleanName, cleanPhone, (blood_group || 'UNKNOWN').trim().toUpperCase(), now);
  } else if (targetRole === 'VOLUNTEER' && volunteerId) {
    db.prepare(
      `INSERT INTO volunteers (
        volunteer_id, user_id, organization_id, full_name, phone, skills, verified_responder,
        availability, latitude, longitude, location_consent, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 0, 'ONLINE', ?, ?, 1, ?)`,
    ).run(
      volunteerId,
      userId,
      orgId,
      cleanName,
      cleanPhone,
      (skills || 'Basic First Aid, Scene Safety').trim(),
      lat,
      lon,
      now,
    );
  }

  insertAuditLog(orgId, 'USER_SELF_REGISTERED', userId, cleanEmail, `Role=${targetRole}`);
  const created = db.prepare('SELECT * FROM users WHERE user_id = ?').get(userId) as Record<string, unknown>;
  const profile = getUserProfileByRow(created);
  const token = signToken({
    sub: profile.user_id,
    email: profile.email,
    role: profile.role,
    organization_id: profile.organization_id,
    ambulance_id: profile.ambulance_id,
    hospital_id: profile.hospital_id,
    volunteer_id: profile.volunteer_id,
  });

  res.status(201).json({
    access_token: token,
    token_type: 'Bearer',
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    user: profile,
  });
});

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body as { email?: string; password?: string };
  const cleanEmail = (email || '').trim().toLowerCase();
  if (!cleanEmail || !password) {
    res.status(400).json({ error: 'Email and password are required.' });
    return;
  }
  const rateKey = `${req.ip || 'local'}:${cleanEmail}`;
  if (!checkRateLimit(rateKey)) {
    insertSecurityEvent('RATE_LIMIT_EXCEEDED', `Login rate limit exceeded for ${cleanEmail}`, null, null, cleanEmail);
    res.status(429).json({ error: 'Too many failed login attempts. Wait 60 seconds and try again.' });
    return;
  }

  const row = db
    .prepare('SELECT * FROM users WHERE LOWER(email) = ?')
    .get(cleanEmail) as Record<string, unknown> | undefined;

  const envPass = (process.env.RESCUENET_ADMIN_PASSCODE || '').trim();
  const isEnvAdminOverride =
    Boolean(envPass) &&
    Boolean(row) &&
    String(row!.role) === 'SUPER_ADMIN' &&
    password === envPass;

  if (!row || (!isEnvAdminOverride && (!row.password_hash || !verifyPassword(password, String(row.password_hash))))) {
    recordFailedLogin(rateKey);
    insertSecurityEvent(
      'LOGIN_FAILED',
      `Failed login attempt for ${cleanEmail}`,
      row ? String(row.organization_id) : null,
      null,
      cleanEmail,
    );
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  if (String(row.status) !== 'ACTIVE') {
    res.status(403).json({ error: `Account is ${String(row.status)}.` });
    return;
  }

  const profile = getUserProfileByRow(row);
  const token = signToken({
    sub: profile.user_id,
    email: profile.email,
    role: profile.role,
    organization_id: profile.organization_id,
    ambulance_id: profile.ambulance_id,
    hospital_id: profile.hospital_id,
    volunteer_id: profile.volunteer_id,
  });

  insertAuditLog(profile.organization_id, 'USER_LOGIN', profile.user_id, profile.email, `Role=${profile.role}`);
  res.json({
    access_token: token,
    token_type: 'Bearer',
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    user: profile,
  });
});

app.post('/api/auth/demo-session', (_req, res) => {
  res.status(403).json({ error: 'Demo quick-switch has been disabled. Please sign in or create an account.' });
});

app.get('/api/auth/me', requireAuth(), (req: AuthedRequest, res) => {
  res.json({ user: req.authUser });
});

app.get('/api/demo-profiles', (_req, res) => {
  res.json({ profiles: [] });
});

// --- Victim Medical Profile & Emergency Contacts ---
app.get('/api/profile/medical', requireAuth('profile:manage'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  let row = db.prepare('SELECT * FROM medical_profiles WHERE user_id = ?').get(user.user_id) as
    | Record<string, unknown>
    | undefined;
  if (!row) {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO medical_profiles (
        user_id, full_name, phone, blood_group, allergies, conditions, medications, medical_notes, location_consent, updated_at
      ) VALUES (?, ?, '', '', '', '', '', '', 0, ?)`,
    ).run(user.user_id, user.display_name, now);
    row = db.prepare('SELECT * FROM medical_profiles WHERE user_id = ?').get(user.user_id) as Record<string, unknown>;
  }
  res.json({
    profile: {
      ...row,
      location_consent: Boolean(row.location_consent),
    },
  });
});

app.put('/api/profile/medical', requireAuth('profile:manage'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const {
    full_name,
    phone,
    blood_group,
    allergies,
    conditions,
    medications,
    medical_notes,
    location_consent,
  } = req.body as {
    full_name?: string;
    phone?: string;
    blood_group?: string;
    allergies?: string;
    conditions?: string;
    medications?: string;
    medical_notes?: string;
    location_consent?: boolean;
  };
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO medical_profiles (
      user_id, full_name, phone, blood_group, allergies, conditions, medications, medical_notes, location_consent, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      full_name = excluded.full_name,
      phone = excluded.phone,
      blood_group = excluded.blood_group,
      allergies = excluded.allergies,
      conditions = excluded.conditions,
      medications = excluded.medications,
      medical_notes = excluded.medical_notes,
      location_consent = excluded.location_consent,
      updated_at = excluded.updated_at`,
  ).run(
    user.user_id,
    (full_name || user.display_name).trim(),
    (phone || '+91-90000-00000').trim(),
    (blood_group || 'UNKNOWN').trim().toUpperCase(),
    (allergies || 'None reported').trim(),
    (conditions || 'None reported').trim(),
    (medications || 'None reported').trim(),
    (medical_notes || '').trim(),
    location_consent === false ? 0 : 1,
    now,
  );
  insertAuditLog(user.organization_id, 'MEDICAL_PROFILE_UPDATED', user.user_id, user.email, 'Updated victim medical profile');
  const updated = db.prepare('SELECT * FROM medical_profiles WHERE user_id = ?').get(user.user_id) as Record<string, unknown>;
  res.json({ profile: { ...updated, location_consent: Boolean(updated.location_consent) } });
});

app.get('/api/profile/contacts', requireAuth('profile:manage'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const rows = db
    .prepare('SELECT * FROM emergency_contacts WHERE user_id = ? ORDER BY priority_order ASC, created_at ASC')
    .all(user.user_id) as Array<Record<string, unknown>>;
  res.json({
    contacts: rows.map((r) => ({ ...r, notify_on_critical: Boolean(r.notify_on_critical) })),
  });
});

app.post('/api/profile/contacts', requireAuth('profile:manage'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const { name, relationship, phone, priority_order, notify_on_critical } = req.body as {
    name?: string;
    relationship?: string;
    phone?: string;
    priority_order?: number;
    notify_on_critical?: boolean;
  };
  if (!name?.trim() || !phone?.trim()) {
    res.status(400).json({ error: 'Contact name and phone number are required.' });
    return;
  }
  const cid = `CNT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO emergency_contacts (
      contact_id, user_id, organization_id, name, relationship, phone, priority_order, notify_on_critical, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    cid,
    user.user_id,
    user.organization_id,
    name.trim(),
    (relationship || 'Family').trim(),
    phone.trim(),
    Number.isFinite(priority_order) ? Number(priority_order) : 1,
    notify_on_critical === false ? 0 : 1,
    now,
  );
  insertAuditLog(user.organization_id, 'EMERGENCY_CONTACT_ADDED', cid, user.email, `Added ${name.trim()}`);
  const created = db.prepare('SELECT * FROM emergency_contacts WHERE contact_id = ?').get(cid) as Record<string, unknown>;
  res.status(201).json({ contact: { ...created, notify_on_critical: Boolean(created.notify_on_critical) } });
});

app.delete('/api/profile/contacts/:contactId', requireAuth('profile:manage'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const existing = db
    .prepare('SELECT * FROM emergency_contacts WHERE contact_id = ?')
    .get(req.params.contactId) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Emergency contact not found.' });
    return;
  }
  if (String(existing.user_id) !== user.user_id && user.role !== 'SUPER_ADMIN') {
    res.status(403).json({ error: 'Cannot delete another user’s contact.' });
    return;
  }
  db.prepare('DELETE FROM emergency_contacts WHERE contact_id = ?').run(req.params.contactId);
  res.json({ ok: true });
});

// --- CrashSense & Public SOS ---
app.post('/api/crash-sense/evaluate', requireAuth('crash_sense:evaluate'), async (req: AuthedRequest, res) => {
  try {
    const user = req.authUser!;
    const orgId = resolveTargetOrg(req);
    const { event, linkedIncident, deduplicated } = evaluateCrashSense(req.body, orgId, user.user_id);

    let orchestration = null;
    if (linkedIncident && !deduplicated) {
      orchestration = await triggerEmergencyOrchestration({
        organizationId: orgId,
        incidentId: String(linkedIncident.incident_id),
        triggerType: `CRASHSENSE_${event.classification}`,
        actor: user.email,
        crashEventId: event.event_id,
        isSimulation: event.is_simulation,
      });
    } else if (linkedIncident) {
      const existingOrch = db
        .prepare('SELECT orchestration_id FROM orchestration_workflows WHERE incident_id = ?')
        .get(String(linkedIncident.incident_id)) as { orchestration_id: string } | undefined;
      if (existingOrch) orchestration = getOrchestrationWithEvents(existingOrch.orchestration_id);
    }

    const refreshedIncidentRow = linkedIncident
      ? (db
          .prepare('SELECT * FROM incidents WHERE incident_id = ?')
          .get(String(linkedIncident.incident_id)) as Record<string, unknown> | undefined)
      : undefined;

    broadcastOrgEvent(orgId, 'incident:updated', { event_id: event.event_id });
    res.json({
      event,
      linked_incident: refreshedIncidentRow ? formatIncidentRow(refreshedIncidentRow) : null,
      orchestration,
      deduplicated,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'CrashSense evaluation failed.' });
  }
});

app.post('/api/crash-sense/events/:eventId/confirm', requireAuth('crash_sense:evaluate'), async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const eventRow = db
    .prepare('SELECT * FROM crash_sense_events WHERE event_id = ?')
    .get(req.params.eventId) as Record<string, unknown> | undefined;
  if (!eventRow) {
    res.status(404).json({ error: 'CrashSense event not found.' });
    return;
  }
  if (!assertOrgAccess(user, String(eventRow.organization_id), 'crash_sense_event')) {
    res.status(403).json({ error: 'Organization access denied.' });
    return;
  }
  if (String(eventRow.confirmation_status) !== 'PENDING_CONFIRMATION') {
    const updated = db.prepare('SELECT * FROM crash_sense_events WHERE event_id = ?').get(req.params.eventId) as Record<string, unknown>;
    res.json({
      event: formatCrashEvent(updated),
      linked_incident_id: updated.linked_incident_id ? String(updated.linked_incident_id) : null,
      orchestration: null,
    });
    return;
  }

  const { decision } = req.body as { decision?: 'CONFIRM' | 'DISMISS' };
  const now = new Date().toISOString();
  if (decision === 'DISMISS') {
    db.prepare("UPDATE crash_sense_events SET confirmation_status = 'DISMISSED' WHERE event_id = ?").run(
      req.params.eventId,
    );
    insertAuditLog(
      String(eventRow.organization_id),
      'CRASHSENSE_FALSE_ALARM_DISMISSED',
      req.params.eventId,
      user.email,
      'Victim confirmed safe during countdown.',
    );
    const updated = db.prepare('SELECT * FROM crash_sense_events WHERE event_id = ?').get(req.params.eventId) as Record<string, unknown>;
    res.json({ event: formatCrashEvent(updated), linked_incident_id: null, orchestration: null });
    return;
  }

  const incId = `INC-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const priority = String(eventRow.classification) === 'MEDIUM_SEVERITY' ? 'HIGH' : 'MEDIUM';
  db.prepare(
    `INSERT INTO incidents (
      incident_id, organization_id, victim_user_id, status, priority, latitude, longitude, speed, impact_score,
      airbag_status, crash_sensor_triggered, source, is_simulation, disclaimer, notes, created_at, updated_at
    ) VALUES (?, ?, ?, 'INCIDENT_CREATED', ?, ?, ?, 0, ?, 'unknown', 0, 'crash_sense_confirmed', ?, ?, ?, ?, ?)`,
  ).run(
    incId,
    String(eventRow.organization_id),
    eventRow.user_id ? String(eventRow.user_id) : user.user_id,
    priority,
    Number(eventRow.latitude ?? 0),
    Number(eventRow.longitude ?? 0),
    Number(eventRow.score || 45),
    Number(eventRow.is_simulation),
    `Confirmed ${String(eventRow.classification)} event escalated to emergency queue.`,
    `User confirmed CrashSense event ${req.params.eventId}.`,
    now,
    now,
  );
  db.prepare(
    "UPDATE crash_sense_events SET confirmation_status = 'CONFIRMED', linked_incident_id = ? WHERE event_id = ?",
  ).run(incId, req.params.eventId);

  const orchestration = await triggerEmergencyOrchestration({
    organizationId: String(eventRow.organization_id),
    incidentId: incId,
    triggerType: 'CRASHSENSE_CONFIRMED',
    actor: user.email,
    crashEventId: req.params.eventId,
    isSimulation: Boolean(eventRow.is_simulation),
  });
  broadcastOrgEvent(String(eventRow.organization_id), 'incident:updated', { incident_id: incId });
  const updated = db.prepare('SELECT * FROM crash_sense_events WHERE event_id = ?').get(req.params.eventId) as Record<string, unknown>;
  res.json({ event: formatCrashEvent(updated), linked_incident_id: incId, orchestration });
});

app.get('/api/crash-sense/events', requireAuth('crash_sense:read'), (req: AuthedRequest, res) => {
  const orgId = resolveTargetOrg(req);
  const rows = db
    .prepare('SELECT * FROM crash_sense_events WHERE organization_id = ? ORDER BY timestamp DESC LIMIT 50')
    .all(orgId) as Array<Record<string, unknown>>;
  res.json({ events: rows.map(formatCrashEvent) });
});

app.post('/api/incidents/sos', requireAuth('incident:simulate'), async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orgId = resolveTargetOrg(req);
  const { latitude, longitude, notes, is_simulation } = req.body as {
    latitude?: number;
    longitude?: number;
    notes?: string;
    is_simulation?: boolean;
  };
  if (typeof latitude !== 'number' || !Number.isFinite(latitude) || typeof longitude !== 'number' || !Number.isFinite(longitude)) {
    res.status(400).json({ error: 'Valid numeric latitude and longitude are required.' });
    return;
  }
  const lat = latitude;
  const lon = longitude;
  const now = new Date().toISOString();
  const incId = `SOS-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  db.prepare(
    `INSERT INTO incidents (
      incident_id, organization_id, victim_user_id, status, priority, latitude, longitude, speed, impact_score,
      airbag_status, crash_sensor_triggered, source, is_simulation, disclaimer, notes, created_at, updated_at
    ) VALUES (?, ?, ?, 'INCIDENT_CREATED', 'CRITICAL', ?, ?, 0, 95.0, 'unknown', 0, 'manual_sos', ?, ?, ?, ?, ?)`,
  ).run(
    incId,
    orgId,
    user.user_id,
    lat,
    lon,
    is_simulation === false ? 0 : 1,
    'Manual SOS operates independently of Gemini AI.',
    notes || 'Manual SOS triggered from RescueNet Responder App.',
    now,
    now,
  );

  insertAuditLog(orgId, 'MANUAL_SOS_CREATED', incId, user.email, `Coordinates (${lat.toFixed(4)}, ${lon.toFixed(4)})`);

  const orchestration = await triggerEmergencyOrchestration({
    organizationId: orgId,
    incidentId: incId,
    triggerType: 'MANUAL_SOS',
    actor: user.email,
    isSimulation: is_simulation !== false,
  });

  const incident = db.prepare('SELECT * FROM incidents WHERE incident_id = ?').get(incId) as Record<string, unknown>;
  broadcastOrgEvent(orgId, 'incident:updated', { incident_id: incId });
  res.status(201).json({
    incident: formatIncidentRow(incident),
    orchestration,
  });
});

app.get('/api/incidents', requireAuth(), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orgId = resolveTargetOrg(req);
  const rows =
    user.role === 'SUPER_ADMIN' && !req.query.organization_id
      ? (db.prepare('SELECT * FROM incidents ORDER BY created_at DESC LIMIT 100').all() as Array<Record<string, unknown>>)
      : (db
          .prepare('SELECT * FROM incidents WHERE organization_id = ? ORDER BY created_at DESC LIMIT 100')
          .all(orgId) as Array<Record<string, unknown>>);
  res.json({
    incidents: rows.map(formatIncidentRow),
  });
});

app.get('/api/incidents/:incidentId', requireAuth(), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const row = db
    .prepare('SELECT * FROM incidents WHERE incident_id = ?')
    .get(req.params.incidentId) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'Incident not found.' });
    return;
  }
  if (!assertOrgAccess(user, String(row.organization_id), 'incident')) {
    res.status(403).json({ error: 'Organization access denied.' });
    return;
  }
  res.json({ incident: formatIncidentRow(row) });
});

app.patch('/api/incidents/:incidentId/status', requireAuth('incident:update_status'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const row = db
    .prepare('SELECT * FROM incidents WHERE incident_id = ?')
    .get(req.params.incidentId) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'Incident not found.' });
    return;
  }
  if (!assertOrgAccess(user, String(row.organization_id), 'incident')) {
    res.status(403).json({ error: 'Organization access denied.' });
    return;
  }
  const { status: nextStatus } = req.body as { status?: string };
  if (!nextStatus) {
    res.status(400).json({ error: 'Status is required.' });
    return;
  }
  const now = new Date().toISOString();
  db.prepare('UPDATE incidents SET status = ?, updated_at = ? WHERE incident_id = ?').run(
    nextStatus,
    now,
    req.params.incidentId,
  );
  insertAuditLog(String(row.organization_id), 'INCIDENT_STATUS_UPDATED', req.params.incidentId, user.email, `Status -> ${nextStatus}`);
  broadcastOrgEvent(String(row.organization_id), 'incident:updated', { incident_id: req.params.incidentId });
  const updated = db.prepare('SELECT * FROM incidents WHERE incident_id = ?').get(req.params.incidentId) as Record<string, unknown>;
  res.json({ incident: formatIncidentRow(updated) });
});

// --- SMS & Admin Relay Notifications ---
app.get('/api/sms-notifications', requireAuth(), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orgId = resolveTargetOrg(req);
  const incidentId = typeof req.query.incident_id === 'string' ? req.query.incident_id.trim() : '';

  let rows: Array<Record<string, unknown>>;
  if (incidentId) {
    rows = db
      .prepare('SELECT * FROM sms_notifications WHERE incident_id = ? AND organization_id = ? ORDER BY created_at DESC')
      .all(incidentId, orgId) as Array<Record<string, unknown>>;
  } else if (user.role === 'SUPER_ADMIN' && !req.query.organization_id) {
    rows = db.prepare('SELECT * FROM sms_notifications ORDER BY created_at DESC LIMIT 100').all() as Array<
      Record<string, unknown>
    >;
  } else {
    rows = db
      .prepare('SELECT * FROM sms_notifications WHERE organization_id = ? ORDER BY created_at DESC LIMIT 100')
      .all(orgId) as Array<Record<string, unknown>>;
  }
  res.json({ notifications: rows });
});

app.post('/api/admin/sms/:notificationId/acknowledge', requireAuth('admin:monitoring'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const row = db
    .prepare('SELECT * FROM sms_notifications WHERE notification_id = ?')
    .get(req.params.notificationId) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'Notification not found.' });
    return;
  }
  if (!assertOrgAccess(user, String(row.organization_id), 'sms_notification')) {
    res.status(403).json({ error: 'Organization access denied.' });
    return;
  }
  const now = new Date().toISOString();
  db.prepare("UPDATE sms_notifications SET delivery_status = 'ACKNOWLEDGED', acknowledged_at = ? WHERE notification_id = ?").run(
    now,
    req.params.notificationId,
  );
  insertAuditLog(
    String(row.organization_id),
    'SMS_NOTIFICATION_ACKNOWLEDGED',
    req.params.notificationId,
    user.email,
    `Acknowledged alert for ${String(row.incident_id)}`,
  );
  broadcastOrgEvent(String(row.organization_id), 'sms:acknowledged', { notification_id: req.params.notificationId });
  const updated = db.prepare('SELECT * FROM sms_notifications WHERE notification_id = ?').get(req.params.notificationId);
  res.json({ notification: updated });
});

// --- RescueMesh Relay & Volunteer Network ---
app.post('/api/rescue-mesh/relay', requireAuth('rescue_mesh:relay'), async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orgId = resolveTargetOrg(req);
  const packet = req.body as {
    packet_id: string;
    incident_id: string;
    sender_device_id: string;
    created_at: string;
    latitude: number;
    longitude: number;
    severity: string;
    classification: string;
    hop_count: number;
    ttl: number;
    transport_mode: string;
    is_simulation?: boolean;
    encryption_metadata?: { algorithm?: string; nonce_b64?: string; key_id?: string };
    ciphertext_b64?: string;
  };

  const payloadBytes = Buffer.byteLength(JSON.stringify(packet), 'utf8');
  if (payloadBytes > 16384) {
    res.status(400).json({ error: 'RescueMesh packet exceeds 16384 byte limit.' });
    return;
  }
  if (!packet.packet_id || !packet.created_at || packet.hop_count > packet.ttl) {
    res.status(400).json({ error: 'Invalid packet_id, created_at, or hop_count > ttl.' });
    return;
  }
  if (packet.encryption_metadata?.algorithm !== 'AES-256-GCM' || !packet.encryption_metadata?.nonce_b64 || !packet.ciphertext_b64) {
    res.status(400).json({ error: 'Valid AES-256-GCM encryption_metadata and ciphertext_b64 are required.' });
    return;
  }

  const existing = db
    .prepare('SELECT * FROM rescue_mesh_packets WHERE packet_id = ?')
    .get(packet.packet_id) as Record<string, unknown> | undefined;

  const now = new Date().toISOString();
  if (existing) {
    db.prepare('UPDATE rescue_mesh_packets SET duplicate_count = duplicate_count + 1 WHERE packet_id = ?').run(
      packet.packet_id,
    );
    const updated = db.prepare('SELECT * FROM rescue_mesh_packets WHERE packet_id = ?').get(packet.packet_id) as Record<
      string,
      unknown
    >;
    res.json({ outcome: 'DEDUPLICATED', packet: formatPacket(updated), orchestration: null });
    return;
  }

  const ageSec = (Date.now() - new Date(packet.created_at).getTime()) / 1000;
  const isExpired = Number.isNaN(ageSec) || ageSec > 3600 || packet.ttl <= 0;
  const deliveryStatus = isExpired ? 'EXPIRED' : 'ACKNOWLEDGED';

  db.prepare(
    `INSERT INTO rescue_mesh_packets (
      packet_id, organization_id, incident_id, sender_device_id, created_at, latitude, longitude,
      severity, classification, hop_count, ttl, delivery_status, transport_mode, is_simulation,
      duplicate_count, relayed_by, acknowledged_at, encryption_metadata_json, ciphertext_b64
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
  ).run(
    packet.packet_id,
    orgId,
    packet.incident_id,
    packet.sender_device_id,
    packet.created_at,
    Number(packet.latitude ?? 0),
    Number(packet.longitude ?? 0),
    packet.severity || 'CRITICAL',
    packet.classification || 'OFFLINE_SOS',
    packet.hop_count,
    packet.ttl,
    deliveryStatus,
    packet.transport_mode || 'WEB_QUEUE_RELAY',
    packet.is_simulation === false ? 0 : 1,
    user.email,
    isExpired ? null : now,
    JSON.stringify(packet.encryption_metadata),
    packet.ciphertext_b64,
  );

  let orchestration = null;
  if (!isExpired) {
    const existingInc = db.prepare('SELECT 1 FROM incidents WHERE incident_id = ?').get(packet.incident_id);
    if (!existingInc) {
      db.prepare(
        `INSERT INTO incidents (
          incident_id, organization_id, victim_user_id, status, priority, latitude, longitude, speed, impact_score,
          airbag_status, crash_sensor_triggered, source, is_simulation, disclaimer, notes, created_at, updated_at
        ) VALUES (?, ?, ?, 'INCIDENT_CREATED', ?, ?, ?, 0, 88.0, 'unknown', 0, 'rescue_mesh_relay', ?, ?, ?, ?, ?)`,
      ).run(
        packet.incident_id,
        orgId,
        user.user_id,
        packet.severity || 'CRITICAL',
        Number(packet.latitude ?? 0),
        Number(packet.longitude ?? 0),
        packet.is_simulation === false ? 0 : 1,
        'Relayed via RescueMesh AES-256-GCM offline queue.',
        `Relayed offline packet ${packet.packet_id} from ${packet.sender_device_id}.`,
        now,
        now,
      );
    }
    orchestration = await triggerEmergencyOrchestration({
      organizationId: orgId,
      incidentId: packet.incident_id,
      triggerType: 'RESCUEMESH_RELAY',
      actor: user.email,
      rescueMeshPacketId: packet.packet_id,
      isSimulation: packet.is_simulation !== false,
    });
  }

  insertAuditLog(orgId, 'RESCUEMESH_PACKET_RELAYED', packet.packet_id, user.email, `Status=${deliveryStatus}`);
  broadcastOrgEvent(orgId, 'rescue_mesh:relayed', { packet_id: packet.packet_id });

  const saved = db.prepare('SELECT * FROM rescue_mesh_packets WHERE packet_id = ?').get(packet.packet_id) as Record<
    string,
    unknown
  >;
  res.json({ outcome: deliveryStatus, packet: formatPacket(saved), orchestration });
});

function formatPacket(r: Record<string, unknown>) {
  return {
    ...r,
    is_simulation: Boolean(r.is_simulation),
    encryption_metadata: JSON.parse(String(r.encryption_metadata_json || '{}')),
  };
}

app.get('/api/rescue-mesh/packets', requireAuth('rescue_mesh:read'), (req: AuthedRequest, res) => {
  const orgId = resolveTargetOrg(req);
  const rows = db
    .prepare('SELECT * FROM rescue_mesh_packets WHERE organization_id = ? ORDER BY created_at DESC LIMIT 50')
    .all(orgId) as Array<Record<string, unknown>>;
  res.json({ packets: rows.map(formatPacket) });
});

// Volunteer APIs
app.get('/api/volunteers/me', requireAuth('volunteer:respond'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  let vol = db.prepare('SELECT * FROM volunteers WHERE user_id = ?').get(user.user_id) as
    | Record<string, unknown>
    | undefined;
  if (!vol) {
    const vid = user.volunteer_id || `VOL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO volunteers (
        volunteer_id, user_id, organization_id, full_name, phone, skills, verified_responder,
        availability, latitude, longitude, location_consent, updated_at
      ) VALUES (?, ?, ?, ?, '', '', 0, 'OFFLINE', 0, 0, 0, ?)`,
    ).run(vid, user.user_id, user.organization_id, user.display_name, now);
    db.prepare('UPDATE users SET volunteer_id = ? WHERE user_id = ?').run(vid, user.user_id);
    vol = db.prepare('SELECT * FROM volunteers WHERE volunteer_id = ?').get(vid) as Record<string, unknown>;
  }
  res.json({
    volunteer: {
      ...vol,
      verified_responder: Boolean(vol.verified_responder),
      location_consent: Boolean(vol.location_consent),
    },
  });
});

app.patch('/api/volunteers/me', requireAuth('volunteer:respond'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const { availability, latitude, longitude, location_consent, skills, phone } = req.body as {
    availability?: 'ONLINE' | 'OFFLINE' | 'BUSY';
    latitude?: number;
    longitude?: number;
    location_consent?: boolean;
    skills?: string;
    phone?: string;
  };
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE volunteers SET
      availability = COALESCE(?, availability),
      latitude = COALESCE(?, latitude),
      longitude = COALESCE(?, longitude),
      location_consent = COALESCE(?, location_consent),
      skills = COALESCE(?, skills),
      phone = COALESCE(?, phone),
      updated_at = ?
     WHERE user_id = ?`,
  ).run(
    availability ?? null,
    typeof latitude === 'number' && Number.isFinite(latitude) ? latitude : null,
    typeof longitude === 'number' && Number.isFinite(longitude) ? longitude : null,
    typeof location_consent === 'boolean' ? (location_consent ? 1 : 0) : null,
    skills ?? null,
    phone ?? null,
    now,
    user.user_id,
  );
  const updated = db.prepare('SELECT * FROM volunteers WHERE user_id = ?').get(user.user_id) as Record<string, unknown>;
  broadcastOrgEvent(user.organization_id, 'volunteer:updated', { volunteer_id: updated.volunteer_id });
  res.json({
    volunteer: {
      ...updated,
      verified_responder: Boolean(updated.verified_responder),
      location_consent: Boolean(updated.location_consent),
    },
  });
});

app.get('/api/volunteers/assignments', requireAuth('volunteer:discover'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orgId = resolveTargetOrg(req);

  let rows: Array<Record<string, unknown>>;
  if (user.role === 'VOLUNTEER') {
    const vol = db.prepare('SELECT volunteer_id FROM volunteers WHERE user_id = ?').get(user.user_id) as
      | { volunteer_id: string }
      | undefined;
    const vid = vol?.volunteer_id || user.volunteer_id || '';
    rows = db
      .prepare(
        `SELECT va.*, v.full_name AS volunteer_name
         FROM volunteer_assignments va
         JOIN volunteers v ON v.volunteer_id = va.volunteer_id
         WHERE va.volunteer_id = ?
         ORDER BY va.updated_at DESC LIMIT 30`,
      )
      .all(vid) as Array<Record<string, unknown>>;
  } else {
    rows = db
      .prepare(
        `SELECT va.*, v.full_name AS volunteer_name
         FROM volunteer_assignments va
         JOIN volunteers v ON v.volunteer_id = va.volunteer_id
         WHERE va.organization_id = ?
         ORDER BY va.updated_at DESC LIMIT 50`,
      )
      .all(orgId) as Array<Record<string, unknown>>;
  }

  const enriched = rows.map((r) => {
    const inc = db.prepare('SELECT * FROM incidents WHERE incident_id = ?').get(String(r.incident_id)) as
      | Record<string, unknown>
      | undefined;
    // Privacy rule: volunteer only sees necessary scene summary after request
    const safeInc = inc
      ? {
          incident_id: inc.incident_id,
          organization_id: inc.organization_id,
          status: inc.status,
          priority: inc.priority,
          latitude: inc.latitude,
          longitude: inc.longitude,
          assigned_ambulance_id: inc.assigned_ambulance_id,
          notes: r.status === 'ACCEPTED' || r.status === 'ARRIVED' ? inc.notes : 'Accepted status required for scene notes.',
          created_at: inc.created_at,
          updated_at: inc.updated_at,
          is_simulation: Boolean(inc.is_simulation),
        }
      : null;
    return { ...r, incident: safeInc };
  });

  res.json({ assignments: enriched });
});

app.post('/api/volunteers/assignments/:assignmentId/respond', requireAuth('volunteer:respond'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const row = db
    .prepare('SELECT * FROM volunteer_assignments WHERE assignment_id = ?')
    .get(req.params.assignmentId) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'Volunteer assignment not found.' });
    return;
  }
  if (!assertOrgAccess(user, String(row.organization_id), 'volunteer_assignment')) {
    res.status(403).json({ error: 'Organization access denied.' });
    return;
  }
  const { status, notes } = req.body as {
    status: 'ACCEPTED' | 'REJECTED' | 'ARRIVED' | 'COMPLETED';
    notes?: string;
  };
  if (!['ACCEPTED', 'REJECTED', 'ARRIVED', 'COMPLETED'].includes(status)) {
    res.status(400).json({ error: 'Invalid volunteer response status.' });
    return;
  }
  const now = new Date().toISOString();
  db.prepare('UPDATE volunteer_assignments SET status = ?, notes = COALESCE(?, notes), updated_at = ? WHERE assignment_id = ?').run(
    status,
    notes ?? null,
    now,
    req.params.assignmentId,
  );
  if (status === 'ACCEPTED' || status === 'ARRIVED') {
    db.prepare("UPDATE volunteers SET availability = 'BUSY', updated_at = ? WHERE volunteer_id = ?").run(
      now,
      String(row.volunteer_id),
    );
  } else if (status === 'COMPLETED' || status === 'REJECTED') {
    db.prepare("UPDATE volunteers SET availability = 'ONLINE', updated_at = ? WHERE volunteer_id = ?").run(
      now,
      String(row.volunteer_id),
    );
  }

  const orch = db
    .prepare('SELECT * FROM orchestration_workflows WHERE incident_id = ? ORDER BY updated_at DESC LIMIT 1')
    .get(String(row.incident_id)) as Record<string, unknown> | undefined;
  if (orch) {
    addOrchestrationEvent(
      String(orch.orchestration_id),
      String(row.incident_id),
      String(orch.current_stage),
      String(orch.current_stage),
      `VOLUNTEER_${status}`,
      user.email,
      `Volunteer ${String(row.volunteer_id)} updated response to ${status}.`,
    );
  }

  insertAuditLog(
    String(row.organization_id),
    'VOLUNTEER_RESPONSE',
    req.params.assignmentId,
    user.email,
    `${String(row.incident_id)} -> ${status}`,
  );
  broadcastOrgEvent(String(row.organization_id), 'volunteer:updated', {
    incident_id: String(row.incident_id),
    assignment_id: req.params.assignmentId,
  });
  const updated = db.prepare('SELECT * FROM volunteer_assignments WHERE assignment_id = ?').get(req.params.assignmentId);
  res.json({ assignment: updated });
});

app.get('/api/volunteers/nearby', requireAuth('volunteer:discover'), (req: AuthedRequest, res) => {
  const orgId = resolveTargetOrg(req);
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  const rows = db
    .prepare('SELECT * FROM volunteers WHERE organization_id = ? ORDER BY updated_at DESC')
    .all(orgId) as Array<Record<string, unknown>>;
  res.json({
    volunteers: rows.map((v) => ({
      ...v,
      verified_responder: Boolean(v.verified_responder),
      location_consent: Boolean(v.location_consent),
      distance_km:
        Number.isFinite(lat) && Number.isFinite(lon)
          ? haversineKm(lat, lon, Number(v.latitude), Number(v.longitude))
          : null,
    })),
  });
});

// --- Fleet, SafeRoute & Driver Workflow ---
app.get('/api/ambulances', requireAuth('ambulance:read'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orgId = resolveTargetOrg(req);
  const rows =
    user.role === 'SUPER_ADMIN' && !req.query.organization_id
      ? db.prepare('SELECT * FROM ambulances ORDER BY ambulance_id ASC').all()
      : db.prepare('SELECT * FROM ambulances WHERE organization_id = ? ORDER BY ambulance_id ASC').all(orgId);
  res.json({ ambulances: rows });
});

app.post('/api/ambulances', requireAuth('ambulance:register'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orgId = resolveTargetOrg(req);
  const {
    callsign,
    registration_number,
    ambulance_type,
    capabilities,
    contact_phone,
    driver_name,
    latitude,
    longitude,
  } = req.body as Record<string, unknown>;

  if (!String(callsign || '').trim() || !String(registration_number || '').trim()) {
    res.status(400).json({ error: 'Ambulance callsign and registration number are required.' });
    return;
  }

  const aid = `AMB-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO ambulances (
      ambulance_id, organization_id, callsign, registration_number, ambulance_type, capabilities,
      contact_phone, status, latitude, longitude, driver_name, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'AVAILABLE', ?, ?, ?, ?)`,
  ).run(
    aid,
    orgId,
    String(callsign).trim(),
    String(registration_number).trim(),
    String(ambulance_type || 'ALS').trim(),
    String(capabilities || 'Oxygen, Defibrillator, Trauma Kit').trim(),
    String(contact_phone || '').trim(),
    Number.isFinite(Number(latitude)) ? Number(latitude) : 0,
    Number.isFinite(Number(longitude)) ? Number(longitude) : 0,
    String(driver_name || '').trim(),
    now,
  );
  insertAuditLog(orgId, 'AMBULANCE_REGISTERED', aid, user.email, `Registered ${String(callsign).trim()}`);
  broadcastOrgEvent(orgId, 'ambulance:updated', { ambulance_id: aid });
  const created = db.prepare('SELECT * FROM ambulances WHERE ambulance_id = ?').get(aid);
  res.status(201).json({ ambulance: created });
});

app.get('/api/safe-route/assignments', requireAuth('safe_route:read'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orgId = resolveTargetOrg(req);
  const rows =
    user.role === 'SUPER_ADMIN' && !req.query.organization_id
      ? (db.prepare('SELECT * FROM safe_route_assignments ORDER BY updated_at DESC LIMIT 50').all() as Array<
          Record<string, unknown>
        >)
      : (db
          .prepare('SELECT * FROM safe_route_assignments WHERE organization_id = ? ORDER BY updated_at DESC LIMIT 50')
          .all(orgId) as Array<Record<string, unknown>>);
  res.json({
    assignments: rows.map((r) => ({
      ...r,
      is_fallback: Boolean(r.is_fallback),
      is_simulation: Boolean(r.is_simulation),
      route_geometry: JSON.parse(String(r.route_geometry_json || '[]')),
      alternative_routes: JSON.parse(String(r.alternative_routes_json || '[]')),
    })),
  });
});

app.get('/api/safe-route/hospitals/recommend', requireAuth('safe_route:read'), async (req: AuthedRequest, res) => {
  const orgId = resolveTargetOrg(req);
  const incidentId = typeof req.query.incident_id === 'string' ? req.query.incident_id.trim() : '';
  let lat = req.query.lat !== undefined ? Number(req.query.lat) : 0;
  let lon = req.query.lon !== undefined ? Number(req.query.lon) : 0;
  let inc: Record<string, unknown> | undefined;

  if (incidentId) {
    inc = db.prepare('SELECT * FROM incidents WHERE incident_id = ? AND organization_id = ?').get(incidentId, orgId) as
      | Record<string, unknown>
      | undefined;
    if (inc) {
      lat = Number(inc.latitude);
      lon = Number(inc.longitude);
    }
  }
  const recommendations = await recommendHospitals(orgId, lat, lon, inc || null);
  res.json({
    recommendations,
    limitations:
      recommendations.length === 0
        ? ['No available non-divert hospitals registered in this organization.']
        : [],
  });
});

app.get('/api/driver/:ambulanceId/assignment', requireAuth('driver:read_assignment'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const { ambulanceId } = req.params;
  const amb = db.prepare('SELECT * FROM ambulances WHERE ambulance_id = ?').get(ambulanceId) as
    | Record<string, unknown>
    | undefined;
  if (!amb) {
    res.status(404).json({ error: 'Ambulance unit not found.' });
    return;
  }
  if (!assertOrgAccess(user, String(amb.organization_id), 'ambulance')) {
    res.status(403).json({ error: 'Organization access denied.' });
    return;
  }
  if (user.role === 'AMBULANCE_DRIVER' && user.ambulance_id && user.ambulance_id !== ambulanceId) {
    insertSecurityEvent(
      'DRIVER_UNIT_DENIED',
      `Driver ${user.user_id} assigned to ${user.ambulance_id} attempted access to ${ambulanceId}`,
      user.organization_id,
      user.user_id,
      user.email,
    );
    res.status(403).json({ error: `Driver account is restricted to unit ${user.ambulance_id}.` });
    return;
  }

  const incident = db
    .prepare(
      "SELECT * FROM incidents WHERE assigned_ambulance_id = ? AND status NOT IN ('RESOLVED', 'CANCELLED') ORDER BY updated_at DESC LIMIT 1",
    )
    .get(ambulanceId) as Record<string, unknown> | undefined;

  const assignment = incident
    ? (db
        .prepare('SELECT * FROM safe_route_assignments WHERE incident_id = ? AND ambulance_id = ? ORDER BY updated_at DESC LIMIT 1')
        .get(String(incident.incident_id), ambulanceId) as Record<string, unknown> | undefined)
    : undefined;

  const hospital = incident?.assigned_hospital_id
    ? (db.prepare('SELECT * FROM hospitals WHERE hospital_id = ?').get(String(incident.assigned_hospital_id)) as
        | Record<string, unknown>
        | undefined)
    : null;

  const orchestration = incident
    ? db
        .prepare('SELECT * FROM orchestration_workflows WHERE incident_id = ? ORDER BY updated_at DESC LIMIT 1')
        .get(String(incident.incident_id))
    : null;

  const firstAidReports = incident ? getFirstAidReportsForIncident(String(incident.incident_id)) : [];

  res.json({
    ambulance: amb,
    incident: incident ? formatIncidentRow(incident) : null,
    assignment: assignment
      ? {
          ...assignment,
          is_fallback: Boolean(assignment.is_fallback),
          is_simulation: Boolean(assignment.is_simulation),
          route_geometry: JSON.parse(String(assignment.route_geometry_json || '[]')),
          alternative_routes: JSON.parse(String(assignment.alternative_routes_json || '[]')),
        }
      : null,
    hospital: hospital ? formatHospitalRow(hospital) : null,
    orchestration,
    first_aid_reports: firstAidReports,
  });
});

app.post('/api/driver/:ambulanceId/select-hospital', requireAuth('driver:update_status'), async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const { ambulanceId } = req.params;
  const { hospital_id } = req.body as { hospital_id?: string };

  const amb = db.prepare('SELECT * FROM ambulances WHERE ambulance_id = ?').get(ambulanceId) as
    | Record<string, unknown>
    | undefined;
  if (!amb || !assertOrgAccess(user, String(amb.organization_id), 'ambulance')) {
    res.status(403).json({ error: 'Ambulance access denied.' });
    return;
  }
  if (user.role === 'AMBULANCE_DRIVER' && user.ambulance_id && user.ambulance_id !== ambulanceId) {
    res.status(403).json({ error: `Driver restricted to ${user.ambulance_id}.` });
    return;
  }

  const inc = db
    .prepare(
      "SELECT * FROM incidents WHERE assigned_ambulance_id = ? AND status NOT IN ('RESOLVED', 'CANCELLED') ORDER BY updated_at DESC LIMIT 1",
    )
    .get(ambulanceId) as Record<string, unknown> | undefined;
  if (!inc) {
    res.status(404).json({ error: 'No active incident assigned to this ambulance.' });
    return;
  }

  const hosp = db
    .prepare('SELECT * FROM hospitals WHERE hospital_id = ? AND organization_id = ?')
    .get(hospital_id || '', String(amb.organization_id)) as Record<string, unknown> | undefined;
  if (!hosp) {
    res.status(404).json({ error: 'Hospital not found in organization.' });
    return;
  }

  const routeToHosp = await computeRoute(
    Number(amb.latitude),
    Number(amb.longitude),
    Number(hosp.latitude),
    Number(hosp.longitude),
  );
  const now = new Date().toISOString();
  const incId = String(inc.incident_id);

  db.prepare('UPDATE incidents SET assigned_hospital_id = ?, updated_at = ? WHERE incident_id = ?').run(
    String(hosp.hospital_id),
    now,
    incId,
  );
  db.prepare(
    `UPDATE safe_route_assignments SET hospital_id = ?, route_provider = ?, is_fallback = ?, distance_km = ?,
     eta_minutes = ?, route_geometry_json = ?, alternative_routes_json = ?, updated_at = ?
     WHERE incident_id = ? AND ambulance_id = ?`,
  ).run(
    String(hosp.hospital_id),
    routeToHosp.route_provider,
    routeToHosp.is_fallback ? 1 : 0,
    routeToHosp.distance_km,
    routeToHosp.eta_minutes,
    JSON.stringify(routeToHosp.route_geometry),
    JSON.stringify(routeToHosp.alternative_routes),
    now,
    incId,
    ambulanceId,
  );

  db.prepare(
    `INSERT INTO hospital_incident_responses (
      hospital_id, incident_id, organization_id, response_status, updated_at
    ) VALUES (?, ?, ?, 'PENDING', ?)
    ON CONFLICT(hospital_id, incident_id) DO UPDATE SET response_status = 'PENDING', updated_at = excluded.updated_at`,
  ).run(String(hosp.hospital_id), incId, String(amb.organization_id), now);

  const orch = db
    .prepare('SELECT * FROM orchestration_workflows WHERE incident_id = ? ORDER BY updated_at DESC LIMIT 1')
    .get(incId) as Record<string, unknown> | undefined;
  if (orch) {
    const prev = String(orch.current_stage);
    db.prepare(
      `UPDATE orchestration_workflows SET assigned_hospital_id = ?, hospital_eta_minutes = ?,
       previous_stage = ?, current_stage = 'HOSPITAL_NOTIFIED', updated_at = ? WHERE orchestration_id = ?`,
    ).run(String(hosp.hospital_id), routeToHosp.eta_minutes, prev, now, String(orch.orchestration_id));
    addOrchestrationEvent(
      String(orch.orchestration_id),
      incId,
      prev,
      'HOSPITAL_NOTIFIED',
      'DRIVER_SELECTED_HOSPITAL',
      user.email,
      `Driver selected ${hosp.name} (${hosp.hospital_id}) · ETA ${routeToHosp.eta_minutes}m via ${routeToHosp.route_provider}.`,
    );
  }

  insertAuditLog(
    String(amb.organization_id),
    'HOSPITAL_SELECTED_BY_DRIVER',
    incId,
    user.email,
    `${ambulanceId} -> ${hosp.hospital_id}`,
  );
  broadcastOrgEvent(String(amb.organization_id), 'hospital:updated', {
    hospital_id: String(hosp.hospital_id),
    incident_id: incId,
  });
  broadcastOrgEvent(String(amb.organization_id), 'orchestration:updated', { incident_id: incId });

  res.json({
    ok: true,
    hospital: formatHospitalRow(hosp),
    route: routeToHosp,
  });
});

app.post('/api/driver/:ambulanceId/status', requireAuth('driver:update_status'), async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const { ambulanceId } = req.params;
  const { action, latitude, longitude, reason } = req.body as {
    action: string;
    latitude?: number;
    longitude?: number;
    reason?: string;
  };

  const amb = db.prepare('SELECT * FROM ambulances WHERE ambulance_id = ?').get(ambulanceId) as
    | Record<string, unknown>
    | undefined;
  if (!amb) {
    res.status(404).json({ error: 'Ambulance unit not found.' });
    return;
  }
  if (!assertOrgAccess(user, String(amb.organization_id), 'ambulance')) {
    res.status(403).json({ error: 'Organization access denied.' });
    return;
  }
  if (user.role === 'AMBULANCE_DRIVER' && user.ambulance_id && user.ambulance_id !== ambulanceId) {
    res.status(403).json({ error: `Driver restricted to ${user.ambulance_id}.` });
    return;
  }

  const orgId = String(amb.organization_id);
  const now = new Date().toISOString();
  const inc = db
    .prepare(
      "SELECT * FROM incidents WHERE assigned_ambulance_id = ? AND status NOT IN ('RESOLVED', 'CANCELLED') ORDER BY updated_at DESC LIMIT 1",
    )
    .get(ambulanceId) as Record<string, unknown> | undefined;

  if (
    typeof latitude === 'number' &&
    Number.isFinite(latitude) &&
    typeof longitude === 'number' &&
    Number.isFinite(longitude)
  ) {
    db.prepare('UPDATE ambulances SET latitude = ?, longitude = ?, updated_at = ? WHERE ambulance_id = ?').run(
      latitude,
      longitude,
      now,
      ambulanceId,
    );
  }

  if (!inc) {
    if (action === 'AVAILABLE' || action === 'OFFLINE' || action === 'COMPLETED' || action === 'ARRIVED_AT_HOSPITAL') {
      const nextStatus = action === 'OFFLINE' ? 'OFFLINE' : 'AVAILABLE';
      db.prepare('UPDATE ambulances SET status = ?, updated_at = ? WHERE ambulance_id = ?').run(nextStatus, now, ambulanceId);
      broadcastOrgEvent(orgId, 'ambulance:moved', { ambulance_id: ambulanceId });
      res.json({ status: nextStatus });
      return;
    }
    res.status(404).json({ error: 'No active incident assigned to this unit.' });
    return;
  }

  const incId = String(inc.incident_id);
  const orch = db
    .prepare('SELECT * FROM orchestration_workflows WHERE incident_id = ? ORDER BY updated_at DESC LIMIT 1')
    .get(incId) as Record<string, unknown> | undefined;

  if (action === 'LOCATION_PING') {
    broadcastOrgEvent(orgId, 'ambulance:moved', { ambulance_id: ambulanceId, incident_id: incId });
    res.json({ ok: true, action: 'LOCATION_PING' });
    return;
  }

  if (action === 'REJECTED') {
    db.prepare("UPDATE ambulances SET status = 'AVAILABLE', updated_at = ? WHERE ambulance_id = ?").run(now, ambulanceId);
    const nextAmb = findBestAmbulance(orgId, Number(inc.latitude), Number(inc.longitude), [ambulanceId]);
    if (nextAmb) {
      const route = await computeRoute(
        Number(nextAmb.latitude),
        Number(nextAmb.longitude),
        Number(inc.latitude),
        Number(inc.longitude),
      );
      db.prepare("UPDATE ambulances SET status = 'DISPATCHED', updated_at = ? WHERE ambulance_id = ?").run(
        now,
        String(nextAmb.ambulance_id),
      );
      db.prepare('UPDATE incidents SET assigned_ambulance_id = ?, updated_at = ? WHERE incident_id = ?').run(
        String(nextAmb.ambulance_id),
        now,
        incId,
      );
      db.prepare(
        `UPDATE safe_route_assignments SET ambulance_id = ?, distance_km = ?, eta_minutes = ?,
         route_provider = ?, is_fallback = ?, route_geometry_json = ?, alternative_routes_json = ?, updated_at = ? WHERE incident_id = ?`,
      ).run(
        String(nextAmb.ambulance_id),
        route.distance_km,
        route.eta_minutes,
        route.route_provider,
        route.is_fallback ? 1 : 0,
        JSON.stringify(route.route_geometry),
        JSON.stringify(route.alternative_routes),
        now,
        incId,
      );
      if (orch) {
        db.prepare(
          `UPDATE orchestration_workflows SET assigned_ambulance_id = ?, current_stage = 'DRIVER_NOTIFIED',
           previous_stage = ?, ambulance_eta_minutes = ?, updated_at = ? WHERE orchestration_id = ?`,
        ).run(
          String(nextAmb.ambulance_id),
          String(orch.current_stage),
          route.eta_minutes,
          now,
          String(orch.orchestration_id),
        );
        addOrchestrationEvent(
          String(orch.orchestration_id),
          incId,
          String(orch.current_stage),
          'DRIVER_NOTIFIED',
          'DRIVER_REJECTED_REASSIGNED',
          user.email,
          `${ambulanceId} rejected (${reason || 'unavailable'}); auto-reassigned to ${nextAmb.ambulance_id}.`,
        );
      }
    } else {
      db.prepare("UPDATE incidents SET assigned_ambulance_id = NULL, status = 'UNASSIGNED', updated_at = ? WHERE incident_id = ?").run(
        now,
        incId,
      );
      if (orch) {
        db.prepare(
          "UPDATE orchestration_workflows SET assigned_ambulance_id = NULL, current_stage = 'UNASSIGNED', failure_reason = ?, updated_at = ? WHERE orchestration_id = ?",
        ).run('Driver rejected and no fallback unit available.', now, String(orch.orchestration_id));
      }
    }
    broadcastOrgEvent(orgId, 'orchestration:updated', { incident_id: incId });
    res.json({ ok: true, action: 'REJECTED' });
    return;
  }

  // Support both required spec lifecycle names and prior route status aliases
  const stageMap: Record<string, { ambStatus: string; incStatus: string; orchStage: string }> = {
    ACCEPTED: { ambStatus: 'DISPATCHED', incStatus: 'DISPATCHED', orchStage: 'DRIVER_ACCEPTED' },
    EN_ROUTE: { ambStatus: 'DISPATCHED', incStatus: 'DISPATCHED', orchStage: 'JOURNEY_STARTED' },
    EN_ROUTE_TO_SCENE: { ambStatus: 'DISPATCHED', incStatus: 'DISPATCHED', orchStage: 'JOURNEY_STARTED' },
    ARRIVED: { ambStatus: 'ON_SCENE', incStatus: 'ON_SCENE', orchStage: 'AMBULANCE_ARRIVED' },
    ON_SCENE: { ambStatus: 'ON_SCENE', incStatus: 'ON_SCENE', orchStage: 'AMBULANCE_ARRIVED' },
    PATIENT_PICKED_UP: { ambStatus: 'ON_SCENE', incStatus: 'ON_SCENE', orchStage: 'PATIENT_ONBOARD' },
    PATIENT_ONBOARD: { ambStatus: 'ON_SCENE', incStatus: 'ON_SCENE', orchStage: 'PATIENT_ONBOARD' },
    EN_ROUTE_TO_HOSPITAL: { ambStatus: 'DISPATCHED', incStatus: 'ON_SCENE', orchStage: 'PATIENT_ONBOARD' },
    ARRIVED_AT_HOSPITAL: { ambStatus: 'AVAILABLE', incStatus: 'AT_HOSPITAL', orchStage: 'HOSPITAL_ARRIVED' },
    COMPLETED: { ambStatus: 'AVAILABLE', incStatus: 'AT_HOSPITAL', orchStage: 'HOSPITAL_ARRIVED' },
  };

  const mapped = stageMap[action];
  if (!mapped) {
    res.status(400).json({ error: `Unsupported driver action: ${action}` });
    return;
  }

  db.prepare('UPDATE ambulances SET status = ?, updated_at = ? WHERE ambulance_id = ?').run(
    mapped.ambStatus,
    now,
    ambulanceId,
  );
  db.prepare('UPDATE incidents SET status = ?, updated_at = ? WHERE incident_id = ?').run(mapped.incStatus, now, incId);
  db.prepare('UPDATE safe_route_assignments SET status = ?, updated_at = ? WHERE incident_id = ?').run(action, now, incId);

  if ((action === 'ARRIVED_AT_HOSPITAL' || action === 'COMPLETED') && inc.assigned_hospital_id) {
    db.prepare(
      "UPDATE hospital_incident_responses SET response_status = 'ARRIVED', updated_at = ? WHERE hospital_id = ? AND incident_id = ?",
    ).run(now, String(inc.assigned_hospital_id), incId);
  }

  if (orch) {
    const prev = String(orch.current_stage);
    db.prepare(
      'UPDATE orchestration_workflows SET previous_stage = ?, current_stage = ?, updated_at = ? WHERE orchestration_id = ?',
    ).run(prev, mapped.orchStage, now, String(orch.orchestration_id));
    addOrchestrationEvent(
      String(orch.orchestration_id),
      incId,
      prev,
      mapped.orchStage,
      `DRIVER_${action}`,
      user.email,
      `Unit ${ambulanceId} moved to ${action}.`,
    );
  }

  insertAuditLog(orgId, 'DRIVER_STATUS_UPDATED', incId, user.email, `${ambulanceId} -> ${action}`);
  broadcastOrgEvent(orgId, 'orchestration:updated', { incident_id: incId, ambulance_id: ambulanceId });
  res.json({ ok: true, action, stage: mapped.orchStage });
});

// --- Orchestration & Command Centre Overrides ---
app.get('/api/orchestration', requireAuth('orchestration:read'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orgId = resolveTargetOrg(req);
  const rows =
    user.role === 'SUPER_ADMIN' && !req.query.organization_id
      ? (db.prepare('SELECT orchestration_id FROM orchestration_workflows ORDER BY updated_at DESC LIMIT 30').all() as Array<{
          orchestration_id: string;
        }>)
      : (db
          .prepare('SELECT orchestration_id FROM orchestration_workflows WHERE organization_id = ? ORDER BY updated_at DESC LIMIT 30')
          .all(orgId) as Array<{ orchestration_id: string }>);
  res.json({
    workflows: rows.map((r) => getOrchestrationWithEvents(r.orchestration_id)).filter(Boolean),
  });
});

app.post('/api/orchestration/:orchestrationId/override-ambulance', requireAuth('orchestration:override'), async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orch = db
    .prepare('SELECT * FROM orchestration_workflows WHERE orchestration_id = ?')
    .get(req.params.orchestrationId) as Record<string, unknown> | undefined;
  if (!orch) {
    res.status(404).json({ error: 'Orchestration workflow not found.' });
    return;
  }
  if (!assertOrgAccess(user, String(orch.organization_id), 'orchestration')) {
    res.status(403).json({ error: 'Organization access denied.' });
    return;
  }
  const { ambulance_id } = req.body as { ambulance_id: string };
  const amb = db
    .prepare('SELECT * FROM ambulances WHERE ambulance_id = ? AND organization_id = ?')
    .get(ambulance_id, String(orch.organization_id)) as Record<string, unknown> | undefined;
  if (!amb) {
    res.status(404).json({ error: 'Ambulance not found in organization.' });
    return;
  }
  const inc = db
    .prepare('SELECT * FROM incidents WHERE incident_id = ?')
    .get(String(orch.incident_id)) as Record<string, unknown>;
  const route = await computeRoute(Number(amb.latitude), Number(amb.longitude), Number(inc.latitude), Number(inc.longitude));
  const now = new Date().toISOString();

  if (orch.assigned_ambulance_id) {
    db.prepare("UPDATE ambulances SET status = 'AVAILABLE', updated_at = ? WHERE ambulance_id = ?").run(
      now,
      String(orch.assigned_ambulance_id),
    );
  }
  db.prepare("UPDATE ambulances SET status = 'DISPATCHED', updated_at = ? WHERE ambulance_id = ?").run(now, ambulance_id);
  db.prepare("UPDATE incidents SET assigned_ambulance_id = ?, status = 'DISPATCHED', updated_at = ? WHERE incident_id = ?").run(
    ambulance_id,
    now,
    String(inc.incident_id),
  );
  db.prepare(
    `UPDATE orchestration_workflows SET assigned_ambulance_id = ?, previous_stage = ?, current_stage = 'DRIVER_NOTIFIED',
     ambulance_eta_minutes = ?, failure_reason = NULL, updated_at = ? WHERE orchestration_id = ?`,
  ).run(ambulance_id, String(orch.current_stage), route.eta_minutes, now, req.params.orchestrationId);

  addOrchestrationEvent(
    req.params.orchestrationId,
    String(inc.incident_id),
    String(orch.current_stage),
    'DRIVER_NOTIFIED',
    'DISPATCHER_OVERRIDE_AMBULANCE',
    user.email,
    `Dispatcher reassigned ambulance to ${ambulance_id} (ETA ${route.eta_minutes}m).`,
  );
  broadcastOrgEvent(String(orch.organization_id), 'orchestration:updated', { orchestration_id: req.params.orchestrationId });
  res.json({ orchestration: getOrchestrationWithEvents(req.params.orchestrationId) });
});

app.post('/api/orchestration/:orchestrationId/override-hospital', requireAuth('orchestration:override'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orch = db
    .prepare('SELECT * FROM orchestration_workflows WHERE orchestration_id = ?')
    .get(req.params.orchestrationId) as Record<string, unknown> | undefined;
  if (!orch) {
    res.status(404).json({ error: 'Orchestration workflow not found.' });
    return;
  }
  if (!assertOrgAccess(user, String(orch.organization_id), 'orchestration')) {
    res.status(403).json({ error: 'Organization access denied.' });
    return;
  }
  const { hospital_id } = req.body as { hospital_id: string };
  const hosp = db
    .prepare('SELECT * FROM hospitals WHERE hospital_id = ? AND organization_id = ?')
    .get(hospital_id, String(orch.organization_id)) as Record<string, unknown> | undefined;
  if (!hosp) {
    res.status(404).json({ error: 'Hospital not found in organization.' });
    return;
  }
  const now = new Date().toISOString();
  db.prepare('UPDATE incidents SET assigned_hospital_id = ?, updated_at = ? WHERE incident_id = ?').run(
    hospital_id,
    now,
    String(orch.incident_id),
  );
  db.prepare(
    `INSERT OR IGNORE INTO hospital_incident_responses (
      hospital_id, incident_id, organization_id, response_status, updated_at
    ) VALUES (?, ?, ?, 'PENDING', ?)`,
  ).run(hospital_id, String(orch.incident_id), String(orch.organization_id), now);
  db.prepare(
    `UPDATE orchestration_workflows SET assigned_hospital_id = ?, previous_stage = ?, current_stage = 'HOSPITAL_NOTIFIED',
     updated_at = ? WHERE orchestration_id = ?`,
  ).run(hospital_id, String(orch.current_stage), now, req.params.orchestrationId);

  addOrchestrationEvent(
    req.params.orchestrationId,
    String(orch.incident_id),
    String(orch.current_stage),
    'HOSPITAL_NOTIFIED',
    'DISPATCHER_OVERRIDE_HOSPITAL',
    user.email,
    `Dispatcher routed patient to ${hosp.name} (${hospital_id}).`,
  );
  broadcastOrgEvent(String(orch.organization_id), 'orchestration:updated', { orchestration_id: req.params.orchestrationId });
  res.json({ orchestration: getOrchestrationWithEvents(req.params.orchestrationId) });
});

app.post('/api/orchestration/:orchestrationId/cancel', requireAuth('orchestration:override'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orch = db
    .prepare('SELECT * FROM orchestration_workflows WHERE orchestration_id = ?')
    .get(req.params.orchestrationId) as Record<string, unknown> | undefined;
  if (!orch) {
    res.status(404).json({ error: 'Orchestration workflow not found.' });
    return;
  }
  if (!assertOrgAccess(user, String(orch.organization_id), 'orchestration')) {
    res.status(403).json({ error: 'Organization access denied.' });
    return;
  }
  const { reason } = req.body as { reason?: string };
  const now = new Date().toISOString();
  if (orch.assigned_ambulance_id) {
    db.prepare("UPDATE ambulances SET status = 'AVAILABLE', updated_at = ? WHERE ambulance_id = ?").run(
      now,
      String(orch.assigned_ambulance_id),
    );
  }
  if (orch.incident_id) {
    db.prepare("UPDATE incidents SET status = 'CANCELLED', updated_at = ? WHERE incident_id = ?").run(
      now,
      String(orch.incident_id),
    );
  }
  db.prepare(
    `UPDATE orchestration_workflows SET previous_stage = ?, current_stage = 'CANCELLED',
     cancellation_reason = ?, updated_at = ? WHERE orchestration_id = ?`,
  ).run(String(orch.current_stage), reason || 'Cancelled by dispatcher', now, req.params.orchestrationId);
  addOrchestrationEvent(
    req.params.orchestrationId,
    orch.incident_id ? String(orch.incident_id) : null,
    String(orch.current_stage),
    'CANCELLED',
    'ORCHESTRATION_CANCELLED',
    user.email,
    reason || 'Cancelled by dispatcher',
  );
  broadcastOrgEvent(String(orch.organization_id), 'orchestration:updated', { orchestration_id: req.params.orchestrationId });
  res.json({ orchestration: getOrchestrationWithEvents(req.params.orchestrationId) });
});

// --- Hospital TraumaReady Portal ---
app.get('/api/hospitals', requireAuth('hospital:read'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orgId = resolveTargetOrg(req);
  const rows =
    user.role === 'SUPER_ADMIN' && !req.query.organization_id
      ? (db.prepare('SELECT * FROM hospitals ORDER BY hospital_id ASC').all() as Array<Record<string, unknown>>)
      : (db.prepare('SELECT * FROM hospitals WHERE organization_id = ? ORDER BY hospital_id ASC').all(orgId) as Array<
          Record<string, unknown>
        >);
  res.json({ hospitals: rows.map(formatHospitalRow) });
});

app.post('/api/hospitals', requireAuth('hospital:register'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orgId = resolveTargetOrg(req);
  const {
    name,
    address,
    zone,
    contact_phone,
    latitude,
    longitude,
    trauma_level,
    specialties,
    total_beds,
    available_beds,
    icu_total,
    icu_available,
    trauma_bays_total,
    trauma_bays_available,
    ventilators_available,
    oxygen_available,
    ot_available,
    blood_bank_available,
  } = req.body as Record<string, unknown>;

  if (!String(name || '').trim() || !String(address || '').trim()) {
    res.status(400).json({ error: 'Hospital name and address are required.' });
    return;
  }

  const hid = `HOSP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO hospitals (
      hospital_id, organization_id, name, address, zone, contact_phone, latitude, longitude,
      readiness, ed_status, trauma_level, specialties, total_beds, available_beds, icu_total,
      icu_available, trauma_bays_total, trauma_bays_available, ventilators_available,
      oxygen_available, ot_available, blood_bank_available, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'READY', 'OPEN', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    hid,
    orgId,
    String(name).trim(),
    String(address).trim(),
    String(zone || 'Primary Zone').trim(),
    String(contact_phone || '').trim(),
    Number.isFinite(Number(latitude)) ? Number(latitude) : 0,
    Number.isFinite(Number(longitude)) ? Number(longitude) : 0,
    String(trauma_level || 'LEVEL_1_TRAUMA'),
    String(specialties || 'Trauma, ICU, Emergency Medicine'),
    Number(total_beds || 0),
    Number(available_beds || 0),
    Number(icu_total || 0),
    Number(icu_available || 0),
    Number(trauma_bays_total || 0),
    Number(trauma_bays_available || 0),
    Number(ventilators_available || 0),
    oxygen_available === false ? 0 : 1,
    ot_available === false ? 0 : 1,
    blood_bank_available === false ? 0 : 1,
    now,
  );
  insertAuditLog(orgId, 'HOSPITAL_REGISTERED', hid, user.email, `Registered ${String(name).trim()}`);
  broadcastOrgEvent(orgId, 'hospital:updated', { hospital_id: hid });
  const created = db.prepare('SELECT * FROM hospitals WHERE hospital_id = ?').get(hid) as Record<string, unknown>;
  res.status(201).json({ hospital: formatHospitalRow(created) });
});

app.patch('/api/hospitals/:hospitalId/capacity', requireAuth('hospital:capacity_update'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const hosp = db
    .prepare('SELECT * FROM hospitals WHERE hospital_id = ?')
    .get(req.params.hospitalId) as Record<string, unknown> | undefined;
  if (!hosp) {
    res.status(404).json({ error: 'Hospital not found.' });
    return;
  }
  if (!assertOrgAccess(user, String(hosp.organization_id), 'hospital')) {
    res.status(403).json({ error: 'Organization access denied.' });
    return;
  }
  if (user.hospital_id && user.hospital_id !== req.params.hospitalId && user.role !== 'SUPER_ADMIN') {
    res.status(403).json({ error: `Hospital account restricted to ${user.hospital_id}.` });
    return;
  }
  const {
    readiness,
    ed_status,
    available_beds,
    icu_available,
    trauma_bays_available,
    ventilators_available,
    oxygen_available,
    ot_available,
    blood_bank_available,
  } = req.body as {
    readiness?: string;
    ed_status?: string;
    available_beds?: number;
    icu_available?: number;
    trauma_bays_available?: number;
    ventilators_available?: number;
    oxygen_available?: boolean;
    ot_available?: boolean;
    blood_bank_available?: boolean;
  };
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE hospitals SET
      readiness = COALESCE(?, readiness),
      ed_status = COALESCE(?, ed_status),
      available_beds = COALESCE(?, available_beds),
      icu_available = COALESCE(?, icu_available),
      trauma_bays_available = COALESCE(?, trauma_bays_available),
      ventilators_available = COALESCE(?, ventilators_available),
      oxygen_available = COALESCE(?, oxygen_available),
      ot_available = COALESCE(?, ot_available),
      blood_bank_available = COALESCE(?, blood_bank_available),
      updated_at = ?
     WHERE hospital_id = ?`,
  ).run(
    readiness ?? null,
    ed_status ?? null,
    typeof available_beds === 'number' ? available_beds : null,
    typeof icu_available === 'number' ? icu_available : null,
    typeof trauma_bays_available === 'number' ? trauma_bays_available : null,
    typeof ventilators_available === 'number' ? ventilators_available : null,
    typeof oxygen_available === 'boolean' ? (oxygen_available ? 1 : 0) : null,
    typeof ot_available === 'boolean' ? (ot_available ? 1 : 0) : null,
    typeof blood_bank_available === 'boolean' ? (blood_bank_available ? 1 : 0) : null,
    now,
    req.params.hospitalId,
  );
  insertAuditLog(
    String(hosp.organization_id),
    'HOSPITAL_CAPACITY_UPDATED',
    req.params.hospitalId,
    user.email,
    `Readiness=${readiness || hosp.readiness}, ED=${ed_status || hosp.ed_status}`,
  );
  broadcastOrgEvent(String(hosp.organization_id), 'hospital:updated', { hospital_id: req.params.hospitalId });
  const updated = db.prepare('SELECT * FROM hospitals WHERE hospital_id = ?').get(req.params.hospitalId) as Record<
    string,
    unknown
  >;
  res.json({ hospital: formatHospitalRow(updated) });
});

app.get('/api/hospitals/:hospitalId/incoming', requireAuth('hospital:read'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const hosp = db
    .prepare('SELECT * FROM hospitals WHERE hospital_id = ?')
    .get(req.params.hospitalId) as Record<string, unknown> | undefined;
  if (!hosp) {
    res.status(404).json({ error: 'Hospital not found.' });
    return;
  }
  if (!assertOrgAccess(user, String(hosp.organization_id), 'hospital')) {
    res.status(403).json({ error: 'Organization access denied.' });
    return;
  }
  if (user.hospital_id && user.hospital_id !== req.params.hospitalId && user.role !== 'SUPER_ADMIN') {
    res.status(403).json({ error: `Hospital account restricted to ${user.hospital_id}.` });
    return;
  }

  const rows = db
    .prepare(
      `SELECT hir.*, i.*
       FROM hospital_incident_responses hir
       JOIN incidents i ON i.incident_id = hir.incident_id
       WHERE hir.hospital_id = ?
       ORDER BY hir.updated_at DESC`,
    )
    .all(req.params.hospitalId) as Array<Record<string, unknown>>;

  res.json({
    incoming: rows.map((r) => ({
      incident: {
        incident_id: r.incident_id,
        organization_id: r.organization_id,
        victim_user_id: r.victim_user_id || null,
        status: r.status,
        priority: r.priority,
        latitude: r.latitude,
        longitude: r.longitude,
        speed: r.speed,
        impact_score: r.impact_score,
        airbag_status: r.airbag_status,
        crash_sensor_triggered: Boolean(r.crash_sensor_triggered),
        source: r.source,
        is_simulation: Boolean(r.is_simulation),
        disclaimer: r.disclaimer,
        assigned_ambulance_id: r.assigned_ambulance_id,
        assigned_hospital_id: r.assigned_hospital_id,
        notes: r.notes,
        victim_snapshot: getVictimSnapshot(r.victim_user_id ? String(r.victim_user_id) : null),
        created_at: r.created_at,
        updated_at: r.updated_at,
      },
      response_status: r.response_status,
      rejection_reason: r.rejection_reason,
      acknowledged_by: r.acknowledged_by,
      responded_by: r.responded_by,
      handover_acknowledged_at: r.handover_acknowledged_at,
      handover_sbar: r.handover_sbar_json ? JSON.parse(String(r.handover_sbar_json)) : null,
      first_aid_reports: getFirstAidReportsForIncident(String(r.incident_id)),
      updated_at: r.updated_at,
    })),
  });
});

app.post('/api/hospitals/:hospitalId/incidents/:incidentId/respond', requireAuth('hospital:respond'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const { hospitalId, incidentId } = req.params;
  const body = req.body as {
    response_status?: 'ACKNOWLEDGED' | 'ACCEPTED' | 'REJECTED' | 'ARRIVED';
    decision?: 'ACKNOWLEDGED' | 'ACCEPTED' | 'REJECTED' | 'ARRIVED';
    rejection_reason?: string;
  };
  const response_status = body.response_status || body.decision;
  const rejection_reason = body.rejection_reason;
  const hosp = db.prepare('SELECT * FROM hospitals WHERE hospital_id = ?').get(hospitalId) as Record<string, unknown> | undefined;
  if (!hosp || !assertOrgAccess(user, String(hosp.organization_id), 'hospital')) {
    res.status(403).json({ error: 'Hospital access denied.' });
    return;
  }
  if (!response_status || !['ACKNOWLEDGED', 'ACCEPTED', 'REJECTED', 'ARRIVED'].includes(response_status)) {
    res.status(400).json({ error: 'Valid response_status (ACKNOWLEDGED, ACCEPTED, REJECTED, ARRIVED) is required.' });
    return;
  }
  if (response_status === 'REJECTED' && !rejection_reason?.trim()) {
    res.status(400).json({ error: 'A rejection reason is mandatory when rejecting an incoming patient.' });
    return;
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE hospital_incident_responses
     SET response_status = ?, rejection_reason = ?, responded_by = ?,
         acknowledged_by = COALESCE(acknowledged_by, ?), updated_at = ?
     WHERE hospital_id = ? AND incident_id = ?`,
  ).run(response_status, rejection_reason || null, user.email, user.email, now, hospitalId, incidentId);

  const orch = db
    .prepare('SELECT * FROM orchestration_workflows WHERE incident_id = ? ORDER BY updated_at DESC LIMIT 1')
    .get(incidentId) as Record<string, unknown> | undefined;

  if (response_status === 'REJECTED') {
    const inc = db.prepare('SELECT * FROM incidents WHERE incident_id = ?').get(incidentId) as Record<string, unknown>;
    const altHosp = findBestHospital(String(hosp.organization_id), Number(inc.latitude), Number(inc.longitude), [hospitalId]);
    if (altHosp) {
      db.prepare('UPDATE incidents SET assigned_hospital_id = ?, updated_at = ? WHERE incident_id = ?').run(
        String(altHosp.hospital_id),
        now,
        incidentId,
      );
      db.prepare(
        `INSERT OR IGNORE INTO hospital_incident_responses (
          hospital_id, incident_id, organization_id, response_status, updated_at
        ) VALUES (?, ?, ?, 'PENDING', ?)`,
      ).run(String(altHosp.hospital_id), incidentId, String(hosp.organization_id), now);
      if (orch) {
        db.prepare(
          `UPDATE orchestration_workflows SET assigned_hospital_id = ?, previous_stage = ?, current_stage = 'HOSPITAL_NOTIFIED',
           updated_at = ? WHERE orchestration_id = ?`,
        ).run(String(altHosp.hospital_id), String(orch.current_stage), now, String(orch.orchestration_id));
        addOrchestrationEvent(
          String(orch.orchestration_id),
          incidentId,
          String(orch.current_stage),
          'HOSPITAL_NOTIFIED',
          'HOSPITAL_REJECTED_REROUTED',
          user.email,
          `${hospitalId} rejected (${rejection_reason}); rerouted to ${altHosp.hospital_id}.`,
        );
      }
    }
  } else if (response_status === 'ACCEPTED' && orch) {
    db.prepare(
      "UPDATE orchestration_workflows SET previous_stage = ?, current_stage = 'HOSPITAL_ACCEPTED', updated_at = ? WHERE orchestration_id = ?",
    ).run(String(orch.current_stage), now, String(orch.orchestration_id));
    addOrchestrationEvent(
      String(orch.orchestration_id),
      incidentId,
      String(orch.current_stage),
      'HOSPITAL_ACCEPTED',
      'HOSPITAL_ACCEPTED',
      user.email,
      `${hosp.name} confirmed readiness and accepted incoming case.`,
    );
  }

  insertAuditLog(String(hosp.organization_id), 'HOSPITAL_RESPONSE', incidentId, user.email, `${hospitalId} -> ${response_status}`);
  broadcastOrgEvent(String(hosp.organization_id), 'hospital:updated', { hospital_id: hospitalId, incident_id: incidentId });
  res.json({ ok: true, response_status });
});

app.post('/api/hospitals/:hospitalId/incidents/:incidentId/handover-ack', requireAuth('hospital:handover_ack'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const { hospitalId, incidentId } = req.params;
  const { sbar_summary } = req.body as { sbar_summary?: Record<string, string> };
  const hosp = db.prepare('SELECT * FROM hospitals WHERE hospital_id = ?').get(hospitalId) as Record<string, unknown> | undefined;
  if (!hosp || !assertOrgAccess(user, String(hosp.organization_id), 'hospital')) {
    res.status(403).json({ error: 'Hospital access denied.' });
    return;
  }
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE hospital_incident_responses
     SET handover_acknowledged_at = ?, handover_sbar_json = ?, response_status = 'ARRIVED', updated_at = ?
     WHERE hospital_id = ? AND incident_id = ?`,
  ).run(now, JSON.stringify(sbar_summary || {}), now, hospitalId, incidentId);
  db.prepare("UPDATE incidents SET status = 'RESOLVED', updated_at = ? WHERE incident_id = ?").run(now, incidentId);

  const inc = db.prepare('SELECT assigned_ambulance_id FROM incidents WHERE incident_id = ?').get(incidentId) as
    | { assigned_ambulance_id: string | null }
    | undefined;
  if (inc?.assigned_ambulance_id) {
    db.prepare("UPDATE ambulances SET status = 'AVAILABLE', updated_at = ? WHERE ambulance_id = ?").run(
      now,
      inc.assigned_ambulance_id,
    );
  }

  const orch = db
    .prepare('SELECT * FROM orchestration_workflows WHERE incident_id = ? ORDER BY updated_at DESC LIMIT 1')
    .get(incidentId) as Record<string, unknown> | undefined;
  if (orch) {
    db.prepare(
      "UPDATE orchestration_workflows SET previous_stage = ?, current_stage = 'INCIDENT_RESOLVED', updated_at = ? WHERE orchestration_id = ?",
    ).run(String(orch.current_stage), now, String(orch.orchestration_id));
    addOrchestrationEvent(
      String(orch.orchestration_id),
      incidentId,
      String(orch.current_stage),
      'INCIDENT_RESOLVED',
      'HANDOVER_ACKNOWLEDGED',
      user.email,
      `Clinician ${user.display_name} acknowledged SBAR handover; case resolved.`,
    );
  }
  insertAuditLog(String(hosp.organization_id), 'HANDOVER_ACKNOWLEDGED', incidentId, user.email, `Hospital ${hospitalId}`);
  broadcastOrgEvent(String(hosp.organization_id), 'orchestration:updated', { incident_id: incidentId });
  res.json({ ok: true, acknowledged_at: now });
});

// --- Admin & Organization Management + Real-Time Monitoring ---
app.get('/api/admin/monitoring', requireAuth('admin:monitoring'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orgId = resolveTargetOrg(req);
  const crossOrg = user.role === 'SUPER_ADMIN' && !req.query.organization_id;

  const incidents = (
    crossOrg
      ? db.prepare('SELECT * FROM incidents ORDER BY created_at DESC LIMIT 50').all()
      : db.prepare('SELECT * FROM incidents WHERE organization_id = ? ORDER BY created_at DESC LIMIT 50').all(orgId)
  ) as Array<Record<string, unknown>>;

  const ambulances = crossOrg
    ? db.prepare('SELECT * FROM ambulances ORDER BY ambulance_id ASC').all()
    : db.prepare('SELECT * FROM ambulances WHERE organization_id = ? ORDER BY ambulance_id ASC').all(orgId);

  const hospitals = (
    crossOrg
      ? db.prepare('SELECT * FROM hospitals ORDER BY hospital_id ASC').all()
      : db.prepare('SELECT * FROM hospitals WHERE organization_id = ? ORDER BY hospital_id ASC').all(orgId)
  ) as Array<Record<string, unknown>>;

  const volunteers = (
    crossOrg
      ? db.prepare('SELECT * FROM volunteers ORDER BY updated_at DESC').all()
      : db.prepare('SELECT * FROM volunteers WHERE organization_id = ? ORDER BY updated_at DESC').all(orgId)
  ) as Array<Record<string, unknown>>;

  const volunteerAssignments = crossOrg
    ? db.prepare('SELECT * FROM volunteer_assignments ORDER BY updated_at DESC LIMIT 40').all()
    : db.prepare('SELECT * FROM volunteer_assignments WHERE organization_id = ? ORDER BY updated_at DESC LIMIT 40').all(orgId);

  const smsNotifications = crossOrg
    ? db.prepare('SELECT * FROM sms_notifications ORDER BY created_at DESC LIMIT 60').all()
    : db.prepare('SELECT * FROM sms_notifications WHERE organization_id = ? ORDER BY created_at DESC LIMIT 60').all(orgId);

  const hospitalResponses = crossOrg
    ? db.prepare('SELECT * FROM hospital_incident_responses ORDER BY updated_at DESC LIMIT 50').all()
    : db
        .prepare('SELECT * FROM hospital_incident_responses WHERE organization_id = ? ORDER BY updated_at DESC LIMIT 50')
        .all(orgId);

  res.json({
    health: {
      status: 'ok',
      environment: ENVIRONMENT,
      ws_clients_count: wsClients.size,
      checked_at: new Date().toISOString(),
    },
    incidents: incidents.map(formatIncidentRow),
    ambulances,
    hospitals: hospitals.map(formatHospitalRow),
    volunteers: volunteers.map((v) => ({
      ...v,
      verified_responder: Boolean(v.verified_responder),
      location_consent: Boolean(v.location_consent),
    })),
    volunteer_assignments: volunteerAssignments,
    sms_notifications: smsNotifications,
    hospital_responses: hospitalResponses,
  });
});

app.get('/api/admin/organizations', requireAuth('admin:overview'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const rows =
    user.role === 'SUPER_ADMIN'
      ? db.prepare('SELECT * FROM organizations ORDER BY organization_id ASC').all()
      : db.prepare('SELECT * FROM organizations WHERE organization_id = ?').all(user.organization_id);
  res.json({ organizations: rows });
});

app.post('/api/admin/organizations', requireAuth('org:manage'), (req: AuthedRequest, res) => {
  const { organization_id, name, region } = req.body as {
    organization_id: string;
    name: string;
    region: string;
  };
  if (!organization_id?.trim() || !name?.trim() || !region?.trim()) {
    res.status(400).json({ error: 'organization_id, name, and region are required.' });
    return;
  }
  const cleanId = organization_id.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO organizations (organization_id, name, region, created_at) VALUES (?, ?, ?, ?)').run(
    cleanId,
    name.trim(),
    region.trim(),
    now,
  );
  insertAuditLog(cleanId, 'ORG_CREATED', cleanId, req.authUser!.email, `Created tenant ${name.trim()}`);
  const created = db.prepare('SELECT * FROM organizations WHERE organization_id = ?').get(cleanId);
  res.status(201).json({ organization: created });
});

app.get('/api/admin/users', requireAuth('admin:users_manage'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orgId = resolveTargetOrg(req);
  const rows =
    user.role === 'SUPER_ADMIN' && !req.query.organization_id
      ? (db.prepare('SELECT * FROM users ORDER BY created_at DESC').all() as Array<Record<string, unknown>>)
      : (db.prepare('SELECT * FROM users WHERE organization_id = ? ORDER BY created_at DESC').all(orgId) as Array<
          Record<string, unknown>
        >);
  res.json({ users: rows.map(getUserProfileByRow) });
});

app.post('/api/admin/users', requireAuth('admin:users_manage'), (req: AuthedRequest, res) => {
  const actor = req.authUser!;
  const { email, display_name, password, role, organization_id, ambulance_id, hospital_id } = req.body as {
    email: string;
    display_name: string;
    password: string;
    role: string;
    organization_id?: string;
    ambulance_id?: string | null;
    hospital_id?: string | null;
  };
  if (!email?.trim() || !display_name?.trim() || !password || password.length < 8) {
    res.status(400).json({ error: 'Valid email, display_name, and password (>= 8 chars) required.' });
    return;
  }
  if (!ROLE_PERMISSION_MATRIX[role]) {
    res.status(400).json({ error: `Unknown role: ${role}` });
    return;
  }
  const targetOrg = actor.role === 'SUPER_ADMIN' && organization_id ? organization_id : actor.organization_id;
  if (role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') {
    res.status(403).json({ error: 'Only SUPER_ADMIN can create another SUPER_ADMIN.' });
    return;
  }
  const uid = `USR-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO users (
      user_id, email, display_name, password_hash, organization_id, role, ambulance_id, hospital_id, volunteer_id, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'ACTIVE', ?, ?)`,
  ).run(
    uid,
    email.trim().toLowerCase(),
    display_name.trim(),
    hashPassword(password),
    targetOrg,
    role,
    ambulance_id || null,
    hospital_id || null,
    now,
    now,
  );
  insertAuditLog(targetOrg, 'USER_CREATED', uid, actor.email, `Created ${email} (${role})`);
  const created = db.prepare('SELECT * FROM users WHERE user_id = ?').get(uid) as Record<string, unknown>;
  res.status(201).json({ user: getUserProfileByRow(created) });
});

app.patch('/api/admin/users/:userId/status', requireAuth('admin:users_manage'), (req: AuthedRequest, res) => {
  const actor = req.authUser!;
  const target = db.prepare('SELECT * FROM users WHERE user_id = ?').get(req.params.userId) as
    | Record<string, unknown>
    | undefined;
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  if (!assertOrgAccess(actor, String(target.organization_id), 'user')) {
    res.status(403).json({ error: 'Organization access denied.' });
    return;
  }
  const { status: nextStatus } = req.body as { status: 'ACTIVE' | 'SUSPENDED' | 'LOCKED' | 'DELETED' };
  db.prepare('UPDATE users SET status = ?, updated_at = ? WHERE user_id = ?').run(
    nextStatus,
    new Date().toISOString(),
    req.params.userId,
  );
  insertSecurityEvent(
    'USER_STATUS_CHANGED',
    `${req.params.userId} -> ${nextStatus} by ${actor.email}`,
    String(target.organization_id),
    req.params.userId,
  );
  const updated = db.prepare('SELECT * FROM users WHERE user_id = ?').get(req.params.userId) as Record<string, unknown>;
  res.json({ user: getUserProfileByRow(updated) });
});

app.delete('/api/admin/users/:userId', requireAuth('admin:users_manage'), (req: AuthedRequest, res) => {
  const actor = req.authUser!;
  if (req.params.userId === actor.user_id) {
    res.status(400).json({ error: 'Administrators cannot delete their own active account.' });
    return;
  }
  const target = db.prepare('SELECT * FROM users WHERE user_id = ?').get(req.params.userId) as
    | Record<string, unknown>
    | undefined;
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  if (!assertOrgAccess(actor, String(target.organization_id), 'user')) {
    res.status(403).json({ error: 'Organization access denied.' });
    return;
  }
  if (String(target.role) === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') {
    res.status(403).json({ error: 'Only SUPER_ADMIN can deactivate a SUPER_ADMIN.' });
    return;
  }
  db.prepare("UPDATE users SET status = 'DELETED', updated_at = ? WHERE user_id = ?").run(
    new Date().toISOString(),
    req.params.userId,
  );
  insertSecurityEvent(
    'USER_SOFT_DELETED',
    `${req.params.userId} soft-deleted by ${actor.email}`,
    String(target.organization_id),
    req.params.userId,
  );
  res.json({ ok: true, user_id: req.params.userId, status: 'DELETED' });
});

app.get('/api/admin/roles', requireAuth('admin:roles_read'), (_req, res) => {
  res.json({
    roles: Object.entries(ROLE_PERMISSION_MATRIX).map(([role_name, info]) => ({
      role_name,
      description: info.description,
      permissions: info.permissions,
    })),
  });
});

app.get('/api/admin/audit-logs', requireAuth('admin:audit_read'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orgId = resolveTargetOrg(req);
  const logs =
    user.role === 'SUPER_ADMIN' && !req.query.organization_id
      ? db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100').all()
      : db.prepare('SELECT * FROM audit_logs WHERE organization_id = ? ORDER BY id DESC LIMIT 100').all(orgId);
  res.json({ logs });
});

app.get('/api/admin/security-events', requireAuth('admin:security_read'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orgId = resolveTargetOrg(req);
  const events =
    user.role === 'SUPER_ADMIN' && !req.query.organization_id
      ? db.prepare('SELECT * FROM security_events ORDER BY id DESC LIMIT 100').all()
      : db
          .prepare('SELECT * FROM security_events WHERE organization_id = ? OR organization_id IS NULL ORDER BY id DESC LIMIT 100')
          .all(orgId);
  res.json({ events });
});

// --- Authenticated AI Services (Gemini 4 Hydrogen + Deterministic Fallbacks) ---
app.post('/api/ai/first-aid', requireAuth('ai:first_aid'), async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const { query, preferred_language, incident_context, incident_id } = req.body as {
    query: string;
    preferred_language?: 'en' | 'ta';
    incident_context?: string;
    incident_id?: string;
  };
  if (!query?.trim()) {
    res.status(400).json({ error: 'Query is required.' });
    return;
  }
  const result = await generateFirstAidGuidance({
    query: query.trim(),
    preferred_language: preferred_language === 'ta' ? 'ta' : 'en',
    incident_context,
  });

  if (incident_id?.trim()) {
    const inc = db.prepare('SELECT * FROM incidents WHERE incident_id = ?').get(incident_id.trim()) as
      | Record<string, unknown>
      | undefined;
    if (inc && assertOrgAccess(user, String(inc.organization_id), 'first_aid_report')) {
      const reportId = `FAR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO first_aid_reports (
          report_id, organization_id, incident_id, reported_by, language, raw_input,
          structured_summary_json, safe_actions_json, emergency_level, provider, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        reportId,
        String(inc.organization_id),
        incident_id.trim(),
        user.email,
        result.language,
        query.trim(),
        JSON.stringify(result.structured_summary),
        JSON.stringify(result.immediate_safe_actions),
        result.emergency_level,
        result.provider,
        now,
      );
      insertAuditLog(
        String(inc.organization_id),
        'FIRST_AID_REPORT_ATTACHED',
        incident_id.trim(),
        user.email,
        `Attached FirstAid summary (${result.emergency_level})`,
      );
      broadcastOrgEvent(String(inc.organization_id), 'first_aid:reported', {
        incident_id: incident_id.trim(),
        report_id: reportId,
      });
    }
  }

  res.json(result);
});

app.post('/api/ai/translate', requireAuth('ai:translate'), async (req, res) => {
  const { text, source_lang, target_lang } = req.body as {
    text: string;
    source_lang: 'en' | 'ta';
    target_lang: 'en' | 'ta';
  };
  if (!text?.trim()) {
    res.status(400).json({ error: 'Text is required.' });
    return;
  }
  const result = await translateEmergencyText({
    text: text.trim(),
    source_lang: source_lang === 'ta' ? 'ta' : 'en',
    target_lang: target_lang === 'ta' ? 'ta' : 'en',
  });
  res.json(result);
});

app.post('/api/ai/trauma-handover', requireAuth('ai:handover'), async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const { incident_id, notes } = req.body as { incident_id?: string; notes?: string };
  let record: Record<string, unknown> = { incident_id: incident_id || 'SIM-EVAL', notes };
  if (incident_id) {
    const found = db.prepare('SELECT * FROM incidents WHERE incident_id = ?').get(incident_id) as
      | Record<string, unknown>
      | undefined;
    if (found) {
      if (!assertOrgAccess(user, String(found.organization_id), 'incident_ai_handover')) {
        res.status(403).json({ error: 'Organization access denied.' });
        return;
      }
      const victimSnap = getVictimSnapshot(found.victim_user_id ? String(found.victim_user_id) : null);
      const firstAid = getFirstAidReportsForIncident(incident_id);
      record = { ...found, notes: notes || found.notes, victim_snapshot: victimSnap, first_aid_reports: firstAid };
    }
  }
  const result = await generateTraumaHandover(record);
  res.json(result);
});

app.post('/api/ai/incident-summary', requireAuth('ai:summary'), async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const { incident_id, notes } = req.body as { incident_id?: string; notes?: string };
  let record: Record<string, unknown> = { incident_id: incident_id || 'SIM-EVAL', notes };
  if (incident_id) {
    const found = db.prepare('SELECT * FROM incidents WHERE incident_id = ?').get(incident_id) as
      | Record<string, unknown>
      | undefined;
    if (found) {
      if (!assertOrgAccess(user, String(found.organization_id), 'incident_ai_summary')) {
        res.status(403).json({ error: 'Organization access denied.' });
        return;
      }
      record = { ...found, notes: notes || found.notes };
    }
  }
  const result = await generateIncidentSummary(record);
  res.json(result);
});

// --- Vite Middleware / Static Production Mount ---
async function startServer() {
  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        allowedHosts: true,
        ws: { server, path: '/vite-ws' },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const port = Number(process.env.PORT || 3000);
  server.listen(port, '0.0.0.0', () => {
    console.log(`RescueNet AI listening on http://0.0.0.0:${port} (${ENVIRONMENT})`);
  });
}

startServer();
