# RescueNet AI — Complete User & Onboarding Guide

Welcome to **RescueNet AI**. Whether you are a **Public User**, **Volunteer Responder**, **Ambulance Driver**, **Hospital Clinician**, or **Emergency Dispatcher**, this comprehensive guide walks you through every stage from initial sign-in to mastering all features and buttons across the platform.

---

## Table of Contents
1. [Getting Started: Login & Account Registration](#1-getting-started-login--account-registration)
2. [Portal 1: Public Responder & CrashSense SOS](#2-portal-1-public-responder--crashsense-sos)
3. [Portal 2: Ambulance Driver & SafeRoute Navigation](#3-portal-2-ambulance-driver--saferoute-navigation)
4. [Portal 3: TraumaReady Hospital Portal & Bed Management](#4-portal-3-traumaready-hospital-portal--bed-management)
5. [Portal 4: Command Centre & AI Intelligence Dispatch](#5-portal-4-command-centre--ai-intelligence-dispatch)
6. [Portal 5: Volunteer Network & Admin Tenants](#6-portal-5-volunteer-network--admin-tenants)
7. [RescueMesh Offline Resilience & Mobile PWA Installation](#7-rescuemesh-offline-resilience--mobile-pwa-installation)

---

## 1. Getting Started: Login & Account Registration

When you first open RescueNet AI, the platform initializes with a clean multi-tenant database.

### Step-by-Step Instructions:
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

## 2. Portal 1: Public Responder & CrashSense SOS

Designed for citizens, witnesses, and victims during a road collision or medical emergency.

### Key Buttons & Features:
- **Manual SOS Button:** Press and hold for 3 seconds to instantly broadcast an emergency SOS alert with your device GPS coordinates to nearby ambulances and command dispatchers.
- **CrashSense Impact Testing Lab:** Select from 7 severity tiers (Low, Moderate, Severe Vehicle Crash, Extreme) to simulate automatic accelerometer/gyroscope crash detection.
- **60-Second Safety Countdown:** When a crash is detected, a 60-second countdown timer begins with alert chimes. If you are safe, tap **"I Am Safe / Cancel"** to dismiss false alarms before dispatch triggers.
- **FirstAid Guardian AI:** Enter symptoms or injury details in English or Tamil to receive instant first-aid action lists and safety warnings.

<p align="center">
  <img src="src/assets/images/rescuenet_public_sos_screen_1797183467449.jpg" alt="Public Responder SOS UI Screen" width="100%" />
</p>

---

## 3. Portal 2: Ambulance Driver & SafeRoute Navigation

Built for paramedics and ambulance drivers handling emergency transport.

### Key Buttons & Features:
- **Assigned Incidents Table:** View incoming emergency retrieval tasks dispatched by the command center.
- **SafeRoute Hospital Recommendations:** Displays optimal receiving hospitals ranked by real-road travel ETA (via OSRM or Google Maps Routes API) and available trauma bays/ICU beds.
- **Status Progression Buttons:** 
  - Click **"Mark Dispatched"** when leaving the station.
  - Click **"Arrived on Scene"** upon reaching the patient.
  - Click **"Transporting to Hospital"** when en route to the trauma center.
  - Click **"Arrived at Hospital"** upon safe handover.

---

## 4. Portal 3: TraumaReady Hospital Portal & Bed Management

Built for hospital clinicians, ER doctors, and bed managers.

### Key Buttons & Features:
- **Incoming Ambulance Stream:** Real-time list of inbound ambulances with live ETA countdowns and trauma bay assignments.
- **Capacity Counters:** Update ICU beds, trauma bays, ventilators, and blood bank stock counts instantly.
- **ED Diversion Toggle:** Switch your Emergency Department status between **`OPEN`**, **`BUSY`**, and **`DIVERTED`** to help dispatchers route ambulances to available facilities.
- **SBAR Clinical Handover:** Review and acknowledge structured Situation-Background-Assessment-Recommendation clinical briefs sent by paramedics.

<p align="center">
  <img src="src/assets/images/rescuenet_hospital_portal_screen_1797183445179.jpg" alt="Hospital Portal UI Screen" width="100%" />
</p>

---

## 5. Portal 4: Command Centre & AI Intelligence Dispatch

Built for emergency dispatchers and operations controllers.

### Key Buttons & Features:
- **Interactive Google Maps Grid:** Real-world map displaying active accident incident pins, moving ambulance units, and hospital readiness markers.
- **Autonomous Orchestrator Timeline:** Step-by-step visual timeline tracking incident dispatch, driver acceptance, arrival, and hospital transport.
- **RescueIQ AI Briefs:** Instant AI-synthesized summaries of multi-vehicle collisions, road blockages, and casualty counts.

<p align="center">
  <img src="src/assets/images/rescuenet_command_centre_screen_1797183457397.jpg" alt="Command Centre UI Screen" width="100%" />
</p>

---

## 6. Portal 5: Volunteer Network & Admin Tenants

- **Volunteer Portal:** Consent-gated GPS discovery allowing certified first responders to accept proximity-based emergency alerts and assist victims before ambulance arrival.
- **Admin Portal:** Live 10-second system monitor, multi-organization tenant provisioning, 8-role RBAC security matrix viewer, and audit logs.

---

## 7. RescueMesh Offline Resilience & Mobile PWA Installation

- **RescueMesh Offline Queue:** When cellular signal is lost, SOS emergency payloads are encrypted client-side using **Web Crypto AES-256-GCM** and saved persistently in browser storage, auto-syncing when connectivity returns.
- **Mobile PWA Installation:** 
  - **Android (Chrome/Edge):** Tap the **Install App** button in the header or browser menu (*Add to Home screen*).
  - **iOS (Safari):** Tap **Share** → **Add to Home Screen** to run RescueNet AI as a native full-screen mobile app.

---
<div align="center">
  <strong>RescueNet AI — Built for faster, safer, AI-assisted emergency response.</strong>
</div>
