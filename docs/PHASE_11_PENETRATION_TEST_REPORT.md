# RescueNet AI — Phase 11 Penetration Test Report

**Environment:** Isolated local test server + temporary SQLite databases (`os.tmpdir()`). No live infrastructure, SMS gateways, or emergency services were targeted.

| Finding ID | Severity | Component | Reproduction & Evidence | Fix & Retest Result | Residual Risk |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **P11-F01** | **High** | `ambulance_driver/android/.../AndroidManifest.xml` | `android:usesCleartextTraffic="true"` was hardcoded for all builds including release. | Parameterized `${usesCleartextTraffic}` (`true` in debug, `false` in release) in `build.gradle.kts`. Retested with `flutter analyze` & `flutter test` (6/6 passed). | Release keystore signing still uses debug key (`signingConfig = debug`). |
| **P11-F02** | **Medium** | `server/db.ts`, `server.ts` | JWT lacked `iss`/`aud` claims and `token_version` (`tv`); `/api/auth/logout` did not exist to revoke REST JWTs immediately. | Added `JWT_ISSUER`/`JWT_AUDIENCE`, `users.token_version`, `POST /api/auth/logout`, and revocation on status change. Retested in `Pentest 1` (`tests/pentest-and-leakage.test.ts`): old JWT returns `401` and active WS closes with `4003`. | Process-local `loginAttempts` and `wsClients` require sticky sessions or Redis for multi-instance scaling. |
| **P11-F03** | **Low** | `server.ts` | Malformed JSON bodies triggered Express `SyntaxError` returning HTTP `500` instead of `400`. | Added `SyntaxError && 'body' in err` guard in centralized error handler returning `400`. Retested in `Pentest 2`: returns `400` without `SyntaxError` or path disclosure. | None. |
| **P11-PT-01** | **Pass** | JWT `alg:none` & signature | Forged `alg:none` token with `role: SUPER_ADMIN` sent to `/api/admin/users`. | Rejected with `401` (`Pentest 1`). | None. |
| **P11-PT-02** | **Pass** | SQL Injection & Path Traversal | `' OR '1'='1`, `DROP TABLE`, `UNION SELECT`, and `..%2Fserver.ts` sent to `/api/incidents/:id`. | Safely handled via parameterized `?` queries (`404`/`400`), zero SQLite errors leaked (`Pentest 2`). | None. |
