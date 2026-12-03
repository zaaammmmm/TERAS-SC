import {
  CSRF_COOKIE_NAME,
  getAllowedOrigins,
  parseCookies,
  timingSafeEqualStr,
} from '../utils/sso.js';

const rateStore = new Map();

export function resetRateLimits() {
  rateStore.clear();
}

export function createRateLimiter({ windowMs = 60_000, max = 30, keyPrefix = 'default' } = {}) {
  return (req, res, next) => {
    const now = Date.now();
    const ip = req.headers?.['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || 'unknown';
    const key = `${keyPrefix}:${ip}`;

    let entry = rateStore.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      rateStore.set(key, entry);
    }

    entry.count += 1;
    if (entry.count > max) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({
        message: 'Terlalu banyak permintaan. Silakan coba lagi nanti.',
      });
    }

    if (rateStore.size > 5000) {
      for (const [k, v] of rateStore.entries()) {
        if (v.resetAt <= now) rateStore.delete(k);
      }
    }

    return next();
  };
}

export function verifyCsrfForCookieAuth(req, res) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }

  const origin = req.headers?.origin;
  if (origin) {
    const allowedOrigins = getAllowedOrigins();
    if (!allowedOrigins.includes(origin)) {
      res.status(403).json({ message: 'Origin tidak diizinkan' });
      return false;
    }
  }

  const cookies = parseCookies(req);
  const cookieCsrf = cookies[CSRF_COOKIE_NAME];
  const headerCsrf = req.headers?.['x-csrf-token'];

  if (!cookieCsrf || typeof headerCsrf !== 'string' || !timingSafeEqualStr(cookieCsrf, headerCsrf)) {
    res.status(403).json({ message: 'CSRF token tidak valid' });
    return false;
  }

  return true;
}
