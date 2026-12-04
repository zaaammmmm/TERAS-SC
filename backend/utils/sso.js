import crypto from 'crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import AuditLog from '../models/AuditLog.js';

const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_IDLE_WARNING_MS = 2 * 60 * 1000;
const DEFAULT_ABSOLUTE_LIFETIME_MS = 8 * 60 * 60 * 1000;
const DEFAULT_VALIDATION_INTERVAL_MS = 3 * 60 * 1000;
const MIN_VALIDATION_INTERVAL_MS = 60 * 1000;
const MAX_VALIDATION_INTERVAL_MS = 5 * 60 * 1000;
const MAX_HANDOFF_TTL_SECONDS = 60;

export const SESSION_COOKIE_NAME = 'terassc_session';
export const CSRF_COOKIE_NAME = 'terassc_csrf';
export const SSO_TX_COOKIE_NAME = 'terassc_sso_tx';

const jwksCache = new Map();

export function resetJwksCache() {
  jwksCache.clear();
}

export function getAllowedOrigins(env = process.env) {
  return [
    'https://mysuka.web.id',
    'https://terassc.netlify.app',
    'https://terassc.vercel.app',
    'http://localhost:5173',
    'http://localhost:5174',
    'http://localhost:3000',
    'http://localhost:3001',
    'http://localhost:5000',
    env.FRONTEND_URL,
  ].filter(Boolean);
}

export function getSsoConfig(env = process.env) {
  const issuer = (env.MYSUKA_ISSUER || '').replace(/\/$/, '');
  const clientId = env.MYSUKA_CLIENT_ID || 'terassc';
  const rawValidationMs = Number(env.MYSUKA_SESSION_VALIDATION_INTERVAL_MS);
  const centralValidationIntervalMs = Number.isFinite(rawValidationMs) && rawValidationMs > 0
    ? (env.NODE_ENV === 'test'
        ? rawValidationMs
        : Math.min(MAX_VALIDATION_INTERVAL_MS, Math.max(MIN_VALIDATION_INTERVAL_MS, rawValidationMs)))
    : DEFAULT_VALIDATION_INTERVAL_MS;

  const parseDuration = (raw, fallback) => {
    const val = Number(raw);
    return Number.isFinite(val) && val > 0 ? val : fallback;
  };

  return {
    issuer,
    clientId,
    clientSecret: env.MYSUKA_CLIENT_SECRET || '',
    callbackUrl: env.MYSUKA_CALLBACK_URL || '',
    jwksUrl: env.MYSUKA_JWKS_URL || (issuer ? `${issuer}/.well-known/jwks.json` : ''),
    dashboardUrl: env.MYSUKA_DASHBOARD_URL || '/terassc/dashboard',
    portalDashboardUrl: env.MYSUKA_PORTAL_DASHBOARD_URL || (issuer ? `${issuer}/dashboard` : 'https://mysuka.web.id/dashboard'),
    launchUrl: env.MYSUKA_LAUNCH_URL || (issuer ? `${issuer}/api/sso/launch` : ''),
    exchangeUrl: env.MYSUKA_EXCHANGE_URL || (issuer ? `${issuer}/api/sso/exchange` : ''),
    sessionStatusUrl: env.MYSUKA_SESSION_STATUS_URL || (issuer ? `${issuer}/api/sso/session/status` : ''),
    activityUrl: env.MYSUKA_ACTIVITY_URL || (issuer ? `${issuer}/api/sso/session/activity` : ''),
    logoutTyp: env.MYSUKA_LOGOUT_TYP || 'mysuka_backchannel_logout',
    idleTimeoutMs: parseDuration(env.MYSUKA_IDLE_TIMEOUT_MS, DEFAULT_IDLE_TIMEOUT_MS),
    idleWarningMs: parseDuration(env.MYSUKA_IDLE_WARNING_MS, DEFAULT_IDLE_WARNING_MS),
    absoluteLifetimeMs: parseDuration(env.MYSUKA_ABSOLUTE_LIFETIME_MS, DEFAULT_ABSOLUTE_LIFETIME_MS),
    localSessionLifetimeMs: parseDuration(env.LOCAL_SESSION_LIFETIME_MS, DEFAULT_ABSOLUTE_LIFETIME_MS),
    centralValidationIntervalMs,
  };
}

export function assertHttpsUrl(rawUrl, label, env = process.env) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`${label} is not a valid URL`);
  }
  if (parsed.protocol !== 'https:' && env.NODE_ENV === 'production') {
    throw new Error(`${label} must use HTTPS in production`);
  }
  return parsed;
}

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function sha256Base64Url(value) {
  return crypto.createHash('sha256').update(String(value)).digest('base64url');
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function createPkcePair() {
  const codeVerifier = randomToken(32);
  const codeChallenge = sha256Base64Url(codeVerifier);
  return { codeVerifier, codeChallenge };
}

export function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function getJwks(jwksUrl, { forceRefresh = false } = {}) {
  const parsed = assertHttpsUrl(jwksUrl, 'MYSUKA_JWKS_URL');
  const key = parsed.toString();
  if (forceRefresh || !jwksCache.has(key)) {
    jwksCache.set(key, createRemoteJWKSet(parsed, { cooldownDuration: 1000 }));
  }
  return jwksCache.get(key);
}

async function jwtVerifyWithRefresh(token, cfg) {
  const verifyOptions = {
    algorithms: ['RS256'],
    issuer: cfg.issuer,
    audience: cfg.clientId,
    clockTolerance: 5,
  };
  try {
    return await jwtVerify(token, getJwks(cfg.jwksUrl), verifyOptions);
  } catch (error) {
    if (error?.code === 'ERR_JWKS_NO_MATCHING_KEY') {
      return await jwtVerify(token, getJwks(cfg.jwksUrl, { forceRefresh: true }), verifyOptions);
    }
    throw error;
  }
}

export async function verifyHandoffJwt(handoffToken, cfg) {
  const { payload } = await jwtVerifyWithRefresh(handoffToken, cfg);

  const profile = payload.profile && typeof payload.profile === 'object' && !Array.isArray(payload.profile)
    ? payload.profile
    : null;

  if (
    payload.typ !== 'mysuka_sso' ||
    payload.service_id !== cfg.clientId ||
    typeof payload.sub !== 'string' ||
    !payload.sub.trim() ||
    typeof payload.jti !== 'string' ||
    !payload.jti.trim() ||
    !Number.isInteger(payload.iat) ||
    !Number.isInteger(payload.exp) ||
    payload.exp <= payload.iat ||
    (payload.exp - payload.iat) > MAX_HANDOFF_TTL_SECONDS ||
    !profile ||
    profile.status !== 'active'
  ) {
    const err = new Error('Token SSO tidak valid untuk TERAS-SC');
    err.code = 'ERR_JWT_CLAIM_VALIDATION_FAILED';
    throw err;
  }

  return payload;
}

export async function verifyLogoutJwt(logoutToken, cfg) {
  const { payload } = await jwtVerifyWithRefresh(logoutToken, cfg);

  const isOidcLogoutEvent =
    payload.typ === 'logout+jwt' &&
    payload.events &&
    typeof payload.events === 'object' &&
    'http://schemas.openid.net/event/backchannel-logout' in payload.events;

  const isValidTyp =
    payload.typ === cfg.logoutTyp ||
    payload.typ === 'mysuka_backchannel_logout' ||
    payload.typ === 'mysuka_logout' ||
    isOidcLogoutEvent;
  const hasSubjectOrSid =
    (typeof payload.sub === 'string' && payload.sub.trim().length > 0) ||
    (typeof payload.sid === 'string' && payload.sid.trim().length > 0);

  if (
    !isValidTyp ||
    payload.typ === 'mysuka_sso' ||
    typeof payload.jti !== 'string' ||
    !payload.jti.trim() ||
    !Number.isInteger(payload.exp) ||
    !hasSubjectOrSid
  ) {
    const err = new Error('Logout event token tidak valid');
    err.code = 'ERR_JWT_CLAIM_VALIDATION_FAILED';
    throw err;
  }

  return payload;
}

export async function exchangeAuthorizationCode({ code, codeVerifier, redirectUri }, cfg, fetchImpl = fetch) {
  const exchangeUrl = assertHttpsUrl(cfg.exchangeUrl, 'MYSUKA_EXCHANGE_URL');
  const response = await fetchImpl(exchangeUrl.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'authorization_code',
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    }),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = data.message || data.error_description || data.error || 'Penukaran authorization code gagal';
    const err = new Error(`exchange(${response.status}): ${detail}`);
    err.status = response.status;
    throw err;
  }

  const handoffToken =
    data.access_token || data.handoff_token || data.token || data.id_token || data.jwt;
  if (typeof handoffToken !== 'string' || !handoffToken) {
    throw new Error('Respons exchange tidak menyertakan handoff JWT');
  }
  return handoffToken;
}

export async function checkCentralSessionStatus({ sub, sid }, cfg, fetchImpl = fetch) {
  if (!cfg.sessionStatusUrl || !cfg.clientSecret) {
    return { active: false, reason: 'central_status_unconfigured' };
  }

  try {
    const statusUrl = assertHttpsUrl(cfg.sessionStatusUrl, 'MYSUKA_SESSION_STATUS_URL');
    const response = await fetchImpl(statusUrl.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        sub,
        ...(sid ? { sid } : {}),
      }),
    });

    if (response.status === 401 || response.status === 403 || response.status === 404) {
      return { active: false, reason: `central_http_${response.status}` };
    }
    if (!response.ok) {
      return { active: false, reason: `central_error_${response.status}` };
    }

    const data = await response.json().catch(() => ({}));
    const inactive =
      data.active === false ||
      data.status === 'revoked' ||
      data.status === 'expired' ||
      data.status === 'inactive';

    if (inactive) {
      return { active: false, reason: data.reason || data.status || 'central_inactive' };
    }
    return { active: data.active === true || data.status === 'active' };
  } catch (error) {
    return { active: false, reason: 'central_unreachable' };
  }
}

export async function notifyCentralActivity({ sub, sid }, cfg, fetchImpl = fetch) {
  if (!cfg.activityUrl || !cfg.clientSecret || !sub) return false;
  try {
    const activityUrl = assertHttpsUrl(cfg.activityUrl, 'MYSUKA_ACTIVITY_URL');
    const response = await fetchImpl(activityUrl.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        sub,
        ...(sid ? { sid } : {}),
      }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export function parseCookies(req) {
  const header = req.headers?.cookie;
  const result = {};
  if (!header || typeof header !== 'string') return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

export function isSecureRequest(req) {
  if (process.env.NODE_ENV === 'production') return true;
  if (req?.secure) return true;
  const proto = req?.headers?.['x-forwarded-proto'];
  return typeof proto === 'string' && proto.split(',')[0].trim() === 'https';
}

export function getCookieSameSite() {
  const configured = (process.env.COOKIE_SAME_SITE || '').toLowerCase();
  if (configured === 'none' || configured === 'lax' || configured === 'strict') {
    return configured;
  }
  return 'lax';
}

export function getCookiePath() {
  return process.env.COOKIE_PATH || '/';
}

export function setSessionCookies(res, req, { sessionToken, csrfToken, maxAgeMs }) {
  const secure = isSecureRequest(req);
  const sameSite = getCookieSameSite();
  const cookiePath = getCookiePath();
  const effectiveSecure = sameSite === 'none' ? true : secure;

  res.cookie(SESSION_COOKIE_NAME, sessionToken, {
    httpOnly: true,
    secure: effectiveSecure,
    sameSite,
    path: cookiePath,
    maxAge: maxAgeMs,
  });

  res.cookie(CSRF_COOKIE_NAME, csrfToken, {
    httpOnly: false,
    secure: effectiveSecure,
    sameSite,
    path: cookiePath,
    maxAge: maxAgeMs,
  });
}

export function clearSessionCookies(res, req) {
  const secure = isSecureRequest(req);
  const sameSite = getCookieSameSite();
  const cookiePath = getCookiePath();
  const effectiveSecure = sameSite === 'none' ? true : secure;

  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: effectiveSecure,
    sameSite,
    path: cookiePath,
  });
  res.clearCookie(CSRF_COOKIE_NAME, {
    httpOnly: false,
    secure: effectiveSecure,
    sameSite,
    path: cookiePath,
  });
}

export function setSsoTxCookie(res, req, txToken) {
  const secure = isSecureRequest(req);
  res.cookie(SSO_TX_COOKIE_NAME, txToken, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: getCookiePath(),
    maxAge: 5 * 60 * 1000,
  });
}

export function clearSsoTxCookie(res, req) {
  res.clearCookie(SSO_TX_COOKIE_NAME, {
    httpOnly: true,
    secure: isSecureRequest(req),
    sameSite: 'lax',
    path: getCookiePath(),
  });
}

export async function writeAuditLog({ event, userId, mysukaSub, authSource, status, reason, req }) {
  try {
    const ip = req?.headers?.['x-forwarded-for']?.split(',')[0]?.trim() || req?.ip || '';
    await AuditLog.create({
      event,
      ...(userId ? { userId } : {}),
      ...(mysukaSub ? { mysukaSub } : {}),
      ...(authSource ? { authSource } : {}),
      status,
      ...(reason ? { reason } : {}),
      ...(ip ? { ipHash: sha256Hex(ip).slice(0, 16) } : {}),
    });
  } catch (error) {
    console.error('AuditLog write error:', error.message);
  }
}

export function isLocalLoginPermitted(user) {
  if (!user || !user.password) return false;
  if (user.localLoginAllowed === true) return true;
  if (user.localLoginAllowed === false) return false;
  return user.role === 'admin' && user.authSource !== 'mysuka';
}
