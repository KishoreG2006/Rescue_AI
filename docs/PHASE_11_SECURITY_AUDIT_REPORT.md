# RescueNet AI — Phase 11 Security Audit Report

**Date:** 2026-12-19  
**Repositories & Branches:** `Rescue_AI` (`security-testing`), `RescueNetAI` (`main`)

## 1. Attack Surface Summary
- **HTTP Endpoints:** 63 Express routes (`server.ts`) + SPA fallback (`GET *`).
- **WebSocket Endpoints:** `/ws` and `/ws/command-centre` (Origin-allowlisted, single-use SHA-256 hashed ticket auth, `maxPayload: 4096`, rate-limited, role/incident-filtered).
- **Roles (7):** `SUPER_ADMIN`, `ORG_ADMIN`, `DISPATCHER`, `AMBULANCE_DRIVER`, `HOSPITAL_CLINICIAN`, `HOSPITAL_BED_MANAGER`, `VOLUNTEER`, `PUBLIC_USER` (8 roles in `ROLE_PERMISSION_MATRIX`).
- **Database:** SQLite (`node:sqlite` `DatabaseSync`, WAL mode, `foreign_keys = ON`) with 14 tables (`organizations`, `users`, `medical_profiles`, `emergency_contacts`, `ambulances`, `hospitals`, `volunteers`, `volunteer_assignments`, `incidents`, `sms_notifications`, `first_aid_reports`, `hospital_incident_responses`, `crash_sense_events`, `rescue_mesh_packets`, `safe_route_assignments`, `orchestration_workflows`, `orchestration_events`, `audit_logs`, `security_events`, `registration_invites`, `ws_tickets`, `key_rotation_state`).
- **External Integrations:** Gemini API (`gemini-4-hydrogen`), Google Maps Routes API, OSRM (`SAFEROUTE_OSRM_URL`), SMS Webhook (`RESCUENET_SMS_WEBHOOK_URL`).

## 2. Verification Status by Domain
| Domain | Status | Evidence |
| :--- | :--- | :--- |
| Authentication & Session Revocation | **Verified and fixed** | `scryptSync` + `timingSafeEqual`, invite-only privileged registration, `token_version` (`tv`) + `iss`/`aud` JWT checks, `/api/auth/logout`, IP/account rate limits (`tests/auth-security.test.ts` 7/7, `tests/pentest-and-leakage.test.ts` 3/3). |
| RBAC, IDOR & Multi-Tenant Isolation | **Verified and fixed** | `server/authz.ts` enforced across incidents, hospitals, volunteers, CrashSense, SMS, RescueMesh, and `ORG_ADMIN` vs `SUPER_ADMIN` (`tests/authz-security.test.ts` 8/8). |
| WebSocket Security | **Verified and fixed** | Origin allowlist, 30s single-use hashed ticket, active-user check, `terminateUserWebSockets` on logout/suspend, segmented broadcasts (`tests/websocket-crypto-security.test.ts` 4/4). |
| Encryption & Key Rotation | **Verified and fixed** | AES-256-GCM + AAD + versioned key ring + atomic resumable `rotateEncryptedRecords` (`tests/final-security-hardening.test.ts` 4/4). |
| AI & Gemini Safety | **Partially verified (Mocked)** | Prompt boundaries, 4.5s timeout, medication/secret output filters, rate limit (15/min), data minimization (`tests/ai-reliability-safety.test.ts` 6/6; live Gemini not tested). |
| Mobile & Android Security | **Partially verified (Mocked/Static)** | `ambulance_driver` cleartext traffic restricted to debug builds (`usesCleartextTraffic=${usesCleartextTraffic}`); NaN/stale GPS & corrupted queue hardened (`flutter analyze` 0 issues, `rescuenetai` & `ambulance_driver` tests pass; release signing & physical device pending). |
| Supply Chain (`npm audit`) | **Verified (0 High/Critical)** | 0 critical, 0 high, 0 low, 4 moderate (dev/build `glob` transitive dependency). |
