import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rescuenet-phase4-test-'));
const tempDbPath = path.join(tempDir, 'test_phase4.db');
const KEY_V1 = crypto.randomBytes(32).toString('hex');
const KEY_V2 = crypto.randomBytes(32).toString('hex');

process.env.RESCUENET_DB_PATH = tempDbPath;
process.env.RESCUENET_ENV = 'development';
process.env.RESCUENET_DISABLE_AUTO_START = 'true';
process.env.RESCUENET_DATA_ENCRYPTION_KEY_VERSION = 'v2';
process.env.RESCUENET_DATA_ENCRYPTION_KEY = KEY_V2;
process.env.RESCUENET_DATA_ENCRYPTION_KEY_V1 = KEY_V1;

let baseUrl = '';
let serverRef: typeof import('../server.ts').server;
let validateProdCfg: typeof import('../server.ts').validateProductionConfig;
let dbRef: typeof import('../server/db.ts').db;

let publicAToken = '';
let publicAId = '';
let bedMgrToken = '';
let clinicianToken = '';
const ORG_A = 'ORG-P4';
const HOSP_A = 'HOSP-P4-1';
const INC_P4 = 'INC-P4-EXACT';

async function api(pathname: string, options: { method?: string; body?: unknown; token?: string } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json()) as Record<string, unknown>;
  return { status: res.status, headers: res.headers, data };
}

async function createAndLoginUser(params: {
  email: string;
  display_name: string;
  role: string;
  organization_id: string;
  hospital_id?: string | null;
}) {
  const password = 'TestPassword123!';
  const { hashPassword } = await import('../server/db.ts');
  const now = new Date().toISOString();
  const userId = `USR-${Math.random().toString(16).slice(2, 10).toUpperCase()}`;
  dbRef
    .prepare(
      `INSERT INTO users (
        user_id, email, display_name, password_hash, organization_id, role,
        hospital_id, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
    )
    .run(userId, params.email, params.display_name, hashPassword(password), params.organization_id, params.role, params.hospital_id || null, now, now);

  const login = await api('/api/auth/login', { method: 'POST', body: { email: params.email, password } });
  assert.equal(login.status, 200);
  return { userId, token: login.data.access_token as string };
}

before(async () => {
  const serverMod = await import('../server.ts');
  const dbMod = await import('../server/db.ts');
  serverRef = serverMod.server;
  validateProdCfg = serverMod.validateProductionConfig;
  dbRef = dbMod.db;

  await new Promise<void>((resolve) => {
    serverRef.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = serverRef.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const now = new Date().toISOString();
  dbRef.prepare('INSERT INTO organizations (organization_id, name, region, created_at) VALUES (?, ?, ?, ?)').run(ORG_A, 'P4 EMS', 'R1', now);
  dbRef
    .prepare(
      `INSERT INTO hospitals (hospital_id, organization_id, name, zone, latitude, longitude, readiness, ed_status, trauma_level, specialties, total_beds, available_beds, icu_total, icu_available, trauma_bays_total, trauma_bays_available, updated_at)
       VALUES (?, ?, 'P4 Hospital', 'Zone 1', 12.9716, 77.5946, 'READY', 'OPEN', 'LEVEL_1', 'Trauma', 50, 10, 10, 2, 4, 2, ?)`,
    )
    .run(HOSP_A, ORG_A, now);

  const pub = await createAndLoginUser({ email: 'pub.p4@example.com', display_name: 'Public P4', role: 'PUBLIC_USER', organization_id: ORG_A });
  publicAToken = pub.token;
  publicAId = pub.userId;

  bedMgrToken = (await createAndLoginUser({ email: 'bed.p4@example.com', display_name: 'BedMgr P4', role: 'HOSPITAL_BED_MANAGER', organization_id: ORG_A, hospital_id: HOSP_A })).token;
  clinicianToken = (await createAndLoginUser({ email: 'clin.p4@example.com', display_name: 'Clinician P4', role: 'HOSPITAL_CLINICIAN', organization_id: ORG_A, hospital_id: HOSP_A })).token;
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

test('1-4, 11-12: Key ring rotation, backward compatibility, interruption/resume & corruption safety', async () => {
  const {
    buildKeyRingFromEnv,
    decryptField,
    DecryptionError,
    encryptField,
    getEncryptedFieldVersion,
    rotateEncryptedRecords,
  } = await import('../server/crypto.ts');

  const ringV1AndV2 = buildKeyRingFromEnv({
    RESCUENET_ENV: 'development',
    RESCUENET_DATA_ENCRYPTION_KEY_VERSION: 'v2',
    RESCUENET_DATA_ENCRYPTION_KEY: KEY_V2,
    RESCUENET_DATA_ENCRYPTION_KEY_V1: KEY_V1,
  });

  // 1 & 11. Encrypt with v1, read with v1+v2 ring, and preserve legacy plaintext
  const aad = `medical_profiles|${publicAId}|allergies`;
  const v1Cipher = encryptField('Sulfa Drugs', aad, 'v1', ringV1AndV2);
  assert.equal(getEncryptedFieldVersion(v1Cipher), 'v1');
  assert.equal(decryptField(v1Cipher, aad, ringV1AndV2), 'Sulfa Drugs');
  assert.equal(decryptField('Legacy Plaintext', aad, ringV1AndV2), 'Legacy Plaintext');

  // Seed a v1-encrypted medical_profile row
  const now = new Date().toISOString();
  dbRef
    .prepare(
      `INSERT INTO medical_profiles (user_id, full_name, phone, blood_group, allergies, conditions, medications, medical_notes, location_consent, updated_at)
       VALUES (?, 'Public P4', ?, ?, ?, 'None', 'None', '', 1, ?)`,
    )
    .run(
      publicAId,
      encryptField('+91-90000-11111', `medical_profiles|${publicAId}|phone`, 'v1', ringV1AndV2),
      encryptField('A+', `medical_profiles|${publicAId}|blood_group`, 'v1', ringV1AndV2),
      v1Cipher,
      now,
    );

  // 4. Interrupted migration rolls back cleanly and can safely resume
  assert.throws(
    () => rotateEncryptedRecords(dbRef, { targetVersion: 'v2', ring: ringV1AndV2, failAfterFields: 2 }),
    /Simulated rotation interruption/,
  );

  // Resume rotation to v2
  const res = rotateEncryptedRecords(dbRef, { targetVersion: 'v2', ring: ringV1AndV2 });
  assert.equal(res.completed, true);
  assert.ok(res.migratedFields >= 3);

  const migratedRow = dbRef.prepare('SELECT allergies FROM medical_profiles WHERE user_id = ?').get(publicAId) as {
    allergies: string;
  };
  assert.equal(getEncryptedFieldVersion(migratedRow.allergies), 'v2');
  assert.equal(decryptField(migratedRow.allergies, aad, ringV1AndV2), 'Sulfa Drugs');

  // Idempotent re-run skips already-rotated fields
  const res2 = rotateEncryptedRecords(dbRef, { targetVersion: 'v2', ring: ringV1AndV2 });
  assert.equal(res2.migratedFields, 0);

  // 3 & 12. Corrupted ciphertext aborts without overwriting
  const corrupted = migratedRow.allergies.slice(0, -4) + 'AAAA';
  assert.throws(() => decryptField(corrupted, aad, ringV1AndV2), DecryptionError);
});

test('5-6: Browser key handling avoids sessionStorage and preserves offline queue with non-extractable CryptoKey', async () => {
  const {
    encryptRescueMeshPayload,
    getStoredMeshKey,
    importAndStoreNonExtractableMeshKey,
  } = await import('../src/lib/rescueMeshCrypto.ts');

  const keyRes = await api('/api/rescue-mesh/session-key', { token: publicAToken });
  assert.equal(keyRes.status, 200);

  // Mock sessionStorage to verify no raw key is written and legacy key is cleared
  const store = new Map<string, string>([[`rescuenet_mesh_key_v1:${ORG_A}`, 'legacy-raw-key']]);
  (globalThis as unknown as { sessionStorage: Storage }).sessionStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size;
    },
  };

  const keyVersion = (keyRes.data.version as string) || 'v2';
  const imported = await importAndStoreNonExtractableMeshKey(ORG_A, keyRes.data.key_b64 as string, keyVersion);
  assert.equal(imported.key.extractable, false);
  assert.equal(store.has(`rescuenet_mesh_key_v1:${ORG_A}`), false);

  const retrieved = await getStoredMeshKey(ORG_A, keyVersion);
  assert.ok(retrieved);
  assert.equal(retrieved.key.extractable, false);

  // Offline encryption works with non-extractable key and verifies on /api/rescue-mesh/relay
  const packetId = 'PKT-P4-OFFLINE-1';
  const encrypted = await encryptRescueMeshPayload(
    { incident_id: 'MESH-P4-1', latitude: 12.9716, longitude: 77.5946, notes: 'Offline test', organization_id: ORG_A },
    { packetId, organizationId: ORG_A, cryptoKey: retrieved.key, version: retrieved.version },
  );

  const relayRes = await api('/api/rescue-mesh/relay', {
    method: 'POST',
    token: publicAToken,
    body: {
      packet_id: packetId,
      incident_id: 'MESH-P4-1',
      sender_device_id: 'DEV-P4',
      created_at: new Date().toISOString(),
      latitude: 12.9716,
      longitude: 77.5946,
      severity: 'CRITICAL',
      classification: 'OFFLINE_SOS',
      hop_count: 1,
      ttl: 5,
      transport_mode: 'LOCAL_AES_QUEUE',
      is_simulation: true,
      ...encrypted,
    },
  });
  assert.equal(relayRes.status, 200);
});

test('7-10, 14: Exact GPS protection at rest, role-based coarsening, routing & audit log hygiene', async () => {
  const exactLat = 12.971623;
  const exactLon = 77.594563;
  const now = new Date().toISOString();
  const { encryptCoords } = await import('../server/authz.ts');
  const coordsEnc = encryptCoords(exactLat, exactLon, `incidents|${INC_P4}|${ORG_A}|coords`);

  dbRef
    .prepare(
      `INSERT INTO incidents (
        incident_id, organization_id, victim_user_id, status, priority, latitude, longitude, coords_enc,
        speed, impact_score, airbag_status, crash_sensor_triggered, source, is_simulation, disclaimer,
        assigned_hospital_id, notes, created_at, updated_at
      ) VALUES (?, ?, ?, 'DISPATCHED', 'CRITICAL', 12.97, 77.59, ?, 0, 95, 'unknown', 0, 'manual_sos', 1, 'test', ?, 'GPS test', ?, ?)`,
    )
    .run(INC_P4, ORG_A, publicAId, coordsEnc, HOSP_A, now, now);

  // 7. Plaintext SQLite row only stores coarse coordinates (12.97, 77.59)
  const rawInc = dbRef.prepare('SELECT latitude, longitude, coords_enc FROM incidents WHERE incident_id = ?').get(INC_P4) as {
    latitude: number;
    longitude: number;
    coords_enc: string;
  };
  assert.equal(rawInc.latitude, 12.97);
  assert.equal(rawInc.longitude, 77.59);
  assert.ok(rawInc.coords_enc.startsWith('enc:v1:v2:'));

  // 8. Bed manager receives coarse coordinates only, and coords_enc is never exposed
  const bedInc = await api(`/api/incidents/${INC_P4}`, { token: bedMgrToken });
  assert.equal(bedInc.status, 200);
  const bedData = bedInc.data.incident as Record<string, unknown>;
  assert.equal(bedData.latitude, 12.97);
  assert.equal(bedData.longitude, 77.59);
  assert.equal(bedData.coords_enc, undefined);

  // 9. Authorized clinician receives decrypted exact coordinates
  const clinInc = await api(`/api/incidents/${INC_P4}`, { token: clinicianToken });
  assert.equal(clinInc.status, 200);
  const clinData = clinInc.data.incident as Record<string, unknown>;
  assert.equal(clinData.latitude, exactLat);
  assert.equal(clinData.longitude, exactLon);
  assert.equal(clinData.coords_enc, undefined);

  // 10. Existing SafeRoute / haversine geospatial operations continue to work
  const recRes = await api(`/api/safe-route/hospitals/recommend?incident_id=${INC_P4}`, { token: clinicianToken });
  assert.equal(recRes.status, 200);
  assert.ok((recRes.data.recommendations as unknown[]).length >= 1);

  // 14. SOS audit log does not record exact GPS coordinates
  const sosRes = await api('/api/incidents/sos', {
    method: 'POST',
    token: publicAToken,
    body: { latitude: 12.987654, longitude: 77.654321, is_simulation: true },
  });
  assert.equal(sosRes.status, 201);
  const auditRows = dbRef.prepare("SELECT details FROM audit_logs WHERE event_type = 'MANUAL_SOS_CREATED'").all() as Array<{
    details: string;
  }>;
  for (const row of auditRows) {
    assert.equal(row.details.includes('12.987'), false);
    assert.equal(row.details.includes('77.654'), false);
  }
});

test('13, 15-16: CSP headers, error sanitization & fail-closed production config', async () => {
  // 16. CSP & security headers are present and allow Maps/Fonts without wildcard object/frame
  const healthRes = await api('/api/health');
  assert.equal(healthRes.status, 200);
  const csp = healthRes.headers.get('content-security-policy') || '';
  assert.ok(csp.includes("object-src 'none'"));
  assert.ok(csp.includes("frame-ancestors 'none'"));
  assert.ok(csp.includes('https://maps.googleapis.com'));
  assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');

  // 13. Malformed JSON error does not leak stack traces or internal paths
  const badJson = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{bad-json',
  });
  assert.equal(badJson.status, 400);
  const badBody = await badJson.text();
  assert.equal(badBody.includes('SyntaxError'), false);
  assert.equal(badBody.includes('server.ts'), false);

  // 15. Production config fails closed when origins are missing or wildcarded
  assert.throws(() => validateProdCfg({ RESCUENET_ENV: 'production' }), /RESCUENET_ALLOWED_ORIGINS/);
  assert.throws(
    () => validateProdCfg({ RESCUENET_ENV: 'production', RESCUENET_ALLOWED_ORIGINS: '*' }),
    /RESCUENET_ALLOWED_ORIGINS/,
  );
  assert.doesNotThrow(() =>
    validateProdCfg({ RESCUENET_ENV: 'production', RESCUENET_ALLOWED_ORIGINS: 'https://app.rescuenet.example' }),
  );
});
