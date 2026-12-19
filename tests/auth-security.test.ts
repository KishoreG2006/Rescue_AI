import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rescuenet-auth-test-'));
const tempDbPath = path.join(tempDir, 'test_auth.db');

process.env.RESCUENET_DB_PATH = tempDbPath;
process.env.RESCUENET_ENV = 'development';
process.env.RESCUENET_DISABLE_AUTO_START = 'true';

let baseUrl = '';
let serverRef: typeof import('../server.ts').server;
let dbRef: typeof import('../server/db.ts').db;
let superAdminToken = '';
let primaryOrgId = '';
let secondOrgId = '';

async function api(
  pathname: string,
  options: { method?: string; body?: unknown; token?: string; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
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
    // Ignore close errors
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('1. Bootstrap compatibility & organization enumeration restriction', async () => {
  const beforeStatus = await api('/api/auth/bootstrap-status');
  assert.equal(beforeStatus.status, 200);
  assert.equal(beforeStatus.data.admin_password_claimed, false);
  assert.deepEqual(beforeStatus.data.organizations, []);

  // Legitimate first-time SUPER_ADMIN bootstrap
  const boot = await api('/api/auth/bootstrap-admin', {
    method: 'POST',
    body: {
      email: 'SuperAdmin@RescueNet.Local',
      password: 'StrongAdminPassword!1',
      display_name: 'Primary Super Admin',
      organization_name: 'Primary EMS',
      organization_region: 'Metro',
    },
  });
  assert.equal(boot.status, 200);
  assert.ok(typeof boot.data.access_token === 'string');
  superAdminToken = boot.data.access_token as string;
  const user = boot.data.user as { organization_id: string; role: string; email: string };
  assert.equal(user.role, 'SUPER_ADMIN');
  assert.equal(user.email, 'superadmin@rescuenet.local');
  primaryOrgId = user.organization_id;

  // Second bootstrap must fail
  const bootAgain = await api('/api/auth/bootstrap-admin', {
    method: 'POST',
    body: { password: 'AnotherPassword!1' },
  });
  assert.equal(bootAgain.status, 409);

  // Create a second organization as SUPER_ADMIN
  const org2 = await api('/api/admin/organizations', {
    method: 'POST',
    token: superAdminToken,
    body: { organization_id: 'ORG-BETA', name: 'Beta EMS', region: 'North' },
  });
  assert.equal(org2.status, 201);
  secondOrgId = 'ORG-BETA';

  // bootstrap-status must still NOT enumerate organizations
  const afterStatus = await api('/api/auth/bootstrap-status');
  assert.equal(afterStatus.status, 200);
  assert.equal(afterStatus.data.admin_password_claimed, true);
  assert.deepEqual(afterStatus.data.organizations, []);
});

test('2. Unauthenticated privileged registration & org creation are blocked', async () => {
  for (const role of ['AMBULANCE_DRIVER', 'HOSPITAL_CLINICIAN', 'DISPATCHER', 'ORG_ADMIN', 'SUPER_ADMIN']) {
    const res = await api('/api/auth/register', {
      method: 'POST',
      body: {
        email: `unauth-${role.toLowerCase()}@example.com`,
        display_name: 'Unauthorized User',
        password: 'ValidPassword123!',
        role,
      },
    });
    assert.equal(res.status, 403, `Expected 403 for unauthenticated role ${role}`);
  }

  // Unauthenticated organization creation after bootstrap must fail
  const newOrgAttempt = await api('/api/auth/register', {
    method: 'POST',
    body: {
      email: 'rogue-org@example.com',
      display_name: 'Rogue Org',
      password: 'ValidPassword123!',
      role: 'PUBLIC_USER',
      organization_name: 'Rogue Network',
    },
  });
  assert.equal(newOrgAttempt.status, 403);

  // Legitimate PUBLIC_USER and VOLUNTEER self-registration still works
  const pubRes = await api('/api/auth/register', {
    method: 'POST',
    body: {
      email: '  Citizen.One@Example.COM  ',
      display_name: 'Citizen One',
      password: 'ValidPassword123!',
      role: 'PUBLIC_USER',
      blood_group: 'O+',
    },
  });
  assert.equal(pubRes.status, 201);
  assert.equal((pubRes.data.user as { email: string; role: string }).email, 'citizen.one@example.com');
  assert.equal((pubRes.data.user as { role: string }).role, 'PUBLIC_USER');

  const volRes = await api('/api/auth/register', {
    method: 'POST',
    body: {
      email: 'volunteer.one@example.com',
      display_name: 'Volunteer One',
      password: 'ValidPassword123!',
      role: 'VOLUNTEER',
    },
  });
  assert.equal(volRes.status, 201);
  assert.equal((volRes.data.user as { role: string }).role, 'VOLUNTEER');
});

test('3. Invitation security: hashed storage, valid, expired, reused, mismatched & race-condition', async () => {
  // Issue a HOSPITAL_CLINICIAN invite for ORG-BETA
  const invRes = await api('/api/admin/invites', {
    method: 'POST',
    token: superAdminToken,
    body: { role: 'HOSPITAL_CLINICIAN', organization_id: secondOrgId, expires_in_hours: 1 },
  });
  assert.equal(invRes.status, 201);
  const rawToken = invRes.data.invite_token as string;
  const inviteId = invRes.data.invite_id as string;
  assert.ok(rawToken.length >= 32);

  // Ensure plaintext token is NOT stored in SQLite
  const dbInvite = dbRef
    .prepare('SELECT token_hash FROM registration_invites WHERE invite_id = ?')
    .get(inviteId) as { token_hash: string };
  assert.notEqual(dbInvite.token_hash, rawToken);
  assert.equal(dbInvite.token_hash.length, 64); // SHA-256 hex

  // Role mismatch must fail
  const wrongRole = await api('/api/auth/register', {
    method: 'POST',
    body: {
      email: 'wrong-role@example.com',
      display_name: 'Wrong Role',
      password: 'ValidPassword123!',
      role: 'AMBULANCE_DRIVER',
      invite_token: rawToken,
    },
  });
  assert.equal(wrongRole.status, 403);

  // Incorrect token must fail
  const badToken = await api('/api/auth/register', {
    method: 'POST',
    body: {
      email: 'bad-token@example.com',
      display_name: 'Bad Token',
      password: 'ValidPassword123!',
      role: 'HOSPITAL_CLINICIAN',
      invite_token: 'invalid-token-value',
    },
  });
  assert.equal(badToken.status, 403);

  // Valid redemption succeeds and binds to ORG-BETA
  const validReg = await api('/api/auth/register', {
    method: 'POST',
    body: {
      email: 'clinician.beta@example.com',
      display_name: 'Dr. Beta',
      password: 'ValidPassword123!',
      role: 'HOSPITAL_CLINICIAN',
      invite_token: rawToken,
      hospital_name: 'Beta Trauma Center',
    },
  });
  assert.equal(validReg.status, 201);
  assert.equal((validReg.data.user as { organization_id: string }).organization_id, secondOrgId);

  // Reuse must fail
  const reuseReg = await api('/api/auth/register', {
    method: 'POST',
    body: {
      email: 'clinician.reuse@example.com',
      display_name: 'Reuse Attempt',
      password: 'ValidPassword123!',
      role: 'HOSPITAL_CLINICIAN',
      invite_token: rawToken,
    },
  });
  assert.equal(reuseReg.status, 403);

  // Expired token must fail
  const expInv = await api('/api/admin/invites', {
    method: 'POST',
    token: superAdminToken,
    body: { role: 'AMBULANCE_DRIVER', organization_id: primaryOrgId, expires_in_hours: 1 },
  });
  assert.equal(expInv.status, 201);
  dbRef
    .prepare('UPDATE registration_invites SET expires_at = ? WHERE invite_id = ?')
    .run(new Date(Date.now() - 60_000).toISOString(), expInv.data.invite_id as string);

  const expReg = await api('/api/auth/register', {
    method: 'POST',
    body: {
      email: 'driver.expired@example.com',
      display_name: 'Expired Driver',
      password: 'ValidPassword123!',
      role: 'AMBULANCE_DRIVER',
      invite_token: expInv.data.invite_token,
    },
  });
  assert.equal(expReg.status, 403);

  // Race-condition test: two concurrent registrations with the same invite token
  const raceInv = await api('/api/admin/invites', {
    method: 'POST',
    token: superAdminToken,
    body: { role: 'AMBULANCE_DRIVER', organization_id: primaryOrgId, expires_in_hours: 1 },
  });
  assert.equal(raceInv.status, 201);
  const raceToken = raceInv.data.invite_token as string;

  const [r1, r2] = await Promise.all([
    api('/api/auth/register', {
      method: 'POST',
      body: {
        email: 'race.driver1@example.com',
        display_name: 'Race Driver 1',
        password: 'ValidPassword123!',
        role: 'AMBULANCE_DRIVER',
        invite_token: raceToken,
      },
    }),
    api('/api/auth/register', {
      method: 'POST',
      body: {
        email: 'race.driver2@example.com',
        display_name: 'Race Driver 2',
        password: 'ValidPassword123!',
        role: 'AMBULANCE_DRIVER',
        invite_token: raceToken,
      },
    }),
  ]);
  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, [201, 403]);
});

test('4. Organization isolation on invitations & registration', async () => {
  // Create an ORG_ADMIN in primaryOrgId
  const orgAdminRes = await api('/api/admin/users', {
    method: 'POST',
    token: superAdminToken,
    body: {
      email: 'orgadmin.main@example.com',
      display_name: 'Main Org Admin',
      password: 'AdminPassword123!',
      role: 'ORG_ADMIN',
      organization_id: primaryOrgId,
    },
  });
  assert.equal(orgAdminRes.status, 201);

  const loginRes = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'orgadmin.main@example.com', password: 'AdminPassword123!' },
  });
  assert.equal(loginRes.status, 200);
  const orgAdminToken = loginRes.data.access_token as string;

  // ORG_ADMIN of primaryOrgId cannot issue an invite for secondOrgId
  const crossOrgInvite = await api('/api/admin/invites', {
    method: 'POST',
    token: orgAdminToken,
    body: { role: 'AMBULANCE_DRIVER', organization_id: secondOrgId },
  });
  assert.equal(crossOrgInvite.status, 403);

  // Invite for secondOrgId cannot be redeemed with organization_id = primaryOrgId
  const invBeta = await api('/api/admin/invites', {
    method: 'POST',
    token: superAdminToken,
    body: { role: 'AMBULANCE_DRIVER', organization_id: secondOrgId },
  });
  const crossRedeem = await api('/api/auth/register', {
    method: 'POST',
    body: {
      email: 'cross.redeem@example.com',
      display_name: 'Cross Org',
      password: 'ValidPassword123!',
      role: 'AMBULANCE_DRIVER',
      organization_id: primaryOrgId,
      invite_token: invBeta.data.invite_token,
    },
  });
  assert.equal(crossRedeem.status, 403);

  // Uninvited PUBLIC_USER cannot specify another organization_id
  const crossPublic = await api('/api/auth/register', {
    method: 'POST',
    body: {
      email: 'cross.public@example.com',
      display_name: 'Cross Public',
      password: 'ValidPassword123!',
      role: 'PUBLIC_USER',
      organization_id: secondOrgId,
    },
  });
  assert.equal(crossPublic.status, 403);
});

test('5. Registration input validation', async () => {
  const invalidCases = [
    { email: 'not-an-email', display_name: 'Valid Name', password: 'ValidPassword123!' },
    { email: 'valid@example.com', display_name: 'A', password: 'ValidPassword123!' },
    { email: 'valid@example.com', display_name: 'Valid Name', password: 'short' },
    { email: 'valid@example.com', display_name: 'Valid Name', password: 'x'.repeat(129) },
    { email: 'valid@example.com', display_name: 'Valid Name', password: 'ValidPassword123!', blood_group: 'XYZ' },
    { email: 'valid@example.com', display_name: 'Valid Name', password: 'ValidPassword123!', latitude: 95 },
    { email: 'valid@example.com', display_name: 'Valid Name', password: 'ValidPassword123!', longitude: -200 },
  ];

  for (const body of invalidCases) {
    const res = await api('/api/auth/register', { method: 'POST', body });
    assert.equal(res.status, 400, `Expected 400 for invalid body: ${JSON.stringify(body)}`);
  }
});

test('6. Production JWT secret enforcement on startup', () => {
  const runProdCheck = (jwtSecret?: string) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      RESCUENET_ENV: 'production',
      RESCUENET_DB_PATH: tempDbPath,
    };
    if (jwtSecret === undefined) {
      delete env.RESCUENET_JWT_SECRET;
    } else {
      env.RESCUENET_JWT_SECRET = jwtSecret;
    }
    const tsxCli = path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs');
    assert.throws(() => {
      execFileSync(process.execPath, [tsxCli, '-e', "import './server/db.ts'"], {
        env,
        stdio: 'pipe',
      });
    });
  };

  runProdCheck(undefined);
  runProdCheck('short-secret');
  runProdCheck('change-me');
});

test('7. Login rate limiting, X-Forwarded-For ignore, reset on success & uniform inactive error', async () => {
  // Create a test user for rate-limit tests
  await api('/api/auth/register', {
    method: 'POST',
    body: {
      email: 'ratelimit.user@example.com',
      display_name: 'Rate Limit User',
      password: 'ValidPassword123!',
      role: 'PUBLIC_USER',
    },
  });

  // 5 failed attempts (varying X-Forwarded-For must NOT bypass)
  for (let i = 0; i < 5; i += 1) {
    const fail = await api('/api/auth/login', {
      method: 'POST',
      headers: { 'X-Forwarded-For': `203.0.113.${i + 10}` },
      body: { email: 'ratelimit.user@example.com', password: 'WrongPassword!' },
    });
    assert.equal(fail.status, 401);
  }

  // 6th attempt must be rate-limited (429)
  const blocked = await api('/api/auth/login', {
    method: 'POST',
    headers: { 'X-Forwarded-For': '203.0.113.99' },
    body: { email: 'ratelimit.user@example.com', password: 'ValidPassword123!' },
  });
  assert.equal(blocked.status, 429);

  // Separate user: 3 failures -> 1 success (resets counter) -> 3 more failures still allowed (not 429)
  await api('/api/auth/register', {
    method: 'POST',
    body: {
      email: 'reset.user@example.com',
      display_name: 'Reset User',
      password: 'ValidPassword123!',
      role: 'PUBLIC_USER',
    },
  });
  for (let i = 0; i < 3; i += 1) {
    const f = await api('/api/auth/login', {
      method: 'POST',
      body: { email: 'reset.user@example.com', password: 'WrongPassword!' },
    });
    assert.equal(f.status, 401);
  }
  const ok = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'RESET.USER@EXAMPLE.COM', password: 'ValidPassword123!' },
  });
  assert.equal(ok.status, 200);
  for (let i = 0; i < 3; i += 1) {
    const f = await api('/api/auth/login', {
      method: 'POST',
      body: { email: 'reset.user@example.com', password: 'WrongPassword!' },
    });
    assert.equal(f.status, 401);
  }

  // Locked account must return uniform 401 (no status enumeration)
  const lockedUser = dbRef
    .prepare("SELECT user_id FROM users WHERE email = 'reset.user@example.com'")
    .get() as { user_id: string };
  dbRef.prepare("UPDATE users SET status = 'LOCKED' WHERE user_id = ?").run(lockedUser.user_id);

  const lockedLogin = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'reset.user@example.com', password: 'ValidPassword123!' },
  });
  assert.equal(lockedLogin.status, 401);
  assert.equal(lockedLogin.data.error, 'Invalid email or password.');
});
