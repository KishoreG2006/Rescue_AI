# RescueNet AI — Security Incident Response Runbook

1. **Detection & Triage:**
   - Monitor `GET /api/admin/security-events` for spikes in `INVALID_TOKEN`, `REVOKED_TOKEN_REJECTED`, `RATE_LIMIT_EXCEEDED`, `WS_ORIGIN_REJECTED`, `WS_TICKET_REJECTED`, `GPS_DECRYPTION_FAILED`, or `TENANT_ACCESS_DENIED`.
2. **Containment:**
   - **Compromised User Account:** Suspend or lock via `PATCH /api/admin/users/:userId/status` (`SUSPENDED` / `LOCKED`). This increments `token_version` (revoking all REST JWTs immediately) and calls `terminateUserWebSockets()`.
   - **Compromised JWT Secret:** Rotate `RESCUENET_JWT_SECRET` and restart the service (invalidates all active JWTs).
   - **Compromised Data Encryption Key:** Follow [docs/KEY_ROTATION.md](file:///c:/Users/Kishore%20G/Rescue_AI/docs/KEY_ROTATION.md) to rotate to a new key version (`v2`), re-encrypt all records, and retire the compromised key.
3. **Eradication & Recovery:**
   - Review `audit_logs` for unauthorized actions, restore from clean encrypted SQLite backup if integrity is affected, and verify health via `GET /api/health`.
