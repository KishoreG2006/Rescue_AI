import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

const IS_PRODUCTION = (process.env.RESCUENET_ENV || 'development').trim().toLowerCase() === 'production';

export const ENCRYPTED_PREFIX = 'enc:';

const INSECURE_KEY_PLACEHOLDERS = new Set([
  'change-me',
  'changeme',
  'secret',
  'default',
  '0000000000000000000000000000000000000000000000000000000000000000',
]);

export class DecryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DecryptionError';
  }
}

export function parseKeyMaterial(raw: string): Buffer {
  const trimmed = raw.trim();
  if (!trimmed || INSECURE_KEY_PLACEHOLDERS.has(trimmed.toLowerCase())) {
    throw new Error('Data encryption key cannot be empty or a placeholder value.');
  }
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const b64 = Buffer.from(trimmed, 'base64');
  if (b64.length === 32) {
    return b64;
  }
  throw new Error('Data encryption key must be a 32-byte key (64 hex chars or 32-byte base64).');
}

export function resolveDataEncryptionKey(
  envValue = process.env.RESCUENET_DATA_ENCRYPTION_KEY,
  isProduction = IS_PRODUCTION,
): Buffer {
  const trimmed = (envValue || '').trim();
  if (isProduction) {
    if (!trimmed || INSECURE_KEY_PLACEHOLDERS.has(trimmed.toLowerCase())) {
      throw new Error(
        'FATAL: RESCUENET_DATA_ENCRYPTION_KEY must be set to a strong 32-byte key in production.',
      );
    }
    return parseKeyMaterial(trimmed);
  }
  if (!trimmed) {
    return crypto.randomBytes(32);
  }
  return parseKeyMaterial(trimmed);
}

export interface KeyRingState {
  activeVersion: string;
  keys: Map<string, Buffer>;
}

export function buildKeyRingFromEnv(env: NodeJS.ProcessEnv = process.env): KeyRingState {
  const isProd = (env.RESCUENET_ENV || 'development').trim().toLowerCase() === 'production';
  const activeVersion = (env.RESCUENET_DATA_ENCRYPTION_KEY_VERSION || 'v1').trim() || 'v1';
  if (!/^[a-zA-Z0-9_-]{1,16}$/.test(activeVersion)) {
    throw new Error('RESCUENET_DATA_ENCRYPTION_KEY_VERSION must be 1-16 alphanumeric/hyphen/underscore chars.');
  }

  const keys = new Map<string, Buffer>();
  keys.set(activeVersion, resolveDataEncryptionKey(env.RESCUENET_DATA_ENCRYPTION_KEY, isProd));

  const jsonKeysRaw = (env.RESCUENET_DATA_ENCRYPTION_KEYS_JSON || '').trim();
  if (jsonKeysRaw) {
    const parsed = JSON.parse(jsonKeysRaw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('RESCUENET_DATA_ENCRYPTION_KEYS_JSON must be a JSON object mapping version -> key.');
    }
    for (const [ver, val] of Object.entries(parsed)) {
      if (typeof val !== 'string') {
        throw new Error(`Invalid key format for version ${ver} in RESCUENET_DATA_ENCRYPTION_KEYS_JSON.`);
      }
      keys.set(ver, parseKeyMaterial(val));
    }
  }

  for (const [envKey, envVal] of Object.entries(env)) {
    const match = envKey.match(/^RESCUENET_DATA_ENCRYPTION_KEY_([A-Za-z0-9_-]+)$/);
    if (match && match[1].toUpperCase() !== 'VERSION' && envVal && envVal.trim()) {
      const ver = match[1].toLowerCase();
      if (!keys.has(ver)) {
        keys.set(ver, parseKeyMaterial(envVal));
      }
    }
  }

  return { activeVersion, keys };
}

let currentKeyRing: KeyRingState = buildKeyRingFromEnv(process.env);

export function refreshKeyRing(env: NodeJS.ProcessEnv = process.env): KeyRingState {
  currentKeyRing = buildKeyRingFromEnv(env);
  return currentKeyRing;
}

export function getActiveKeyVersion(): string {
  return currentKeyRing.activeVersion;
}

export function getMasterKeyForVersion(version: string, ring: KeyRingState = currentKeyRing): Buffer {
  const key = ring.keys.get(version);
  if (!key) {
    throw new DecryptionError(`Unknown encryption key version: ${version}`);
  }
  return key;
}

/**
 * Encrypts a UTF-8 string using AES-256-GCM with a fresh 96-bit random nonce
 * and Additional Authenticated Data (AAD) binding the ciphertext to its record context.
 * Format: enc:v1:<keyVersion>:<iv_b64>:<tag_b64>:<ciphertext_b64>
 */
export function encryptField(
  plaintext: string,
  aadContext: string,
  keyVersion: string = currentKeyRing.activeVersion,
  ring: KeyRingState = currentKeyRing,
): string {
  const key = getMasterKeyForVersion(keyVersion, ring);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aadContext, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENCRYPTED_PREFIX}v1:${keyVersion}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypts a field encrypted with encryptField().
 * Backward-compatible: legacy plaintext values without the `enc:` prefix are returned as-is.
 * Rejects unknown versions, malformed envelopes, tampered ciphertext, wrong tags, or mismatched AAD.
 */
export function decryptField(
  storedValue: string,
  aadContext: string,
  ring: KeyRingState = currentKeyRing,
): string {
  if (!storedValue.startsWith(ENCRYPTED_PREFIX)) {
    return storedValue;
  }
  const rest = storedValue.slice(ENCRYPTED_PREFIX.length);
  const parts = rest.split(':');
  if (parts.length !== 5) {
    throw new DecryptionError('Malformed encrypted field envelope.');
  }
  const [formatVersion, keyVersion, ivB64, tagB64, cipherB64] = parts;
  if (formatVersion !== 'v1') {
    throw new DecryptionError(`Unsupported encryption format version: ${formatVersion}`);
  }
  const key = getMasterKeyForVersion(keyVersion, ring);
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(cipherB64, 'base64');

  if (iv.length !== 12 || tag.length !== 16) {
    throw new DecryptionError('Invalid AES-256-GCM nonce or authentication tag length.');
  }

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(aadContext, 'utf8'));
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    throw new DecryptionError('AES-256-GCM authentication tag verification failed.');
  }
}

export function getEncryptedFieldVersion(storedValue: string): string | null {
  if (!storedValue.startsWith(ENCRYPTED_PREFIX)) return null;
  const parts = storedValue.slice(ENCRYPTED_PREFIX.length).split(':');
  return parts.length === 5 && parts[0] === 'v1' ? parts[1] : null;
}

export function deriveOrgMeshKey(
  organizationId: string,
  keyVersion = currentKeyRing.activeVersion,
  ring: KeyRingState = currentKeyRing,
): Buffer {
  const master = getMasterKeyForVersion(keyVersion, ring);
  const derived = crypto.hkdfSync(
    'sha256',
    master,
    Buffer.from(`rescuenet-mesh:${organizationId}:${keyVersion}`, 'utf8'),
    Buffer.from('rescuemesh-aes256-gcm', 'utf8'),
    32,
  );
  return Buffer.from(derived);
}

export function decryptRescueMeshPacketPayload(params: {
  organizationId: string;
  packetId: string;
  version?: string;
  nonceB64: string;
  ciphertextB64: string;
}): Record<string, unknown> {
  const version = params.version || currentKeyRing.activeVersion;
  if (!currentKeyRing.keys.has(version)) {
    throw new DecryptionError(`Unsupported RescueMesh encryption version: ${version}`);
  }
  const iv = Buffer.from(params.nonceB64, 'base64');
  const combined = Buffer.from(params.ciphertextB64, 'base64');
  if (iv.length !== 12 || combined.length < 16) {
    throw new DecryptionError('Invalid RescueMesh AES-256-GCM nonce or ciphertext length.');
  }
  const ciphertext = combined.subarray(0, combined.length - 16);
  const tag = combined.subarray(combined.length - 16);
  const key = deriveOrgMeshKey(params.organizationId, version);
  const aad = `${params.packetId}|${params.organizationId}`;

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const parsed = JSON.parse(decrypted.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new DecryptionError('Decrypted RescueMesh payload is not a JSON object.');
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof DecryptionError) throw err;
    throw new DecryptionError('RescueMesh AES-256-GCM authentication tag verification failed.');
  }
}

export interface RotationResult {
  targetVersion: string;
  migratedFields: number;
  skippedFields: number;
  failedFields: number;
  completed: boolean;
}

interface EncryptedColumnSpec {
  table: string;
  pkColumn: string;
  fields: string[];
  buildAad: (row: Record<string, unknown>, field: string) => string;
}

const ENCRYPTED_COLUMN_SPECS: EncryptedColumnSpec[] = [
  {
    table: 'medical_profiles',
    pkColumn: 'user_id',
    fields: ['phone', 'blood_group', 'allergies', 'conditions', 'medications', 'medical_notes'],
    buildAad: (row, field) => `medical_profiles|${String(row.user_id)}|${field}`,
  },
  {
    table: 'emergency_contacts',
    pkColumn: 'contact_id',
    fields: ['phone'],
    buildAad: (row, field) => `emergency_contacts|${String(row.contact_id)}|${String(row.organization_id)}|${field}`,
  },
  {
    table: 'sms_notifications',
    pkColumn: 'notification_id',
    fields: ['recipient_phone', 'message_body', 'maps_link'],
    buildAad: (row, field) => `sms_notifications|${String(row.notification_id)}|${String(row.organization_id)}|${field}`,
  },
  {
    table: 'rescue_mesh_packets',
    pkColumn: 'packet_id',
    fields: ['ciphertext_b64'],
    buildAad: (row) => `rescue_mesh_packets|${String(row.packet_id)}|${String(row.organization_id)}`,
  },
  {
    table: 'incidents',
    pkColumn: 'incident_id',
    fields: ['coords_enc'],
    buildAad: (row) => `incidents|${String(row.incident_id)}|${String(row.organization_id)}|coords`,
  },
];

/**
 * Safely rotates encrypted fields from older key versions to `targetVersion`.
 * - Runs each table's migration inside an atomic SQLite transaction (BEGIN IMMEDIATE).
 * - Verifies decryption & GCM auth tag before re-encrypting; never overwrites corrupted data.
 * - Idempotent and resumable via `key_rotation_state`.
 */
export function rotateEncryptedRecords(
  database: DatabaseSync,
  options: {
    targetVersion?: string;
    ring?: KeyRingState;
    encryptPlaintext?: boolean;
    failAfterFields?: number;
  } = {},
): RotationResult {
  const ring = options.ring || currentKeyRing;
  const targetVersion = options.targetVersion || ring.activeVersion;
  getMasterKeyForVersion(targetVersion, ring);

  database.exec(`
    CREATE TABLE IF NOT EXISTS key_rotation_state (
      migration_id TEXT PRIMARY KEY,
      target_version TEXT NOT NULL,
      last_table TEXT NOT NULL,
      migrated_fields INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  const migrationId = `rotate->${targetVersion}`;
  let migratedFields = 0;
  let skippedFields = 0;
  let failedFields = 0;

  for (const spec of ENCRYPTED_COLUMN_SPECS) {
    const rows = database.prepare(`SELECT * FROM ${spec.table}`).all() as Array<Record<string, unknown>>;
    database.exec('BEGIN IMMEDIATE;');
    try {
      for (const row of rows) {
        const pkVal = String(row[spec.pkColumn]);
        for (const field of spec.fields) {
          const raw = row[field];
          if (raw === null || raw === undefined || raw === '') {
            skippedFields += 1;
            continue;
          }
          const strVal = String(raw);
          const currentVer = getEncryptedFieldVersion(strVal);

          if (currentVer === targetVersion) {
            skippedFields += 1;
            continue;
          }
          if (!currentVer && !options.encryptPlaintext) {
            skippedFields += 1;
            continue;
          }

          const aad = spec.buildAad(row, field);
          let plaintext: string;
          try {
            plaintext = decryptField(strVal, aad, ring);
          } catch {
            failedFields += 1;
            throw new DecryptionError(`Rotation aborted: failed to verify ${spec.table}.${field} (${pkVal})`);
          }

          const reEncrypted = encryptField(plaintext, aad, targetVersion, ring);
          database.prepare(`UPDATE ${spec.table} SET ${field} = ? WHERE ${spec.pkColumn} = ?`).run(reEncrypted, pkVal);
          migratedFields += 1;

          if (options.failAfterFields && migratedFields >= options.failAfterFields) {
            throw new Error('Simulated rotation interruption');
          }
        }
      }

      database
        .prepare(
          `INSERT INTO key_rotation_state (migration_id, target_version, last_table, migrated_fields, status, updated_at)
           VALUES (?, ?, ?, ?, 'IN_PROGRESS', ?)
           ON CONFLICT(migration_id) DO UPDATE SET
             last_table = excluded.last_table,
             migrated_fields = key_rotation_state.migrated_fields + excluded.migrated_fields,
             status = 'IN_PROGRESS',
             updated_at = excluded.updated_at`,
        )
        .run(migrationId, targetVersion, spec.table, migratedFields, new Date().toISOString());

      database.exec('COMMIT;');
    } catch (err) {
      try {
        database.exec('ROLLBACK;');
      } catch {
        // Ignore rollback error
      }
      throw err;
    }
  }

  database
    .prepare(
      `INSERT INTO key_rotation_state (migration_id, target_version, last_table, migrated_fields, status, updated_at)
       VALUES (?, ?, 'ALL', ?, 'COMPLETED', ?)
       ON CONFLICT(migration_id) DO UPDATE SET
         last_table = 'ALL',
         status = 'COMPLETED',
         updated_at = excluded.updated_at`,
    )
    .run(migrationId, targetVersion, migratedFields, new Date().toISOString());

  return {
    targetVersion,
    migratedFields,
    skippedFields,
    failedFields,
    completed: true,
  };
}
