import express from 'express';
import { admin, protect, protectReadOnlyPoll, protectSensitive } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/security.js';
import Session from '../models/Session.js';
import SsoHandoff from '../models/SsoHandoff.js';
import SsoTransaction from '../models/SsoTransaction.js';
import User from '../models/User.js';
import {
  CSRF_COOKIE_NAME,
  SSO_TX_COOKIE_NAME,
  assertHttpsUrl,
  clearSessionCookies,
  clearSsoTxCookie,
  createPkcePair,
  exchangeAuthorizationCode,
  getSsoConfig,
  isLocalLoginPermitted,
  parseCookies,
  randomToken,
  setSessionCookies,
  setSsoTxCookie,
  sha256Hex,
  verifyHandoffJwt,
  verifyLogoutJwt,
  writeAuditLog,
} from '../utils/sso.js';

const router = express.Router();

const authRateLimiter = createRateLimiter({ windowMs: 60_000, max: 30, keyPrefix: 'auth' });
const callbackRateLimiter = createRateLimiter({ windowMs: 60_000, max: 30, keyPrefix: 'sso-cb' });
const logoutRateLimiter = createRateLimiter({ windowMs: 60_000, max: 60, keyPrefix: 'sso-logout' });
const activityRateLimiter = createRateLimiter({ windowMs: 60_000, max: 60, keyPrefix: 'activity' });

function sanitizeUser(user) {
  return {
    _id: user._id,
    name: user.name,
    email: user.email,
    role: user.role,
    ...(user.nim ? { nim: user.nim } : {}),
    ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
  };
}

function formatSessionMeta(session, cfg) {
  const nowMs = Date.now();
  const expiresAtMs = new Date(session.expiresAt).getTime();
  const idleExpiresAtMs = new Date(session.idleExpiresAt).getTime();
  return {
    authSource: session.authSource,
    expiresAt: session.expiresAt,
    idleExpiresAt: session.idleExpiresAt,
    absoluteRemainingMs: Math.max(0, expiresAtMs - nowMs),
    idleRemainingMs: Math.max(0, idleExpiresAtMs - nowMs),
    idleTimeoutMs: cfg.idleTimeoutMs,
    idleWarningMs: cfg.idleWarningMs,
  };
}

// @desc    Local login for approved operational admin/petugas accounts only
// @route   POST /auth/login
// @access  Public (restricted by policy)
router.post('/login', authRateLimiter, async (req, res) => {
  const identifier = (req.body?.identifier ?? req.body?.email ?? '').trim().toLowerCase();
  const password = req.body?.password;

  try {
    if (!identifier || typeof password !== 'string' || !password) {
      return res.status(400).json({ message: 'Email atau username dan password harus diisi' });
    }

    const loginEmail = identifier.includes('@')
      ? identifier
      : `${identifier}@student.uin-suka.ac.id`;

    const escapedEmail = loginEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const user = await User.findOne({
      email: { $regex: `^${escapedEmail}$`, $options: 'i' },
    });

    if (!user) {
      await writeAuditLog({
        event: 'local_login',
        authSource: 'local',
        status: 'failure',
        reason: 'user_not_found',
        req,
      });
      return res.status(401).json({ message: 'Invalid email or password' });
    }

    if (!isLocalLoginPermitted(user)) {
      await writeAuditLog({
        event: 'local_login_blocked',
        userId: user._id,
        authSource: 'local',
        status: 'failure',
        reason: 'primary_user_must_use_mysuka_sso',
        req,
      });
      return res.status(403).json({
        message: 'Login lokal hanya diizinkan untuk akun admin/petugas operasional. Silakan masuk melalui My-SUKA.',
      });
    }

    const passwordMatches = await user.matchPassword(password);
    if (!passwordMatches) {
      await writeAuditLog({
        event: 'local_login',
        userId: user._id,
        authSource: 'local',
        status: 'failure',
        reason: 'invalid_password',
        req,
      });
      return res.status(401).json({ message: 'Invalid email or password' });
    }

    const cfg = getSsoConfig();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + cfg.localSessionLifetimeMs);
    const sessionToken = randomToken(32);
    const csrfToken = randomToken(24);

    const session = await Session.create({
      tokenHash: sha256Hex(sessionToken),
      user: user._id,
      authSource: 'local',
      expiresAt,
      idleExpiresAt: expiresAt,
      lastActivityAt: now,
      lastCentralCheckAt: now,
    });

    setSessionCookies(res, req, {
      sessionToken,
      csrfToken,
      maxAgeMs: cfg.localSessionLifetimeMs,
    });

    await writeAuditLog({
      event: 'local_login',
      userId: user._id,
      authSource: 'local',
      status: 'success',
      req,
    });

    return res.json({
      ...sanitizeUser(user),
      authSource: 'local',
      csrfToken,
      session: formatSessionMeta(session, cfg),
    });
  } catch (error) {
    console.error('Local login error:', error.message);
    return res.status(500).json({ message: 'Server error during login' });
  }
});

// @desc    Initiate My-SUKA Authorization Code + PKCE (S256) login
// @route   GET /auth/sso/login
// @access  Public
router.get('/sso/login', authRateLimiter, async (req, res) => {
  const cfg = getSsoConfig();
  if (!cfg.issuer || !cfg.clientId || !cfg.callbackUrl || !cfg.launchUrl) {
    return res.status(503).json({ message: 'Konfigurasi My-SUKA SSO belum lengkap' });
  }

  try {
    const launchUrl = assertHttpsUrl(cfg.launchUrl, 'MYSUKA_LAUNCH_URL');
    assertHttpsUrl(cfg.callbackUrl, 'MYSUKA_CALLBACK_URL');
    assertHttpsUrl(cfg.jwksUrl, 'MYSUKA_JWKS_URL');
    assertHttpsUrl(cfg.exchangeUrl, 'MYSUKA_EXCHANGE_URL');

    const state = randomToken(32);
    const browserBinding = randomToken(32);
    const { codeVerifier, codeChallenge } = createPkcePair();

    await SsoTransaction.create({
      stateHash: sha256Hex(state),
      browserBindingHash: sha256Hex(browserBinding),
      codeVerifier,
      redirectUri: cfg.callbackUrl,
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    });

    setSsoTxCookie(res, req, browserBinding);

    launchUrl.searchParams.set('app', cfg.clientId);
    launchUrl.searchParams.set('client_id', cfg.clientId);
    launchUrl.searchParams.set('service_id', cfg.clientId);
    launchUrl.searchParams.set('redirect_uri', cfg.callbackUrl);
    launchUrl.searchParams.set('response_type', 'code');
    launchUrl.searchParams.set('state', state);
    launchUrl.searchParams.set('code_challenge', codeChallenge);
    launchUrl.searchParams.set('code_challenge_method', 'S256');

    if (req.query.format === 'json') {
      return res.json({ authorizeUrl: launchUrl.toString() });
    }
    return res.redirect(302, launchUrl.toString());
  } catch (error) {
    console.error('SSO login initiation error:', error.message);
    return res.status(503).json({ message: 'Gagal memulai sesi My-SUKA SSO' });
  }
});

// @desc    Complete My-SUKA Authorization Code + PKCE callback
// @route   POST /auth/sso/callback
// @access  Public (protected by state, browser-binding cookie, PKCE, and server-to-server exchange)
router.post('/sso/callback', callbackRateLimiter, async (req, res) => {
  const code = req.body?.code;
  const state = req.body?.state;
  const requestedRedirectUri = req.body?.redirect_uri;

  const cfg = getSsoConfig();
  if (!cfg.issuer || !cfg.clientId || !cfg.clientSecret || !cfg.callbackUrl || !cfg.jwksUrl || !cfg.exchangeUrl) {
    return res.status(503).json({ message: 'Konfigurasi My-SUKA SSO belum lengkap' });
  }

  const cookies = parseCookies(req);
  const browserBinding = cookies[SSO_TX_COOKIE_NAME];
  clearSsoTxCookie(res, req);

  if (typeof code !== 'string' || !code || typeof state !== 'string' || !state) {
    return res.status(400).json({ message: 'Parameter code dan state wajib diisi' });
  }

  if (requestedRedirectUri && requestedRedirectUri !== cfg.callbackUrl) {
    return res.status(400).json({ message: 'Redirect URI tidak sesuai allowlist' });
  }

  if (typeof browserBinding !== 'string' || !browserBinding) {
    await writeAuditLog({
      event: 'sso_callback',
      authSource: 'mysuka',
      status: 'failure',
      reason: 'missing_browser_binding',
      req,
    });
    return res.status(401).json({ message: 'Sesi browser transaksi SSO tidak ditemukan' });
  }

  try {
    const now = new Date();
    const tx = await SsoTransaction.findOneAndUpdate(
      {
        stateHash: sha256Hex(state),
        browserBindingHash: sha256Hex(browserBinding),
        usedAt: null,
        expiresAt: { $gt: now },
      },
      { $set: { usedAt: now } },
      { new: true }
    );

    if (!tx || tx.redirectUri !== cfg.callbackUrl) {
      await writeAuditLog({
        event: 'sso_callback',
        authSource: 'mysuka',
        status: 'failure',
        reason: 'invalid_or_replayed_state',
        req,
      });
      return res.status(401).json({ message: 'State SSO tidak valid atau sudah digunakan' });
    }

    const handoffToken = await exchangeAuthorizationCode(
      { code, codeVerifier: tx.codeVerifier, redirectUri: tx.redirectUri },
      cfg
    );

    const payload = await verifyHandoffJwt(handoffToken, cfg);

    try {
      await SsoHandoff.create({
        jti: payload.jti,
        kind: 'handoff',
        expiresAt: new Date(payload.exp * 1000),
      });
    } catch (error) {
      if (error.code === 11000) {
        await writeAuditLog({
          event: 'sso_callback',
          mysukaSub: payload.sub,
          authSource: 'mysuka',
          status: 'failure',
          reason: 'replayed_jti',
          req,
        });
        return res.status(401).json({ message: 'Token handoff SSO sudah pernah digunakan' });
      }
      throw error;
    }

    const profile = payload.profile || {};
    const rawEmail = typeof profile.email === 'string' ? profile.email.trim().toLowerCase() : '';
    const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)
      ? rawEmail
      : `${payload.sub}@mysuka.local`;
    const name = (typeof profile.name === 'string' && profile.name.trim()) || email;
    const rawNim = profile.nim_nip ?? profile.nim ?? profile.nip;
    const nim = typeof rawNim === 'string' && rawNim.trim() ? rawNim.trim() : undefined;
    const rawAvatar = profile.photo_url ?? profile.avatar ?? profile.picture;
    const avatarUrl = typeof rawAvatar === 'string' && rawAvatar.trim() ? rawAvatar.trim() : undefined;

    let user = await User.findOne({ mysukaUserId: payload.sub });
    if (!user) {
      if (rawEmail) {
        const escapedEmail = rawEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const existingMatches = await User.find({
          email: { $regex: `^${escapedEmail}$`, $options: 'i' },
        });
        if (existingMatches.length > 0) {
          await writeAuditLog({
            event: 'sso_reconciliation_required',
            userId: existingMatches.length === 1 ? existingMatches[0]._id : undefined,
            mysukaSub: payload.sub,
            authSource: 'mysuka',
            status: 'conflict',
            reason: `email_collision_count_${existingMatches.length}`,
            req,
          });
          return res.status(409).json({
            message: 'Akun lokal dengan email ini sudah terdaftar dan memerlukan rekonsiliasi admin sebelum ditautkan ke My-SUKA.',
          });
        }
      }

      user = await User.findOneAndUpdate(
        { mysukaUserId: payload.sub },
        {
          $setOnInsert: {
            mysukaUserId: payload.sub,
            email,
            name,
            role: 'user',
            authSource: 'mysuka',
            localLoginAllowed: false,
            ...(nim ? { nim } : {}),
            ...(avatarUrl ? { avatarUrl } : {}),
          },
        },
        { upsert: true, new: true }
      );
    } else {
      user.name = name;
      if (rawEmail) user.email = rawEmail;
      if (nim !== undefined) user.nim = nim;
      if (avatarUrl !== undefined) user.avatarUrl = avatarUrl;
      await user.save();
    }

    const nowMs = Date.now();
    const expiresAt = new Date(nowMs + cfg.absoluteLifetimeMs);
    const idleExpiresAt = new Date(Math.min(nowMs + cfg.idleTimeoutMs, expiresAt.getTime()));
    const sessionToken = randomToken(32);
    const csrfToken = randomToken(24);
    const sid = typeof payload.sid === 'string' && payload.sid.trim() ? payload.sid.trim() : undefined;

    const session = await Session.create({
      tokenHash: sha256Hex(sessionToken),
      user: user._id,
      authSource: 'mysuka',
      mysukaSub: payload.sub,
      ...(sid ? { mysukaSid: sid } : {}),
      expiresAt,
      idleExpiresAt,
      lastActivityAt: new Date(nowMs),
      lastCentralCheckAt: new Date(nowMs),
    });

    setSessionCookies(res, req, {
      sessionToken,
      csrfToken,
      maxAgeMs: cfg.absoluteLifetimeMs,
    });

    await writeAuditLog({
      event: 'sso_login',
      userId: user._id,
      mysukaSub: payload.sub,
      authSource: 'mysuka',
      status: 'success',
      req,
    });

    return res.json({
      ...sanitizeUser(user),
      authSource: 'mysuka',
      redirectTo: cfg.dashboardUrl,
      csrfToken,
      session: formatSessionMeta(session, cfg),
    });
  } catch (error) {
    const status = error.status === 400 || error.status === 401 ? 401 : 401;
    const reason = [error.code, error.message].filter(Boolean).join(': ').slice(0, 200) || 'callback_failed';
    console.error('SSO callback error:', reason);
    await writeAuditLog({
      event: 'sso_callback',
      authSource: 'mysuka',
      status: 'failure',
      reason,
      req,
    });
    return res.status(status).json({ message: 'Verifikasi SSO gagal atau sudah kedaluwarsa' });
  }
});

// @desc    Back-channel logout endpoint from My-SUKA portal
// @route   POST /auth/sso/backchannel-logout
// @access  Server-to-server (signed RS256 JWT)
router.post(
  '/sso/backchannel-logout',
  logoutRateLimiter,
  express.urlencoded({ extended: false }),
  async (req, res) => {
    const logoutToken = req.body?.logout_token || req.body?.token;
    if (typeof logoutToken !== 'string' || !logoutToken) {
      return res.status(400).json({ message: 'logout_token wajib diisi' });
    }

    const cfg = getSsoConfig();
    if (!cfg.issuer || !cfg.clientId || !cfg.jwksUrl) {
      return res.status(503).json({ message: 'Konfigurasi My-SUKA SSO belum lengkap' });
    }

    try {
      const payload = await verifyLogoutJwt(logoutToken, cfg);

      try {
        await SsoHandoff.create({
          jti: payload.jti,
          kind: 'logout',
          expiresAt: new Date(payload.exp * 1000),
        });
      } catch (error) {
        if (error.code === 11000) {
          return res.json({ ok: true, idempotent: true, revokedCount: 0 });
        }
        throw error;
      }

      const filter = {
        authSource: 'mysuka',
        revokedAt: null,
      };
      if (typeof payload.sid === 'string' && payload.sid.trim()) {
        filter.mysukaSid = payload.sid.trim();
        if (typeof payload.sub === 'string' && payload.sub.trim()) {
          filter.mysukaSub = payload.sub.trim();
        }
      } else {
        filter.mysukaSub = payload.sub.trim();
      }

      const result = await Session.updateMany(filter, {
        $set: {
          revokedAt: new Date(),
          revokedReason: 'backchannel_logout',
        },
      });

      await writeAuditLog({
        event: 'sso_backchannel_logout',
        mysukaSub: typeof payload.sub === 'string' ? payload.sub : undefined,
        authSource: 'mysuka',
        status: 'success',
        reason: `revoked_${result.modifiedCount || 0}`,
        req,
      });

      return res.json({
        ok: true,
        idempotent: false,
        revokedCount: result.modifiedCount || 0,
      });
    } catch (error) {
      await writeAuditLog({
        event: 'sso_backchannel_logout',
        authSource: 'mysuka',
        status: 'failure',
        reason: error.code || 'invalid_logout_token',
        req,
      });
      return res.status(400).json({ message: 'Logout token tidak valid' });
    }
  }
);

// @desc    Get current server-side session & user state (does NOT extend idle timer)
// @route   GET /auth/session
// @access  Private
router.get('/session', protectReadOnlyPoll, async (req, res) => {
  const cfg = getSsoConfig();
  const cookies = parseCookies(req);
  return res.json({
    user: sanitizeUser(req.user),
    authSource: req.authSource,
    csrfToken: cookies[CSRF_COOKIE_NAME] || null,
    session: formatSessionMeta(req.session, cfg),
  });
});

// @desc    Record meaningful user activity (extends idle timer & pings central My-SUKA)
// @route   POST /auth/activity
// @access  Private
router.post('/activity', activityRateLimiter, async (req, res, next) => {
  if (req.headers['x-background-check'] === '1' || req.body?.trigger === 'poll') {
    return res.status(400).json({ message: 'Polling tidak dapat memperpanjang idle timer' });
  }
  return next();
}, protect, async (req, res) => {
  const cfg = getSsoConfig();
  return res.json({
    ok: true,
    session: formatSessionMeta(req.session, cfg),
  });
});

// @desc    Rotate current session token and cookie
// @route   POST /auth/session/rotate
// @access  Private
router.post('/session/rotate', protectSensitive, async (req, res) => {
  const cfg = getSsoConfig();
  const newSessionToken = randomToken(32);
  const newCsrfToken = randomToken(24);
  req.session.tokenHash = sha256Hex(newSessionToken);
  await req.session.save();

  if (req.authMethod === 'cookie') {
    const remainingMs = Math.max(1000, new Date(req.session.expiresAt).getTime() - Date.now());
    setSessionCookies(res, req, {
      sessionToken: newSessionToken,
      csrfToken: newCsrfToken,
      maxAgeMs: remainingMs,
    });
  }

  return res.json({
    ok: true,
    csrfToken: newCsrfToken,
    session: formatSessionMeta(req.session, cfg),
  });
});

// @desc    Get user profile (backward compatible)
// @route   GET /auth/profile
// @access  Private
router.get('/profile', protectReadOnlyPoll, async (req, res) => {
  return res.json({
    ...sanitizeUser(req.user),
    authSource: req.authSource,
  });
});

// @desc    Local logout (revokes only current microapp session)
// @route   POST /auth/logout
// @access  Private
router.post('/logout', protectReadOnlyPoll, async (req, res) => {
  try {
    req.session.revokedAt = new Date();
    req.session.revokedReason = 'local_logout';
    await req.session.save();

    clearSessionCookies(res, req);

    await writeAuditLog({
      event: 'local_logout',
      userId: req.user._id,
      mysukaSub: req.session.mysukaSub,
      authSource: req.authSource,
      status: 'success',
      req,
    });

    return res.json({ message: 'Logged out successfully' });
  } catch (error) {
    return res.status(500).json({ message: 'Server error' });
  }
});

// @desc    Admin manual reconciliation to bind an existing local user to a My-SUKA sub
// @route   POST /auth/admin/reconcile-sso
// @access  Private/Admin
router.post('/admin/reconcile-sso', protectSensitive, admin, async (req, res) => {
  const { userId, mysukaUserId } = req.body || {};
  if (typeof userId !== 'string' || !userId.trim() || typeof mysukaUserId !== 'string' || !mysukaUserId.trim()) {
    return res.status(400).json({ message: 'userId dan mysukaUserId wajib diisi' });
  }

  const trimmedSub = mysukaUserId.trim();
  const [targetUser, existingOwner] = await Promise.all([
    User.findById(userId),
    User.findOne({ mysukaUserId: trimmedSub }),
  ]);

  if (!targetUser) {
    return res.status(404).json({ message: 'User lokal tidak ditemukan' });
  }
  if (existingOwner && String(existingOwner._id) !== String(targetUser._id)) {
    await writeAuditLog({
      event: 'sso_admin_reconcile',
      userId: targetUser._id,
      mysukaSub: trimmedSub,
      status: 'conflict',
      reason: 'mysuka_user_id_already_bound',
      req,
    });
    return res.status(409).json({ message: 'mysukaUserId sudah terhubung ke akun lain' });
  }
  if (targetUser.mysukaUserId && targetUser.mysukaUserId !== trimmedSub) {
    await writeAuditLog({
      event: 'sso_admin_reconcile',
      userId: targetUser._id,
      mysukaSub: trimmedSub,
      status: 'conflict',
      reason: 'user_already_bound_to_other_sub',
      req,
    });
    return res.status(409).json({ message: 'Akun lokal sudah terhubung ke identitas My-SUKA lain' });
  }

  targetUser.mysukaUserId = trimmedSub;
  await targetUser.save();

  await writeAuditLog({
    event: 'sso_admin_reconcile',
    userId: targetUser._id,
    mysukaSub: trimmedSub,
    authSource: targetUser.authSource,
    status: 'success',
    req,
  });

  return res.json({
    ok: true,
    user: sanitizeUser(targetUser),
  });
});

export default router;
