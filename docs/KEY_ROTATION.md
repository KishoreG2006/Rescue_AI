# RescueNet AI — Encryption Key Rotation Procedure

## Overview
RescueNet AI encrypts sensitive at-rest fields (`medical_profiles`, `emergency_contacts`, `sms_notifications`, `rescue_mesh_packets`, and exact `incidents.coords_enc`) using AES-256-GCM with versioned envelopes (`enc:v1:<keyVersion>:<iv_b64>:<tag_b64>:<ciphertext_b64>`).

## Environment Configuration
- `RESCUENET_DATA_ENCRYPTION_KEY_VERSION`: Active key version used for all new writes (default: `v1`).
- `RESCUENET_DATA_ENCRYPTION_KEY`: Active 32-byte key (64 hex chars or 32-byte base64).
- `RESCUENET_DATA_ENCRYPTION_KEYS_JSON` (or `RESCUENET_DATA_ENCRYPTION_KEY_<VERSION>`): Previous key versions retained for decryption during and prior to rotation, e.g.:
  ```env
  RESCUENET_DATA_ENCRYPTION_KEY_VERSION=v2
  RESCUENET_DATA_ENCRYPTION_KEY=<new-32-byte-hex-key>
  RESCUENET_DATA_ENCRYPTION_KEY_V1=<old-32-byte-hex-key>
  ```

## Safe Rotation Steps
1. **Back up** `rescuenet_runtime.db` before starting.
2. **Stage both keys**: Keep the old key (`RESCUENET_DATA_ENCRYPTION_KEY_V1`) alongside the new active key (`RESCUENET_DATA_ENCRYPTION_KEY` + `RESCUENET_DATA_ENCRYPTION_KEY_VERSION=v2`).
3. **Run migration**: Invoke `rotateEncryptedRecords(db, { targetVersion: 'v2' })`. Each table is migrated inside a `BEGIN IMMEDIATE` transaction; any GCM tag failure rolls back the table without overwriting data.
4. **Resume if interrupted**: Re-running `rotateEncryptedRecords()` is idempotent and skips records already encrypted under `v2`.
5. **Verify & retire old key**: Only remove `RESCUENET_DATA_ENCRYPTION_KEY_V1` after verifying `key_rotation_state.status === 'COMPLETED'` and confirming zero `enc:v1:v1:` records remain.
