import { DecryptionError, decryptField, encryptField } from './crypto.ts';
import { db, getUserProfileByRow, getVictimSnapshot, insertSecurityEvent } from './db.ts';

export class CoordinateIntegrityError extends Error {
  constructor(message = 'Encrypted GPS coordinate verification failed.') {
    super(message);
    this.name = 'CoordinateIntegrityError';
  }
}

export function isValidLatLon(lat: unknown, lon: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

export function coarsenCoord(value: number): number {
  return Math.round(value * 100) / 100;
}

export function encryptCoords(latitude: number, longitude: number, aad: string): string {
  if (!isValidLatLon(latitude, longitude)) {
    throw new RangeError('Latitude must be in [-90, 90] and longitude in [-180, 180].');
  }
  return encryptField(JSON.stringify({ latitude, longitude }), aad);
}

export function decryptCoords(
  row: Record<string, unknown>,
  aad: string,
): { latitude: number; longitude: number; source: 'encrypted' | 'legacy_plaintext' } {
  const fallbackLat = Number(row.latitude ?? 0);
  const fallbackLon = Number(row.longitude ?? 0);
  if (!row.coords_enc) {
    return { latitude: fallbackLat, longitude: fallbackLon, source: 'legacy_plaintext' };
  }
  try {
    const parsed = JSON.parse(decryptField(String(row.coords_enc), aad)) as {
      latitude?: number;
      longitude?: number;
    };
    if (!isValidLatLon(parsed.latitude, parsed.longitude)) {
      throw new CoordinateIntegrityError('Decrypted GPS coordinates are out of valid bounds.');
    }
    return {
      latitude: Number(parsed.latitude),
      longitude: Number(parsed.longitude),
      source: 'encrypted',
    };
  } catch (err) {
    if (err instanceof CoordinateIntegrityError) throw err;
    if (err instanceof DecryptionError) {
      throw new CoordinateIntegrityError('Encrypted GPS coordinate authentication failed.');
    }
    throw new CoordinateIntegrityError('Encrypted GPS coordinate payload is malformed.');
  }
}

export type AuthUser = ReturnType<typeof getUserProfileByRow>;

export function assertOrgAccess(user: AuthUser, recordOrgId: string, resourceName: string): boolean {
  if (user.role === 'SUPER_ADMIN') return true;
  if (user.organization_id !== recordOrgId) {
    insertSecurityEvent(
      'TENANT_ACCESS_DENIED',
      `Cross-organization access blocked on ${resourceName} (${recordOrgId}) for user in ${user.organization_id}`,
      user.organization_id,
      user.user_id,
      user.email,
    );
    return false;
  }
  return true;
}

export function resolveVolunteerIdForUser(user: AuthUser): string | null {
  const row = db
    .prepare('SELECT volunteer_id FROM volunteers WHERE user_id = ? AND organization_id = ?')
    .get(user.user_id, user.organization_id) as { volunteer_id: string } | undefined;
  return row?.volunteer_id || user.volunteer_id || null;
}

export function isIncidentAssignedToHospital(
  hospitalId: string,
  incidentId: string,
  organizationId: string,
): boolean {
  const direct = db
    .prepare('SELECT 1 FROM incidents WHERE incident_id = ? AND organization_id = ? AND assigned_hospital_id = ?')
    .get(incidentId, organizationId, hospitalId);
  if (direct) return true;

  const responseRow = db
    .prepare(
      'SELECT 1 FROM hospital_incident_responses WHERE hospital_id = ? AND incident_id = ? AND organization_id = ?',
    )
    .get(hospitalId, incidentId, organizationId);
  return Boolean(responseRow);
}

export function canAccessIncident(user: AuthUser, incidentRow: Record<string, unknown>): boolean {
  const orgId = String(incidentRow.organization_id);
  if (!assertOrgAccess(user, orgId, 'incident')) {
    return false;
  }

  if (user.role === 'SUPER_ADMIN' || user.role === 'ORG_ADMIN' || user.role === 'DISPATCHER') {
    return true;
  }

  const incidentId = String(incidentRow.incident_id);

  if (user.role === 'PUBLIC_USER') {
    return Boolean(incidentRow.victim_user_id && String(incidentRow.victim_user_id) === user.user_id);
  }

  if (user.role === 'VOLUNTEER') {
    const vid = resolveVolunteerIdForUser(user);
    if (!vid) return false;
    const assigned = db
      .prepare('SELECT 1 FROM volunteer_assignments WHERE incident_id = ? AND volunteer_id = ? AND organization_id = ?')
      .get(incidentId, vid, orgId);
    return Boolean(assigned);
  }

  if (user.role === 'AMBULANCE_DRIVER') {
    return Boolean(
      user.ambulance_id &&
        incidentRow.assigned_ambulance_id &&
        String(incidentRow.assigned_ambulance_id) === user.ambulance_id,
    );
  }

  if (user.role === 'HOSPITAL_CLINICIAN' || user.role === 'HOSPITAL_BED_MANAGER') {
    if (!user.hospital_id) return false;
    return isIncidentAssignedToHospital(user.hospital_id, incidentId, orgId);
  }

  return false;
}

export function formatIncidentForUser(user: AuthUser, r: Record<string, unknown>) {
  const canViewExactDetails =
    user.role === 'SUPER_ADMIN' ||
    user.role === 'ORG_ADMIN' ||
    user.role === 'DISPATCHER' ||
    user.role === 'AMBULANCE_DRIVER' ||
    user.role === 'HOSPITAL_CLINICIAN' ||
    (user.role === 'PUBLIC_USER' && String(r.victim_user_id || '') === user.user_id);

  let latitude = coarsenCoord(Number(r.latitude ?? 0));
  let longitude = coarsenCoord(Number(r.longitude ?? 0));
  let coordsSource: 'coarse' | 'encrypted' | 'legacy_plaintext' = 'coarse';
  if (canViewExactDetails) {
    const exact = decryptCoords(r, `incidents|${String(r.incident_id)}|${String(r.organization_id)}|coords`);
    latitude = exact.latitude;
    longitude = exact.longitude;
    coordsSource = exact.source;
  }

  const victimUserId = r.victim_user_id ? String(r.victim_user_id) : null;
  const { coords_enc: _omitCoordsEnc, ...rest } = r;
  return {
    ...rest,
    latitude,
    longitude,
    coords_source: coordsSource,
    is_simulation: Boolean(r.is_simulation),
    crash_sensor_triggered: Boolean(r.crash_sensor_triggered),
    victim_snapshot: canViewExactDetails ? getVictimSnapshot(victimUserId) : null,
  };
}

export function assertHospitalAccess(
  user: AuthUser,
  hospitalId: string,
  hospRow: Record<string, unknown>,
): boolean {
  if (!assertOrgAccess(user, String(hospRow.organization_id), 'hospital')) {
    return false;
  }
  if (user.role === 'SUPER_ADMIN' || user.role === 'ORG_ADMIN' || user.role === 'DISPATCHER') {
    return true;
  }
  if (user.role === 'HOSPITAL_CLINICIAN' || user.role === 'HOSPITAL_BED_MANAGER') {
    if (!user.hospital_id || user.hospital_id !== hospitalId) {
      insertSecurityEvent(
        'HOSPITAL_ACCESS_DENIED',
        `Hospital user ${user.user_id} (${user.hospital_id || 'none'}) attempted access to ${hospitalId}`,
        user.organization_id,
        user.user_id,
        user.email,
      );
      return false;
    }
    return true;
  }
  return false;
}

export function assertVolunteerAssignmentAccess(
  user: AuthUser,
  assignmentRow: Record<string, unknown>,
): boolean {
  if (!assertOrgAccess(user, String(assignmentRow.organization_id), 'volunteer_assignment')) {
    return false;
  }
  if (user.role === 'SUPER_ADMIN' || user.role === 'ORG_ADMIN' || user.role === 'DISPATCHER') {
    return true;
  }
  if (user.role === 'VOLUNTEER') {
    const vid = resolveVolunteerIdForUser(user);
    if (!vid || String(assignmentRow.volunteer_id) !== vid) {
      insertSecurityEvent(
        'VOLUNTEER_ASSIGNMENT_DENIED',
        `Volunteer ${user.user_id} attempted access to assignment ${String(assignmentRow.assignment_id)}`,
        user.organization_id,
        user.user_id,
        user.email,
      );
      return false;
    }
    return true;
  }
  return false;
}

export function assertCrashEventAccess(user: AuthUser, eventRow: Record<string, unknown>): boolean {
  if (!assertOrgAccess(user, String(eventRow.organization_id), 'crash_sense_event')) {
    return false;
  }
  if (user.role === 'SUPER_ADMIN' || user.role === 'ORG_ADMIN' || user.role === 'DISPATCHER') {
    return true;
  }
  if (String(eventRow.user_id || '') !== user.user_id) {
    insertSecurityEvent(
      'CRASHSENSE_ACCESS_DENIED',
      `User ${user.user_id} attempted access to CrashSense event ${String(eventRow.event_id)}`,
      user.organization_id,
      user.user_id,
      user.email,
    );
    return false;
  }
  return true;
}
