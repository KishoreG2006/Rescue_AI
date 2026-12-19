# RescueNet AI — Remaining Security & Operational Risks

1. **Single-Instance In-Memory State:** `loginAttempts`, `aiRateLimits`, and `wsClients` are stored in process memory; horizontal scaling across multiple backend instances requires Redis (or sticky sessions) for consistent rate limiting and WebSocket fan-out.
2. **Coarse GPS Metadata (~1.1 km):** `incidents.latitude` and `incidents.longitude` store 2-decimal rounded coordinates in SQLite to support geospatial queries without full-table decryption.
3. **Browser `CryptoKey` Under Same-Origin XSS:** Non-extractable IndexedDB `CryptoKey`s prevent raw key exfiltration but cannot stop malicious same-origin JavaScript from invoking `crypto.subtle.encrypt`.
4. **Android Release Signing & Physical Device Gaps:** Both Flutter `build.gradle.kts` files still reference `signingConfigs.getByName("debug")` for `release`, and physical Android testing (GPS, `sensors_plus`, background Doze, native BLE/Wi-Fi Direct RescueMesh) has not been executed.
5. **Flutter Legacy FastAPI Protocol Differences:** `ambulance_driver` WebSocket (`?token=`) and `rescuenetai` RescueMesh batch relay need alignment if pointed directly at the hardened Express backend without a compatibility adapter.
6. **External & Clinical Validation:** Live Gemini (`gemini-4-hydrogen`), live Google Maps/OSRM, live SMS webhooks, and clinical/EMS partner reviews have not been executed.
