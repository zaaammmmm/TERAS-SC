# TERAS-SC My-SUKA SSO v1.1.0 — Deployment & Migration Guide

## 1. Environment Variables

### Backend (`backend/.env` / Vercel Backend Env)
- `MONGODB_URI`: MongoDB connection string
- `FRONTEND_URL`: e.g. `https://mysuka.web.id`
- `COOKIE_SAME_SITE`: `lax` (recommended with `/terassc/api/*` same-origin proxy) or `none` (cross-origin HTTPS)
- `COOKIE_PATH`: `/terassc` when served behind `/terassc/api/*` proxy (or `/` when calling backend origin directly)
- `MYSUKA_ISSUER`: `https://mysuka.web.id`
- `MYSUKA_CLIENT_ID`: `terassc`
- `MYSUKA_CLIENT_SECRET`: unique service secret (backend-only, never expose to frontend or Git)
- `MYSUKA_CALLBACK_URL`: `https://mysuka.web.id/terassc/sso-callback`
- `MYSUKA_JWKS_URL`: `https://mysuka.web.id/.well-known/jwks.json`
- `MYSUKA_DASHBOARD_URL`: `/terassc/dashboard`
- `MYSUKA_LAUNCH_URL`, `MYSUKA_EXCHANGE_URL`, `MYSUKA_SESSION_STATUS_URL`, `MYSUKA_ACTIVITY_URL`
- `MYSUKA_SESSION_VALIDATION_INTERVAL_MS`: `60000`–`300000` (default `180000` = 3 minutes)

### Frontend (`frontend/.env` / Vercel Frontend Env)
- `VITE_API_BASE_URL=/terassc/api` (uses same-origin rewrite in `frontend/vercel.json`)
- `VITE_MYSUKA_PORTAL_URL=https://mysuka.web.id/dashboard`

## 2. Database Migration & Rollback

Additive migration (`backend/migrations/001_mysuka_sso_mapping.js`):
- Creates unique partial index on `User.mysukaUserId` (`{ mysukaUserId: { $type: 'string' } }`) and indexes on `Session`, `SsoTransaction`, `SsoHandoff`, `AuditLog`.
- Categorizes existing `admin` accounts as `authSource: 'local', localLoginAllowed: true` and `user` accounts as `authSource: 'local', localLoginAllowed: false`.
- Migrates non-conflicting legacy `ssoId` fields to `mysukaUserId` (conflicts are logged to `AuditLog` for manual admin reconciliation).

Run migration:
```bash
cd backend
npm run migrate:sso
```

Rollback (preserves all existing users and bookings):
```bash
cd backend
npm run migrate:sso:down
```

Manual admin reconciliation for conflicting legacy accounts:
`POST /auth/admin/reconcile-sso` (Admin session + CSRF required) with `{ userId, mysukaUserId }`.

## 3. Endpoints

- `GET /auth/sso/login`: Starts Authorization Code + PKCE (S256) flow with browser-bound `SsoTransaction`.
- `POST /auth/sso/callback`: Validates `state` + browser binding, exchanges `code` server-to-server, verifies RS256 JWKS JWT, deduplicates `jti`, JIT-provisions user by `sub`, issues `HttpOnly` session cookie.
- `POST /auth/sso/backchannel-logout`: Verifies signed logout JWT (`iss`, `aud=terassc`, `exp`, `typ`, `jti`), idempotently revokes active SSO sessions by `sub`/`sid`.
- `GET /auth/session`: Returns current session & user state (read-only poll; never extends idle timer).
- `POST /auth/activity`: Meaningful user activity ping (extends 30-min idle timer & notifies My-SUKA central activity).
- `POST /auth/session/rotate`: Rotates session token & cookies.
- `POST /auth/login`: Local password login restricted to approved admin/operational accounts (`localLoginAllowed`).
- `POST /auth/logout`: Revokes only current local microapp session.

## 4. Security Notes

- Path `/terassc` under `https://mysuka.web.id` shares the same JavaScript origin as sibling path-mounted apps; session tokens are stored exclusively in `HttpOnly` cookies (not `localStorage`) and mutations enforce `X-CSRF-Token` + `Origin` checks.
- For stronger isolation in future, consider moving to a dedicated subdomain (`terassc.mysuka.web.id`) with strict CSP.
