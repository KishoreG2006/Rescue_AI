# RescueNet AI — Phase 12 Monitoring & Alerting

## 1. Security Events Logged (`security_events` table / `GET /api/admin/security-events`)
- `INVALID_TOKEN`, `REVOKED_TOKEN_REJECTED`, `RATE_LIMIT_EXCEEDED`, `LOGIN_FAILED`, `LOGIN_BLOCKED_INACTIVE`
- `RBAC_FORBIDDEN`, `TENANT_ACCESS_DENIED`, `PRIVILEGE_ESCALATION_BLOCKED`, `HOSPITAL_ACCESS_DENIED`, `VOLUNTEER_ASSIGNMENT_DENIED`, `CRASHSENSE_ACCESS_DENIED`
- `WS_ORIGIN_REJECTED`, `WS_TICKET_REJECTED`, `WS_USER_REVOKED`, `WS_UNAUTHORIZED_MESSAGE`
- `RESCUEMESH_CRYPTO_INVALID`, `GPS_DECRYPTION_FAILED`, `USER_LOGOUT`, `USER_STATUS_CHANGED`, `USER_SOFT_DELETED`

## 2. Log Hygiene
- Passwords, JWTs, WebSocket tickets, encryption keys, medical profiles, and exact GPS coordinates are excluded from `security_events`, `audit_logs`, and `/api/health`.

## 3. Alerting Thresholds (Staging / Production)
- Alert immediately on any `GPS_DECRYPTION_FAILED`, `PRIVILEGE_ESCALATION_BLOCKED`, or >= 5 `TENANT_ACCESS_DENIED` events in 5 minutes.
- Alert on >= 20 `RATE_LIMIT_EXCEEDED` or `WS_ORIGIN_REJECTED` events in 5 minutes.
- Probe `GET /api/health` every 30s for process availability (`200 { status: "ok" }`).
