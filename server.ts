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
  assertCrashEventAccess,
  assertHospitalAccess,
  assertOrgAccess,
  assertVolunteerAssignmentAccess,
  canAccessIncident,
  coarsenCoord,
  CoordinateIntegrityError,
  decryptCoords,
  encryptCoords,
  formatIncidentForUser,
  isIncidentAssignedToHospital,
  isValidLatLon,
  resolveVolunteerIdForUser,
} from './server/authz.ts';
import {
  decryptField,
  decryptRescueMeshPacketPayload,
  deriveOrgMeshKey,
  encryptField,
  getActiveKeyVersion,
} from './server/crypto.ts';
import {
  db,
  ENVIRONMENT,
  getUserProfileByRow,
  getVictimSnapshot,
  hashInviteToken,
  hashPassword,
  initDatabase,
  insertAuditLog,
  insertSecurityEvent,
  IS_PRODUCTION,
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
// Never trust X-Forwarded-For unless explicitly enabled for a trusted reverse proxy.
app.set('trust proxy', process.env.RESCUENET_TRUST_PROXY === 'true');
app.use(express.json({ limit: '1mb' }));

// Security headers & Content Security Policy
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
  if (IS_PRODUCTION) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  const scriptSrc = IS_PRODUCTION
    ? "script-src 'self' https://maps.googleapis.com"
    : "script-src 'self' 'unsafe-inline' https://maps.googleapis.com";
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      scriptSrc,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: blob: https://maps.gstatic.com https://maps.googleapis.com",
      "connect-src 'self' ws: wss: https://maps.googleapis.com https://router.project-osrm.org",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
    ].join('; '),
  );
  next();
});

// Bounded, independent per-IP and per-account login rate limiters (60s window)
const RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_ACCOUNT_LOGIN_ATTEMPTS = 5;
const MAX_IP_LOGIN_ATTEMPTS = 20;
const MAX_RATE_LIMIT_ENTRIES = 5_000;
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function pruneRateLimits(now: number): void {
  for (const [k, v] of loginAttempts.entries()) {
    if (v.resetAt < now) {
      loginAttempts.delete(k);
    }
  }
  while (loginAttempts.size >= MAX_RATE_LIMIT_ENTRIES) {
    const oldestKey = loginAttempts.keys().next().value;
    if (!oldestKey) break;
    loginAttempts.delete(oldestKey);
  }
}

function isUnderLimit(key: string, maxAttempts: number, now: number): boolean {
  const entry = loginAttempts.get(key);
  if (!entry || entry.resetAt < now) {
    return true;
  }
  return entry.count < maxAttempts;
}

function checkLoginRateLimit(ip: string, email: string): boolean {
  const now = Date.now();
  return (
    isUnderLimit(`ip:${ip}`, MAX_IP_LOGIN_ATTEMPTS, now) &&
    isUnderLimit(`acct:${email}`, MAX_ACCOUNT_LOGIN_ATTEMPTS, now)
  );
}

function incrementRateLimitKey(key: string, now: number): void {
  const entry = loginAttempts.get(key);
  if (!entry || entry.resetAt < now) {
    pruneRateLimits(now);
    loginAttempts.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

function recordFailedLogin(ip: string, email: string): void {
  const now = Date.now();
  incrementRateLimitKey(`ip:${ip}`, now);
  incrementRateLimitKey(`acct:${email}`, now);
}

function clearLoginFailures(ip: string, email: string): void {
  loginAttempts.delete(`ip:${ip}`);
  loginAttempts.delete(`acct:${email}`);
}

function safeSecretEquals(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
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
    const currentTokenVersion = Number(row.token_version ?? 1);
    if (decoded.tv !== undefined && decoded.tv !== currentTokenVersion) {
      insertSecurityEvent(
        'REVOKED_TOKEN_REJECTED',
        `Rejected revoked JWT (tv=${decoded.tv}, current=${currentTokenVersion}) for user ${decoded.sub}`,
        String(row.organization_id),
        decoded.sub,
      );
      res.status(401).json({ error: 'Session has been revoked. Please sign in again.' });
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
  const exact = decryptCoords(r, `incidents|${String(r.incident_id)}|${String(r.organization_id)}|coords`);
  const { coords_enc: _omitCoordsEnc, ...rest } = r;
  return {
    ...rest,
    latitude: exact.latitude,
    longitude: exact.longitude,
    coords_source: exact.source,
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
const WS_MAX_PAYLOAD_BYTES = 4096;
const WS_RATE_WINDOW_MS = 10_000;
const WS_MAX_MESSAGES_PER_WINDOW = 20;
const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD_BYTES });

interface WsClientMeta {
  userId: string;
  email: string;
  role: string;
  organizationId: string;
  hospitalId: string | null;
  ambulanceId: string | null;
  volunteerId: string | null;
  channel: 'general' | 'command-centre';
  msgCount: number;
  msgResetAt: number;
}

const wsClients = new Map<WebSocket, WsClientMeta>();

function getAllowedWsOrigins(): Set<string> {
  const allowed = new Set<string>();
  const rawList = (process.env.RESCUENET_ALLOWED_ORIGINS || '').split(',');
  for (const item of rawList) {
    const trimmed = item.trim();
    if (trimmed && trimmed !== '*') {
      try {
        allowed.add(new URL(trimmed).origin);
      } catch {
        // Ignore malformed origins
      }
    }
  }
  const appUrl = (process.env.APP_URL || '').trim();
  if (appUrl && appUrl !== 'MY_APP_URL') {
    try {
      allowed.add(new URL(appUrl).origin);
    } catch {
      // Ignore malformed APP_URL
    }
  }
  if (!IS_PRODUCTION) {
    allowed.add('http://localhost:3000');
    allowed.add('http://127.0.0.1:3000');
    allowed.add('http://localhost:5173');
    allowed.add('http://127.0.0.1:5173');
  }
  return allowed;
}

function isAllowedWsOrigin(originHeader: string | undefined): boolean {
  if (!originHeader || originHeader === '*') return false;
  try {
    const parsedOrigin = new URL(originHeader).origin;
    return getAllowedWsOrigins().has(parsedOrigin);
  } catch {
    return false;
  }
}

export function terminateUserWebSockets(userId: string, reason = 'Account authorization revoked'): void {
  for (const [client, meta] of wsClients.entries()) {
    if (meta.userId === userId) {
      try {
        client.close(4003, reason);
      } catch {
        // Ignore close errors
      }
      wsClients.delete(client);
    }
  }
}

server.on('upgrade', (req, socket, head) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname === '/ws' || url.pathname === '/ws/command-centre') {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      if (!isAllowedWsOrigin(origin)) {
        insertSecurityEvent(
          'WS_ORIGIN_REJECTED',
          `Rejected WebSocket upgrade from origin=${origin || 'missing'} on ${url.pathname}`,
        );
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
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
    const expectedChannel = url.pathname === '/ws/command-centre' ? 'command-centre' : 'general';
    const rawTicket = url.searchParams.get('ticket') || '';
    if (!rawTicket) {
      ws.close(4001, 'WebSocket ticket required');
      return;
    }

    const ticketHash = hashInviteToken(rawTicket);
    const now = new Date().toISOString();
    let claimed:
      | { user_id: string; organization_id: string; role: string; channel: string }
      | undefined;

    db.exec('BEGIN IMMEDIATE;');
    try {
      claimed = db
        .prepare(
          `UPDATE ws_tickets
           SET used_at = ?
           WHERE ticket_hash = ? AND used_at IS NULL AND expires_at > ?
           RETURNING user_id, organization_id, role, channel`,
        )
        .get(now, ticketHash, now) as
        | { user_id: string; organization_id: string; role: string; channel: string }
        | undefined;
      db.exec('COMMIT;');
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback error
      }
      throw err;
    }

    if (!claimed || claimed.channel !== expectedChannel) {
      insertSecurityEvent('WS_TICKET_REJECTED', `Rejected invalid/expired/reused WS ticket on ${url.pathname}`);
      ws.close(4001, 'Invalid or expired WebSocket ticket');
      return;
    }

    const userRow = db
      .prepare('SELECT * FROM users WHERE user_id = ?')
      .get(claimed.user_id) as Record<string, unknown> | undefined;
    if (
      !userRow ||
      String(userRow.status) !== 'ACTIVE' ||
      String(userRow.role) !== claimed.role ||
      String(userRow.organization_id) !== claimed.organization_id
    ) {
      insertSecurityEvent(
        'WS_USER_REVOKED',
        `Rejected WebSocket for inactive or mismatched user ${claimed.user_id}`,
        claimed.organization_id,
        claimed.user_id,
      );
      ws.close(4003, 'Account inactive or unauthorized');
      return;
    }

    const profile = getUserProfileByRow(userRow);
    if (expectedChannel === 'command-centre' && !profile.permissions.includes('admin:monitoring')) {
      ws.close(4003, 'Command-centre permission required');
      return;
    }

    const meta: WsClientMeta = {
      userId: profile.user_id,
      email: profile.email,
      role: profile.role,
      organizationId: profile.organization_id,
      hospitalId: profile.hospital_id,
      ambulanceId: profile.ambulance_id,
      volunteerId: resolveVolunteerIdForUser(profile),
      channel: expectedChannel,
      msgCount: 0,
      msgResetAt: Date.now() + WS_RATE_WINDOW_MS,
    };
    wsClients.set(ws, meta);
    ws.send(JSON.stringify({ type: 'ws:connected', organization_id: profile.organization_id, channel: expectedChannel }));

    ws.on('message', (rawData) => {
      const nowMs = Date.now();
      if (nowMs > meta.msgResetAt) {
        meta.msgCount = 0;
        meta.msgResetAt = nowMs + WS_RATE_WINDOW_MS;
      }
      meta.msgCount += 1;
      if (meta.msgCount > WS_MAX_MESSAGES_PER_WINDOW) {
        ws.close(4008, 'WebSocket rate limit exceeded');
        wsClients.delete(ws);
        return;
      }

      try {
        const parsed = JSON.parse(rawData.toString('utf8')) as { type?: unknown };
        if (parsed && parsed.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', timestamp: new Date().toISOString() }));
          return;
        }
        insertSecurityEvent(
          'WS_UNAUTHORIZED_MESSAGE',
          `Rejected incoming WebSocket message type=${String(parsed?.type || 'unknown')} from ${meta.userId}`,
          meta.organizationId,
          meta.userId,
          meta.email,
        );
        ws.send(JSON.stringify({ type: 'ws:error', error: 'Unauthorized or unsupported message type.' }));
      } catch {
        ws.send(JSON.stringify({ type: 'ws:error', error: 'Malformed WebSocket message.' }));
      }
    });

    ws.on('error', () => wsClients.delete(ws));
    ws.on('close', () => wsClients.delete(ws));
  } catch {
    ws.close(4000, 'Bad WebSocket request');
  }
});

function canClientReceiveEvent(
  meta: WsClientMeta,
  organizationId: string,
  type: string,
  payload: Record<string, unknown>,
): boolean {
  if (meta.role !== 'SUPER_ADMIN' && meta.organizationId !== organizationId) {
    return false;
  }

  const perms = ROLE_PERMISSION_MATRIX[meta.role]?.permissions || [];
  if (meta.role === 'SUPER_ADMIN' || meta.role === 'ORG_ADMIN' || meta.role === 'DISPATCHER') {
    return true;
  }

  if (type === 'sms:acknowledged' || type.startsWith('admin:')) {
    return perms.includes('admin:monitoring');
  }

  if (type === 'hospital:updated') {
    if (meta.role === 'HOSPITAL_CLINICIAN' || meta.role === 'HOSPITAL_BED_MANAGER') {
      return Boolean(meta.hospitalId && payload.hospital_id && String(payload.hospital_id) === meta.hospitalId);
    }
    return false;
  }

  if (type === 'volunteer:updated') {
    if (meta.role === 'VOLUNTEER') {
      if (payload.volunteer_id && meta.volunteerId) {
        return String(payload.volunteer_id) === meta.volunteerId;
      }
      if (payload.incident_id && meta.volunteerId) {
        const assigned = db
          .prepare('SELECT 1 FROM volunteer_assignments WHERE incident_id = ? AND volunteer_id = ? AND organization_id = ?')
          .get(String(payload.incident_id), meta.volunteerId, organizationId);
        return Boolean(assigned);
      }
    }
    return false;
  }

  if (type === 'rescue_mesh:relayed') {
    return perms.includes('rescue_mesh:read');
  }

  if (type === 'incident:updated' || type === 'orchestration:updated' || type === 'first_aid:reported') {
    const incidentId = payload.incident_id ? String(payload.incident_id) : '';
    if (!incidentId) return false;
    const incRow = db
      .prepare('SELECT * FROM incidents WHERE incident_id = ? AND organization_id = ?')
      .get(incidentId, organizationId) as Record<string, unknown> | undefined;
    if (!incRow) return false;
    const userRow = db.prepare('SELECT * FROM users WHERE user_id = ?').get(meta.userId) as Record<string, unknown> | undefined;
    if (!userRow || String(userRow.status) !== 'ACTIVE') return false;
    return canAccessIncident(getUserProfileByRow(userRow), incRow);
  }

  return false;
}

export function broadcastOrgEvent(organizationId: string, type: string, payload: Record<string, unknown> = {}) {
  const message = JSON.stringify({
    type,
    organization_id: organizationId,
    timestamp: new Date().toISOString(),
    ...payload,
  });
  for (const [client, meta] of wsClients.entries()) {
    if (client.readyState !== WebSocket.OPEN) continue;
    const activeRow = db
      .prepare('SELECT status FROM users WHERE user_id = ?')
      .get(meta.userId) as { status: string } | undefined;
    if (!activeRow || activeRow.status !== 'ACTIVE') {
      client.close(4003, 'Account authorization revoked');
      wsClients.delete(client);
      continue;
    }
    if (canClientReceiveEvent(meta, organizationId, type, payload)) {
      client.send(message);
    }
  }
}

// Background watchdog for medium-severity / possible-crash countdown auto-escalation
const escalationWatchdog = setInterval(() => {
  void escalateExpiredCrashConfirmations((orgId, incidentId) => {
    broadcastOrgEvent(orgId, 'incident:updated', { incident_id: incidentId, auto_escalated: true });
    broadcastOrgEvent(orgId, 'orchestration:updated', { incident_id: incidentId });
  });
}, 10_000);
escalationWatchdog.unref();

// --- System & Auth Routes ---
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'RescueNet AI Platform',
    version: '2.0.0',
    database: 'sqlite_ready',
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/auth/bootstrap-status', (_req, res) => {
  const superAdmin = db
    .prepare("SELECT 1 FROM users WHERE role = 'SUPER_ADMIN' AND status = 'ACTIVE' LIMIT 1")
    .get();
  res.json({
    environment: ENVIRONMENT,
    is_production: IS_PRODUCTION,
    demo_mode_enabled: false,
    admin_password_claimed: Boolean(superAdmin),
    organizations: [],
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
    tv: Number(updated.token_version ?? 1),
  });
  res.json({
    access_token: token,
    token_type: 'Bearer',
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    user: profile,
  });
});

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const ALLOWED_BLOOD_GROUPS = new Set(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'UNKNOWN']);
const PUBLIC_SELF_ROLES = new Set(['PUBLIC_USER', 'VOLUNTEER']);
const INVITE_REQUIRED_ROLES = new Set(['AMBULANCE_DRIVER', 'HOSPITAL_CLINICIAN']);

app.post('/api/auth/register', (req, res) => {
  const {
    email,
    display_name,
    password,
    role,
    invite_token,
    organization_id,
    organization_name,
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
    email?: unknown;
    display_name?: unknown;
    password?: unknown;
    role?: unknown;
    invite_token?: unknown;
    organization_id?: unknown;
    organization_name?: unknown;
    organization_region?: unknown;
    phone?: unknown;
    blood_group?: unknown;
    ambulance_registration?: unknown;
    ambulance_type?: unknown;
    ambulance_capabilities?: unknown;
    hospital_name?: unknown;
    hospital_address?: unknown;
    latitude?: unknown;
    longitude?: unknown;
    skills?: unknown;
  };

  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const cleanName = typeof display_name === 'string' ? display_name.trim() : '';
  const rawPassword = typeof password === 'string' ? password : '';
  const targetRole = (typeof role === 'string' && role.trim() ? role.trim() : 'PUBLIC_USER').toUpperCase();
  const rawInviteToken = typeof invite_token === 'string' ? invite_token.trim() : '';
  const requestedOrgId = typeof organization_id === 'string' ? organization_id.trim() : '';
  const requestedOrgName = typeof organization_name === 'string' ? organization_name.trim() : '';

  if (!cleanEmail || cleanEmail.length > 254 || !EMAIL_REGEX.test(cleanEmail)) {
    res.status(400).json({ error: 'A valid email address (<= 254 chars) is required.' });
    return;
  }
  if (cleanName.length < 2 || cleanName.length > 100) {
    res.status(400).json({ error: 'Full name must be between 2 and 100 characters.' });
    return;
  }
  if (rawPassword.length < 8 || rawPassword.length > 128) {
    res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
    return;
  }

  const cleanPhone = typeof phone === 'string' ? phone.trim() : '';
  const cleanBloodGroup = (typeof blood_group === 'string' && blood_group.trim() ? blood_group.trim() : 'UNKNOWN').toUpperCase();
  const cleanSkills = typeof skills === 'string' ? skills.trim() : '';
  const cleanAmbReg = typeof ambulance_registration === 'string' ? ambulance_registration.trim() : '';
  const cleanAmbType = typeof ambulance_type === 'string' ? ambulance_type.trim() : '';
  const cleanAmbCaps = typeof ambulance_capabilities === 'string' ? ambulance_capabilities.trim() : '';
  const cleanHospName = typeof hospital_name === 'string' ? hospital_name.trim() : '';
  const cleanHospAddr = typeof hospital_address === 'string' ? hospital_address.trim() : '';

  if (cleanPhone.length > 32) {
    res.status(400).json({ error: 'Phone number must be 32 characters or fewer.' });
    return;
  }
  if (!ALLOWED_BLOOD_GROUPS.has(cleanBloodGroup)) {
    res.status(400).json({ error: 'Invalid blood group.' });
    return;
  }
  if (
    cleanSkills.length > 300 ||
    cleanAmbReg.length > 64 ||
    cleanAmbType.length > 32 ||
    cleanAmbCaps.length > 300 ||
    cleanHospName.length > 150 ||
    cleanHospAddr.length > 300
  ) {
    res.status(400).json({ error: 'One or more registration fields exceed maximum allowed length.' });
    return;
  }
  if (
    latitude !== undefined &&
    (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90)
  ) {
    res.status(400).json({ error: 'Latitude must be a valid number between -90 and 90.' });
    return;
  }
  if (
    longitude !== undefined &&
    (typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180)
  ) {
    res.status(400).json({ error: 'Longitude must be a valid number between -180 and 180.' });
    return;
  }

  if (!PUBLIC_SELF_ROLES.has(targetRole) && !INVITE_REQUIRED_ROLES.has(targetRole)) {
    res.status(403).json({ error: `Self-registration is not allowed for privileged role ${targetRole}.` });
    return;
  }
  if (INVITE_REQUIRED_ROLES.has(targetRole) && !rawInviteToken) {
    res.status(403).json({
      error: `Registration as ${targetRole} requires an authorized organization invitation token.`,
    });
    return;
  }
  if (!rawInviteToken && (requestedOrgId === '__NEW__' || requestedOrgName)) {
    res.status(403).json({ error: 'Unauthenticated organization creation is not permitted.' });
    return;
  }

  const now = new Date().toISOString();
  const userId = `USR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const lat = typeof latitude === 'number' ? latitude : 0;
  const lon = typeof longitude === 'number' ? longitude : 0;

  let orgId = '';
  let ambulanceId: string | null = null;
  let hospitalId: string | null = null;
  let volunteerId: string | null = null;

  db.exec('BEGIN IMMEDIATE;');
  try {
    if (rawInviteToken) {
      const tokenHash = hashInviteToken(rawInviteToken);
      const claimedInvite = db
        .prepare(
          `UPDATE registration_invites
           SET used_at = ?, used_by_user_id = ?
           WHERE token_hash = ? AND role = ? AND used_at IS NULL AND expires_at > ?
           RETURNING invite_id, organization_id, role`,
        )
        .get(now, userId, tokenHash, targetRole, now) as
        | { invite_id: string; organization_id: string; role: string }
        | undefined;

      if (!claimedInvite) {
        db.exec('ROLLBACK;');
        insertSecurityEvent('INVALID_INVITE_REDEEM', `Rejected invitation redemption for role=${targetRole}`, null, null, cleanEmail);
        res.status(403).json({ error: 'Invalid, expired, already used, or role-mismatched invitation token.' });
        return;
      }
      if (requestedOrgId && requestedOrgId !== claimedInvite.organization_id) {
        db.exec('ROLLBACK;');
        res.status(403).json({ error: 'Invitation token is not valid for the requested organization.' });
        return;
      }
      orgId = claimedInvite.organization_id;
    } else {
      const primaryOrg = db.prepare('SELECT organization_id FROM organizations ORDER BY created_at ASC LIMIT 1').get() as
        | { organization_id: string }
        | undefined;
      if (primaryOrg) {
        orgId = primaryOrg.organization_id;
      } else {
        orgId = 'ORG-MAIN';
        db.prepare('INSERT INTO organizations (organization_id, name, region, created_at) VALUES (?, ?, ?, ?)').run(
          orgId,
          'Primary EMS Network',
          'Primary Region',
          now,
        );
      }
      if (requestedOrgId && requestedOrgId !== orgId) {
        db.exec('ROLLBACK;');
        res.status(403).json({ error: 'Joining another organization requires an authorized invitation token.' });
        return;
      }
    }

    const dup = db.prepare('SELECT 1 FROM users WHERE LOWER(email) = ?').get(cleanEmail);
    if (dup) {
      db.exec('ROLLBACK;');
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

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
        cleanAmbReg || ambulanceId,
        cleanAmbType || 'ALS',
        cleanAmbCaps || 'Oxygen, Defibrillator, Trauma Kit',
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
        cleanHospName || `${cleanName} Medical Center`,
        cleanHospAddr || 'Address pending update',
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
      hashPassword(rawPassword),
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
      ).run(userId, cleanName, cleanPhone, cleanBloodGroup, now);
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
        cleanSkills || 'Basic First Aid, Scene Safety',
        lat,
        lon,
        now,
      );
    }

    insertAuditLog(orgId, 'USER_SELF_REGISTERED', userId, cleanEmail, `Role=${targetRole}`);
    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback errors if transaction already closed
    }
    throw err;
  }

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
    tv: Number(created.token_version ?? 1),
  });

  res.status(201).json({
    access_token: token,
    token_type: 'Bearer',
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    user: profile,
  });
});

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body as { email?: unknown; password?: unknown };
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const rawPassword = typeof password === 'string' ? password : '';
  if (!cleanEmail || cleanEmail.length > 254 || !rawPassword || rawPassword.length > 128) {
    res.status(400).json({ error: 'Email and password are required.' });
    return;
  }
  const clientIp = req.ip || 'local';
  if (!checkLoginRateLimit(clientIp, cleanEmail)) {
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
    safeSecretEquals(rawPassword, envPass);

  if (!row || (!isEnvAdminOverride && (!row.password_hash || !verifyPassword(rawPassword, String(row.password_hash))))) {
    recordFailedLogin(clientIp, cleanEmail);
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
    recordFailedLogin(clientIp, cleanEmail);
    insertSecurityEvent(
      'LOGIN_BLOCKED_INACTIVE',
      `Blocked login for non-ACTIVE account (${String(row.status)})`,
      String(row.organization_id),
      String(row.user_id),
      cleanEmail,
    );
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  clearLoginFailures(clientIp, cleanEmail);
  const profile = getUserProfileByRow(row);
  const token = signToken({
    sub: profile.user_id,
    email: profile.email,
    role: profile.role,
    organization_id: profile.organization_id,
    ambulance_id: profile.ambulance_id,
    hospital_id: profile.hospital_id,
    volunteer_id: profile.volunteer_id,
    tv: Number(row.token_version ?? 1),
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

app.post('/api/auth/logout', requireAuth(), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  db.prepare('UPDATE users SET token_version = COALESCE(token_version, 1) + 1, updated_at = ? WHERE user_id = ?').run(
    new Date().toISOString(),
    user.user_id,
  );
  terminateUserWebSockets(user.user_id, 'User signed out');
  insertSecurityEvent('USER_LOGOUT', `Session revoked for ${user.email}`, user.organization_id, user.user_id, user.email);
  res.json({ ok: true });
});

app.post('/api/auth/ws-ticket', requireAuth(), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const requestedChannel =
    req.body && typeof (req.body as { channel?: unknown }).channel === 'string'
      ? (req.body as { channel: string }).channel.trim()
      : 'general';
  if (requestedChannel !== 'general' && requestedChannel !== 'command-centre') {
    res.status(400).json({ error: 'Invalid WebSocket channel.' });
    return;
  }
  if (requestedChannel === 'command-centre' && !user.permissions.includes('admin:monitoring')) {
    res.status(403).json({ error: 'Permission admin:monitoring is required for command-centre channel.' });
    return;
  }

  const ticketId = `WST-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const rawTicket = crypto.randomBytes(32).toString('base64url');
  const ticketHash = hashInviteToken(rawTicket);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 30_000).toISOString();

  db.prepare(
    `INSERT INTO ws_tickets (
      ticket_id, ticket_hash, user_id, organization_id, role, channel, expires_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(ticketId, ticketHash, user.user_id, user.organization_id, user.role, requestedChannel, expiresAt, now.toISOString());

  res.status(201).json({
    ticket: rawTicket,
    expires_at: expiresAt,
    channel: requestedChannel,
  });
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
  const safeMedDecrypt = (field: string, val: unknown): string => {
    try {
      return decryptField(String(val ?? ''), `medical_profiles|${user.user_id}|${field}`);
    } catch {
      return '[Protected/Unavailable]';
    }
  };
  res.json({
    profile: {
      ...row,
      phone: safeMedDecrypt('phone', row.phone),
      blood_group: safeMedDecrypt('blood_group', row.blood_group),
      allergies: safeMedDecrypt('allergies', row.allergies),
      conditions: safeMedDecrypt('conditions', row.conditions),
      medications: safeMedDecrypt('medications', row.medications),
      medical_notes: safeMedDecrypt('medical_notes', row.medical_notes),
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
    encryptField((phone || '+91-90000-00000').trim(), `medical_profiles|${user.user_id}|phone`),
    encryptField((blood_group || 'UNKNOWN').trim().toUpperCase(), `medical_profiles|${user.user_id}|blood_group`),
    encryptField((allergies || 'None reported').trim(), `medical_profiles|${user.user_id}|allergies`),
    encryptField((conditions || 'None reported').trim(), `medical_profiles|${user.user_id}|conditions`),
    encryptField((medications || 'None reported').trim(), `medical_profiles|${user.user_id}|medications`),
    encryptField((medical_notes || '').trim(), `medical_profiles|${user.user_id}|medical_notes`),
    location_consent === false ? 0 : 1,
    now,
  );
  insertAuditLog(user.organization_id, 'MEDICAL_PROFILE_UPDATED', user.user_id, user.email, 'Updated victim medical profile');
  const updated = db.prepare('SELECT * FROM medical_profiles WHERE user_id = ?').get(user.user_id) as Record<string, unknown>;
  res.json({
    profile: {
      ...updated,
      phone: (phone || '+91-90000-00000').trim(),
      blood_group: (blood_group || 'UNKNOWN').trim().toUpperCase(),
      allergies: (allergies || 'None reported').trim(),
      conditions: (conditions || 'None reported').trim(),
      medications: (medications || 'None reported').trim(),
      medical_notes: (medical_notes || '').trim(),
      location_consent: Boolean(updated.location_consent),
    },
  });
});

app.get('/api/profile/contacts', requireAuth('profile:manage'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const rows = db
    .prepare('SELECT * FROM emergency_contacts WHERE user_id = ? ORDER BY priority_order ASC, created_at ASC')
    .all(user.user_id) as Array<Record<string, unknown>>;
  res.json({
    contacts: rows.map((r) => {
      let phone = String(r.phone ?? '');
      try {
        phone = decryptField(phone, `emergency_contacts|${String(r.contact_id)}|${String(r.organization_id)}|phone`);
      } catch {
        phone = '[Protected/Unavailable]';
      }
      return { ...r, phone, notify_on_critical: Boolean(r.notify_on_critical) };
    }),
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
    encryptField(phone.trim(), `emergency_contacts|${cid}|${user.organization_id}|phone`),
    Number.isFinite(priority_order) ? Number(priority_order) : 1,
    notify_on_critical === false ? 0 : 1,
    now,
  );
  insertAuditLog(user.organization_id, 'EMERGENCY_CONTACT_ADDED', cid, user.email, `Added ${name.trim()}`);
  const created = db.prepare('SELECT * FROM emergency_contacts WHERE contact_id = ?').get(cid) as Record<string, unknown>;
  res.status(201).json({ contact: { ...created, phone: phone.trim(), notify_on_critical: Boolean(created.notify_on_critical) } });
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
  if (!assertCrashEventAccess(user, eventRow)) {
    res.status(403).json({ error: 'CrashSense event access denied.' });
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

  const { decision, action } = req.body as { decision?: 'CONFIRM' | 'DISMISS'; action?: 'CONFIRM' | 'DISMISS' };
  const resolvedDecision = decision || action;
  const now = new Date().toISOString();
  if (resolvedDecision === 'DISMISS') {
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
  const evtOrgId = String(eventRow.organization_id);
  const evtLat = Number(eventRow.latitude ?? 0);
  const evtLon = Number(eventRow.longitude ?? 0);
  const coordsEnc = encryptCoords(evtLat, evtLon, `incidents|${incId}|${evtOrgId}|coords`);
  db.prepare(
    `INSERT INTO incidents (
      incident_id, organization_id, victim_user_id, status, priority, latitude, longitude, coords_enc, speed, impact_score,
      airbag_status, crash_sensor_triggered, source, is_simulation, disclaimer, notes, created_at, updated_at
    ) VALUES (?, ?, ?, 'INCIDENT_CREATED', ?, ?, ?, ?, 0, ?, 'unknown', 0, 'crash_sense_confirmed', ?, ?, ?, ?, ?)`,
  ).run(
    incId,
    evtOrgId,
    eventRow.user_id ? String(eventRow.user_id) : user.user_id,
    priority,
    coarsenCoord(evtLat),
    coarsenCoord(evtLon),
    coordsEnc,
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
  const user = req.authUser!;
  const orgId = resolveTargetOrg(req);
  const rows =
    user.role === 'PUBLIC_USER'
      ? (db
          .prepare('SELECT * FROM crash_sense_events WHERE organization_id = ? AND user_id = ? ORDER BY timestamp DESC LIMIT 50')
          .all(orgId, user.user_id) as Array<Record<string, unknown>>)
      : (db
          .prepare('SELECT * FROM crash_sense_events WHERE organization_id = ? ORDER BY timestamp DESC LIMIT 50')
          .all(orgId) as Array<Record<string, unknown>>);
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
  if (!isValidLatLon(latitude, longitude)) {
    res.status(400).json({ error: 'Valid numeric latitude [-90, 90] and longitude [-180, 180] are required.' });
    return;
  }
  const lat = Number(latitude);
  const lon = Number(longitude);
  const now = new Date().toISOString();
  const incId = `SOS-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const coordsEnc = encryptCoords(lat, lon, `incidents|${incId}|${orgId}|coords`);

  db.prepare(
    `INSERT INTO incidents (
      incident_id, organization_id, victim_user_id, status, priority, latitude, longitude, coords_enc, speed, impact_score,
      airbag_status, crash_sensor_triggered, source, is_simulation, disclaimer, notes, created_at, updated_at
    ) VALUES (?, ?, ?, 'INCIDENT_CREATED', 'CRITICAL', ?, ?, ?, 0, 95.0, 'unknown', 0, 'manual_sos', ?, ?, ?, ?, ?)`,
  ).run(
    incId,
    orgId,
    user.user_id,
    coarsenCoord(lat),
    coarsenCoord(lon),
    coordsEnc,
    is_simulation === false ? 0 : 1,
    'Manual SOS operates independently of Gemini AI.',
    notes || 'Manual SOS triggered from RescueNet Responder App.',
    now,
    now,
  );

  insertAuditLog(orgId, 'MANUAL_SOS_CREATED', incId, user.email, 'Manual SOS incident created');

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
  const authorized = rows.filter((row) => canAccessIncident(user, row));
  res.json({
    incidents: authorized.map((row) => formatIncidentForUser(user, row)),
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
  if (!canAccessIncident(user, row)) {
    res.status(403).json({ error: 'Incident access denied.' });
    return;
  }
  res.json({ incident: formatIncidentForUser(user, row) });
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

  if (user.role === 'PUBLIC_USER') {
    const rows = incidentId
      ? (db
          .prepare(
            `SELECT s.* FROM sms_notifications s
             JOIN incidents i ON i.incident_id = s.incident_id
             WHERE s.incident_id = ? AND s.organization_id = ? AND i.organization_id = ? AND i.victim_user_id = ?
             ORDER BY s.created_at DESC`,
          )
          .all(incidentId, orgId, orgId, user.user_id) as Array<Record<string, unknown>>)
      : (db
          .prepare(
            `SELECT s.* FROM sms_notifications s
             JOIN incidents i ON i.incident_id = s.incident_id
             WHERE s.organization_id = ? AND i.organization_id = ? AND i.victim_user_id = ?
             ORDER BY s.created_at DESC LIMIT 100`,
          )
          .all(orgId, orgId, user.user_id) as Array<Record<string, unknown>>);
    res.json({ notifications: rows });
    return;
  }

  if (!user.permissions.includes('admin:monitoring')) {
    res.status(403).json({ error: 'Permission admin:monitoring is required.' });
    return;
  }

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
  res.json({
    notifications: rows.map((r) => {
      const nid = String(r.notification_id);
      const norg = String(r.organization_id);
      const safeSmsDecrypt = (field: string, val: unknown): string => {
        try {
          return decryptField(String(val ?? ''), `sms_notifications|${nid}|${norg}|${field}`);
        } catch {
          return '[Protected/Unavailable]';
        }
      };
      return {
        ...r,
        recipient_phone: safeSmsDecrypt('recipient_phone', r.recipient_phone),
        message_body: safeSmsDecrypt('message_body', r.message_body),
        maps_link: safeSmsDecrypt('maps_link', r.maps_link),
      };
    }),
  });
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
app.get('/api/rescue-mesh/session-key', requireAuth('rescue_mesh:relay'), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const version = getActiveKeyVersion();
  const orgKey = deriveOrgMeshKey(user.organization_id, version);
  res.json({
    key_id: `org-mesh-${version}`,
    version,
    algorithm: 'AES-256-GCM',
    organization_id: user.organization_id,
    key_b64: orgKey.toString('base64'),
  });
});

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
    encryption_metadata?: { algorithm?: string; version?: string; nonce_b64?: string; key_id?: string };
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
  if (
    packet.encryption_metadata?.algorithm !== 'AES-256-GCM' ||
    !packet.encryption_metadata?.nonce_b64 ||
    !packet.ciphertext_b64
  ) {
    res.status(400).json({ error: 'Valid AES-256-GCM encryption_metadata and ciphertext_b64 are required.' });
    return;
  }

  let decryptedPayload: Record<string, unknown>;
  try {
    decryptedPayload = decryptRescueMeshPacketPayload({
      organizationId: orgId,
      packetId: packet.packet_id,
      version: packet.encryption_metadata.version || 'v1',
      nonceB64: packet.encryption_metadata.nonce_b64,
      ciphertextB64: packet.ciphertext_b64,
    });
  } catch (err) {
    insertSecurityEvent(
      'RESCUEMESH_CRYPTO_INVALID',
      `Rejected unauthenticated/corrupted RescueMesh packet ${packet.packet_id}: ${err instanceof Error ? err.message : 'decrypt error'}`,
      orgId,
      user.user_id,
      user.email,
    );
    res.status(400).json({ error: 'RescueMesh AES-256-GCM authentication or decryption failed.' });
    return;
  }

  const atRestCiphertext = encryptField(
    JSON.stringify(decryptedPayload),
    `rescue_mesh_packets|${packet.packet_id}|${orgId}`,
  );

  const packetOwner = db
    .prepare('SELECT organization_id FROM rescue_mesh_packets WHERE packet_id = ?')
    .get(packet.packet_id) as { organization_id: string } | undefined;
  if (packetOwner && packetOwner.organization_id !== orgId) {
    insertSecurityEvent(
      'TENANT_ACCESS_DENIED',
      `Cross-organization RescueMesh packet collision blocked for ${packet.packet_id}`,
      user.organization_id,
      user.user_id,
      user.email,
    );
    res.status(409).json({ error: 'Packet identifier conflict.' });
    return;
  }

  const existing = db
    .prepare('SELECT * FROM rescue_mesh_packets WHERE packet_id = ? AND organization_id = ?')
    .get(packet.packet_id, orgId) as Record<string, unknown> | undefined;

  const now = new Date().toISOString();
  if (existing) {
    db.prepare('UPDATE rescue_mesh_packets SET duplicate_count = duplicate_count + 1 WHERE packet_id = ? AND organization_id = ?').run(
      packet.packet_id,
      orgId,
    );
    const updated = db
      .prepare('SELECT * FROM rescue_mesh_packets WHERE packet_id = ? AND organization_id = ?')
      .get(packet.packet_id, orgId) as Record<string, unknown>;
    res.json({ outcome: 'DEDUPLICATED', packet: formatPacket(updated), orchestration: null });
    return;
  }

  const incidentOwner = db
    .prepare('SELECT organization_id FROM incidents WHERE incident_id = ?')
    .get(packet.incident_id) as { organization_id: string } | undefined;
  if (incidentOwner && incidentOwner.organization_id !== orgId) {
    insertSecurityEvent(
      'TENANT_ACCESS_DENIED',
      `Cross-organization RescueMesh incident collision blocked for ${packet.incident_id}`,
      user.organization_id,
      user.user_id,
      user.email,
    );
    res.status(409).json({ error: 'Incident identifier conflict.' });
    return;
  }

  const ageSec = (Date.now() - new Date(packet.created_at).getTime()) / 1000;
  const isExpired = Number.isNaN(ageSec) || ageSec > 3600 || packet.ttl <= 0;
  const deliveryStatus = isExpired ? 'EXPIRED' : 'ACKNOWLEDGED';

  const pktLat = Number(packet.latitude ?? 0);
  const pktLon = Number(packet.longitude ?? 0);
  const pktCoordsEnc = encryptCoords(pktLat, pktLon, `rescue_mesh_packets|${packet.packet_id}|${orgId}|coords`);

  db.prepare(
    `INSERT INTO rescue_mesh_packets (
      packet_id, organization_id, incident_id, sender_device_id, created_at, latitude, longitude, coords_enc,
      severity, classification, hop_count, ttl, delivery_status, transport_mode, is_simulation,
      duplicate_count, relayed_by, acknowledged_at, encryption_metadata_json, ciphertext_b64
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
  ).run(
    packet.packet_id,
    orgId,
    packet.incident_id,
    packet.sender_device_id,
    packet.created_at,
    coarsenCoord(pktLat),
    coarsenCoord(pktLon),
    pktCoordsEnc,
    packet.severity || 'CRITICAL',
    packet.classification || 'OFFLINE_SOS',
    packet.hop_count,
    packet.ttl,
    deliveryStatus,
    packet.transport_mode || 'WEB_QUEUE_RELAY',
    packet.is_simulation === false ? 0 : 1,
    user.email,
    isExpired ? null : now,
    JSON.stringify({ ...packet.encryption_metadata, version: packet.encryption_metadata.version || 'v1', verified: true }),
    atRestCiphertext,
  );

  let orchestration = null;
  if (!isExpired) {
    const existingInc = db
      .prepare('SELECT 1 FROM incidents WHERE incident_id = ? AND organization_id = ?')
      .get(packet.incident_id, orgId);
    if (!existingInc) {
      const incCoordsEnc = encryptCoords(pktLat, pktLon, `incidents|${packet.incident_id}|${orgId}|coords`);
      db.prepare(
        `INSERT INTO incidents (
          incident_id, organization_id, victim_user_id, status, priority, latitude, longitude, coords_enc, speed, impact_score,
          airbag_status, crash_sensor_triggered, source, is_simulation, disclaimer, notes, created_at, updated_at
        ) VALUES (?, ?, ?, 'INCIDENT_CREATED', ?, ?, ?, ?, 0, 88.0, 'unknown', 0, 'rescue_mesh_relay', ?, ?, ?, ?, ?)`,
      ).run(
        packet.incident_id,
        orgId,
        user.user_id,
        packet.severity || 'CRITICAL',
        coarsenCoord(pktLat),
        coarsenCoord(pktLon),
        incCoordsEnc,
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

  const saved = db
    .prepare('SELECT * FROM rescue_mesh_packets WHERE packet_id = ? AND organization_id = ?')
    .get(packet.packet_id, orgId) as Record<string, unknown>;
  res.json({ outcome: deliveryStatus, packet: formatPacket(saved), orchestration });
});

function formatPacket(r: Record<string, unknown>) {
  const exact = decryptCoords(r, `rescue_mesh_packets|${String(r.packet_id)}|${String(r.organization_id)}|coords`);
  const { coords_enc: _omitCoordsEnc, ...rest } = r;
  return {
    ...rest,
    latitude: exact.latitude,
    longitude: exact.longitude,
    coords_source: exact.source,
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
    const vid = resolveVolunteerIdForUser(user) || '';
    rows = db
      .prepare(
        `SELECT va.*, v.full_name AS volunteer_name
         FROM volunteer_assignments va
         JOIN volunteers v ON v.volunteer_id = va.volunteer_id
         WHERE va.volunteer_id = ? AND va.organization_id = ?
         ORDER BY va.updated_at DESC LIMIT 30`,
      )
      .all(vid, user.organization_id) as Array<Record<string, unknown>>;
  } else if (user.role === 'SUPER_ADMIN' || user.role === 'ORG_ADMIN' || user.role === 'DISPATCHER') {
    rows = db
      .prepare(
        `SELECT va.*, v.full_name AS volunteer_name
         FROM volunteer_assignments va
         JOIN volunteers v ON v.volunteer_id = va.volunteer_id
         WHERE va.organization_id = ?
         ORDER BY va.updated_at DESC LIMIT 50`,
      )
      .all(orgId) as Array<Record<string, unknown>>;
  } else {
    res.status(403).json({ error: 'Not authorized to view volunteer assignments.' });
    return;
  }

  const enriched = rows.map((r) => {
    const inc = db
      .prepare('SELECT * FROM incidents WHERE incident_id = ? AND organization_id = ?')
      .get(String(r.incident_id), String(r.organization_id)) as Record<string, unknown> | undefined;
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
  if (!assertVolunteerAssignmentAccess(user, row)) {
    res.status(403).json({ error: 'Volunteer assignment access denied.' });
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
  db.prepare(
    'UPDATE volunteer_assignments SET status = ?, notes = COALESCE(?, notes), updated_at = ? WHERE assignment_id = ? AND organization_id = ?',
  ).run(status, notes ?? null, now, req.params.assignmentId, String(row.organization_id));
  if (status === 'ACCEPTED' || status === 'ARRIVED') {
    db.prepare("UPDATE volunteers SET availability = 'BUSY', updated_at = ? WHERE volunteer_id = ? AND organization_id = ?").run(
      now,
      String(row.volunteer_id),
      String(row.organization_id),
    );
  } else if (status === 'COMPLETED' || status === 'REJECTED') {
    db.prepare("UPDATE volunteers SET availability = 'ONLINE', updated_at = ? WHERE volunteer_id = ? AND organization_id = ?").run(
      now,
      String(row.volunteer_id),
      String(row.organization_id),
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
  const rows = (
    user.role === 'SUPER_ADMIN' && !req.query.organization_id
      ? db.prepare('SELECT * FROM ambulances ORDER BY ambulance_id ASC').all()
      : db.prepare('SELECT * FROM ambulances WHERE organization_id = ? ORDER BY ambulance_id ASC').all(orgId)
  ) as Array<Record<string, unknown>>;
  const nowMs = Date.now();
  res.json({
    ambulances: rows.map((a) => ({
      ...a,
      location_stale: nowMs - Date.parse(String(a.updated_at || '')) > 300_000,
    })),
  });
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
  const parsedLat = latitude === undefined ? 0 : Number(latitude);
  const parsedLon = longitude === undefined ? 0 : Number(longitude);
  if (!isValidLatLon(parsedLat, parsedLon)) {
    res.status(400).json({ error: 'Ambulance latitude [-90, 90] and longitude [-180, 180] must be valid.' });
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
      const exact = decryptCoords(inc, `incidents|${String(inc.incident_id)}|${String(inc.organization_id)}|coords`);
      lat = exact.latitude;
      lon = exact.longitude;
    }
  } else if (!isValidLatLon(lat, lon)) {
    res.status(400).json({ error: 'Valid numeric lat [-90, 90] and lon [-180, 180] are required.' });
    return;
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
    ambulance: {
      ...amb,
      location_stale: Date.now() - Date.parse(String(amb.updated_at || '')) > 300_000,
    },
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
  if (String(hosp.readiness) === 'DIVERT' || String(hosp.ed_status) === 'DIVERT') {
    res.status(409).json({ error: 'Selected hospital is currently on DIVERT.' });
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

  if (latitude !== undefined || longitude !== undefined) {
    if (!isValidLatLon(latitude, longitude)) {
      res.status(400).json({ error: 'Latitude must be in [-90, 90] and longitude in [-180, 180].' });
      return;
    }
    db.prepare('UPDATE ambulances SET latitude = ?, longitude = ?, updated_at = ? WHERE ambulance_id = ?').run(
      Number(latitude),
      Number(longitude),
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
    let route = null;
    if (isValidLatLon(latitude, longitude)) {
      const exactInc = decryptCoords(inc, `incidents|${incId}|${orgId}|coords`);
      route = await computeRoute(Number(latitude), Number(longitude), exactInc.latitude, exactInc.longitude);
      db.prepare(
        `UPDATE safe_route_assignments
         SET route_provider = ?, is_fallback = ?, distance_km = ?, eta_minutes = ?,
             route_geometry_json = ?, alternative_routes_json = ?, updated_at = ?
         WHERE incident_id = ? AND ambulance_id = ? AND hospital_id IS NULL`,
      ).run(
        route.route_provider,
        route.is_fallback ? 1 : 0,
        route.distance_km,
        route.eta_minutes,
        JSON.stringify(route.route_geometry),
        JSON.stringify(route.alternative_routes),
        now,
        incId,
        ambulanceId,
      );
    }
    broadcastOrgEvent(orgId, 'ambulance:moved', { ambulance_id: ambulanceId, incident_id: incId });
    res.json({ ok: true, action: 'LOCATION_PING', updated_at: now, route });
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
  const exactInc = decryptCoords(inc, `incidents|${String(inc.incident_id)}|${String(inc.organization_id)}|coords`);
  const route = await computeRoute(Number(amb.latitude), Number(amb.longitude), exactInc.latitude, exactInc.longitude);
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
  if (!assertHospitalAccess(user, req.params.hospitalId, hosp)) {
    res.status(403).json({ error: 'Hospital access denied.' });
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
  if (!assertHospitalAccess(user, req.params.hospitalId, hosp)) {
    res.status(403).json({ error: 'Hospital access denied.' });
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
    incoming: rows.map((r) => {
      const exact = decryptCoords(r, `incidents|${String(r.incident_id)}|${String(r.organization_id)}|coords`);
      return {
        incident: {
          incident_id: r.incident_id,
          organization_id: r.organization_id,
          victim_user_id: r.victim_user_id || null,
          status: r.status,
          priority: r.priority,
          latitude: exact.latitude,
          longitude: exact.longitude,
          coords_source: exact.source,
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
      };
    }),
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
  if (!hosp) {
    res.status(404).json({ error: 'Hospital not found.' });
    return;
  }
  const hospOrgId = String(hosp.organization_id);
  if (!assertHospitalAccess(user, hospitalId, hosp)) {
    res.status(403).json({ error: 'Hospital access denied.' });
    return;
  }
  if (!isIncidentAssignedToHospital(hospitalId, incidentId, hospOrgId)) {
    res.status(403).json({ error: 'Incident is not assigned to this hospital.' });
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
     WHERE hospital_id = ? AND incident_id = ? AND organization_id = ?`,
  ).run(response_status, rejection_reason || null, user.email, user.email, now, hospitalId, incidentId, hospOrgId);

  const orch = db
    .prepare('SELECT * FROM orchestration_workflows WHERE incident_id = ? AND organization_id = ? ORDER BY updated_at DESC LIMIT 1')
    .get(incidentId, hospOrgId) as Record<string, unknown> | undefined;

  if (response_status === 'REJECTED') {
    const inc = db
      .prepare('SELECT * FROM incidents WHERE incident_id = ? AND organization_id = ?')
      .get(incidentId, hospOrgId) as Record<string, unknown>;
    const altHosp = findBestHospital(hospOrgId, Number(inc.latitude), Number(inc.longitude), [hospitalId]);
    if (altHosp) {
      db.prepare('UPDATE incidents SET assigned_hospital_id = ?, updated_at = ? WHERE incident_id = ? AND organization_id = ?').run(
        String(altHosp.hospital_id),
        now,
        incidentId,
        hospOrgId,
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
  if (!hosp) {
    res.status(404).json({ error: 'Hospital not found.' });
    return;
  }
  const hospOrgId = String(hosp.organization_id);
  if (!assertHospitalAccess(user, hospitalId, hosp)) {
    res.status(403).json({ error: 'Hospital access denied.' });
    return;
  }
  if (!isIncidentAssignedToHospital(hospitalId, incidentId, hospOrgId)) {
    res.status(403).json({ error: 'Incident is not assigned to this hospital.' });
    return;
  }
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE hospital_incident_responses
     SET handover_acknowledged_at = ?, handover_sbar_json = ?, response_status = 'ARRIVED', updated_at = ?
     WHERE hospital_id = ? AND incident_id = ? AND organization_id = ?`,
  ).run(now, JSON.stringify(sbar_summary || {}), now, hospitalId, incidentId, hospOrgId);
  db.prepare("UPDATE incidents SET status = 'RESOLVED', updated_at = ? WHERE incident_id = ? AND organization_id = ?").run(
    now,
    incidentId,
    hospOrgId,
  );

  const inc = db
    .prepare('SELECT assigned_ambulance_id FROM incidents WHERE incident_id = ? AND organization_id = ?')
    .get(incidentId, hospOrgId) as { assigned_ambulance_id: string | null } | undefined;
  if (inc?.assigned_ambulance_id) {
    db.prepare("UPDATE ambulances SET status = 'AVAILABLE', updated_at = ? WHERE ambulance_id = ? AND organization_id = ?").run(
      now,
      inc.assigned_ambulance_id,
      hospOrgId,
    );
  }

  const orch = db
    .prepare('SELECT * FROM orchestration_workflows WHERE incident_id = ? AND organization_id = ? ORDER BY updated_at DESC LIMIT 1')
    .get(incidentId, hospOrgId) as Record<string, unknown> | undefined;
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
  if (!cleanId) {
    res.status(400).json({ error: 'organization_id must contain alphanumeric, hyphen, or underscore characters.' });
    return;
  }
  const existingOrg = db.prepare('SELECT 1 FROM organizations WHERE organization_id = ?').get(cleanId);
  if (existingOrg) {
    res.status(409).json({ error: 'Organization already exists.' });
    return;
  }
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
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const cleanName = typeof display_name === 'string' ? display_name.trim() : '';
  if (!cleanEmail || cleanEmail.length > 254 || !EMAIL_REGEX.test(cleanEmail) || cleanName.length < 2 || cleanName.length > 100 || !password || password.length < 8 || password.length > 128) {
    res.status(400).json({ error: 'Valid email, display_name (2-100 chars), and password (8-128 chars) required.' });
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
  const orgExists = db.prepare('SELECT 1 FROM organizations WHERE organization_id = ?').get(targetOrg);
  if (!orgExists) {
    res.status(404).json({ error: 'Target organization not found.' });
    return;
  }
  const dup = db.prepare('SELECT 1 FROM users WHERE LOWER(email) = ?').get(cleanEmail);
  if (dup) {
    res.status(409).json({ error: 'An account with this email already exists.' });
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
    cleanEmail,
    cleanName,
    hashPassword(password),
    targetOrg,
    role,
    ambulance_id || null,
    hospital_id || null,
    now,
    now,
  );
  insertAuditLog(targetOrg, 'USER_CREATED', uid, actor.email, `Created ${cleanEmail} (${role})`);
  const created = db.prepare('SELECT * FROM users WHERE user_id = ?').get(uid) as Record<string, unknown>;
  res.status(201).json({ user: getUserProfileByRow(created) });
});

app.post('/api/admin/invites', requireAuth('admin:users_manage'), (req: AuthedRequest, res) => {
  const actor = req.authUser!;
  const { role, organization_id, expires_in_hours } = req.body as {
    role?: unknown;
    organization_id?: unknown;
    expires_in_hours?: unknown;
  };

  const targetRole = (typeof role === 'string' ? role.trim() : '').toUpperCase();
  const invitableRoles = new Set(['AMBULANCE_DRIVER', 'HOSPITAL_CLINICIAN', 'VOLUNTEER', 'PUBLIC_USER']);
  if (!invitableRoles.has(targetRole)) {
    res.status(400).json({ error: 'Invitation role must be AMBULANCE_DRIVER, HOSPITAL_CLINICIAN, VOLUNTEER, or PUBLIC_USER.' });
    return;
  }

  const requestedOrg = typeof organization_id === 'string' ? organization_id.trim() : '';
  if (requestedOrg && actor.role !== 'SUPER_ADMIN' && requestedOrg !== actor.organization_id) {
    res.status(403).json({ error: 'Only SUPER_ADMIN can issue invitations for another organization.' });
    return;
  }
  const targetOrg = actor.role === 'SUPER_ADMIN' && requestedOrg ? requestedOrg : actor.organization_id;
  const orgExists = db.prepare('SELECT 1 FROM organizations WHERE organization_id = ?').get(targetOrg);
  if (!orgExists) {
    res.status(404).json({ error: 'Target organization not found.' });
    return;
  }

  const ttlHours =
    typeof expires_in_hours === 'number' && Number.isFinite(expires_in_hours) && expires_in_hours > 0 && expires_in_hours <= 168
      ? expires_in_hours
      : 24;
  const inviteId = `INV-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashInviteToken(rawToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlHours * 3600_000).toISOString();

  db.prepare(
    `INSERT INTO registration_invites (
      invite_id, token_hash, organization_id, role, created_by, expires_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(inviteId, tokenHash, targetOrg, targetRole, actor.email, expiresAt, now.toISOString());

  insertAuditLog(targetOrg, 'REGISTRATION_INVITE_CREATED', inviteId, actor.email, `Role=${targetRole}`);
  res.status(201).json({
    invite_id: inviteId,
    invite_token: rawToken,
    organization_id: targetOrg,
    role: targetRole,
    expires_at: expiresAt,
  });
});

app.patch('/api/admin/users/:userId/status', requireAuth('admin:users_manage'), (req: AuthedRequest, res) => {
  const actor = req.authUser!;
  if (req.params.userId === actor.user_id) {
    res.status(400).json({ error: 'Administrators cannot modify their own active account status.' });
    return;
  }
  const target = db.prepare('SELECT * FROM users WHERE user_id = ?').get(req.params.userId) as
    | Record<string, unknown>
    | undefined;
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  const targetOrgId = String(target.organization_id);
  if (!assertOrgAccess(actor, targetOrgId, 'user')) {
    res.status(403).json({ error: 'Organization access denied.' });
    return;
  }
  if (String(target.role) === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') {
    insertSecurityEvent(
      'PRIVILEGE_ESCALATION_BLOCKED',
      `User ${actor.user_id} (${actor.role}) attempted status change on SUPER_ADMIN ${req.params.userId}`,
      targetOrgId,
      actor.user_id,
      actor.email,
    );
    res.status(403).json({ error: 'Only SUPER_ADMIN can modify a SUPER_ADMIN account.' });
    return;
  }
  const { status: nextStatus } = req.body as { status?: unknown };
  const allowedStatuses = new Set(['ACTIVE', 'SUSPENDED', 'LOCKED', 'DELETED']);
  if (typeof nextStatus !== 'string' || !allowedStatuses.has(nextStatus)) {
    res.status(400).json({ error: 'Status must be ACTIVE, SUSPENDED, LOCKED, or DELETED.' });
    return;
  }
  db.prepare(
    'UPDATE users SET status = ?, token_version = COALESCE(token_version, 1) + 1, updated_at = ? WHERE user_id = ? AND organization_id = ?',
  ).run(
    nextStatus,
    new Date().toISOString(),
    req.params.userId,
    targetOrgId,
  );
  insertSecurityEvent(
    'USER_STATUS_CHANGED',
    `${req.params.userId} -> ${nextStatus} by ${actor.email}`,
    targetOrgId,
    req.params.userId,
  );
  if (nextStatus !== 'ACTIVE') {
    terminateUserWebSockets(req.params.userId, `Account status changed to ${nextStatus}`);
  }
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
  terminateUserWebSockets(req.params.userId, 'Account soft-deleted');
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
          .prepare('SELECT * FROM security_events WHERE organization_id = ? ORDER BY id DESC LIMIT 100')
          .all(orgId);
  res.json({ events });
});

// --- Authenticated AI Services (Gemini 4 Hydrogen + Deterministic Fallbacks) ---
const AI_RATE_WINDOW_MS = 60_000;
const AI_RATE_MAX_REQUESTS = 15;
const aiRateLimits = new Map<string, { count: number; resetAt: number }>();

function checkAiRateLimit(userId: string): boolean {
  const now = Date.now();
  if (aiRateLimits.size >= 5000) {
    for (const [k, v] of aiRateLimits.entries()) {
      if (v.resetAt < now) aiRateLimits.delete(k);
    }
  }
  const entry = aiRateLimits.get(userId);
  if (!entry || entry.resetAt < now) {
    aiRateLimits.set(userId, { count: 1, resetAt: now + AI_RATE_WINDOW_MS });
    return true;
  }
  if (entry.count >= AI_RATE_MAX_REQUESTS) {
    return false;
  }
  entry.count += 1;
  return true;
}

app.post('/api/ai/first-aid', requireAuth('ai:first_aid'), async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (!checkAiRateLimit(user.user_id)) {
    res.status(429).json({ error: 'AI rate limit exceeded. Please wait before retrying.' });
    return;
  }
  const { query, situation, preferred_language, language, incident_context, incident_id } = req.body as {
    query?: unknown;
    situation?: unknown;
    preferred_language?: 'en' | 'ta';
    language?: 'en' | 'ta';
    incident_context?: unknown;
    incident_id?: unknown;
  };
  const effectiveQuery = typeof query === 'string' ? query : situation;
  const effectiveLang = preferred_language || language;
  if (typeof effectiveQuery !== 'string' || !effectiveQuery.trim() || effectiveQuery.trim().length > 2000) {
    res.status(400).json({ error: 'Query (1-2000 chars) is required.' });
    return;
  }
  const incIdTrimmed = typeof incident_id === 'string' ? incident_id.trim() : '';
  let targetInc: Record<string, unknown> | undefined;
  if (incIdTrimmed) {
    targetInc = db.prepare('SELECT * FROM incidents WHERE incident_id = ?').get(incIdTrimmed) as
      | Record<string, unknown>
      | undefined;
    if (targetInc && !canAccessIncident(user, targetInc)) {
      res.status(403).json({ error: 'Incident access denied.' });
      return;
    }
  }

  const result = await generateFirstAidGuidance({
    query: effectiveQuery.trim(),
    preferred_language: effectiveLang === 'ta' ? 'ta' : 'en',
    incident_context: typeof incident_context === 'string' ? incident_context : undefined,
  });

  if (targetInc) {
    const reportId = `FAR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO first_aid_reports (
        report_id, organization_id, incident_id, reported_by, language, raw_input,
        structured_summary_json, safe_actions_json, emergency_level, provider, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      reportId,
      String(targetInc.organization_id),
      incIdTrimmed,
      user.email,
      result.language,
      effectiveQuery.trim().slice(0, 1500),
      JSON.stringify(result.structured_summary),
      JSON.stringify(result.immediate_safe_actions),
      result.emergency_level,
      result.provider,
      now,
    );
    insertAuditLog(
      String(targetInc.organization_id),
      'FIRST_AID_REPORT_ATTACHED',
      incIdTrimmed,
      user.email,
      `Attached FirstAid summary (${result.emergency_level})`,
    );
    broadcastOrgEvent(String(targetInc.organization_id), 'first_aid:reported', {
      incident_id: incIdTrimmed,
      report_id: reportId,
    });
  }

  res.json(result);
});

app.post('/api/ai/translate', requireAuth('ai:translate'), async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (!checkAiRateLimit(user.user_id)) {
    res.status(429).json({ error: 'AI rate limit exceeded. Please wait before retrying.' });
    return;
  }
  const { text, source_lang, target_lang } = req.body as {
    text?: unknown;
    source_lang?: unknown;
    target_lang?: unknown;
  };
  if (typeof text !== 'string' || !text.trim() || text.trim().length > 1000) {
    res.status(400).json({ error: 'Text (1-1000 chars) is required.' });
    return;
  }
  const src = typeof source_lang === 'string' ? source_lang.trim().toLowerCase() : 'en';
  const tgt = typeof target_lang === 'string' ? target_lang.trim().toLowerCase() : 'ta';
  if ((src !== 'en' && src !== 'ta') || (tgt !== 'en' && tgt !== 'ta')) {
    res.status(400).json({ error: 'Supported languages are en and ta only.' });
    return;
  }
  const result = await translateEmergencyText({
    text: text.trim(),
    source_lang: src,
    target_lang: tgt,
  });
  res.json(result);
});

app.post('/api/ai/trauma-handover', requireAuth('ai:handover'), async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (!checkAiRateLimit(user.user_id)) {
    res.status(429).json({ error: 'AI rate limit exceeded. Please wait before retrying.' });
    return;
  }
  const { incident_id, notes } = req.body as { incident_id?: unknown; notes?: unknown };
  const incId = typeof incident_id === 'string' ? incident_id.trim() : '';
  const cleanNotes = typeof notes === 'string' ? notes.trim().slice(0, 1000) : undefined;
  let record: Record<string, unknown> = { incident_id: incId || 'SIM-EVAL', notes: cleanNotes };
  if (incId) {
    const found = db.prepare('SELECT * FROM incidents WHERE incident_id = ?').get(incId) as
      | Record<string, unknown>
      | undefined;
    if (found) {
      if (!canAccessIncident(user, found)) {
        res.status(403).json({ error: 'Incident access denied.' });
        return;
      }
      const victimSnap = getVictimSnapshot(found.victim_user_id ? String(found.victim_user_id) : null);
      const firstAid = getFirstAidReportsForIncident(incId);
      record = { ...found, notes: cleanNotes || found.notes, victim_snapshot: victimSnap, first_aid_reports: firstAid };
    }
  }
  const result = await generateTraumaHandover(record);
  res.json(result);
});

app.post('/api/ai/incident-summary', requireAuth('ai:summary'), async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (!checkAiRateLimit(user.user_id)) {
    res.status(429).json({ error: 'AI rate limit exceeded. Please wait before retrying.' });
    return;
  }
  const { incident_id, notes } = req.body as { incident_id?: unknown; notes?: unknown };
  const incId = typeof incident_id === 'string' ? incident_id.trim() : '';
  const cleanNotes = typeof notes === 'string' ? notes.trim().slice(0, 1000) : undefined;
  let record: Record<string, unknown> = { incident_id: incId || 'SIM-EVAL', notes: cleanNotes };
  if (incId) {
    const found = db.prepare('SELECT * FROM incidents WHERE incident_id = ?').get(incId) as
      | Record<string, unknown>
      | undefined;
    if (found) {
      if (!canAccessIncident(user, found)) {
        res.status(403).json({ error: 'Incident access denied.' });
        return;
      }
      record = { ...found, notes: cleanNotes || found.notes };
    }
  }
  const result = await generateIncidentSummary(record);
  res.json(result);
});

// --- Centralized Error Handler (Never leak stack traces or SQL errors) ---
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: 'Malformed JSON request body.' });
    return;
  }
  if (err instanceof CoordinateIntegrityError) {
    insertSecurityEvent('GPS_DECRYPTION_FAILED', err.message);
    res.status(422).json({ error: 'Encrypted GPS coordinate verification failed.' });
    return;
  }
  if (!IS_PRODUCTION) {
    console.error('[RescueNet Error]', err instanceof Error ? err.message : 'Unknown error');
  }
  res.status(500).json({ error: 'Internal server error.' });
});

export function validateProductionConfig(env: NodeJS.ProcessEnv = process.env): void {
  const isProd = (env.RESCUENET_ENV || 'development').trim().toLowerCase() === 'production';
  if (!isProd) return;
  const rawOrigins = (env.RESCUENET_ALLOWED_ORIGINS || '').trim();
  const appUrl = (env.APP_URL || '').trim();
  if (rawOrigins === '*' || (!rawOrigins && (!appUrl || appUrl === 'MY_APP_URL'))) {
    throw new Error(
      'FATAL: RESCUENET_ALLOWED_ORIGINS (or valid APP_URL) must be explicitly configured in production without wildcards.',
    );
  }
}

// --- Vite Middleware / Static Production Mount ---
async function startServer() {
  validateProductionConfig();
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

if (process.env.RESCUENET_DISABLE_AUTO_START !== 'true') {
  startServer();
}

export { app, server, startServer };
