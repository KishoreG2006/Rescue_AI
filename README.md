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

[Live Published App](https://ais-dev-aczpkxizycnmafwckz3fgx-893555657939.asia-east1.run.app) · [Interactive Demo Video Guide](#-interactive-demo-video-walkthrough-guide) · [How Anyone Can Use It](#-how-anyone-can-use-rescuenet-ai) · [Free API Keys Guide](#-free-api-keys--zero-cost-setup) · [7 Portals](#-seven-role-based-portals)

</div>

---

## 🎬 Interactive Animated Demo Video with English Voiceover

> **Note on Markdown Video Playback:** Standard Markdown files (`.md`) rendered on GitHub or static file viewers cannot execute dynamic JavaScript or interactive web simulations. Because of this, the **Interactive Animated Video Guide with English Voiceover** runs live inside the application.

[![Watch Interactive Video Guide with English Voiceover](src/assets/images/rescuenet_hero_banner_1797179970012.jpg)](https://ais-dev-aczpkxizycnmafwckz3fgx-893555657939.asia-east1.run.app)

👉 **[Click Here to Open the Live App & Play the Video Guide Instantly](https://ais-dev-aczpkxizycnmafwckz3fgx-893555657939.asia-east1.run.app)** *(The animated walkthrough video with English voiceover starts playing automatically upon opening!)*

### Walkthrough Chapters & Voiceover Script:
1. **Chapter 1: CrashSense & Public SOS** — Voiceover narrates 7-tier sensor impact evaluation, 60-second safety countdown, and bilingual FirstAid Guardian / Tamil translation.
2. **Chapter 2: SafeRoute & Ambulance Driver** — Voiceover explains real-road OSRM / Google Maps routing and hospital ETA ranking.
3. **Chapter 3: Command Centre & AI Intelligence** — Voiceover walks through live dispatch grid, RescueIQ briefs, and TraumaBridge SBAR handovers.
4. **Chapter 4: TraumaReady Hospital Portal** — Voiceover covers ICU capacity updates, ED status (`OPEN` / `BUSY` / `DIVERT`), and incoming ambulance tracking.
5. **Chapter 5: RescueMesh & PWA Mobile** — Voiceover demonstrates AES-256-GCM local encrypted offline queue and mobile PWA home screen installation.

## Why RescueNet AI?

Every minute lost between a road collision and definitive trauma care dramatically lowers survival rates. **RescueNet AI** bridges the fragmented gap between victims, bystanders, nearby volunteers, ambulance fleets, dispatchers, and hospital emergency departments:

- **Zero Single Points of Failure:** Manual SOS and emergency dispatch work **100% independently of AI**, while offline messages are **AES-256-GCM encrypted** locally in the browser until connectivity returns.
- **Clean-Slate Multi-Tenant Architecture:** Ships with **zero hardcoded sample records** — your first launch initializes a clean database ready for your real organization, hospitals, ambulances, volunteers, and responders.
- **Free-Tier Friendly & Ready Out of the Box:** Designed so anyone can deploy, publish, and unlock **every single AI, road-routing, real-time map, and alert feature using free API keys** plus automatic deterministic fallbacks.
- **Installable Mobile App (PWA):** Works seamlessly on desktop browsers and installs directly onto **Android & iOS** home screens with offline Workbox caching — no app store required.

---

## Seven Role-Based Portals

<p align="center">
  <img src="src/assets/images/rescuenet_portals_overview_1797179970137.jpg" alt="RescueNet AI Multi-Portal Dashboard Showcase" width="100%" />
</p>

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

## 🖼️ UI Screens & Downloadable Gallery

Below are the high-resolution UI screen mockups and architecture graphics created for RescueNet AI. You can right-click any image to download or inspect them:

| UI Screen / Graphic | Description | Download Link |
| :--- | :--- | :--- |
| **1. Hospital Portal (`TraumaReady`)** | Live incoming ambulance ETA stream, ICU & trauma bay occupancy rates, ED diversion toggle, and SBAR clinical handovers. | [Download UI Screen (`.jpg`)](src/assets/images/rescuenet_hospital_portal_screen_1797183445179.jpg) |
| **2. Command Centre Dashboard** | Google Maps corridor grid with active incidents, moving units, hospital pins, and autonomous orchestration timeline. | [Download UI Screen (`.jpg`)](src/assets/images/rescuenet_command_centre_screen_1797183457397.jpg) |
| **3. Public Responder SOS & CrashSense** | 7-tier impact test presets, 60-second safety countdown, manual SOS, and FirstAid Guardian AI recommendations. | [Download UI Screen (`.jpg`)](src/assets/images/rescuenet_public_sos_screen_1797183467449.jpg) |
| **4. Multi-Portal Ecosystem Overview** | Complete architecture layout covering all 7 role-based portals and workflows. | [Download Graphic (`.jpg`)](src/assets/images/rescuenet_portals_overview_1797179970137.jpg) |
| **5. CrashSense & SafeRoute Pipeline** | Detailed sensor impact evaluation and OSRM/Google Maps routing fallback architecture. | [Download Graphic (`.jpg`)](src/assets/images/rescuenet_crashsense_flow_1797179973370.jpg) |

<p align="center">
  <img src="src/assets/images/rescuenet_hospital_portal_screen_1797183445179.jpg" alt="Hospital Portal UI Screen" width="48%" />
  <img src="src/assets/images/rescuenet_command_centre_screen_1797183457397.jpg" alt="Command Centre UI Screen" width="48%" />
  <br /><br />
  <img src="src/assets/images/rescuenet_public_sos_screen_1797183467449.jpg" alt="Public SOS UI Screen" width="48%" />
  <img src="src/assets/images/rescuenet_portals_overview_1797179970137.jpg" alt="Portals Overview" width="48%" />
</p>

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
| **`RESCUENET_ENV`** | Optional | Set to `development` (default) or `production` | Controls production strictness and bootstrap rules. |
| **`RESCUENET_ADMIN_PASSCODE`** | Optional | Any strong passcode you choose | Master administrator bootstrap/login passcode override in production. |
| **`RESCUENET_JWT_SECRET`** | Optional | Any random 32+ char string | Persistent JWT signing secret across server restarts. |

> **Tip for AI Studio & Cloud Run Users:** If you are viewing the **published live app**, the required free API keys are already configured on the server — just open the app, set up your organization, and start using all features immediately!

---

## How Anyone Can Use RescueNet AI

### Option A: Use the Live Published App (Zero Setup)
1. **Open the App:** Launch the published app URL in any desktop or mobile browser.
2. **First-Run Platform Setup (Brand-New Clean Start):**
   - Because all sample data has been removed, the very first visitor initializes their workspace: enter an **Organization Name**, **Operating Region**, **Admin Name**, **Admin Email**, and **Password** to claim `SUPER_ADMIN` access.
3. **Create Role Accounts:**
   - Sign in as Admin to provision staff, **or** open **Sign In / Register → Create Account** so anyone can register as a **Public Responder**, **Volunteer**, **Ambulance Driver**, or **Hospital Clinician** under your organization (or create a new organization).
4. **Onboard Your Facilities & Fleet:**
   - **Hospital Portal:** Register your hospital facility with address, phone, GPS coordinates (`Use Device GPS`), ICU beds, trauma bays, and ventilators.
   - **Driver Portal:** Register ambulance units (`ALS` / `BLS`) with current coordinates.
5. **Run the Full Emergency Workflow:**
   - Trigger **Manual SOS** or test **CrashSense** in the **Public Responder** portal → Watch autonomous orchestration dispatch an ambulance in **Command Centre** → Update driver route & hospital selection in **Driver Portal** → Acknowledge SBAR handover & ICU capacity in **Hospital Portal**.
6. **Install on Your Phone (Mobile App):**
   - **Android (Chrome / Edge):** Tap the **Install App** button in the top bar (or browser menu → *Add to Home screen*).
   - **iOS (Safari):** Tap **Share** → **Add to Home Screen**.

### Option B: Run Locally or Self-Host Your Own Copy

```bash
# 1. Clone the repository
git clone <your-github-repo-url>
cd rescuenet-ai

# 2. Install dependencies
npm install

# 3. Configure environment variables using free API keys
cp .env.example .env
# Edit .env and paste your free GEMINI_API_KEY and VITE_GOOGLE_MAPS_API_KEY

# 4. Start development server (serves React + Express API + WebSockets on port 3000)
npm run dev
```

For a **production build**:

```bash
npm run build
npm start
```

Open `http://localhost:3000` in your browser.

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

## Project Structure

```text
├── server.ts                  # Express API, JWT/RBAC middleware, WebSocket server, Vite/dist serving
├── server/
│   ├── db.ts                  # SQLite WAL schema & 8-role RBAC permission matrix (clean initial DB)
│   ├── ai.ts                  # Gemini AI service + deterministic WHO/IFRC medical & Tamil fallbacks
│   └── engines.ts             # CrashSense 7-tier evaluator, SafeRoute OSRM/Google engine, Orchestrator
├── src/
│   ├── App.tsx                # Multi-portal shell, first-run onboarding, auth modal, WebSocket sync
│   ├── components/
│   │   ├── HospitalPortal.tsx       # TraumaReady hospital capacity & incoming dispatch portal
│   │   ├── PublicPortal.tsx         # Manual SOS, CrashSense Lab, Medical Profile, RescueMesh, FirstAid
│   │   ├── DriverPortal.tsx         # Ambulance unit assignment, SafeRoute & telemetry updates
│   │   ├── CommandCentrePortal.tsx  # Live dispatch dashboard, overrides, RescueIQ & SBAR
│   │   ├── VolunteerPortal.tsx      # Nearby responder discovery & incident alerts
│   │   ├── AdminPortal.tsx          # Live 10s monitor, tenants, users, SMS alerts, security & audit
│   │   ├── WorkbenchPortal.tsx      # Automated AI medical safety evaluation suite
│   │   ├── RouteMapPanel.tsx        # Real Google Maps canvas with markers & route polylines
│   │   ├── PWAInstallButton.tsx     # One-click mobile/desktop PWA installation prompt
│   │   └── OfflineIndicator.tsx     # Network status banner for RescueMesh offline resilience
│   ├── lib/
│   │   ├── api.ts                   # Typed authenticated fetch wrapper
│   │   └── rescueMeshCrypto.ts      # Web Crypto AES-256-GCM encryption & local offline queue
│   └── assets/images/               # Project showcase & architecture graphics
├── public/                    # PWA icons, manifest assets, favicon
├── .env.example               # Free API key configuration template
└── vite.config.ts             # Vite 8 + Tailwind v4 + Workbox PWA configuration
```

---

## Future Enhancements & Roadmap

RescueNet AI is continually evolving to bridge the gap between emergency services and cutting-edge technology. The planned roadmap includes:

1. **BLE & LoRa Peer-to-Peer Mesh Relay:** Extending `RescueMesh` beyond browser `localStorage` to allow disconnected smartphones in cellular dead zones to relay AES-256 encrypted SOS emergency packets peer-to-peer via Bluetooth Low Energy (BLE) and LoRa radios.
2. **Wearable & OBD-II Hardware Integration:** Direct native SDK bindings for Apple Watch, WearOS, and vehicle OBD-II dongles to capture high-G impact metrics, roll-overs, and biometric heart-rate spikes automatically in the background.
3. **Gemini Live Audio/Video Multimodal Streaming:** Integrating the Gemini Live API for real-time bidirectional voice and video streaming, allowing bystanders or paramedics to stream camera feeds directly to the Command Centre and Gemini AI triage engine.
4. **Smart City Traffic Light Corridor Preemption:** Integration with municipal IoT traffic control systems to automatically trigger green lights along the `SafeRoute` ambulance corridor, shaving critical minutes off transport times.
5. **Predictive Accident Hotspot Heatmaps:** Machine learning analysis of historical crash records, road geometry, weather feeds, and time-of-day traffic patterns to proactively position ambulance fleets in high-risk zones before collisions occur.
6. **Multi-Language Voice Dispatch & IVR Integration:** Expanding the bilingual English-Tamil voice assistant to support regional emergency voice call-ins and automated Interactive Voice Response (IVR) callbacks.

---

## Safety & Academic Boundary Notice

RescueNet AI is an engineering prototype built to demonstrate end-to-end road accident detection, offline message resilience, AI-assisted first-aid guidance, and multi-portal emergency coordination. It is **not** a certified medical device or official 108/112/911 dispatch replacement. AI-generated first-aid guidance is informational support only and must never replace qualified clinicians or emergency services.

---

<div align="center">
  Built for faster, safer, AI-assisted emergency response.
</div>
