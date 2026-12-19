# RescueNet AI — API and Protocol Compatibility

## 1. Express Backend vs. Flutter Clients
| Protocol / Endpoint | Express Backend (`Rescue_AI`) | Flutter Status |
| :--- | :--- | :--- |
| Auth (`POST /api/auth/login`, `/register`) | Supported | Compatible; error extraction updated to read `error \| message \| detail`. |
| WebSocket (`/ws`, `/ws/command-centre`) | `POST /api/auth/ws-ticket` -> `?ticket=...` + `Origin` check | `ambulance_driver` updated with `fetchWsTicket()` & `connectCommandCentreWithTicket()`. Legacy `?token=` is rejected by Express. |
| AI FirstAid & Translate | `POST /api/ai/first-aid`, `/translate` (`requireAuth`) | `rescuenetai` updated to send `Authorization` header + `query`/`preferred_language`; Express accepts `query \|\| situation`. |
| CrashSense Confirm | `POST /api/crash-sense/events/:id/confirm` | Express accepts `decision \|\| action`. |
| RescueMesh Relay | Single-packet `POST /api/rescue-mesh/relay` + HKDF org key (`GET /api/rescue-mesh/session-key`) + AAD `${packetId}\|${orgId}` | **Sole supported Express protocol.** Legacy FastAPI batch relay (`{ packets: [...] }` with per-device keys) is retired on Express and not interoperable without migrating Flutter to HKDF/AAD. |
| Legacy FastAPI-only routes | `/api/incidents/simulate`, `/api/crash-sense/simulate`, `/api/orchestration/start`, `/api/safe-route/location/update` | Retired/not implemented on Express (replaced by `/api/incidents/sos`, `/api/crash-sense/evaluate`, `/api/driver/:id/status` `LOCATION_PING`). |
