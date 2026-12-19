import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rescuenet-authz-test-'));
const tempDbPath = path.join(tempDir, 'test_authz.db');

process.env.RESCUENET_DB_PATH = tempDbPath;
process.env.RESCUENET_ENV = 'development';
process.env.RESCUENET_DISABLE_AUTO_START = 'true';

let baseUrl = '';
let serverRef: typeof import('../server.ts').server;
let dbRef: typeof import('../server/db.ts').db;

let superAdminToken = '';
let superAdminId = '';
let orgAdminAToken = '';
let orgAdminBToken = '';
let publicAToken = '';
let publicAId = '';
let publicBToken = '';
let publicBId = '';
let volAToken = '';
let volBToken = '';
let driverAToken = '';
let hospClinAToken = '';
let hospClinBToken = '';
let bedMgrAToken = '';

const ORG_A = 'ORG-ALPHA';
const ORG_B = 'ORG-BETA';
const HOSP_A = 'HOSP-ALPHA-1';
const HOSP_B = 'HOSP-ALPHA-2';
const AMB_A = 'AMB-ALPHA-1';
const VOL_A = 'VOL-ALPHA-1';
const VOL_B = 'VOL-ALPHA-2';
const INC_A1 = 'INC-ALPHA-001';
const INC_A2 = 'INC-ALPHA-002';
const INC_B1 = 'INC-BETA-001';
const ASSIGN_A = 'VA-ALPHA-1';
const ASSIGN_B = 'VA-ALPHA-2';
const CRASH_B = 'CS-BETA-PUBB';

async function api(
  pathname: string,
  options: { method?: string; body?: unknown; token?: string } = {},
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json()) as Record<string, unknown>;
  return { status: res.status, data };
}

async function createAndLoginUser(params: {
  email: string;
  display_name: string;
  role: string;
  organization_id: string;
  ambulance_id?: string | null;
  hospital_id?: string | null;
  volunteer_id?: string | null;
}) {
  const password = 'TestPassword123!';
  const { hashPassword } = await import('../server/db.ts');
  const now = new Date().toISOString();
  const userId = `USR-${Math.random().toString(16).slice(2, 10).toUpperCase()}`;
  dbRef
    .prepare(
      `INSERT INTO users (
        user_id, email, display_name, password_hash, organization_id, role,
        ambulance_id, hospital_id, volunteer_id, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
    )
    .run(
      userId,
      params.email,
      params.display_name,
      hashPassword(password),
      params.organization_id,
      params.role,
      params.ambulance_id || null,
      params.hospital_id || null,
      params.volunteer_id || null,
      now,
      now,
    );

  const login = await api('/api/auth/login', {
    method: 'POST',
    body: { email: params.email, password },
  });
  assert.equal(login.status, 200, `Login failed for ${params.email}`);
  return { userId, token: login.data.access_token as string };
}

before(async () => {
  const serverMod = await import('../server.ts');
  const dbMod = await import('../server/db.ts');
  serverRef = serverMod.server;
  dbRef = dbMod.db;

  await new Promise<void>((resolve) => {
    serverRef.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = serverRef.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const now = new Date().toISOString();

  // Seed two separate organizations
  dbRef
    .prepare('INSERT INTO organizations (organization_id, name, region, created_at) VALUES (?, ?, ?, ?)')
    .run(ORG_A, 'Alpha EMS', 'Region A', now);
  dbRef
    .prepare('INSERT INTO organizations (organization_id, name, region, created_at) VALUES (?, ?, ?, ?)')
    .run(ORG_B, 'Beta EMS', 'Region B', now);

  // Bootstrap SUPER_ADMIN in ORG_A
  const boot = await api('/api/auth/bootstrap-admin', {
    method: 'POST',
    body: {
      email: 'super@rescuenet.local',
      password: 'SuperPassword123!',
      display_name: 'Platform Super Admin',
    },
  });
  assert.equal(boot.status, 200);
  superAdminToken = boot.data.access_token as string;
  superAdminId = (boot.data.user as { user_id: string }).user_id;

  // Seed hospitals & ambulance in ORG_A
  dbRef
    .prepare(
      `INSERT INTO hospitals (hospital_id, organization_id, name, zone, latitude, longitude, readiness, ed_status, trauma_level, specialties, total_beds, available_beds, icu_total, icu_available, trauma_bays_total, trauma_bays_available, updated_at)
       VALUES (?, ?, 'Alpha General', 'Zone A', 12.97, 77.59, 'READY', 'OPEN', 'LEVEL_1', 'Trauma', 50, 10, 10, 2, 4, 2, ?)`,
    )
    .run(HOSP_A, ORG_A, now);
  dbRef
    .prepare(
      `INSERT INTO hospitals (hospital_id, organization_id, name, zone, latitude, longitude, readiness, ed_status, trauma_level, specialties, total_beds, available_beds, icu_total, icu_available, trauma_bays_total, trauma_bays_available, updated_at)
       VALUES (?, ?, 'Alpha Trauma', 'Zone B', 12.98, 77.60, 'READY', 'OPEN', 'LEVEL_1', 'Trauma', 50, 10, 10, 2, 4, 2, ?)`,
    )
    .run(HOSP_B, ORG_A, now);
  dbRef
    .prepare(
      `INSERT INTO ambulances (ambulance_id, organization_id, callsign, status, latitude, longitude, driver_name, updated_at)
       VALUES (?, ?, 'Unit-A1', 'DISPATCHED', 12.97, 77.59, 'Driver A', ?)`,
    )
    .run(AMB_A, ORG_A, now);

  // Create accounts for all 7 roles across ORG_A and ORG_B
  orgAdminAToken = (await createAndLoginUser({ email: 'orgadmin.a@example.com', display_name: 'OrgAdmin A', role: 'ORG_ADMIN', organization_id: ORG_A })).token;
  orgAdminBToken = (await createAndLoginUser({ email: 'orgadmin.b@example.com', display_name: 'OrgAdmin B', role: 'ORG_ADMIN', organization_id: ORG_B })).token;

  const pubA = await createAndLoginUser({ email: 'public.a@example.com', display_name: 'Public A', role: 'PUBLIC_USER', organization_id: ORG_A });
  publicAToken = pubA.token;
  publicAId = pubA.userId;

  const pubB = await createAndLoginUser({ email: 'public.b@example.com', display_name: 'Public B', role: 'PUBLIC_USER', organization_id: ORG_A });
  publicBToken = pubB.token;
  publicBId = pubB.userId;

  const volA = await createAndLoginUser({ email: 'vol.a@example.com', display_name: 'Volunteer A', role: 'VOLUNTEER', organization_id: ORG_A, volunteer_id: VOL_A });
  volAToken = volA.token;
  const volB = await createAndLoginUser({ email: 'vol.b@example.com', display_name: 'Volunteer B', role: 'VOLUNTEER', organization_id: ORG_A, volunteer_id: VOL_B });
  volBToken = volB.token;

  dbRef
    .prepare(
      `INSERT INTO volunteers (volunteer_id, user_id, organization_id, full_name, phone, skills, verified_responder, availability, latitude, longitude, location_consent, updated_at)
       VALUES (?, ?, ?, 'Volunteer A', '', 'First Aid', 1, 'ONLINE', 12.97, 77.59, 1, ?)`,
    )
    .run(VOL_A, volA.userId, ORG_A, now);
  dbRef
    .prepare(
      `INSERT INTO volunteers (volunteer_id, user_id, organization_id, full_name, phone, skills, verified_responder, availability, latitude, longitude, location_consent, updated_at)
       VALUES (?, ?, ?, 'Volunteer B', '', 'First Aid', 1, 'ONLINE', 12.98, 77.60, 1, ?)`,
    )
    .run(VOL_B, volB.userId, ORG_A, now);

  driverAToken = (await createAndLoginUser({ email: 'driver.a@example.com', display_name: 'Driver A', role: 'AMBULANCE_DRIVER', organization_id: ORG_A, ambulance_id: AMB_A })).token;
  hospClinAToken = (await createAndLoginUser({ email: 'clin.a@example.com', display_name: 'Clinician A', role: 'HOSPITAL_CLINICIAN', organization_id: ORG_A, hospital_id: HOSP_A })).token;
  hospClinBToken = (await createAndLoginUser({ email: 'clin.b@example.com', display_name: 'Clinician B', role: 'HOSPITAL_CLINICIAN', organization_id: ORG_A, hospital_id: HOSP_B })).token;
  bedMgrAToken = (await createAndLoginUser({ email: 'bed.a@example.com', display_name: 'BedMgr A', role: 'HOSPITAL_BED_MANAGER', organization_id: ORG_A, hospital_id: HOSP_A })).token;

  // Seed medical profile for Public B to verify no PII leak
  dbRef
    .prepare(
      `INSERT INTO medical_profiles (user_id, full_name, phone, blood_group, allergies, conditions, medications, medical_notes, location_consent, updated_at)
       VALUES (?, 'Public B', '+91-99999-00002', 'AB-', 'Penicillin', 'Asthma', 'Inhaler', 'Confidential', 1, ?)`,
    )
    .run(publicBId, now);

  // Seed incidents (no real dispatch or SMS sent)
  // INC_A1: Public A's incident, assigned to AMB_A and HOSP_A
  dbRef
    .prepare(
      `INSERT INTO incidents (incident_id, organization_id, victim_user_id, status, priority, latitude, longitude, speed, impact_score, airbag_status, crash_sensor_triggered, source, is_simulation, disclaimer, assigned_ambulance_id, assigned_hospital_id, notes, created_at, updated_at)
       VALUES (?, ?, ?, 'DISPATCHED', 'HIGH', 12.97, 77.59, 40, 80, 'deployed', 1, 'test', 1, 'test', ?, ?, 'Incident A1', ?, ?)`,
    )
    .run(INC_A1, ORG_A, publicAId, AMB_A, HOSP_A, now, now);

  // INC_A2: Public B's incident, assigned to HOSP_B
  dbRef
    .prepare(
      `INSERT INTO incidents (incident_id, organization_id, victim_user_id, status, priority, latitude, longitude, speed, impact_score, airbag_status, crash_sensor_triggered, source, is_simulation, disclaimer, assigned_ambulance_id, assigned_hospital_id, notes, created_at, updated_at)
       VALUES (?, ?, ?, 'DISPATCHED', 'CRITICAL', 12.98, 77.60, 50, 90, 'deployed', 1, 'test', 1, 'test', NULL, ?, 'Incident A2', ?, ?)`,
    )
    .run(INC_A2, ORG_A, publicBId, HOSP_B, now, now);

  // INC_B1: ORG_B incident
  dbRef
    .prepare(
      `INSERT INTO incidents (incident_id, organization_id, victim_user_id, status, priority, latitude, longitude, speed, impact_score, airbag_status, crash_sensor_triggered, source, is_simulation, disclaimer, assigned_ambulance_id, assigned_hospital_id, notes, created_at, updated_at)
       VALUES (?, ?, NULL, 'INCIDENT_CREATED', 'HIGH', 13.01, 77.61, 30, 75, 'unknown', 0, 'test', 1, 'test', NULL, NULL, 'Incident B1', ?, ?)`,
    )
    .run(INC_B1, ORG_B, now, now);

  // Hospital incident responses
  dbRef
    .prepare(
      `INSERT INTO hospital_incident_responses (hospital_id, incident_id, organization_id, response_status, updated_at)
       VALUES (?, ?, ?, 'PENDING', ?)`,
    )
    .run(HOSP_A, INC_A1, ORG_A, now);
  dbRef
    .prepare(
      `INSERT INTO hospital_incident_responses (hospital_id, incident_id, organization_id, response_status, updated_at)
       VALUES (?, ?, ?, 'PENDING', ?)`,
    )
    .run(HOSP_B, INC_A2, ORG_A, now);

  // Volunteer assignments (VOL_A -> INC_A1, VOL_B -> INC_A2)
  dbRef
    .prepare(
      `INSERT INTO volunteer_assignments (assignment_id, organization_id, incident_id, volunteer_id, status, distance_km, eta_minutes, updated_at)
       VALUES (?, ?, ?, ?, 'NOTIFIED', 0.5, 2, ?)`,
    )
    .run(ASSIGN_A, ORG_A, INC_A1, VOL_A, now);
  dbRef
    .prepare(
      `INSERT INTO volunteer_assignments (assignment_id, organization_id, incident_id, volunteer_id, status, distance_km, eta_minutes, updated_at)
       VALUES (?, ?, ?, ?, 'NOTIFIED', 0.8, 3, ?)`,
    )
    .run(ASSIGN_B, ORG_A, INC_A2, VOL_B, now);

  // CrashSense event owned by Public B
  dbRef
    .prepare(
      `INSERT INTO crash_sense_events (
        event_id, organization_id, user_id, is_simulation, classification, score, confidence,
        contributing_signals_json, missing_signals_json, warnings_json, uncertainty_note,
        requires_manual_confirmation, confirmation_status, latitude, longitude, payload_json, timestamp
      ) VALUES (?, ?, ?, 1, 'MEDIUM_SEVERITY', 60, 0.75, '["test"]', '[]', '[]', 'Test note', 1, 'PENDING_CONFIRMATION', 12.98, 77.60, '{}', ?)`,
    )
    .run(CRASH_B, ORG_A, publicBId, now);

  // Simulated SMS notifications for INC_A1 (Public A) and INC_A2 (Public B)
  dbRef
    .prepare(
      `INSERT INTO sms_notifications (notification_id, organization_id, incident_id, recipient_name, recipient_phone, recipient_role, channel, message_body, maps_link, delivery_status, created_at)
       VALUES ('SMS-A1', ?, ?, 'Contact A', '+91-90000-00001', 'EMERGENCY_CONTACT', 'SIMULATED_SMS', 'SOS A1', 'https://maps.example.com/1', 'LOGGED', ?)`,
    )
    .run(ORG_A, INC_A1, now);
  dbRef
    .prepare(
      `INSERT INTO sms_notifications (notification_id, organization_id, incident_id, recipient_name, recipient_phone, recipient_role, channel, message_body, maps_link, delivery_status, created_at)
       VALUES ('SMS-A2', ?, ?, 'Contact B', '+91-90000-00002', 'EMERGENCY_CONTACT', 'SIMULATED_SMS', 'SOS A2', 'https://maps.example.com/2', 'LOGGED', ?)`,
    )
    .run(ORG_A, INC_A2, now);
});

after(async () => {
  await new Promise<void>((resolve) => serverRef.close(() => resolve()));
  try {
    dbRef.close();
  } catch {
    // Ignore close errors
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('1 & 2. Incident list & detail access control (ownership, role, and IDOR)', async () => {
  // Public A sees only INC_A1, cannot fetch INC_A2 or INC_B1
  const pubAList = await api('/api/incidents', { token: publicAToken });
  assert.equal(pubAList.status, 200);
  const pubAIds = (pubAList.data.incidents as Array<{ incident_id: string }>).map((i) => i.incident_id);
  assert.deepEqual(pubAIds, [INC_A1]);

  const pubAOnA2 = await api(`/api/incidents/${INC_A2}`, { token: publicAToken });
  assert.equal(pubAOnA2.status, 403);
  const pubAOnB1 = await api(`/api/incidents/${INC_B1}`, { token: publicAToken });
  assert.equal(pubAOnB1.status, 403);

  // Driver A sees only INC_A1
  const drvList = await api('/api/incidents', { token: driverAToken });
  assert.equal(drvList.status, 200);
  assert.deepEqual((drvList.data.incidents as Array<{ incident_id: string }>).map((i) => i.incident_id), [INC_A1]);
  assert.equal((await api(`/api/incidents/${INC_A2}`, { token: driverAToken })).status, 403);

  // Volunteer A sees only INC_A1 (without victim medical PII)
  const volList = await api('/api/incidents', { token: volAToken });
  assert.equal(volList.status, 200);
  const volIncidents = volList.data.incidents as Array<{ incident_id: string; victim_snapshot: unknown }>;
  assert.deepEqual(volIncidents.map((i) => i.incident_id), [INC_A1]);
  assert.equal(volIncidents[0].victim_snapshot, null);
  assert.equal((await api(`/api/incidents/${INC_A2}`, { token: volAToken })).status, 403);

  // Bed Manager A sees only HOSP_A's INC_A1 without medical PII
  const bedList = await api('/api/incidents', { token: bedMgrAToken });
  assert.equal(bedList.status, 200);
  const bedIncidents = bedList.data.incidents as Array<{ incident_id: string; victim_snapshot: unknown }>;
  assert.deepEqual(bedIncidents.map((i) => i.incident_id), [INC_A1]);
  assert.equal(bedIncidents[0].victim_snapshot, null);
  assert.equal((await api(`/api/incidents/${INC_A2}`, { token: bedMgrAToken })).status, 403);
});

test('3 & 4. Hospital ownership validation on respond and handover-ack', async () => {
  // Hospital A clinician cannot respond to Hospital B's incident (using HOSP_B or HOSP_A path)
  const crossResp1 = await api(`/api/hospitals/${HOSP_B}/incidents/${INC_A2}/respond`, {
    method: 'POST',
    token: hospClinAToken,
    body: { response_status: 'ACCEPTED' },
  });
  assert.equal(crossResp1.status, 403);

  const crossResp2 = await api(`/api/hospitals/${HOSP_A}/incidents/${INC_A2}/respond`, {
    method: 'POST',
    token: hospClinAToken,
    body: { response_status: 'ACCEPTED' },
  });
  assert.equal(crossResp2.status, 403);

  // Hospital A clinician cannot acknowledge Hospital B's handover
  const crossAck = await api(`/api/hospitals/${HOSP_B}/incidents/${INC_A2}/handover-ack`, {
    method: 'POST',
    token: hospClinAToken,
    body: { sbar_summary: { situation: 'Spoofed' } },
  });
  assert.equal(crossAck.status, 403);

  // Legitimate Hospital B clinician CAN respond to and acknowledge INC_A2
  const validResp = await api(`/api/hospitals/${HOSP_B}/incidents/${INC_A2}/respond`, {
    method: 'POST',
    token: hospClinBToken,
    body: { response_status: 'ACCEPTED' },
  });
  assert.equal(validResp.status, 200);

  const validAck = await api(`/api/hospitals/${HOSP_B}/incidents/${INC_A2}/handover-ack`, {
    method: 'POST',
    token: hospClinBToken,
    body: { sbar_summary: { situation: 'Handover complete' } },
  });
  assert.equal(validAck.status, 200);
});

test('5 & 6. Volunteer assignment ownership & private list isolation', async () => {
  // Volunteer A cannot see Volunteer B's assignment
  const volAList = await api('/api/volunteers/assignments', { token: volAToken });
  assert.equal(volAList.status, 200);
  const assignIds = (volAList.data.assignments as Array<{ assignment_id: string }>).map((a) => a.assignment_id);
  assert.deepEqual(assignIds, [ASSIGN_A]);

  // Volunteer A cannot respond to Volunteer B's assignment
  const crossVol = await api(`/api/volunteers/assignments/${ASSIGN_B}/respond`, {
    method: 'POST',
    token: volAToken,
    body: { status: 'ACCEPTED' },
  });
  assert.equal(crossVol.status, 403);

  // Unauthorized role (PUBLIC_USER) cannot view volunteer assignments
  assert.equal((await api('/api/volunteers/assignments', { token: publicAToken })).status, 403);

  // Volunteer A CAN respond to their own assignment
  const ownVol = await api(`/api/volunteers/assignments/${ASSIGN_A}/respond`, {
    method: 'POST',
    token: volAToken,
    body: { status: 'ACCEPTED' },
  });
  assert.equal(ownVol.status, 200);
});

test('7. CrashSense event ownership', async () => {
  // Public A cannot dismiss or confirm Public B's CrashSense event
  const crossDismiss = await api(`/api/crash-sense/events/${CRASH_B}/confirm`, {
    method: 'POST',
    token: publicAToken,
    body: { decision: 'DISMISS' },
  });
  assert.equal(crossDismiss.status, 403);

  // Public A's CrashSense list does not include Public B's event
  const listA = await api('/api/crash-sense/events', { token: publicAToken });
  assert.equal(listA.status, 200);
  assert.equal((listA.data.events as Array<{ event_id: string }>).some((e) => e.event_id === CRASH_B), false);

  // Public B CAN dismiss their own CrashSense event
  const ownDismiss = await api(`/api/crash-sense/events/${CRASH_B}/confirm`, {
    method: 'POST',
    token: publicBToken,
    body: { decision: 'DISMISS' },
  });
  assert.equal(ownDismiss.status, 200);
});

test('8 & 9. Administrative privilege protection (ORG_ADMIN vs SUPER_ADMIN & cross-org)', async () => {
  // ORG_ADMIN in ORG_A cannot suspend, lock, or delete SUPER_ADMIN
  for (const status of ['SUSPENDED', 'LOCKED', 'DELETED']) {
    const res = await api(`/api/admin/users/${superAdminId}/status`, {
      method: 'PATCH',
      token: orgAdminAToken,
      body: { status },
    });
    assert.equal(res.status, 403, `Expected 403 when ORG_ADMIN sets SUPER_ADMIN to ${status}`);
  }
  assert.equal((await api(`/api/admin/users/${superAdminId}`, { method: 'DELETE', token: orgAdminAToken })).status, 403);

  // ORG_ADMIN in ORG_B cannot modify a user in ORG_A
  const crossAdmin = await api(`/api/admin/users/${publicAId}/status`, {
    method: 'PATCH',
    token: orgAdminBToken,
    body: { status: 'SUSPENDED' },
  });
  assert.equal(crossAdmin.status, 403);

  // Invalid status transition is rejected with 400
  const invalidStatus = await api(`/api/admin/users/${publicAId}/status`, {
    method: 'PATCH',
    token: orgAdminAToken,
    body: { status: 'SUPER_USER' },
  });
  assert.equal(invalidStatus.status, 400);
});

test('10. SMS notification access control', async () => {
  // Volunteer, Driver, Clinician, Bed Manager cannot access SMS notifications
  for (const tok of [volAToken, driverAToken, hospClinAToken, bedMgrAToken]) {
    assert.equal((await api('/api/sms-notifications', { token: tok })).status, 403);
  }

  // Public A sees only SMS-A1 (own incident), not SMS-A2 (Public B's incident)
  const pubASms = await api('/api/sms-notifications', { token: publicAToken });
  assert.equal(pubASms.status, 200);
  const ids = (pubASms.data.notifications as Array<{ notification_id: string }>).map((n) => n.notification_id);
  assert.deepEqual(ids, ['SMS-A1']);

  // ORG_ADMIN A sees ORG_A SMS notifications
  const adminSms = await api('/api/sms-notifications', { token: orgAdminAToken });
  assert.equal(adminSms.status, 200);
  assert.equal((adminSms.data.notifications as unknown[]).length, 2);
});

test('11 & 12. RescueMesh multi-tenant packet & incident isolation', async () => {
  // Seed a RescueMesh packet in ORG_A
  const now = new Date().toISOString();
  dbRef
    .prepare(
      `INSERT INTO rescue_mesh_packets (
        packet_id, organization_id, incident_id, sender_device_id, created_at, latitude, longitude,
        severity, classification, hop_count, ttl, delivery_status, transport_mode, is_simulation,
        duplicate_count, relayed_by, acknowledged_at, encryption_metadata_json, ciphertext_b64
      ) VALUES ('PKT-ALPHA-1', ?, ?, 'DEV-ALPHA', ?, 12.97, 77.59, 'CRITICAL', 'OFFLINE_SOS', 1, 5, 'ACKNOWLEDGED', 'WEB_QUEUE_RELAY', 1, 0, 'public.a@example.com', ?, '{"algorithm":"AES-256-GCM","nonce_b64":"bm9uY2U=","key_id":"k"}', 'Y2lwaGVy')`,
    )
    .run(ORG_A, INC_A1, now, now);

  // ORG_B user (Create a PUBLIC_USER in ORG_B) tries to relay with ORG_A's packet_id
  const pubBOrgB = await createAndLoginUser({
    email: 'public.orgb@example.com',
    display_name: 'Public OrgB',
    role: 'PUBLIC_USER',
    organization_id: ORG_B,
  });

  const keyRes = await api('/api/rescue-mesh/session-key', { token: pubBOrgB.token });
  assert.equal(keyRes.status, 200);
  const keyBuf = Buffer.from(keyRes.data.key_b64 as string, 'base64');
  const makeEncrypted = (packetId: string, incidentId: string) => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
    cipher.setAAD(Buffer.from(`${packetId}|${ORG_B}`, 'utf8'));
    const ct = Buffer.concat([cipher.update(JSON.stringify({ incident_id: incidentId }), 'utf8'), cipher.final()]);
    return {
      encryption_metadata: {
        algorithm: 'AES-256-GCM',
        version: keyRes.data.version,
        nonce_b64: iv.toString('base64'),
        key_id: keyRes.data.key_id,
      },
      ciphertext_b64: Buffer.concat([ct, cipher.getAuthTag()]).toString('base64'),
    };
  };

  const pktCollision = await api('/api/rescue-mesh/relay', {
    method: 'POST',
    token: pubBOrgB.token,
    body: {
      packet_id: 'PKT-ALPHA-1',
      incident_id: 'INC-BETA-NEW',
      sender_device_id: 'DEV-BETA',
      created_at: now,
      latitude: 13.0,
      longitude: 77.0,
      severity: 'CRITICAL',
      classification: 'OFFLINE_SOS',
      hop_count: 1,
      ttl: 5,
      transport_mode: 'WEB_QUEUE_RELAY',
      ...makeEncrypted('PKT-ALPHA-1', 'INC-BETA-NEW'),
    },
  });
  assert.equal(pktCollision.status, 409);
  assert.equal(pktCollision.data.packet, undefined);

  // ORG_B user tries to relay with ORG_A's incident_id
  const incCollision = await api('/api/rescue-mesh/relay', {
    method: 'POST',
    token: pubBOrgB.token,
    body: {
      packet_id: 'PKT-BETA-UNIQUE',
      incident_id: INC_A1,
      sender_device_id: 'DEV-BETA',
      created_at: now,
      latitude: 13.0,
      longitude: 77.0,
      severity: 'CRITICAL',
      classification: 'OFFLINE_SOS',
      hop_count: 1,
      ttl: 5,
      transport_mode: 'WEB_QUEUE_RELAY',
      ...makeEncrypted('PKT-BETA-UNIQUE', INC_A1),
    },
  });
  assert.equal(incCollision.status, 409);
});

test('13 & 14. SUPER_ADMIN retains cross-organization administrative access', async () => {
  const allIncidents = await api('/api/incidents', { token: superAdminToken });
  assert.equal(allIncidents.status, 200);
  const incIds = (allIncidents.data.incidents as Array<{ incident_id: string }>).map((i) => i.incident_id);
  assert.ok(incIds.includes(INC_A1));
  assert.ok(incIds.includes(INC_A2));
  assert.ok(incIds.includes(INC_B1));

  // SUPER_ADMIN can manage users across organizations
  const suspendPublicA = await api(`/api/admin/users/${publicAId}/status`, {
    method: 'PATCH',
    token: superAdminToken,
    body: { status: 'SUSPENDED' },
  });
  assert.equal(suspendPublicA.status, 200);
  assert.equal((suspendPublicA.data.user as { status: string }).status, 'SUSPENDED');
});
