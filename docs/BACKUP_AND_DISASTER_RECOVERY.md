# RescueNet AI — Backup & Disaster Recovery

## 1. Backup Strategy
- **Database:** SQLite (`rescuenet_runtime.db`) runs in `WAL` mode. Use `sqlite3 <db> "VACUUM INTO '/secure/backups/rescuenet_$(date +%F_%H%M).db'"` for consistent online snapshots without stopping the server.
- **Encryption:** Encrypt backup files at rest (e.g., age/GPG/KMS) and store off-host; never store `RESCUENET_DATA_ENCRYPTION_KEY` in the same backup archive as the database.
- **Retention:** Hourly incremental/snapshot backups for 24h; daily backups for 30 days.

## 2. Recovery Objectives (Single-Node Target)
- **RPO:** <= 1 hour (automated hourly `VACUUM INTO` snapshots).
- **RTO:** <= 15 minutes (stop service, restore verified snapshot, start with `RESCUENET_DATA_ENCRYPTION_KEY` + any prior key versions in `KEY_RING`).

## 3. Restore Procedure
1. Stop the RescueNet AI server process.
2. Back up the corrupted `.db`, `-wal`, and `-shm` files for forensics.
3. Copy the verified backup snapshot to `RESCUENET_DB_PATH`.
4. Verify `PRAGMA integrity_check;` returns `ok`.
5. Start the server and confirm `/api/health` returns `200`.
