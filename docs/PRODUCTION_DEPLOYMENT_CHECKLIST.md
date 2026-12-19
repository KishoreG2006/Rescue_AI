# RescueNet AI — Production Deployment Checklist

1. **Environment & Secrets (Never commit `.env`):**
   - Set `RESCUENET_ENV=production`.
   - Set `RESCUENET_JWT_SECRET` (cryptographically random, >= 32 chars).
   - Set `RESCUENET_DATA_ENCRYPTION_KEY` (32-byte hex or base64) and `RESCUENET_DATA_ENCRYPTION_KEY_VERSION=v1`.
   - Set `RESCUENET_ALLOWED_ORIGINS` to exact `https://` origin(s) (never `*`).
   - Set `RESCUENET_TRUST_PROXY=true` only behind a trusted TLS-terminating reverse proxy.
   - Set `RESCUENET_DB_PATH` on persistent encrypted storage with `0600` file permissions.
   - Configure `GEMINI_API_KEY`, `GOOGLE_MAPS_API_KEY` (server-restricted), and `VITE_GOOGLE_MAPS_API_KEY` (HTTP-referrer restricted).
2. **Reverse Proxy & TLS (Nginx/Caddy/ALB example):**
   - Terminate TLS 1.2/1.3 at the proxy; redirect HTTP -> HTTPS.
   - Forward `Host`, `X-Forwarded-For`, `X-Forwarded-Proto`, and WebSocket `Upgrade`/`Connection` headers for `/ws` and `/ws/command-centre`.
3. **Build & Startup:**
   - Run `npm run lint && npm run build`.
   - Start with `NODE_ENV=production` (`tsx server.ts`).
   - Bootstrap the first `SUPER_ADMIN` immediately via `POST /api/auth/bootstrap-admin`.
4. **Mobile Release:**
   - Replace debug `signingConfig` in both `build.gradle.kts` files with a production release keystore.
   - Build with `--dart-define=API_BASE_URL=https://<your-domain>` (`usesCleartextTraffic=false` in release).
