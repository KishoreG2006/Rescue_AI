import crypto from 'node:crypto';
import net from 'node:net';
import { decryptField, encryptField } from './crypto.ts';
import { db, getVictimSnapshot, insertAuditLog } from './db.ts';

function resolveIncidentCoords(inc: Record<string, unknown>): { latitude: number; longitude: number } {
  const fallbackLat = Number(inc.latitude ?? 0);
  const fallbackLon = Number(inc.longitude ?? 0);
  if (!inc.coords_enc) return { latitude: fallbackLat, longitude: fallbackLon };
  const parsed = JSON.parse(
    decryptField(String(inc.coords_enc), `incidents|${String(inc.incident_id)}|${String(inc.organization_id)}|coords`),
  ) as { latitude?: number; longitude?: number };
  if (
    typeof parsed.latitude !== 'number' ||
    typeof parsed.longitude !== 'number' ||
    !Number.isFinite(parsed.latitude) ||
    !Number.isFinite(parsed.longitude) ||
    parsed.latitude < -90 ||
    parsed.latitude > 90 ||
    parsed.longitude < -180 ||
    parsed.longitude > 180
  ) {
    throw new Error('Encrypted GPS coordinate verification failed.');
  }
  return {
    latitude: parsed.latitude,
    longitude: parsed.longitude,
  };
}

// --- CrashSense Engine ---
const DEFAULT_ACCEL_SPIKE_MS2 = 16.0;
const DEFAULT_ACCEL_SEVERE_MS2 = 30.0;
const DEFAULT_GYRO_ROLLOVER_RAD_S = 3.2;
const DEFAULT_SPEED_DROP_KMH = 28.0;
const MIN_SAMPLING_MS = 5.0;
const MAX_SAMPLING_MS = 1000.0;
const MAX_GPS_AGE_SECONDS = 60.0;
const MAX_GPS_ACCURACY_METERS = 100.0;

export type CrashClassification =
  | 'NORMAL'
  | 'POSSIBLE_CRASH'
  | 'MEDIUM_SEVERITY'
  | 'HIGH_SEVERITY'
  | 'CRITICAL'
  | 'MANUAL_SOS'
  | 'INSUFFICIENT_DATA';

export interface CrashSenseInput {
  accelerometer?: { x: number; y: number; z: number; impact_duration_ms?: number; sampling_ms?: number } | null;
  gyroscope?: { x: number; y: number; z: number } | null;
  gps?: { latitude: number; longitude: number; speed?: number; accuracy?: number; age_seconds?: number } | null;
  airbag_status?: string;
  crash_sensor_triggered?: boolean;
  timestamp?: string;
  source?: string;
  idempotency_key?: string;
  thresholds?: {
    accel_spike_ms2?: number;
    accel_severe_ms2?: number;
    gyro_rollover_rad_s?: number;
    speed_kmh?: number;
  };
}

export function evaluateCrashSense(
  payload: CrashSenseInput,
  organizationId: string,
  userId: string | null,
) {
  if (payload.idempotency_key) {
    const existing = db
      .prepare('SELECT * FROM crash_sense_events WHERE idempotency_key = ? AND organization_id = ?')
      .get(payload.idempotency_key, organizationId) as Record<string, unknown> | undefined;
    if (existing) {
      const inc = existing.linked_incident_id
        ? (db.prepare('SELECT * FROM incidents WHERE incident_id = ?').get(String(existing.linked_incident_id)) as
            | Record<string, unknown>
            | undefined)
        : undefined;
      return {
        event: formatCrashEvent(existing),
        linkedIncident: inc ? { ...inc, is_simulation: Boolean(inc.is_simulation), crash_sensor_triggered: Boolean(inc.crash_sensor_triggered) } : null,
        deduplicated: true,
      };
    }
  }

  const missing: string[] = [];
  const warnings: string[] = [];
  const signals: string[] = [];

  const tsDate = payload.timestamp ? new Date(payload.timestamp) : null;
  const validTimestamp = Boolean(tsDate && !Number.isNaN(tsDate.getTime()));
  if (!validTimestamp) {
    warnings.push('Invalid or missing event timestamp.');
  } else if (tsDate) {
    const packetAgeSec = (Date.now() - tsDate.getTime()) / 1000;
    if (packetAgeSec > 300) {
      warnings.push(`Delayed telemetry packet (${Math.round(packetAgeSec)}s old > 300s threshold).`);
    }
  }

  const accel = payload.accelerometer;
  let samplingConsistent = true;
  let accelInvalid = false;
  if (!accel) {
    missing.push('accelerometer');
  } else {
    if (!Number.isFinite(accel.x) || !Number.isFinite(accel.y) || !Number.isFinite(accel.z)) {
      accelInvalid = true;
      warnings.push('Corrupt non-finite accelerometer axes.');
    }
    if (
      accel.sampling_ms !== undefined &&
      (!Number.isFinite(accel.sampling_ms) || accel.sampling_ms < MIN_SAMPLING_MS || accel.sampling_ms > MAX_SAMPLING_MS)
    ) {
      samplingConsistent = false;
      warnings.push(`Sampling interval (${accel.sampling_ms}ms) outside 5–1000ms validation range.`);
    }
  }

  const gyro = payload.gyroscope;
  let gyroInvalid = false;
  if (!gyro) {
    missing.push('gyroscope');
  } else if (!Number.isFinite(gyro.x) || !Number.isFinite(gyro.y) || !Number.isFinite(gyro.z)) {
    gyroInvalid = true;
    warnings.push('Corrupt non-finite gyroscope axes.');
  }

  const gps = payload.gps;
  let gpsStale = false;
  let gpsAccurate = false;
  let gpsOutOfBounds = false;
  if (!gps) {
    missing.push('gps');
  } else {
    if (
      !Number.isFinite(gps.latitude) ||
      !Number.isFinite(gps.longitude) ||
      gps.latitude < -90 ||
      gps.latitude > 90 ||
      gps.longitude < -180 ||
      gps.longitude > 180
    ) {
      gpsOutOfBounds = true;
      warnings.push('GPS coordinates invalid or outside lat/lon bounds.');
    }
    if ((gps.age_seconds ?? 0) > MAX_GPS_AGE_SECONDS) {
      gpsStale = true;
      warnings.push(`Stale GPS fix (${gps.age_seconds}s > ${MAX_GPS_AGE_SECONDS}s).`);
    }
    if (gps.accuracy !== undefined && Number.isFinite(gps.accuracy) && gps.accuracy > 0 && gps.accuracy <= MAX_GPS_ACCURACY_METERS) {
      gpsAccurate = true;
    } else {
      warnings.push(`GPS accuracy missing or exceeds ${MAX_GPS_ACCURACY_METERS}m threshold.`);
    }
  }

  const airbag = (payload.airbag_status || 'UNKNOWN').toUpperCase();
  // Spec rule: UNKNOWN must NEVER be treated as NOT_DEPLOYED.
  if (airbag === 'UNKNOWN') {
    missing.push('airbag_telemetry');
  }

  const accelSpikeThreshold = payload.thresholds?.accel_spike_ms2 ?? DEFAULT_ACCEL_SPIKE_MS2;
  const accelSevereThreshold = payload.thresholds?.accel_severe_ms2 ?? DEFAULT_ACCEL_SEVERE_MS2;
  const gyroRolloverThreshold = payload.thresholds?.gyro_rollover_rad_s ?? DEFAULT_GYRO_ROLLOVER_RAD_S;
  const speedDropThreshold = payload.thresholds?.speed_kmh ?? DEFAULT_SPEED_DROP_KMH;

  let score = 0;
  let accelDelta = 0;
  let rotMag = 0;

  if (accel && !accelInvalid) {
    const mag = Math.sqrt(accel.x ** 2 + accel.y ** 2 + accel.z ** 2);
    accelDelta = Math.abs(mag - 9.81);
    if (accelDelta >= accelSevereThreshold) {
      score += 36;
      signals.push(`Severe impact spike (Δ${accelDelta.toFixed(1)} m/s²)`);
    } else if (accelDelta >= accelSpikeThreshold * 1.4) {
      score += 26;
      signals.push(`Medium-high impact spike (Δ${accelDelta.toFixed(1)} m/s²)`);
    } else if (accelDelta >= accelSpikeThreshold) {
      score += 18;
      signals.push(`Moderate deceleration/impact (Δ${accelDelta.toFixed(1)} m/s²)`);
    } else if (accelDelta >= 8.0) {
      score += 8;
      signals.push(`Hard braking delta (Δ${accelDelta.toFixed(1)} m/s²)`);
    }
    if ((accel.impact_duration_ms ?? 0) >= 40 && accelDelta >= accelSpikeThreshold) {
      score += 10;
      signals.push(`Sustained crash pulse (${accel.impact_duration_ms} ms)`);
    }
  }

  if (gyro && !gyroInvalid) {
    rotMag = Math.sqrt(gyro.x ** 2 + gyro.y ** 2 + gyro.z ** 2);
    if (rotMag >= gyroRolloverThreshold) {
      score += 24;
      signals.push(`Rollover angular rate (${rotMag.toFixed(2)} rad/s)`);
    } else if (rotMag >= gyroRolloverThreshold * 0.55) {
      score += 12;
      signals.push(`Elevated yaw/roll (${rotMag.toFixed(2)} rad/s)`);
    } else if (rotMag >= 0.8) {
      score += 4;
      signals.push(`Minor angular shift (${rotMag.toFixed(2)} rad/s)`);
    }
  }

  const speed = gps?.speed ?? 0;
  if (speed >= speedDropThreshold && score >= 18) {
    score += 12;
    signals.push(`High pre-impact velocity (${speed.toFixed(1)} km/h)`);
  }

  const crashSensorTriggered = Boolean(payload.crash_sensor_triggered);
  if (crashSensorTriggered) {
    score += 22;
    signals.push('Hardware crash sensor trigger reported');
  }

  if (airbag === 'DEPLOYED') {
    score += 34;
    signals.push('Airbag status: DEPLOYED');
  }

  // False-positive guard: single short low-duration accel bump with low gyro and no airbag/crash sensor
  if (
    accel &&
    !accelInvalid &&
    accelDelta < 22 &&
    rotMag < 1.2 &&
    airbag !== 'DEPLOYED' &&
    !crashSensorTriggered &&
    (accel.impact_duration_ms ?? 0) < 25 &&
    score > 20
  ) {
    score = Math.max(0, score - 14);
    warnings.push('Short-duration bump suppressed by multi-axis false-positive filter.');
  }

  score = Math.min(100, Number(score.toFixed(1)));
  const isManualSos = payload.source === 'manual_sos';
  const isSim = payload.source === 'simulated' || payload.source === 'manual';

  let classification: CrashClassification;
  if (isManualSos) {
    classification = 'MANUAL_SOS';
    score = Math.max(score, 90);
    signals.push('User-initiated Manual SOS');
  } else if (
    !validTimestamp ||
    !accel ||
    accelInvalid ||
    gyroInvalid ||
    !gps ||
    gpsOutOfBounds ||
    !samplingConsistent ||
    gpsStale ||
    !gpsAccurate
  ) {
    classification = 'INSUFFICIENT_DATA';
  } else if (score >= 78 || (airbag === 'DEPLOYED' && score >= 55)) {
    classification = 'CRITICAL';
  } else if (score >= 62) {
    classification = 'HIGH_SEVERITY';
  } else if (score >= 44) {
    classification = 'MEDIUM_SEVERITY';
  } else if (score >= 28) {
    classification = 'POSSIBLE_CRASH';
  } else {
    classification = 'NORMAL';
  }

  const confidence =
    classification === 'INSUFFICIENT_DATA'
      ? 0.25
      : Number(Math.min(0.99, Math.max(0.35, 0.52 + signals.length * 0.1 - missing.length * 0.06)).toFixed(2));

  const uncertaintyNote =
    missing.length > 0 || warnings.length > 0
      ? `Missing/uncertain signals: ${[...missing, ...warnings].join(' | ')}`
      : 'All primary CrashSense validation checks passed.';

  const eventId = `CS-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  let confirmationStatus = 'NONE';
  let confirmationDeadlineAt: string | null = null;
  let requiresManualConfirmation = false;
  let linkedIncidentId: string | null = null;
  let linkedIncident: Record<string, unknown> | null = null;

  if (classification === 'CRITICAL' || classification === 'HIGH_SEVERITY' || classification === 'MANUAL_SOS') {
    confirmationStatus = 'ESCALATED';
    linkedIncidentId = `INC-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const priority = classification === 'HIGH_SEVERITY' ? 'HIGH' : 'CRITICAL';
    const incObj = {
      incident_id: linkedIncidentId,
      organization_id: organizationId,
      victim_user_id: userId,
      status: 'INCIDENT_CREATED',
      priority,
      latitude: gps?.latitude ?? 0,
      longitude: gps?.longitude ?? 0,
      speed,
      impact_score: score,
      airbag_status: airbag.toLowerCase(),
      crash_sensor_triggered: crashSensorTriggered ? 1 : 0,
      source: isManualSos ? 'manual_sos' : `crash_sense_${payload.source || 'sim'}`,
      is_simulation: isSim ? 1 : 0,
      disclaimer: isSim
        ? 'CrashSense simulator escalation — verify before real emergency dispatch.'
        : 'CrashSense telemetry escalation.',
      assigned_ambulance_id: null,
      assigned_hospital_id: null,
      notes: `CrashSense Event ${eventId} (${classification}, score ${score}/100)`,
      created_at: now,
      updated_at: now,
    };
    db.prepare(
      `INSERT INTO incidents (
        incident_id, organization_id, victim_user_id, status, priority, latitude, longitude, speed, impact_score,
        airbag_status, crash_sensor_triggered, source, is_simulation, disclaimer, assigned_ambulance_id, assigned_hospital_id,
        notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      incObj.incident_id,
      incObj.organization_id,
      incObj.victim_user_id,
      incObj.status,
      incObj.priority,
      incObj.latitude,
      incObj.longitude,
      incObj.speed,
      incObj.impact_score,
      incObj.airbag_status,
      incObj.crash_sensor_triggered,
      incObj.source,
      incObj.is_simulation,
      incObj.disclaimer,
      incObj.assigned_ambulance_id,
      incObj.assigned_hospital_id,
      incObj.notes,
      incObj.created_at,
      incObj.updated_at,
    );
    linkedIncident = {
      ...incObj,
      is_simulation: Boolean(incObj.is_simulation),
      crash_sensor_triggered: Boolean(incObj.crash_sensor_triggered),
      victim_snapshot: getVictimSnapshot(userId),
    };
  } else if (classification === 'MEDIUM_SEVERITY' || classification === 'POSSIBLE_CRASH') {
    requiresManualConfirmation = true;
    confirmationStatus = 'PENDING_CONFIRMATION';
    const windowMs = classification === 'MEDIUM_SEVERITY' ? 60_000 : 90_000;
    confirmationDeadlineAt = new Date(Date.now() + windowMs).toISOString();
  }

  db.prepare(
    `INSERT INTO crash_sense_events (
      event_id, organization_id, idempotency_key, user_id, is_simulation, classification, score, confidence,
      contributing_signals_json, missing_signals_json, warnings_json, uncertainty_note,
      requires_manual_confirmation, confirmation_status, confirmation_deadline_at, linked_incident_id,
      latitude, longitude, gps_accuracy, payload_json, timestamp
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    eventId,
    organizationId,
    payload.idempotency_key || eventId,
    userId,
    isSim ? 1 : 0,
    classification,
    score,
    confidence,
    JSON.stringify(signals),
    JSON.stringify(missing),
    JSON.stringify(warnings),
    uncertaintyNote,
    requiresManualConfirmation ? 1 : 0,
    confirmationStatus,
    confirmationDeadlineAt,
    linkedIncidentId,
    gps?.latitude ?? null,
    gps?.longitude ?? null,
    gps?.accuracy ?? null,
    JSON.stringify(payload),
    now,
  );

  insertAuditLog(
    organizationId,
    'CRASHSENSE_EVALUATED',
    eventId,
    userId || 'anonymous',
    `Classification=${classification}, score=${score}, linked=${linkedIncidentId || 'none'}`,
  );

  const row = db.prepare('SELECT * FROM crash_sense_events WHERE event_id = ?').get(eventId) as Record<string, unknown>;
  return { event: formatCrashEvent(row), linkedIncident, deduplicated: false };
}

export function formatCrashEvent(row: Record<string, unknown>) {
  return {
    event_id: String(row.event_id),
    organization_id: String(row.organization_id),
    user_id: row.user_id ? String(row.user_id) : null,
    is_simulation: Boolean(row.is_simulation),
    classification: String(row.classification) as CrashClassification,
    score: Number(row.score),
    confidence: Number(row.confidence),
    contributing_signals: JSON.parse(String(row.contributing_signals_json || '[]')),
    missing_signals: JSON.parse(String(row.missing_signals_json || '[]')),
    warnings: JSON.parse(String(row.warnings_json || '[]')),
    uncertainty_note: String(row.uncertainty_note),
    requires_manual_confirmation: Boolean(row.requires_manual_confirmation),
    confirmation_status: String(row.confirmation_status),
    confirmation_deadline_at: row.confirmation_deadline_at ? String(row.confirmation_deadline_at) : null,
    linked_incident_id: row.linked_incident_id ? String(row.linked_incident_id) : null,
    latitude: row.latitude !== null ? Number(row.latitude) : null,
    longitude: row.longitude !== null ? Number(row.longitude) : null,
    gps_accuracy: row.gps_accuracy !== null ? Number(row.gps_accuracy) : null,
    timestamp: String(row.timestamp),
  };
}

// --- SafeRoute Engine (Google Routes API -> OSRM -> Local A* Road Graph -> Haversine) ---
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return Number((2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(3));
}

function decodePolyline(encoded: string): Array<[number, number]> {
  const points: Array<[number, number]> = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let b: number;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;
    points.push([lat / 1e5, lng / 1e5]);
  }
  return points;
}

// Curated arterial road graph nodes for Bengaluru Central/East & Chennai OMR/NH45
interface RoadNode {
  id: string;
  lat: number;
  lon: number;
  neighbors: string[];
}

const ARTERIAL_GRAPH: RoadNode[] = [
  { id: 'BLR_MAJESTIC', lat: 12.9767, lon: 77.5713, neighbors: ['BLR_CORPORATION', 'BLR_SHIVAJINAGAR'] },
  { id: 'BLR_CORPORATION', lat: 12.9682, lon: 77.5871, neighbors: ['BLR_MAJESTIC', 'BLR_KASTURBA', 'BLR_SHANTINAGAR'] },
  { id: 'BLR_KASTURBA', lat: 12.9716, lon: 77.5946, neighbors: ['BLR_CORPORATION', 'BLR_MGROAD', 'BLR_SHIVAJINAGAR', 'BLR_RICHMOND'] },
  { id: 'BLR_MGROAD', lat: 12.9756, lon: 77.6066, neighbors: ['BLR_KASTURBA', 'BLR_TRINITY', 'BLR_SHIVAJINAGAR', 'BLR_RICHMOND'] },
  { id: 'BLR_SHIVAJINAGAR', lat: 12.9857, lon: 77.6057, neighbors: ['BLR_MAJESTIC', 'BLR_KASTURBA', 'BLR_MGROAD', 'BLR_ULSOOR'] },
  { id: 'BLR_RICHMOND', lat: 12.9657, lon: 77.6012, neighbors: ['BLR_CORPORATION', 'BLR_KASTURBA', 'BLR_MGROAD', 'BLR_DOMLUR'] },
  { id: 'BLR_SHANTINAGAR', lat: 12.9548, lon: 77.5985, neighbors: ['BLR_CORPORATION', 'BLR_KORAMANGALA'] },
  { id: 'BLR_TRINITY', lat: 12.9731, lon: 77.6170, neighbors: ['BLR_MGROAD', 'BLR_ULSOOR', 'BLR_INDIRANAGAR', 'BLR_DOMLUR'] },
  { id: 'BLR_ULSOOR', lat: 12.9817, lon: 77.6285, neighbors: ['BLR_SHIVAJINAGAR', 'BLR_TRINITY', 'BLR_INDIRANAGAR'] },
  { id: 'BLR_INDIRANAGAR', lat: 12.9784, lon: 77.6408, neighbors: ['BLR_TRINITY', 'BLR_ULSOOR', 'BLR_DOMLUR'] },
  { id: 'BLR_DOMLUR', lat: 12.9610, lon: 77.6387, neighbors: ['BLR_RICHMOND', 'BLR_TRINITY', 'BLR_INDIRANAGAR', 'BLR_KORAMANGALA'] },
  { id: 'BLR_KORAMANGALA', lat: 12.9352, lon: 77.6245, neighbors: ['BLR_SHANTINAGAR', 'BLR_DOMLUR'] },
  // Chennai OMR / NH45 corridor
  { id: 'CHN_GUINDY', lat: 13.0067, lon: 80.2206, neighbors: ['CHN_ADYAR', 'CHN_VELACHERY'] },
  { id: 'CHN_ADYAR', lat: 13.0012, lon: 80.2565, neighbors: ['CHN_GUINDY', 'CHN_THIRUVANMIYUR'] },
  { id: 'CHN_VELACHERY', lat: 12.9815, lon: 80.2180, neighbors: ['CHN_GUINDY', 'CHN_TARAMANI'] },
  { id: 'CHN_TARAMANI', lat: 12.9860, lon: 80.2433, neighbors: ['CHN_VELACHERY', 'CHN_THIRUVANMIYUR', 'CHN_PERUNGUDI'] },
  { id: 'CHN_THIRUVANMIYUR', lat: 12.9830, lon: 80.2594, neighbors: ['CHN_ADYAR', 'CHN_TARAMANI', 'CHN_PERUNGUDI'] },
  { id: 'CHN_PERUNGUDI', lat: 12.9654, lon: 80.2461, neighbors: ['CHN_TARAMANI', 'CHN_THIRUVANMIYUR', 'CHN_SHOLINGANALLUR'] },
  { id: 'CHN_SHOLINGANALLUR', lat: 12.9010, lon: 80.2279, neighbors: ['CHN_PERUNGUDI'] },
];

const GRAPH_MAP = new Map(ARTERIAL_GRAPH.map((n) => [n.id, n]));

function runAStarRoadGraph(oLat: number, oLon: number, dLat: number, dLon: number) {
  let startNode: RoadNode | null = null;
  let endNode: RoadNode | null = null;
  let bestStartDist = Infinity;
  let bestEndDist = Infinity;

  for (const node of ARTERIAL_GRAPH) {
    const ds = haversineKm(oLat, oLon, node.lat, node.lon);
    if (ds < bestStartDist) {
      bestStartDist = ds;
      startNode = node;
    }
    const de = haversineKm(dLat, dLon, node.lat, node.lon);
    if (de < bestEndDist) {
      bestEndDist = de;
      endNode = node;
    }
  }

  if (!startNode || !endNode || bestStartDist > 12 || bestEndDist > 12) {
    return null;
  }

  const openSet = new Set<string>([startNode.id]);
  const cameFrom = new Map<string, string>();
  const gScore = new Map<string, number>([[startNode.id, 0]]);
  const fScore = new Map<string, number>([
    [startNode.id, haversineKm(startNode.lat, startNode.lon, endNode.lat, endNode.lon)],
  ]);

  while (openSet.size > 0) {
    let currentId = '';
    let lowestF = Infinity;
    for (const id of openSet) {
      const f = fScore.get(id) ?? Infinity;
      if (f < lowestF) {
        lowestF = f;
        currentId = id;
      }
    }
    if (currentId === endNode.id) {
      const pathNodes: RoadNode[] = [];
      let curr: string | undefined = currentId;
      while (curr) {
        const node = GRAPH_MAP.get(curr);
        if (node) pathNodes.unshift(node);
        curr = cameFrom.get(curr);
      }
      const geometry: Array<[number, number]> = [[oLat, oLon]];
      for (const n of pathNodes) geometry.push([n.lat, n.lon]);
      geometry.push([dLat, dLon]);

      let totalKm = 0;
      for (let i = 1; i < geometry.length; i++) {
        totalKm += haversineKm(geometry[i - 1][0], geometry[i - 1][1], geometry[i][0], geometry[i][1]);
      }
      const dist = Number(totalKm.toFixed(3));
      const eta = Math.max(1.2, Number(((dist / 32.0) * 60).toFixed(1)));
      return {
        distance_km: dist,
        eta_minutes: eta,
        route_geometry: geometry,
      };
    }

    openSet.delete(currentId);
    const current = GRAPH_MAP.get(currentId)!;
    for (const neighborId of current.neighbors) {
      const neighbor = GRAPH_MAP.get(neighborId);
      if (!neighbor) continue;
      const tentativeG =
        (gScore.get(currentId) ?? Infinity) + haversineKm(current.lat, current.lon, neighbor.lat, neighbor.lon);
      if (tentativeG < (gScore.get(neighborId) ?? Infinity)) {
        cameFrom.set(neighborId, currentId);
        gScore.set(neighborId, tentativeG);
        fScore.set(neighborId, tentativeG + haversineKm(neighbor.lat, neighbor.lon, endNode.lat, endNode.lon));
        openSet.add(neighborId);
      }
    }
  }
  return null;
}

export async function computeRoute(
  oLat: number,
  oLon: number,
  dLat: number,
  dLon: number,
): Promise<{
  distance_km: number;
  eta_minutes: number;
  route_provider: string;
  eta_source: 'live_traffic' | 'road_network' | 'estimated_fallback';
  is_fallback: boolean;
  fallback_reason?: string;
  route_geometry: Array<[number, number]>;
  alternative_routes: Array<{ label: string; distance_km: number; eta_minutes: number; provider: string }>;
}> {
  if (
    !Number.isFinite(oLat) ||
    !Number.isFinite(oLon) ||
    !Number.isFinite(dLat) ||
    !Number.isFinite(dLon) ||
    oLat < -90 ||
    oLat > 90 ||
    dLat < -90 ||
    dLat > 90 ||
    oLon < -180 ||
    oLon > 180 ||
    dLon < -180 ||
    dLon > 180
  ) {
    throw new RangeError('Invalid route origin or destination coordinates.');
  }

  let fallbackReason = 'external_routing_unconfigured';

  // 1. Google Maps Routes API (traffic-aware) if API key is configured
  const googleKey = (process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();
  if (googleKey && googleKey !== 'MY_GOOGLE_MAPS_API_KEY') {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': googleKey,
          'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.description',
        },
        body: JSON.stringify({
          origin: { location: { latLng: { latitude: oLat, longitude: oLon } } },
          destination: { location: { latLng: { latitude: dLat, longitude: dLon } } },
          travelMode: 'DRIVE',
          routingPreference: 'TRAFFIC_AWARE',
          computeAlternativeRoutes: true,
        }),
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = (await res.json()) as {
          routes?: Array<{
            distanceMeters?: number;
            duration?: string;
            description?: string;
            polyline?: { encodedPolyline?: string };
          }>;
        };
        const encoded = data.routes?.[0]?.polyline?.encodedPolyline;
        if (data.routes && encoded) {
          const primary = data.routes[0];
          const durSec = Number(String(primary.duration || '0s').replace('s', ''));
          if (Number.isFinite(durSec) && durSec > 0 && Number.isFinite(primary.distanceMeters)) {
            const distKm = Number(((primary.distanceMeters || 0) / 1000).toFixed(3));
            const coords = decodePolyline(encoded);
            const alts = data.routes.slice(1).map((r, idx) => ({
              label: r.description || `Alt Route ${idx + 1}`,
              distance_km: Number(((r.distanceMeters || 0) / 1000).toFixed(3)),
              eta_minutes: Math.max(1.0, Number(((Number(String(r.duration || '60s').replace('s', '')) || 60) / 60).toFixed(1))),
              provider: 'google_routes_traffic',
            }));
            if (coords.length > 0) {
              return {
                distance_km: distKm,
                eta_minutes: Math.max(0.5, Number((durSec / 60).toFixed(1))),
                route_provider: 'google_routes_traffic',
                eta_source: 'live_traffic',
                is_fallback: false,
                route_geometry: coords,
                alternative_routes: alts,
              };
            }
          }
        }
        fallbackReason = 'google_routes_empty_or_invalid';
      } else {
        fallbackReason = `google_routes_http_${res.status}`;
      }
    } catch {
      fallbackReason = 'google_routes_unavailable_or_timeout';
    }
  }

  // 2. OSRM road network routing
  const osrmBase = (process.env.SAFEROUTE_OSRM_URL || 'https://router.project-osrm.org').replace(/\/$/, '');
  const isProd = (process.env.RESCUENET_ENV || 'development').trim().toLowerCase() === 'production';
  try {
    const parsed = new URL(osrmBase);
    const isLocalTestHost = !isProd && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
    if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLocalTestHost)) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const url = `${osrmBase}/route/v1/driving/${oLon},${oLat};${dLon},${dLat}?overview=full&geometries=geojson&alternatives=true`;
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (res.ok) {
        const data = (await res.json()) as {
          code?: string;
          routes?: Array<{ distance: number; duration: number; geometry?: { coordinates?: number[][] } }>;
        };
        if (
          data.code === 'Ok' &&
          data.routes &&
          data.routes[0] &&
          Number.isFinite(data.routes[0].distance) &&
          Number.isFinite(data.routes[0].duration) &&
          data.routes[0].distance >= 0 &&
          data.routes[0].duration >= 0
        ) {
          const r = data.routes[0];
          const coords = (r.geometry?.coordinates || []).map(([lon, lat]) => [lat, lon] as [number, number]);
          const alts = data.routes.slice(1).map((alt, idx) => ({
            label: `OSRM Alt ${idx + 1}`,
            distance_km: Number((alt.distance / 1000).toFixed(3)),
            eta_minutes: Math.max(0.5, Number((alt.duration / 60).toFixed(1))),
            provider: 'osrm',
          }));
          if (coords.length > 0) {
            return {
              distance_km: Number((r.distance / 1000).toFixed(3)),
              eta_minutes: Math.max(0.5, Number((r.duration / 60).toFixed(1))),
              route_provider: 'osrm',
              eta_source: 'road_network',
              is_fallback: false,
              route_geometry: coords,
              alternative_routes: alts,
            };
          }
        }
        fallbackReason = data.code ? `osrm_${data.code}` : 'osrm_invalid_response';
      } else {
        fallbackReason = `osrm_http_${res.status}`;
      }
    }
  } catch {
    fallbackReason = 'osrm_unavailable_or_timeout';
  }

  // 3. Local A* arterial road graph (explicitly marked fallback without live traffic)
  const astar = runAStarRoadGraph(oLat, oLon, dLat, dLon);
  if (astar) {
    const straight = haversineKm(oLat, oLon, dLat, dLon);
    return {
      distance_km: astar.distance_km,
      eta_minutes: astar.eta_minutes,
      route_provider: 'local_astar_road_graph',
      eta_source: 'estimated_fallback',
      is_fallback: true,
      fallback_reason: fallbackReason,
      route_geometry: astar.route_geometry,
      alternative_routes: [
        {
          label: 'Straight-line baseline (no roads)',
          distance_km: straight,
          eta_minutes: Math.max(1.0, Number(((straight / 38.0) * 60).toFixed(1))),
          provider: 'haversine_fallback',
        },
      ],
    };
  }

  // 4. Haversine distance fallback
  const dist = haversineKm(oLat, oLon, dLat, dLon);
  const eta = Math.max(1.0, Number(((dist / 38.0) * 60).toFixed(1)));
  return {
    distance_km: dist,
    eta_minutes: eta,
    route_provider: 'haversine_fallback',
    eta_source: 'estimated_fallback',
    is_fallback: true,
    fallback_reason: fallbackReason,
    route_geometry: [
      [oLat, oLon],
      [dLat, dLon],
    ],
    alternative_routes: [],
  };
}

export interface BestAmbulanceCandidate {
  ambulance_id: string;
  organization_id: string;
  callsign: string;
  status: string;
  latitude: number;
  longitude: number;
  driver_name: string;
  updated_at: string;
  distance_km: number;
}

export interface BestHospitalCandidate {
  hospital_id: string;
  organization_id: string;
  name: string;
  address: string;
  zone: string;
  contact_phone: string;
  latitude: number;
  longitude: number;
  readiness: string;
  ed_status: string;
  trauma_level: string;
  specialties: string;
  total_beds: number;
  available_beds: number;
  icu_total: number;
  icu_available: number;
  trauma_bays_total: number;
  trauma_bays_available: number;
  ventilators_available: number;
  oxygen_available: number;
  ot_available: number;
  blood_bank_available: number;
  updated_at: string;
  distance_km: number;
  rank_score: number;
}

export function findBestAmbulance(
  organizationId: string,
  lat: number,
  lon: number,
  excludeIds: string[] = [],
): BestAmbulanceCandidate | null {
  const rows = db
    .prepare("SELECT * FROM ambulances WHERE organization_id = ? AND status = 'AVAILABLE'")
    .all(organizationId) as unknown as Array<Omit<BestAmbulanceCandidate, 'distance_km'>>;
  const candidates = rows
    .filter((r) => !excludeIds.includes(String(r.ambulance_id)))
    .map((r) => ({
      ...r,
      distance_km: haversineKm(lat, lon, Number(r.latitude), Number(r.longitude)),
    }))
    .sort((a, b) => a.distance_km - b.distance_km);
  return candidates[0] || null;
}

export function findBestHospital(
  organizationId: string,
  lat: number,
  lon: number,
  excludeIds: string[] = [],
): BestHospitalCandidate | null {
  const rows = db
    .prepare("SELECT * FROM hospitals WHERE organization_id = ? AND readiness != 'DIVERT' AND ed_status != 'DIVERT'")
    .all(organizationId) as unknown as Array<Omit<BestHospitalCandidate, 'distance_km' | 'rank_score'>>;
  const candidates = rows
    .filter((r) => !excludeIds.includes(String(r.hospital_id)))
    .map((r) => {
      const dist = haversineKm(lat, lon, Number(r.latitude), Number(r.longitude));
      const readinessBonus = r.readiness === 'READY' ? 0 : 4;
      const bedBonus = Number(r.trauma_bays_available) > 0 ? 0 : 3;
      const icuBonus = Number(r.icu_available) > 0 ? 0 : 2;
      return { ...r, distance_km: dist, rank_score: dist + readinessBonus + bedBonus + icuBonus };
    })
    .sort((a, b) => a.rank_score - b.rank_score);
  return candidates[0] || null;
}

export async function recommendHospitals(
  organizationId: string,
  lat: number,
  lon: number,
  incident?: Record<string, unknown> | null,
) {
  const rows = db
    .prepare("SELECT * FROM hospitals WHERE organization_id = ? AND readiness != 'DIVERT' AND ed_status != 'DIVERT'")
    .all(organizationId) as unknown as Array<Omit<BestHospitalCandidate, 'distance_km' | 'rank_score'>>;

  if (rows.length === 0) {
    return [];
  }

  const isCritical = String(incident?.priority || 'HIGH') === 'CRITICAL';
  const results = [];

  for (const r of rows) {
    const route = await computeRoute(lat, lon, Number(r.latitude), Number(r.longitude));
    let suitability = 100 - route.eta_minutes * 1.8;
    const reasons: string[] = [];
    const limitations: string[] = [];

    if (r.readiness === 'READY' && r.ed_status === 'OPEN') {
      suitability += 18;
      reasons.push('ED OPEN & READY');
    } else {
      suitability -= 8;
      limitations.push(`ED ${r.ed_status} / Readiness ${r.readiness}`);
    }

    if (Number(r.trauma_bays_available) > 0) {
      suitability += isCritical ? 20 : 10;
      reasons.push(`${r.trauma_bays_available} trauma bays free`);
    } else {
      suitability -= isCritical ? 25 : 10;
      limitations.push('0 trauma bays currently free');
    }

    if (Number(r.icu_available) > 0) {
      suitability += 12;
      reasons.push(`${r.icu_available} ICU beds`);
    } else {
      suitability -= 10;
      limitations.push('ICU full (0 beds)');
    }

    if (Number(r.ventilators_available) > 0) {
      suitability += 8;
      reasons.push(`${r.ventilators_available} ventilators`);
    } else {
      limitations.push('No ventilators listed');
    }

    if (Number(r.ot_available)) {
      suitability += 6;
      reasons.push('OT available');
    } else {
      limitations.push('OT not available');
    }

    if (Number(r.blood_bank_available)) {
      suitability += 6;
      reasons.push('Blood bank ready');
    } else {
      limitations.push('No blood bank confirmed');
    }

    if (String(r.trauma_level) === 'LEVEL_1_TRAUMA') {
      suitability += 10;
      reasons.push('Level-1 Trauma');
    }

    if (route.is_fallback) {
      limitations.push(`ETA estimated via ${route.route_provider} (no live traffic)`);
    }

    results.push({
      hospital: {
        ...r,
        oxygen_available: Boolean(r.oxygen_available),
        ot_available: Boolean(r.ot_available),
        blood_bank_available: Boolean(r.blood_bank_available),
      },
      distance_km: route.distance_km,
      eta_minutes: route.eta_minutes,
      route_provider: route.route_provider,
      is_fallback: route.is_fallback,
      suitability_score: Number(suitability.toFixed(1)),
      recommendation_reasons: reasons,
      limitations,
    });
  }

  return results.sort((a, b) => b.suitability_score - a.suitability_score);
}

// --- SSRF-Safe External Webhook Check + SMS / Admin Relay Dispatcher ---
function isSafeExternalHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
    if (net.isIP(host)) {
      if (
        host.startsWith('10.') ||
        host.startsWith('127.') ||
        host.startsWith('169.254.') ||
        host.startsWith('192.168.') ||
        host === '::1' ||
        host.startsWith('fc') ||
        host.startsWith('fd')
      ) {
        return false;
      }
      if (host.startsWith('172.')) {
        const second = Number(host.split('.')[1]);
        if (second >= 16 && second <= 31) return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export async function dispatchEmergencySmsNotifications(
  organizationId: string,
  incidentId: string,
  actor: string,
) {
  const inc = db
    .prepare('SELECT * FROM incidents WHERE incident_id = ? AND organization_id = ?')
    .get(incidentId, organizationId) as Record<string, unknown> | undefined;
  if (!inc) return [];

  const victimUserId = inc.victim_user_id ? String(inc.victim_user_id) : null;
  const snapshot = getVictimSnapshot(victimUserId);
  const contacts = victimUserId
    ? (db
        .prepare('SELECT * FROM emergency_contacts WHERE user_id = ? ORDER BY priority_order ASC')
        .all(victimUserId) as Array<Record<string, unknown>>)
    : [];

  const lat = Number(inc.latitude).toFixed(5);
  const lon = Number(inc.longitude).toFixed(5);
  const mapsLink = `https://maps.google.com/?q=${lat},${lon}`;
  const victimLabel = snapshot ? `${snapshot.full_name} (Blood: ${snapshot.blood_group})` : 'Unregistered/Anonymous Victim';
  const now = new Date().toISOString();

  const messageBody = `RESCUENET ALERT [${String(inc.priority)}] ID: ${incidentId} | Victim: ${victimLabel} | Loc: ${lat}, ${lon} | Map: ${mapsLink} | Status: ${String(inc.status)} | Time: ${String(inc.created_at)}`;

  const webhookUrl = (process.env.RESCUENET_SMS_WEBHOOK_URL || '').trim();
  const canLiveWebhook = webhookUrl && isSafeExternalHttpsUrl(webhookUrl);
  const createdRecords: Array<Record<string, unknown>> = [];

  const recipients: Array<{ name: string; phone: string; role: string; channel: string }> = contacts.map((c) => ({
    name: String(c.name),
    phone: String(c.phone),
    role: `EMERGENCY_CONTACT (${String(c.relationship)})`,
    channel: canLiveWebhook ? 'LIVE_WEBHOOK_SMS' : 'SIMULATED_SMS_RELAY',
  }));

  recipients.push({
    name: 'Admin Monitoring Device Relay',
    phone: 'IN_APP_ADMIN_DEVICE',
    role: 'ADMIN_MONITOR',
    channel: 'IN_APP_ADMIN_RELAY',
  });

  const insertStmt = db.prepare(
    `INSERT INTO sms_notifications (
      notification_id, organization_id, incident_id, recipient_name, recipient_phone,
      recipient_role, channel, message_body, maps_link, delivery_status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  for (const r of recipients) {
    const nid = `SMS-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    let status: string = r.channel === 'IN_APP_ADMIN_RELAY' ? 'QUEUED' : 'SENT_SIMULATED';

    if (canLiveWebhook && r.channel === 'LIVE_WEBHOOK_SMS') {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        const resp = await fetch(webhookUrl, {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ to: r.phone, message: messageBody, incident_id: incidentId }),
        });
        clearTimeout(timer);
        status = resp.ok ? 'SENT_LIVE' : 'FAILED';
      } catch {
        status = 'FAILED';
      }
    }

    insertStmt.run(
      nid,
      organizationId,
      incidentId,
      r.name,
      encryptField(r.phone, `sms_notifications|${nid}|${organizationId}|recipient_phone`),
      r.role,
      r.channel,
      encryptField(messageBody, `sms_notifications|${nid}|${organizationId}|message_body`),
      encryptField(mapsLink, `sms_notifications|${nid}|${organizationId}|maps_link`),
      status,
      now,
    );
    createdRecords.push({
      notification_id: nid,
      recipient_name: r.name,
      recipient_phone: r.phone,
      recipient_role: r.role,
      channel: r.channel,
      delivery_status: status,
      maps_link: mapsLink,
      created_at: now,
    });
  }

  insertAuditLog(
    organizationId,
    'SMS_RELAY_DISPATCHED',
    incidentId,
    actor,
    `Prepared ${createdRecords.length} alerts (${canLiveWebhook ? 'webhook' : 'simulated/in-app relay'}).`,
  );

  return createdRecords;
}

// --- RescueMesh Nearby Volunteer Discovery ---
export function discoverAndNotifyVolunteers(organizationId: string, incidentId: string, lat: number, lon: number) {
  const vols = db
    .prepare("SELECT * FROM volunteers WHERE organization_id = ? AND availability = 'ONLINE' AND location_consent = 1")
    .all(organizationId) as Array<Record<string, unknown>>;

  const now = new Date().toISOString();
  const alerted: Array<Record<string, unknown>> = [];
  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO volunteer_assignments (
      assignment_id, organization_id, incident_id, volunteer_id, distance_km, eta_minutes, status, notes, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'NOTIFIED', ?, ?)`,
  );

  const ranked = vols
    .map((v) => {
      const dist = haversineKm(lat, lon, Number(v.latitude), Number(v.longitude));
      return { v, dist };
    })
    .filter(({ dist }) => dist <= 25)
    .sort((a, b) => a.dist - b.dist)
    .slice(0, 5);

  for (const { v, dist } of ranked) {
    const aid = `VASS-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const etaMin = Math.max(1.0, Number(((dist / 15.0) * 60).toFixed(1)));
    insertStmt.run(
      aid,
      organizationId,
      incidentId,
      String(v.volunteer_id),
      dist,
      etaMin,
      'Automatic nearby volunteer discovery (safe first-aid support only).',
      now,
    );
    alerted.push({
      assignment_id: aid,
      volunteer_id: String(v.volunteer_id),
      full_name: String(v.full_name),
      distance_km: dist,
      eta_minutes: etaMin,
    });
  }

  if (alerted.length > 0) {
    insertAuditLog(
      organizationId,
      'VOLUNTEERS_NOTIFIED',
      incidentId,
      'system',
      `Alerted ${alerted.length} online volunteers within 25 km.`,
    );
  }
  return alerted;
}

// --- Autonomous Emergency Orchestrator ---
export const ORCHESTRATION_STAGES = [
  'EMERGENCY_RECEIVED',
  'CRASH_VALIDATION',
  'INCIDENT_CREATED',
  'ADMIN_NOTIFIED',
  'CONTACTS_NOTIFIED',
  'VOLUNTEERS_NOTIFIED',
  'AMBULANCE_SEARCH',
  'AMBULANCE_ASSIGNED',
  'DRIVER_NOTIFIED',
  'DRIVER_ACCEPTED',
  'JOURNEY_STARTED',
  'AMBULANCE_ARRIVED',
  'PATIENT_ASSESSMENT',
  'HOSPITAL_RECOMMENDED',
  'HOSPITAL_SELECTED',
  'HOSPITAL_NOTIFIED',
  'HOSPITAL_ACCEPTED',
  'PATIENT_ONBOARD',
  'HOSPITAL_ARRIVED',
  'HANDOVER_PENDING',
  'HANDOVER_ACKNOWLEDGED',
  'INCIDENT_RESOLVED',
  'FAILED_RETRYABLE',
  'UNASSIGNED',
  'CANCELLED',
] as const;

export function addOrchestrationEvent(
  orchestrationId: string,
  incidentId: string | null,
  fromStage: string | null,
  toStage: string,
  eventType: string,
  actor: string,
  details: string,
) {
  const eventId = `EVT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO orchestration_events (
      event_id, orchestration_id, incident_id, from_stage, to_stage, event_type, actor, details, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(eventId, orchestrationId, incidentId, fromStage, toStage, eventType, actor, details, now);
}

export async function triggerEmergencyOrchestration(params: {
  organizationId: string;
  incidentId: string;
  triggerType: string;
  actor: string;
  crashEventId?: string | null;
  rescueMeshPacketId?: string | null;
  isSimulation?: boolean;
}) {
  const inc = db
    .prepare('SELECT * FROM incidents WHERE incident_id = ? AND organization_id = ?')
    .get(params.incidentId, params.organizationId) as Record<string, unknown> | undefined;
  if (!inc) throw new Error('Incident not found in organization.');

  const existingOrch = db
    .prepare('SELECT orchestration_id FROM orchestration_workflows WHERE incident_id = ?')
    .get(params.incidentId) as { orchestration_id: string } | undefined;
  if (existingOrch) {
    return getOrchestrationWithEvents(existingOrch.orchestration_id);
  }

  const now = new Date().toISOString();
  const orchId = `ORCH-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  const incCoords = resolveIncidentCoords(inc);

  // 1. Dispatch SMS / In-app Admin alerts automatically
  const smsResults = await dispatchEmergencySmsNotifications(params.organizationId, params.incidentId, params.actor);

  // 2. Discover & alert nearby volunteers automatically
  const volunteerAlerts = discoverAndNotifyVolunteers(
    params.organizationId,
    params.incidentId,
    incCoords.latitude,
    incCoords.longitude,
  );

  // 3. Find available ambulance & rank recommended hospitals
  const bestAmb = findBestAmbulance(params.organizationId, incCoords.latitude, incCoords.longitude);
  const rankedHospitals = await recommendHospitals(
    params.organizationId,
    incCoords.latitude,
    incCoords.longitude,
    inc,
  );
  const topHospital = rankedHospitals[0] || null;

  let assignmentId: string | null = null;
  let ambEta: number | null = null;
  let hospEta: number | null = topHospital ? topHospital.eta_minutes : null;
  let stage = 'AMBULANCE_SEARCH';
  let failureReason: string | null = null;

  if (bestAmb) {
    const routeToScene = await computeRoute(
      Number(bestAmb.latitude),
      Number(bestAmb.longitude),
      incCoords.latitude,
      incCoords.longitude,
    );
    ambEta = routeToScene.eta_minutes;
    assignmentId = `RTE-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    db.prepare(
      `INSERT INTO safe_route_assignments (
        assignment_id, organization_id, incident_id, ambulance_id, hospital_id, status,
        route_provider, is_fallback, distance_km, eta_minutes, route_geometry_json, alternative_routes_json, is_simulation, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      assignmentId,
      params.organizationId,
      params.incidentId,
      String(bestAmb.ambulance_id),
      null,
      'DISPATCHED',
      routeToScene.route_provider,
      routeToScene.is_fallback ? 1 : 0,
      routeToScene.distance_km,
      routeToScene.eta_minutes,
      JSON.stringify(routeToScene.route_geometry),
      JSON.stringify(routeToScene.alternative_routes),
      params.isSimulation === false ? 0 : 1,
      now,
    );

    db.prepare("UPDATE ambulances SET status = 'DISPATCHED', updated_at = ? WHERE ambulance_id = ?").run(
      now,
      String(bestAmb.ambulance_id),
    );
    db.prepare(
      `UPDATE incidents SET status = 'DISPATCHED', assigned_ambulance_id = ?, updated_at = ?
       WHERE incident_id = ?`,
    ).run(String(bestAmb.ambulance_id), now, params.incidentId);

    stage = 'DRIVER_NOTIFIED';
  } else {
    stage = 'UNASSIGNED';
    failureReason = 'No available ambulance unit in organization.';
    db.prepare("UPDATE incidents SET status = 'UNASSIGNED', updated_at = ? WHERE incident_id = ?").run(
      now,
      params.incidentId,
    );
  }

  db.prepare(
    `INSERT INTO orchestration_workflows (
      orchestration_id, organization_id, incident_id, crash_event_id, rescue_mesh_packet_id,
      assignment_id, assigned_ambulance_id, assigned_hospital_id, current_stage, previous_stage,
      trigger_type, is_simulation, confirmation_status, ambulance_eta_minutes, hospital_eta_minutes,
      failure_reason, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    orchId,
    params.organizationId,
    params.incidentId,
    params.crashEventId || null,
    params.rescueMeshPacketId || null,
    assignmentId,
    bestAmb ? String(bestAmb.ambulance_id) : null,
    null,
    stage,
    'INCIDENT_CREATED',
    params.triggerType,
    params.isSimulation === false ? 0 : 1,
    'ESCALATED',
    ambEta,
    hospEta,
    failureReason,
    now,
    now,
  );

  addOrchestrationEvent(
    orchId,
    params.incidentId,
    'EMERGENCY_RECEIVED',
    'INCIDENT_CREATED',
    'ORCHESTRATION_STARTED',
    params.actor,
    `Workflow started via ${params.triggerType}. Dispatched ${smsResults.length} contact/admin alerts and notified ${volunteerAlerts.length} nearby volunteers.`,
  );
  addOrchestrationEvent(
    orchId,
    params.incidentId,
    'INCIDENT_CREATED',
    stage,
    bestAmb ? 'AUTO_DISPATCH' : 'DISPATCH_NO_UNIT',
    'system',
    bestAmb
      ? `Notified ${bestAmb.callsign} (${bestAmb.ambulance_id}, ETA ${ambEta}m). Top facility match: ${topHospital ? topHospital.hospital.name : 'awaiting hospital selection'}.`
      : 'No available ambulance in organization; marked UNASSIGNED and alerted Admin.',
  );

  insertAuditLog(
    params.organizationId,
    'ORCHESTRATION_TRIGGERED',
    orchId,
    params.actor,
    `Stage=${stage}, incident=${params.incidentId}, sms=${smsResults.length}, volunteers=${volunteerAlerts.length}`,
  );

  return getOrchestrationWithEvents(orchId);
}

export function getOrchestrationWithEvents(orchestrationId: string) {
  const row = db
    .prepare('SELECT * FROM orchestration_workflows WHERE orchestration_id = ?')
    .get(orchestrationId) as Record<string, unknown> | undefined;
  if (!row) return null;
  const events = db
    .prepare('SELECT * FROM orchestration_events WHERE orchestration_id = ? ORDER BY created_at ASC, rowid ASC')
    .all(orchestrationId) as Array<Record<string, unknown>>;
  return {
    ...row,
    is_simulation: Boolean(row.is_simulation),
    events,
  };
}

export async function escalateExpiredCrashConfirmations(
  onEscalated?: (orgId: string, incidentId: string) => void,
) {
  const now = new Date().toISOString();
  const expired = db
    .prepare(
      `SELECT * FROM crash_sense_events
       WHERE confirmation_status = 'PENDING_CONFIRMATION'
         AND confirmation_deadline_at IS NOT NULL
         AND confirmation_deadline_at <= ?`,
    )
    .all(now) as Array<Record<string, unknown>>;

  for (const row of expired) {
    const orgId = String(row.organization_id);
    const incId = `INC-${now.slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const priority = String(row.classification) === 'MEDIUM_SEVERITY' ? 'HIGH' : 'MEDIUM';

    db.prepare(
      `INSERT INTO incidents (
        incident_id, organization_id, victim_user_id, status, priority, latitude, longitude, speed, impact_score,
        airbag_status, crash_sensor_triggered, source, is_simulation, disclaimer, notes, created_at, updated_at
      ) VALUES (?, ?, ?, 'INCIDENT_CREATED', ?, ?, ?, 0, ?, 'unknown', 0, 'crash_sense_auto_escalated', ?, ?, ?, ?, ?)`,
    ).run(
      incId,
      orgId,
      row.user_id ? String(row.user_id) : null,
      priority,
      Number(row.latitude ?? 0),
      Number(row.longitude ?? 0),
      Number(row.score || 48),
      Number(row.is_simulation),
      'Auto-escalated after safety acknowledgement countdown expired without victim response.',
      `Auto-escalated CrashSense event ${String(row.event_id)} (${String(row.classification)}).`,
      now,
      now,
    );

    db.prepare(
      "UPDATE crash_sense_events SET confirmation_status = 'AUTO_ESCALATED', linked_incident_id = ? WHERE event_id = ?",
    ).run(incId, String(row.event_id));

    await triggerEmergencyOrchestration({
      organizationId: orgId,
      incidentId: incId,
      triggerType: 'COUNTDOWN_TIMEOUT_AUTO_ESCALATED',
      actor: 'system_watchdog',
      crashEventId: String(row.event_id),
      isSimulation: Boolean(row.is_simulation),
    });

    if (onEscalated) onEscalated(orgId, incId);
  }
}
