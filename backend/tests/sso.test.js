import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, beforeEach, describe, it } from 'node:test';
import bcrypt from 'bcryptjs';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';

process.env.NODE_ENV = 'test';
process.env.MYSUKA_CLIENT_ID = 'terassc';
process.env.MYSUKA_CLIENT_SECRET = 'test-terassc-secret-only-backend';
process.env.MYSUKA_CALLBACK_URL = 'https://mysuka.web.id/terassc/sso-callback';
process.env.MYSUKA_DASHBOARD_URL = '/terassc/dashboard';
process.env.MYSUKA_SESSION_VALIDATION_INTERVAL_MS = '60000';

const { default: AuditLog } = await import('../models/AuditLog.js');
const { default: Booking } = await import('../models/Booking.js');
const { default: Room } = await import('../models/Room.js');
const { default: Session } = await import('../models/Session.js');
const { default: SsoHandoff } = await import('../models/SsoHandoff.js');
const { default: SsoTransaction } = await import('../models/SsoTransaction.js');
const { default: User } = await import('../models/User.js');
const { resetJwksCache, sha256Base64Url } = await import('../utils/sso.js');
const { createRateLimiter, resetRateLimits } = await import('../middleware/security.js');
const { up: migrateUp, down: migrateDown } = await import('../migrations/001_mysuka_sso_mapping.js');
const { default: app } = await import('../server.js');

// Lightweight in-memory Mongo-compatible store for real Express + Mongoose model tests without external DB.
function createCollectionStore(uniqueConstraints = []) {
  let rows = [];
  let seq = 1;

  const clone = (obj) => (obj ? structuredClone(obj) : obj);

  const matchesCondition = (val, cond) => {
    if (cond && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date)) {
      if ('$regex' in cond) {
        const re = new RegExp(cond.$regex, cond.$options || '');
        return typeof val === 'string' && re.test(val);
      }
      if ('$ne' in cond) return String(val) !== String(cond.$ne);
      if ('$gt' in cond) return new Date(val).getTime() > new Date(cond.$gt).getTime();
      if ('$exists' in cond) return cond.$exists ? val !== undefined : val === undefined;
      if ('$type' in cond) {
        if (cond.$type === 'string') return typeof val === 'string';
      }
    }
    if (val && typeof val === 'object' && val._id) return String(val._id) === String(cond);
    return String(val) === String(cond);
  };

  const matchesFilter = (doc, filter = {}) => {
    for (const [key, cond] of Object.entries(filter)) {
      if (key === '$or') {
        if (!cond.some((sub) => matchesFilter(doc, sub))) return false;
        continue;
      }
      const val = doc[key];
      if (cond === null) {
        if (val !== null && val !== undefined) return false;
        continue;
      }
      if (cond && typeof cond === 'object' && '$type' in cond && '$ne' in cond) {
        if (typeof val !== 'string' || val === cond.$ne) return false;
        continue;
      }
      if (!matchesCondition(val, cond)) return false;
    }
    return true;
  };

  const checkUniques = (doc, ignoreId = null) => {
    for (const fields of uniqueConstraints) {
      const hasAll = fields.every((f) => typeof doc[f] === 'string' && doc[f].length > 0);
      if (!hasAll) continue;
      const dup = rows.find(
        (r) => String(r._id) !== String(ignoreId) && fields.every((f) => r[f] === doc[f])
      );
      if (dup) {
        const err = new Error('E11000 duplicate key error');
        err.code = 11000;
        throw err;
      }
    }
  };

  const wrapDoc = (raw) => {
    if (!raw) return null;
    const doc = clone(raw);
    doc.save = async function save() {
      const idx = rows.findIndex((r) => String(r._id) === String(this._id));
      const next = { ...this };
      delete next.save;
      delete next.matchPassword;
      checkUniques(next, this._id);
      if (idx >= 0) {
        rows[idx] = clone(next);
      } else {
        rows.push(clone(next));
      }
      return this;
    };
    doc.matchPassword = async function matchPassword(entered) {
      if (typeof entered !== 'string' || !this.password) return false;
      return bcrypt.compare(entered, this.password);
    };
    return doc;
  };

  const wrapQuery = (promiseOrVal) => {
    const chain = {
      select() { return chain; },
      populate() { return chain; },
      sort() { return chain; },
      then(resolve, reject) {
        return Promise.resolve(promiseOrVal).then(resolve, reject);
      },
    };
    return chain;
  };

  return {
    reset() {
      rows = [];
      seq = 1;
    },
    all() {
      return rows.map(clone);
    },
    attachTo(Model, { hashPassword = false } = {}) {
      Model.findOne = (filter) => wrapQuery(
        Promise.resolve().then(() => wrapDoc(rows.find((r) => matchesFilter(r, filter))))
      );
      Model.find = (filter = {}) => wrapQuery(
        Promise.resolve().then(() => rows.filter((r) => matchesFilter(r, filter)).map(wrapDoc))
      );
      Model.findById = (id) => wrapQuery(
        Promise.resolve().then(() => wrapDoc(rows.find((r) => String(r._id) === String(id))))
      );
      Model.create = async (data) => {
        const doc = { _id: `id_${seq++}`, ...clone(data) };
        if (hashPassword && typeof doc.password === 'string' && doc.password && !doc.password.startsWith('$2')) {
          doc.password = await bcrypt.hash(doc.password, 4);
        }
        checkUniques(doc);
        rows.push(clone(doc));
        return wrapDoc(doc);
      };
      Model.findOneAndUpdate = async (filter, update, options = {}) => {
        let existing = rows.find((r) => matchesFilter(r, filter));
        if (!existing && options.upsert) {
          const inserted = { _id: `id_${seq++}`, ...(update.$setOnInsert ? clone(update.$setOnInsert) : {}) };
          checkUniques(inserted);
          rows.push(clone(inserted));
          return wrapDoc(inserted);
        }
        if (!existing) return null;
        if (update.$set) Object.assign(existing, clone(update.$set));
        checkUniques(existing, existing._id);
        return wrapDoc(existing);
      };
      Model.updateMany = async (filter, update) => {
        let modifiedCount = 0;
        for (const r of rows) {
          if (matchesFilter(r, filter)) {
            if (update.$set) Object.assign(r, clone(update.$set));
            if (update.$unset) {
              for (const k of Object.keys(update.$unset)) delete r[k];
            }
            modifiedCount += 1;
          }
        }
        return { modifiedCount };
      };
      Model.syncIndexes = async () => {};
      if (!Model.collection) Model.collection = {};
      Model.collection.dropIndex = async () => {};
    },
  };
}

const stores = {
  user: createCollectionStore([['email'], ['mysukaUserId']]),
  session: createCollectionStore([['tokenHash']]),
  tx: createCollectionStore([['stateHash']]),
  handoff: createCollectionStore([['jti', 'kind']]),
  audit: createCollectionStore([]),
  room: createCollectionStore([['name']]),
  booking: createCollectionStore([]),
};

stores.user.attachTo(User, { hashPassword: true });
stores.session.attachTo(Session);
stores.tx.attachTo(SsoTransaction);
stores.handoff.attachTo(SsoHandoff);
stores.audit.attachTo(AuditLog);
stores.room.attachTo(Room);
stores.booking.attachTo(Booking);

let keyPair1;
let keyPair2;
let activeKid = 'kid-1';
let idpServer;
let idpBaseUrl;
let appServer;
let appBaseUrl;

const issuedAuthCodes = new Map();
let centralSessionActive = true;
let centralStatusCalls = 0;
let centralActivityCalls = 0;
let nextHandoffOverrides = {};
let forcedJti = null;

async function signJwtWithKey(claims, { keyPair = keyPair1, kid = 'kid-1', expiresIn = '45s' } = {}) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid })
    .sign(keyPair.privateKey);
}

function parseSetCookies(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const jar = {};
  for (const line of raw) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (eq > 0) {
      jar[pair.slice(0, eq).trim()] = {
        value: decodeURIComponent(pair.slice(eq + 1).trim()),
        raw: line,
      };
    }
  }
  return jar;
}

function cookieHeader(jar) {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${encodeURIComponent(typeof v === 'string' ? v : v.value)}`)
    .join('; ');
}

describe('TERAS-SC My-SUKA SSO v1.1.0 Integration', () => {
  before(async () => {
    keyPair1 = await generateKeyPair('RS256');
    keyPair2 = await generateKeyPair('RS256');
    const jwk1 = { ...(await exportJWK(keyPair1.publicKey)), kid: 'kid-1', alg: 'RS256', use: 'sig' };
    const jwk2 = { ...(await exportJWK(keyPair2.publicKey)), kid: 'kid-2', alg: 'RS256', use: 'sig' };

    idpServer = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      const body = bodyStr ? JSON.parse(bodyStr) : {};

      if (req.url === '/.well-known/jwks.json') {
        const keys = activeKid === 'kid-2' ? [jwk1, jwk2] : [jwk1];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ keys }));
        return;
      }

      if (req.url === '/api/sso/exchange' && req.method === 'POST') {
        if (
          body.grant_type !== 'authorization_code' ||
          body.client_id !== 'terassc' ||
          body.client_secret !== process.env.MYSUKA_CLIENT_SECRET ||
          body.redirect_uri !== process.env.MYSUKA_CALLBACK_URL
        ) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'Invalid client credentials or redirect_uri' }));
          return;
        }

        const grant = issuedAuthCodes.get(body.code);
        if (!grant || sha256Base64Url(body.code_verifier) !== grant.codeChallenge) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'Invalid code or PKCE code_verifier' }));
          return;
        }
        issuedAuthCodes.delete(body.code);

        const nowSec = Math.floor(Date.now() / 1000);
        const keyToUse = activeKid === 'kid-2' ? keyPair2 : keyPair1;
        const jwt = await signJwtWithKey(
          {
            iss: idpBaseUrl,
            aud: 'terassc',
            sub: grant.sub,
            sid: grant.sid,
            iat: nowSec,
            exp: nowSec + 45,
            jti: forcedJti || crypto.randomUUID(),
            typ: 'mysuka_sso',
            service_id: 'terassc',
            profile: {
              name: grant.name || 'Mahasiswa Test',
              email: grant.email || 'mhs@student.uin-suka.ac.id',
              nim_nip: '23106050001',
              photo_url: 'https://mysuka.web.id/avatar.webp',
              status: 'active',
              ...(nextHandoffOverrides.profile || {}),
            },
            ...nextHandoffOverrides.claims,
          },
          { keyPair: keyToUse, kid: activeKid }
        );

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ token_type: 'Bearer', access_token: jwt, expires_in: 60 }));
        return;
      }

      if (req.url === '/api/sso/session/status' && req.method === 'POST') {
        centralStatusCalls += 1;
        if (body.client_secret !== process.env.MYSUKA_CLIENT_SECRET) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ active: false }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ active: centralSessionActive }));
        return;
      }

      if (req.url === '/api/sso/session/activity' && req.method === 'POST') {
        centralActivityCalls += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      res.writeHead(404).end();
    });

    await new Promise((resolve) => idpServer.listen(0, '127.0.0.1', resolve));
    idpBaseUrl = `http://127.0.0.1:${idpServer.address().port}`;
    process.env.MYSUKA_ISSUER = idpBaseUrl;
    process.env.MYSUKA_JWKS_URL = `${idpBaseUrl}/.well-known/jwks.json`;
    process.env.MYSUKA_LAUNCH_URL = `${idpBaseUrl}/api/sso/launch`;
    process.env.MYSUKA_EXCHANGE_URL = `${idpBaseUrl}/api/sso/exchange`;
    process.env.MYSUKA_SESSION_STATUS_URL = `${idpBaseUrl}/api/sso/session/status`;
    process.env.MYSUKA_ACTIVITY_URL = `${idpBaseUrl}/api/sso/session/activity`;

    await new Promise((resolve) => {
      appServer = app.listen(0, '127.0.0.1', resolve);
    });
    appBaseUrl = `http://127.0.0.1:${appServer.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => appServer.close(resolve));
    await new Promise((resolve) => idpServer.close(resolve));
  });

  beforeEach(() => {
    Object.values(stores).forEach((s) => s.reset());
    issuedAuthCodes.clear();
    activeKid = 'kid-1';
    centralSessionActive = true;
    centralStatusCalls = 0;
    centralActivityCalls = 0;
    nextHandoffOverrides = {};
    forcedJti = null;
    resetJwksCache();
    resetRateLimits();
  });

  async function runSsoLoginFlow({ sub = 'mysuka-uuid-1', sid = 'sid-1', name = 'Aulia Mahasiswa', email = 'aulia@student.uin-suka.ac.id' } = {}) {
    const startRes = await fetch(`${appBaseUrl}/auth/sso/login`, { redirect: 'manual' });
    assert.equal(startRes.status, 302);
    const location = new URL(startRes.headers.get('location'));
    const state = location.searchParams.get('state');
    const codeChallenge = location.searchParams.get('code_challenge');
    assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(location.searchParams.get('redirect_uri'), process.env.MYSUKA_CALLBACK_URL);
    assert.equal(location.searchParams.get('app'), 'terassc');
    assert.equal(location.searchParams.get('client_id'), 'terassc');

    const startCookies = parseSetCookies(startRes);
    assert.ok(startCookies.terassc_sso_tx?.raw.includes('HttpOnly'));

    const code = crypto.randomUUID();
    issuedAuthCodes.set(code, { codeChallenge, sub, sid, name, email });

    const cbRes = await fetch(`${appBaseUrl}/auth/sso/callback`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader({ terassc_sso_tx: startCookies.terassc_sso_tx }),
      },
      body: JSON.stringify({ code, state }),
    });
    return { cbRes, startCookies, state, code };
  }

  it('blocks primary users from local login and allows approved local admin', async () => {
    await User.create({
      name: 'Mahasiswa Lokal',
      email: 'mhs@student.uin-suka.ac.id',
      password: 'secret',
      role: 'user',
      authSource: 'local',
      localLoginAllowed: false,
    });
    await User.create({
      name: 'Admin Operasional',
      email: 'admin@teras-sc.id',
      password: 'admin123',
      role: 'admin',
      authSource: 'local',
      localLoginAllowed: true,
    });

    const userLogin = await fetch(`${appBaseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'mhs@student.uin-suka.ac.id', password: 'secret' }),
    });
    assert.equal(userLogin.status, 403);

    const adminLogin = await fetch(`${appBaseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'admin@teras-sc.id', password: 'admin123' }),
    });
    assert.equal(adminLogin.status, 200);
    const adminBody = await adminLogin.json();
    assert.equal(adminBody.authSource, 'local');
    assert.equal(adminBody.role, 'admin');
    const cookies = parseSetCookies(adminLogin);
    assert.ok(cookies.terassc_session?.raw.includes('HttpOnly'));
    assert.ok(cookies.terassc_csrf?.value);
  });

  it('completes PKCE S256 SSO login, creates JIT user once by sub, and redirects to /terassc/dashboard', async () => {
    const { cbRes } = await runSsoLoginFlow({ sub: 'sub-100', sid: 'sid-100' });
    assert.equal(cbRes.status, 200);
    const data = await cbRes.json();
    assert.equal(data.authSource, 'mysuka');
    assert.equal(data.redirectTo, '/terassc/dashboard');
    assert.equal(data.role, 'user');
    assert.equal(data.nim, '23106050001');
    assert.equal(data.avatarUrl, 'https://mysuka.web.id/avatar.webp');

    const cookies = parseSetCookies(cbRes);
    assert.ok(cookies.terassc_session?.raw.includes('HttpOnly'));

    // Second login with same sub reuses exact same local user _id.
    const { cbRes: cbRes2 } = await runSsoLoginFlow({ sub: 'sub-100', sid: 'sid-101', name: 'Aulia Updated' });
    assert.equal(cbRes2.status, 200);
    const data2 = await cbRes2.json();
    assert.equal(data2._id, data._id);
    assert.equal(stores.user.all().length, 1);
    assert.equal(stores.user.all()[0].password, undefined);
  });

  it('enforces state single-use, browser binding, exact callback, JWT claims, jti replay, and JWKS kid rotation', async () => {
    // Missing browser binding cookie
    const noCookie = await fetch(`${appBaseUrl}/auth/sso/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'abc', state: 'xyz' }),
    });
    assert.equal(noCookie.status, 401);

    // Mismatched redirect_uri
    const badRedirect = await fetch(`${appBaseUrl}/auth/sso/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'abc', state: 'xyz', redirect_uri: 'https://evil.example/cb' }),
    });
    assert.equal(badRedirect.status, 400);

    // Replayed state
    const { cbRes, startCookies, state, code } = await runSsoLoginFlow();
    assert.equal(cbRes.status, 200);
    const replayState = await fetch(`${appBaseUrl}/auth/sso/callback`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader({ terassc_sso_tx: startCookies.terassc_sso_tx }),
      },
      body: JSON.stringify({ code, state }),
    });
    assert.equal(replayState.status, 401);

    // Inactive profile status rejected
    nextHandoffOverrides = { profile: { status: 'suspended' } };
    const { cbRes: inactiveRes } = await runSsoLoginFlow({ sub: 'sub-inactive', email: 'inactive@student.uin-suka.ac.id' });
    assert.equal(inactiveRes.status, 401);

    // Wrong service_id rejected
    nextHandoffOverrides = { claims: { service_id: 'other-service' } };
    const { cbRes: badSvcRes } = await runSsoLoginFlow({ sub: 'sub-badsvc', email: 'badsvc@student.uin-suka.ac.id' });
    assert.equal(badSvcRes.status, 401);

    // Handoff TTL > 60s rejected
    const nowSec = Math.floor(Date.now() / 1000);
    nextHandoffOverrides = { claims: { iat: nowSec, exp: nowSec + 120 } };
    const { cbRes: longTtlRes } = await runSsoLoginFlow({ sub: 'sub-ttl', email: 'ttl@student.uin-suka.ac.id' });
    assert.equal(longTtlRes.status, 401);

    // JWKS kid rotation succeeds seamlessly
    nextHandoffOverrides = {};
    activeKid = 'kid-2';
    const { cbRes: rotatedRes } = await runSsoLoginFlow({ sub: 'sub-rot', email: 'rot@student.uin-suka.ac.id' });
    assert.equal(rotatedRes.status, 200);

    // Replayed handoff jti across fresh PKCE transactions rejected
    forcedJti = 'fixed-handoff-jti-1';
    const { cbRes: firstJtiRes } = await runSsoLoginFlow({ sub: 'sub-jti', email: 'jti@student.uin-suka.ac.id' });
    assert.equal(firstJtiRes.status, 200);
    const { cbRes: replayJtiRes } = await runSsoLoginFlow({ sub: 'sub-jti', email: 'jti@student.uin-suka.ac.id' });
    assert.equal(replayJtiRes.status, 401);
    forcedJti = null;
  });

  it('prevents auto-linking legacy email collisions and supports audited admin reconciliation', async () => {
    const legacy = await User.create({
      name: 'Legacy User',
      email: 'legacy@student.uin-suka.ac.id',
      password: 'old',
      role: 'user',
      authSource: 'local',
      localLoginAllowed: false,
    });

    const { cbRes } = await runSsoLoginFlow({
      sub: 'sub-legacy-collision',
      email: 'legacy@student.uin-suka.ac.id',
    });
    assert.equal(cbRes.status, 409);
    assert.equal((await User.findById(legacy._id)).mysukaUserId, undefined);

    // Admin logs in and manually reconciles
    await User.create({
      name: 'Admin',
      email: 'admin@teras-sc.id',
      password: 'secret',
      role: 'admin',
      authSource: 'local',
      localLoginAllowed: true,
    });
    const adminLogin = await fetch(`${appBaseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'admin@teras-sc.id', password: 'secret' }),
    });
    const adminCookies = parseSetCookies(adminLogin);
    const reconcileRes = await fetch(`${appBaseUrl}/auth/admin/reconcile-sso`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader(adminCookies),
        'X-CSRF-Token': adminCookies.terassc_csrf.value,
      },
      body: JSON.stringify({ userId: legacy._id, mysukaUserId: 'sub-legacy-collision' }),
    });
    assert.equal(reconcileRes.status, 200);

    // Now SSO login succeeds using the reconciled account without losing _id
    const { cbRes: cbAfter } = await runSsoLoginFlow({
      sub: 'sub-legacy-collision',
      email: 'legacy@student.uin-suka.ac.id',
    });
    assert.equal(cbAfter.status, 200);
    assert.equal((await cbAfter.json())._id, legacy._id);
  });

  it('handles idempotent back-channel logout and central status revocation without affecting local admin sessions', async () => {
    await User.create({
      name: 'Admin',
      email: 'admin@teras-sc.id',
      password: 'secret',
      role: 'admin',
      authSource: 'local',
      localLoginAllowed: true,
    });
    const adminLogin = await fetch(`${appBaseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'admin@teras-sc.id', password: 'secret' }),
    });
    const adminCookies = parseSetCookies(adminLogin);

    const { cbRes } = await runSsoLoginFlow({ sub: 'sub-logout', sid: 'sid-logout' });
    const ssoCookies = parseSetCookies(cbRes);

    // Valid before logout
    const beforeCheck = await fetch(`${appBaseUrl}/auth/session`, {
      headers: { Cookie: cookieHeader(ssoCookies), 'X-Background-Check': '1' },
    });
    assert.equal(beforeCheck.status, 200);

    const nowSec = Math.floor(Date.now() / 1000);
    const logoutJwt = await signJwtWithKey({
      iss: idpBaseUrl,
      aud: 'terassc',
      sub: 'sub-logout',
      sid: 'sid-logout',
      iat: nowSec,
      exp: nowSec + 60,
      jti: 'logout-jti-1',
      typ: 'mysuka_backchannel_logout',
    });

    const bcRes1 = await fetch(`${appBaseUrl}/auth/sso/backchannel-logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ logout_token: logoutJwt }),
    });
    assert.equal(bcRes1.status, 200);
    assert.equal((await bcRes1.json()).revokedCount, 1);

    // Idempotent replay
    const bcRes2 = await fetch(`${appBaseUrl}/auth/sso/backchannel-logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ logout_token: logoutJwt }),
    });
    assert.equal(bcRes2.status, 200);
    assert.equal((await bcRes2.json()).idempotent, true);

    // SSO session is revoked
    const afterCheck = await fetch(`${appBaseUrl}/auth/session`, {
      headers: { Cookie: cookieHeader(ssoCookies), 'X-Background-Check': '1' },
    });
    assert.equal(afterCheck.status, 401);

    // Local admin session remains active
    const adminSessionCheck = await fetch(`${appBaseUrl}/auth/session`, {
      headers: { Cookie: cookieHeader(adminCookies), 'X-Background-Check': '1' },
    });
    assert.equal(adminSessionCheck.status, 200);
  });

  it('distinguishes polling from meaningful activity, enforces central validation on sensitive ops, idle timeout, and 8h absolute lifetime', async () => {
    await Room.create({ name: 'Co-Working Space A', location: 'SC', capacity: 10 });
    const { cbRes } = await runSsoLoginFlow({ sub: 'sub-activity', sid: 'sid-activity' });
    const cookies = parseSetCookies(cbRes);

    const sessionRecord = stores.session.all()[0];
    const initialIdle = new Date(sessionRecord.idleExpiresAt).getTime();

    // Background polling does NOT extend idle timer or ping central activity
    const pollRes = await fetch(`${appBaseUrl}/auth/session`, {
      headers: { Cookie: cookieHeader(cookies), 'X-Background-Check': '1' },
    });
    assert.equal(pollRes.status, 200);
    assert.equal(centralActivityCalls, 0);
    assert.equal(new Date(stores.session.all()[0].idleExpiresAt).getTime(), initialIdle);

    // Background poll cannot extend via /auth/activity
    const badActRes = await fetch(`${appBaseUrl}/auth/activity`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader(cookies),
        'X-CSRF-Token': cookies.terassc_csrf.value,
      },
      body: JSON.stringify({ trigger: 'poll' }),
    });
    assert.equal(badActRes.status, 400);

    // Meaningful activity extends idle timer and pings central activity
    await new Promise((r) => setTimeout(r, 15));
    const actRes = await fetch(`${appBaseUrl}/auth/activity`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader(cookies),
        'X-CSRF-Token': cookies.terassc_csrf.value,
      },
      body: JSON.stringify({ trigger: 'user_interaction' }),
    });
    assert.equal(actRes.status, 200);
    assert.equal(centralActivityCalls, 1);
    assert.ok(new Date(stores.session.all()[0].idleExpiresAt).getTime() > initialIdle);

    // Central session revoked -> sensitive booking POST immediately fails & revokes session
    centralSessionActive = false;
    const bookingRes = await fetch(`${appBaseUrl}/bookings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader(cookies),
        'X-CSRF-Token': cookies.terassc_csrf.value,
      },
      body: JSON.stringify({
        room: 'Co-Working Space A',
        date: '2026-12-04',
        startTime: '09:00',
        endTime: '11:00',
        purpose: 'Rapat',
        participants: 5,
      }),
    });
    assert.equal(bookingRes.status, 401);
    assert.ok(centralStatusCalls >= 1);
    assert.ok(stores.session.all()[0].revokedAt);

    // Idle warning window (2m before 30m), idle expiry, and 8h absolute expiry checks
    centralSessionActive = true;
    const { cbRes: cb2 } = await runSsoLoginFlow({ sub: 'sub-expiry', sid: 'sid-expiry', email: 'exp@student.uin-suka.ac.id' });
    const cookies2 = parseSetCookies(cb2);
    const sessDoc = await Session.findOne({ mysukaSub: 'sub-expiry', revokedAt: null });

    // Within 2-minute idle warning window
    sessDoc.idleExpiresAt = new Date(Date.now() + 90_000);
    await sessDoc.save();
    const warnRes = await fetch(`${appBaseUrl}/auth/session`, {
      headers: { Cookie: cookieHeader(cookies2), 'X-Background-Check': '1' },
    });
    assert.equal(warnRes.status, 200);
    const warnBody = await warnRes.json();
    assert.ok(warnBody.session.idleRemainingMs <= warnBody.session.idleWarningMs);

    // Idle expired
    sessDoc.idleExpiresAt = new Date(Date.now() - 1000);
    await sessDoc.save();
    const expiredIdleRes = await fetch(`${appBaseUrl}/auth/session`, {
      headers: { Cookie: cookieHeader(cookies2), 'X-Background-Check': '1' },
    });
    assert.equal(expiredIdleRes.status, 401);

    // Absolute 8h lifetime expired even if idleExpiresAt is still in future
    const { cbRes: cb3 } = await runSsoLoginFlow({ sub: 'sub-abs', sid: 'sid-abs', email: 'abs@student.uin-suka.ac.id' });
    const cookies3 = parseSetCookies(cb3);
    const absDoc = await Session.findOne({ mysukaSub: 'sub-abs', revokedAt: null });
    absDoc.expiresAt = new Date(Date.now() - 1000);
    absDoc.idleExpiresAt = new Date(Date.now() + 600_000);
    await absDoc.save();
    const expiredAbsRes = await fetch(`${appBaseUrl}/auth/session`, {
      headers: { Cookie: cookieHeader(cookies3), 'X-Background-Check': '1' },
    });
    assert.equal(expiredAbsRes.status, 401);
  });

  it('enforces CSRF protection, session rotation, local logout, and additive migration rollback', async () => {
    const admin = await User.create({
      name: 'Admin',
      email: 'admin@teras-sc.id',
      password: 'secret',
      role: 'admin',
    });
    // Simulate pre-migration legacy user without authSource
    await User.create({
      name: 'Legacy Mahasiswa',
      email: 'legacy2@student.uin-suka.ac.id',
      password: 'old',
      role: 'user',
    });

    const migSummary = await migrateUp();
    assert.ok(migSummary.adminsUpdated >= 1);
    assert.ok(migSummary.usersUpdated >= 1);
    assert.equal((await User.findById(admin._id)).localLoginAllowed, true);

    const loginRes = await fetch(`${appBaseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'admin@teras-sc.id', password: 'secret' }),
    });
    const cookies = parseSetCookies(loginRes);

    // Missing CSRF token on cookie mutation -> 403
    const noCsrf = await fetch(`${appBaseUrl}/auth/session/rotate`, {
      method: 'POST',
      headers: { Cookie: cookieHeader(cookies) },
    });
    assert.equal(noCsrf.status, 403);

    // Valid CSRF rotates session and invalidates old cookie
    const rotRes = await fetch(`${appBaseUrl}/auth/session/rotate`, {
      method: 'POST',
      headers: {
        Cookie: cookieHeader(cookies),
        'X-CSRF-Token': cookies.terassc_csrf.value,
      },
    });
    assert.equal(rotRes.status, 200);
    const rotatedCookies = parseSetCookies(rotRes);

    const oldCookieAttempt = await fetch(`${appBaseUrl}/auth/session`, {
      headers: { Cookie: cookieHeader(cookies) },
    });
    assert.equal(oldCookieAttempt.status, 401);

    // Local logout revokes rotated session
    const logoutRes = await fetch(`${appBaseUrl}/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: cookieHeader(rotatedCookies),
        'X-CSRF-Token': rotatedCookies.terassc_csrf.value,
      },
    });
    assert.equal(logoutRes.status, 200);

    const afterLogout = await fetch(`${appBaseUrl}/auth/session`, {
      headers: { Cookie: cookieHeader(rotatedCookies) },
    });
    assert.equal(afterLogout.status, 401);

    // Rollback preserves all users
    const downSummary = await migrateDown();
    assert.equal(downSummary.usersReverted, 2);
    assert.equal(stores.user.all().length, 2);

    // Rate limiter triggers 429 when limit exceeded
    const limiter = createRateLimiter({ windowMs: 60_000, max: 2, keyPrefix: 'test-rl' });
    const statuses = [];
    for (let i = 0; i < 3; i++) {
      let code = 200;
      const fakeRes = { set() {}, status(s) { code = s; return { json() {} }; } };
      limiter({ headers: {}, ip: '127.0.0.1' }, fakeRes, () => { code = 200; });
      statuses.push(code);
    }
    assert.deepEqual(statuses, [200, 200, 429]);
  });
});
