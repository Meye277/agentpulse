# Deploying AgentPulse

This guide covers building, hardening, and operating AgentPulse in production environments (Docker, Google Cloud Run, Fly.io, Railway, or bare Node.js hosts).

---

## 1. Production Build & Start

AgentPulse is a single-service full-stack application (`server.ts` serving both the `/api/*` guardrail engine and the compiled Vite React bundle in `dist/`):

```bash
npm ci
npm run build
NODE_ENV=production npm start
```

- Default listening address: `0.0.0.0:3000` (configurable via `PORT`).
- Static assets are served from `./dist` when `NODE_ENV=production`.

---

## 2. Production Environment Hardening

Configure secrets through your platform's secret manager or environment variables (never commit `.env` files):

| Variable | Recommended Production Value | Notes |
| --- | --- | --- |
| `NODE_ENV` | `production` | Enables static `dist/` serving and disables Vite dev middleware. |
| `PORT` | `3000` (or platform `$PORT`) | HTTP port bound by Express. |
| `AGENTPULSE_API_KEY` | Strong random secret (`ap_live_...`) | Authenticates external `POST /api/v1/guardrails/evaluate` requests. |
| `ALLOW_DEMO_API_KEY` | `false` | **Important:** Disables the public `ap_live_demo_001` test key in production. |
| `WEBHOOK_URL` | `https://...` | Public HTTPS endpoint for `NEEDS_APPROVAL` and `BLOCK` webhook alerts. Private/loopback/metadata IPs are rejected automatically. |
| `GEMINI_API_KEY` | Optional server key | Required only if you want Live Agent Runner available without visitor BYOK keys. |
| `APP_URL` | Public HTTPS origin | Canonical service URL. |

---

## 3. Persistent Runtime State (`.data/`)

AgentPulse persists policies, pending approvals, audit logs, and rotated API keys atomically to `.data/agentpulse-store.json` (with `0600` file permissions).

- **Containerized deployments:** Mount a persistent volume at `/app/.data` so policy rules, approvals, and audit trails survive container restarts.
- **Ephemeral/stateless deployments (e.g., Cloud Run without volume):** Set `AGENTPULSE_API_KEY` and `WEBHOOK_URL` as environment variables so authentication and alert routing remain consistent across cold starts.

---

## 4. Health Checks

Configure your load balancer or container orchestrator to probe:

- `GET /api/health` (or `GET /api/v1/health`)
- Returns `HTTP 200` with `{ "status": "ok", "persistence": { "ok": true, "writable": true } }` when `.data/` is writable, or `HTTP 503` if storage is degraded.

---

## 5. Example Dockerfile

```dockerfile
FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/src ./src
RUN mkdir -p /app/.data
EXPOSE 3000
CMD ["npm", "start"]
```

---

## 6. Security Checklist Before Go-Live

1. Set `ALLOW_DEMO_API_KEY=false` and configure a strong `AGENTPULSE_API_KEY`.
2. Terminate TLS (HTTPS) at your reverse proxy or cloud ingress (`trust proxy` is already enabled in `server.ts`).
3. Restrict dashboard console routes (`/api/v1/guardrails/policy`, `/api/v1/guardrails/approvals/*`, `/api/v1/guardrails/security/*`) behind your internal VPN, SSO proxy (e.g., Cloudflare Access / IAP), or private network if hosting for internal teams.
4. Keep `WEBHOOK_URL` pointed at an HTTPS receiver that validates `X-AgentPulse-Event`.
