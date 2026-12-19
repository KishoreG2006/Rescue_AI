# RescueNet AI — Phase 12 Backup & Restore Validation

## 1. Topology & Backup Policy
- **Supported Topology:** Single-instance Express + SQLite (`WAL` mode). Multi-instance horizontal scaling is **not** supported without externalizing `loginAttempts`, `aiRateLimits`, and `wsClients` to Redis.
- **Backup Mechanism:** Online consistent snapshot via SQLite `VACUUM INTO '<encrypted_backup_path>'`.
- **Frequency & Retention:** Hourly snapshots (24h retention) + daily off-host encrypted backups (30-day retention).
- **RPO / RTO:** RPO <= 1 hour, RTO <= 15 minutes.
- **Key Management:** Store `RESCUENET_DATA_ENCRYPTION_KEY` (and prior rotated key versions) in a secret manager separate from the backup archive.

## 2. Controlled Validation Evidence
- Verified in `tests/pentest-and-leakage.test.ts` (`Pentest 3`) on an isolated temporary SQLite database: `VACUUM INTO` produced a consistent standalone backup file, and querying the restored `DatabaseSync` confirmed intact persisted incident records.
- Verified in `tests/final-security-hardening.test.ts` (`1-4, 11-12`): key rotation (`v1 -> v2`) is atomic per-table, resumes safely after interruption, and preserves older key decryption.
