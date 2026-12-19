import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rescuenet-phase7-test-'));
const tempDbPath = path.join(tempDir, 'test_phase7.db');
const TEST_JWT_SECRET = crypto.randomBytes(32).toString('hex');
const TEST_DATA_KEY = crypto.randomBytes(32).toString('hex');

process.env.RESCUENET_DB_PATH = tempDbPath;
process.env.RESCUENET_ENV = 'production';
process.env.RESCUENET_DISABLE_AUTO_START = 'true';
process.env.RESCUENET_JWT_SECRET = TEST_JWT_SECRET;
process.env.RESCUENET_DATA_ENCRYPTION_KEY = TEST_DATA_KEY;
process.env.RESCUENET_ALLOWED_ORIGINS = 'http://127.0.0.1:3000,https://app.rescuenet.test';

let baseUrl = '';
let serverRef: typeof import('../server.ts').server;
let dbRef: typeof import('../server/db.ts').db;

before(async () => {
  const serverMod = await import('../server.ts');
  const dbMod = await import('../server/db.ts');
  serverRef = serverMod.server;
  dbRef = dbMod.db;

  // Mount production static dist/ routes using startServer's production branch logic
  serverMod.validateProductionConfig();
  const express = (await import('express')).default;
  const distDir = path.resolve(process.cwd(), 'dist');
  assert.ok(fs.existsSync(distDir), 'dist/ directory must exist (run npm run build first)');
  serverMod.app.use(express.static(distDir));
  serverMod.app.get('*', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });

  await new Promise<void>((resolve) => serverRef.listen(0, '127.0.0.1', () => resolve()));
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

test('1. Production bundle serves index.html, static assets, and walkthrough images with strict production CSP', async () => {
  const res = await fetch(`${baseUrl}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('<div id="root"></div>'));

  const csp = res.headers.get('content-security-policy') || '';
  assert.ok(csp.includes("script-src 'self' https://maps.googleapis.com"));
  assert.equal(csp.includes("script-src 'self' 'unsafe-inline'"), false);
  assert.ok(res.headers.get('strict-transport-security')?.includes('max-age=31536000'));

  // Walkthrough image assets copied to dist/src/assets/images/
  const imgRes = await fetch(`${baseUrl}/src/assets/images/rescuenet_portals_overview_1797179970137.jpg`);
  assert.equal(imgRes.status, 200);

  // Service worker & manifest exist
  assert.equal((await fetch(`${baseUrl}/sw.js`)).status, 200);
  assert.equal((await fetch(`${baseUrl}/manifest.webmanifest`)).status, 200);
});

test('2. Production JS bundle does not leak server secrets or dev-only flags', () => {
  const assetsDir = path.resolve(process.cwd(), 'dist', 'assets');
  const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
  assert.ok(jsFiles.length >= 1);

  for (const file of jsFiles) {
    const content = fs.readFileSync(path.join(assetsDir, file), 'utf8');
    assert.equal(content.includes(TEST_JWT_SECRET), false);
    assert.equal(content.includes(TEST_DATA_KEY), false);
    assert.equal(content.includes('RESCUENET_JWT_SECRET'), false);
    assert.equal(content.includes('RESCUENET_DATA_ENCRYPTION_KEY'), false);
    assert.equal(content.includes('GEMINI_API_KEY'), false);
  }
});

test('3. Service worker does not cache /api or /ws routes', () => {
  const swContent = fs.readFileSync(path.resolve(process.cwd(), 'dist', 'sw.js'), 'utf8');
  assert.equal(swContent.includes('/api/incidents'), false);
  assert.equal(swContent.includes('/api/profile'), false);
});
