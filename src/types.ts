export type PortalKey =
  | 'public'
  | 'volunteer'
  | 'driver'
  | 'command'
  | 'hospital'
  | 'admin'
  | 'workbench';

export type PriorityLevel = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export type IncidentStatus =
  | 'DETECTED'
  | 'VALIDATING'
  | 'CONFIRMED'
  | 'INCIDENT_CREATED'
  | 'SIMULATED_LOGGED'
  | 'WAITING_FOR_ACKNOWLEDGEMENT'
  | 'ACKNOWLEDGED'
  | 'DISPATCHED'
  | 'ON_SCENE'
  | 'AT_HOSPITAL'
  | 'RESOLVED'
  | 'CANCELLED'
  | 'FALSE_ALARM'
  | 'UNASSIGNED';

export type AmbulanceStatus = 'AVAILABLE' | 'DISPATCHED' | 'ON_SCENE' | 'OFFLINE';

export type AirbagStatus = 'DEPLOYED' | 'NOT_DEPLOYED' | 'UNKNOWN';

export type CrashClassification =
  | 'NORMAL'
  | 'POSSIBLE_CRASH'
  | 'MEDIUM_SEVERITY'
  | 'HIGH_SEVERITY'
  | 'CRITICAL'
  | 'MANUAL_SOS'
  | 'INSUFFICIENT_DATA';

export type RescueMeshDeliveryStatus =
  | 'PENDING'
  | 'DISCOVERING'
  | 'RELAYED'
  | 'WAITING_FOR_NETWORK'
  | 'ACKNOWLEDGED'
  | 'EXPIRED'
  | 'FAILED';

export interface Organization {
  organization_id: string;
  name: string;
  region: string;
  created_at: string;
}

export interface UserProfile {
  user_id: string;
  email: string;
  display_name: string;
  organization_id: string;
  role: string;
  permissions: string[];
  ambulance_id: string | null;
  hospital_id: string | null;
  volunteer_id: string | null;
  status: 'ACTIVE' | 'SUSPENDED' | 'LOCKED' | 'DELETED';
  created_at: string;
}

export interface AuthSession {
  access_token: string;
  token_type: 'Bearer';
  expires_at: string;
  user: UserProfile;
}

export interface MedicalProfile {
  user_id: string;
  full_name: string;
  phone: string;
  blood_group: string;
  allergies: string;
  conditions: string;
  medications: string;
  medical_notes: string;
  location_consent: boolean;
  updated_at: string;
}

export interface EmergencyContact {
  contact_id: string;
  user_id: string;
  organization_id: string;
  name: string;
  relationship: string;
  phone: string;
  priority_order: number;
  notify_on_critical: boolean;
  created_at: string;
}

export interface VictimSnapshot {
  full_name: string;
  blood_group: string;
  allergies: string;
  conditions: string;
  medications: string;
  emergency_contacts_count: number;
}

export interface Incident {
  incident_id: string;
  organization_id: string;
  victim_user_id: string | null;
  status: IncidentStatus;
  priority: PriorityLevel;
  latitude: number;
  longitude: number;
  speed: number;
  impact_score: number;
  airbag_status: string;
  crash_sensor_triggered: boolean;
  source: string;
  is_simulation: boolean;
  disclaimer: string;
  assigned_ambulance_id: string | null;
  assigned_hospital_id: string | null;
  notes: string | null;
  victim_snapshot?: VictimSnapshot | null;
  created_at: string;
  updated_at: string;
}

export interface Ambulance {
  ambulance_id: string;
  organization_id: string;
  callsign: string;
  registration_number: string;
  ambulance_type: string;
  capabilities: string;
  contact_phone: string;
  status: AmbulanceStatus;
  latitude: number;
  longitude: number;
  driver_name: string;
  updated_at: string;
}

export interface Hospital {
  hospital_id: string;
  organization_id: string;
  name: string;
  address: string;
  zone: string;
  contact_phone: string;
  latitude: number;
  longitude: number;
  readiness: 'READY' | 'LIMITED' | 'DIVERT';
  ed_status: 'OPEN' | 'BUSY' | 'DIVERT';
  trauma_level: string;
  specialties: string;
  total_beds: number;
  available_beds: number;
  icu_total: number;
  icu_available: number;
  trauma_bays_total: number;
  trauma_bays_available: number;
  ventilators_available: number;
  oxygen_available: boolean;
  ot_available: boolean;
  blood_bank_available: boolean;
  updated_at: string;
}

export interface HospitalRecommendation {
  hospital: Hospital;
  distance_km: number;
  eta_minutes: number;
  route_provider: string;
  is_fallback: boolean;
  suitability_score: number;
  recommendation_reasons: string[];
  limitations: string[];
}

export interface HospitalIncomingCase {
  incident: Incident;
  response_status: 'PENDING' | 'ACKNOWLEDGED' | 'ACCEPTED' | 'REJECTED' | 'ARRIVED';
  rejection_reason: string | null;
  acknowledged_by: string | null;
  responded_by: string | null;
  handover_acknowledged_at: string | null;
  handover_sbar: TraumaHandoverResult['sbar_summary'] | null;
  first_aid_reports?: FirstAidReportRecord[];
  updated_at: string;
}

export interface VolunteerProfile {
  volunteer_id: string;
  user_id: string;
  organization_id: string;
  full_name: string;
  phone: string;
  skills: string;
  verified_responder: boolean;
  availability: 'ONLINE' | 'OFFLINE' | 'BUSY';
  latitude: number;
  longitude: number;
  location_consent: boolean;
  updated_at: string;
}

export interface VolunteerAssignment {
  assignment_id: string;
  organization_id: string;
  incident_id: string;
  volunteer_id: string;
  volunteer_name?: string;
  distance_km: number;
  eta_minutes: number;
  status: 'NOTIFIED' | 'ACCEPTED' | 'REJECTED' | 'ARRIVED' | 'COMPLETED';
  notes: string | null;
  updated_at: string;
  incident?: Incident | null;
}

export interface SmsNotificationRecord {
  notification_id: string;
  organization_id: string;
  incident_id: string;
  recipient_name: string;
  recipient_phone: string;
  recipient_role: string;
  channel: 'SIMULATED_SMS_RELAY' | 'LIVE_WEBHOOK_SMS' | 'IN_APP_ADMIN_RELAY';
  message_body: string;
  maps_link: string;
  delivery_status: 'QUEUED' | 'SENT_SIMULATED' | 'SENT_LIVE' | 'ACKNOWLEDGED' | 'FAILED';
  acknowledged_at: string | null;
  created_at: string;
}

export interface FirstAidReportRecord {
  report_id: string;
  organization_id: string;
  incident_id: string | null;
  reported_by: string;
  language: 'en' | 'ta';
  raw_input: string;
  structured_summary: {
    conscious?: string;
    breathing?: string;
    bleeding?: string;
    trapped?: string;
    spinal_risk?: string;
    concise_condition: string;
  };
  safe_actions: string[];
  emergency_level: string;
  provider: string;
  created_at: string;
}

export interface CrashSenseEvent {
  event_id: string;
  organization_id: string;
  user_id: string | null;
  is_simulation: boolean;
  classification: CrashClassification;
  score: number;
  confidence: number;
  contributing_signals: string[];
  missing_signals: string[];
  warnings: string[];
  uncertainty_note: string;
  requires_manual_confirmation: boolean;
  confirmation_status:
    | 'NONE'
    | 'PENDING_CONFIRMATION'
    | 'CONFIRMED'
    | 'DISMISSED'
    | 'AUTO_ESCALATED'
    | 'ESCALATED';
  confirmation_deadline_at: string | null;
  linked_incident_id: string | null;
  latitude: number | null;
  longitude: number | null;
  gps_accuracy: number | null;
  timestamp: string;
}

export interface RescueMeshPacket {
  packet_id: string;
  organization_id: string;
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
  duplicate_count: number;
  relayed_by: string | null;
  acknowledged_at: string | null;
  encryption_metadata: {
    algorithm: 'AES-256-GCM';
    nonce_b64: string;
    key_id: string;
  };
  ciphertext_b64: string;
}

export interface SafeRouteAssignment {
  assignment_id: string;
  organization_id: string;
  incident_id: string;
  ambulance_id: string;
  hospital_id: string | null;
  status: string;
  route_provider: string;
  is_fallback: boolean;
  distance_km: number;
  eta_minutes: number;
  route_geometry: Array<[number, number]>;
  alternative_routes?: Array<{
    label: string;
    distance_km: number;
    eta_minutes: number;
    provider: string;
  }>;
  is_simulation: boolean;
  updated_at: string;
}

export interface OrchestrationEvent {
  event_id: string;
  orchestration_id: string;
  incident_id: string | null;
  from_stage: string | null;
  to_stage: string;
  event_type: string;
  actor: string;
  details: string;
  created_at: string;
}

export interface OrchestrationWorkflow {
  orchestration_id: string;
  organization_id: string;
  incident_id: string | null;
  crash_event_id: string | null;
  rescue_mesh_packet_id: string | null;
  assignment_id: string | null;
  assigned_ambulance_id: string | null;
  assigned_hospital_id: string | null;
  current_stage: string;
  previous_stage: string | null;
  trigger_type: string;
  is_simulation: boolean;
  confirmation_status: string;
  ambulance_eta_minutes: number | null;
  hospital_eta_minutes: number | null;
  failure_reason: string | null;
  cancellation_reason: string | null;
  created_at: string;
  updated_at: string;
  events: OrchestrationEvent[];
}

export interface AuditLogEntry {
  id: number;
  organization_id: string;
  event_type: string;
  entity_id: string;
  actor: string;
  details: string;
  created_at: string;
}

export interface SecurityEventEntry {
  id: number;
  organization_id: string | null;
  event_type: string;
  user_id: string | null;
  email: string | null;
  details: string;
  created_at: string;
}

export interface RoleMatrixEntry {
  role_name: string;
  description: string;
  permissions: string[];
}

export interface FirstAidResponse {
  emergency_level: 'CRITICAL' | 'URGENT' | 'MODERATE' | 'LOW';
  language: 'en' | 'ta';
  structured_summary: {
    conscious: string;
    breathing: string;
    bleeding: string;
    trapped: string;
    spinal_risk: string;
    concise_condition: string;
  };
  immediate_safe_actions: string[];
  actions_to_avoid: string[];
  red_flags: string[];
  matched_kb_ids: string[];
  unavailable_info_note: string;
  used_fallback: boolean;
  provider: string;
  disclaimer: string;
}

export interface TraumaHandoverResult {
  incident_id: string;
  sbar_summary: {
    situation: string;
    background: string;
    assessment: string;
    recommendation: string;
  };
  priority_cues: string[];
  used_fallback: boolean;
  provider: string;
  uncertainty_note: string;
  disclaimer: string;
}

export interface IncidentSummaryResult {
  incident_id: string;
  executive_summary: string;
  key_facts: string[];
  recommended_next_checks: string[];
  used_fallback: boolean;
  provider: string;
  uncertainty_note: string;
  disclaimer: string;
}

export interface TranslateResult {
  original_text: string;
  translated_text: string;
  source_lang: 'en' | 'ta';
  target_lang: 'en' | 'ta';
  used_fallback: boolean;
  provider: string;
  uncertainty_note: string;
  disclaimer: string;
}
