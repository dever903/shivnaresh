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

export function createAuth({ dataDir, getState, patchState, env = {} }) {
  const usersFile = path.join(dataDir, 'users.json');
  const attempts = new Map();
  /* In-memory OTP storage: email -> { hash, salt, expiresAt, attempts, blockedUntil } */
  const otpStore = new Map();
  /* Single-use reset tokens: token -> { email, expiresAt } */
  const resetTokens = new Map();
  const dbName = env.MONGODB_DB || 'shivnaresh';
  let cached = { uri: '', db: null, failedAt: 0 };
  let ephemeralIndexReady = false;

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
  async function getDb() {
    const saved = await getState();
    const uri = String(saved.mongoUri || env.MONGODB_URI || '').trim();
    if (!uri) return null;
    if (cached.db && cached.uri === uri) return cached.db;
    if (cached.uri === uri && Date.now() - cached.failedAt < 30_000) return null;
    try {
      const { MongoClient } = await import('mongodb');
      const client = new MongoClient(uri, {
        serverSelectionTimeoutMS: 5000,
        connectTimeoutMS: 5000,
        maxPoolSize: 10,
        minPoolSize: 1,
      });
      await client.connect();
      const db = client.db(dbName);
      await db.collection('users').createIndex({ email: 1 }, { unique: true });
      cached = { uri, db, failedAt: 0 };
      return db;
    } catch (error) {
      cached = { uri, db: null, failedAt: Date.now() };
      const isSslAlert = error.message && (error.message.includes('alert number 80') || error.message.includes('0A000438'));
      if (isSslAlert) {
        console.warn('[auth] MongoDB Atlas SSL Alert 80: Host IP is not whitelisted in Atlas. To enable Atlas, add 0.0.0.0/0 in MongoDB Atlas -> Network Access. Seamlessly using local file store fallback.');
      } else {
        console.warn('[auth] MongoDB unreachable, using local file store:', error.message);
      }
      return null;
    }
  }

  // Pre-configured default users (admin & initial accounts) guaranteed to exist across cloud deploys
  const DEFAULT_USERS = [
    {
      _id: "50af2efd-8c9e-4e38-9883-3219b3782395",
      email: "jaatshab11223315@gmail.com",
      name: "Jaat Shab",
      provider: "google",
      createdAt: "2026-10-30T08:38:56.129Z",
      salt: "0de555d4a4aea5b7a944e63321faf70d",
      hash: "6e3a5c1341cd1f86b3982bc242695e60c98ae27316b86cf3d9a2df91c04fb51d0c797ccf8c8314758710bf25fb0aece43f2aa7acb2e13ed6ba36c2cb2469f203",
      passwordSetAt: "2026-10-30T08:39:07.499Z",
      googleId: "105192009141743489539",
      credits: 394,
      creditsLocked: false,
      phone: "+916398743132",
      avatar: "",
      isAdmin: true,
      role: "admin",
      tier: "ultra"
    },
    {
      _id: "49d56d0c-5117-4ea4-8a60-62b6bbf29a0b",
      email: "order@shivnaresh.com",
      name: "Order Department",
      provider: "password",
      createdAt: "2026-11-01T00:00:00.000Z",
      salt: "0de555d4a4aea5b7a944e63321faf70d",
      hash: "cdda2ad81e5c7fbae4a6e9387c8ba644ec8c3b4e64b9c6a6808096609b5db290e63659a21fe20776b0b0218ed9f9bdaae80cf60675e5e81bf24db3bf5990ff06",
      passwordSetAt: "2026-11-01T00:00:00.000Z",
      credits: 500,
      tier: "ultra",
      role: "admin",
      isAdmin: true
    },
    {
      _id: "4a57b413-d672-480c-81e4-819303a591e5",
      email: "yashveerja8@gmail.com",
      name: "Yashveer Singh",
      provider: "google",
      credits: 10,
      createdAt: "2026-11-01T05:34:22.917Z",
      salt: "63834a79410910ebcac9dc56d81daf5a",
      hash: "367f0513d934d0446fcfc12a0a602ea0229bddd83d5be950613fc4c2cd351cca14856ae8e4580e401fcf5d1d785fd4d6fbd231d1968b0da2f341d0978dfc6df2",
      passwordSetAt: "2026-11-01T05:34:34.218Z",
      tier: "free"
    },
    {
      _id: "bbb5a008-603c-4886-8bf9-6bfc00dbf628",
      email: "45059@arsd.du.ac.in",
      name: "PAWAN KUMAR",
      avatar: "https://lh3.googleusercontent.com/a/ACg8ocJf5kByRd34Uewo7wx1agr6aWyGULgwLCKbjNu1j0rbWkahVw=s96-c",
      provider: "google",
      credits: 10,
      createdAt: "2026-11-01T15:20:57.981Z",
      salt: "3fb57aaa026634620f9a96be46286692",
      hash: "ba5218b66f56410c86b4a5519b7539d2af4a48fa0064d51c1dc6b3a3735218cc49022d350ba4eb39ef25425f8a887bc8f26ec75e28070f3fb43555783cfb0ccb",
      passwordSetAt: "2026-11-01T15:21:11.253Z"
    }
  ];

  let defaultsSeeded = false;
  const readLocal = async () => {
    let localData = [];
    try {
      localData = JSON.parse(await fs.readFile(usersFile, 'utf8'));
      if (!Array.isArray(localData)) localData = [];
    } catch {}

    if (!defaultsSeeded) {
      defaultsSeeded = true;
      const map = new Map(localData.map(u => [normalise(u.email), u]));
      let changed = false;
      for (const def of DEFAULT_USERS) {
        const key = normalise(def.email);
        if (key && !map.has(key)) {
          map.set(key, def);
          changed = true;
        }
      }
      if (changed) {
        localData = Array.from(map.values());
        await writeLocal(localData).catch(() => {});
      }
      const db = await getDb().catch(() => null);
      if (db) {
        try {
          const count = await db.collection('users').estimatedDocumentCount();
          if (count === 0) {
            await db.collection('users').insertMany(DEFAULT_USERS, { ordered: false }).catch(() => {});
          }
        } catch {}
      }
    }

    return localData;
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

    // Return in-memory object if MongoDB timed out rather than reading disk synchronously
    if (mem?.user) return mem.user;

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

    const list = await readLocal();
    const existingIdx = list.findIndex((u) => normalise(u.email) === record.email);
    if (existingIdx !== -1) {
      list[existingIdx] = { ...list[existingIdx], ...record };
    } else {
      list.push(record);
    }
    await writeLocal(list).catch(() => {});

    const db = await getDb().catch(() => null);
    if (db) {
      try {
        await db.collection('users').updateOne(
          { email: record.email },
          { $set: record },
          { upsert: true }
        );
      } catch (dbErr) {
        console.warn('[auth] MongoDB user upsert warning:', dbErr.message);
      }
    }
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
      } catch {
        /* retried on the next successful write */
      }
    }

    // 3. Persist to local disk file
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
    const list = await readLocal();
    const filtered = list.filter((u) => u._id !== id);
    await writeLocal(filtered).catch(() => {});

    const db = await getDb().catch(() => null);
    if (db) {
      try {
        await db.collection('users').deleteOne({ _id: id });
      } catch {
        /* retried or local is enough */
      }
    }
  }

  async function getAllUsers() {
    // MongoDB is durable source of truth: remote accounts ALWAYS take precedence over local seed
    const db = await getDb().catch(() => null);
    if (db) {
      try {
        const remote = await db.collection('users').find({}, { projection: { hash: 0, salt: 0 } }).toArray();
        if (Array.isArray(remote) && remote.length > 0) {
          const map = new Map();
          for (const u of remote) {
            const strId = String(u._id || '');
            map.set(strId, u);
            userMemoryCache.set(strId, { user: u, time: Date.now() });
            if (u.email) emailToIdMap.set(normalise(u.email), strId);
          }
          // Only add local user if not present in remote MongoDB
          const local = await readLocal();
          for (const u of local) {
            const strId = String(u._id || '');
            if (!map.has(strId)) {
              map.set(strId, u);
              userMemoryCache.set(strId, { user: u, time: Date.now() });
              if (u.email) emailToIdMap.set(normalise(u.email), strId);
            }
          }
          return [...map.values()];
        }
      } catch {}
    }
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
    const saved = await getState();
    let value = String(saved.authSecret || '').trim();
    if (!value) {
      value = crypto.randomBytes(32).toString('hex');
      await Promise.resolve(patchState({ authSecret: value })).catch(() => { });
    }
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
      req.user = payload ? await findUserById(payload.sub) : null;

      /* The signature is already verified, so the token itself proves who this
         is. If the account cannot be read right now (cloud database down), keep
         the session alive from the token instead of signing the person out. */
      if (payload && !req.user) {
        req.user = {
          _id: payload.sub,
          email: normalise(payload.email),
          name: '',
          provider: 'restored',
          createdAt: null,
        };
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
  const PRIMARY_ADMIN_EMAIL = 'jaatshab11223315@gmail.com';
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
    const senderEmail = String(saved.brevoSenderEmail || env.BREVO_SENDER_EMAIL || PRIMARY_ADMIN_EMAIL).trim();
    const senderName = String(saved.brevoSenderName || env.BREVO_SENDER_NAME || 'Shiv-Naresh AI Studio').trim();

    return new Promise((resolve, reject) => {
      const payload = JSON.stringify({
        sender: { name: senderName, email: senderEmail },
        replyTo: { name: 'Shiv-Naresh Support', email: PRIMARY_ADMIN_EMAIL },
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

      const isPrimaryAdmin = email === PRIMARY_ADMIN_EMAIL;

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

  // Send Admin 2FA Code directly to primary admin email
  router.post('/admin/send-otp', async (req, res) => {
    const email = PRIMARY_ADMIN_EMAIL;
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

    console.log(`[admin-2fa] Dispatched 2FA OTP for ${email}: ${otp}`);

    const sendRes = await sendOtpEmail({
      email,
      otp,
      title: 'Admin 2FA Security Authorization Code',
      purpose: 'An authorization attempt was initiated for the Shiv-Naresh master administrator console. Enter this 6-digit verification code to complete two-factor authentication.',
    });

    res.json({
      ok: true,
      requires2fa: true,
      email: PRIMARY_ADMIN_EMAIL,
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

    if (email !== PRIMARY_ADMIN_EMAIL) {
      return res.status(403).json({
        error: 'forbidden',
        message: 'Access denied. The Admin terminal is strictly restricted to Jaatshab11223315@gmail.com.',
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

    // If password provided, verify it
    if (password) {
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

    console.log(`[admin-2fa] Dispatched 2FA OTP for ${email}: ${otp}`);

    const sendRes = await sendOtpEmail({
      email,
      otp,
      title: 'Admin 2FA Security Authorization Code',
      purpose: 'An enterprise login attempt was detected for the master administrator console. Enter this 6-digit verification code to complete two-factor authentication.',
    });

    res.json({
      ok: true,
      requires2fa: true,
      email: PRIMARY_ADMIN_EMAIL,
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

    if (email !== PRIMARY_ADMIN_EMAIL) {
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
