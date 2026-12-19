import crypto from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { decryptField } from './crypto.ts';

const DB_PATH = process.env.RESCUENET_DB_PATH
  ? path.resolve(process.env.RESCUENET_DB_PATH)
  : path.resolve(process.cwd(), 'rescuenet_runtime.db');

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');

export const ENVIRONMENT = (process.env.RESCUENET_ENV || 'development').trim().toLowerCase();
export const IS_PRODUCTION = ENVIRONMENT === 'production';

const INSECURE_JWT_PLACEHOLDERS = new Set([
  'change-me',
  'changeme',
  'secret',
  'jwt-secret',
  'rescuenet-secret',
  'my_jwt_secret',
  'default',
]);

export function resolveJwtSecret(
  envValue = process.env.RESCUENET_JWT_SECRET,
  isProduction = IS_PRODUCTION,
): string {
  const trimmed = (envValue || '').trim();
  if (isProduction) {
    if (!trimmed || trimmed.length < 32 || INSECURE_JWT_PLACEHOLDERS.has(trimmed.toLowerCase())) {
      throw new Error(
        'FATAL: RESCUENET_JWT_SECRET must be set to a strong secret (>= 32 characters) in production.',
      );
    }
    return trimmed;
  }
  return trimmed || crypto.randomBytes(32).toString('hex');
}

const JWT_SECRET = resolveJwtSecret();

export function hashInviteToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export const ROLE_PERMISSION_MATRIX: Record<
  string,
  { description: string; permissions: string[] }
> = {
  SUPER_ADMIN: {
    description: 'Cross-organization platform administrator',
    permissions: [
      'org:manage',
      'admin:overview',
      'admin:monitoring',
      'admin:users_manage',
      'admin:roles_read',
      'admin:security_read',
      'admin:audit_read',
      'incident:read',
      'incident:simulate',
      'incident:update_status',
      'incident:assign_ambulance',
      'incident:assign_hospital',
      'ambulance:read',
      'ambulance:register',
      'hospital:read',
      'hospital:register',
      'hospital:capacity_update',
      'hospital:respond',
      'hospital:handover_ack',
      'crash_sense:evaluate',
      'crash_sense:read',
      'rescue_mesh:relay',
      'rescue_mesh:read',
      'safe_route:read',
      'safe_route:dispatch',
      'safe_route:driver_update',
      'driver:read_assignment',
      'driver:update_status',
      'volunteer:discover',
      'volunteer:respond',
      'profile:manage',
      'orchestration:trigger',
      'orchestration:read',
      'orchestration:override',
      'ai:first_aid',
      'ai:translate',
      'ai:handover',
      'ai:summary',
    ],
  },
  ORG_ADMIN: {
    description: 'Organization-scoped administrator for monitoring, users, fleet, hospitals, and SMS logs',
    permissions: [
      'admin:overview',
      'admin:monitoring',
      'admin:users_manage',
      'admin:roles_read',
      'admin:security_read',
      'admin:audit_read',
      'incident:read',
      'ambulance:read',
      'ambulance:register',
      'hospital:read',
      'hospital:register',
      'crash_sense:read',
      'rescue_mesh:read',
      'safe_route:read',
      'volunteer:discover',
      'orchestration:read',
      'ai:first_aid',
      'ai:translate',
      'ai:summary',
    ],
  },
  DISPATCHER: {
    description: 'Command Centre emergency operator',
    permissions: [
      'incident:read',
      'incident:simulate',
      'incident:update_status',
      'incident:assign_ambulance',
      'incident:assign_hospital',
      'ambulance:read',
      'hospital:read',
      'crash_sense:read',
      'rescue_mesh:read',
      'safe_route:read',
      'safe_route:dispatch',
      'volunteer:discover',
      'orchestration:trigger',
      'orchestration:read',
      'orchestration:override',
      'admin:audit_read',
      'admin:monitoring',
      'ai:first_aid',
      'ai:translate',
      'ai:handover',
      'ai:summary',
    ],
  },
  AMBULANCE_DRIVER: {
    description: 'Assigned ambulance unit operator with hospital selection and live telemetry',
    permissions: [
      'incident:read',
      'ambulance:read',
      'hospital:read',
      'safe_route:read',
      'safe_route:driver_update',
      'driver:read_assignment',
      'driver:update_status',
      'orchestration:read',
      'ai:first_aid',
      'ai:translate',
      'ai:handover',
    ],
  },
  HOSPITAL_CLINICIAN: {
    description: 'Hospital clinician managing TraumaReady intake, facilities, and SBAR handovers',
    permissions: [
      'incident:read',
      'hospital:read',
      'hospital:capacity_update',
      'hospital:respond',
      'hospital:handover_ack',
      'safe_route:read',
      'orchestration:read',
      'ai:handover',
      'ai:summary',
      'ai:translate',
    ],
  },
  HOSPITAL_BED_MANAGER: {
    description: 'Hospital bed, equipment, and ED readiness coordinator',
    permissions: [
      'hospital:read',
      'hospital:capacity_update',
      'hospital:respond',
      'safe_route:read',
    ],
  },
  VOLUNTEER: {
    description: 'Nearby emergency volunteer discovering and assisting incidents with consent',
    permissions: [
      'volunteer:discover',
      'volunteer:respond',
      'profile:manage',
      'ai:first_aid',
      'ai:translate',
      'safe_route:read',
    ],
  },
  PUBLIC_USER: {
    description: 'Citizen responder managing profile, contacts, SOS, CrashSense, RescueMesh, and FirstAid',
    permissions: [
      'profile:manage',
      'incident:simulate',
      'incident:read_public',
      'crash_sense:evaluate',
      'crash_sense:read',
      'rescue_mesh:relay',
      'rescue_mesh:read',
      'safe_route:read',
      'orchestration:trigger',
      'orchestration:read',
      'ai:first_aid',
      'ai:translate',
    ],
  },
};

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export const JWT_ISSUER = 'rescuenet-ai';
export const JWT_AUDIENCE = 'rescuenet-client';

export interface JwtPayload {
  sub: string;
  email: string;
  role: string;
  organization_id: string;
  ambulance_id: string | null;
  hospital_id: string | null;
  volunteer_id: string | null;
  tv?: number;
  iss?: string;
  aud?: string;
  exp: number;
}

export function signToken(payload: Omit<JwtPayload, 'exp' | 'iss' | 'aud'>, ttlSeconds = 3600): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(
    JSON.stringify({
      ...payload,
      iss: JWT_ISSUER,
      aud: JWT_AUDIENCE,
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    }),
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${sig}`;
}

export function verifyToken(token: string): JwtPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, body, sig] = parts;
    const expected = crypto
      .createHmac('sha256', JWT_SECRET)
      .update(`${header}.${body}`)
      .digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as JwtPayload;
    if (!decoded.exp || decoded.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    if (decoded.iss !== JWT_ISSUER || decoded.aud !== JWT_AUDIENCE) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

function ensureColumn(table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

export function initDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS organizations (
      organization_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      region TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      user_id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      organization_id TEXT NOT NULL,
      role TEXT NOT NULL,
      ambulance_id TEXT,
      hospital_id TEXT,
      volunteer_id TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(organization_id)
    );

    CREATE TABLE IF NOT EXISTS medical_profiles (
      user_id TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      blood_group TEXT NOT NULL DEFAULT 'UNKNOWN',
      allergies TEXT NOT NULL DEFAULT 'None reported',
      conditions TEXT NOT NULL DEFAULT 'None reported',
      medications TEXT NOT NULL DEFAULT 'None reported',
      medical_notes TEXT NOT NULL DEFAULT '',
      location_consent INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(user_id)
    );

    CREATE TABLE IF NOT EXISTS emergency_contacts (
      contact_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      organization_id TEXT NOT NULL,
      name TEXT NOT NULL,
      relationship TEXT NOT NULL,
      phone TEXT NOT NULL,
      priority_order INTEGER NOT NULL DEFAULT 1,
      notify_on_critical INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(user_id),
      FOREIGN KEY (organization_id) REFERENCES organizations(organization_id)
    );

    CREATE TABLE IF NOT EXISTS ambulances (
      ambulance_id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      callsign TEXT NOT NULL,
      registration_number TEXT NOT NULL DEFAULT 'KA-01-EM-0001',
      ambulance_type TEXT NOT NULL DEFAULT 'ALS',
      capabilities TEXT NOT NULL DEFAULT 'Oxygen, Defibrillator, Trauma Kit',
      contact_phone TEXT NOT NULL DEFAULT '+91-90000-00001',
      status TEXT NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      driver_name TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(organization_id)
    );

    CREATE TABLE IF NOT EXISTS hospitals (
      hospital_id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      name TEXT NOT NULL,
      address TEXT NOT NULL DEFAULT 'Main Arterial Corridor',
      zone TEXT NOT NULL,
      contact_phone TEXT NOT NULL DEFAULT '+91-80-4000-1000',
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      readiness TEXT NOT NULL,
      ed_status TEXT NOT NULL,
      trauma_level TEXT NOT NULL,
      specialties TEXT NOT NULL,
      total_beds INTEGER NOT NULL,
      available_beds INTEGER NOT NULL,
      icu_total INTEGER NOT NULL,
      icu_available INTEGER NOT NULL,
      trauma_bays_total INTEGER NOT NULL,
      trauma_bays_available INTEGER NOT NULL,
      ventilators_available INTEGER NOT NULL DEFAULT 4,
      oxygen_available INTEGER NOT NULL DEFAULT 1,
      ot_available INTEGER NOT NULL DEFAULT 1,
      blood_bank_available INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(organization_id)
    );

    CREATE TABLE IF NOT EXISTS volunteers (
      volunteer_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      organization_id TEXT NOT NULL,
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      skills TEXT NOT NULL DEFAULT 'Basic First Aid, Scene Safety',
      verified_responder INTEGER NOT NULL DEFAULT 0,
      availability TEXT NOT NULL DEFAULT 'ONLINE',
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      location_consent INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(user_id),
      FOREIGN KEY (organization_id) REFERENCES organizations(organization_id)
    );

    CREATE TABLE IF NOT EXISTS volunteer_assignments (
      assignment_id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      incident_id TEXT NOT NULL,
      volunteer_id TEXT NOT NULL,
      distance_km REAL NOT NULL,
      eta_minutes REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'NOTIFIED',
      notes TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE (incident_id, volunteer_id)
    );

    CREATE TABLE IF NOT EXISTS incidents (
      incident_id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      victim_user_id TEXT,
      status TEXT NOT NULL,
      priority TEXT NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      speed REAL NOT NULL,
      impact_score REAL NOT NULL,
      airbag_status TEXT NOT NULL,
      crash_sensor_triggered INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL,
      is_simulation INTEGER NOT NULL DEFAULT 1,
      disclaimer TEXT NOT NULL,
      assigned_ambulance_id TEXT,
      assigned_hospital_id TEXT,
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(organization_id)
    );

    CREATE TABLE IF NOT EXISTS sms_notifications (
      notification_id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      incident_id TEXT NOT NULL,
      recipient_name TEXT NOT NULL,
      recipient_phone TEXT NOT NULL,
      recipient_role TEXT NOT NULL,
      channel TEXT NOT NULL,
      message_body TEXT NOT NULL,
      maps_link TEXT NOT NULL,
      delivery_status TEXT NOT NULL,
      acknowledged_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS first_aid_reports (
      report_id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      incident_id TEXT,
      reported_by TEXT NOT NULL,
      language TEXT NOT NULL,
      raw_input TEXT NOT NULL,
      structured_summary_json TEXT NOT NULL,
      safe_actions_json TEXT NOT NULL,
      emergency_level TEXT NOT NULL,
      provider TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS hospital_incident_responses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hospital_id TEXT NOT NULL,
      incident_id TEXT NOT NULL,
      organization_id TEXT NOT NULL,
      response_status TEXT NOT NULL,
      rejection_reason TEXT,
      acknowledged_by TEXT,
      responded_by TEXT,
      handover_acknowledged_at TEXT,
      handover_sbar_json TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE (hospital_id, incident_id)
    );

    CREATE TABLE IF NOT EXISTS crash_sense_events (
      event_id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      user_id TEXT,
      is_simulation INTEGER NOT NULL,
      classification TEXT NOT NULL,
      score REAL NOT NULL,
      confidence REAL NOT NULL,
      contributing_signals_json TEXT NOT NULL,
      missing_signals_json TEXT NOT NULL,
      warnings_json TEXT NOT NULL,
      uncertainty_note TEXT NOT NULL,
      requires_manual_confirmation INTEGER NOT NULL,
      confirmation_status TEXT NOT NULL,
      confirmation_deadline_at TEXT,
      linked_incident_id TEXT,
      latitude REAL,
      longitude REAL,
      gps_accuracy REAL,
      payload_json TEXT NOT NULL,
      timestamp TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rescue_mesh_packets (
      packet_id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      incident_id TEXT NOT NULL,
      sender_device_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      severity TEXT NOT NULL,
      classification TEXT NOT NULL,
      hop_count INTEGER NOT NULL,
      ttl INTEGER NOT NULL,
      delivery_status TEXT NOT NULL,
      transport_mode TEXT NOT NULL,
      is_simulation INTEGER NOT NULL,
      duplicate_count INTEGER NOT NULL DEFAULT 0,
      relayed_by TEXT,
      acknowledged_at TEXT,
      encryption_metadata_json TEXT NOT NULL,
      ciphertext_b64 TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS safe_route_assignments (
      assignment_id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      incident_id TEXT NOT NULL,
      ambulance_id TEXT NOT NULL,
      hospital_id TEXT,
      status TEXT NOT NULL,
      route_provider TEXT NOT NULL,
      is_fallback INTEGER NOT NULL,
      distance_km REAL NOT NULL,
      eta_minutes REAL NOT NULL,
      route_geometry_json TEXT NOT NULL,
      alternative_routes_json TEXT NOT NULL DEFAULT '[]',
      is_simulation INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orchestration_workflows (
      orchestration_id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      incident_id TEXT,
      crash_event_id TEXT,
      rescue_mesh_packet_id TEXT,
      assignment_id TEXT,
      assigned_ambulance_id TEXT,
      assigned_hospital_id TEXT,
      current_stage TEXT NOT NULL,
      previous_stage TEXT,
      trigger_type TEXT NOT NULL,
      is_simulation INTEGER NOT NULL,
      confirmation_status TEXT NOT NULL,
      ambulance_eta_minutes REAL,
      hospital_eta_minutes REAL,
      failure_reason TEXT,
      cancellation_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orchestration_events (
      event_id TEXT PRIMARY KEY,
      orchestration_id TEXT NOT NULL,
      incident_id TEXT,
      from_stage TEXT,
      to_stage TEXT NOT NULL,
      event_type TEXT NOT NULL,
      actor TEXT NOT NULL,
      details TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      actor TEXT NOT NULL,
      details TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS security_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id TEXT,
      event_type TEXT NOT NULL,
      user_id TEXT,
      email TEXT,
      details TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  // Backward-compatible schema migrations if DB already existed from earlier run
  ensureColumn('users', 'volunteer_id', 'TEXT');
  ensureColumn('ambulances', 'registration_number', "TEXT NOT NULL DEFAULT 'KA-01-EM-0001'");
  ensureColumn('ambulances', 'ambulance_type', "TEXT NOT NULL DEFAULT 'ALS'");
  ensureColumn('ambulances', 'capabilities', "TEXT NOT NULL DEFAULT 'Oxygen, Defibrillator, Trauma Kit'");
  ensureColumn('ambulances', 'contact_phone', "TEXT NOT NULL DEFAULT '+91-90000-00001'");
  ensureColumn('hospitals', 'address', "TEXT NOT NULL DEFAULT 'Main Arterial Corridor'");
  ensureColumn('hospitals', 'contact_phone', "TEXT NOT NULL DEFAULT '+91-80-4000-1000'");
  ensureColumn('hospitals', 'ventilators_available', 'INTEGER NOT NULL DEFAULT 4');
  ensureColumn('hospitals', 'oxygen_available', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('hospitals', 'ot_available', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('hospitals', 'blood_bank_available', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('users', 'token_version', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('incidents', 'victim_user_id', 'TEXT');
  ensureColumn('incidents', 'crash_sensor_triggered', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('incidents', 'coords_enc', 'TEXT');
  ensureColumn('rescue_mesh_packets', 'coords_enc', 'TEXT');
  ensureColumn('crash_sense_events', 'confirmation_deadline_at', 'TEXT');
  ensureColumn('safe_route_assignments', 'alternative_routes_json', "TEXT NOT NULL DEFAULT '[]'");

  db.exec(`
    CREATE TABLE IF NOT EXISTS registration_invites (
      invite_id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      organization_id TEXT NOT NULL,
      role TEXT NOT NULL,
      created_by TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      used_by_user_id TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(organization_id)
    );

    CREATE TABLE IF NOT EXISTS ws_tickets (
      ticket_id TEXT PRIMARY KEY,
      ticket_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL,
      organization_id TEXT NOT NULL,
      role TEXT NOT NULL,
      channel TEXT NOT NULL DEFAULT 'general',
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_incidents_org_status ON incidents(organization_id, status);
    CREATE INDEX IF NOT EXISTS idx_contacts_user ON emergency_contacts(user_id);
    CREATE INDEX IF NOT EXISTS idx_sms_incident ON sms_notifications(incident_id);
    CREATE INDEX IF NOT EXISTS idx_vol_assign_inc ON volunteer_assignments(incident_id, volunteer_id);
    CREATE INDEX IF NOT EXISTS idx_reg_invites_hash ON registration_invites(token_hash);
    CREATE INDEX IF NOT EXISTS idx_ws_tickets_hash ON ws_tickets(ticket_hash);
  `);
}

export function getUserProfileByRow(row: Record<string, unknown>) {
  const role = String(row.role);
  const perms = ROLE_PERMISSION_MATRIX[role]?.permissions || [];
  return {
    user_id: String(row.user_id),
    email: String(row.email),
    display_name: String(row.display_name),
    organization_id: String(row.organization_id),
    role,
    permissions: perms,
    ambulance_id: row.ambulance_id ? String(row.ambulance_id) : null,
    hospital_id: row.hospital_id ? String(row.hospital_id) : null,
    volunteer_id: row.volunteer_id ? String(row.volunteer_id) : null,
    status: String(row.status) as 'ACTIVE' | 'SUSPENDED' | 'LOCKED' | 'DELETED',
    created_at: String(row.created_at),
  };
}

export function getVictimSnapshot(userId: string | null) {
  if (!userId) return null;
  const med = db.prepare('SELECT * FROM medical_profiles WHERE user_id = ?').get(userId) as Record<string, unknown> | undefined;
  const cnt = (db.prepare('SELECT COUNT(*) AS cnt FROM emergency_contacts WHERE user_id = ?').get(userId) as { cnt: number }).cnt;
  if (!med) return null;
  const safeDecrypt = (field: string, val: unknown): string => {
    try {
      return decryptField(String(val ?? ''), `medical_profiles|${userId}|${field}`);
    } catch {
      return '[Protected/Unavailable]';
    }
  };
  return {
    full_name: String(med.full_name),
    blood_group: safeDecrypt('blood_group', med.blood_group),
    allergies: safeDecrypt('allergies', med.allergies),
    conditions: safeDecrypt('conditions', med.conditions),
    medications: safeDecrypt('medications', med.medications),
    emergency_contacts_count: cnt,
  };
}

export function insertAuditLog(
  organizationId: string,
  eventType: string,
  entityId: string,
  actor: string,
  details: string,
): void {
  db.prepare(
    `INSERT INTO audit_logs (organization_id, event_type, entity_id, actor, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(organizationId, eventType, entityId, actor, details, new Date().toISOString());
}

export function insertSecurityEvent(
  eventType: string,
  details: string,
  organizationId: string | null = null,
  userId: string | null = null,
  email: string | null = null,
): void {
  db.prepare(
    `INSERT INTO security_events (organization_id, event_type, user_id, email, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(organizationId, eventType, userId, email, details, new Date().toISOString());
}
