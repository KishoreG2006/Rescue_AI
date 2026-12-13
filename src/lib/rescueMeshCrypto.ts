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
    nonce_b64: string;
    key_id: string;
  };
  ciphertext_b64: string;
}

const QUEUE_STORAGE_KEY = 'rescuenet_mesh_offline_queue_v1';

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export async function encryptRescueMeshPayload(payload: Record<string, unknown>): Promise<{
  encryption_metadata: { algorithm: 'AES-256-GCM'; nonce_b64: string; key_id: string };
  ciphertext_b64: string;
}> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const rawKey = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, ['encrypt']);
  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
  return {
    encryption_metadata: {
      algorithm: 'AES-256-GCM',
      nonce_b64: toBase64(iv),
      key_id: 'browser-ephemeral-aes256',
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
