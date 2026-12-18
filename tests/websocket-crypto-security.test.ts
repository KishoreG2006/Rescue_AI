import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { WebSocket } from 'ws';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rescuenet-phase3-test-'));
const tempDbPath = path.join(tempDir, 'test_phase3.db');
const TEST_DATA_KEY_HEX = crypto.randomBytes(32).toString('hex');

process.env.RESCUENET_DB_PATH = tempDbPath;
process.env.RESCUENET_ENV = 'development';
process.env.RESCUENET_DISABLE_AUTO_START = 'true';
process.env.RESCUENET_DATA_ENCRYPTION_KEY = TEST_DATA_KEY_HEX;
process.env.RESCUENET_ALLOWED_ORIGINS = 'https://app.rescuenet.test,http://localhost:3000';

let baseUrl = '';
let wsBaseUrl = '';
let serverRef: typeof import('../server.ts').server;
let broadcastFn: typeof import('../server.ts').broadcastOrgEvent;
let dbRef: typeof import('../server/db.ts').db;

let superAdminToken = '';
let orgAdminAToken = '';
let publicAToken = '';
let publicAId = '';
let publicBToken = '';
let publicBId = '';
let hospClinAToken = '';
let orgBUserToken = '';

const ORG_A = 'ORG-ALPHA';
const ORG_B = 'ORG-BETA';
const HOSP_A = 'HOSP-ALPHA-1';
const HOSP_B = 'HOSP-ALPHA-2';
const INC_A1 = 'INC-P3-A1';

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

async function getWsTicket(token: string, channel: 'general' | 'command-centre' = 'general') {
  const res = await api('/api/auth/ws-ticket', { method: 'POST', token, body: { channel } });
  return res;
}

function connectWs(
  wsPath: string,
  origin?: string,
): Promise<{ ok: boolean; ws?: WebSocket; closeCode?: number; errorMsg?: string }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${wsBaseUrl}${wsPath}`, origin ? { headers: { Origin: origin } } : undefined);
    let settled = false;
    ws.once('open', () => {
      if (!settled) {
        settled = true;
        resolve({ ok: true, ws });
      }
    });
    ws.once('error', (err) => {
      if (!settled) {
        settled = true;
        resolve({ ok: false, errorMsg: err.message });
      }
    });
    ws.once('close', (code) => {
      if (!settled) {
        settled = true;
        resolve({ ok: false, closeCode: code });
      }
    });
  });
}

function waitForWsClose(ws: WebSocket, timeoutMs = 2000): Promise<number> {
  if (ws.readyState === WebSocket.CLOSED) {
    return Promise.resolve(1006);
  }
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Timed out waiting for ws close')), timeoutMs);
    ws.once('close', (code) => {
      clearTimeout(t);
      resolve(code);
    });
  });
}

function connectExpectClose(wsPath: string, origin?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBaseUrl}${wsPath}`, origin ? { headers: { Origin: origin } } : undefined);
    const t = setTimeout(() => {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
      reject(new Error(`Timed out waiting for close on ${wsPath}`));
    }, 3000);
    ws.once('close', (code) => {
      clearTimeout(t);
      resolve(code);
    });
    ws.once('error', () => {
      clearTimeout(t);
      resolve(1006);
    });
  });
}

before(async () => {
  const serverMod = await import('../server.ts');
  const dbMod = await import('../server/db.ts');
  serverRef = serverMod.server;
  broadcastFn = serverMod.broadcastOrgEvent;
  dbRef = dbMod.db;

  await new Promise<void>((resolve) => {
    serverRef.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = serverRef.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
  wsBaseUrl = `ws://127.0.0.1:${addr.port}`;

  const now = new Date().toISOString();
  dbRef.prepare('INSERT INTO organizations (organization_id, name, region, created_at) VALUES (?, ?, ?, ?)').run(ORG_A, 'Alpha EMS', 'R1', now);
  dbRef.prepare('INSERT INTO organizations (organization_id, name, region, created_at) VALUES (?, ?, ?, ?)').run(ORG_B, 'Beta EMS', 'R2', now);

  const boot = await api('/api/auth/bootstrap-admin', {
    method: 'POST',
    body: { email: 'super.p3@rescuenet.local', password: 'SuperPassword123!', display_name: 'Super Admin' },
  });
  assert.equal(boot.status, 200);
  superAdminToken = boot.data.access_token as string;

  orgAdminAToken = (await createAndLoginUser({ email: 'orgadmin.p3@example.com', display_name: 'OrgAdmin A', role: 'ORG_ADMIN', organization_id: ORG_A })).token;
  const pubA = await createAndLoginUser({ email: 'public.a.p3@example.com', display_name: 'Public A', role: 'PUBLIC_USER', organization_id: ORG_A });
  publicAToken = pubA.token;
  publicAId = pubA.userId;

  const pubB = await createAndLoginUser({ email: 'public.b.p3@example.com', display_name: 'Public B', role: 'PUBLIC_USER', organization_id: ORG_A });
  publicBToken = pubB.token;
  publicBId = pubB.userId;

  hospClinAToken = (await createAndLoginUser({ email: 'clin.a.p3@example.com', display_name: 'Clin A', role: 'HOSPITAL_CLINICIAN', organization_id: ORG_A, hospital_id: HOSP_A })).token;
  orgBUserToken = (await createAndLoginUser({ email: 'public.orgb.p3@example.com', display_name: 'OrgB User', role: 'PUBLIC_USER', organization_id: ORG_B })).token;

  dbRef
    .prepare(
      `INSERT INTO incidents (incident_id, organization_id, victim_user_id, status, priority, latitude, longitude, speed, impact_score, airbag_status, crash_sensor_triggered, source, is_simulation, disclaimer, assigned_hospital_id, notes, created_at, updated_at)
       VALUES (?, ?, ?, 'DISPATCHED', 'HIGH', 12.97, 77.59, 40, 80, 'deployed', 1, 'test', 1, 'test', ?, 'P3 Incident', ?, ?)`,
    )
    .run(INC_A1, ORG_A, publicAId, HOSP_A, now, now);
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

test('WS 1-3: Origin validation (approved accepted, unauthorized & missing rejected)', async () => {
  const t1 = await getWsTicket(publicAToken);
  assert.equal(t1.status, 201);
  const okConn = await connectWs(`/ws?ticket=${encodeURIComponent(t1.data.ticket as string)}`, 'https://app.rescuenet.test');
  assert.equal(okConn.ok, true);
  okConn.ws?.close();

  const t2 = await getWsTicket(publicAToken);
  const badOrigin = await connectWs(`/ws?ticket=${encodeURIComponent(t2.data.ticket as string)}`, 'https://evil.attacker.example');
  assert.equal(badOrigin.ok, false);

  const missingOrigin = await connectWs(`/ws?ticket=${encodeURIComponent(t2.data.ticket as string)}`);
  assert.equal(missingOrigin.ok, false);
});

test('WS 4-9: Ticket auth, active-user checks, expiry, single-use & concurrent redemption', async () => {
  // 4. Reject query-string JWT (?token=...) and invalid ticket
  assert.equal(
    await connectExpectClose(`/ws?token=${encodeURIComponent(publicAToken)}`, 'https://app.rescuenet.test'),
    4001,
  );

  // Command-centre ticket requires admin:monitoring
  const forbiddenChannel = await getWsTicket(publicAToken, 'command-centre');
  assert.equal(forbiddenChannel.status, 403);
  const allowedChannel = await getWsTicket(orgAdminAToken, 'command-centre');
  assert.equal(allowedChannel.status, 201);

  // 5 & 6. Suspended, locked, or deleted users cannot connect
  const suspUser = await createAndLoginUser({ email: 'susp.p3@example.com', display_name: 'Susp', role: 'PUBLIC_USER', organization_id: ORG_A });
  const suspTicket = await getWsTicket(suspUser.token);
  dbRef.prepare("UPDATE users SET status = 'SUSPENDED' WHERE user_id = ?").run(suspUser.userId);
  assert.equal(
    await connectExpectClose(`/ws?ticket=${encodeURIComponent(suspTicket.data.ticket as string)}`, 'https://app.rescuenet.test'),
    4003,
  );

  const delUser = await createAndLoginUser({ email: 'del.p3@example.com', display_name: 'Del', role: 'PUBLIC_USER', organization_id: ORG_A });
  const delTicket = await getWsTicket(delUser.token);
  dbRef.prepare("UPDATE users SET status = 'DELETED' WHERE user_id = ?").run(delUser.userId);
  assert.equal(
    await connectExpectClose(`/ws?ticket=${encodeURIComponent(delTicket.data.ticket as string)}`, 'https://app.rescuenet.test'),
    4003,
  );

  // 7. Expired ticket is rejected
  const expTicketRes = await getWsTicket(publicAToken);
  const { hashInviteToken } = await import('../server/db.ts');
  dbRef
    .prepare('UPDATE ws_tickets SET expires_at = ? WHERE ticket_hash = ?')
    .run(new Date(Date.now() - 10_000).toISOString(), hashInviteToken(expTicketRes.data.ticket as string));
  assert.equal(
    await connectExpectClose(`/ws?ticket=${encodeURIComponent(expTicketRes.data.ticket as string)}`, 'https://app.rescuenet.test'),
    4001,
  );

  // 8. Single-use ticket cannot be reused
  const singleRes = await getWsTicket(publicAToken);
  const firstConn = await connectWs(`/ws?ticket=${encodeURIComponent(singleRes.data.ticket as string)}`, 'https://app.rescuenet.test');
  assert.equal(firstConn.ok, true);
  firstConn.ws?.close();
  assert.equal(
    await connectExpectClose(`/ws?ticket=${encodeURIComponent(singleRes.data.ticket as string)}`, 'https://app.rescuenet.test'),
    4001,
  );

  // 9. Concurrent ticket redemption: only 1 succeeds
  const raceRes = await getWsTicket(publicAToken);
  const raceTicket = encodeURIComponent(raceRes.data.ticket as string);
  const connectAndCheck = (wsPath: string, origin: string) =>
    new Promise<'kept' | 'closed'>((resolve) => {
      const ws = new WebSocket(`${wsBaseUrl}${wsPath}`, { headers: { Origin: origin } });
      let done = false;
      const finish = (res: 'kept' | 'closed') => {
        if (!done) {
          done = true;
          try {
            ws.close();
          } catch {
            // ignore
          }
          resolve(res);
        }
      };
      ws.once('message', (d) => {
        const msg = JSON.parse(d.toString()) as { type: string };
        if (msg.type === 'ws:connected') finish('kept');
      });
      ws.once('close', () => finish('closed'));
      ws.once('error', () => finish('closed'));
    });

  const results = await Promise.all([
    connectAndCheck(`/ws?ticket=${raceTicket}`, 'https://app.rescuenet.test'),
    connectAndCheck(`/ws?ticket=${raceTicket}`, 'https://app.rescuenet.test'),
  ]);
  assert.deepEqual(results.sort(), ['closed', 'kept']);
});

test('WS 10-13: Event filtering (cross-org & role), incoming message validation & rate/size limits', async () => {
  const tPubA = await getWsTicket(publicAToken);
  const tPubB = await getWsTicket(publicBToken);
  const tOrgB = await getWsTicket(orgBUserToken);
  const tClinA = await getWsTicket(hospClinAToken);

  const [cPubA, cPubB, cOrgB, cClinA] = await Promise.all([
    connectWs(`/ws?ticket=${encodeURIComponent(tPubA.data.ticket as string)}`, 'https://app.rescuenet.test'),
    connectWs(`/ws?ticket=${encodeURIComponent(tPubB.data.ticket as string)}`, 'https://app.rescuenet.test'),
    connectWs(`/ws?ticket=${encodeURIComponent(tOrgB.data.ticket as string)}`, 'https://app.rescuenet.test'),
    connectWs(`/ws?ticket=${encodeURIComponent(tClinA.data.ticket as string)}`, 'https://app.rescuenet.test'),
  ]);

  const received = { pubA: [] as string[], pubB: [] as string[], orgB: [] as string[], clinA: [] as string[] };
  cPubA.ws!.on('message', (d) => received.pubA.push(JSON.parse(d.toString()).type));
  cPubB.ws!.on('message', (d) => received.pubB.push(JSON.parse(d.toString()).type));
  cOrgB.ws!.on('message', (d) => received.orgB.push(JSON.parse(d.toString()).type));
  cClinA.ws!.on('message', (d) => received.clinA.push(JSON.parse(d.toString()).type));

  // Wait for initial ws:connected
  await new Promise((r) => setTimeout(r, 80));

  // Broadcast INC_A1 (owned by Public A, assigned to HOSP_A), HOSP_B update, and SMS ack
  broadcastFn(ORG_A, 'incident:updated', { incident_id: INC_A1 });
  broadcastFn(ORG_A, 'hospital:updated', { hospital_id: HOSP_B });
  broadcastFn(ORG_A, 'sms:acknowledged', { notification_id: 'SMS-1' });

  await new Promise((r) => setTimeout(r, 80));

  // Public A receives INC_A1, NOT hospital:updated or sms:acknowledged
  assert.ok(received.pubA.includes('incident:updated'));
  assert.equal(received.pubA.includes('hospital:updated'), false);
  assert.equal(received.pubA.includes('sms:acknowledged'), false);

  // Public B (same org, not owner of INC_A1) does NOT receive INC_A1 or hospital/sms events
  assert.equal(received.pubB.includes('incident:updated'), false);
  assert.equal(received.pubB.includes('hospital:updated'), false);

  // Org B user does NOT receive any ORG_A events
  assert.equal(received.orgB.includes('incident:updated'), false);

  // Clinician A (HOSP_A) receives INC_A1, NOT HOSP_B update or sms:acknowledged
  assert.ok(received.clinA.includes('incident:updated'));
  assert.equal(received.clinA.includes('hospital:updated'), false);
  assert.equal(received.clinA.includes('sms:acknowledged'), false);

  // 12. Incoming unauthorized state-changing message is rejected
  const errPromise = new Promise<string>((resolve) => {
    cPubA.ws!.once('message', (d) => resolve(JSON.parse(d.toString()).type));
  });
  cPubA.ws!.send(JSON.stringify({ type: 'incident:delete', incident_id: INC_A1 }));
  assert.equal(await errPromise, 'ws:error');

  // 13a. Rate limit: >20 messages in 10s closes socket with 4008
  const rateClose = waitForWsClose(cPubA.ws!);
  for (let i = 0; i < 22; i += 1) {
    cPubA.ws!.send(JSON.stringify({ type: 'ping' }));
  }
  assert.equal(await rateClose, 4008);

  // 13b. Oversized payload (>4096 bytes) is rejected by ws maxPayload
  const sizeClose = waitForWsClose(cPubB.ws!);
  cPubB.ws!.send(JSON.stringify({ type: 'ping', pad: 'x'.repeat(5000) }));
  await sizeClose;

  cOrgB.ws!.close();
  cClinA.ws!.close();
});

test('Crypto 14-22: AES-256-GCM encryption, auth tags, AAD, nonces, key hygiene, migration & RescueMesh', async () => {
  const { encryptField, decryptField, DecryptionError, deriveOrgMeshKey } = await import('../server/crypto.ts');

  // 14. Valid AES-256-GCM round-trip
  const aad = 'medical_profiles|USR-1|allergies';
  const enc1 = encryptField('Penicillin', aad);
  const enc2 = encryptField('Penicillin', aad);
  assert.ok(enc1.startsWith('enc:v1:v1:'));
  // 17. Fresh random nonce per encryption -> distinct ciphertexts
  assert.notEqual(enc1, enc2);
  assert.equal(decryptField(enc1, aad), 'Penicillin');

  // 15. Modified ciphertext is rejected
  const parts = enc1.split(':');
  const tamperedCipher = Buffer.from(parts[5], 'base64');
  tamperedCipher[0] ^= 0xff;
  parts[5] = tamperedCipher.toString('base64');
  assert.throws(() => decryptField(parts.join(':'), aad), DecryptionError);

  // 16. Incorrect authentication tag is rejected
  const tagParts = enc1.split(':');
  const badTag = Buffer.from(tagParts[4], 'base64');
  badTag[0] ^= 0xff;
  tagParts[4] = badTag.toString('base64');
  assert.throws(() => decryptField(tagParts.join(':'), aad), DecryptionError);

  // 18. Tampered AAD (different org/record) is rejected
  assert.throws(() => decryptField(enc1, 'medical_profiles|USR-OTHER|allergies'), DecryptionError);

  // 19. Unknown encryption version is rejected safely
  const badVer = enc1.replace('enc:v1:v1:', 'enc:v99:v1:');
  assert.throws(() => decryptField(badVer, aad), DecryptionError);

  // 21. Backward-compatible migration: legacy plaintext rows remain readable
  assert.equal(decryptField('Legacy Plaintext Allergy', aad), 'Legacy Plaintext Allergy');

  // 20. Health & profile APIs do not expose master keys or Gemini API key
  const health = await api('/api/health');
  assert.equal(health.status, 200);
  const healthStr = JSON.stringify(health.data);
  assert.equal(healthStr.includes(TEST_DATA_KEY_HEX), false);
  assert.equal(health.data.gemini_configured, undefined);

  // Encrypted at rest in SQLite for medical_profiles
  const putMed = await api('/api/profile/medical', {
    method: 'PUT',
    token: publicAToken,
    body: { blood_group: 'O+', allergies: 'Peanuts', phone: '+91-98888-77777' },
  });
  assert.equal(putMed.status, 200);
  const rawMedRow = dbRef.prepare('SELECT allergies, phone FROM medical_profiles WHERE user_id = ?').get(publicAId) as {
    allergies: string;
    phone: string;
  };
  assert.ok(rawMedRow.allergies.startsWith('enc:v1:'));
  assert.ok(rawMedRow.phone.startsWith('enc:v1:'));

  const getMed = await api('/api/profile/medical', { token: publicAToken });
  assert.equal(getMed.status, 200);
  assert.equal((getMed.data.profile as { allergies: string }).allergies, 'Peanuts');

  // 22. RescueMesh offline queue -> authenticated AES-256-GCM relay & server-side verification
  const keyRes = await api('/api/rescue-mesh/session-key', { token: publicAToken });
  assert.equal(keyRes.status, 200);
  assert.equal(keyRes.data.key_id, 'org-mesh-v1');
  const keyBuf = Buffer.from(keyRes.data.key_b64 as string, 'base64');
  assert.deepEqual(keyBuf, deriveOrgMeshKey(ORG_A, 'v1'));

  const packetId = 'PKT-P3-VALID-1';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  cipher.setAAD(Buffer.from(`${packetId}|${ORG_A}`, 'utf8'));
  const ct = Buffer.concat([cipher.update(JSON.stringify({ incident_id: 'MESH-P3-1', notes: 'Offline SOS' }), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const combinedB64 = Buffer.concat([ct, tag]).toString('base64');

  // Tampered packet_id (AAD mismatch) must be rejected
  const tamperedAadRelay = await api('/api/rescue-mesh/relay', {
    method: 'POST',
    token: publicAToken,
    body: {
      packet_id: 'PKT-P3-TAMPERED',
      incident_id: 'MESH-P3-1',
      sender_device_id: 'DEV-1',
      created_at: new Date().toISOString(),
      latitude: 12.97,
      longitude: 77.59,
      severity: 'CRITICAL',
      classification: 'OFFLINE_SOS',
      hop_count: 1,
      ttl: 5,
      transport_mode: 'LOCAL_AES_QUEUE',
      is_simulation: true,
      encryption_metadata: { algorithm: 'AES-256-GCM', version: 'v1', nonce_b64: iv.toString('base64'), key_id: 'org-mesh-v1' },
      ciphertext_b64: combinedB64,
    },
  });
  assert.equal(tamperedAadRelay.status, 400);

  // Valid offline packet relay succeeds and stores server-encrypted envelope at rest
  const validRelay = await api('/api/rescue-mesh/relay', {
    method: 'POST',
    token: publicAToken,
    body: {
      packet_id: packetId,
      incident_id: 'MESH-P3-1',
      sender_device_id: 'DEV-1',
      created_at: new Date().toISOString(),
      latitude: 12.97,
      longitude: 77.59,
      severity: 'CRITICAL',
      classification: 'OFFLINE_SOS',
      hop_count: 1,
      ttl: 5,
      transport_mode: 'LOCAL_AES_QUEUE',
      is_simulation: true,
      encryption_metadata: { algorithm: 'AES-256-GCM', version: 'v1', nonce_b64: iv.toString('base64'), key_id: 'org-mesh-v1' },
      ciphertext_b64: combinedB64,
    },
  });
  assert.equal(validRelay.status, 200);
  const storedPkt = dbRef.prepare('SELECT ciphertext_b64 FROM rescue_mesh_packets WHERE packet_id = ?').get(packetId) as {
    ciphertext_b64: string;
  };
  assert.ok(storedPkt.ciphertext_b64.startsWith('enc:v1:'));
});
