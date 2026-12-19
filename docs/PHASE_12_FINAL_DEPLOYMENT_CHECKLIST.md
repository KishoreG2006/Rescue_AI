# RescueNet AI — Phase 12 Final Deployment Checklist

## Pre-Deployment Gates
- [ ] **Environment:** Provision `RESCUENET_ENV=production`, `RESCUENET_JWT_SECRET`, `RESCUENET_DATA_ENCRYPTION_KEY`, `RESCUENET_ALLOWED_ORIGINS`, `RESCUENET_TRUST_PROXY=true`, and restricted `GEMINI_API_KEY` / `GOOGLE_MAPS_API_KEY`.
- [ ] **Reverse Proxy:** Deploy Nginx/Caddy with TLS 1.2/1.3, WebSocket upgrade headers, and rate limits (`docs/PRODUCTION_REVERSE_PROXY_CONFIGURATION.md`).
- [ ] **Backups:** Schedule hourly `VACUUM INTO` encrypted SQLite snapshots off-host.
- [ ] **Android Signing & Device Trials:** Provision production `.jks` keystore (`android/key.properties`), build signed release APKs, and execute physical Samsung Android 15 checklist (GPS, `sensors_plus`, Doze/battery, permission revocation, offline RescueMesh queue, TLS).
- [ ] **Staging Browser E2E:** Verify React PWA login/logout, CSP console (zero violations), Google Maps SDK, IndexedDB non-extractable `CryptoKey`, and WebSocket reconnects.
- [ ] **Clinical & EMS Sign-Off (Gate H):** Obtain formal clinical review of FirstAid/SBAR/translation outputs and ambulance/hospital partner operational sign-off.
