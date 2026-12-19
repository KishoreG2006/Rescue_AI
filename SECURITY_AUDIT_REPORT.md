# RescueNet AI — Read-Only Defensive Security Audit Report

**Audit Date:** 2026-12-18  
**Scope:** Local repository (`c:\Users\Kishore G\Rescue_AI`) — static code and configuration review only. No external systems were tested, no emergency alerts/SMS/dispatches were triggered, and no application source files were modified.  
**Methodology:** Defensive code audit guided by installed Claude-BugHunter skills (`hunt-auth-bypass`, `hunt-brute-force`, `hunt-ato`, `hunt-jwt-crypto`, `hunt-api-misconfig`, `hunt-idor`, `hunt-sqli`, `hunt-websocket`, `hunt-business-logic`, `hunt-llm-ai`, `triage-validation`).

---

## Executive Summary

| Area | Status / Highest Severity | Key Summary |
| :--- | :--- | :--- |
| 1. Authentication & Password Security | **Critical** | Unauthenticated self-registration allows joining any existing organization as `HOSPITAL_CLINICIAN` or `AMBULANCE_DRIVER`; minor login hardening gaps. |
| 2. JWT Validation & Expiration | **High** | Ephemeral `JWT_SECRET` fallback even in production; no token revocation/versioning. (`alg: none` and key confusion are mitigated.) |
| 3. RBAC & Privilege Escalation | **High** | `ORG_ADMIN` can lock/suspend/delete `SUPER_ADMIN` via status endpoint; incident and SMS endpoints lack permission checks. |
| 4. API Authorization & IDOR | **High** | Cross-hospital IDOR on respond/handover-ack; volunteer assignment IDOR; CrashSense event confirmation IDOR. |
| 5. SQLite SQL Injection | **Pass (Verified)** | All runtime queries use parameterized `?` placeholders via `node:sqlite`. |
| 6. WebSocket Auth & Authorization | **High** | Missing `Origin` check, JWT passed in URL query string, no DB `ACTIVE` user check on connect, org-wide unsegmented broadcasts. |
| 7. Multi-Tenant Data Isolation | **High** | Cross-tenant `packet_id` / `incident_id` collision and data leak in RescueMesh relay; unscoped `incidents` update in handover-ack. |
| 8. RescueMesh AES-256-GCM Encryption | **High** | Ephemeral key is discarded immediately in browser; server never decrypts/verifies ciphertext and reads sensitive fields in plaintext. |
| 9. Gemini API Key & Env Exposure | **Low (Mostly Pass)** | `GEMINI_API_KEY` is strictly server-side and `.env*` is gitignored; `/api/health` exposes config booleans unauthenticated. |

---

## 1. Authentication and Password Security

### [Critical] Unauthenticated Self-Registration into Arbitrary Organizations with Privileged Roles
- **Affected File & Lines:** `server.ts:361-571` (`POST /api/auth/register`), `server.ts:262-276` (`GET /api/auth/bootstrap-status`)
- **Evidence:**
  - `GET /api/auth/bootstrap-status` (`server.ts:267-275`) publicly returns all rows from `organizations` (including `organization_id`).
  - `POST /api/auth/register` (`server.ts:402-448`) accepts an arbitrary `organization_id` and `role` from `allowedSelfRoles = ['PUBLIC_USER', 'VOLUNTEER', 'AMBULANCE_DRIVER', 'HOSPITAL_CLINICIAN']` (`server.ts:403`) without any invite token, email verification, or admin approval.
  - When `AMBULANCE_DRIVER` or `HOSPITAL_CLINICIAN` is selected (`server.ts:465-505`), the server automatically provisions a new ambulance or hospital record inside the target organization and issues a valid JWT.
- **Possible Security Impact:** Any unauthenticated attacker can enumerate all tenant `organization_id`s, self-register as a `HOSPITAL_CLINICIAN` or `AMBULANCE_DRIVER` inside any target organization, access victim medical profiles and incident data, and inject fake hospitals/ambulances into live dispatch workflows.
- **Recommended Fix:** Restrict public self-registration (`POST /api/auth/register`) to `PUBLIC_USER` (and optionally `VOLUNTEER` with pending verification), require an organization invite code or admin approval (`ORG_ADMIN` / `SUPER_ADMIN` via `POST /api/admin/users`) for `AMBULANCE_DRIVER` and `HOSPITAL_CLINICIAN`, and avoid exposing full organization lists on unauthenticated endpoints.

### [Medium] Login Rate-Limiter Bypass, Non-Constant-Time Admin Override, and Status Enumeration
- **Affected File & Lines:** `server.ts:55-74`, `server.ts:580-614` (`POST /api/auth/login`)
- **Evidence:**
  - Rate limiting (`server.ts:580-585`) is keyed on `${req.ip || 'local'}:${cleanEmail}` in an unbounded in-memory `Map` (`loginAttempts`), allowing credential stuffing across multiple emails or IP rotation (and lacking `trust proxy` configuration if deployed behind a reverse proxy).
  - `RESCUENET_ADMIN_PASSCODE` (`server.ts:591-596`) uses `password === envPass` (non-constant-time comparison) for `SUPER_ADMIN` login, bypassing `password_hash`.
  - `server.ts:611-614` returns `403 { error: "Account is <STATUS>." }` when a non-`ACTIVE` user supplies the correct password, whereas an incorrect password returns `401`, enabling account status enumeration.
- **Possible Security Impact:** Brute-force/credential-stuffing resilience is weakened, and account states (`LOCKED`, `SUSPENDED`, `DELETED`) can be enumerated.
- **Recommended Fix:** Rate-limit by both IP and account independently with bounded/TTL storage; use `crypto.timingSafeEqual` (over hashed values) if retaining an emergency passcode override; return a generic `401`/`403` message without leaking account state.

*(Positive control noted: Password hashing in `server/db.ts:187-201` uses `crypto.scryptSync` with a 16-byte random salt and `crypto.timingSafeEqual`.)*

---

## 2. JWT Validation and Expiration

### [High] Ephemeral `JWT_SECRET` Fallback in Production
- **Affected File & Lines:** `server/db.ts:17-18`
- **Evidence:**
  ```ts
  const JWT_SECRET =
    (process.env.RESCUENET_JWT_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');
  ```
  Even when `IS_PRODUCTION` (`RESCUENET_ENV=production`) is `true`, missing `RESCUENET_JWT_SECRET` silently falls back to a random per-process secret rather than failing closed.
- **Possible Security Impact:** In production, any server restart invalidates all active responder/clinician/admin sessions during an emergency; in multi-instance deployments, tokens signed by one instance fail verification on another.
- **Recommended Fix:** Fail startup (`throw new Error(...)`) when `IS_PRODUCTION` is `true` and `RESCUENET_JWT_SECRET` is unset or shorter than 32 bytes.

### [Medium] No JWT Revocation or Token Versioning
- **Affected File & Lines:** `server/db.ts:214-248` (`signToken`, `verifyToken`)
- **Evidence:** Tokens carry `exp` (default `3600` seconds) but no `jti` or `token_version` claim, and there is no server-side revocation list or logout invalidation.
- **Possible Security Impact:** Compromised tokens remain valid for up to 1 hour even after an admin changes a user's role or status (and indefinitely on already-open WebSocket connections).
- **Recommended Fix:** Add a `token_version` column to `users` (incremented on password reset, role change, or deactivation), include it in `JwtPayload`, and verify it in `requireAuth` and WebSocket authentication.

*(Positive control noted: `verifyToken` in `server/db.ts:226-248` hardcodes HMAC-SHA256 verification and `crypto.timingSafeEqual` without trusting the JWT `alg` header, preventing `alg: none` and RS256→HS256 key-confusion attacks.)*

---

## 3. RBAC and Privilege Escalation

### [High] `ORG_ADMIN` Can Suspend, Lock, or Soft-Delete `SUPER_ADMIN` Accounts
- **Affected File & Lines:** `server.ts:2604-2631` (`PATCH /api/admin/users/:userId/status`), `server/db.ts:72`
- **Evidence:**
  - `ORG_ADMIN` is granted `admin:users_manage` (`server/db.ts:72`).
  - `DELETE /api/admin/users/:userId` (`server.ts:2650-2653`) explicitly blocks non-`SUPER_ADMIN` actors from deleting a `SUPER_ADMIN`.
  - However, `PATCH /api/admin/users/:userId/status` (`server.ts:2604-2631`) only checks `assertOrgAccess` and does **not** check `String(target.role) === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN'`, nor does it validate `nextStatus` against an allowlist (`ACTIVE`, `SUSPENDED`, `LOCKED`, `DELETED`).
- **Possible Security Impact:** An `ORG_ADMIN` in the same organization as a `SUPER_ADMIN` (e.g., `ORG-MAIN`, where `bootstrap-admin` places the initial `SUPER_ADMIN` at `server.ts:318`) can lock or soft-delete the platform `SUPER_ADMIN`, causing administrative denial of service.
- **Recommended Fix:** Add the `SUPER_ADMIN` protection check to `PATCH /api/admin/users/:userId/status` (matching `DELETE /api/admin/users/:userId`) and validate `nextStatus` against `['ACTIVE', 'SUSPENDED', 'LOCKED', 'DELETED']`.

### [High] Missing Permission Checks on Incident & SMS Endpoints
- **Affected File & Lines:** `server.ts:969-997` (`GET /api/incidents`, `GET /api/incidents/:incidentId`), `server.ts:1030-1050` (`GET /api/sms-notifications`)
- **Evidence:**
  - `GET /api/incidents`, `GET /api/incidents/:incidentId`, and `GET /api/sms-notifications` call `requireAuth()` with **no permission argument**.
  - Per `ROLE_PERMISSION_MATRIX` (`server/db.ts:148-184`), `PUBLIC_USER`, `VOLUNTEER`, and `HOSPITAL_BED_MANAGER` do **not** have `incident:read`, and none of them have `admin:monitoring`.
  - `formatIncidentRow` (`server.ts:158-166`) embeds `getVictimSnapshot(victimUserId)` (full medical profile, blood group, allergies, medications, and emergency contacts).
- **Possible Security Impact:** Any authenticated `PUBLIC_USER`, `VOLUNTEER`, or `HOSPITAL_BED_MANAGER` in an organization can read all incidents, victim medical PII, and all outbound SMS notification logs (including recipient phone numbers) across their entire organization.
- **Recommended Fix:** Enforce `requireAuth('incident:read')` (or scope `PUBLIC_USER` to `victim_user_id = user.user_id`) on `GET /api/incidents` and `GET /api/incidents/:incidentId`, and restrict `GET /api/sms-notifications` to `requireAuth('admin:monitoring')` (or `DISPATCHER`/`ORG_ADMIN`/`SUPER_ADMIN`).

---

## 4. API Authorization and IDOR

### [High] Cross-Hospital IDOR on Patient Response and Handover Acknowledgment
- **Affected File & Lines:** `server.ts:2315-2329` (`POST /api/hospitals/:hospitalId/incidents/:incidentId/respond`), `server.ts:2401-2409` (`POST /api/hospitals/:hospitalId/incidents/:incidentId/handover-ack`)
- **Evidence:**
  - `PATCH /api/hospitals/:hospitalId/capacity` (`server.ts:2184`) and `GET /api/hospitals/:hospitalId/incoming` (`server.ts:2264`) enforce `if (user.hospital_id && user.hospital_id !== req.params.hospitalId && user.role !== 'SUPER_ADMIN')`.
  - Neither `respond` nor `handover-ack` performs this `user.hospital_id` check.
- **Possible Security Impact:** Any `HOSPITAL_CLINICIAN` or `HOSPITAL_BED_MANAGER` belonging to Hospital A can accept, reject (forcing patient rerouting), or mark as resolved/acknowledged an incoming emergency case assigned to Hospital B within the same organization.
- **Recommended Fix:** Enforce `user.hospital_id === hospitalId` (unless `SUPER_ADMIN` or `ORG_ADMIN` if intended) on both endpoints, and verify the `hospital_incident_responses` record exists before updating `incidents`.

### [High] Volunteer Assignment IDOR
- **Affected File & Lines:** `server.ts:1350-1362` (`POST /api/volunteers/assignments/:assignmentId/respond`)
- **Evidence:** The handler verifies `assertOrgAccess(user, String(row.organization_id), 'volunteer_assignment')`, but never verifies that `row.volunteer_id` belongs to `user.user_id` / `user.volunteer_id`.
- **Possible Security Impact:** Any `VOLUNTEER` in the organization can accept, reject, or mark complete another volunteer's dispatch assignment.
- **Recommended Fix:** Verify ownership (`row.volunteer_id === user.volunteer_id` or `volunteers.user_id === user.user_id`) unless the actor is `SUPER_ADMIN` or `DISPATCHER`.

### [Medium] CrashSense Event Confirmation/Dismissal IDOR
- **Affected File & Lines:** `server.ts:828-867` (`POST /api/crash-sense/events/:eventId/confirm`)
- **Evidence:** The handler checks `assertOrgAccess(user, String(eventRow.organization_id), 'crash_sense_event')`, but never checks `String(eventRow.user_id) === user.user_id`.
- **Possible Security Impact:** Any `PUBLIC_USER` in the same organization can `DISMISS` (suppressing an active emergency countdown) or `CONFIRM` another user's pending CrashSense event.
- **Recommended Fix:** Require `String(eventRow.user_id) === user.user_id` (or `DISPATCHER`/`SUPER_ADMIN` role) before allowing confirmation or dismissal.

---

## 5. SQLite SQL Injection

### [Pass — Verified] Parameterized Queries Used Consistently
- **Affected Files:** `server.ts`, `server/db.ts`, `server/engines.ts`
- **Evidence:** A repository-wide search for `db.prepare(` and `db.exec(` with template interpolation (`${...}`) found only `server/db.ts:251` (`PRAGMA table_info(${table})`) and `server/db.ts:253` (`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`), both inside the internal `ensureColumn` schema helper called with hardcoded strings in `initDatabase()`. All user-controlled inputs use `?` parameterized bindings.
- **Possible Security Impact:** None observed for SQL injection.
- **Recommended Fix:** No SQLi fix required; continue using `?` bindings and ensure `rescuenet_runtime.db*` has restrictive OS file permissions in production.

---

## 6. WebSocket Authentication and Authorization

### [High] Missing `Origin` Validation, Token in Query String, Stale User State, and Unsegmented Broadcasts
- **Affected File & Lines:** `server.ts:184-234`, `src/App.tsx:249`
- **Evidence:**
  1. **No `Origin` check:** `server.on('upgrade', ...)` (`server.ts:184-197`) upgrades any `/ws` request without validating the `Origin` header.
  2. **Bearer JWT in URL:** `src/App.tsx:249` connects to `/ws?token=...` and `server.ts:202` reads `url.searchParams.get('token')`.
  3. **No DB status check:** `wss.on('connection', ...)` (`server.ts:203-212`) calls `verifyToken(token)` but never checks `users.status === 'ACTIVE'` in SQLite.
  4. **Unsegmented org broadcasts:** `broadcastOrgEvent` (`server.ts:220-234`) sends every organization event (`incident:updated`, `orchestration:updated`, `sms:acknowledged`, `first_aid:reported`) to all connected clients in that `organizationId`, regardless of `meta.role`.
- **Possible Security Impact:** JWTs may leak via server/proxy/browser logs; suspended or deleted users can still connect via WebSocket until token expiry; low-privilege roles (`PUBLIC_USER`, `VOLUNTEER`) receive real-time notifications for all incidents in the organization.
- **Recommended Fix:** Validate `req.headers.origin` against an explicit allowlist on `upgrade`; pass auth via `Sec-WebSocket-Protocol` or a short-lived single-use WS ticket instead of URL query strings; re-query `users` on connection to confirm `status === 'ACTIVE'`; and filter `broadcastOrgEvent` by role/resource permissions.

---

## 7. Multi-Tenant Data Isolation

### [High] Cross-Tenant RescueMesh Packet & Incident ID Collision
- **Affected File & Lines:** `server.ts:1117-1132`, `server.ts:1167-1187` (`POST /api/rescue-mesh/relay`)
- **Evidence:**
  - `SELECT * FROM rescue_mesh_packets WHERE packet_id = ?` (`server.ts:1118`) is not scoped by `organization_id`. If Organization B submits a `packet_id` already relayed by Organization A, the server increments Organization A's `duplicate_count` and returns Organization A's stored packet (including `latitude`, `longitude`, `sender_device_id`, `relayed_by`, `ciphertext_b64`) to Organization B.
  - `SELECT 1 FROM incidents WHERE incident_id = ?` (`server.ts:1167`) is also unscoped by `organization_id`, allowing cross-tenant incident ID collisions to attach Organization B's orchestration to Organization A's `incident_id`.
- **Possible Security Impact:** Cross-tenant information disclosure (location and device metadata) and cross-tenant data integrity corruption.
- **Recommended Fix:** Scope `rescue_mesh_packets` and `incidents` lookups by `organization_id` (or use composite/server-generated IDs).

### [Medium] Unscoped `incidents` Update in Handover Acknowledgment
- **Affected File & Lines:** `server.ts:2416` (`POST /api/hospitals/:hospitalId/incidents/:incidentId/handover-ack`)
- **Evidence:** `UPDATE incidents SET status = 'RESOLVED', updated_at = ? WHERE incident_id = ?` updates `incidents` without `AND organization_id = ?`.
- **Possible Security Impact:** Defense-in-depth gap if an `incidentId` from another tenant is supplied.
- **Recommended Fix:** Add `AND organization_id = ?` (`String(hosp.organization_id)`) to the `UPDATE incidents` query and verify a matching `hospital_incident_responses` row was updated (`changes > 0`).

### [Low] Global `NULL`-Org Security Events Exposed to `ORG_ADMIN`
- **Affected File & Lines:** `server.ts:2693-2695` (`GET /api/admin/security-events`)
- **Evidence:** Non-`SUPER_ADMIN` callers with `admin:security_read` receive `WHERE organization_id = ? OR organization_id IS NULL`, which includes global events (such as `INVALID_TOKEN` and `RATE_LIMIT_EXCEEDED` containing `email` addresses from failed logins across any tenant).
- **Possible Security Impact:** Minor cross-tenant metadata/email leakage to `ORG_ADMIN`s.
- **Recommended Fix:** Restrict `organization_id IS NULL` security events to `SUPER_ADMIN` only.

---

## 8. RescueMesh AES-256-GCM Encryption

### [High] Non-Functional Ephemeral Key Encryption & Unverified Ciphertext
- **Affected File & Lines:** `src/lib/rescueMeshCrypto.ts:35-52`, `server.ts:1083-1187`
- **Evidence:**
  - In `src/lib/rescueMeshCrypto.ts:39-51`, `encryptRescueMeshPayload` generates a fresh random 256-bit key (`crypto.getRandomValues(new Uint8Array(32))`), imports it with `extractable: false`, encrypts the payload with `AES-GCM`, and discards the key—never wrapping, storing, or transmitting it.
  - On the server (`server.ts:1112-1163`), `POST /api/rescue-mesh/relay` only checks that `encryption_metadata.algorithm === 'AES-256-GCM'` and that `nonce_b64` and `ciphertext_b64` are non-empty strings. It never decrypts or verifies the GCM authentication tag, and it reads all sensitive emergency fields (`latitude`, `longitude`, `severity`, `classification`, `sender_device_id`, `incident_id`) in plaintext from the JSON body.
- **Possible Security Impact:** `ciphertext_b64` is permanently undecryptable by any responder or server, while sensitive SOS coordinates and device identifiers remain unencrypted in transit (within TLS) and at rest in SQLite. Any authenticated user can also submit arbitrary/forged `ciphertext_b64` strings to trigger emergency orchestration.
- **Recommended Fix:** Implement real end-to-end or transport-envelope key management (e.g., ECDH / RSA-OAEP key wrapping of the per-packet AES-256-GCM key to an organization public key), encrypt sensitive payload fields inside the ciphertext, and verify/decrypt or validate authenticators server-side as appropriate.

---

## 9. Gemini API Key and Environment Variable Exposure

### [Low / Mostly Pass] Server-Side Key Isolation Verified; Minor Unauthenticated Health Metadata
- **Affected File & Lines:** `server/ai.ts:20-27`, `server.ts:245-260`, `vite.config.ts`, `.gitignore:7-8`, `src/components/RouteMapPanel.tsx:27`
- **Evidence:**
  - `GEMINI_API_KEY` is only accessed server-side in `server/ai.ts:21` and `server.ts:253`, and is never exposed in `vite.config.ts` or `src/`. `.env*` (except `.env.example`) is ignored in `.gitignore:7-8`, and no `.env` file is present in the repository.
  - `VITE_GOOGLE_MAPS_API_KEY` (`src/components/RouteMapPanel.tsx:27`) is exposed to the client bundle as expected for the browser Google Maps JS SDK.
  - `GET /api/health` (`server.ts:245-260`) is unauthenticated and returns `environment`, `ws_clients`, `gemini_configured`, `google_maps_configured`, and `sms_webhook_configured`.
- **Possible Security Impact:** No secret exposure found. `/api/health` provides minor reconnaissance metadata about configured integrations and active WebSocket count.
- **Recommended Fix:** Keep `GEMINI_API_KEY` and `RESCUENET_JWT_SECRET` strictly server-side; restrict `VITE_GOOGLE_MAPS_API_KEY` by HTTP referrer in Google Cloud Console; optionally move detailed integration flags out of unauthenticated `/api/health`.
