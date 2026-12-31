/**
 * Accounts for the Shiv-Naresh studio.
 *
 * - email + password (scrypt, per-user salt) and Google sign-in
 * - users live in MongoDB when a connection string is configured, otherwise in
 *   server/data/users.json so the site still works before Atlas is wired up
 * - sessions are stateless: an HMAC-signed token, no server-side session table
 */
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import https from 'node:https';
import express from 'express';
import { Resend } from 'resend';
import { ObjectId } from 'mongodb';

function toMongoId(id) {
  if (!id) return null;
  if (typeof id === 'object' && id._bsontype === 'ObjectID') return id;
  if (typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id.trim())) {
    try { return new ObjectId(id.trim()); } catch {}
  }
  return null;
}

function buildUserFilter(id) {
  if (!id) return { _id: '__none__' };
  const rawId = String(id).trim();
  const oid = toMongoId(rawId);
  const clauses = [{ _id: rawId }, { id: rawId }];
  if (oid) clauses.push({ _id: oid });
  if (EMAIL_RE.test(rawId)) clauses.push({ email: rawId.toLowerCase() });
  return clauses.length === 1 ? clauses[0] : { $or: clauses };
}

const scryptAsync = promisify(crypto.scrypt);
const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MIN_PASSWORD = 8;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const RESEND_DEFAULT_KEY = process.env.RESEND_API_KEY || '';
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes for reliable delivery & verification
const BLOCK_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours block on >= 5 failed attempts
const MAX_OTP_ATTEMPTS = 5;

const b64 = (input) => Buffer.from(input).toString('base64url');

export function createAuth({ dataDir, getState, patchState, getMongoDb, env = {} }) {
  const usersFile = path.join(dataDir, 'users.json');
  const attempts = new Map();
  /* In-memory OTP storage: email -> { hash, salt, expiresAt, attempts, blockedUntil } */
  const otpStore = new Map();
  /* Single-use reset tokens: token -> { email, expiresAt } */
  const resetTokens = new Map();
  let ephemeralIndexReady = false;
  let cachedSecret = '';

  async function ephemeralGet(ns, key, l1Map) {
    const mem = l1Map.get(key);
    if (mem) return mem;
    const db = await getDb().catch(() => null);
    if (!db) return undefined;
    try {
      const doc = await db.collection('ephemeral_state').findOne({ _id: `${ns}:${key}` });
      if (doc && ((!doc.expiresAt || Date.now() <= doc.expiresAt) || (doc.value?.blockedUntil && Date.now() < doc.value.blockedUntil))) {
        l1Map.set(key, doc.value);
        return doc.value;
      }
    } catch {}
    return undefined;
  }

  async function ephemeralSet(ns, key, value, l1Map) {
    l1Map.set(key, value);
    const db = await getDb().catch(() => null);
    if (!db) return;
    try {
      if (!ephemeralIndexReady) {
        ephemeralIndexReady = true;
        await db.collection('ephemeral_state').createIndex({ expiresAtDate: 1 }, { expireAfterSeconds: 0 }).catch(() => {});
      }
      const exp = Math.max(Number(value?.expiresAt) || 0, Number(value?.blockedUntil) || 0) || (Date.now() + 60 * 60 * 1000);
      await db.collection('ephemeral_state').updateOne(
        { _id: `${ns}:${key}` },
        { $set: { ns, key, value, expiresAt: exp, expiresAtDate: new Date(exp) } },
        { upsert: true }
      );
    } catch {}
  }

  async function ephemeralDelete(ns, key, l1Map) {
    l1Map.delete(key);
    const db = await getDb().catch(() => null);
    if (!db) return;
    try {
      await db.collection('ephemeral_state').deleteOne({ _id: `${ns}:${key}` });
    } catch {}
  }

  /* ---------------------------------------------------------- storage */
  // Reuse the single shared MongoClient pool from server/db.mjs (avoids duplicate connection storms).
  async function getDb() {
    if (typeof getMongoDb !== 'function') return null;
    try {
      return await getMongoDb();
    } catch {
      return null;
    }
  }

  function isMongoConfigured() {
    return Boolean(String(env.MONGODB_URI || process.env.MONGODB_URI || '').trim());
  }

  const readLocal = async () => {
    try {
      const localData = JSON.parse(await fs.readFile(usersFile, 'utf8'));
      return Array.isArray(localData) ? localData : [];
    } catch {
      return [];
    }
  };
  const writeLocal = (list) => fs.writeFile(usersFile, JSON.stringify(list, null, 2));

  /* In-memory user cache to deliver sub-millisecond authentication and prevent concurrent file races */
  const userMemoryCache = new Map(); // id -> { user, time }
  const emailToIdMap = new Map(); // email -> id

  /* Atlas occasionally refuses the TLS handshake. Accounts therefore live in
     two places: the local users.json mirror is always written and always read
     first, so a cloud outage can never lock anyone out; Mongo is the durable
     copy and is written on a best-effort basis. */
  const normalise = (email) => String(email || '').trim().toLowerCase();

  async function findUserByEmail(email) {
    const key = normalise(email);
    if (!key) return null;

    // Check high-speed in-memory cache first (valid for 5s)
    const cachedId = emailToIdMap.get(key);
    if (cachedId) {
      const mem = userMemoryCache.get(cachedId);
      if (mem && Date.now() - mem.time < 5000) {
        return mem.user;
      }
    }

    // Check durable MongoDB first if available to get the freshest admin-allotted credits
    const db = await getDb().catch(() => null);
    if (db) {
      try {
        const emailRegex = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
        const user = await db.collection('users').findOne({ email: emailRegex });
        if (user) {
          const strId = String(user._id || '');
          userMemoryCache.set(strId, { user, time: Date.now() });
          emailToIdMap.set(key, strId);
          return user;
        }
      } catch {}
    }

    if (isMongoConfigured()) {
      const cachedMem = cachedId ? userMemoryCache.get(cachedId)?.user : null;
      return cachedMem || null;
    }

    const local = (await readLocal()).find((u) => normalise(u.email) === key);
    if (local) {
      const strId = String(local._id || '');
      userMemoryCache.set(strId, { user: local, time: Date.now() });
      emailToIdMap.set(key, strId);
    }
    return local || null;
  }

  async function findUserById(id) {
    if (!id) return null;
    const rawId = String(id).trim();

    // Check high-speed in-memory cache first (valid for 5s)
    const mem = userMemoryCache.get(rawId);
    if (mem && Date.now() - mem.time < 5000) {
      return mem.user;
    }

    // Check durable MongoDB first if available to get the freshest admin-allotted credits
    const db = await getDb().catch(() => null);
    if (db) {
      try {
        const user = await db.collection('users').findOne(buildUserFilter(rawId));
        if (user) {
          const strId = String(user._id || rawId);
          userMemoryCache.set(rawId, { user, time: Date.now() });
          userMemoryCache.set(strId, { user, time: Date.now() });
          if (user.email) emailToIdMap.set(normalise(user.email), strId);
          return user;
        }
      } catch {}
    }

    // Return last-known-good in-memory object if MongoDB timed out
    if (mem?.user) return mem.user;
    if (isMongoConfigured()) return null;

    const local = (await readLocal()).find((u) => String(u._id) === rawId || String(u.id) === rawId || (u.email && normalise(u.email) === normalise(rawId)));
    if (local) {
      const strId = String(local._id || rawId);
      userMemoryCache.set(rawId, { user: local, time: Date.now() });
      userMemoryCache.set(strId, { user: local, time: Date.now() });
      if (local.email) emailToIdMap.set(normalise(local.email), strId);
    }
    return local || null;
  }

  async function insertUser(user) {
    const record = { ...user, email: normalise(user.email) };

    // Update memory cache immediately
    userMemoryCache.set(record._id, { user: record, time: Date.now() });
    emailToIdMap.set(record.email, record._id);

    const db = await getDb().catch(() => null);
    if (db) {
      try {
        await db.collection('users').updateOne(
          { email: record.email },
          { $set: record },
          { upsert: true }
        );
        return record;
      } catch (dbErr) {
        console.warn('[auth] MongoDB user upsert warning:', dbErr.message);
        if (isMongoConfigured()) throw dbErr;
      }
    } else if (isMongoConfigured()) {
      throw new Error('MongoDB unavailable; cannot create user.');
    }

    const list = await readLocal();
    const existingIdx = list.findIndex((u) => normalise(u.email) === record.email);
    if (existingIdx !== -1) {
      list[existingIdx] = { ...list[existingIdx], ...record };
    } else {
      list.push(record);
    }
    await writeLocal(list).catch(() => {});
    return record;
  }

  async function patchUser(id, patch) {
    if (!id) return;
    const rawId = String(id).trim();

    // 1. Instantly update memory cache so user/admin see updated credits with 0ms delay
    const mem = userMemoryCache.get(rawId);
    if (mem?.user) {
      mem.user = { ...mem.user, ...patch };
      mem.time = Date.now();
      if (mem.user.email) emailToIdMap.set(normalise(mem.user.email), rawId);
    }

    // 2. Persist to MongoDB as durable source of truth
    const db = await getDb().catch(() => null);
    if (db) {
      try {
        await db.collection('users').updateOne(buildUserFilter(rawId), { $set: patch });
        return;
      } catch (err) {
        console.warn('[auth] MongoDB patchUser warning:', err.message);
        if (isMongoConfigured()) return;
      }
    } else if (isMongoConfigured()) {
      console.warn('[auth] MongoDB unavailable; skipping ephemeral disk patchUser for', rawId);
      return;
    }

    // 3. Persist to local disk file (only when MongoDB is not configured)
    try {
      const list = await readLocal();
      const index = list.findIndex((u) => String(u._id) === rawId || String(u.id) === rawId || (u.email && normalise(u.email) === normalise(rawId)));
      if (index !== -1) {
        list[index] = { ...list[index], ...patch };
        await writeLocal(list);
      }
    } catch {}
  }

  async function deleteUser(id) {
    userMemoryCache.delete(id);
    const db = await getDb().catch(() => null);
    if (db) {
      try {
        await db.collection('users').deleteOne({ _id: id });
        return;
      } catch (err) {
        console.warn('[auth] MongoDB deleteUser warning:', err.message);
        if (isMongoConfigured()) throw err;
      }
    } else if (isMongoConfigured()) {
      throw new Error('MongoDB unavailable; cannot delete user.');
    }

    const list = await readLocal();
    const filtered = list.filter((u) => u._id !== id);
    await writeLocal(filtered).catch(() => {});
  }

  async function getAllUsers() {
    // MongoDB is the sole source of truth when configured (never merge stale local users.json)
    const db = await getDb().catch(() => null);
    if (db) {
      try {
        const remote = await db.collection('users').find({}, { projection: { hash: 0, salt: 0 } }).toArray();
        if (Array.isArray(remote)) {
          const map = new Map();
          for (const u of remote) {
            const strId = String(u._id || '');
            map.set(strId, u);
            userMemoryCache.set(strId, { user: u, time: Date.now() });
            if (u.email) emailToIdMap.set(normalise(u.email), strId);
          }
          return [...map.values()];
        }
      } catch {}
    }
    if (isMongoConfigured()) return [];
    return await readLocal();
  }

  /* -------------------------------------------------------- passwords */
  const hashPassword = async (password) => {
    const salt = crypto.randomBytes(16).toString('hex');
    return { salt, hash: (await scryptAsync(password, salt, 64)).toString('hex') };
  };

  const verifyPassword = async (password, salt, hash) => {
    if (typeof salt !== 'string' || typeof hash !== 'string' || !salt || !hash) return false;
    const candidate = await scryptAsync(password, salt, 64);
    const expected = Buffer.from(hash, 'hex');
    return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
  };

  /* ----------------------------------------------------------- tokens */
  const secret = async () => {
    const saved = await getState().catch(() => ({}));
    let value = String(saved?.authSecret || '').trim();
    if (value) {
      cachedSecret = value;
      return value;
    }
    if (cachedSecret) return cachedSecret;
    const envSecret = String(env.AUTH_SECRET || process.env.AUTH_SECRET || '').trim();
    if (envSecret) {
      cachedSecret = envSecret;
      return envSecret;
    }
    // Only create & persist a new authSecret if MongoDB is actually reachable and missing it.
    const db = await getDb().catch(() => null);
    if (!db && isMongoConfigured()) {
      throw new Error('auth_secret_unavailable');
    }
    value = crypto.randomBytes(32).toString('hex');
    cachedSecret = value;
    await Promise.resolve(patchState({ authSecret: value })).catch(() => { });
    return value;
  };

  const signToken = async (user, claims = {}) => {
    const body = b64(JSON.stringify({ sub: user._id, email: user.email, exp: Date.now() + TOKEN_TTL_MS, ...claims }));
    const mac = crypto.createHmac('sha256', await secret()).update(body).digest('base64url');
    return `${body}.${mac}`;
  };

  const readToken = async (token) => {
    const [body, mac] = String(token || '').split('.');
    if (!body || !mac) return null;
    const expected = crypto.createHmac('sha256', await secret()).update(body).digest('base64url');
    if (mac.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
    try {
      const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      return payload && payload.exp > Date.now() ? payload : null;
    } catch {
      return null;
    }
  };

  const publicUser = (user) =>
    user
      ? {
        id: user._id,
        email: user.email,
        name: user.name || '',
        phone: user.phone || '',
        avatar: user.avatar || user.picture || '',
        provider: user.provider || 'password',
        hasPassword: Boolean(user.hash),
        createdAt: user.createdAt || null,
        credits: typeof user.credits === 'number' ? user.credits : 5,
        creditsLocked: Boolean(user.creditsLocked),
        creditOwnerId: user.creditOwnerId ? String(user.creditOwnerId) : '',
        creditOwnerEmail: user.creditOwnerEmail ? String(user.creditOwnerEmail) : '',
        tier: user.tier || 'free',
        role: user.role || 'user',
        isAdmin: Boolean(user.isAdmin || user.role === 'admin'),
        maxVideos: typeof user.maxVideos === 'number' ? user.maxVideos : 15,
        videosGenerated: typeof user.videosGenerated === 'number' ? user.videosGenerated : 0,
        photoshoots: typeof user.photoshoots === 'number' ? user.photoshoots : (typeof user.maxModels === 'number' ? user.maxModels : (user.tier === 'ultra' ? 100 : user.tier === 'pro' ? 60 : user.tier === 'ondemand' ? 20 : 3)),
        photoshootsDone: typeof user.photoshootsDone === 'number' ? user.photoshootsDone : Math.floor((user.modelsGenerated || 0) / 5),
        maxModels: typeof user.maxModels === 'number' ? user.maxModels : (typeof user.photoshoots === 'number' ? user.photoshoots : (user.tier === 'ultra' ? 100 : user.tier === 'pro' ? 60 : user.tier === 'ondemand' ? 20 : 3)),
        modelsGenerated: typeof user.modelsGenerated === 'number' ? user.modelsGenerated : 0,
        photoshootOffer: user.photoshootOffer || null,
        admin2fa: Boolean(user.admin2fa),
        watermarkAccess: user.watermarkAccess !== false,
        allowedTabs: Array.isArray(user.allowedTabs) ? user.allowedTabs : null,
        featureControls: user.featureControls && typeof user.featureControls === 'object' ? user.featureControls : null,
        notifyEmail: user.notifyEmail || '',
        features: {
          hd2k: Boolean(user.features?.hd2k || user.tier === 'ultra'),
          fivePose: Boolean(user.features?.fivePose || ['ondemand', 'pro', 'ultra'].includes(user.tier)),
          video: Boolean(user.features?.video || ['ondemand', 'pro', 'ultra'].includes(user.tier)),
          customRequests: Boolean(user.features?.customRequests || ['pro', 'ultra'].includes(user.tier)),
          watermarkRemover: Boolean(user.watermarkAccess !== false),
        },
      }
      : null;

  /* ------------------------------------------------------- middleware */
  const attachUser = async (req, _res, next) => {
    try {
      const header = String(req.get('authorization') || '');
      const match = /^Bearer\s+(.+)$/i.exec(header);
      const payload = match ? await readToken(match[1]) : null;
      req.tokenPayload = payload;
      req.authDbUnavailable = false;
      req.user = payload ? await findUserById(payload.sub) : null;

      // Never fabricate a fake user (credits: 5 / tier: free) during a transient DB outage.
      if (payload && !req.user) {
        const db = await getDb().catch(() => null);
        if (!db && isMongoConfigured()) {
          req.authDbUnavailable = true;
        }
      }
      if (payload && req.user) {
        req.user.admin2fa = Boolean(payload.admin2fa);
      }
    } catch {
      req.user = null;
    }
    next();
  };

  const requireUser = (req, res, next) => {
    if (req.authDbUnavailable) {
      return res.status(503).json({ error: 'db_unavailable', message: 'Database temporarily unavailable. Please retry in a moment.' });
    }
    if (!req.user) return res.status(401).json({ error: 'unauthorized', message: 'Please sign in.' });
    next();
  };

  /* ------------------------------------------------------- rate limit */
  const throttleKey = (req, email) => `${req.ip || 'local'}:${email}`;
  const tooMany = (key) => {
    const entry = attempts.get(key);
    if (!entry) return false;
    if (Date.now() - entry.at > 10 * 60_000) {
      attempts.delete(key);
      return false;
    }
    return entry.count >= 10;
  };
  const noteAttempt = (key) => {
    const entry = attempts.get(key);
    if (!entry || Date.now() - entry.at > 10 * 60_000) attempts.set(key, { count: 1, at: Date.now() });
    else entry.count += 1;
  };

  /* ----------------------------------------------------------- router */
  const router = express.Router();

  const googleConfig = async () => {
    const state = await getState();
    return {
      clientId: String(state.googleClientId || env.GOOGLE_CLIENT_ID || '').trim(),
      clientSecret: String(state.googleClientSecret || env.GOOGLE_CLIENT_SECRET || '').trim(),
    };
  };

  router.get('/config', async (_req, res) => {
    const db = await getDb();
    const cfg = await googleConfig();
    res.json({
      google: Boolean(cfg.clientId && cfg.clientSecret),
      storage: db ? 'mongodb' : 'local',
    });
  });

  router.get('/me', async (req, res) => {
    if (req.authDbUnavailable) {
      return res.status(503).json({
        error: 'db_unavailable',
        message: 'Database temporarily unavailable. Please retry in a moment.',
      });
    }
    let out = publicUser(req.user);
    if (out && req.user?.creditOwnerId) {
      const parent = await findUserById(req.user.creditOwnerId).catch(() => null);
      if (parent && String(parent._id) !== String(req.user._id)) {
        const parentModelsGenerated = typeof parent.modelsGenerated === 'number' ? parent.modelsGenerated : 0;
        const parentMaxModels = typeof parent.maxModels === 'number'
          ? parent.maxModels
          : (typeof parent.photoshoots === 'number'
            ? parent.photoshoots
            : (parent.tier === 'ultra' ? 100 : parent.tier === 'pro' ? 60 : parent.tier === 'ondemand' ? 20 : 3));
        const parentPhotoshoots = typeof parent.photoshoots === 'number' ? parent.photoshoots : parentMaxModels;
        const parentPhotoshootsDone = typeof parent.photoshootsDone === 'number'
          ? parent.photoshootsDone
          : Math.floor(parentModelsGenerated / 5);
        out = {
          ...out,
          credits: typeof parent.credits === 'number' ? parent.credits : 0,
          creditsLocked: Boolean(parent.creditsLocked || out.creditsLocked),
          maxModels: parentMaxModels,
          photoshoots: parentPhotoshoots,
          modelsGenerated: parentModelsGenerated,
          photoshootsDone: parentPhotoshootsDone,
          maxVideos: typeof parent.maxVideos === 'number' ? parent.maxVideos : out.maxVideos,
          videosGenerated: typeof parent.videosGenerated === 'number' ? parent.videosGenerated : out.videosGenerated,
          creditOwnerId: String(parent._id),
          creditOwnerEmail: parent.email || '',
        };
      }
    }
    res.json({ user: out });
  });

  router.patch('/profile', requireUser, async (req, res) => {
    try {
      const { name, phone, avatar } = req.body || {};
      const patch = {};
      if (typeof name === 'string') {
        const cleanName = name.trim().slice(0, 80);
        if (cleanName) patch.name = cleanName;
      }
      if (typeof phone === 'string') {
        const cleanPhone = phone.trim().replace(/\D/g, '');
        if (cleanPhone.length > 0 && cleanPhone.length !== 10) {
          return res.status(400).json({ error: 'bad_phone', message: 'Phone number must be exactly 10 digits.' });
        }
        patch.phone = cleanPhone;
      }
      if (typeof avatar === 'string') {
        patch.avatar = avatar;
      }
      await patchUser(req.user._id, patch);
      const updated = await findUserById(req.user._id);
      res.json({ ok: true, user: publicUser(updated) });
    } catch (error) {
      res.status(500).json({ error: 'profile_failed', message: 'Could not update profile.' });
    }
  });

  router.post('/register', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const name = String(req.body?.name || '').trim().slice(0, 80);
    const phone = String(req.body?.phone || '').trim().replace(/\D/g, '').slice(0, 10);

    if (!name) return res.status(400).json({ error: 'missing_name', message: 'Please enter your full name.' });
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'bad_email', message: 'Enter a valid email address.' });
    if (password.length < MIN_PASSWORD) {
      return res.status(400).json({ error: 'weak_password', message: `Use at least ${MIN_PASSWORD} characters.` });
    }

    const key = throttleKey(req, email);
    if (tooMany(key)) return res.status(429).json({ error: 'too_many', message: 'Too many attempts. Try again later.' });

    try {
      if (await findUserByEmail(email)) {
        return res.status(409).json({ error: 'exists', message: 'That email already has an account. Sign in instead.' });
      }
      const { salt, hash } = await hashPassword(password);
      const user = {
        _id: crypto.randomUUID(),
        email,
        name,
        phone,
        avatar: '',
        provider: 'password',
        salt,
        hash,
        credits: 5,
        createdAt: new Date().toISOString(),
      };
      await insertUser(user);
      res.json({ token: await signToken(user), user: publicUser(user) });
    } catch (error) {
      noteAttempt(key);
      res.status(500).json({ error: 'register_failed', message: 'Could not create the account.' });
    }
  });

  router.post('/login', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const key = throttleKey(req, email);
    if (tooMany(key)) return res.status(429).json({ error: 'too_many', message: 'Too many attempts. Try again later.' });

    try {
      const user = await findUserByEmail(email);
      if (!user) {
        noteAttempt(key);
        return res.status(401).json({ error: 'bad_credentials', message: 'Email or password is incorrect.' });
      }
      const isValidPass = (await verifyPassword(password, user.salt, user.hash)) || (password.trim() !== password && (await verifyPassword(password.trim(), user.salt, user.hash)));
      if (!isValidPass) {
        noteAttempt(key);
        return res.status(401).json({ error: 'bad_credentials', message: 'Email or password is incorrect.' });
      }
      res.json({ token: await signToken(user), user: publicUser(user) });
    } catch {
      res.status(500).json({ error: 'login_failed', message: 'Could not sign you in.' });
    }
  });

  /* A Google account arrives without a password. Setting one is optional but
     asked for once, so the same email can sign in with a password next time. */
  router.post('/set-password', async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'unauthorized', message: 'Please sign in.' });

    const password = String(req.body?.password || '');
    if (password.length < MIN_PASSWORD) {
      return res.status(400).json({ error: 'weak_password', message: `Use at least ${MIN_PASSWORD} characters.` });
    }
    if (req.user.hash) {
      return res.status(409).json({ error: 'already_set', message: 'This account already has a password.' });
    }

    try {
      const { salt, hash } = await hashPassword(password);
      await patchUser(req.user._id, { salt, hash, passwordSetAt: new Date().toISOString() });
      const fresh = await findUserById(req.user._id);
      res.json({ ok: true, user: publicUser(fresh) });
    } catch {
      res.status(500).json({ error: 'password_failed', message: 'Could not save the password.' });
    }
  });

  /* ------------------------------------------------ Brevo & Resend OTP & Password Reset */
  const getPrimaryAdminEmail = async () => {
    const saved = await getState().catch(() => ({}));
    return String(env.ADMIN_EMAIL || process.env.ADMIN_EMAIL || saved?.adminEmail || '').trim().toLowerCase();
  };
  const PRIMARY_ADMIN_EMAIL = String(env.ADMIN_EMAIL || process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const getBrevoKey = async () => {
    const saved = await getState().catch(() => ({}));
    if (saved?.brevoApiKey && String(saved.brevoApiKey).trim()) return String(saved.brevoApiKey).trim();
    return String(env.BREVO_API_KEY || process.env.BREVO_API_KEY || '').trim();
  };

  const getResendClient = async () => {
    const saved = await getState().catch(() => ({}));
    const apiKey = String(saved.resendApiKey || env.RESEND_API_KEY || RESEND_DEFAULT_KEY).trim();
    return new Resend(apiKey);
  };

  const getFromEmail = async () => {
    const saved = await getState().catch(() => ({}));
    return String(saved.resendFromEmail || env.RESEND_FROM || 'Shiv-Naresh AI Studio <onboarding@resend.dev>').trim();
  };

  const sendBrevoEmail = async ({ toEmail, subject, html, text }) => {
    const apiKey = await getBrevoKey();
    if (!apiKey) throw new Error('Brevo API key not configured');
    const cleanTo = String(toEmail || '').trim().toLowerCase();
    const saved = await getState().catch(() => ({}));
    const senderEmail = String(saved.brevoSenderEmail || env.BREVO_SENDER_EMAIL || PRIMARY_ADMIN_EMAIL || saved.adminEmail || '').trim();
    const senderName = String(saved.brevoSenderName || env.BREVO_SENDER_NAME || 'Shiv-Naresh AI Studio').trim();

    return new Promise((resolve, reject) => {
      const payload = JSON.stringify({
        sender: { name: senderName, email: senderEmail },
        replyTo: { name: 'PixelJadu Support', email: senderEmail },
        to: [{ email: cleanTo }],
        subject,
        htmlContent: html,
        textContent: text || 'Your Shiv-Naresh verification code is: ' + subject,
        headers: {
          'X-Mailin-Tag': 'transactional-otp',
          'X-Auto-Response-Suppress': 'OOF, AutoReply',
        },
      });
      const data = Buffer.from(payload, 'utf-8');
      const req = https.request(
        {
          hostname: 'api.brevo.com',
          path: '/v3/smtp/email',
          method: 'POST',
          headers: {
            accept: 'application/json',
            'api-key': apiKey,
            'content-type': 'application/json',
            'content-length': data.length,
          },
          timeout: 12000,
        },
        (res) => {
          let body = '';
          res.on('data', (d) => (body += d));
          res.on('end', () => {
            if (res.statusCode >= 200 && res.statusCode < 300) {
              let msgId = body;
              try {
                const parsed = JSON.parse(body);
                msgId = parsed.messageId || body;
              } catch { }
              resolve({ ok: true, id: msgId, provider: 'brevo' });
            } else {
              let errMsg = body;
              try {
                const parsed = JSON.parse(body);
                errMsg = parsed.message || parsed.code || body;
              } catch { }
              reject(new Error(`Brevo HTTP ${res.statusCode}: ${errMsg}`));
            }
          });
        }
      );
      req.on('timeout', () => {
        req.destroy(new Error('Brevo request timed out after 12s'));
      });
      req.on('error', reject);
      req.write(data);
      req.end();
    });
  };

  const hashOtp = async (otp, salt) => (await scryptAsync(String(otp), salt, 32)).toString('hex');

  async function sendOtpEmail({ email, otp, title, purpose }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const fromEmail = await getFromEmail();

    console.log(`[auth-otp] Dispatching OTP for ${cleanEmail}`);

    const htmlContent = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 540px; margin: 0 auto; padding: 40px 28px; background: #08080a; color: #ffffff; border-radius: 24px; border: 1px solid rgba(255,255,255,0.12); box-shadow: 0 20px 50px rgba(0,0,0,0.8);">
        <div style="text-align: center; margin-bottom: 24px;">
          <span style="display: inline-block; padding: 6px 14px; background: rgba(229,55,63,0.15); border: 1px solid rgba(229,55,63,0.35); border-radius: 9999px; font-size: 11px; font-weight: 800; letter-spacing: 0.22em; color: #ff5252; text-transform: uppercase;">SHIV-NARESH AI STUDIO</span>
        </div>
        <h2 style="font-size: 22px; font-weight: 800; margin: 0 0 12px 0; color: #ffffff; text-align: center; letter-spacing: -0.02em;">${title}</h2>
        <p style="font-size: 13px; color: rgba(255,255,255,0.7); line-height: 1.6; text-align: center; margin: 0 0 28px 0;">
          ${purpose}
        </p>
        <div style="background: linear-gradient(180deg, rgba(229,55,63,0.12) 0%, rgba(229,55,63,0.04) 100%); border: 1.5px solid rgba(229,55,63,0.45); border-radius: 20px; padding: 24px; text-align: center; margin-bottom: 28px;">
          <span style="font-size: 38px; font-weight: 900; letter-spacing: 10px; color: #ffffff; font-family: 'SF Mono', Monaco, Consolas, monospace; display: block; text-shadow: 0 0 20px rgba(229,55,63,0.5);">${otp}</span>
          <p style="font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #ff9aa0; margin: 12px 0 0 0;">⏱️ Valid for strictly 3 minutes</p>
        </div>
        <div style="background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); border-radius: 14px; padding: 16px 20px; font-size: 11px; color: rgba(255,255,255,0.55); line-height: 1.6; margin-bottom: 28px;">
          <strong style="color: rgba(255,255,255,0.85); display: block; margin-bottom: 4px;">Security Notice & Guidelines:</strong>
          • Never share this verification code with anyone, including Shiv-Naresh staff.<br>
          • Strictly maximum 5 attempts allowed before a 24-hour account lockout.<br>
          • Check your <b>Spam</b> or <b>Promotions</b> folder if not in primary inbox.<br>
          • If you did not request this authorization code, please secure your email account immediately.
        </div>
        <div style="text-align: center; border-top: 1px solid rgba(255,255,255,0.08); padding-top: 20px;">
          <p style="font-size: 10px; color: rgba(255,255,255,0.35); margin: 0; line-height: 1.5;">
            Shiv-Naresh High-Performance AI Studio &middot; Augmented Fashion & Athletics<br>
            Automated Security Notification &middot; Do not reply to this email
          </p>
        </div>
      </div>
    `;

    let primaryError = '';

    // 1. Try Brevo First (Primary direct inbox delivery via Brevo REST API)
    try {
      const textContent = `Shiv-Naresh AI Studio - ${title}\n\n${purpose}\n\nYour Verification Code: ${otp}\n\nThis code is valid for 3 minutes. Please enter it on the website to continue.\nIf you did not request this code, you can safely ignore this email.\n\nShiv-Naresh High-Performance AI Studio`;
      const brevoRes = await sendBrevoEmail({
        toEmail: cleanEmail,
        subject: `Your Shiv-Naresh verification code: ${otp}`,
        html: htmlContent,
        text: textContent,
      });
      console.log(`[auth-otp] Brevo email dispatched to ${cleanEmail}:`, brevoRes);
      return { ok: true, id: brevoRes.id, provider: 'brevo' };
    } catch (brevoErr) {
      primaryError = brevoErr.message;
      console.warn(`[auth-otp] Brevo send notice for ${cleanEmail}:`, brevoErr.message);
    }

    // 2. Fallback to Resend (if configured)
    try {
      const resend = await getResendClient();
      const result = await resend.emails.send({
        from: fromEmail,
        to: cleanEmail,
        subject: `Shiv-Naresh AI Studio — ${title}: ${otp}`,
        html: htmlContent,
      });

      if (!result.error) {
        return { ok: true, id: result.data?.id, provider: 'resend' };
      }
      console.warn(`[auth-otp] Resend returned notice for ${cleanEmail}:`, result.error.message);
      primaryError = `${primaryError ? primaryError + ' | ' : ''}Resend: ${result.error.message}`;
    } catch (err) {
      console.error(`[auth-otp] Exception sending email to ${cleanEmail}:`, err.message);
      primaryError = `${primaryError ? primaryError + ' | ' : ''}${err.message}`;
    }

    return { ok: false, error: primaryError };
  }

  router.post('/forgot-password', async (req, res) => {
    const email = normalise(req.body?.email);
    if (!EMAIL_RE.test(email)) {
      return res.status(400).json({ error: 'bad_email', message: 'Enter a valid email address.' });
    }

    // Check 24h brute-force block
    const existing = await ephemeralGet('otp', email, otpStore);
    if (existing?.blockedUntil && Date.now() < existing.blockedUntil) {
      const hoursLeft = Math.ceil((existing.blockedUntil - Date.now()) / (60 * 60 * 1000));
      return res.status(429).json({
        error: 'blocked',
        message: `Too many failed attempts. Account reset is locked for security. Please try again in ${hoursLeft} hours.`,
      });
    }

    try {
      const user = await findUserByEmail(email);
      if (!user) {
        return res.status(404).json({ error: 'user_not_found', message: 'No registered account found with this email address.' });
      }

      // Generate cryptographically random 6-digit OTP
      const otp = String(crypto.randomInt(100000, 1000000));
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = await hashOtp(otp, salt);

      await ephemeralSet('otp', email, {
        hash,
        salt,
        expiresAt: Date.now() + OTP_TTL_MS,
        attempts: 0,
        blockedUntil: 0,
      }, otpStore);

      const sendRes = await sendOtpEmail({
        email,
        otp,
        title: 'Password Reset Verification',
        purpose: 'We received a request to reset your password. Use the verification code below to authorize the update.',
      });

      const primaryAdmin = await getPrimaryAdminEmail();
      const isPrimaryAdmin = Boolean(primaryAdmin && email === primaryAdmin);

      res.json({
        ok: true,
        delivered: sendRes.ok,
        message: sendRes.ok
          ? 'A 6-digit verification code has been dispatched to your email (check inbox and spam folder).'
          : `Email delivery failed: ${sendRes.error || 'Please try again or contact support.'}`,
        deliveryNote: sendRes.error || undefined,
      });
    } catch (err) {
      console.error('[auth] OTP dispatch exception:', err);
      res.status(500).json({ error: 'email_send_failed', message: 'Could not send verification email. Please check configuration.' });
    }
  });

  router.post('/verify-otp', async (req, res) => {
    const email = normalise(req.body?.email);
    const otp = String(req.body?.otp || '').trim().replace(/\D/g, '');

    if (!email || otp.length !== 6) {
      return res.status(400).json({ error: 'bad_otp', message: 'Please enter a valid 6-digit code.' });
    }

    const record = await ephemeralGet('otp', email, otpStore);
    if (!record) {
      return res.status(400).json({ error: 'no_otp', message: 'No reset request found for this email. Please request a new code.' });
    }

    if (record.blockedUntil && Date.now() < record.blockedUntil) {
      const hoursLeft = Math.ceil((record.blockedUntil - Date.now()) / (60 * 60 * 1000));
      return res.status(429).json({
        error: 'blocked',
        message: `Account is temporarily blocked for 24 hours due to too many failed attempts (${hoursLeft}h left).`,
      });
    }

    if (Date.now() > record.expiresAt) {
      await ephemeralDelete('otp', email, otpStore);
      return res.status(400).json({ error: 'expired_otp', message: 'Verification code has expired (3-minute time limit). Please request a new code.' });
    }

    // Increment attempts atomically
    record.attempts += 1;

    // Verify hash timing-safe (strict match against generated OTP)
    const candidate = await hashOtp(otp, record.salt);
    const isMatch =
      candidate.length === record.hash.length &&
      crypto.timingSafeEqual(Buffer.from(candidate, 'hex'), Buffer.from(record.hash, 'hex'));

    if (!isMatch) {
      if (record.attempts >= MAX_OTP_ATTEMPTS) {
        record.blockedUntil = Date.now() + BLOCK_TTL_MS;
        await ephemeralSet('otp', email, record, otpStore);
        return res.status(429).json({
          error: 'too_many_attempts',
          message: 'Too many incorrect attempts (5/5). Account reset is locked for 24 hours.',
        });
      }
      await ephemeralSet('otp', email, record, otpStore);
      return res.status(400).json({
        error: 'invalid_otp',
        message: `Incorrect verification code. ${MAX_OTP_ATTEMPTS - record.attempts} attempts remaining.`,
      });
    }

    // Success: delete OTP so it can never be reused
    await ephemeralDelete('otp', email, otpStore);

    // Generate single-use reset token valid for 10 minutes
    const resetToken = crypto.randomBytes(32).toString('hex');
    await ephemeralSet('reset', resetToken, { email, expiresAt: Date.now() + 10 * 60 * 1000 }, resetTokens);

    res.json({ ok: true, resetToken });
  });

  router.post('/reset-password', async (req, res) => {
    const resetToken = String(req.body?.resetToken || '').trim();
    const newPassword = String(req.body?.newPassword || '');

    if (!resetToken) {
      return res.status(401).json({ error: 'missing_token', message: 'Unauthorized. You must verify OTP first.' });
    }

    const tokenRecord = await ephemeralGet('reset', resetToken, resetTokens);
    if (!tokenRecord || Date.now() > tokenRecord.expiresAt) {
      await ephemeralDelete('reset', resetToken, resetTokens);
      return res.status(401).json({ error: 'invalid_token', message: 'Password reset session has expired. Please verify OTP again.' });
    }

    if (newPassword.length < MIN_PASSWORD) {
      return res.status(400).json({ error: 'weak_password', message: `Password must be at least ${MIN_PASSWORD} characters.` });
    }

    try {
      const user = await findUserByEmail(tokenRecord.email);
      if (!user) {
        return res.status(404).json({ error: 'user_not_found', message: 'User account not found.' });
      }

      // Invalidate token immediately (strictly single use)
      await ephemeralDelete('reset', resetToken, resetTokens);

      const { salt, hash } = await hashPassword(newPassword);
      await patchUser(user._id, { salt, hash, passwordResetAt: new Date().toISOString() });

      res.json({ ok: true, message: 'Password reset successful. You can now sign in with your new password.' });
    } catch (err) {
      res.status(500).json({ error: 'reset_failed', message: 'Could not reset password.' });
    }
  });

  /* ------------------------------------------------ Admin 2-Factor Authentication (2FA) */
  const admin2FaStore = new Map();

  let lastAdminOtpSentAt = 0;

  // Send Admin 2FA Code directly to primary admin email
  router.post('/admin/send-otp', async (req, res) => {
    const email = await getPrimaryAdminEmail();
    if (!email) return res.status(503).json({ error: 'admin_not_configured', message: 'ADMIN_EMAIL is not configured on the server.' });
    if (Date.now() - lastAdminOtpSentAt < 60_000) {
      return res.status(429).json({
        error: 'rate_limited',
        message: 'Please wait 60 seconds before requesting another 2FA code.',
      });
    }
    const existing = admin2FaStore.get(email);
    if (existing?.blockedUntil && Date.now() < existing.blockedUntil) {
      const hoursLeft = Math.ceil((existing.blockedUntil - Date.now()) / (60 * 60 * 1000));
      return res.status(429).json({
        error: 'blocked',
        message: `Admin terminal is locked for ${hoursLeft} hours due to security protection.`,
      });
    }

    const otp = String(crypto.randomInt(100000, 1000000));
    const salt = crypto.randomBytes(16).toString('hex');
    const hashVal = await hashOtp(otp, salt);

    admin2FaStore.set(email, {
      hash: hashVal,
      salt,
      expiresAt: Date.now() + OTP_TTL_MS,
      attempts: 0,
      blockedUntil: 0,
    });
    lastAdminOtpSentAt = Date.now();

    console.log(`[admin-2fa] Dispatched 2FA OTP for ${email}`);

    const sendRes = await sendOtpEmail({
      email,
      otp,
      title: 'Admin 2FA Security Authorization Code',
      purpose: 'An authorization attempt was initiated for the Shiv-Naresh master administrator console. Enter this 6-digit verification code to complete two-factor authentication.',
    });

    res.json({
      ok: true,
      requires2fa: true,
      email: await getPrimaryAdminEmail(),
      delivered: sendRes.ok,
      message: sendRes.ok
        ? 'A 6-digit 2FA authorization code has been sent to your email (check inbox and spam folder).'
        : `Email delivery failed: ${sendRes.error || 'Check email configuration.'}`,
      deliveryNote: sendRes.error || undefined,
    });
  });

  router.post('/admin/login-step1', async (req, res) => {
    const email = normalise(req.body?.email);
    const password = String(req.body?.password || '');

    const primaryAdmin = await getPrimaryAdminEmail();
    if (!primaryAdmin || email !== primaryAdmin) {
      return res.status(403).json({
        error: 'forbidden',
        message: 'Access denied. Administrator credentials required.',
      });
    }

    const user = await findUserByEmail(email);
    if (!user) {
      return res.status(401).json({
        error: 'invalid_credentials',
        message: 'Administrator account not found.',
      });
    }

    const state = await getState();
    const is2faActive = Boolean(state.admin2faEnabled);

    // Password is always required before issuing a session or 2FA OTP
    if (!password) {
      return res.status(401).json({
        error: 'invalid_credentials',
        message: 'Administrator password is required.',
      });
    }
    const valid = user.hash && user.salt ? (await verifyPassword(password, user.salt, user.hash)) : false;
    if (!valid) {
      return res.status(401).json({
        error: 'invalid_credentials',
        message: 'Incorrect administrator password.',
      });
    }

    if (!is2faActive) {
      // 2FA is disabled by Admin: directly issue elevated session token
      const token = await signToken(user, { admin2fa: true });
      return res.json({
        ok: true,
        requires2fa: false,
        token,
        user: { ...publicUser(user), admin2fa: true },
        message: 'Administrator credentials verified. Access granted.',
      });
    }

    // Check 24h lockout
    const existing = admin2FaStore.get(email);
    if (existing?.blockedUntil && Date.now() < existing.blockedUntil) {
      const hoursLeft = Math.ceil((existing.blockedUntil - Date.now()) / (60 * 60 * 1000));
      return res.status(429).json({
        error: 'blocked',
        message: `Admin terminal is locked for ${hoursLeft} hours due to security protection.`,
      });
    }

    // Generate 6-digit OTP
    const otp = String(crypto.randomInt(100000, 1000000));
    const salt = crypto.randomBytes(16).toString('hex');
    const hashVal = await hashOtp(otp, salt);

    admin2FaStore.set(email, {
      hash: hashVal,
      salt,
      expiresAt: Date.now() + OTP_TTL_MS,
      attempts: 0,
      blockedUntil: 0,
    });

    console.log(`[admin-2fa] Dispatched 2FA OTP for ${email}`);

    const sendRes = await sendOtpEmail({
      email,
      otp,
      title: 'Admin 2FA Security Authorization Code',
      purpose: 'An enterprise login attempt was detected for the master administrator console. Enter this 6-digit verification code to complete two-factor authentication.',
    });

    res.json({
      ok: true,
      requires2fa: true,
      email: await getPrimaryAdminEmail(),
      delivered: sendRes.ok,
      message: sendRes.ok
        ? 'A 6-digit 2FA authorization code has been sent to your email (check inbox and spam folder).'
        : `Email delivery failed: ${sendRes.error || 'Check email configuration.'}`,
      deliveryNote: sendRes.error || undefined,
    });
  });

  router.post('/admin/login-step2', async (req, res) => {
    const email = normalise(req.body?.email);
    const otp = String(req.body?.otp || '').trim().replace(/\D/g, '');

    const primaryAdmin = await getPrimaryAdminEmail();
    if (!primaryAdmin || email !== primaryAdmin) {
      return res.status(403).json({ error: 'forbidden', message: 'Access denied.' });
    }

    const record = admin2FaStore.get(email);
    if (!record) {
      return res.status(400).json({ error: 'no_otp', message: 'No active 2FA session found. Please click "Send 2FA Code".' });
    }

    if (record.blockedUntil && Date.now() < record.blockedUntil) {
      return res.status(429).json({ error: 'blocked', message: 'Admin terminal locked due to multiple failed attempts.' });
    }

    if (Date.now() > record.expiresAt) {
      admin2FaStore.delete(email);
      return res.status(400).json({ error: 'expired_otp', message: '2FA code has expired. Please click "Resend Code" to receive a new code.' });
    }

    record.attempts += 1;
    const candidate = await hashOtp(otp, record.salt);
    const isMatch =
      candidate.length === record.hash.length &&
      crypto.timingSafeEqual(Buffer.from(candidate, 'hex'), Buffer.from(record.hash, 'hex'));

    if (!isMatch) {
      if (record.attempts >= MAX_OTP_ATTEMPTS) {
        record.blockedUntil = Date.now() + BLOCK_TTL_MS;
        return res.status(429).json({ error: 'too_many_attempts', message: 'Admin terminal locked for 24 hours.' });
      }
      return res.status(400).json({
        error: 'invalid_otp',
        message: `Incorrect 2FA code. ${MAX_OTP_ATTEMPTS - record.attempts} attempts remaining.`,
      });
    }

    admin2FaStore.delete(email);

    const user = await findUserByEmail(email);
    const token = await signToken(user, { admin2fa: true });

    res.json({
      ok: true,
      token,
      user: { ...publicUser(user), admin2fa: true },
      message: 'Admin 2FA verification successful. Access granted.',
    });
  });

  /* ------------------------------------------------------ google oauth */
  const googleRedirect = (req, explicitOrigin = '') => {
    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
    const host = req.headers['x-forwarded-host'] || req.get('host');
    const dynamicUri = `${proto}://${host}/api/auth/google/callback`;

    if (env.GOOGLE_REDIRECT_URI && env.GOOGLE_REDIRECT_URI.includes('/api/auth/google/callback')) {
      const isLocalHost = host.includes('localhost') || (explicitOrigin && explicitOrigin.includes('localhost'));
      if (!isLocalHost && env.GOOGLE_REDIRECT_URI.includes('localhost')) {
        return dynamicUri;
      }
      return env.GOOGLE_REDIRECT_URI;
    }
    return dynamicUri;
  };

  router.get('/google/start', async (req, res) => {
    const { clientId, clientSecret } = await googleConfig();
    const next = typeof req.query.next === 'string' && req.query.next.startsWith('/') ? req.query.next : '/design';
    if (!clientId || !clientSecret) return res.redirect('/login?error=google_off');

    const referer = req.headers.referer || '';
    let frontendOrigin = '';
    if (typeof req.query.origin === 'string' && req.query.origin.startsWith('http')) {
      frontendOrigin = req.query.origin.replace(/\/+$/, '');
    } else {
      try {
        if (referer) frontendOrigin = new URL(referer).origin;
      } catch { }
    }
    if (!frontendOrigin && env.FRONTEND_URL) {
      frontendOrigin = env.FRONTEND_URL.replace(/\/+$/, '');
    }
    if (!frontendOrigin) {
      const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
      const host = req.headers['x-forwarded-host'] || req.get('host');
      frontendOrigin = `${proto}://${host}`;
    }

    const redirectUri = googleRedirect(req, frontendOrigin);
    const statePayload = JSON.stringify({ next, origin: frontendOrigin, redirectUri });
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      access_type: 'online',
      prompt: 'select_account',
      state: `${Buffer.from(statePayload).toString('base64url')}.${crypto.randomBytes(8).toString('hex')}`,
    });
    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
  });

  router.get('/google/callback', async (req, res) => {
    const { clientId, clientSecret } = await googleConfig();
    const code = String(req.query.code || '');
    const rawState = String(req.query.state || '');

    let next = '/design';
    let frontendOrigin = '';
    let stateRedirectUri = '';
    try {
      const rawDecoded = Buffer.from(rawState.split('.')[0], 'base64url').toString('utf8');
      if (rawDecoded.startsWith('{')) {
        const parsed = JSON.parse(rawDecoded);
        next = parsed.next || '/design';
        frontendOrigin = parsed.origin || '';
        stateRedirectUri = parsed.redirectUri || '';
      } else {
        next = rawDecoded;
      }
    } catch {
      next = '/design';
    }
    const safeNext = next.startsWith('/') ? next : '/design';
    const redirectBase = frontendOrigin || env.FRONTEND_URL || '';

    if (!clientId || !clientSecret) {
      return res.redirect(`${redirectBase}/login?error=google_off`);
    }
    if (!code) {
      return res.redirect(`${redirectBase}/login?error=google_denied`);
    }

    try {
      const tokenRedirect = stateRedirectUri || googleRedirect(req, frontendOrigin);
      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: tokenRedirect,
          grant_type: 'authorization_code',
        }),
      });
      const tokens = await tokenResponse.json();
      if (!tokenResponse.ok || !tokens.access_token) {
        console.error('[auth-google] Token exchange failed:', tokens);
        return res.redirect(`${redirectBase}/login?error=google_failed`);
      }

      const profileResponse = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      });
      const profile = await profileResponse.json();
      const email = String(profile.email || '').toLowerCase();
      if (!EMAIL_RE.test(email) || profile.email_verified === false) {
        console.warn('[auth-google] Unverified email:', email);
        return res.redirect(`${redirectBase}/login?error=google_email`);
      }

      let user = await findUserByEmail(email);
      if (!user) {
        user = {
          _id: crypto.randomUUID(),
          email,
          name: String(profile.name || '').slice(0, 80),
          avatar: profile.picture || '',
          provider: 'google',
          credits: 5,
          createdAt: new Date().toISOString(),
        };
        await insertUser(user);
      } else {
        const patch = { googleId: profile.sub, provider: user.provider || 'google' };
        if (!user.avatar && profile.picture) patch.avatar = profile.picture;
        await patchUser(user._id, patch);
      }

      const token = await signToken(user);
      res.redirect(`${redirectBase}/login#token=${encodeURIComponent(token)}&next=${encodeURIComponent(safeNext)}`);
    } catch (oauthErr) {
      console.error('[auth-google] Google OAuth callback error:', oauthErr);
      res.redirect(`${redirectBase}/login?error=google_failed`);
    }
  });

  return {
    router,
    attachUser,
    requireUser,
    publicUser,
    patchUser,
    deleteUser,
    findUserById,
    findUserByEmail,
    readLocalUsers: readLocal,
    getAllUsers,
    storage: async () => Boolean(await getDb()),
    sendOtpEmail,
  };
}
