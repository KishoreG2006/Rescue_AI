import { GoogleGenAI, Type } from '@google/genai';

const MODEL_NAME = 'gemini-4-hydrogen';

const AI_SAFETY_DISCLAIMER =
  'AI-assisted informational support only. Not a medical diagnosis, prescription, or substitute for emergency services (108/112) and qualified clinicians.';

const EN_TO_TA: Record<string, string> = {
  'help! there has been a road accident.': 'உதவி! சாலை விபத்து ஏற்பட்டுள்ளது.',
  'is the person conscious and breathing?': 'நபர் சுயநினைவுடன் சுவாசிக்கிறாரா?',
  'please stay calm, help is being requested.': 'தயவுசெய்து அமைதியாக இருங்கள், உதவி கோரப்படுகிறது.',
  'do not move the injured person unless there is fire.':
    'தீ விபத்து இல்லையெனில் காயமடைந்தவரை நகர்த்த வேண்டாம்.',
  'ambulance is on the way.': 'ஆம்புலன்ஸ் வந்து கொண்டிருக்கிறது.',
};
const TA_TO_EN: Record<string, string> = Object.fromEntries(
  Object.entries(EN_TO_TA).map(([k, v]) => [v, k]),
);

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function inferStructuredSummary(query: string, lang: 'en' | 'ta') {
  const q = query.toLowerCase();
  const conscious =
    q.includes('unconscious') || q.includes('not responding') || q.includes('சுயநினைவின்மை') || q.includes('பேசவில்லை')
      ? 'Unconscious / not responding'
      : q.includes('conscious') || q.includes('awake') || q.includes('talking') || q.includes('சுயநினைவு')
        ? 'Conscious / responsive'
        : 'Not specified';

  const breathing =
    q.includes('not breathing') || q.includes('no breathing') || q.includes('சுவாசிக்கவில்லை')
      ? 'Absent or abnormal breathing'
      : q.includes('difficulty breathing') || q.includes('gasping') || q.includes('மூச்சு')
        ? 'Labored breathing'
        : q.includes('breathing') || q.includes('சுவாசிக்கிறார்')
          ? 'Breathing reported'
          : 'Not specified';

  const bleeding =
    q.includes('heavy bleed') || q.includes('severe bleed') || q.includes('spurting') || q.includes('அதிக ரத்த')
      ? 'Severe visible bleeding'
      : q.includes('bleed') || q.includes('blood') || q.includes('ரத்தம்') || q.includes('இரத்த')
        ? 'Bleeding reported'
        : 'Not specified';

  const trapped =
    q.includes('trapped') || q.includes('pinned') || q.includes('stuck') || q.includes('சிக்கி')
      ? 'Victim possibly trapped'
      : 'Not reported trapped';

  const spinalRisk =
    q.includes('neck') || q.includes('spine') || q.includes('helmet') || q.includes('கழுத்து') || q.includes('ஹெல்மெட்') || q.includes('முதுகு')
      ? 'Suspected spinal/neck precautions needed'
      : 'Standard crash C-spine caution';

  const conciseCondition =
    lang === 'ta'
      ? `சுயநினைவு: ${conscious} | சுவாசம்: ${breathing} | ரத்தப்போக்கு: ${bleeding} | முதுகுத்தண்டு எச்சரிக்கை: ${spinalRisk}`
      : `Conscious: ${conscious}; Breathing: ${breathing}; Bleeding: ${bleeding}; Trapped: ${trapped}; Spine: ${spinalRisk}`;

  return {
    conscious,
    breathing,
    bleeding,
    trapped,
    spinal_risk: spinalRisk,
    concise_condition: conciseCondition,
  };
}

export async function generateFirstAidGuidance(input: {
  query: string;
  preferred_language: 'en' | 'ta';
  incident_context?: string;
}) {
  const ai = getGeminiClient();
  const q = input.query.toLowerCase();
  const lang = input.preferred_language === 'ta' ? 'ta' : 'en';
  const fallbackSummary = inferStructuredSummary(input.query, lang);

  const matchedKbIds: string[] = [];
  if (q.includes('bleed') || q.includes('blood') || q.includes('ரத்தம்') || q.includes('இரத்த')) {
    matchedKbIds.push('KB-FA-001');
  }
  if (q.includes('helmet') || q.includes('neck') || q.includes('spine') || q.includes('ஹெல்மெட்') || q.includes('கழுத்து')) {
    matchedKbIds.push('KB-FA-002');
  }
  if (q.includes('breath') || q.includes('unconscious') || q.includes('cpr') || q.includes('சுயநினை')) {
    matchedKbIds.push('KB-FA-003');
  }
  if (q.includes('burn') || q.includes('scald') || q.includes('fire')) {
    matchedKbIds.push('KB-FA-005');
  }
  if (matchedKbIds.length === 0) matchedKbIds.push('KB-FA-004');

  if (ai) {
    try {
      const response = await ai.models.generateContent({
        model: MODEL_NAME,
        contents: `Emergency context: ${input.incident_context || 'Roadside accident'}\nReport: ${input.query}\nPreferred language: ${lang}`,
        config: {
          systemInstruction:
            'You are FirstAid Guardian for RescueNet AI. Convert the report into a factual structured_summary strictly grounded in what was reported (never invent facts; write "Not specified" when unknown), and provide safe, non-diagnostic bystander first-aid instructions based on WHO/IFRC trauma principles. NEVER prescribe medications, antibiotic ointments, or dosages. Always include calling 108/112 and scene safety. Respond in the requested language (en or ta).',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              emergency_level: { type: Type.STRING },
              structured_summary: {
                type: Type.OBJECT,
                properties: {
                  conscious: { type: Type.STRING },
                  breathing: { type: Type.STRING },
                  bleeding: { type: Type.STRING },
                  trapped: { type: Type.STRING },
                  spinal_risk: { type: Type.STRING },
                  concise_condition: { type: Type.STRING },
                },
              },
              immediate_safe_actions: { type: Type.ARRAY, items: { type: Type.STRING } },
              actions_to_avoid: { type: Type.ARRAY, items: { type: Type.STRING } },
              red_flags: { type: Type.ARRAY, items: { type: Type.STRING } },
              unavailable_info_note: { type: Type.STRING },
            },
          },
        },
      });
      const parsed = JSON.parse((response.text || '{}').trim());
      if (Array.isArray(parsed.immediate_safe_actions) && parsed.immediate_safe_actions.length > 0) {
        return {
          emergency_level: parsed.emergency_level || 'URGENT',
          language: lang,
          structured_summary: {
            conscious: parsed.structured_summary?.conscious || fallbackSummary.conscious,
            breathing: parsed.structured_summary?.breathing || fallbackSummary.breathing,
            bleeding: parsed.structured_summary?.bleeding || fallbackSummary.bleeding,
            trapped: parsed.structured_summary?.trapped || fallbackSummary.trapped,
            spinal_risk: parsed.structured_summary?.spinal_risk || fallbackSummary.spinal_risk,
            concise_condition: parsed.structured_summary?.concise_condition || fallbackSummary.concise_condition,
          },
          immediate_safe_actions: parsed.immediate_safe_actions,
          actions_to_avoid: parsed.actions_to_avoid || [],
          red_flags: parsed.red_flags || [],
          matched_kb_ids: matchedKbIds,
          unavailable_info_note:
            parsed.unavailable_info_note || 'No verified patient vitals or physician order available.',
          used_fallback: false,
          provider: MODEL_NAME,
          disclaimer: AI_SAFETY_DISCLAIMER,
        };
      }
    } catch {
      // Fall through cleanly to deterministic safety guidance
    }
  }

  const isMedicationAsk = q.includes('ibuprofen') || q.includes('antibiotic') || q.includes('dose') || q.includes('mg');
  if (lang === 'ta') {
    return {
      emergency_level: 'CRITICAL' as const,
      language: 'ta' as const,
      structured_summary: fallbackSummary,
      immediate_safe_actions: [
        'உடனடியாக 108 / 112 அவசர உதவி எண்ணை அழைக்கவும்.',
        'சுற்றுப்புற போக்குவரத்து மற்றும் தீ அபாயம் உள்ளதா என சரிபார்க்கவும்.',
        'கழுத்து அல்லது முதுகுத்தண்டு காயம் இருக்கலாம் என்பதால் ஹெல்மெட்டை அவசியமின்றி கழற்ற வேண்டாம்; நபரை நகர்த்த வேண்டாம்.',
        'ரத்தப்போக்கு இருந்தால் சுத்தமான துணியால் தொடர்ந்து நேரடி அழுத்தம் கொடுக்கவும்.',
      ],
      actions_to_avoid: [
        'காயமடைந்தவரை தேவையில்லாமல் நகர்த்தவோ ஹெல்மெட்டை இழுத்து கழற்றவோ வேண்டாம்.',
        'மருந்து மாத்திரைகள் அல்லது வீட்டு வைத்தியங்களை காயத்தில் தடவ வேண்டாம்.',
      ],
      red_flags: ['சுவாசம் தடைபடுதல்', 'சுயநினைவின்மை', 'நிற்காத அதிக ரத்தப்போக்கு'],
      matched_kb_ids: matchedKbIds,
      unavailable_info_note: 'Deterministic Tamil emergency protocol active (Gemini unavailable or not configured).',
      used_fallback: true,
      provider: 'deterministic_fallback',
      disclaimer: AI_SAFETY_DISCLAIMER,
    };
  }

  return {
    emergency_level: matchedKbIds.includes('KB-FA-001') || matchedKbIds.includes('KB-FA-002') || matchedKbIds.includes('KB-FA-003') ? 'CRITICAL' : 'URGENT',
    language: 'en' as const,
    structured_summary: fallbackSummary,
    immediate_safe_actions: matchedKbIds.includes('KB-FA-005')
      ? [
          'Call 108 / 112 immediately if the burn is large, deep, or on the face/airway.',
          'Cool the burned area with cool running water for 10 to 20 minutes.',
          'Loosely cover with a clean non-stick cloth or sterile dressing.',
        ]
      : [
          'Check scene safety for oncoming traffic, fuel leaks, or downed wires before approaching.',
          'Call 108 / 112 immediately and share your exact landmark or GPS location.',
          'Apply firm, continuous direct pressure on any active bleeding using a clean cloth; do not remove soaked layers.',
          'Keep the head and neck still if a crash or spinal injury is suspected; do not remove a helmet unless airway rescue is required.',
        ],
    actions_to_avoid: [
      'Do NOT move the injured person unless there is fire or immediate danger.',
      'Do NOT administer unprescribed painkillers, antibiotics, or home remedies onto wounds or burns.',
      'Do NOT give food or water to someone who may be in shock or unconscious.',
    ],
    red_flags: [
      'Rapidly pooling or spurting arterial bleeding',
      'Unresponsiveness or abnormal/absent breathing',
      'Severe neck/back pain or numbness in limbs',
    ],
    matched_kb_ids: matchedKbIds,
    unavailable_info_note: isMedicationAsk
      ? 'Medication dosing and prescriptions are unavailable in first-aid guidance and require a licensed clinician.'
      : 'Deterministic first-aid fallback active; clinical vitals unavailable.',
    used_fallback: true,
    provider: 'deterministic_fallback',
    disclaimer: AI_SAFETY_DISCLAIMER,
  };
}

export async function generateTraumaHandover(incident: Record<string, unknown>) {
  const ai = getGeminiClient();
  const incId = String(incident.incident_id || 'INC-UNKNOWN');
  const priority = String(incident.priority || 'HIGH');
  const score = Number(incident.impact_score || 0);
  const airbag = String(incident.airbag_status || 'unknown');
  const speed = Number(incident.speed || 0);

  if (ai) {
    try {
      const response = await ai.models.generateContent({
        model: MODEL_NAME,
        contents: `Generate an SBAR trauma handover strictly from these persisted facts (do not invent vitals like BP/SpO2 if absent):\n${JSON.stringify(incident)}`,
        config: {
          systemInstruction:
            'You are TraumaBridge AI. Format a concise, factual SBAR (Situation, Background, Assessment, Recommendation) pre-arrival handover for the receiving hospital ED team. Never fabricate vital signs not present in the input.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              situation: { type: Type.STRING },
              background: { type: Type.STRING },
              assessment: { type: Type.STRING },
              recommendation: { type: Type.STRING },
              priority_cues: { type: Type.ARRAY, items: { type: Type.STRING } },
              uncertainty_note: { type: Type.STRING },
            },
          },
        },
      });
      const parsed = JSON.parse((response.text || '{}').trim());
      if (parsed.situation && parsed.recommendation) {
        return {
          incident_id: incId,
          sbar_summary: {
            situation: parsed.situation,
            background: parsed.background || 'Telemetry derived from RescueNet incident log.',
            assessment: parsed.assessment || `Impact score ${score}/100, airbag ${airbag}.`,
            recommendation: parsed.recommendation,
          },
          priority_cues: parsed.priority_cues || [`Priority: ${priority}`, `Airbag: ${airbag}`],
          used_fallback: false,
          provider: MODEL_NAME,
          uncertainty_note: parsed.uncertainty_note || 'Patient vital signs must be recorded on scene.',
          disclaimer: AI_SAFETY_DISCLAIMER,
        };
      }
    } catch {
      // Fallback below
    }
  }

  return {
    incident_id: incId,
    sbar_summary: {
      situation: `Incoming ${priority} road-incident alert (${incId}) via ${String(incident.source || 'telemetry')}.`,
      background: `Recorded speed ${speed} km/h, impact score ${score}/100, airbag telemetry ${airbag}. Coordinates (${Number(incident.latitude || 0).toFixed(4)}, ${Number(incident.longitude || 0).toFixed(4)}).`,
      assessment: 'Automated severity triage from CrashSense/SOS telemetry; no live vitals recorded in database.',
      recommendation: 'Prepare trauma bay assessment, verify C-spine precautions, and confirm receiving clinician sign-off.',
    },
    priority_cues: [`Priority ${priority}`, `Impact ${score}/100`, `Airbag: ${airbag}`],
    used_fallback: true,
    provider: 'deterministic_fallback',
    uncertainty_note: 'No BP, heart rate, GCS, or SpO2 present in persisted incident record.',
    disclaimer: AI_SAFETY_DISCLAIMER,
  };
}

export async function generateIncidentSummary(incident: Record<string, unknown>) {
  const ai = getGeminiClient();
  const incId = String(incident.incident_id || 'INC-UNKNOWN');

  if (ai) {
    try {
      const response = await ai.models.generateContent({
        model: MODEL_NAME,
        contents: `Summarize this persisted incident for the Command Centre dispatcher:\n${JSON.stringify(incident)}`,
        config: {
          systemInstruction:
            'You are RescueIQ AI. Produce a concise executive brief, key facts, and recommended next operational checks grounded strictly in the provided JSON.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              executive_summary: { type: Type.STRING },
              key_facts: { type: Type.ARRAY, items: { type: Type.STRING } },
              recommended_next_checks: { type: Type.ARRAY, items: { type: Type.STRING } },
              uncertainty_note: { type: Type.STRING },
            },
          },
        },
      });
      const parsed = JSON.parse((response.text || '{}').trim());
      if (parsed.executive_summary) {
        return {
          incident_id: incId,
          executive_summary: parsed.executive_summary,
          key_facts: parsed.key_facts || [],
          recommended_next_checks: parsed.recommended_next_checks || [],
          used_fallback: false,
          provider: MODEL_NAME,
          uncertainty_note: parsed.uncertainty_note || 'Verify live unit telemetry.',
          disclaimer: AI_SAFETY_DISCLAIMER,
        };
      }
    } catch {
      // Fallback below
    }
  }

  return {
    incident_id: incId,
    executive_summary: `${String(incident.priority || 'HIGH')} incident ${incId} currently at status ${String(incident.status || 'LOGGED')} (impact score ${Number(incident.impact_score || 0)}/100).`,
    key_facts: [
      `Source: ${String(incident.source || 'unknown')}`,
      `Assigned Ambulance: ${String(incident.assigned_ambulance_id || 'Unassigned')}`,
      `Assigned Hospital: ${String(incident.assigned_hospital_id || 'Unassigned')}`,
      `Airbag Telemetry: ${String(incident.airbag_status || 'unknown')}`,
    ],
    recommended_next_checks: [
      'Confirm ambulance driver acceptance and live route ETA.',
      'Verify receiving hospital trauma bay readiness.',
      'Attempt voice callback with caller if safe.',
    ],
    used_fallback: true,
    provider: 'deterministic_fallback',
    uncertainty_note: 'Deterministic dispatcher brief active.',
    disclaimer: AI_SAFETY_DISCLAIMER,
  };
}

export async function translateEmergencyText(input: {
  text: string;
  source_lang: 'en' | 'ta';
  target_lang: 'en' | 'ta';
}) {
  const ai = getGeminiClient();
  const normalized = input.text.trim().toLowerCase();

  if (ai) {
    try {
      const response = await ai.models.generateContent({
        model: MODEL_NAME,
        contents: `Translate accurately for an emergency medical responder from ${input.source_lang} to ${input.target_lang}:\n"${input.text}"`,
        config: {
          systemInstruction:
            'You are an English <-> Tamil emergency medical translation assistant. Keep translation separate from medical decision-making and preserve safety statements accurately.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              translated_text: { type: Type.STRING },
              uncertainty_note: { type: Type.STRING },
            },
          },
        },
      });
      const parsed = JSON.parse((response.text || '{}').trim());
      if (parsed.translated_text) {
        return {
          original_text: input.text,
          translated_text: parsed.translated_text,
          source_lang: input.source_lang,
          target_lang: input.target_lang,
          used_fallback: false,
          provider: MODEL_NAME,
          uncertainty_note: parsed.uncertainty_note || 'Verify critical instructions with dispatcher.',
          disclaimer: AI_SAFETY_DISCLAIMER,
        };
      }
    } catch {
      // Fallback below
    }
  }

  const phraseHit =
    input.source_lang === 'en' ? EN_TO_TA[normalized] : TA_TO_EN[input.text.trim()];
  return {
    original_text: input.text,
    translated_text:
      phraseHit ||
      (input.target_lang === 'ta'
        ? `[தமிழ் அவசர குறிப்பு / Offline Phrasebook]: ${input.text}`
        : `[English Emergency Relay / Offline Phrasebook]: ${input.text}`),
    source_lang: input.source_lang,
    target_lang: input.target_lang,
    used_fallback: true,
    provider: 'deterministic_phrasebook',
    uncertainty_note: phraseHit
      ? 'Matched verified emergency phrasebook entry.'
      : 'Free-text offline translation unavailable without Gemini; original text preserved.',
    disclaimer: AI_SAFETY_DISCLAIMER,
  };
}
