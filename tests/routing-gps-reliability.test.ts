import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rescuenet-phase6-test-'));
const tempDbPath = path.join(tempDir, 'test_phase6.db');

process.env.RESCUENET_DB_PATH = tempDbPath;
process.env.RESCUENET_ENV = 'development';
process.env.RESCUENET_DISABLE_AUTO_START = 'true';
process.env.RESCUENET_DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
delete process.env.GEMINI_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.RESCUENET_SMS_WEBHOOK_URL;

let baseUrl = '';
let mockOsrmUrl = '';
let mockOsrmMode: 'ok' | 'no_route' | 'invalid_json' | 'server_error' | 'timeout' = 'ok';
let mockOsrmServer: http.Server;
let serverRef: typeof import('../server.ts').server;
let dbRef: typeof import('../server/db.ts').db;

let superToken = '';
let publicAToken = '';
let publicBToken = '';
let dispatcherToken = '';
let driverToken = '';
let clinicianToken = '';
let bedMgrToken = '';
let orgId = '';
let ambulanceId = '';
let hospitalReadyId = '';
let hospitalDivertId = '';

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
  // Local mocked OSRM server (never touches external network)
  mockOsrmServer = http.createServer((_req, res) => {
    if (mockOsrmMode === 'timeout') {
      setTimeout(() => {
        if (!res.writableEnded) res.end();
      }, 4500);
      return;
    }
    if (mockOsrmMode === 'server_error') {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Service unavailable' }));
      return;
    }
    if (mockOsrmMode === 'invalid_json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{not-json');
      return;
    }
    if (mockOsrmMode === 'no_route') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 'NoRoute', routes: [] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        code: 'Ok',
        routes: [
          {
            distance: 4250,
            duration: 510,
            geometry: {
              coordinates: [
                [77.595, 12.972],
                [77.596, 12.974],
                [77.598, 12.975],
              ],
            },
          },
        ],
      }),
    );
  });

  await new Promise<void>((resolve) => mockOsrmServer.listen(0, '127.0.0.1', () => resolve()));
  const osrmAddr = mockOsrmServer.address() as AddressInfo;
  mockOsrmUrl = `http://127.0.0.1:${osrmAddr.port}`;
  process.env.SAFEROUTE_OSRM_URL = mockOsrmUrl;

  const serverMod = await import('../server.ts');
  const dbMod = await import('../server/db.ts');
  serverRef = serverMod.server;
  dbRef = dbMod.db;

  await new Promise<void>((resolve) => serverRef.listen(0, '127.0.0.1', () => resolve()));
  const addr = serverRef.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  // Bootstrap & seed accounts
  const boot = await api('/api/auth/bootstrap-admin', {
    method: 'POST',
    body: { email: 'super.p6@rescuenet.local', password: 'SuperPassword123!', display_name: 'Super P6' },
  });
  assert.equal(boot.status, 200);
  superToken = boot.data.access_token as string;
  orgId = (boot.data.user as { organization_id: string }).organization_id;

  const createStaff = async (email: string, role: string, extra: Record<string, unknown> = {}) => {
    const { hashPassword } = await import('../server/db.ts');
    const uid = `USR-${Math.random().toString(16).slice(2, 10).toUpperCase()}`;
    const now = new Date().toISOString();
    dbRef
      .prepare(
        `INSERT INTO users (user_id, email, display_name, password_hash, organization_id, role, hospital_id, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
      )
      .run(uid, email, role, hashPassword('ValidPassword123!'), orgId, role, extra.hospital_id ? String(extra.hospital_id) : null, now, now);
    return (await api('/api/auth/login', { method: 'POST', body: { email, password: 'ValidPassword123!' } })).data.access_token as string;
  };

  dispatcherToken = await createStaff('disp.p6@example.com', 'DISPATCHER');

  publicAToken = (
    await api('/api/auth/register', {
      method: 'POST',
      body: { email: 'puba.p6@example.com', display_name: 'Public A', password: 'ValidPassword123!', role: 'PUBLIC_USER' },
    })
  ).data.access_token as string;

  publicBToken = (
    await api('/api/auth/register', {
      method: 'POST',
      body: { email: 'pubb.p6@example.com', display_name: 'Public B', password: 'ValidPassword123!', role: 'PUBLIC_USER' },
    })
  ).data.access_token as string;

  const invDrv = await api('/api/admin/invites', { method: 'POST', token: superToken, body: { role: 'AMBULANCE_DRIVER' } });
  const drvReg = await api('/api/auth/register', {
    method: 'POST',
    body: {
      email: 'drv.p6@example.com',
      display_name: 'Driver P6',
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
      email: 'clin.p6@example.com',
      display_name: 'Clinician P6',
      password: 'ValidPassword123!',
      role: 'HOSPITAL_CLINICIAN',
      invite_token: invClin.data.invite_token,
      hospital_name: 'P6 Ready Trauma',
      latitude: 12.975,
      longitude: 77.598,
    },
  });
  clinicianToken = clinReg.data.access_token as string;
  hospitalReadyId = (clinReg.data.user as { hospital_id: string }).hospital_id;
  await api(`/api/hospitals/${hospitalReadyId}/capacity`, {
    method: 'PATCH',
    token: clinicianToken,
    body: { available_beds: 12, trauma_bays_available: 4, icu_available: 3 },
  });

  bedMgrToken = await createStaff('bed.p6@example.com', 'HOSPITAL_BED_MANAGER', { hospital_id: hospitalReadyId });

  const divertRes = await api('/api/hospitals', {
    method: 'POST',
    token: superToken,
    body: { name: 'P6 Divert Hospital', address: 'Divert Rd', latitude: 12.972, longitude: 77.595 },
  });
  hospitalDivertId = (divertRes.data.hospital as { hospital_id: string }).hospital_id;
  dbRef.prepare("UPDATE hospitals SET readiness = 'DIVERT', ed_status = 'DIVERT' WHERE hospital_id = ?").run(hospitalDivertId);
});

after(async () => {
  await new Promise<void>((resolve) => serverRef.close(() => resolve()));
  await new Promise<void>((resolve) => mockOsrmServer.close(() => resolve()));
  try {
    dbRef.close();
  } catch {
    // ignore
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('1 & 2. GPS data integrity, coordinate validation, legacy fallback & decryption failure control', async () => {
  // Invalid / out-of-range coordinates must be rejected with 400
  for (const bad of [
    { latitude: 91, longitude: 77.59 },
    { latitude: -95, longitude: 77.59 },
    { latitude: 12.97, longitude: 181 },
    { latitude: 'not-a-num', longitude: 77.59 },
  ]) {
    const res = await api('/api/incidents/sos', { method: 'POST', token: publicAToken, body: bad });
    assert.equal(res.status, 400);
  }

  // Legacy plaintext incident without coords_enc uses explicit legacy_plaintext source
  const now = new Date().toISOString();
  dbRef
    .prepare(
      `INSERT INTO incidents (
        incident_id, organization_id, victim_user_id, status, priority, latitude, longitude, coords_enc,
        speed, impact_score, airbag_status, crash_sensor_triggered, source, is_simulation, disclaimer,
        assigned_hospital_id, notes, created_at, updated_at
      ) VALUES ('INC-LEGACY-P6', ?, NULL, 'DISPATCHED', 'HIGH', 12.971234, 77.594321, NULL, 0, 80, 'unknown', 0, 'legacy', 1, 'test', ?, 'Legacy', ?, ?)`,
    )
    .run(orgId, hospitalReadyId, now, now);

  const legacyRes = await api('/api/incidents/INC-LEGACY-P6', { token: clinicianToken });
  assert.equal(legacyRes.status, 200);
  assert.equal((legacyRes.data.incident as { coords_source: string }).coords_source, 'legacy_plaintext');

  // Corrupted coords_enc must fail with 422 (NOT silently fall back to coarse)
  dbRef
    .prepare(
      `INSERT INTO incidents (
        incident_id, organization_id, victim_user_id, status, priority, latitude, longitude, coords_enc,
        speed, impact_score, airbag_status, crash_sensor_triggered, source, is_simulation, disclaimer,
        assigned_hospital_id, notes, created_at, updated_at
      ) VALUES ('INC-CORRUPT-P6', ?, NULL, 'DISPATCHED', 'HIGH', 12.97, 77.59, 'enc:v1:v1:bad:bad:bad', 0, 80, 'unknown', 0, 'test', 1, 'test', ?, 'Corrupt', ?, ?)`,
    )
    .run(orgId, hospitalReadyId, now, now);

  const corruptRes = await api('/api/incidents/INC-CORRUPT-P6', { token: clinicianToken });
  assert.equal(corruptRes.status, 422);
});

test('3, 4, 5 & 6. Mocked OSRM routing, fallback observability, ambulance positioning & full E2E flow', async () => {
  mockOsrmMode = 'ok';

  // 1. SOS creates incident with encrypted exact coords + dispatches ambulance using mocked OSRM
  const exactLat = 12.971623;
  const exactLon = 77.594563;
  const sos = await api('/api/incidents/sos', {
    method: 'POST',
    token: publicAToken,
    body: { latitude: exactLat, longitude: exactLon, is_simulation: true },
  });
  assert.equal(sos.status, 201);
  const incId = (sos.data.incident as { incident_id: string }).incident_id;

  // Public B cannot access Public A's exact coordinates
  assert.equal((await api(`/api/incidents/${incId}`, { token: publicBToken })).status, 403);

  // Driver assignment & OSRM road route verification
  const assignRes = await api(`/api/driver/${ambulanceId}/assignment`, { token: driverToken });
  assert.equal(assignRes.status, 200);
  const assignment = assignRes.data.assignment as { route_provider: string; is_fallback: boolean; distance_km: number };
  assert.equal(assignment.route_provider, 'osrm');
  assert.equal(assignment.is_fallback, false);
  assert.equal(assignment.distance_km, 4.25);

  // Invalid driver LOCATION_PING rejected with 400
  const badPing = await api(`/api/driver/${ambulanceId}/status`, {
    method: 'POST',
    token: driverToken,
    body: { action: 'LOCATION_PING', latitude: 120, longitude: 77.59 },
  });
  assert.equal(badPing.status, 400);

  // Valid driver LOCATION_PING recalculates route
  const goodPing = await api(`/api/driver/${ambulanceId}/status`, {
    method: 'POST',
    token: driverToken,
    body: { action: 'LOCATION_PING', latitude: 12.973, longitude: 77.596 },
  });
  assert.equal(goodPing.status, 200);
  assert.equal((goodPing.data.route as { route_provider: string }).route_provider, 'osrm');

  // Stale ambulance detection (> 5 min old)
  dbRef
    .prepare('UPDATE ambulances SET updated_at = ? WHERE ambulance_id = ?')
    .run(new Date(Date.now() - 10 * 60_000).toISOString(), ambulanceId);
  const staleCheck = await api('/api/ambulances', { token: dispatcherToken });
  const ambRow = (staleCheck.data.ambulances as Array<{ ambulance_id: string; location_stale: boolean }>).find(
    (a) => a.ambulance_id === ambulanceId,
  );
  assert.equal(ambRow?.location_stale, true);

  // Selecting DIVERT hospital is rejected (409)
  const divSelect = await api(`/api/driver/${ambulanceId}/select-hospital`, {
    method: 'POST',
    token: driverToken,
    body: { hospital_id: hospitalDivertId },
  });
  assert.equal(divSelect.status, 409);

  // Selecting READY hospital succeeds and notifies hospital
  const okSelect = await api(`/api/driver/${ambulanceId}/select-hospital`, {
    method: 'POST',
    token: driverToken,
    body: { hospital_id: hospitalReadyId },
  });
  assert.equal(okSelect.status, 200);

  // Bed manager sees coarse coords, clinician sees exact encrypted coords
  const bedView = await api(`/api/incidents/${incId}`, { token: bedMgrToken });
  assert.equal((bedView.data.incident as { coords_source: string; latitude: number }).coords_source, 'coarse');
  assert.equal((bedView.data.incident as { latitude: number }).latitude, 12.97);

  const clinView = await api(`/api/incidents/${incId}`, { token: clinicianToken });
  assert.equal((clinView.data.incident as { coords_source: string; latitude: number }).coords_source, 'encrypted');
  assert.equal((clinView.data.incident as { latitude: number }).latitude, exactLat);

  // Hospital arrival & handover completes the flow
  assert.equal(
    (
      await api(`/api/hospitals/${hospitalReadyId}/incidents/${incId}/handover-ack`, {
        method: 'POST',
        token: clinicianToken,
        body: { sbar_summary: { situation: 'Arrived' } },
      })
    ).status,
    200,
  );

  // Direct computeRoute failure & fallback observability tests
  const { computeRoute } = await import('../server/engines.ts');
  await assert.rejects(() => computeRoute(99, 77, 12, 77), RangeError);

  for (const mode of ['no_route', 'invalid_json', 'server_error'] as const) {
    mockOsrmMode = mode;
    const fb = await computeRoute(12.9716, 77.5946, 12.975, 77.598);
    assert.equal(fb.is_fallback, true);
    assert.equal(fb.eta_source, 'estimated_fallback');
    assert.ok(fb.fallback_reason && fb.fallback_reason.startsWith('osrm_'));
  }
});
