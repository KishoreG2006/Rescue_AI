import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { WebSocket } from 'ws';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rescuenet-phase10-e2e-'));
const tempDbPath = path.join(tempDir, 'test_phase10.db');

process.env.RESCUENET_DB_PATH = tempDbPath;
process.env.RESCUENET_ENV = 'development';
process.env.RESCUENET_DISABLE_AUTO_START = 'true';
process.env.RESCUENET_DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
process.env.RESCUENET_ALLOWED_ORIGINS = 'https://app.rescuenet.test,http://localhost:3000';
delete process.env.GEMINI_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.RESCUENET_SMS_WEBHOOK_URL;

let baseUrl = '';
let wsBaseUrl = '';
let serverRef: typeof import('../server.ts').server;
let dbRef: typeof import('../server/db.ts').db;
let setGeminiFactory: typeof import('../server/ai.ts').setGeminiClientFactoryForTest;

let superToken = '';
let orgA = '';
let orgB = 'ORG-P10-BETA';
let publicAToken = '';
let publicBToken = '';
let dispatcherToken = '';
let driverToken = '';
let clinicianToken = '';
let orgBClinicianToken = '';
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
  const aiMod = await import('../server/ai.ts');
  serverRef = serverMod.server;
  dbRef = dbMod.db;
  setGeminiFactory = aiMod.setGeminiClientFactoryForTest;

  await new Promise<void>((resolve) => serverRef.listen(0, '127.0.0.1', () => resolve()));
  const addr = serverRef.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
  wsBaseUrl = `ws://127.0.0.1:${addr.port}`;

  // Bootstrap Org A & SUPER_ADMIN
  const boot = await api('/api/auth/bootstrap-admin', {
    method: 'POST',
    body: { email: 'super.p10@rescuenet.local', password: 'SuperPassword123!', display_name: 'Super P10' },
  });
  assert.equal(boot.status, 200);
  superToken = boot.data.access_token as string;
  orgA = (boot.data.user as { organization_id: string }).organization_id;

  // Create Org B
  assert.equal(
    (
      await api('/api/admin/organizations', {
        method: 'POST',
        token: superToken,
        body: { organization_id: orgB, name: 'Beta Network', region: 'North' },
      })
    ).status,
    201,
  );

  // Create Dispatcher in Org A
  assert.equal(
    (
      await api('/api/admin/users', {
        method: 'POST',
        token: superToken,
        body: { email: 'disp.p10@example.com', display_name: 'Dispatcher P10', password: 'ValidPassword123!', role: 'DISPATCHER' },
      })
    ).status,
    201,
  );
  dispatcherToken = (
    await api('/api/auth/login', { method: 'POST', body: { email: 'disp.p10@example.com', password: 'ValidPassword123!' } })
  ).data.access_token as string;

  // Register Public A & Public B in Org A
  publicAToken = (
    await api('/api/auth/register', {
      method: 'POST',
      body: { email: 'puba.p10@example.com', display_name: 'Public A', password: 'ValidPassword123!', role: 'PUBLIC_USER' },
    })
  ).data.access_token as string;

  publicBToken = (
    await api('/api/auth/register', {
      method: 'POST',
      body: { email: 'pubb.p10@example.com', display_name: 'Public B', password: 'ValidPassword123!', role: 'PUBLIC_USER' },
    })
  ).data.access_token as string;

  // Register Ambulance Driver & Hospital Clinician in Org A via invites
  const invDrv = await api('/api/admin/invites', { method: 'POST', token: superToken, body: { role: 'AMBULANCE_DRIVER' } });
  const drvReg = await api('/api/auth/register', {
    method: 'POST',
    body: {
      email: 'drv.p10@example.com',
      display_name: 'Driver P10',
      password: 'ValidPassword123!',
      role: 'AMBULANCE_DRIVER',
      invite_token: invDrv.data.invite_token,
      latitude: 12.971,
      longitude: 77.594,
    },
  });
  driverToken = drvReg.data.access_token as string;
  ambulanceId = (drvReg.data.user as { ambulance_id: string }).ambulance_id;

  const invClin = await api('/api/admin/invites', { method: 'POST', token: superToken, body: { role: 'HOSPITAL_CLINICIAN' } });
  const clinReg = await api('/api/auth/register', {
    method: 'POST',
    body: {
      email: 'clin.p10@example.com',
      display_name: 'Clinician P10',
      password: 'ValidPassword123!',
      role: 'HOSPITAL_CLINICIAN',
      invite_token: invClin.data.invite_token,
      hospital_name: 'P10 Trauma Center',
      latitude: 12.975,
      longitude: 77.598,
    },
  });
  clinicianToken = clinReg.data.access_token as string;
  hospitalId = (clinReg.data.user as { hospital_id: string }).hospital_id;

  // Register Org B Clinician
  const invClinB = await api('/api/admin/invites', {
    method: 'POST',
    token: superToken,
    body: { role: 'HOSPITAL_CLINICIAN', organization_id: orgB },
  });
  orgBClinicianToken = (
    await api('/api/auth/register', {
      method: 'POST',
      body: {
        email: 'clinb.p10@example.com',
        display_name: 'Clinician OrgB',
        password: 'ValidPassword123!',
        role: 'HOSPITAL_CLINICIAN',
        invite_token: invClinB.data.invite_token,
        hospital_name: 'OrgB Hospital',
      },
    })
  ).data.access_token as string;
});

after(async () => {
  setGeminiFactory(null);
  await new Promise<void>((resolve) => serverRef.close(() => resolve()));
  try {
    dbRef.close();
  } catch {
    // ignore
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('Workflows A, B, C, F, G: SOS -> Dispatcher -> Driver Ping -> Hospital Response & Cross-Tenant Isolation', async () => {
  // Connect dispatcher WebSocket via ticket to verify real-time event delivery & reconnect
  const ticketRes = await api('/api/auth/ws-ticket', { method: 'POST', token: dispatcherToken, body: { channel: 'general' } });
  assert.equal(ticketRes.status, 201);
  const ws = new WebSocket(`${wsBaseUrl}/ws?ticket=${encodeURIComponent(ticketRes.data.ticket as string)}`, {
    headers: { Origin: 'https://app.rescuenet.test' },
  });
  const wsEvents: string[] = [];
  await new Promise<void>((resolve) => {
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as { type: string };
      wsEvents.push(msg.type);
      if (msg.type === 'ws:connected') resolve();
    });
  });

  // A. Public A creates simulated SOS -> backend creates incident & dispatches ambulance -> dispatcher sees it
  const sos = await api('/api/incidents/sos', {
    method: 'POST',
    token: publicAToken,
    body: { latitude: 12.971623, longitude: 77.594563, is_simulation: true, notes: 'E2E SOS test' },
  });
  assert.equal(sos.status, 201);
  const incId = (sos.data.incident as { incident_id: string }).incident_id;

  const dispList = await api('/api/incidents', { token: dispatcherToken });
  assert.equal(dispList.status, 200);
  assert.ok((dispList.data.incidents as Array<{ incident_id: string }>).some((i) => i.incident_id === incId));

  // F. Unauthorized user (Public B) cannot access Public A's incident
  assert.equal((await api(`/api/incidents/${incId}`, { token: publicBToken })).status, 403);

  // B. Driver receives assignment and sends LOCATION_PING
  const drvAssign = await api(`/api/driver/${ambulanceId}/assignment`, { token: driverToken });
  assert.equal(drvAssign.status, 200);
  assert.equal((drvAssign.data.incident as { incident_id: string }).incident_id, incId);

  const ping = await api(`/api/driver/${ambulanceId}/status`, {
    method: 'POST',
    token: driverToken,
    body: { action: 'LOCATION_PING', latitude: 12.972, longitude: 77.595 },
  });
  assert.equal(ping.status, 200);

  // C. Driver selects hospital & updates status; authorized portals receive updated status
  assert.equal(
    (
      await api(`/api/driver/${ambulanceId}/select-hospital`, {
        method: 'POST',
        token: driverToken,
        body: { hospital_id: hospitalId },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await api(`/api/driver/${ambulanceId}/status`, {
        method: 'POST',
        token: driverToken,
        body: { action: 'EN_ROUTE_TO_HOSPITAL', latitude: 12.974, longitude: 77.597 },
      })
    ).status,
    200,
  );

  // G. Hospital receives authorized incident -> responds ACCEPTED -> Org B cannot access it
  const incoming = await api(`/api/hospitals/${hospitalId}/incoming`, { token: clinicianToken });
  assert.equal(incoming.status, 200);
  assert.ok(
    (incoming.data.incoming as Array<{ incident: { incident_id: string } }>).some((r) => r.incident.incident_id === incId),
  );

  assert.equal(
    (
      await api(`/api/hospitals/${hospitalId}/incidents/${incId}/respond`, {
        method: 'POST',
        token: clinicianToken,
        body: { response_status: 'ACCEPTED' },
      })
    ).status,
    200,
  );

  // Org B clinician cannot read Org A's incident or hospital incoming
  assert.equal((await api(`/api/incidents/${incId}`, { token: orgBClinicianToken })).status, 403);
  assert.equal((await api(`/api/hospitals/${hospitalId}/incoming`, { token: orgBClinicianToken })).status, 403);

  await new Promise((r) => setTimeout(r, 80));
  assert.ok(wsEvents.includes('incident:updated'));
  assert.ok(wsEvents.includes('ambulance:moved'));
  assert.ok(wsEvents.includes('hospital:updated'));
  ws.close();

  // WebSocket reconnect with a fresh ticket succeeds
  const t2 = await api('/api/auth/ws-ticket', { method: 'POST', token: dispatcherToken, body: { channel: 'general' } });
  assert.equal(t2.status, 201);
  const ws2 = new WebSocket(`${wsBaseUrl}/ws?ticket=${encodeURIComponent(t2.data.ticket as string)}`, {
    headers: { Origin: 'https://app.rescuenet.test' },
  });
  await new Promise<void>((resolve) => {
    ws2.on('message', (raw) => {
      if ((JSON.parse(raw.toString()) as { type: string }).type === 'ws:connected') resolve();
    });
  });
  ws2.close();
});

test('Workflow D & E + Flutter compat + Failure scenarios', async () => {
  // D. RescueMesh offline packet creation -> sync -> server ACK -> duplicate deduplication
  const keyRes = await api('/api/rescue-mesh/session-key', { token: publicAToken });
  assert.equal(keyRes.status, 200);
  const keyBuf = Buffer.from(keyRes.data.key_b64 as string, 'base64');
  const pktId = 'PKT-P10-E2E-1';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  cipher.setAAD(Buffer.from(`${pktId}|${orgA}`, 'utf8'));
  const ct = Buffer.concat([cipher.update(JSON.stringify({ incident_id: 'MESH-P10-1' }), 'utf8'), cipher.final()]);
  const combinedB64 = Buffer.concat([ct, cipher.getAuthTag()]).toString('base64');

  const relayBody = {
    packet_id: pktId,
    incident_id: 'MESH-P10-1',
    sender_device_id: 'DEV-P10',
    created_at: new Date().toISOString(),
    latitude: 12.9716,
    longitude: 77.5946,
    severity: 'CRITICAL',
    classification: 'OFFLINE_SOS',
    hop_count: 1,
    ttl: 5,
    transport_mode: 'LOCAL_AES_QUEUE',
    is_simulation: true,
    encryption_metadata: {
      algorithm: 'AES-256-GCM',
      version: keyRes.data.version,
      nonce_b64: iv.toString('base64'),
      key_id: keyRes.data.key_id,
    },
    ciphertext_b64: combinedB64,
  };
  const r1 = await api('/api/rescue-mesh/relay', { method: 'POST', token: publicAToken, body: relayBody });
  assert.equal(r1.status, 200);
  assert.equal(r1.data.outcome, 'ACKNOWLEDGED');
  const r2 = await api('/api/rescue-mesh/relay', { method: 'POST', token: publicAToken, body: relayBody });
  assert.equal(r2.status, 200);
  assert.equal(r2.data.outcome, 'DEDUPLICATED');

  // E. AI unavailable -> deterministic fallback works (including Flutter `situation` & `language` fields)
  setGeminiFactory(() => ({
    models: {
      generateContent: async () => {
        throw new Error('Gemini outage');
      },
    },
  }));
  const faCompat = await api('/api/ai/first-aid', {
    method: 'POST',
    token: publicAToken,
    body: { situation: 'Victim is bleeding', language: 'en' },
  });
  assert.equal(faCompat.status, 200);
  assert.equal(faCompat.data.used_fallback, true);

  // CrashSense confirm compatibility with Flutter `action: 'DISMISS'`
  const csEval = await api('/api/crash-sense/evaluate', {
    method: 'POST',
    token: publicAToken,
    body: {
      accelerometer: { x: 18, y: 4, z: 9.81, sampling_ms: 20 },
      gyroscope: { x: 0.4, y: 0.2, z: 0.1 },
      gps: { latitude: 12.9716, longitude: 77.5946, speed: 45, accuracy: 10, age_seconds: 1 },
      is_simulation: true,
    },
  });
  assert.equal(csEval.status, 200);
  const evtId = (csEval.data.event as { event_id: string }).event_id;
  const csConfirm = await api(`/api/crash-sense/events/${evtId}/confirm`, {
    method: 'POST',
    token: publicAToken,
    body: { action: 'DISMISS' },
  });
  assert.equal(csConfirm.status, 200);

  // Failure scenarios: invalid token, malformed JSON, missing fields, invalid coords
  assert.equal((await api('/api/incidents', { token: 'invalid.jwt.token' })).status, 401);
  const badJson = await fetch(`${baseUrl}/api/incidents/sos`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${publicAToken}` },
    body: '{broken',
  });
  assert.equal(badJson.status, 400);
  assert.equal((await api('/api/incidents/sos', { method: 'POST', token: publicAToken, body: {} })).status, 400);
  assert.equal(
    (await api('/api/incidents/sos', { method: 'POST', token: publicAToken, body: { latitude: 200, longitude: 77 } })).status,
    400,
  );
});
