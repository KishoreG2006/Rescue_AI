# RescueNet AI — Phase 10 Cross-Platform Integration Validation Report

**Date:** 2026-12-19  
**Repositories & Branches Inspected:**
- `c:\Users\Kishore G\Rescue_AI` (Express backend + React PWA) — branch `security-testing`
- `C:\Users\Kishore G\Documents\RescueNetAI` (`flutter\rescuenetai` + `flutter\ambulance_driver`) — branch `main`

> **Prototype vs. Production Readiness Notice:** This validation covers automated API/WebSocket/database integration tests with mocked external services and isolated temporary SQLite databases. **RescueNet AI is not penetration-tested, physically device-tested, or production-certified.**

---

## 1. Architecture and API Compatibility Findings

The Express backend (`Rescue_AI/server.ts`) and React PWA (`Rescue_AI/src/`) evolved through Phases 1–8, whereas the Flutter apps (`RescueNetAI/flutter/*`) were originally built against an older FastAPI contract (`http://127.0.0.1:8000` / `10.0.2.2:8000`). Key contract differences identified:

| Surface | Express Backend (`Rescue_AI`) | Flutter Apps (`RescueNetAI`) | Status |
| :--- | :--- | :--- | :--- |
| Error payload key | `{ error: string }` | Expected `message` or `detail` | **Fixed** in both Flutter apps (`data['error'] ?? data['message'] ?? data['detail']`) |
| AI FirstAid & Translate auth | `requireAuth('ai:first_aid')` / `requireAuth('ai:translate')` | `requestFirstAid()` & `translateEmergencyText()` omitted `Authorization` header | **Fixed** in `rescuenetai/lib/services/api_service.dart` |
| AI FirstAid request fields | `{ query, preferred_language }` | Sent `{ situation, language }` | **Fixed** on both sides (`api_service.dart` sends both; `server.ts` accepts `query \|\| situation` and `preferred_language \|\| language`) |
| CrashSense confirm field | `{ decision: 'CONFIRM' \| 'DISMISS' }` | Sent `{ action: 'CONFIRM' \| 'DISMISS' }` | **Fixed** in `server.ts` (accepts `decision \|\| action`) |
| WebSocket authentication | `POST /api/auth/ws-ticket` -> `/ws?ticket=...` + `Origin` check | `DriverApiConfig.toWebSocketUrl` uses `/ws/command-centre?token=...` | **Documented** (legacy query-JWT rejected by hardened Express backend; driver WS needs ticket flow when pointing at Express) |
| RescueMesh relay & crypto | Single-packet `POST /api/rescue-mesh/relay` with HKDF org key + AAD `${packetId}\|${orgId}` | `relayRescueMeshBatch` sends `{ packets: [...] }` with per-device key (no org HKDF/AAD) | **Documented** (aligned with older FastAPI batch contract) |
| Legacy/FastAPI-only routes | `/api/incidents/sos`, `/api/crash-sense/evaluate`, `/api/orchestration` | `api_service.dart` also references `/api/incidents/simulate`, `/api/crash-sense/simulate`, `/api/orchestration/start`, `/api/auth/logout`; `driver_api_service.dart` references `/api/safe-route/location/update` | **Documented** (unimplemented on Express; driver `LOCATION_PING` via `POST /api/driver/:ambulanceId/status` is compatible) |

---

## 2. Integration Workflows Tested (`tests/cross-platform-e2e.test.ts`)

| Workflow | Description | Verified Assertions |
| :--- | :--- | :--- |
| **A** | Public A creates simulated SOS -> backend creates incident & dispatches ambulance -> Dispatcher sees incident | `201` on `/api/incidents/sos`, incident appears in `GET /api/incidents`, `ws:connected` + `incident:updated` received |
| **B** | Driver receives assignment -> sends `LOCATION_PING` | `GET /api/driver/:ambulanceId/assignment` returns `incId`; `POST /api/driver/:ambulanceId/status` (`LOCATION_PING`) returns `200` and broadcasts `ambulance:moved` |
| **C** | Driver selects hospital & updates status (`EN_ROUTE_TO_HOSPITAL`) | `select-hospital` (`200`), `status` (`200`), `hospital:updated` broadcast received, WS reconnect with fresh ticket succeeds |
| **D** | RescueMesh session key -> AES-256-GCM AAD encrypt -> relay -> ACK & duplicate deduplication | `GET /api/rescue-mesh/session-key` (`200`), first relay returns `ACKNOWLEDGED`, duplicate returns `DEDUPLICATED` |
| **E** | Gemini AI outage -> deterministic fallback (`situation`/`language` compat) + CrashSense `action: 'DISMISS'` | `POST /api/ai/first-aid` returns `200` with `used_fallback: true`; `confirm` with `action: 'DISMISS'` returns `200` |
| **F** | Unauthorized Public B attempts to read Public A's incident | `GET /api/incidents/:incId` returns `403` |
| **G** | Hospital A receives incoming incident -> responds `ACCEPTED` -> Org B clinician blocked | `incoming` (`200`), `respond` (`200`); Org B clinician receives `403` on both incident and hospital incoming |
| **Failures** | Invalid JWT, malformed JSON, missing fields, out-of-range coordinates | `401`, sanitized `500` (no stack trace), `400`, `400` |

---

## 3. Exact Test Commands and Results

1. **Cross-Platform E2E Suite (`c:\Users\Kishore G\Rescue_AI`):**
   - `npx tsx --test tests/cross-platform-e2e.test.ts` -> **2 / 2 passed, 0 failed, 0 skipped** (duration: `9001ms`).
2. **TypeScript Lint (`c:\Users\Kishore G\Rescue_AI`):**
   - `npm run lint` (`tsc --noEmit`) -> **Passed with 0 errors**.
3. **Public Flutter App (`C:\Users\Kishore G\Documents\RescueNetAI\flutter\rescuenetai`):**
   - `flutter analyze` -> **No issues found** (`4.7s`).
   - `flutter test test/api_service_auth_test.dart` -> **1 / 1 passed**.
4. **Ambulance Driver Flutter App (`C:\Users\Kishore G\Documents\RescueNetAI\flutter\ambulance_driver`):**
   - `flutter analyze` -> **No issues found** (`2.8s`).
   - `flutter test test/driver_auth_test.dart` -> **1 / 1 passed**.

---

## 4. Defects Discovered & Fixes Implemented

* **Fixed in [server.ts](file:///c:/Users/Kishore%20G/Rescue_AI/server.ts):**
  * `POST /api/crash-sense/events/:eventId/confirm` now accepts `decision || action` (`CONFIRM` / `DISMISS`).
  * `POST /api/ai/first-aid` now accepts `query || situation` and `preferred_language || language`.
* **Fixed in `RescueNetAI/flutter/rescuenetai/lib/services/api_service.dart`:**
  * `_extractError` now checks `data['error'] ?? data['message'] ?? data['detail']`.
  * `requestFirstAid()` and `translateEmergencyText()` now send `Authorization: Bearer <token>` and `query` / `preferred_language` fields.
* **Fixed in `RescueNetAI/flutter/ambulance_driver/lib/services/driver_api_service.dart`:**
  * `_extractError` now checks `data['error'] ?? data['message'] ?? data['detail']`.

---

## 5. Mocked vs. Unverified Integrations

* **Mocked / Isolated:** Temporary SQLite databases (`os.tmpdir()`), mocked Gemini client (`setGeminiClientFactoryForTest`), disabled `GOOGLE_MAPS_API_KEY` / `RESCUENET_SMS_WEBHOOK_URL`, and `http.Client` mocks in Flutter tests.
* **Unverified (Pending Staging / Field Testing):** Live Gemini `gemini-4-hydrogen`, live Google Maps Routes / OSRM, live SMS carrier webhooks, physical Android devices (GPS, `sensors_plus`, BLE/Wi-Fi Direct RescueMesh, background services), and live desktop browser E2E.

---

## 6. Remaining Blockers & Recommended Next Actions

1. **Align Flutter WebSocket & RescueMesh Batch Contracts (if connecting Flutter directly to Express):** Update `DriverApiConfig.toWebSocketUrl` / `DriverApiService` to exchange JWT for a single-use `/api/auth/ws-ticket`, and align `RescueMeshService` with `/api/rescue-mesh/session-key` + single-packet `/api/rescue-mesh/relay` (or add batch support on Express).
2. **Default Base URL & Cleartext Policy:** Override `API_BASE_URL` via `--dart-define` for non-emulator targets and set `usesCleartextTraffic=false` for release Android builds.
3. **Staging & Field Validation:** Execute live browser E2E, staging penetration testing, and physical Android device field trials before any production deployment.
