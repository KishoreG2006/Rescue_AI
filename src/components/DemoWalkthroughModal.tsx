import React, { useState, useEffect } from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  ChevronRight,
  ChevronLeft,
  ShieldAlert,
  Truck,
  Hospital,
  Radio,
  WifiOff,
  Sparkles,
  CheckCircle2,
  X,
  FileVideo,
} from 'lucide-react';

interface DemoWalkthroughModalProps {
  isOpen: boolean;
  onClose: () => void;
  onJumpToPortal?: (portal: 'public' | 'volunteer' | 'driver' | 'command' | 'hospital' | 'admin' | 'workbench') => void;
}

interface Chapter {
  id: number;
  title: string;
  subtitle: string;
  portal: 'public' | 'volunteer' | 'driver' | 'command' | 'hospital' | 'admin' | 'workbench';
  icon: typeof ShieldAlert;
  description: string;
  keySteps: string[];
  simulationData: {
    badge: string;
    metricLabel: string;
    metricValue: string;
    statusText: string;
  };
}

const CHAPTERS: Chapter[] = [
  {
    id: 1,
    title: '1. CrashSense & Public SOS',
    subtitle: '7-Tier Impact Evaluation & 60s Countdown',
    portal: 'public',
    icon: ShieldAlert,
    description: 'Simulates automatic road accident detection via accelerometer/gyroscope sensors or one-tap SOS. Triggers a 60-second safety confirmation countdown before auto-dispatching.',
    keySteps: [
      'Select a severe crash preset (e.g., Head-On Collision, Rollover, High-G Impact)',
      'Observe the 7-tier severity evaluation engine assign a CRITICAL incident score',
      'Review the 60-second safety check countdown with alert sound simulation',
      'Access FirstAid Guardian and English ↔ Tamil bilingual emergency translations'
    ],
    simulationData: {
      badge: 'CRITICAL IMPACT DETECTED',
      metricLabel: 'Peak Acceleration',
      metricValue: '8.4 G (Threshold > 4.5G)',
      statusText: 'Autonomous Orchestrator Dispatched'
    }
  },
  {
    id: 2,
    title: '2. SafeRoute & Ambulance Driver',
    subtitle: 'Real-Road Triage & Fleet Navigation',
    portal: 'driver',
    icon: Truck,
    description: 'Demonstrates real-road routing using OSRM or Google Maps Routes API, ranking receiving hospitals by travel ETA and ICU/trauma bay readiness.',
    keySteps: [
      'View assigned emergency retrieval task with victim GPS coordinates',
      'Inspect SafeRoute live ETA calculation across Google Maps and OSRM providers',
      'Progress ambulance status from Available → Dispatched → On Scene → Transporting',
      'Deliver patient directly to the optimal trauma-ready hospital'
    ],
    simulationData: {
      badge: 'ACTIVE RESCUE CORRIDOR',
      metricLabel: 'Route ETA to Hospital',
      metricValue: '4 mins 20 secs (3.2 km)',
      statusText: 'Trauma Bay Prepared'
    }
  },
  {
    id: 3,
    title: '3. Command Centre & AI Intelligence',
    subtitle: 'Live Map Grid, RescueIQ & SBAR Handover',
    portal: 'command',
    icon: Radio,
    description: 'Unified emergency dispatch overview displaying live incident markers, active ambulances, hospital ICU capacities, and AI-powered briefing synthesis.',
    keySteps: [
      'Monitor live Google Maps interactive corridor with incident and unit pins',
      'Review autonomous orchestration event timeline and override assignments',
      'Generate RescueIQ AI incident summaries and TraumaBridge SBAR handovers',
      'Dispatch backup units or broadcast SMS alerts instantly'
    ],
    simulationData: {
      badge: 'COMMAND CENTER LIVE',
      metricLabel: 'Active Incidents',
      metricValue: '1 Critical, 2 Dispatched',
      statusText: 'Autonomous Orchestration Active'
    }
  },
  {
    id: 4,
    title: '4. TraumaReady Hospital Portal',
    subtitle: 'ICU Capacity, ED Status & SBAR Acknowledgment',
    portal: 'hospital',
    icon: Hospital,
    description: 'Allows hospital clinicians and bed managers to broadcast live emergency department status (Open, Busy, Divert) and manage trauma bay/ventilator readiness.',
    keySteps: [
      'Monitor incoming ambulance stream with real-time ETA countdowns',
      'Update ICU beds, trauma bays, ventilators, and blood bank stock instantly',
      'Toggle ED Diversion status to manage regional patient load balancing',
      'Acknowledge SBAR clinical handovers for incoming trauma patients'
    ],
    simulationData: {
      badge: 'TRAUMA BAY READY',
      metricLabel: 'Available ICU Beds',
      metricValue: '12 / 15 Available',
      statusText: 'ED Status: OPEN'
    }
  },
  {
    id: 5,
    title: '5. RescueMesh Offline & PWA Mobile',
    subtitle: 'AES-256-GCM Local Queue & PWA Installation',
    portal: 'public',
    icon: WifiOff,
    description: 'Demonstrates offline resilience: when cellular connectivity drops, SOS packets are encrypted client-side using Web Crypto AES-256-GCM and stored securely until reconnected.',
    keySteps: [
      'Simulate network disconnection and test offline AES-256 packet encryption',
      'Verify persistent local storage queue in browser without data loss',
      'Auto-sync and flush encrypted packets upon network restoration',
      'Install RescueNet AI as a native mobile app on Android or iOS via PWA'
    ],
    simulationData: {
      badge: 'RESKUEMESH SECURE',
      metricLabel: 'Encryption Standard',
      metricValue: 'AES-256-GCM (Nonce Verified)',
      statusText: 'Offline Queue Synchronized'
    }
  }
];

export const DemoWalkthroughModal: React.FC<DemoWalkthroughModalProps> = ({
  isOpen,
  onClose,
  onJumpToPortal,
}) => {
  const [currentChapterIdx, setCurrentChapterIdx] = useState(0);
  const [isPlaying, setIsPlaying] = useState(true);
  const [progress, setProgress] = useState(0);

  const chapter = CHAPTERS[currentChapterIdx];
  const Icon = chapter.icon;

  // Auto-play when opened
  useEffect(() => {
    if (isOpen) {
      setIsPlaying(true);
    }
    return () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, [isOpen]);

  // English Voiceover Narration
  useEffect(() => {
    if (!isOpen || !isPlaying || typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return;
    }
    window.speechSynthesis.cancel();
    const narrationText = `Chapter ${currentChapterIdx + 1}: ${chapter.title}. ${chapter.description}`;
    const utterance = new SpeechSynthesisUtterance(narrationText);
    utterance.rate = 1.05;
    utterance.pitch = 1.0;
    utterance.lang = 'en-US';
    window.speechSynthesis.speak(utterance);

    return () => {
      window.speechSynthesis.cancel();
    };
  }, [isOpen, isPlaying, currentChapterIdx, chapter]);

  // Auto-advance demo playback when playing
  useEffect(() => {
    if (!isOpen || !isPlaying) return;
    const interval = setInterval(() => {
      setProgress((prev) => {
        if (prev >= 100) {
          if (currentChapterIdx < CHAPTERS.length - 1) {
            setCurrentChapterIdx((c) => c + 1);
            return 0;
          } else {
            setIsPlaying(false);
            return 100;
          }
        }
        return prev + 2;
      });
    }, 180);
    return () => clearInterval(interval);
  }, [isOpen, isPlaying, currentChapterIdx]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 backdrop-blur-sm p-4">
      <div className="relative w-full max-w-4xl overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 text-white shadow-2xl">
        {/* Top Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4 bg-slate-950/80">
          <div className="flex items-center gap-3">
            <div className="rounded-lg bg-red-600/20 p-2 text-red-500 border border-red-500/30">
              <FileVideo className="h-5 w-5 animate-pulse" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                RescueNet AI - Interactive Demo Video Guide
                <span className="rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-400 border border-emerald-500/30">
                  HD Walkthrough
                </span>
              </h2>
              <p className="text-xs text-slate-400">
                Chapter {currentChapterIdx + 1} of {CHAPTERS.length}: {chapter.title}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white transition-colors"
            aria-label="Close demo"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Video Simulation Canvas */}
        <div className="relative aspect-video w-full bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 p-6 flex flex-col justify-between overflow-hidden">
          {/* Background Ambient Glow */}
          <div className="absolute -right-20 -top-20 h-64 w-64 rounded-full bg-red-600/10 blur-3xl pointer-events-none" />
          <div className="absolute -left-20 -bottom-20 h-64 w-64 rounded-full bg-blue-600/10 blur-3xl pointer-events-none" />

          {/* Top simulation status overlay */}
          <div className="flex items-center justify-between z-10">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-red-500/20 px-3 py-1 text-xs font-bold text-red-400 border border-red-500/40">
                <span className="h-2 w-2 rounded-full bg-red-500 animate-ping" />
                {chapter.simulationData.badge}
              </span>
              <span className="text-xs font-mono text-slate-400 bg-slate-800/80 px-2.5 py-1 rounded-md border border-slate-700">
                {chapter.simulationData.statusText}
              </span>
            </div>
            <div className="text-right font-mono text-xs text-slate-400">
              {chapter.simulationData.metricLabel}: <strong className="text-white">{chapter.simulationData.metricValue}</strong>
            </div>
          </div>

          {/* Central Chapter Showcase Graphic / Content */}
          <div className="my-auto grid grid-cols-1 md:grid-cols-2 gap-6 items-center z-10 py-4">
            <div className="space-y-3">
              <div className="inline-flex p-3 rounded-2xl bg-gradient-to-br from-slate-800 to-slate-900 border border-slate-700 text-red-400 shadow-lg">
                <Icon className="h-8 w-8" />
              </div>
              <h3 className="text-xl font-extrabold tracking-tight text-white">{chapter.title}</h3>
              <p className="text-xs text-slate-300 leading-relaxed">{chapter.description}</p>
              {onJumpToPortal && (
                <button
                  type="button"
                  onClick={() => {
                    onJumpToPortal(chapter.portal);
                    onClose();
                  }}
                  className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white shadow-lg shadow-red-600/30 hover:bg-red-500 transition-all"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Test Live in {chapter.portal.toUpperCase()} Portal
                </button>
              )}
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-4 shadow-xl backdrop-blur">
              <h4 className="text-xs font-bold text-slate-300 uppercase tracking-wider mb-3">
                Key Features Demonstrated in this Chapter:
              </h4>
              <ul className="space-y-2.5">
                {chapter.keySteps.map((step, idx) => (
                  <li key={idx} className="flex items-start gap-2.5 text-xs text-slate-300">
                    <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                    <span>{step}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* Video Timeline Scrubber */}
          <div className="z-10 space-y-2">
            <div className="relative h-1.5 w-full bg-slate-800 rounded-full overflow-hidden cursor-pointer" onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const clickX = e.clientX - rect.left;
              const pct = (clickX / rect.width) * 100;
              setProgress(pct);
            }}>
              <div
                className="absolute left-0 top-0 h-full bg-gradient-to-r from-red-600 to-rose-500 transition-all duration-150"
                style={{ width: `${progress}%` }}
              />
            </div>

            {/* Playback Controls & Chapter List */}
            <div className="flex items-center justify-between pt-1">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsPlaying(!isPlaying);
                  }}
                  className="rounded-lg bg-white p-2 text-slate-900 hover:bg-slate-200 transition-colors shadow"
                  aria-label={isPlaying ? 'Pause' : 'Play'}
                >
                  {isPlaying ? <Pause className="h-4 w-4 fill-slate-900" /> : <Play className="h-4 w-4 fill-slate-900" />}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setProgress(0);
                    setCurrentChapterIdx(0);
                    setIsPlaying(false);
                  }}
                  className="rounded-lg bg-slate-800 p-2 text-slate-300 hover:bg-slate-700 hover:text-white transition-colors border border-slate-700"
                  aria-label="Restart Demo"
                >
                  <RotateCcw className="h-4 w-4" />
                </button>
                <span className="text-xs font-mono text-slate-400 ml-2">
                  Chapter {currentChapterIdx + 1} / {CHAPTERS.length}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (currentChapterIdx > 0) {
                      setCurrentChapterIdx((c) => c - 1);
                      setProgress(0);
                    }
                  }}
                  disabled={currentChapterIdx === 0}
                  className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-700 disabled:opacity-40 border border-slate-700"
                >
                  <ChevronLeft className="h-3.5 w-3.5 inline mr-1" /> Previous
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (currentChapterIdx < CHAPTERS.length - 1) {
                      setCurrentChapterIdx((c) => c + 1);
                      setProgress(0);
                    }
                  }}
                  disabled={currentChapterIdx === CHAPTERS.length - 1}
                  className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-700 disabled:opacity-40 border border-slate-700"
                >
                  Next <ChevronRight className="h-3.5 w-3.5 inline ml-1" />
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Chapter Selection Thumbnails Footer */}
        <div className="border-t border-slate-800 bg-slate-950 p-4">
          <div className="grid grid-cols-5 gap-2">
            {CHAPTERS.map((ch, idx) => {
              const ChIcon = ch.icon;
              const active = idx === currentChapterIdx;
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => {
                    setCurrentChapterIdx(idx);
                    setProgress(0);
                  }}
                  className={`flex flex-col items-start rounded-xl p-2.5 text-left transition-all border ${
                    active
                      ? 'bg-slate-800 border-red-500/60 shadow-lg shadow-red-500/10'
                      : 'bg-slate-900/60 border-slate-800 hover:bg-slate-800/80'
                  }`}
                >
                  <div className="flex items-center justify-between w-full mb-1">
                    <ChIcon className={`h-4 w-4 ${active ? 'text-red-400' : 'text-slate-400'}`} />
                    <span className="font-mono text-[10px] text-slate-500">0{ch.id}</span>
                  </div>
                  <span className={`text-xs font-bold truncate w-full ${active ? 'text-white' : 'text-slate-300'}`}>
                    {ch.title.split('. ')[1]}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
