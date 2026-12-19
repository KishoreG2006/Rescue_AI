import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rescuenet-phase5-test-'));
const tempDbPath = path.join(tempDir, 'test_phase5.db');

process.env.RESCUENET_DB_PATH = tempDbPath;
process.env.RESCUENET_ENV = 'development';
process.env.RESCUENET_DISABLE_AUTO_START = 'true';
process.env.RESCUENET_DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
delete process.env.GEMINI_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.RESCUENET_SMS_WEBHOOK_URL;

let baseUrl = '';
let serverRef: typeof import('../server.ts').server;
let dbRef: typeof import('../server/db.ts').db;

let superToken = '';
let orgId = '';
let publicToken = '';
let dispatcherToken = '';
let driverToken = '';
let clinicianToken = '';
let volunteerToken = '';
let ambulanceId = '';
let hospitalId = '';

async function api(pathname: string, options: { method?: string; body?: unknown; token?: string } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json()) as Record<string, unknown>;
  return { status: res.status, data };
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
});

after(async () => {
  await new Promise<void>((resolve) => serverRef.close(() => resolve()));
  try {
    dbRef.close();
  } catch {
    // ignore
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('1. System, Auth, Invites, & Admin Users/Organizations validation', async () => {
  assert.equal((await api('/api/health')).status, 200);
  assert.equal((await api('/api/demo-profiles')).status, 200);
  assert.equal((await api('/api/auth/demo-session', { method: 'POST' })).status, 403);
  assert.equal((await api('/api/auth/bootstrap-status')).status, 200);

  const boot = await api('/api/auth/bootstrap-admin', {
    method: 'POST',
    body: { email: 'super.p5@rescuenet.local', password: 'SuperPassword123!', display_name: 'Super P5' },
  });
  assert.equal(boot.status, 200);
  superToken = boot.data.access_token as string;
  orgId = (boot.data.user as { organization_id: string }).organization_id;

  assert.equal((await api('/api/auth/me', { token: superToken })).status, 200);
  assert.equal((await api('/api/auth/me')).status, 401);
  assert.equal((await api('/api/auth/ws-ticket', { method: 'POST', token: superToken, body: { channel: 'general' } })).status, 201);

  // Admin organization validation: invalid sanitized ID -> 400, duplicate -> 409
  const badOrg = await api('/api/admin/organizations', {
    method: 'POST',
    token: superToken,
    body: { organization_id: '!!!', name: 'Bad', region: 'R' },
  });
  assert.equal(badOrg.status, 400);

  const dupOrg = await api('/api/admin/organizations', {
    method: 'POST',
    token: superToken,
    body: { organization_id: orgId, name: 'Dup', region: 'R' },
  });
  assert.equal(dupOrg.status, 409);

  // Admin user creation validation: nonexistent org -> 404, duplicate email -> 409
  const missingOrgUser = await api('/api/admin/users', {
    method: 'POST',
    token: superToken,
    body: { email: 'x@example.com', display_name: 'User X', password: 'ValidPassword123!', role: 'DISPATCHER', organization_id: 'ORG-NOPE' },
  });
  assert.equal(missingOrgUser.status, 404);

  const dispCreate = await api('/api/admin/users', {
    method: 'POST',
    token: superToken,
    body: { email: 'disp.p5@example.com', display_name: 'Dispatcher P5', password: 'ValidPassword123!', role: 'DISPATCHER' },
  });
  assert.equal(dispCreate.status, 201);

  const dupUser = await api('/api/admin/users', {
    method: 'POST',
    token: superToken,
    body: { email: 'DISP.P5@example.com', display_name: 'Dispatcher Dup', password: 'ValidPassword123!', role: 'DISPATCHER' },
  });
  assert.equal(dupUser.status, 409);

  dispatcherToken = (await api('/api/auth/login', { method: 'POST', body: { email: 'disp.p5@example.com', password: 'ValidPassword123!' } })).data.access_token as string;

  // Register PUBLIC_USER and VOLUNTEER
  publicToken = (await api('/api/auth/register', {
    method: 'POST',
    body: { email: 'pub.p5@example.com', display_name: 'Public P5', password: 'ValidPassword123!', role: 'PUBLIC_USER' },
  })).data.access_token as string;

  volunteerToken = (await api('/api/auth/register', {
    method: 'POST',
    body: { email: 'vol.p5@example.com', display_name: 'Volunteer P5', password: 'ValidPassword123!', role: 'VOLUNTEER', latitude: 12.9716, longitude: 77.5946 },
  })).data.access_token as string;

  // Register AMBULANCE_DRIVER & HOSPITAL_CLINICIAN via invites
  const invDrv = await api('/api/admin/invites', { method: 'POST', token: superToken, body: { role: 'AMBULANCE_DRIVER' } });
  const drvReg = await api('/api/auth/register', {
    method: 'POST',
    body: {
      email: 'drv.p5@example.com',
      display_name: 'Driver P5',
      password: 'ValidPassword123!',
      role: 'AMBULANCE_DRIVER',
      invite_token: invDrv.data.invite_token,
      latitude: 12.9720,
      longitude: 77.5950,
    },
  });
  assert.equal(drvReg.status, 201);
  driverToken = drvReg.data.access_token as string;
  ambulanceId = (drvReg.data.user as { ambulance_id: string }).ambulance_id;

  const invClin = await api('/api/admin/invites', { method: 'POST', token: superToken, body: { role: 'HOSPITAL_CLINICIAN' } });
  const clinReg = await api('/api/auth/register', {
    method: 'POST',
    body: {
      email: 'clin.p5@example.com',
      display_name: 'Clinician P5',
      password: 'ValidPassword123!',
      role: 'HOSPITAL_CLINICIAN',
      invite_token: invClin.data.invite_token,
      hospital_name: 'P5 Trauma Center',
      latitude: 12.9750,
      longitude: 77.5980,
    },
  });
  assert.equal(clinReg.status, 201);
  clinicianToken = clinReg.data.access_token as string;
  hospitalId = (clinReg.data.user as { hospital_id: string }).hospital_id;

  assert.equal((await api('/api/admin/roles', { token: superToken })).status, 200);
  assert.equal((await api('/api/admin/users', { token: superToken })).status, 200);
  assert.equal((await api('/api/admin/organizations', { token: superToken })).status, 200);
  assert.equal((await api('/api/admin/audit-logs', { token: superToken })).status, 200);
  assert.equal((await api('/api/admin/security-events', { token: superToken })).status, 200);
});

test('2. Medical Profile & Emergency Contacts', async () => {
  assert.equal((await api('/api/profile/medical', { token: publicToken })).status, 200);
  const putMed = await api('/api/profile/medical', {
    method: 'PUT',
    token: publicToken,
    body: { blood_group: 'B+', allergies: 'Latex', phone: '+91-98888-00001' },
  });
  assert.equal(putMed.status, 200);
  assert.equal((putMed.data.profile as { blood_group: string }).blood_group, 'B+');

  // Missing contact fields -> 400
  assert.equal((await api('/api/profile/contacts', { method: 'POST', token: publicToken, body: { name: 'Only Name' } })).status, 400);

  const addCnt = await api('/api/profile/contacts', {
    method: 'POST',
    token: publicToken,
    body: { name: 'Emergency Contact', relationship: 'Sibling', phone: '+91-98888-00002' },
  });
  assert.equal(addCnt.status, 201);
  const cid = (addCnt.data.contact as { contact_id: string }).contact_id;
  assert.equal((await api('/api/profile/contacts', { token: publicToken })).status, 200);
  assert.equal((await api(`/api/profile/contacts/${cid}`, { method: 'DELETE', token: publicToken })).status, 200);
  assert.equal((await api(`/api/profile/contacts/${cid}`, { method: 'DELETE', token: publicToken })).status, 404);
});

test('3. End-to-End CrashSense, SOS, Fleet, Hospital, Driver, Volunteer, SafeRoute & Orchestration', async () => {
  // Register extra ambulance & hospital via admin endpoints
  assert.equal((await api('/api/ambulances', { method: 'POST', token: superToken, body: { callsign: '' } })).status, 400);
  assert.equal((await api('/api/ambulances', { method: 'POST', token: superToken, body: { callsign: 'Unit-2', registration_number: 'KA-01-9999', latitude: 12.98, longitude: 77.60 } })).status, 201);
  assert.equal((await api('/api/ambulances', { token: dispatcherToken })).status, 200);

  assert.equal((await api('/api/hospitals', { method: 'POST', token: superToken, body: { name: '' } })).status, 400);
  const extraHosp = await api('/api/hospitals', {
    method: 'POST',
    token: superToken,
    body: { name: 'P5 General', address: 'MG Road', latitude: 12.981, longitude: 77.601, trauma_bays_available: 3 },
  });
  assert.equal(extraHosp.status, 201);
  assert.equal((await api('/api/hospitals', { token: dispatcherToken })).status, 200);
  assert.equal((await api(`/api/hospitals/${hospitalId}/capacity`, { method: 'PATCH', token: clinicianToken, body: { available_beds: 10, trauma_bays_available: 6, icu_available: 4 } })).status, 200);

  // CrashSense evaluate + idempotency
  const csPayload = {
    accelerometer: { x: 25, y: 20, z: 10, sampling_ms: 20 },
    gyroscope: { x: 1, y: 0.5, z: 0.2 },
    gps: { latitude: 12.971623, longitude: 77.594563, speed: 45, accuracy: 10, age_seconds: 2 },
    idempotency_key: 'idem-p5-1',
  };
  const cs1 = await api('/api/crash-sense/evaluate', { method: 'POST', token: publicToken, body: csPayload });
  assert.equal(cs1.status, 200);
  const cs2 = await api('/api/crash-sense/evaluate', { method: 'POST', token: publicToken, body: csPayload });
  assert.equal(cs2.status, 200);
  assert.equal(cs2.data.deduplicated, true);
  assert.equal((await api('/api/crash-sense/events', { token: publicToken })).status, 200);

  // Trigger simulated SOS with exact coordinates
  const exactLat = 12.971623;
  const exactLon = 77.594563;
  assert.equal((await api('/api/incidents/sos', { method: 'POST', token: publicToken, body: { latitude: 'bad' } })).status, 400);
  const sos = await api('/api/incidents/sos', {
    method: 'POST',
    token: publicToken,
    body: { latitude: exactLat, longitude: exactLon, is_simulation: true },
  });
  assert.equal(sos.status, 201);
  const incId = (sos.data.incident as { incident_id: string }).incident_id;
  const orchId = (sos.data.orchestration as { orchestration_id: string }).orchestration_id;

  // SafeRoute, Driver, Volunteer, Hospital & Orchestration workflows
  assert.equal((await api('/api/safe-route/assignments', { token: dispatcherToken })).status, 200);
  assert.equal((await api(`/api/safe-route/hospitals/recommend?incident_id=${incId}`, { token: dispatcherToken })).status, 200);
  assert.equal((await api(`/api/driver/${ambulanceId}/assignment`, { token: driverToken })).status, 200);
  assert.equal((await api(`/api/driver/${ambulanceId}/select-hospital`, { method: 'POST', token: driverToken, body: { hospital_id: hospitalId } })).status, 200);
  assert.equal((await api(`/api/driver/${ambulanceId}/status`, { method: 'POST', token: driverToken, body: { action: 'LOCATION_PING', latitude: 12.9721, longitude: 77.5951 } })).status, 200);

  // Hospital incoming must return decrypted exact coordinates for authorized clinician
  const incoming = await api(`/api/hospitals/${hospitalId}/incoming`, { token: clinicianToken });
  assert.equal(incoming.status, 200);
  const incList = incoming.data.incoming as Array<{ incident: { incident_id: string; latitude: number; longitude: number } }>;
  const matched = incList.find((x) => x.incident.incident_id === incId);
  assert.ok(matched);
  assert.equal(matched.incident.latitude, exactLat);
  assert.equal(matched.incident.longitude, exactLon);

  assert.equal((await api('/api/volunteers/me', { token: volunteerToken })).status, 200);
  assert.equal((await api('/api/volunteers/me', { method: 'PATCH', token: volunteerToken, body: { availability: 'ONLINE' } })).status, 200);
  assert.equal((await api('/api/volunteers/nearby?lat=12.97&lon=77.59', { token: dispatcherToken })).status, 200);
  assert.equal((await api('/api/volunteers/assignments', { token: volunteerToken })).status, 200);

  assert.equal((await api(`/api/hospitals/${hospitalId}/capacity`, { method: 'PATCH', token: clinicianToken, body: { available_beds: 5 } })).status, 200);
  assert.equal((await api(`/api/hospitals/${hospitalId}/incidents/${incId}/respond`, { method: 'POST', token: clinicianToken, body: { response_status: 'ACCEPTED' } })).status, 200);
  assert.equal((await api(`/api/hospitals/${hospitalId}/incidents/${incId}/handover-ack`, { method: 'POST', token: clinicianToken, body: { sbar_summary: { situation: 'Stable' } } })).status, 200);

  assert.equal((await api('/api/orchestration', { token: dispatcherToken })).status, 200);
  assert.equal((await api(`/api/orchestration/${orchId}/override-hospital`, { method: 'POST', token: dispatcherToken, body: { hospital_id: hospitalId } })).status, 200);
  assert.equal((await api(`/api/orchestration/${orchId}/cancel`, { method: 'POST', token: dispatcherToken, body: { reason: 'Test complete' } })).status, 200);
  assert.equal((await api(`/api/incidents/${incId}/status`, { method: 'PATCH', token: dispatcherToken, body: { status: 'RESOLVED' } })).status, 200);

  // Admin monitoring & SMS notifications
  assert.equal((await api('/api/admin/monitoring', { token: dispatcherToken })).status, 200);
  const smsRes = await api('/api/sms-notifications', { token: dispatcherToken });
  assert.equal(smsRes.status, 200);
  const smsList = smsRes.data.notifications as Array<{ notification_id: string }>;
  if (smsList.length > 0) {
    assert.equal((await api(`/api/admin/sms/${smsList[0].notification_id}/acknowledge`, { method: 'POST', token: dispatcherToken })).status, 200);
  }
});

test('4. RescueMesh & AI Fallback Endpoints', async () => {
  const keyRes = await api('/api/rescue-mesh/session-key', { token: publicToken });
  assert.equal(keyRes.status, 200);
  const keyBuf = Buffer.from(keyRes.data.key_b64 as string, 'base64');
  const pktId = 'PKT-P5-1';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  cipher.setAAD(Buffer.from(`${pktId}|${orgId}`, 'utf8'));
  const ct = Buffer.concat([cipher.update(JSON.stringify({ incident_id: 'MESH-P5-1', notes: 'Mesh test' }), 'utf8'), cipher.final()]);
  const combinedB64 = Buffer.concat([ct, cipher.getAuthTag()]).toString('base64');

  const relayBody = {
    packet_id: pktId,
    incident_id: 'MESH-P5-1',
    sender_device_id: 'DEV-P5',
    created_at: new Date().toISOString(),
    latitude: 12.9716,
    longitude: 77.5946,
    severity: 'CRITICAL',
    classification: 'OFFLINE_SOS',
    hop_count: 1,
    ttl: 5,
    transport_mode: 'WEB_QUEUE_RELAY',
    is_simulation: true,
    encryption_metadata: { algorithm: 'AES-256-GCM', version: keyRes.data.version, nonce_b64: iv.toString('base64'), key_id: keyRes.data.key_id },
    ciphertext_b64: combinedB64,
  };
  const r1 = await api('/api/rescue-mesh/relay', { method: 'POST', token: publicToken, body: relayBody });
  assert.equal(r1.status, 200);
  assert.equal(r1.data.outcome, 'ACKNOWLEDGED');
  const r2 = await api('/api/rescue-mesh/relay', { method: 'POST', token: publicToken, body: relayBody });
  assert.equal(r2.status, 200);
  assert.equal(r2.data.outcome, 'DEDUPLICATED');
  assert.equal((await api('/api/rescue-mesh/packets', { token: publicToken })).status, 200);

  // AI endpoints (deterministic offline fallbacks, no external Gemini calls)
  assert.equal((await api('/api/ai/first-aid', { method: 'POST', token: publicToken, body: { query: '' } })).status, 400);
  assert.equal((await api('/api/ai/first-aid', { method: 'POST', token: publicToken, body: { query: 'Victim is bleeding and conscious', preferred_language: 'en' } })).status, 200);
  assert.equal((await api('/api/ai/translate', { method: 'POST', token: publicToken, body: { text: 'Ambulance is on the way.', source_lang: 'en', target_lang: 'ta' } })).status, 200);
  assert.equal((await api('/api/ai/trauma-handover', { method: 'POST', token: clinicianToken, body: { notes: 'Stable vitals' } })).status, 200);
  assert.equal((await api('/api/ai/incident-summary', { method: 'POST', token: dispatcherToken, body: { notes: 'Multi-vehicle collision' } })).status, 200);
});
