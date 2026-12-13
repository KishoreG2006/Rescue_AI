<div align="center">

# RescueNet AI

### AI-Assisted Road Accident Detection, Offline RescueMesh & End-to-End Emergency Coordination Platform

[![TypeScript](https://img.shields.io/badge/TypeScript-React%2019-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Express & WebSockets](https://img.shields.io/badge/Backend-Express%20%2B%20WS-0F172A?style=for-the-badge&logo=express&logoColor=white)](https://expressjs.com/)
[![SQLite](https://img.shields.io/badge/Database-Node%20SQLite%20WAL-003B57?style=for-the-badge&logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![Gemini AI](https://img.shields.io/badge/AI-Gemini%20%2B%20Safe%20Fallback-10B981?style=for-the-badge&logo=googlegemini&logoColor=white)](https://aistudio.google.com/)
[![Google Maps & OSRM](https://img.shields.io/badge/SafeRoute-Google%20Maps%20%2B%20OSRM-EA4335?style=for-the-badge&logo=googlemaps&logoColor=white)](https://developers.google.com/maps)
[![PWA Ready](https://img.shields.io/badge/Mobile-Installable%20PWA-6366F1?style=for-the-badge&logo=pwa&logoColor=white)](https://web.dev/progressive-web-apps/)

<br />

<img src="src/assets/images/rescuenet_hero_banner_1797179970012.jpg" alt="RescueNet AI Ecosystem Hero Banner" width="100%" />

**From impact detection to trauma bay handover — unified in one live, installable web & mobile platform.**

[Live App](https://ais-dev-aczpkxizycnmafwckz3fgx-893555657939.asia-east1.run.app) · [Complete User Guide](#-complete-user--onboarding-guide) · [Free API Keys Guide](#-free-api-keys--zero-cost-setup) · [7 Portals](#-seven-role-based-portals) · [Architecture](#-core-engines--architecture)

</div>

---

## 📖 Complete User & Onboarding Guide

Welcome to **RescueNet AI**. Whether you are a **Public User**, **Volunteer Responder**, **Ambulance Driver**, **Hospital Clinician**, or **Emergency Dispatcher**, this guide walks you through every stage from initial sign-in to mastering all features and buttons across the platform.

### Table of Contents
1. [Getting Started: Login & Account Registration](#1-getting-started-login--account-registration)
2. [Portal 1: Public Responder & CrashSense SOS](#2-portal-1-public-responder--crashsense-sos)
3. [Portal 2: Ambulance Driver & SafeRoute Navigation](#3-portal-2-ambulance-driver--saferoute-navigation)
4. [Portal 3: TraumaReady Hospital Portal & Bed Management](#4-portal-3-traumaready-hospital-portal--bed-management)
5. [Portal 4: Command Centre & AI Intelligence Dispatch](#5-portal-4-command-centre--ai-intelligence-dispatch)
6. [Portal 5: Volunteer Network & Admin Tenants](#6-portal-5-volunteer-network--admin-tenants)
7. [RescueMesh Offline Resilience & Mobile PWA Installation](#7-rescuemesh-offline-resilience--mobile-pwa-installation)

---

### 1. Getting Started: Login & Account Registration

When you first open RescueNet AI, the platform initializes with a clean multi-tenant database.

#### Step-by-Step Instructions:
1. **First-Run Administrator Bootstrap:** 
   - If no administrator account exists, fill in your **Organization Name**, **Operating Region**, **Admin Name**, **Admin Email**, and **Password** to claim `SUPER_ADMIN` access.
2. **Account Sign In:**
   - If your organization is already set up, enter your registered email and password in the **Sign In** tab.
3. **Account Registration:**
   - Click **Create Account** to register as a **Public User**, **Volunteer**, **Ambulance Driver**, or **Hospital Clinician** under your organization.

<p align="center">
  <img src="src/assets/images/rescuenet_portals_overview_1797179970137.jpg" alt="RescueNet AI Ecosystem Overview" width="100%" />
</p>

---

### 2. Portal 1: Public Responder & CrashSense SOS

Designed for citizens, witnesses, and victims during a road collision or medical emergency.

#### Key Buttons & Features:
- **Manual SOS Button:** Press and hold for 3 seconds to instantly broadcast an emergency SOS alert with your device GPS coordinates to nearby ambulances and command dispatchers.
- **CrashSense Impact Testing Lab:** Select from 7 severity tiers (Low, Moderate, Severe Vehicle Crash, Extreme) to simulate automatic accelerometer/gyroscope crash detection.
- **60-Second Safety Countdown:** When a crash is detected, a 60-second countdown timer begins with alert chimes. If you are safe, tap **"I Am Safe / Cancel"** to dismiss false alarms before dispatch triggers.
- **FirstAid Guardian AI:** Enter symptoms or injury details in English or Tamil to receive instant first-aid action lists and safety warnings.

<p align="center">
  <img src="src/assets/images/rescuenet_public_sos_screen_1797183467449.jpg" alt="Public Responder SOS UI Screen" width="100%" />
</p>

---

### 3. Portal 2: Ambulance Driver & SafeRoute Navigation

Built for paramedics and ambulance drivers handling emergency transport.

#### Key Buttons & Features:
- **Assigned Incidents Table:** View incoming emergency retrieval tasks dispatched by the command center.
- **SafeRoute Hospital Recommendations:** Displays optimal receiving hospitals ranked by real-road travel ETA (via OSRM or Google Maps Routes API) and available trauma bays/ICU beds.
- **Status Progression Buttons:** 
  - Click **"Mark Dispatched"** when leaving the station.
  - Click **"Arrived on Scene"** upon reaching the patient.
  - Click **"Transporting to Hospital"** when en route to the trauma center.
  - Click **"Arrived at Hospital"** upon safe handover.

---

### 4. Portal 3: TraumaReady Hospital Portal & Bed Management

Built for hospital clinicians, ER doctors, and bed managers.

#### Key Buttons & Features:
- **Incoming Ambulance Stream:** Real-time list of inbound ambulances with live ETA countdowns and trauma bay assignments.
- **Capacity Counters:** Update ICU beds, trauma bays, ventilators, and blood bank stock counts instantly.
- **ED Diversion Toggle:** Switch your Emergency Department status between **`OPEN`**, **`BUSY`**, and **`DIVERTED`** to help dispatchers route ambulances to available facilities.
- **SBAR Clinical Handover:** Review and acknowledge structured Situation-Background-Assessment-Recommendation clinical briefs sent by paramedics.

<p align="center">
  <img src="src/assets/images/rescuenet_hospital_portal_screen_1797183445179.jpg" alt="Hospital Portal UI Screen" width="100%" />
</p>

---

### 5. Portal 4: Command Centre & AI Intelligence Dispatch

Built for emergency dispatchers and operations controllers.

#### Key Buttons & Features:
- **Interactive Google Maps Grid:** Real-world map displaying active accident incident pins, moving ambulance units, and hospital readiness markers.
- **Autonomous Orchestrator Timeline:** Step-by-step visual timeline tracking incident dispatch, driver acceptance, arrival, and hospital transport.
- **RescueIQ AI Briefs:** Instant AI-synthesized summaries of multi-vehicle collisions, road blockages, and casualty counts.

<p align="center">
  <img src="src/assets/images/rescuenet_command_centre_screen_1797183457397.jpg" alt="Command Centre UI Screen" width="100%" />
</p>

---

### 6. Portal 5: Volunteer Network & Admin Tenants

- **Volunteer Portal:** Consent-gated GPS discovery allowing certified first responders to accept proximity-based emergency alerts and assist victims before ambulance arrival.
- **Admin Portal:** Live 10-second system monitor, multi-organization tenant provisioning, 8-role RBAC security matrix viewer, and audit logs.

---

### 7. RescueMesh Offline Resilience & Mobile PWA Installation

- **RescueMesh Offline Queue:** When cellular signal is lost, SOS emergency payloads are encrypted client-side using **Web Crypto AES-256-GCM** and saved persistently in browser storage, auto-syncing when connectivity returns.
- **Mobile PWA Installation:** 
  - **Android (Chrome/Edge):** Tap the **Install App** button in the header or browser menu (*Add to Home screen*).
  - **iOS (Safari):** Tap **Share** → **Add to Home Screen** to run RescueNet AI as a native full-screen mobile app.

---

## Why RescueNet AI?

Every minute lost between a road collision and definitive trauma care dramatically lowers survival rates. **RescueNet AI** bridges the fragmented gap between victims, bystanders, nearby volunteers, ambulance fleets, dispatchers, and hospital emergency departments:

- **Zero Single Points of Failure:** Manual SOS and emergency dispatch work **100% independently of AI**, while offline messages are **AES-256-GCM encrypted** locally in the browser until connectivity returns.
- **Clean-Slate Multi-Tenant Architecture:** Ships with **zero hardcoded sample records** — your first launch initializes a clean database ready for your real organization, hospitals, ambulances, volunteers, and responders.
- **Free-Tier Friendly & Ready Out of the Box:** Designed so anyone can deploy, publish, and unlock **every single AI, road-routing, real-time map, and alert feature using free API keys** plus automatic deterministic fallbacks.
- **Installable Mobile App (PWA):** Works seamlessly on desktop browsers and installs directly onto **Android & iOS** home screens with offline Workbox caching — no app store required.

---

## Seven Role-Based Portals

| Portal | Primary Users | Core Capabilities |
| :--- | :--- | :--- |
| **1. Hospital Portal (`TraumaReady`)** | Clinicians, Bed Managers | Live incoming ambulance & ETA stream, ICU / trauma bay / ventilator / blood bank capacity updates, ED diversion status (`OPEN`, `BUSY`, `DIVERT`), SBAR handover acknowledgment, and self-service hospital registration. |
| **2. Public Responder Portal** | Citizens, Victims, Witnesses | One-tap Manual SOS with browser GPS, **CrashSense** 7-tier sensor evaluation & 10 test presets, 60s safety confirmation countdown, personal medical profile & emergency contacts, **RescueMesh** AES-256-GCM offline queue, and **FirstAid Guardian** + English ↔ Tamil translation. |
| **3. Ambulance Driver Portal** | Paramedics, Drivers | Assigned incident retrieval, **SafeRoute** hospital recommendations ranked by ETA & bed readiness, live GPS updates, status progression (`AVAILABLE` → `DISPATCHED` → `ON_SCENE` → `TRANSPORTING` → `ARRIVED_HOSPITAL`), and ambulance onboarding. |
| **4. Command Centre** | Emergency Dispatchers | Interactive **Google Maps** live corridor view with active incidents/units/hospitals, Autonomous Orchestrator timeline, manual unit/hospital overrides, **RescueIQ** AI incident briefs, and **TraumaBridge SBAR** handover synthesis. |
| **5. Volunteer Network** | Certified First Responders | Consent-gated GPS location discovery, proximity-based incident alerts, and direct accept/decline/complete field response tracking. |
| **6. Admin & Tenants Portal** | Org & Super Admins | 10-second live system monitor, multi-organization tenant provisioning, 8-role RBAC matrix viewer, user account lifecycle controls, hospital registration, SMS & Admin Mobile Alert Queue acknowledgement, security events, and audit logs. |
| **7. AI Intelligence Workbench** | Operations & QA Leads | Automated safety evaluation suite verifying Gemini AI & deterministic fallback outputs against WHO/IFRC first-aid guardrails (e.g., helmet/C-spine safety, zero unauthorized prescriptions). |

---

## Core Engines & Architecture

<p align="center">
  <img src="src/assets/images/rescuenet_crashsense_flow_1797179973370.jpg" alt="RescueNet AI CrashSense, RescueMesh, SafeRoute & Gemini Pipeline" width="100%" />
</p>

### 1. CrashSense 7-Tier Sensor Evaluation Engine
Evaluates accelerometer (`X/Y/Z`, pulse duration, sampling interval `5–1000 ms`), gyroscope angular velocity, vehicle speed, crash impact switch, airbag state (`DEPLOYED`, `NOT_DEPLOYED`, `UNKNOWN`), and GPS freshness (`≤ 60 s`) / accuracy (`≤ 100 m`):
- **`CRITICAL` / `HIGH_SEVERITY` / `MANUAL_SOS`** → Immediate incident creation and autonomous orchestration.
- **`MEDIUM_SEVERITY` / `POSSIBLE_CRASH`** → Launches a **60-second victim safety countdown** (`CONFIRM` / `I Am Safe` dismiss) with an automatic background watchdog escalation if unanswered.
- **`NORMAL` / `INSUFFICIENT_DATA`** → Safely logged without false dispatch.

### 2. RescueMesh Encrypted Offline Queue
- Encrypts emergency SOS payloads client-side using **Web Crypto API (`AES-256-GCM`)** with unique cryptographic nonces and stores packets persistently in browser `localStorage`.
- Supports simulated offline testing, automatic deduplication on relay, TTL/age expiry checks, and one-click queue flush when connectivity is restored.

### 3. SafeRoute Real-Road Routing & Hospital Triage
- **Tier 1 (Live Road Routing):** Queries **OSRM** (`SAFEROUTE_OSRM_URL`, free public road engine) or **Google Maps Routes API** when configured.
- **Tier 2 (Resilient Fallback):** Automatically switches to road-corridor graph routing or Haversine straight-line calculation and labels the active provider transparently (`GOOGLE_DIRECTIONS`, `OSRM`, `LOCAL_ROAD_GRAPH`, or `HAVERSINE_FALLBACK`).
- **Hospital Readiness Ranking:** Ranks receiving hospitals by travel ETA, ED status (`OPEN` vs `BUSY`/`DIVERT`), ICU beds, trauma bays, and ventilators.

### 4. Gemini AI + Deterministic Medical Safety Fallback
- **FirstAid Guardian:** Extracts structured triage (`conscious`, `breathing`, `bleeding`, `trapped`, `spinal_risk`) in **English or Tamil**, lists immediate safe actions and actions to avoid, and attaches the summary directly to the incident for drivers and hospitals.
- **TraumaBridge SBAR:** Generates structured **Situation · Background · Assessment · Recommendation** clinical handovers.
- **RescueIQ Summary & En ↔ Ta Relay:** Provides concise dispatcher briefs and bilingual emergency phrase translation.
- **Never Blocks SOS:** If `GEMINI_API_KEY` is missing, rate-limited, or offline, deterministic clinical knowledge-base fallbacks respond instantly.

---

## Technology Stack

| Layer | Technologies Used |
| :--- | :--- |
| **Frontend UI & PWA** | React 19, TypeScript, Tailwind CSS v4, Lucide Icons, Motion, Vite 8, `vite-plugin-pwa` (Workbox offline caching & mobile install manifest) |
| **Maps & Visualization** | `@vis.gl/react-google-maps` (Google Maps JavaScript API), live markers, route polylines, graceful fallback telemetry view |
| **Backend & Real-Time** | Node.js 22, Express 4, `ws` WebSockets (`/ws` per-organization event broadcast), TSX |
| **Database & Persistence** | Built-in `node:sqlite` (`DatabaseSync`) with WAL mode (`rescuenet_runtime.db`), strict foreign keys, and tenant isolation |
| **Security & Auth** | Scrypt password hashing with random salts, HMAC-SHA256 JWT bearer tokens, 8-role RBAC enforcement on every endpoint, rate limiting, security/audit logs, Web Crypto `AES-256-GCM` |
| **AI & Routing Services** | `@google/genai` (`gemini-4-hydrogen`), OSRM road routing, Google Maps Routes API, optional outbound SMS webhook |

---

## Free API Keys & Zero-Cost Setup

Anyone running or publishing RescueNet AI can access **every feature for free** using the free tiers listed below. **All sensitive API keys stay strictly on the server or environment configuration — never exposed in source control.**

| Environment Variable | Required? | Cost & Where to Get It for Free | What It Unlocks |
| :--- | :--- | :--- | :--- |
| **`GEMINI_API_KEY`** | Recommended | **Free tier** at [Google AI Studio](https://aistudio.google.com/apikey) | Live Gemini AI for FirstAid Guardian, TraumaBridge SBAR clinical handover, RescueIQ incident briefs, and English ↔ Tamil translation. *(Automatic deterministic fallback works even without a key.)* |
| **`VITE_GOOGLE_MAPS_API_KEY`** | Recommended | **Free $200/mo credit** in [Google Cloud Console](https://console.cloud.google.com/google/maps-apis/) *(or 1-click provision in AI Studio)* | Renders interactive real-world Google Maps in the Command Centre, Driver, Hospital, and Admin portals. |
| **`GOOGLE_MAPS_API_KEY`** | Optional | Same free Google Cloud Maps key (enable **Routes API**) | Enables live traffic-aware road directions via Google Routes API. |
| **`SAFEROUTE_OSRM_URL`** | Pre-configured | **100% Free — No API Key Required!** Default: `https://router.project-osrm.org` | Real road-network geometry, distance, and ETA calculations out of the box. |
| **`RESCUENET_SMS_WEBHOOK_URL`** | Optional | **Free** via [ntfy.sh](https://ntfy.sh), Discord/Slack webhooks, or Twilio free trial | Forwards live SOS SMS/push payloads externally. *(Built-in in-app Admin Mobile Alert Queue works with zero config.)* |

---

## 8-Role RBAC Security Model

Every API route enforces JWT verification, role permissions, and organization tenant isolation on the backend:

| Role | Scope & Key Permissions |
| :--- | :--- |
| `SUPER_ADMIN` | Cross-organization tenant provisioning, full platform monitoring, user/hospital/fleet management, all operational & AI endpoints |
| `ORG_ADMIN` | Organization-scoped monitoring, user provisioning, hospital & ambulance registration, SMS relay acknowledgement, audit logs |
| `DISPATCHER` | Incident triage, autonomous orchestration triggers & overrides, SafeRoute dispatch, RescueIQ & TraumaBridge SBAR |
| `AMBULANCE_DRIVER` | Assigned unit telemetry, route updates, hospital selection, status updates, FirstAid & SBAR read |
| `HOSPITAL_CLINICIAN` | TraumaReady bed/ICU/ED status updates, incoming incident response, SBAR handover acknowledgement |
| `HOSPITAL_BED_MANAGER` | Hospital capacity, equipment counts, and ED diversion management |
| `VOLUNTEER` | Consent-gated proximity discovery and field response acceptance |
| `PUBLIC_USER` | Manual SOS, CrashSense evaluation, medical profile & contacts, RescueMesh relay, FirstAid & Tamil translation |

---

## Future Enhancements & Roadmap

RescueNet AI is continually evolving to bridge the gap between emergency services and cutting-edge technology. The planned roadmap includes:

1. **BLE & LoRa Peer-to-Peer Mesh Relay:** Extending `RescueMesh` beyond browser `localStorage` to allow disconnected smartphones in cellular dead zones to relay AES-256 encrypted SOS emergency packets peer-to-peer via Bluetooth Low Energy (BLE) and LoRa radios.
2. **Wearable & OBD-II Hardware Integration:** Direct native SDK bindings for Apple Watch, WearOS, and vehicle OBD-II dongles to capture high-G impact metrics, roll-overs, and biometric heart-rate spikes automatically in the background.
3. **Gemini Live Audio/Video Multimodal Streaming:** Integrating the Gemini Live API for real-time bidirectional voice and video streaming, allowing bystanders or paramedics to stream camera feeds directly to the Command Centre and Gemini AI triage engine.
4. **Smart City Traffic Light Corridor Preemption:** Integration with municipal IoT traffic control systems to automatically trigger green lights along the `SafeRoute` ambulance corridor, shaving critical minutes off transport times.
5. **Predictive Accident Hotspot Heatmaps:** Machine learning analysis of historical crash records, road geometry, weather feeds, and time-of-day traffic patterns to proactively position ambulance fleets in high-risk zones before collisions occur.

---

## Safety & Academic Boundary Notice

RescueNet AI is an engineering prototype built to demonstrate end-to-end road accident detection, offline message resilience, AI-assisted first-aid guidance, and multi-portal emergency coordination. It is **not** a certified medical device or official 108/112/911 dispatch replacement. AI-generated first-aid guidance is informational support only and must never replace qualified clinicians or emergency services.

---

<div align="center">
  Built for faster, safer, AI-assisted emergency response.
</div>
