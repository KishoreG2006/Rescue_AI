import { useState } from 'react';
import { ChevronLeft, ChevronRight, ShieldCheck, X } from 'lucide-react';
import type { PortalKey } from '../types';

interface DemoWalkthroughModalProps {
  isOpen: boolean;
  onClose: () => void;
  onJumpToPortal: (portal: PortalKey) => void;
}

interface WalkthroughStep {
  title: string;
  subtitle: string;
  portal: PortalKey;
  portalLabel: string;
  highlights: string[];
  imageSrc: string;
}

const WALKTHROUGH_STEPS: WalkthroughStep[] = [
  {
    title: 'RescueNet AI Platform Overview',
    subtitle: 'Role-isolated, multi-tenant emergency coordination with encrypted telemetry.',
    portal: 'public',
    portalLabel: 'Public Responder Portal',
    highlights: [
      'CrashSense multi-sensor scoring with 15-second false-alarm dismissal',
      'Manual SOS and offline RescueMesh AES-256-GCM queue',
      'Role-based access across Public, Volunteer, Driver, Hospital, and Command Centre',
    ],
    imageSrc: '/src/assets/images/rescuenet_portals_overview_1797179970137.jpg',
  },
  {
    title: 'CrashSense & Public SOS',
    subtitle: 'Citizen safety profile, emergency contacts, and offline-capable RescueMesh relay.',
    portal: 'public',
    portalLabel: 'Open Public Portal',
    highlights: [
      'Encrypted medical profile and emergency contacts at rest',
      'Non-extractable Web Crypto organization keys stored in IndexedDB',
      'FirstAid Guardian AI guidance with deterministic offline fallback',
    ],
    imageSrc: '/src/assets/images/rescuenet_public_sos_screen_1797183467449.jpg',
  },
  {
    title: 'Command Centre & SafeRoute Dispatch',
    subtitle: 'Real-time WebSocket incident orchestration with ticket-based authentication.',
    portal: 'command',
    portalLabel: 'Open Command Centre',
    highlights: [
      'Automated ambulance selection and hospital suitability ranking',
      'Dispatcher overrides with full audit and security event logging',
      'Organization-scoped WebSocket broadcasts filtered by role',
    ],
    imageSrc: '/src/assets/images/rescuenet_command_centre_screen_1797183457397.jpg',
  },
  {
    title: 'Hospital TraumaReady Portal',
    subtitle: 'Bed/ICU capacity tracking, incoming case acceptance, and SBAR handover.',
    portal: 'hospital',
    portalLabel: 'Open Hospital Portal',
    highlights: [
      'Hospital-scoped access to assigned incoming incidents',
      'Real-time bed, ICU, trauma bay, and ventilator readiness updates',
      'One-click SBAR trauma handover acknowledgement',
    ],
    imageSrc: '/src/assets/images/rescuenet_hospital_portal_screen_1797183445179.jpg',
  },
];

export function DemoWalkthroughModal({ isOpen, onClose, onJumpToPortal }: DemoWalkthroughModalProps) {
  const [stepIndex, setStepIndex] = useState(0);

  if (!isOpen) return null;

  const step = WALKTHROUGH_STEPS[stepIndex] || WALKTHROUGH_STEPS[0];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="walkthrough-modal-title"
    >
      <div className="w-full max-w-2xl overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-red-600" />
            <h2 id="walkthrough-modal-title" className="text-sm font-semibold text-slate-900">
              {step.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            aria-label="Close walkthrough"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <p className="text-xs text-slate-600">{step.subtitle}</p>
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
            <img
              src={step.imageSrc}
              alt={step.title}
              className="h-56 w-full object-cover"
            />
          </div>
          <ul className="space-y-1.5 text-xs text-slate-700">
            {step.highlights.map((item) => (
              <li key={item} className="flex items-start gap-2">
                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-red-600" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={stepIndex === 0}
              onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              Prev
            </button>
            <span className="px-2 text-xs text-slate-500">
              {stepIndex + 1} / {WALKTHROUGH_STEPS.length}
            </span>
            <button
              type="button"
              disabled={stepIndex === WALKTHROUGH_STEPS.length - 1}
              onClick={() => setStepIndex((i) => Math.min(WALKTHROUGH_STEPS.length - 1, i + 1))}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onJumpToPortal(step.portal);
                onClose();
              }}
              className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
            >
              {step.portalLabel}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              Dismiss
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
