# RescueNet AI — Phase 11 Data Privacy & Leakage Report

## 1. Sensitive Data Encryption at Rest
- `medical_profiles` (`phone`, `blood_group`, `allergies`, `conditions`, `medications`, `medical_notes`): AES-256-GCM encrypted with record/field AAD (`medical_profiles|<user_id>|<field>`).
- `emergency_contacts` (`phone`): AES-256-GCM encrypted with `emergency_contacts|<contact_id>|<org_id>|phone`.
- `sms_notifications` (`recipient_phone`, `message_body`, `maps_link`): AES-256-GCM encrypted with `sms_notifications|<nid>|<org_id>|<field>`.
- `incidents` & `rescue_mesh_packets` (`coords_enc`): Exact `{ latitude, longitude }` encrypted with AES-256-GCM; plaintext `latitude`/`longitude` store 2-decimal (~1.1 km) coarse coordinates.

## 2. Data-Leakage Verification (`tests/pentest-and-leakage.test.ts` — `Pentest 3`)
- **API Responses:** `POST /api/incidents/sos`, `GET /api/incidents`, and `GET /api/admin/users` verified to strip `coords_enc`, `password_hash`, `RESCUENET_JWT_SECRET`, and `RESCUENET_DATA_ENCRYPTION_KEY`.
- **Logs & Audits:** `audit_logs` (`MANUAL_SOS_CREATED`) and `security_events` verified not to contain exact GPS coordinates, passwords, JWTs, or encryption keys.
- **Role-Based GPS Coarsening:** `VOLUNTEER` and `HOSPITAL_BED_MANAGER` receive coarse coordinates (`coords_source: 'coarse'`) and `victim_snapshot: null`.
- **AI Data Minimization:** `sanitizeIncidentForAi()` strips `coords_enc`, GPS coordinates, `victim_user_id`, and PII before calling Gemini.
- **Browser Storage:** RescueMesh client keys use non-extractable `CryptoKey` in IndexedDB (`rescuenet_mesh_keys_db`); `sessionStorage` does not store raw encryption keys. *(Residual risk: same-origin XSS can still invoke `crypto.subtle.encrypt` via the handle.)*
