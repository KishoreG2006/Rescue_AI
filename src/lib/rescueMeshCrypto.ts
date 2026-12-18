import type { PriorityLevel, RescueMeshDeliveryStatus } from '../types';

export interface QueuedRescueMeshItem {
  packet_id: string;
  incident_id: string;
  sender_device_id: string;
  created_at: string;
  latitude: number;
  longitude: number;
  severity: PriorityLevel;
  classification: string;
  hop_count: number;
  ttl: number;
  delivery_status: RescueMeshDeliveryStatus;
  transport_mode: string;
  is_simulation: boolean;
  encryption_metadata: {
    algorithm: 'AES-256-GCM';
    version?: string;
    nonce_b64: string;
    key_id: string;
  };
  ciphertext_b64: string;
}

const QUEUE_STORAGE_KEY = 'rescuenet_mesh_offline_queue_v1';
const LEGACY_SESSION_KEY_PREFIX = 'rescuenet_mesh_key_v1:';
const IDB_NAME = 'rescuenet_mesh_keys_db';
const IDB_STORE = 'org_keys';

interface StoredMeshKeyRecord {
  id: string;
  version: string;
  key: CryptoKey;
}

const memoryKeyFallback = new Map<string, StoredMeshKeyRecord>();

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function clearLegacySessionStorageKey(organizationId: string): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(`${LEGACY_SESSION_KEY_PREFIX}${organizationId}`);
    }
  } catch {
    // Ignore storage errors
  }
}

function openKeyDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Imports a base64 AES-256-GCM key as a non-extractable CryptoKey, immediately zeroes
 * the raw key bytes in memory, and persists only the non-extractable handle in IndexedDB.
 * Note: While non-extractable keys prevent raw byte extraction via storage inspection,
 * same-origin XSS can still invoke SubtleCrypto operations using the key handle.
 */
export async function importAndStoreNonExtractableMeshKey(
  organizationId: string,
  keyB64: string,
  version = 'v1',
): Promise<StoredMeshKeyRecord> {
  clearLegacySessionStorageKey(organizationId);
  const rawKey = fromBase64(keyB64);
  let cryptoKey: CryptoKey;
  try {
    cryptoKey = await crypto.subtle.importKey(
      'raw',
      rawKey.buffer as ArrayBuffer,
      { name: 'AES-GCM' },
      false,
      ['encrypt'],
    );
  } finally {
    rawKey.fill(0);
  }

  const record: StoredMeshKeyRecord = {
    id: `${organizationId}:${version}`,
    version,
    key: cryptoKey,
  };

  const db = await openKeyDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(record);
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          resolve();
        };
      } catch {
        db.close();
        resolve();
      }
    });
  } else {
    memoryKeyFallback.set(record.id, record);
  }

  return record;
}

export async function getStoredMeshKey(
  organizationId: string,
  version = 'v1',
): Promise<StoredMeshKeyRecord | null> {
  clearLegacySessionStorageKey(organizationId);
  const id = `${organizationId}:${version}`;
  const db = await openKeyDb();
  if (db) {
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(id);
        req.onsuccess = () => {
          db.close();
          resolve((req.result as StoredMeshKeyRecord | undefined) || memoryKeyFallback.get(id) || null);
        };
        req.onerror = () => {
          db.close();
          resolve(memoryKeyFallback.get(id) || null);
        };
      } catch {
        db.close();
        resolve(memoryKeyFallback.get(id) || null);
      }
    });
  }
  return memoryKeyFallback.get(id) || null;
}

export async function encryptRescueMeshPayload(
  payload: Record<string, unknown>,
  options: { packetId: string; organizationId: string; cryptoKey: CryptoKey; version?: string },
): Promise<{
  encryption_metadata: { algorithm: 'AES-256-GCM'; version: string; nonce_b64: string; key_id: string };
  ciphertext_b64: string;
}> {
  const version = options.version || 'v1';
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  const aad = new TextEncoder().encode(`${options.packetId}|${options.organizationId}`);
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
    options.cryptoKey,
    encoded,
  );
  return {
    encryption_metadata: {
      algorithm: 'AES-256-GCM',
      version,
      nonce_b64: toBase64(iv),
      key_id: `org-mesh-${version}`,
    },
    ciphertext_b64: toBase64(new Uint8Array(encrypted)),
  };
}

export function loadOfflineQueue(): QueuedRescueMeshItem[] {
  try {
    const raw = localStorage.getItem(QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveOfflineQueue(items: QueuedRescueMeshItem[]): void {
  try {
    localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors in restricted sandboxes
  }
}
