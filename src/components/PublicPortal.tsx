import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Languages,
  MapPin,
  PhoneCall,
  Radio,
  ShieldAlert,
  Smartphone,
  Trash2,
  UserPlus,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  encryptRescueMeshPayload,
  getStoredMeshKey,
  importAndStoreNonExtractableMeshKey,
  loadOfflineQueue,
  type QueuedRescueMeshItem,
  saveOfflineQueue,
} from '../lib/rescueMeshCrypto';
import type {
  AirbagStatus,
  CrashSenseEvent,
  EmergencyContact,
  FirstAidResponse,
  Incident,
  MedicalProfile,
  OrchestrationWorkflow,
  RescueMeshPacket,
  SmsNotificationRecord,
  TranslateResult,
} from '../types';

interface Props {
  token: string;
  organizationId: string;
  incidents: Incident[];
  workflows: OrchestrationWorkflow[];
  onRefresh: () => void;
}

type SubTab = 'sos' | 'crashsense' | 'profile' | 'rescuemesh' | 'firstaid';

const SIMULATED_PRESETS = [
  {
    id: 'normal_drive',
    label: '1. Normal Drive',
    accel: { x: 0.4, y: 0.2, z: 9.81, impact_duration_ms: 0, sampling_ms: 50 },
    gyro: { x: 0.05, y: 0.03, z: 0.02 },
    speed: 35,
    accuracy: 8,
    age: 2,
    airbag: 'NOT_DEPLOYED' as AirbagStatus,
    crashSensor: false,
  },
  {
    id: 'sudden_braking',
    label: '2. Sudden Braking',
    accel: { x: 11.2, y: 1.4, z: 9.8, impact_duration_ms: 15, sampling_ms: 30 },
    gyro: { x: 0.2, y: 0.1, z: 0.1 },
    speed: 45,
    accuracy: 10,
    age: 2,
    airbag: 'NOT_DEPLOYED' as AirbagStatus,
    crashSensor: false,
  },
  {
    id: 'minor_collision',
    label: '3. Minor Collision',
    accel: { x: 26.8, y: 7.4, z: 9.9, impact_duration_ms: 30, sampling_ms: 25 },
    gyro: { x: 0.9, y: 0.4, z: 0.2 },
    speed: 25,
    accuracy: 14,
    age: 3,
    airbag: 'NOT_DEPLOYED' as AirbagStatus,
    crashSensor: false,
  },
  {
    id: 'medium_collision',
    label: '4. Medium Severity (60s)',
    accel: { x: 33.5, y: 11.0, z: 10.2, impact_duration_ms: 50, sampling_ms: 20 },
    gyro: { x: 2.3, y: 0.9, z: 0.6 },
    speed: 48,
    accuracy: 14,
    age: 4,
    airbag: 'UNKNOWN' as AirbagStatus,
    crashSensor: false,
  },
  {
    id: 'severe_collision',
    label: '5. Severe Collision',
    accel: { x: 44.0, y: 18.0, z: 12.0, impact_duration_ms: 85, sampling_ms: 20 },
    gyro: { x: 3.9, y: 1.5, z: 0.8 },
    speed: 78,
    accuracy: 12,
    age: 3,
    airbag: 'UNKNOWN' as AirbagStatus,
    crashSensor: true,
  },
  {
    id: 'airbag_deployed',
    label: '6. Airbag Deployment',
    accel: { x: 39.2, y: 14.5, z: 11.2, impact_duration_ms: 80, sampling_ms: 20 },
    gyro: { x: 1.6, y: 0.9, z: 0.7 },
    speed: 65,
    accuracy: 12,
    age: 4,
    airbag: 'DEPLOYED' as AirbagStatus,
    crashSensor: true,
  },
  {
    id: 'invalid_sensor',
    label: '7. Invalid Sampling',
    accel: { x: 35.0, y: 10.0, z: 9.8, impact_duration_ms: 40, sampling_ms: 2500 },
    gyro: { x: 1.0, y: 0.5, z: 0.2 },
    speed: 50,
    accuracy: 10,
    age: 3,
    airbag: 'NOT_DEPLOYED' as AirbagStatus,
    crashSensor: false,
  },
  {
    id: 'gps_unavailable',
    label: '8. Poor/Missing GPS',
    accel: { x: 38.0, y: 12.0, z: 9.8, impact_duration_ms: 60, sampling_ms: 20 },
    gyro: { x: 1.8, y: 0.8, z: 0.4 },
    speed: 55,
    accuracy: 250,
    age: 120,
    airbag: 'UNKNOWN' as AirbagStatus,
    crashSensor: false,
  },
  {
    id: 'delayed_sensor',
    label: '9. Delayed GPS (>60s)',
    accel: { x: 34.0, y: 12.0, z: 10.5, impact_duration_ms: 55, sampling_ms: 20 },
    gyro: { x: 1.5, y: 0.7, z: 0.3 },
    speed: 44,
    accuracy: 15,
    age: 85,
    airbag: 'UNKNOWN' as AirbagStatus,
    crashSensor: false,
  },
  {
    id: 'false_positive',
    label: '10. False-Positive Bump',
    accel: { x: 24.0, y: 2.0, z: 9.8, impact_duration_ms: 10, sampling_ms: 20 },
    gyro: { x: 0.2, y: 0.1, z: 0.1 },
    speed: 20,
    accuracy: 10,
    age: 2,
    airbag: 'NOT_DEPLOYED' as AirbagStatus,
    crashSensor: false,
  },
];

export function PublicPortal({ token, organizationId, incidents, workflows, onRefresh }: Props) {
  const [subTab, setSubTab] = useState<SubTab>('sos');
  const [lat, setLat] = useState('');
  const [lon, setLon] = useState('');
  const [sosNotes, setSosNotes] = useState('');
  const [sosBusy, setSosBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // CrashSense state
  const [sensorMode, setSensorMode] = useState<'manual' | 'simulated' | 'device' | 'external_vehicle'>('manual');
  const [ax, setAx] = useState(0);
  const [ay, setAy] = useState(0);
  const [az, setAz] = useState(9.81);
  const [durationMs, setDurationMs] = useState(0);
  const [samplingMs, setSamplingMs] = useState(50);
  const [gx, setGx] = useState(0);
  const [gy, setGy] = useState(0);
  const [gz, setGz] = useState(0);
  const [speedKmh, setSpeedKmh] = useState(0);
  const [gpsAccuracy, setGpsAccuracy] = useState(10);
  const [gpsAge, setGpsAge] = useState(1);
  const [airbagStatus, setAirbagStatus] = useState<AirbagStatus>('NOT_DEPLOYED');
  const [crashSensorTriggered, setCrashSensorTriggered] = useState(false);
  const [crashResult, setCrashResult] = useState<CrashSenseEvent | null>(null);
  const [crashHistory, setCrashHistory] = useState<CrashSenseEvent[]>([]);
  const [countdownLeft, setCountdownLeft] = useState<number | null>(null);

  // Medical Profile & Emergency Contacts
  const [medProfile, setMedProfile] = useState<MedicalProfile | null>(null);
  const [contacts, setContacts] = useState<EmergencyContact[]>([]);
  const [newContactName, setNewContactName] = useState('');
  const [newContactRel, setNewContactRel] = useState('Family');
  const [newContactPhone, setNewContactPhone] = useState('');

  // SMS notification history
  const [smsLogs, setSmsLogs] = useState<SmsNotificationRecord[]>([]);

  // RescueMesh state
  const [simulatedOffline, setSimulatedOffline] = useState(false);
  const [offlineQueue, setOfflineQueue] = useState<QueuedRescueMeshItem[]>(() => loadOfflineQueue());
  const [relayedPackets, setRelayedPackets] = useState<RescueMeshPacket[]>([]);

  // FirstAid & Translation state
  const [faIncidentId, setFaIncidentId] = useState<string>(incidents[0]?.incident_id || '');
  const [faQuery, setFaQuery] = useState('');
  const [faLang, setFaLang] = useState<'en' | 'ta'>('en');
  const [faResult, setFaResult] = useState<FirstAidResponse | null>(null);
  const [faLoading, setFaLoading] = useState(false);

  const [trText, setTrText] = useState('');
  const [trDir, setTrDir] = useState<'en_ta' | 'ta_en'>('en_ta');
  const [trResult, setTrResult] = useState<TranslateResult | null>(null);

  useEffect(() => {
    saveOfflineQueue(offlineQueue);
  }, [offlineQueue]);

  useEffect(() => {
    if (!faIncidentId && incidents[0]) {
      setFaIncidentId(incidents[0].incident_id);
    }
  }, [incidents, faIncidentId]);

  const loadAuxData = useCallback(async () => {
    if (!token) return;
    apiRequest<{ events: CrashSenseEvent[] }>('/api/crash-sense/events', { token })
      .then((d) => setCrashHistory(d.events))
      .catch(() => {});
    apiRequest<{ packets: RescueMeshPacket[] }>('/api/rescue-mesh/packets', { token })
      .then((d) => setRelayedPackets(d.packets))
      .catch(() => {});
    apiRequest<{ profile: MedicalProfile }>('/api/profile/medical', { token })
      .then((d) => setMedProfile(d.profile))
      .catch(() => {});
    apiRequest<{ contacts: EmergencyContact[] }>('/api/profile/contacts', { token })
      .then((d) => setContacts(d.contacts))
      .catch(() => {});
    apiRequest<{ notifications: SmsNotificationRecord[] }>('/api/sms-notifications', { token })
      .then((d) => setSmsLogs(d.notifications))
      .catch(() => {});
  }, [token]);

  useEffect(() => {
    loadAuxData();
  }, [loadAuxData, incidents.length]);

  // Countdown timer for MEDIUM_SEVERITY / POSSIBLE_CRASH confirmation window
  useEffect(() => {
    if (!crashResult || crashResult.confirmation_status !== 'PENDING_CONFIRMATION' || !crashResult.confirmation_deadline_at) {
      setCountdownLeft(null);
      return;
    }
    const tick = () => {
      const diffSec = Math.max(
        0,
        Math.ceil((new Date(crashResult.confirmation_deadline_at!).getTime() - Date.now()) / 1000),
      );
      setCountdownLeft(diffSec);
      if (diffSec === 0) {
        loadAuxData();
        onRefresh();
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [crashResult, loadAuxData, onRefresh]);

  const handleLocateBrowser = () => {
    if (!navigator.geolocation) {
      setErrorMessage('Browser geolocation is unavailable on this device.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLat(pos.coords.latitude.toFixed(5));
        setLon(pos.coords.longitude.toFixed(5));
        setGpsAccuracy(Math.round(pos.coords.accuracy || 15));
        setGpsAge(1);
        setStatusMessage('Updated coordinates from device GPS.');
      },
      () => setErrorMessage('Location permission denied; enter GPS coordinates manually.'),
      { timeout: 5000 },
    );
  };

  const handleManualSos = async () => {
    const parsedLat = Number(lat);
    const parsedLon = Number(lon);
    if (!lat.trim() || !lon.trim() || !Number.isFinite(parsedLat) || !Number.isFinite(parsedLon)) {
      setErrorMessage('Enter GPS coordinates or click Use Browser GPS before triggering SOS.');
      return;
    }
    setSosBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await apiRequest<{ incident: Incident; orchestration: OrchestrationWorkflow }>(
        '/api/incidents/sos',
        {
          method: 'POST',
          token,
          body: { latitude: parsedLat, longitude: parsedLon, notes: sosNotes, is_simulation: false },
        },
      );
      setStatusMessage(
        `SOS logged (${res.incident.incident_id}). Orchestrator stage: ${res.orchestration.current_stage}.`,
      );
      await loadAuxData();
      onRefresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to send SOS.');
    } finally {
      setSosBusy(false);
    }
  };

  const handleEvaluateCrashSense = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    const hasCoords = lat.trim() !== '' && lon.trim() !== '' && Number.isFinite(Number(lat)) && Number.isFinite(Number(lon));
    try {
      const res = await apiRequest<{ event: CrashSenseEvent; linked_incident: Incident | null }>(
        '/api/crash-sense/evaluate',
        {
          method: 'POST',
          token,
          body: {
            accelerometer: {
              x: ax,
              y: ay,
              z: az,
              impact_duration_ms: durationMs,
              sampling_ms: samplingMs,
            },
            gyroscope: { x: gx, y: gy, z: gz },
            gps: {
              latitude: hasCoords ? Number(lat) : 0,
              longitude: hasCoords ? Number(lon) : 0,
              speed: speedKmh,
              accuracy: gpsAccuracy,
              age_seconds: gpsAge,
            },
            airbag_status: airbagStatus,
            crash_sensor_triggered: crashSensorTriggered,
            timestamp: new Date().toISOString(),
            source: sensorMode,
          },
        },
      );
      setCrashResult(res.event);
      setCrashHistory((prev) => [res.event, ...prev.slice(0, 9)]);
      if (res.linked_incident) {
        setStatusMessage(`CrashSense escalated (${res.event.classification}) -> ${res.linked_incident.incident_id}.`);
        await loadAuxData();
        onRefresh();
      } else if (res.event.confirmation_status === 'PENDING_CONFIRMATION') {
        setStatusMessage(`${res.event.classification}: Safety countdown started; auto-escalates if unconfirmed.`);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'CrashSense evaluation failed.');
    }
  };

  const handleConfirmPossibleCrash = async (eventId: string, decision: 'CONFIRM' | 'DISMISS') => {
    try {
      const res = await apiRequest<{ event: CrashSenseEvent }>(
        `/api/crash-sense/events/${eventId}/confirm`,
        { method: 'POST', token, body: { decision } },
      );
      setCrashResult(res.event);
      setStatusMessage(decision === 'CONFIRM' ? 'Crash confirmed and escalated.' : 'Marked Safe; countdown cancelled.');
      await loadAuxData();
      onRefresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Confirmation failed.');
    }
  };

  const handleSaveMedicalProfile = async () => {
    if (!medProfile) return;
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await apiRequest<{ profile: MedicalProfile }>('/api/profile/medical', {
        method: 'PUT',
        token,
        body: medProfile,
      });
      setMedProfile(res.profile);
      setStatusMessage('Saved victim medical profile and location consent preferences.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to save medical profile.');
    }
  };

  const handleAddContact = async () => {
    if (!newContactName.trim() || !newContactPhone.trim()) return;
    setErrorMessage(null);
    try {
      const res = await apiRequest<{ contact: EmergencyContact }>('/api/profile/contacts', {
        method: 'POST',
        token,
        body: {
          name: newContactName,
          relationship: newContactRel,
          phone: newContactPhone,
          priority_order: contacts.length + 1,
        },
      });
      setContacts((prev) => [...prev, res.contact]);
      setNewContactName('');
      setNewContactPhone('');
      setStatusMessage(`Added emergency contact ${res.contact.name}.`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to add contact.');
    }
  };

  const handleDeleteContact = async (contactId: string) => {
    try {
      await apiRequest(`/api/profile/contacts/${contactId}`, { method: 'DELETE', token });
      setContacts((prev) => prev.filter((c) => c.contact_id !== contactId));
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to remove contact.');
    }
  };

  const handleQueueRescueMesh = async () => {
    const parsedLat = Number(lat);
    const parsedLon = Number(lon);
    if (!lat.trim() || !lon.trim() || !Number.isFinite(parsedLat) || !Number.isFinite(parsedLon)) {
      setErrorMessage('Enter GPS coordinates or click Use Browser GPS before sending a RescueMesh packet.');
      return;
    }
    setErrorMessage(null);
    setStatusMessage(null);
    const packetId = `PKT-${Date.now().toString(36).toUpperCase()}`;
    const incId = `MESH-${Date.now().toString(36).slice(-5).toUpperCase()}`;
    let storedMeshKey = await getStoredMeshKey(organizationId);
    if (!storedMeshKey && !simulatedOffline) {
      try {
        const keyRes = await apiRequest<{ key_b64: string; version?: string }>('/api/rescue-mesh/session-key', { token });
        storedMeshKey = await importAndStoreNonExtractableMeshKey(
          organizationId,
          keyRes.key_b64,
          keyRes.version || 'v1',
        );
      } catch {
        // Handled below if key unavailable
      }
    }
    if (!storedMeshKey) {
      setErrorMessage('RescueMesh encryption key unavailable. Connect online briefly to provision your organization key.');
      return;
    }
    const encrypted = await encryptRescueMeshPayload(
      {
        incident_id: incId,
        latitude: parsedLat,
        longitude: parsedLon,
        notes: sosNotes,
        organization_id: organizationId,
      },
      { packetId, organizationId, cryptoKey: storedMeshKey.key, version: storedMeshKey.version },
    );
    const item: QueuedRescueMeshItem = {
      packet_id: packetId,
      incident_id: incId,
      sender_device_id: 'WEB-RESPONDER-01',
      created_at: new Date().toISOString(),
      latitude: parsedLat,
      longitude: parsedLon,
      severity: 'CRITICAL',
      classification: 'OFFLINE_SOS',
      hop_count: 1,
      ttl: 5,
      delivery_status: simulatedOffline ? 'WAITING_FOR_NETWORK' : 'PENDING',
      transport_mode: simulatedOffline ? 'LOCAL_AES_QUEUE' : 'HTTPS_RELAY',
      is_simulation: simulatedOffline,
      ...encrypted,
    };

    if (simulatedOffline) {
      setOfflineQueue((prev) => [item, ...prev]);
      setStatusMessage(`Encrypted AES-256-GCM packet ${packetId} persisted locally while offline.`);
      return;
    }

    try {
      const res = await apiRequest<{ outcome: string; packet: RescueMeshPacket }>('/api/rescue-mesh/relay', {
        method: 'POST',
        token,
        body: item,
      });
      setRelayedPackets((prev) => [res.packet, ...prev]);
      setStatusMessage(`Packet ${packetId} relayed (${res.outcome}) and dispatched.`);
      onRefresh();
    } catch (err) {
      setOfflineQueue((prev) => [{ ...item, delivery_status: 'WAITING_FOR_NETWORK' }, ...prev]);
      setErrorMessage(err instanceof Error ? err.message : 'Relay failed; queued offline.');
    }
  };

  const handleFlushOfflineQueue = async () => {
    if (simulatedOffline) {
      setErrorMessage('Disable Simulated Offline Mode first to relay queued packets.');
      return;
    }
    setErrorMessage(null);
    const remaining: QueuedRescueMeshItem[] = [];
    let count = 0;
    for (const pkt of offlineQueue) {
      try {
        await apiRequest('/api/rescue-mesh/relay', { method: 'POST', token, body: pkt });
        count += 1;
      } catch {
        remaining.push(pkt);
      }
    }
    setOfflineQueue(remaining);
    setStatusMessage(`Flushed ${count} queued AES-256-GCM packet(s) to backend relay.`);
    onRefresh();
  };

  const handleAskFirstAid = async () => {
    if (!faQuery.trim()) {
      setErrorMessage('Describe the emergency situation or symptoms first.');
      return;
    }
    setFaLoading(true);
    try {
      const res = await apiRequest<FirstAidResponse>('/api/ai/first-aid', {
        method: 'POST',
        token,
        body: {
          query: faQuery,
          preferred_language: faLang,
          incident_context: sosNotes,
          incident_id: faIncidentId || undefined,
        },
      });
      setFaResult(res);
      if (faIncidentId) {
        setStatusMessage(`Generated structured FirstAid report and attached to ${faIncidentId} for Driver & Hospital.`);
        onRefresh();
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'FirstAid request failed.');
    } finally {
      setFaLoading(false);
    }
  };

  const handleTranslate = async () => {
    if (!trText.trim()) {
      setErrorMessage('Enter text to translate.');
      return;
    }
    try {
      const [source_lang, target_lang] = trDir === 'en_ta' ? (['en', 'ta'] as const) : (['ta', 'en'] as const);
      const res = await apiRequest<TranslateResult>('/api/ai/translate', {
        method: 'POST',
        token,
        body: { text: trText, source_lang, target_lang },
      });
      setTrResult(res);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Translation failed.');
    }
  };

  const latestWorkflow = workflows[0] || null;

  return (
    <div className="space-y-6">
      {/* Sub-navigation bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
          {[
            { key: 'sos', label: 'SOS & Live Tracking' },
            { key: 'crashsense', label: 'CrashSense 10-Scenario Lab' },
            { key: 'profile', label: 'Medical Profile & Contacts' },
            { key: 'rescuemesh', label: 'RescueMesh Queue' },
            { key: 'firstaid', label: 'FirstAid & Tamil Relay' },
          ].map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setSubTab(t.key as SubTab)}
              className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                subTab === t.key
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={handleLocateBrowser}
          className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <MapPin className="h-3.5 w-3.5" />
          Use Browser GPS
        </button>
      </div>

      {statusMessage && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-900">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
          <span>{statusMessage}</span>
        </div>
      )}
      {errorMessage && (
        <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-900">
          <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
          <span>{errorMessage}</span>
        </div>
      )}

      {subTab === 'sos' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="rounded-lg border border-slate-200 bg-white p-6 lg:col-span-6">
            <h2 className="text-base font-semibold text-slate-900">Manual Emergency SOS</h2>
            <p className="mt-1 text-sm text-slate-600">
              Operates independently of Gemini AI. Creates a persisted incident, dispatches ambulance &amp; nearby volunteers, and notifies {contacts.length} emergency contact(s).
            </p>

            <div className="mt-5 grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700">Latitude</label>
                <input
                  type="number"
                  step="0.0001"
                  placeholder="Click Use Browser GPS"
                  value={lat}
                  onChange={(e) => setLat(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Longitude</label>
                <input
                  type="number"
                  step="0.0001"
                  placeholder="Click Use Browser GPS"
                  value={lon}
                  onChange={(e) => setLon(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm tabular-nums"
                />
              </div>
            </div>

            <div className="mt-4">
              <label className="block text-xs font-medium text-slate-700">Scene Notes</label>
              <textarea
                rows={3}
                placeholder="Describe accident location, injuries, or vehicle details..."
                value={sosNotes}
                onChange={(e) => setSosNotes(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
              />
            </div>

            <button
              type="button"
              disabled={sosBusy}
              onClick={handleManualSos}
              className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-red-600 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-50"
            >
              <ShieldAlert className="h-4 w-4" />
              {sosBusy ? 'Dispatching SOS...' : 'Trigger Manual SOS Alert'}
            </button>
          </div>

          <div className="space-y-6 lg:col-span-6">
            <div className="rounded-lg border border-slate-200 bg-white p-6">
              <h2 className="text-base font-semibold text-slate-900">Live Emergency Tracking</h2>
              <p className="mt-1 text-sm text-slate-600">
                Latest active workflow in {organizationId}, synced via WebSockets.
              </p>

              {latestWorkflow ? (
                <div className="mt-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                    <div>
                      <div className="font-mono text-sm font-semibold text-slate-900">
                        {latestWorkflow.incident_id}
                      </div>
                      <div className="text-xs text-slate-500">
                        {latestWorkflow.trigger_type} · Stage: {latestWorkflow.current_stage}
                      </div>
                    </div>
                    <div className="text-right font-mono text-xs text-slate-700 tabular-nums">
                      <div>Ambulance: {latestWorkflow.assigned_ambulance_id || 'Searching'}</div>
                      <div>Hospital: {latestWorkflow.assigned_hospital_id || 'Pending Driver Selection'}</div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-sm">
                    <div className="rounded-md bg-slate-50 p-3">
                      <div className="text-xs text-slate-500">Ambulance ETA</div>
                      <div className="mt-0.5 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                        {latestWorkflow.ambulance_eta_minutes ? `${latestWorkflow.ambulance_eta_minutes} min` : 'Pending'}
                      </div>
                    </div>
                    <div className="rounded-md bg-slate-50 p-3">
                      <div className="text-xs text-slate-500">Hospital Transfer ETA</div>
                      <div className="mt-0.5 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                        {latestWorkflow.hospital_eta_minutes ? `${latestWorkflow.hospital_eta_minutes} min` : 'Pending'}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="text-xs font-medium text-slate-700">Recent State Transitions</div>
                    <div className="max-h-36 space-y-1.5 overflow-y-auto text-xs">
                      {latestWorkflow.events.slice(-5).map((ev) => (
                        <div key={ev.event_id} className="flex justify-between gap-2 border-b border-slate-100 py-1.5">
                          <span className="font-medium text-slate-800">{ev.to_stage}</span>
                          <span className="truncate text-slate-500">{ev.details}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="mt-6 rounded-md border border-slate-200 bg-slate-50 p-4 text-sm text-slate-500">
                  No active orchestration workflows yet.
                </div>
              )}
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-5">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <PhoneCall className="h-4 w-4 text-slate-600" /> Emergency Contact &amp; Admin Alert Relay
              </h3>
              <div className="mt-3 max-h-40 space-y-2 overflow-y-auto text-xs">
                {smsLogs.slice(0, 5).map((s) => (
                  <div key={s.notification_id} className="border-b border-slate-100 pb-2">
                    <div className="flex justify-between font-medium text-slate-800">
                      <span>{s.recipient_name} ({s.recipient_phone})</span>
                      <span className="font-mono text-[11px] text-slate-600">{s.channel} · {s.delivery_status}</span>
                    </div>
                    <div className="mt-0.5 truncate text-slate-500">{s.message_body}</div>
                  </div>
                ))}
                {smsLogs.length === 0 && <p className="text-slate-500">No SMS/admin alerts dispatched yet.</p>}
              </div>
            </div>
          </div>
        </div>
      )}

      {subTab === 'crashsense' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="rounded-lg border border-slate-200 bg-white p-6 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">CrashSense 7-Tier Sensor Evaluation Lab</h2>
                <p className="text-xs text-slate-500">
                  Multi-signal triage: accel, gyro, speed, crash sensor, airbag, GPS freshness (&le;60s) &amp; accuracy (&le;100m).
                </p>
              </div>
              <select
                value={sensorMode}
                onChange={(e) => setSensorMode(e.target.value as typeof sensorMode)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
              >
                <option value="simulated">SimulatedSensorProvider</option>
                <option value="manual">ManualSensorProvider</option>
                <option value="device">DeviceSensorProvider (Web/Future)</option>
                <option value="external_vehicle">ExternalVehicleSensorProvider (BLE Planned)</option>
              </select>
            </div>

            {sensorMode === 'external_vehicle' && (
              <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                External Vehicle BLE hardware is not connected in this web environment. Use manual values or presets to verify backend classification.
              </div>
            )}

            <div className="mt-4 flex flex-wrap gap-1.5">
              {SIMULATED_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setAx(p.accel.x);
                    setAy(p.accel.y);
                    setAz(p.accel.z);
                    setDurationMs(p.accel.impact_duration_ms);
                    setSamplingMs(p.accel.sampling_ms);
                    setGx(p.gyro.x);
                    setGy(p.gyro.y);
                    setGz(p.gyro.z);
                    setSpeedKmh(p.speed);
                    setGpsAccuracy(p.accuracy);
                    setGpsAge(p.age);
                    setAirbagStatus(p.airbag);
                    setCrashSensorTriggered(p.crashSensor);
                  }}
                  className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="mt-4 grid grid-cols-3 gap-3 text-xs">
              <div>
                <label className="text-slate-600">Accel X (m/s²)</label>
                <input type="number" step="0.5" value={ax} onChange={(e) => setAx(Number(e.target.value))} className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 font-mono tabular-nums" />
              </div>
              <div>
                <label className="text-slate-600">Accel Y (m/s²)</label>
                <input type="number" step="0.5" value={ay} onChange={(e) => setAy(Number(e.target.value))} className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 font-mono tabular-nums" />
              </div>
              <div>
                <label className="text-slate-600">Accel Z (m/s²)</label>
                <input type="number" step="0.5" value={az} onChange={(e) => setAz(Number(e.target.value))} className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 font-mono tabular-nums" />
              </div>
              <div>
                <label className="text-slate-600">Gyro X (rad/s)</label>
                <input type="number" step="0.1" value={gx} onChange={(e) => setGx(Number(e.target.value))} className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 font-mono tabular-nums" />
              </div>
              <div>
                <label className="text-slate-600">Gyro Y (rad/s)</label>
                <input type="number" step="0.1" value={gy} onChange={(e) => setGy(Number(e.target.value))} className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 font-mono tabular-nums" />
              </div>
              <div>
                <label className="text-slate-600">Gyro Z (rad/s)</label>
                <input type="number" step="0.1" value={gz} onChange={(e) => setGz(Number(e.target.value))} className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 font-mono tabular-nums" />
              </div>
              <div>
                <label className="text-slate-600">Speed (km/h)</label>
                <input type="number" value={speedKmh} onChange={(e) => setSpeedKmh(Number(e.target.value))} className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 font-mono tabular-nums" />
              </div>
              <div>
                <label className="text-slate-600">Sampling (ms)</label>
                <input type="number" value={samplingMs} onChange={(e) => setSamplingMs(Number(e.target.value))} className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 font-mono tabular-nums" />
              </div>
              <div>
                <label className="text-slate-600">Pulse Dur (ms)</label>
                <input type="number" value={durationMs} onChange={(e) => setDurationMs(Number(e.target.value))} className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 font-mono tabular-nums" />
              </div>
              <div>
                <label className="text-slate-600">GPS Accuracy (m)</label>
                <input type="number" value={gpsAccuracy} onChange={(e) => setGpsAccuracy(Number(e.target.value))} className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 font-mono tabular-nums" />
              </div>
              <div>
                <label className="text-slate-600">GPS Age (sec)</label>
                <input type="number" value={gpsAge} onChange={(e) => setGpsAge(Number(e.target.value))} className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 font-mono tabular-nums" />
              </div>
              <div>
                <label className="text-slate-600">Airbag State</label>
                <select value={airbagStatus} onChange={(e) => setAirbagStatus(e.target.value as AirbagStatus)} className="mt-1 w-full rounded border border-slate-200 bg-white px-2 py-1.5 font-mono">
                  <option value="DEPLOYED">DEPLOYED</option>
                  <option value="NOT_DEPLOYED">NOT_DEPLOYED</option>
                  <option value="UNKNOWN">UNKNOWN</option>
                </select>
              </div>
            </div>

            <label className="mt-3 flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={crashSensorTriggered}
                onChange={(e) => setCrashSensorTriggered(e.target.checked)}
              />
              Vehicle Crash Impact Switch Triggered (`crash_sensor_triggered`)
            </label>

            <button
              type="button"
              onClick={handleEvaluateCrashSense}
              className="mt-4 inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              <Smartphone className="h-4 w-4" />
              Submit Packet to CrashSense
            </button>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-6 lg:col-span-5">
            <h2 className="text-base font-semibold text-slate-900">Evaluation Result &amp; Safety Countdown</h2>
            {crashResult ? (
              <div className="mt-4 space-y-3 border-b border-slate-200 pb-4">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-sm font-semibold text-slate-900">
                    {crashResult.classification}
                  </span>
                  <span className="font-mono text-xs text-slate-600 tabular-nums">
                    Score {crashResult.score}/100 · Conf {crashResult.confidence}
                  </span>
                </div>
                <p className="text-xs text-slate-600">{crashResult.uncertainty_note}</p>
                {crashResult.contributing_signals.length > 0 && (
                  <ul className="list-disc pl-4 text-xs text-slate-700">
                    {crashResult.contributing_signals.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ul>
                )}
                {crashResult.confirmation_status === 'PENDING_CONFIRMATION' && (
                  <div className="rounded-md border border-amber-200 bg-amber-50 p-3">
                    <div className="font-mono text-xs font-semibold text-amber-950 tabular-nums">
                      Safety Confirmation Countdown: {countdownLeft ?? 60}s before auto-escalation
                    </div>
                    <div className="mt-2 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleConfirmPossibleCrash(crashResult.event_id, 'CONFIRM')}
                        className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700"
                      >
                        Confirm Crash &amp; Escalate Now
                      </button>
                      <button
                        type="button"
                        onClick={() => handleConfirmPossibleCrash(crashResult.event_id, 'DISMISS')}
                        className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        I Am Safe
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <p className="mt-4 text-sm text-slate-500">Submit a sensor packet to inspect classification output.</p>
            )}

            <div className="mt-4 space-y-2">
              <div className="text-xs font-medium text-slate-700">Recent Evaluations</div>
              {crashHistory.slice(0, 6).map((ev) => (
                <div key={ev.event_id} className="flex items-center justify-between border-b border-slate-100 py-1.5 text-xs">
                  <span className="font-mono text-slate-800">{ev.classification}</span>
                  <span className="font-mono text-slate-500 tabular-nums">
                    {ev.score} · {ev.linked_incident_id || ev.confirmation_status}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {subTab === 'profile' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="rounded-lg border border-slate-200 bg-white p-6 lg:col-span-6">
            <h2 className="text-base font-semibold text-slate-900">Personal Medical Profile</h2>
            <p className="mt-1 text-xs text-slate-500">
              Shared automatically with the assigned ambulance driver and receiving hospital ED during an emergency.
            </p>
            {medProfile && (
              <div className="mt-4 space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-slate-600">Full Name</label>
                    <input
                      type="text"
                      value={medProfile.full_name}
                      onChange={(e) => setMedProfile({ ...medProfile, full_name: e.target.value })}
                      className="mt-1 w-full rounded border border-slate-200 px-3 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="text-slate-600">Phone</label>
                    <input
                      type="text"
                      value={medProfile.phone}
                      onChange={(e) => setMedProfile({ ...medProfile, phone: e.target.value })}
                      className="mt-1 w-full rounded border border-slate-200 px-3 py-1.5 font-mono"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-slate-600">Blood Group</label>
                    <select
                      value={medProfile.blood_group}
                      onChange={(e) => setMedProfile({ ...medProfile, blood_group: e.target.value })}
                      className="mt-1 w-full rounded border border-slate-200 bg-white px-3 py-1.5 font-mono"
                    >
                      {['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'UNKNOWN'].map((bg) => (
                        <option key={bg} value={bg}>{bg}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-slate-600">Known Allergies</label>
                    <input
                      type="text"
                      value={medProfile.allergies}
                      onChange={(e) => setMedProfile({ ...medProfile, allergies: e.target.value })}
                      className="mt-1 w-full rounded border border-slate-200 px-3 py-1.5"
                    />
                  </div>
                </div>
                <div>
                  <label className="text-slate-600">Medical Conditions</label>
                  <input
                    type="text"
                    value={medProfile.conditions}
                    onChange={(e) => setMedProfile({ ...medProfile, conditions: e.target.value })}
                    className="mt-1 w-full rounded border border-slate-200 px-3 py-1.5"
                  />
                </div>
                <div>
                  <label className="text-slate-600">Active Medications</label>
                  <input
                    type="text"
                    value={medProfile.medications}
                    onChange={(e) => setMedProfile({ ...medProfile, medications: e.target.value })}
                    className="mt-1 w-full rounded border border-slate-200 px-3 py-1.5"
                  />
                </div>
                <label className="flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 p-2.5">
                  <input
                    type="checkbox"
                    checked={medProfile.location_consent}
                    onChange={(e) => setMedProfile({ ...medProfile, location_consent: e.target.checked })}
                  />
                  <span className="text-slate-700">Allow automatic GPS sharing during SOS / CrashSense events</span>
                </label>
                <button
                  type="button"
                  onClick={handleSaveMedicalProfile}
                  className="w-full rounded-lg bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800"
                >
                  Save Medical Profile
                </button>
              </div>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-6 lg:col-span-6">
            <h2 className="text-base font-semibold text-slate-900">Emergency Contacts</h2>
            <p className="mt-1 text-xs text-slate-500">
              Registered contacts receive automatic incident alerts with GPS &amp; Google Maps link on severe/critical crashes.
            </p>

            <div className="mt-4 space-y-2 text-xs">
              {contacts.map((c) => (
                <div key={c.contact_id} className="flex items-center justify-between rounded-md border border-slate-200 px-3 py-2">
                  <div>
                    <div className="font-semibold text-slate-900">{c.name} ({c.relationship})</div>
                    <div className="font-mono text-slate-600">{c.phone} · Priority #{c.priority_order}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteContact(c.contact_id)}
                    className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                    aria-label="Remove contact"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              {contacts.length === 0 && <p className="text-slate-500">No emergency contacts added yet.</p>}
            </div>

            <div className="mt-4 space-y-2 border-t border-slate-100 pt-4 text-xs">
              <div className="font-medium text-slate-700">Add Emergency Contact</div>
              <div className="grid grid-cols-3 gap-2">
                <input
                  type="text"
                  placeholder="Contact Name"
                  value={newContactName}
                  onChange={(e) => setNewContactName(e.target.value)}
                  className="rounded border border-slate-200 px-2.5 py-1.5"
                />
                <input
                  type="text"
                  placeholder="Relation"
                  value={newContactRel}
                  onChange={(e) => setNewContactRel(e.target.value)}
                  className="rounded border border-slate-200 px-2.5 py-1.5"
                />
                <input
                  type="text"
                  placeholder="+91-98..."
                  value={newContactPhone}
                  onChange={(e) => setNewContactPhone(e.target.value)}
                  className="rounded border border-slate-200 px-2.5 py-1.5 font-mono"
                />
              </div>
              <button
                type="button"
                onClick={handleAddContact}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-800"
              >
                <UserPlus className="h-3.5 w-3.5" /> Add Contact
              </button>
            </div>
          </div>
        </div>
      )}

      {subTab === 'rescuemesh' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="rounded-lg border border-slate-200 bg-white p-6 lg:col-span-6">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">RescueMesh AES-256-GCM Queue</h2>
              <button
                type="button"
                onClick={() => setSimulatedOffline((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                  simulatedOffline
                    ? 'border-amber-300 bg-amber-50 text-amber-900'
                    : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                }`}
              >
                {simulatedOffline ? <WifiOff className="h-3.5 w-3.5" /> : <Wifi className="h-3.5 w-3.5" />}
                {simulatedOffline ? 'Simulated Offline Active' : 'Network Online'}
              </button>
            </div>
            <p className="mt-2 text-sm text-slate-600">
              Simulated local mesh store-and-forward queue using Web Crypto AES-256-GCM. Physical BLE/Wi-Fi Direct radio requires native Android device testing.
            </p>

            <div className="mt-5 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={handleQueueRescueMesh}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
              >
                <Radio className="h-4 w-4" />
                {simulatedOffline ? 'Encrypt & Queue Offline Packet' : 'Encrypt & Relay Packet Now'}
              </button>
              {offlineQueue.length > 0 && (
                <button
                  type="button"
                  onClick={handleFlushOfflineQueue}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Flush Queued ({offlineQueue.length})
                </button>
              )}
            </div>

            {offlineQueue.length > 0 && (
              <div className="mt-5 space-y-2">
                <div className="text-xs font-medium text-slate-700">Local Waiting Queue</div>
                {offlineQueue.map((q) => (
                  <div key={q.packet_id} className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs">
                    <div className="flex justify-between font-mono font-semibold text-amber-950">
                      <span>{q.packet_id}</span>
                      <span>{q.delivery_status}</span>
                    </div>
                    <div className="mt-1 truncate font-mono text-amber-800">
                      {q.encryption_metadata.algorithm} · nonce {q.encryption_metadata.nonce_b64.slice(0, 12)}...
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-6 lg:col-span-6">
            <h2 className="text-base font-semibold text-slate-900">Backend Relayed Packets</h2>
            <div className="mt-4 space-y-2">
              {relayedPackets.length === 0 ? (
                <p className="text-sm text-slate-500">No relayed RescueMesh packets in {organizationId} yet.</p>
              ) : (
                relayedPackets.slice(0, 8).map((p) => (
                  <div key={p.packet_id} className="flex items-center justify-between border-b border-slate-100 py-2 text-xs">
                    <div>
                      <span className="font-mono font-semibold text-slate-900">{p.packet_id}</span>
                      <span className="text-slate-500"> · {p.incident_id} · hops {p.hop_count}/{p.ttl}</span>
                    </div>
                    <span className="font-mono text-emerald-700">
                      {p.delivery_status} (dup {p.duplicate_count})
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {subTab === 'firstaid' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="rounded-lg border border-slate-200 bg-white p-6 lg:col-span-7">
            <h2 className="text-base font-semibold text-slate-900">AI FirstAid Guardian</h2>
            <p className="mt-1 text-xs text-slate-500">
              Extracts structured patient condition and forwards directly to Ambulance Driver &amp; Hospital Portal.
            </p>
            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="text-slate-600">Language</label>
                  <select
                    value={faLang}
                    onChange={(e) => setFaLang(e.target.value as 'en' | 'ta')}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
                  >
                    <option value="en">English (en)</option>
                    <option value="ta">Tamil (ta)</option>
                  </select>
                </div>
                <div>
                  <label className="text-slate-600">Attach to Active Incident</label>
                  <select
                    value={faIncidentId}
                    onChange={(e) => setFaIncidentId(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs"
                  >
                    <option value="">Standalone Advisory (Do Not Attach)</option>
                    {incidents.map((i) => (
                      <option key={i.incident_id} value={i.incident_id}>
                        {i.incident_id} ({i.priority})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="flex gap-3">
                <input
                  type="text"
                  placeholder="Describe symptoms, bleeding, or consciousness..."
                  value={faQuery}
                  onChange={(e) => setFaQuery(e.target.value)}
                  className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
                <button
                  type="button"
                  disabled={faLoading}
                  onClick={handleAskFirstAid}
                  className="whitespace-nowrap rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
                >
                  {faLoading ? 'Analyzing...' : 'Get Guidance'}
                </button>
              </div>
            </div>

            {faResult && (
              <div className="mt-5 space-y-4 border-t border-slate-100 pt-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                  <span className="font-semibold text-red-700">Level: {faResult.emergency_level}</span>
                  <span className="font-mono">
                    {faResult.provider} · KB {faResult.matched_kb_ids.join(', ')}
                  </span>
                </div>
                <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs">
                  <div className="font-semibold text-slate-800">Structured Patient Condition Report</div>
                  <div className="mt-1 grid grid-cols-2 gap-1.5 text-slate-700">
                    <span><strong>Conscious:</strong> {faResult.structured_summary.conscious}</span>
                    <span><strong>Breathing:</strong> {faResult.structured_summary.breathing}</span>
                    <span><strong>Bleeding:</strong> {faResult.structured_summary.bleeding}</span>
                    <span><strong>Spinal Risk:</strong> {faResult.structured_summary.spinal_risk}</span>
                  </div>
                </div>
                <div>
                  <div className="text-xs font-semibold text-slate-800">Immediate Safe Actions</div>
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-slate-700">
                    {faResult.immediate_safe_actions.map((a) => (
                      <li key={a}>{a}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <div className="text-xs font-semibold text-red-700">Actions to Avoid</div>
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-slate-700">
                    {faResult.actions_to_avoid.map((a) => (
                      <li key={a}>{a}</li>
                    ))}
                  </ul>
                </div>
                <p className="text-xs text-slate-500">{faResult.disclaimer}</p>
              </div>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-6 lg:col-span-5">
            <h2 className="text-base font-semibold text-slate-900">English ↔ Tamil Emergency Relay</h2>
            <div className="mt-4 space-y-3">
              <select
                value={trDir}
                onChange={(e) => setTrDir(e.target.value as 'en_ta' | 'ta_en')}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
              >
                <option value="en_ta">English → Tamil</option>
                <option value="ta_en">Tamil → English</option>
              </select>
              <textarea
                rows={3}
                placeholder="Enter emergency phrase to translate..."
                value={trText}
                onChange={(e) => setTrText(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
              />
              <button
                type="button"
                onClick={handleTranslate}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
              >
                <Languages className="h-4 w-4" />
                Translate Phrase
              </button>
              {trResult && (
                <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
                  <div className="font-medium text-slate-900">{trResult.translated_text}</div>
                  <div className="mt-1 text-xs text-slate-500">
                    {trResult.provider} · {trResult.uncertainty_note}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
