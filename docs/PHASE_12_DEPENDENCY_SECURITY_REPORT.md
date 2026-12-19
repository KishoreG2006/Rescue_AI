# RescueNet AI — Phase 12 Dependency Security Report

## 1. npm Dependency Audit (`Rescue_AI`)
- **Production Runtime Dependencies (`npm audit --omit=dev`):** **0 vulnerabilities** (`0` critical, `0` high, `0` moderate, `0` low).
- **Full Tree (`npm audit`, including dev/build tools):** **4 moderate** vulnerabilities, `0` high, `0` critical:
  1. `glob` (`>=9.0.0 <13.0.7`) — transitive under `vite-plugin-pwa` / `workbox-build` (build-time only).
  2. `minimatch` (`>=7.0.0 <11.0.1`) — transitive under `glob` / `workbox-build` (build-time only).
  3. `workbox-build` (`>=7.4.0`) — transitive under `vite-plugin-pwa` (build-time service worker generation only).
  4. `vite-plugin-pwa` (`>=1.2.0`) — build-time PWA bundler; not reachable in production Express API runtime.
- **Decision:** No indiscriminate major downgrade applied to `vite-plugin-pwa`; production runtime exposure is none.

## 2. Flutter / Dart Dependencies (`RescueNetAI`)
- Both `rescuenetai` and `ambulance_driver` resolve cleanly under Dart `^3.14.3` / Flutter `3.50.3` with `pubspec.lock` pinned and `flutter analyze` passing with `0` issues.
