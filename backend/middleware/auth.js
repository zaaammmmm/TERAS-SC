import Session from '../models/Session.js';
import User from '../models/User.js';
import {
  SESSION_COOKIE_NAME,
  checkCentralSessionStatus,
  clearSessionCookies,
  getSsoConfig,
  notifyCentralActivity,
  parseCookies,
  sha256Hex,
  writeAuditLog,
} from '../utils/sso.js';
import { verifyCsrfForCookieAuth } from './security.js';

export function protectWithOptions({ sensitive = false, skipIdleExtend = false } = {}) {
  return async (req, res, next) => {
    const cookies = parseCookies(req);
    const cookieToken = cookies[SESSION_COOKIE_NAME];
    const authHeader = req.headers.authorization;
    const bearerToken =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : '';

    const rawToken = cookieToken || bearerToken;
    const authMethod = cookieToken ? 'cookie' : bearerToken ? 'bearer' : null;

    if (!rawToken) {
      return res.status(401).json({ message: 'Not authorized, no token' });
    }

    if (authMethod === 'cookie' && !verifyCsrfForCookieAuth(req, res)) {
      return;
    }

    try {
      const tokenHash = sha256Hex(rawToken);
      const session = await Session.findOne({ tokenHash, revokedAt: null });

      if (!session) {
        if (authMethod === 'cookie') clearSessionCookies(res, req);
        return res.status(401).json({ message: 'Not authorized, invalid session' });
      }

      const now = new Date();
      const nowMs = now.getTime();
      const cfg = getSsoConfig();

      if (nowMs >= new Date(session.expiresAt).getTime()) {
        session.revokedAt = now;
        session.revokedReason = 'absolute_expired';
        await session.save();
        if (authMethod === 'cookie') clearSessionCookies(res, req);
        return res.status(401).json({ message: 'Sesi telah berakhir (batas waktu maksimum).' });
      }

      if (session.authSource === 'mysuka' && nowMs >= new Date(session.idleExpiresAt).getTime()) {
        session.revokedAt = now;
        session.revokedReason = 'idle_expired';
        await session.save();
        if (authMethod === 'cookie') clearSessionCookies(res, req);
        return res.status(401).json({ message: 'Sesi berakhir karena tidak ada aktivitas.' });
      }

      if (session.authSource === 'mysuka') {
        const lastCheckMs = new Date(session.lastCentralCheckAt || 0).getTime();
        const shouldCheckCentral =
          sensitive || nowMs - lastCheckMs >= cfg.centralValidationIntervalMs;

        if (shouldCheckCentral) {
          const central = await checkCentralSessionStatus(
            { sub: session.mysukaSub, sid: session.mysukaSid },
            cfg
          );
          if (!central.active) {
            session.revokedAt = now;
            session.revokedReason = central.reason || 'central_revoked';
            await session.save();
            if (authMethod === 'cookie') clearSessionCookies(res, req);
            await writeAuditLog({
              event: 'sso_central_session_rejected',
              userId: session.user,
              mysukaSub: session.mysukaSub,
              authSource: 'mysuka',
              status: 'failure',
              reason: session.revokedReason,
              req,
            });
            return res.status(401).json({ message: 'Sesi My-SUKA sudah tidak aktif atau dicabut.' });
          }
          session.lastCentralCheckAt = now;
        }

        const isBackgroundPoll =
          skipIdleExtend ||
          req.headers['x-background-check'] === '1' ||
          req.query?.poll === '1';

        if (!isBackgroundPoll) {
          const nextIdleMs = Math.min(
            nowMs + cfg.idleTimeoutMs,
            new Date(session.expiresAt).getTime()
          );
          session.idleExpiresAt = new Date(nextIdleMs);
          session.lastActivityAt = now;
          await notifyCentralActivity(
            { sub: session.mysukaSub, sid: session.mysukaSid },
            cfg
          );
        }

        await session.save();
      }

      const user = await User.findById(session.user).select('-password');
      if (!user) {
        session.revokedAt = now;
        session.revokedReason = 'user_missing';
        await session.save();
        if (authMethod === 'cookie') clearSessionCookies(res, req);
        return res.status(401).json({ message: 'Not authorized, user not found' });
      }

      req.user = user;
      req.session = session;
      req.authSource = session.authSource;
      req.authMethod = authMethod;
      return next();
    } catch (error) {
      console.error('Auth middleware error:', error.message);
      return res.status(401).json({ message: 'Not authorized' });
    }
  };
}

const protect = protectWithOptions();
const protectSensitive = protectWithOptions({ sensitive: true });
const protectReadOnlyPoll = protectWithOptions({ skipIdleExtend: true });

const admin = (req, res, next) => {
  if (req.user && req.user.role === 'admin') {
    next();
  } else {
    res.status(403).json({ message: 'Not authorized as admin' });
  }
};

export { admin, protect, protectReadOnlyPoll, protectSensitive };
