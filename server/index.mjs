/**
 * Shutterbug · studio backend
 * - accounts (email + password / Google) backed by MongoDB, file store fallback
 * - keeps the render provider's API key server-side (never shipped to the browser)
 * - receives uploads, forwards jobs upstream and caches finished outputs locally
 */
import express from 'express';
import compression from 'compression';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
import JSZip from 'jszip';
import { ObjectId } from 'mongodb';
import { createAuth } from './auth.mjs';
import { createUpiGateway } from './upiGateway.mjs';
import { getMongoDb } from './db.mjs';
import {
  isB2Configured,
  getB2Config,
  b2UploadBuffer,
  b2DeleteFile,
  isB2Url,
  safeB2Key,
} from './b2Storage.mjs';
import { registerLiveHelpRoutes } from './liveHelp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

/* .env at the project root — a plain KEY=value file, no dependency needed */
async function loadEnv() {
  try {
    const text = await fs.readFile(path.join(ROOT, '.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (!match) continue;
      const value = match[2].replace(/^["']|["']$/g, '');
      if (!process.env[match[1]]) process.env[match[1]] = value;
    }
  } catch {
    /* no .env — fine */
  }
}
await loadEnv();

// Serverless / Read-only filesystem tolerance (Vercel uses /tmp as writable storage)
const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
const DATA = isServerless ? path.join('/tmp', 'data') : path.join(__dirname, 'data');
const UPLOADS = path.join(DATA, 'uploads');
const GENERATED = path.join(DATA, 'generated');
const STATE_FILE = path.join(DATA, 'state.json');
const COLLECTIONS_FILE = path.join(DATA, 'collections.json');
const HOSTED_FILE = path.join(DATA, 'hosted.json');
const UPLOAD_SETS_FILE = path.join(DATA, 'upload-sets.json');
const CUSTOM_REQUESTS_FILE = path.join(DATA, 'custom-requests.json');
const ADMIN_DELIVERIES_FILE = path.join(DATA, 'admin_deliveries.json');
const SYSTEM_LOGS_FILE = path.join(DATA, 'system_logs.json');
const GENERATIONS_FILE = path.join(DATA, 'generations.json');
const PUBLIC_DIR = path.join(ROOT, 'public');
const MODELS_DIR = path.join(PUBLIC_DIR, 'models');

const FASHN = 'https://api.fashn.ai/v1';
const IMGBB = 'https://api.imgbb.com/1/upload';
const PORT = Number(process.env.PORT || 8787);

const PROXY_CACHE_DIR = path.join(DATA, 'cache', 'proxy');
try {
  await fs.mkdir(UPLOADS, { recursive: true });
  await fs.mkdir(GENERATED, { recursive: true });
  await fs.mkdir(PROXY_CACHE_DIR, { recursive: true });
} catch (fsErr) {
  console.warn('[fs.mkdir] Startup storage notice:', fsErr?.message);
}

/* Process-level crash loggers: ensure fatal errors are recorded for Admin diagnostics */
process.on('uncaughtException', (err) => {
  console.error('[UNCAUGHT EXCEPTION]', err);
  try {
    let logs = [];
    if (fsSync.existsSync(SYSTEM_LOGS_FILE)) {
      logs = JSON.parse(fsSync.readFileSync(SYSTEM_LOGS_FILE, 'utf8'));
    }
    logs.unshift({
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      isoTime: new Date().toISOString(),
      module: 'process-crash',
      severity: 'critical',
      userEmail: 'system',
      userId: null,
      title: `Uncaught Exception: ${err.message || 'Process error'}`,
      message: String(err.message || err),
      details: String(err.name || 'Error'),
      stack: String(err.stack || ''),
      resolved: false,
    });
    fsSync.writeFileSync(SYSTEM_LOGS_FILE, JSON.stringify(logs.slice(0, 500), null, 2));
  } catch { }
});

process.on('unhandledRejection', (reason) => {
  console.error('[UNHANDLED REJECTION]', reason);
  try {
    let logs = [];
    if (fsSync.existsSync(SYSTEM_LOGS_FILE)) {
      logs = JSON.parse(fsSync.readFileSync(SYSTEM_LOGS_FILE, 'utf8'));
    }
    logs.unshift({
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      isoTime: new Date().toISOString(),
      module: 'unhandled-rejection',
      severity: 'error',
      userEmail: 'system',
      userId: null,
      title: `Unhandled Promise Rejection: ${reason?.message || String(reason)}`,
      message: String(reason?.message || reason),
      details: '',
      stack: String(reason?.stack || ''),
      resolved: false,
    });
    fsSync.writeFileSync(SYSTEM_LOGS_FILE, JSON.stringify(logs.slice(0, 500), null, 2));
  } catch { }
});

const PRIMARY_ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const EXTRA_ADMIN_EMAILS = String(process.env.ADMIN_EXTRA_EMAILS || '')
  .split(',')
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);
const RESEND_DEFAULT_KEY = process.env.RESEND_API_KEY || '';
const getDefaultBrevoKey = () => process.env.BREVO_API_KEY || '';

export const DEFAULT_DESCRIPTION_PROMPT = `Look carefully at the sportswear garment in the image(s). Check the fabric look, stitching, collar, sleeves, pockets, zipper, logos, colours and overall fit. Then write a professional e-commerce listing for it.

Follow these rules strictly:

Use only simple, clean, point-wise formatting. Do not use asterisks (**), emojis, markdown symbols, tables or decorative lines.
Use proper, universal product names (for example "Men's Colourblock Zip-Up Track Jacket"). Do not use any company or brand name in the titles or text, unless I give you one.
Write only what you can see in the image. If something cannot be confirmed (such as exact fabric or GSM), write "Suggested" next to it.
Keep the language simple, attractive and easy to read. Avoid exaggerated or filler words.

Give the output in exactly this order:

PRODUCT TITLES
Give 6 titles in a numbered list. Each title should be 12 to 18 words and include gender, garment type, key feature and use. Make 2 for Amazon, 2 for Flipkart and 2 for catalogue or social media.
SHORT DESCRIPTION
Write exactly 3 lines. Cover the look, comfort and fit in a punchy way.
KEY FEATURES
Write 7 to 8 points. Each point should be one line, start with a short feature name followed by a colon, and then describe the benefit in an impressive but simple way.
Example: Breathable Fabric: Lightweight material keeps you cool and dry during long workouts.
FABRIC AND MATERIAL
Write 4 to 5 short points covering composition, weight, stretch and finish (mark as "Suggested" if not visible).
DESIGN DETAILS
Write 5 to 6 short points covering collar, sleeves, pockets, zipper, logo or print, and cuffs and hem.
BEST USE
Write 1 line each for sports use, daily wear and season or weather.
SIZE AND FIT
Write 3 to 4 short points covering fit type, sizing advice and model details if visible.
WASH AND CARE
Write 5 short points with clear do's and don'ts.
SEO KEYWORDS
Give 10 keywords separated by commas, with no brand name.`;

/* Built-in default state seeded when running on fresh/cloud environments */
const SEED_STATE = {
  apiKey: process.env.FASHN_API_KEY || '',
  defaultPrompt: 'wear this cloths to modal proper and fit will proper text and logo ',
  defaultModel: '',
  resolution: '1k',
  generationMode: 'balanced',
  defaultMode: 'tryon',
  mongoUri: process.env.MONGODB_URI || '',
  googleClientId: process.env.GOOGLE_CLIENT_ID || '',
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
  googleApiKey: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '',
  descriptionPrompt: DEFAULT_DESCRIPTION_PROMPT,
  authSecret: process.env.AUTH_SECRET || '',
  adminEmail: PRIMARY_ADMIN_EMAIL,
  adminEmails: [PRIMARY_ADMIN_EMAIL, ...EXTRA_ADMIN_EMAILS].filter(Boolean),
  imgbbKey: process.env.IMGBB_KEY || '',
  cloudinaryCloudName: process.env.CLOUDINARY_CLOUD_NAME || '',
  cloudinaryApiKey: process.env.CLOUDINARY_API_KEY || '',
  cloudinaryApiSecret: process.env.CLOUDINARY_API_SECRET || '',
  resendApiKey: process.env.RESEND_API_KEY || '',
  resendFromEmail: process.env.RESEND_FROM_EMAIL || 'Shutterbug AI Studio <onboarding@resend.dev>',
  admin2faEnabled: false,
  developerImageUrl: '',
  seasons: ['Summer', 'Winter'],
};

export const DEFAULT_PLANS = {
  starter: {
    id: 'starter',
    name: 'Starter Trial',
    priceUSD: 0,
    priceINR: 0,
    credits: 5,
    tier: 'free',
    maxVideos: 1,
    maxModels: 3,
    photoshoots: 3,
    photoshootRule: '1 photoshoot = 5 poses',
    active: true,
    deleted: false,
  },
  ondemand: {
    id: 'ondemand',
    name: 'On-Demand Growth',
    priceUSD: 49,
    priceINR: 0,
    credits: 200,
    tier: 'ondemand',
    maxVideos: 2,
    maxModels: 20,
    photoshoots: 20,
    photoshootRule: '1 photoshoot = 5 poses',
    active: true,
    deleted: false,
  },
  pro: {
    id: 'pro',
    name: 'Pro Atelier',
    priceUSD: 149,
    priceINR: 0,
    credits: 500, // 400 credits + 100 bonus credits
    tier: 'pro',
    maxVideos: 4,
    maxModels: 60,
    photoshoots: 60,
    photoshootRule: '1 photoshoot = 5 poses',
    active: true,
    deleted: false,
  },
  ultra: {
    id: 'ultra',
    name: 'Ultra Haute-Couture',
    priceUSD: 249,
    priceINR: 0,
    credits: 100, // 100 credits for rapid experimentation
    tier: 'ultra',
    maxVideos: 6,
    maxModels: 100,
    photoshoots: 100,
    photoshootRule: '1 photoshoot = 5 poses',
    active: true,
    deleted: false,
  },
};

/* ---------------------------------------------------------------- state */
const DEFAULTS = {
  apiKey: '',
  defaultPrompt: '',
  defaultModel: '',
  resolution: '1k',
  generationMode: 'balanced',
  defaultMode: 'tryon',
  /* plans */
  plans: DEFAULT_PLANS,
  /* accounts */
  mongoUri: '',
  googleClientId: '',
  googleClientSecret: '',
  googleApiKey: '',
  descriptionPrompt: DEFAULT_DESCRIPTION_PROMPT,
  authSecret: '',
  /* the accounts allowed into /admin (owner may have more than one) */
  adminEmail: PRIMARY_ADMIN_EMAIL,
  adminEmails: [PRIMARY_ADMIN_EMAIL].filter(Boolean),
  /* image hosting */
  imgbbKey: '',
  /* cloudinary — for upload sets */
  cloudinaryCloudName: '',
  cloudinaryApiKey: '',
  cloudinaryApiSecret: '',
  /* resend email service */
  resendApiKey: '',
  resendFromEmail: 'Shutterbug AI Studio <onboarding@resend.dev>',
  /* admin 2FA toggle (disabled by default) */
  admin2faEnabled: false,
  /* about section developer profile image */
  developerImageUrl: '',
  /* studio model category display order */
  categoryOrder: [],
  /* feature & My Set sub-tab visibility controls */
  featureControls: {
    mySetTabs: {
      generated: true,
      edited: true,
      ready: true,
      sets: true,
      tempUploads: true,
      bin: true,
    },
    features: {
      hdLogo: true,
      eraser: true,
      aiDesc: true,
      crop: true,
      dropLink: true,
      colorSwap: true,
      angleMemory: true,
      liveHelp: true,
    },
  },
};

const readJson = async (file, fallback) => {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
};
const writeJson = (file, value) => {
  if (process.env.VERCEL && file === SYSTEM_LOGS_FILE) return Promise.resolve();
  return fs.writeFile(file, JSON.stringify(value));
};

let cachedAppState = null;
let cachedStateTime = 0;
let hasLoadedDbState = false;

const readState = async (forceFresh = false) => {
  const now = Date.now();
  if (!forceFresh && cachedAppState && hasLoadedDbState && now - cachedStateTime < 10_000) {
    return cachedAppState;
  }
  let dbState = null;
  let dbReadOk = false;
  let db = null;
  try {
    db = await getMongoDb();
    if (db) {
      dbState = await db.collection('app_state').findOne({ _id: 'global_state' });
      dbReadOk = true;
    }
  } catch (err) {
    console.warn('[state] MongoDB readState fallback:', err.message);
  }
  // If MongoDB is transiently unreachable, serve last-known-good DB state instead of caching empty defaults.
  if (!dbReadOk && cachedAppState && hasLoadedDbState) {
    return cachedAppState;
  }
  const localState = dbReadOk ? {} : await readJson(STATE_FILE, {});
  const merged = { ...DEFAULTS, ...SEED_STATE, ...localState, ...(dbState || {}) };
  if (localState.plans || dbState?.plans) {
    merged.plans = {
      ...DEFAULTS.plans,
      ...(SEED_STATE.plans || {}),
      ...(localState.plans || {}),
      ...(dbState?.plans || {}),
    };
  }
  if (localState.developerProfile || dbState?.developerProfile) {
    merged.developerProfile = {
      ...(localState.developerProfile || {}),
      ...(dbState?.developerProfile || {}),
    };
  }
  delete merged._id;
  if (dbReadOk && dbState) {
    cachedAppState = merged;
    cachedStateTime = now;
    hasLoadedDbState = true;
  } else if (!process.env.MONGODB_URI && !localState.mongoUri) {
    cachedAppState = merged;
    cachedStateTime = now;
  }
  return merged;
};

const readCollections = async () => {
  try {
    const db = await getMongoDb();
    if (db) {
      const items = await db.collection('collections').find().toArray();
      if (items && items.length > 0) {
        return items.map((it) => {
          const clean = { ...it };
          delete clean._id;
          return clean;
        });
      }
    }
  } catch { }
  return readJson(COLLECTIONS_FILE, []);
};

const writeCollections = async (items) => {
  await writeJson(COLLECTIONS_FILE, items);
  try {
    const db = await getMongoDb();
    if (db && Array.isArray(items)) {
      for (const col of items) {
        if (!col.id) continue;
        await db.collection('collections').updateOne(
          { id: col.id },
          { $set: col },
          { upsert: true }
        );
      }
    }
  } catch { }
};

let cachedUploadSets = { items: null, time: 0 };

const readUploadSets = async (fresh = false) => {
  if (!fresh && cachedUploadSets.items && Date.now() - cachedUploadSets.time < 8000) {
    return cachedUploadSets.items;
  }
  let sets = [];
  let loadedFromDb = false;
  try {
    const db = await getMongoDb();
    if (db) {
      const doc = await db.collection('app_data').findOne({ _id: 'upload_sets' });
      if (doc && Array.isArray(doc.sets)) {
        sets = doc.sets;
        loadedFromDb = true;
      }
    }
  } catch { }
  if (!loadedFromDb) {
    sets = await readJson(UPLOAD_SETS_FILE, []);
  }
  cachedUploadSets = { items: sets, time: Date.now() };
  return sets;
};

const writeUploadSets = async (sets) => {
  cachedUploadSets = { items: sets, time: Date.now() };
  await writeJson(UPLOAD_SETS_FILE, sets).catch(() => { });
  try {
    const db = await getMongoDb();
    if (db) {
      await db.collection('app_data').updateOne(
        { _id: 'upload_sets' },
        { $set: { sets, updatedAt: new Date().toISOString() } },
        { upsert: true }
      );
    }
  } catch { }
};

let cachedCustomRequests = { items: null, time: 0 };
let cachedAdminDeliveries = { items: null, time: 0 };

const readCustomRequests = async () => {
  if (cachedCustomRequests.items && Date.now() - cachedCustomRequests.time < 5000) {
    return cachedCustomRequests.items;
  }
  let items = null;
  try {
    const db = await getMongoDb();
    if (db) {
      const raw = await db.collection('custom_requests').find({}, { projection: { dataUrl: 0 } }).sort({ createdAt: -1 }).limit(100).toArray();
      items = (raw || []).map((it) => {
        const clean = { ...it };
        delete clean._id;
        return clean;
      });
    }
  } catch { }
  if (!items) {
    items = await readJson(CUSTOM_REQUESTS_FILE, []);
  }
  cachedCustomRequests = { items, time: Date.now() };
  return items;
};

const writeCustomRequests = async (items) => {
  cachedCustomRequests = { items, time: Date.now() };
  await writeJson(CUSTOM_REQUESTS_FILE, items).catch(() => { });
  try {
    const db = await getMongoDb();
    if (db && Array.isArray(items)) {
      const bulk = items.filter((it) => it && it.id).map((it) => ({
        updateOne: {
          filter: { id: it.id },
          update: { $set: it },
          upsert: true,
        },
      }));
      if (bulk.length > 0) {
        await db.collection('custom_requests').bulkWrite(bulk, { ordered: false });
      }
    }
  } catch { }
};

const readAdminDeliveries = async () => {
  if (cachedAdminDeliveries.items && Date.now() - cachedAdminDeliveries.time < 5000) {
    return cachedAdminDeliveries.items;
  }
  let items = null;
  try {
    const db = await getMongoDb();
    if (db) {
      const raw = await db.collection('admin_deliveries').find({}, { projection: { dataUrl: 0 } }).sort({ createdAt: -1 }).limit(100).toArray();
      items = (raw || []).map((it) => {
        const clean = { ...it };
        delete clean._id;
        return clean;
      });
    }
  } catch { }
  if (!items) {
    items = await readJson(ADMIN_DELIVERIES_FILE, []);
  }
  cachedAdminDeliveries = { items, time: Date.now() };
  return items;
};

const writeAdminDeliveries = async (items) => {
  cachedAdminDeliveries = { items, time: Date.now() };
  await writeJson(ADMIN_DELIVERIES_FILE, items).catch(() => { });
  try {
    const db = await getMongoDb();
    if (db && Array.isArray(items)) {
      const bulk = items.filter((it) => it && it.id).map((it) => ({
        updateOne: {
          filter: { id: it.id },
          update: { $set: it },
          upsert: true,
        },
      }));
      if (bulk.length > 0) {
        await db.collection('admin_deliveries').bulkWrite(bulk, { ordered: false });
      }
    }
  } catch { }
};

const readSystemLogs = async () => {
  try {
    const db = await getMongoDb();
    if (db) {
      // Auto-cleanup resolved / legacy error reports from MongoDB
      await db.collection('system_logs').deleteMany({
        $or: [
          { message: { $regex: /dist\/index\.html|ENOENT.*index\.html/i } },
          { title: { $regex: /dist\/index\.html/i } },
          { id: '16729044-4de9-4e59-a244-0339c59b502b' },
          { id: '3f7fc7a2-4238-4ade-996c-5abf729555f5' },
          { message: { $regex: /Expected property name or '\}' in JSON|image not found: \/uploads\/cloth-mweyvn4b-2dd0cb\.jpg/i } },
          { title: { $regex: /Expected property name or '\}' in JSON/i } },
        ],
      }).catch(() => { });

      const logs = await db.collection('system_logs').find().sort({ timestamp: -1 }).limit(500).toArray();
      if (logs && logs.length > 0) {
        const cleanLogs = logs
          .filter(l => !/dist\/index\.html|ENOENT.*index\.html/i.test(l.message || '') && !/dist\/index\.html/i.test(l.title || '') && l.id !== '16729044-4de9-4e59-a244-0339c59b502b' && l.id !== '3f7fc7a2-4238-4ade-996c-5abf729555f5')
          .map(l => { const c = { ...l }; delete c._id; return c; });
        return cleanLogs;
      }
    }
  } catch { }
  const local = await readJson(SYSTEM_LOGS_FILE, []);
  return local.filter(l => !/dist\/index\.html|ENOENT.*index\.html/i.test(l.message || '') && !/dist\/index\.html/i.test(l.title || '') && l.id !== '16729044-4de9-4e59-a244-0339c59b502b' && l.id !== '3f7fc7a2-4238-4ade-996c-5abf729555f5');
};

const writeSystemLogs = async (logs) => {
  const safeLogs = Array.isArray(logs) ? logs.slice(0, 500) : [];
  await writeJson(SYSTEM_LOGS_FILE, safeLogs);
  try {
    const db = await getMongoDb();
    if (db && safeLogs.length > 0) {
      const bulkOps = safeLogs.map((log) => ({
        updateOne: {
          filter: { id: log.id },
          update: { $set: log },
          upsert: true,
        },
      }));
      if (bulkOps.length > 0) {
        await db.collection('system_logs').bulkWrite(bulkOps, { ordered: false });
      }
    }
  } catch { }
};

function normalizeImageUrl(url) {
  if (!url || typeof url !== 'string') return '';
  let clean = url.trim();
  try {
    const u = new URL(clean, 'http://localhost');
    if (u.searchParams.has('url')) {
      clean = u.searchParams.get('url') || '';
    } else {
      clean = u.pathname;
    }
  } catch { }
  const base = path.basename(clean).split('?')[0].toLowerCase();
  return base.replace(/^fashn-/, '').replace(/-\d+\.[^.]+$/, '');
}

function getGenerationKeys(g) {
  const keys = new Set();
  if (g.id) keys.add(String(g.id).trim());
  if (g.jobId) keys.add(String(g.jobId).trim());

  for (const field of ['url', 'outputUrl', 'remoteUrl', 'highResUrl']) {
    const val = typeof g[field] === 'string' ? g[field].trim() : '';
    if (val) {
      keys.add(val);
      try {
        const u = new URL(val, 'http://localhost');
        keys.add(u.pathname);
        if (u.searchParams.has('url')) {
          const inner = u.searchParams.get('url');
          if (inner) {
            keys.add(inner);
            try {
              const innerU = new URL(inner);
              keys.add(innerU.pathname);
              const innerBase = path.basename(innerU.pathname);
              if (innerBase && innerBase.length > 5) keys.add(innerBase);
            } catch { }
          }
        }
        const base = path.basename(u.pathname);
        if (base && base.length > 5) keys.add(base);
      } catch { }

      const norm = normalizeImageUrl(val);
      if (norm && norm.length > 6) keys.add(`norm:${norm}`);
    }
  }
  return keys;
}

export function deduplicateGenerations(list) {
  if (!Array.isArray(list)) return [];
  const seenKeys = new Set();
  const seenNormImages = new Set();
  const result = [];
  const duplicateIdsToDelete = [];

  for (const item of list) {
    if (!item) continue;
    // Edited generations, snapshots, or distinct user uploads should NEVER be collapsed or deleted!
    const isEdited = Boolean(
      item.isEdited ||
      item.isNewSnapshot ||
      item.type === 'edit' ||
      (item.prompt && /\b(edit|edited|option b|hd vector)\b/i.test(item.prompt))
    );
    if (isEdited || item.isManualUpload) {
      if (item.id && seenKeys.has(item.id)) continue;
      if (item.id) seenKeys.add(item.id);
      result.push(isEdited ? { ...item, isEdited: true } : item);
      continue;
    }
    const keys = getGenerationKeys(item);
    const targetUrl = item.url || item.highResUrl || item.outputUrl || item.remoteUrl;
    const normImg = normalizeImageUrl(targetUrl);

    let matchedIndex = -1;
    for (const key of keys) {
      if (seenKeys.has(key)) {
        matchedIndex = result.findIndex((r) => {
          const rKeys = getGenerationKeys(r);
          for (const k of keys) {
            if (rKeys.has(k)) return true;
          }
          return false;
        });
        break;
      }
    }

    if (matchedIndex === -1 && normImg && normImg.length > 8 && seenNormImages.has(normImg)) {
      matchedIndex = result.findIndex((r) => {
        const rUrl = r.url || r.highResUrl || r.outputUrl || r.remoteUrl;
        return normalizeImageUrl(rUrl) === normImg;
      });
    }

    if (matchedIndex >= 0) {
      const existing = result[matchedIndex];
      const itemPrompt = typeof item.prompt === 'string' ? item.prompt.trim() : '';
      const existingPrompt = typeof existing.prompt === 'string' ? existing.prompt.trim() : '';
      // Prefer meaningful user prompt over internal Fashn AI multi-angle system prompts
      if (itemPrompt && !itemPrompt.startsWith('Multi-Angle Garment Synthesis') && existingPrompt.startsWith('Multi-Angle Garment Synthesis')) {
        existing.prompt = itemPrompt;
      }
      if (!existing.remoteUrl && item.remoteUrl) existing.remoteUrl = item.remoteUrl;
      if (!existing.highResUrl && item.highResUrl) existing.highResUrl = item.highResUrl;
      if (!existing.url && item.url) existing.url = item.url;
      if (!existing.outputUrl && item.outputUrl) existing.outputUrl = item.outputUrl;
      if (item.folder) {
        const itemMovedAt = item.folderMovedAt || 0;
        const existingMovedAt = existing.folderMovedAt || 0;
        if (!existing.folder || itemMovedAt > existingMovedAt || (item.folder === 'ready' && existing.folder !== 'ready' && existingMovedAt === 0)) {
          existing.folder = item.folder;
          if (item.folderMovedAt) existing.folderMovedAt = item.folderMovedAt;
        }
      }
      for (const k of keys) seenKeys.add(k);
      if (normImg) seenNormImages.add(normImg);
      continue;
    }

    for (const k of keys) seenKeys.add(k);
    if (normImg) seenNormImages.add(normImg);
    result.push(item);
  }

  return result;
}

let cachedGenerations = { items: null, time: 0 };

const readGenerations = async () => {
  if (cachedGenerations.items && Date.now() - cachedGenerations.time < 8000) {
    return cachedGenerations.items;
  }
  try {
    const db = await getMongoDb();
    if (db) {
      const items = await db.collection('generations').find({}, { projection: { dataUrl: 0 } }).sort({ createdAt: -1 }).limit(25000).toArray();
      if (items && items.length > 0) {
        const cleanItems = items.map((it) => {
          const clean = { ...it };
          delete clean._id;
          return clean;
        });
        const deduped = deduplicateGenerations(cleanItems);
        cachedGenerations = { items: deduped, time: Date.now() };
        return deduped;
      }
    }
  } catch (err) {
    console.warn('[generations] MongoDB read error, falling back to local file:', err.message);
  }
  const fileItems = await readJson(GENERATIONS_FILE, []);
  const deduped = deduplicateGenerations(fileItems);
  cachedGenerations = { items: deduped, time: Date.now() };
  return deduped;
};

const writeGenerations = async (list) => {
  const deduped = deduplicateGenerations(list);
  const safeList = Array.isArray(deduped) ? deduped.slice(0, 25000) : [];
  cachedGenerations = { items: safeList, time: Date.now() };
  await writeJson(GENERATIONS_FILE, safeList).catch(() => { });
  try {
    const db = await getMongoDb();
    if (db && safeList.length > 0) {
      const recent = safeList.slice(0, 100);
      const bulkOps = recent.map((gen) => {
        // Never overwrite concurrent folder moves on existing docs via background list sync
        const { folder, folderMovedAt, ...rest } = gen;
        const onInsert = {};
        if (folder !== undefined) onInsert.folder = folder;
        if (folderMovedAt !== undefined) onInsert.folderMovedAt = folderMovedAt;
        return {
          updateOne: {
            filter: { id: gen.id },
            update: {
              $set: rest,
              ...(Object.keys(onInsert).length > 0 ? { $setOnInsert: onInsert } : {}),
            },
            upsert: true,
          },
        };
      });
      if (bulkOps.length > 0) {
        await db.collection('generations').bulkWrite(bulkOps, { ordered: false });
      }
    }
  } catch (err) {
    console.warn('[generations] MongoDB write warning:', err.message);
  }
};

/** Record any technical error or warning into server/data/system_logs.json for admin diagnostics */
async function recordSystemProblem({
  module = 'general',
  severity = 'error',
  userEmail = 'guest',
  userId = null,
  title,
  message,
  details = null,
  stack = null,
}) {
  try {
    const logs = await readSystemLogs();
    const entry = {
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      isoTime: new Date().toISOString(),
      module,
      severity,
      userEmail: userEmail || 'guest',
      userId: userId || null,
      title: String(title || 'Technical Problem').slice(0, 150),
      message: String(message || 'Unknown system error occurred').slice(0, 500),
      details: typeof details === 'object' ? JSON.stringify(details, null, 2) : String(details || ''),
      stack: String(stack || '').slice(0, 2000),
      resolved: false,
    };
    logs.unshift(entry);
    await writeSystemLogs(logs);
    return entry;
  } catch (err) {
    console.error('[logger] Failed to write system log:', err);
  }
}
/* hosted.json maps a local file (or its relative path) to its imgbb URL */
let cachedHostedMap = null;
let cachedHostedTime = 0;

const readHosted = async (forceFresh = false) => {
  const now = Date.now();
  if (!forceFresh && cachedHostedMap && now - cachedHostedTime < 30_000) {
    return cachedHostedMap;
  }
  let dbHosted = null;
  try {
    const db = await getMongoDb();
    if (db) {
      dbHosted = await db.collection('hosted_images').findOne({ _id: 'image_map' });
    }
  } catch { }
  const local = await readJson(HOSTED_FILE, {});
  const result = {
    models: {},
    generated: {},
    uploads: {},
    ...local,
    ...(dbHosted?.map || {}),
  };
  cachedHostedMap = result;
  cachedHostedTime = now;
  return result;
};

const saveHosted = async (value) => {
  cachedHostedMap = value;
  cachedHostedTime = Date.now();
  await writeJson(HOSTED_FILE, value);
  try {
    const db = await getMongoDb();
    if (db) {
      await db.collection('hosted_images').updateOne(
        { _id: 'image_map' },
        { $set: { map: value, updatedAt: new Date().toISOString() } },
        { upsert: true }
      );
    }
  } catch { }
};

/** Save a data URI locally as static file in public/hosted/<subfolder>/ (never bloats MongoDB hosted_assets unless forced) */
async function saveLocalAsset(dataUrl, subfolder = 'sets', prefix = 'asset', options = {}) {
  const matches = String(dataUrl || '').match(/^data:([A-Za-z-+/]+);base64,(.+)$/);
  const ext = matches && matches[1].includes('jpeg') ? '.jpg' : matches && matches[1].includes('webp') ? '.webp' : '.png';
  const base64Data = matches ? matches[2] : String(dataUrl).replace(/^data:[^;]+;base64,/, '');
  const fname = `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}${ext}`;
  const localUrl = `/hosted/${subfolder}/${fname}`;

  // Write to disk ONLY as fallback if not on Vercel/serverless
  if (!isServerless) {
    try {
      const dir = path.join(PUBLIC_DIR, 'hosted', subfolder);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, fname), Buffer.from(base64Data, 'base64'));
      return localUrl;
    } catch (err) {
      console.warn('[saveLocalAsset] disk write failed:', err?.message);
    }
  }

  // DO NOT write giant base64 dataUrl blobs into MongoDB hosted_assets unless explicitly forced
  if (options?.forceDb === true) {
    try {
      const db = await getMongoDb();
      if (db) {
        await db.collection('hosted_assets').updateOne(
          { id: fname },
          { $set: { id: fname, url: localUrl, subfolder, dataUrl, createdAt: Date.now() } },
          { upsert: true }
        ).catch(() => { });
        return localUrl;
      }
    } catch { }
  }

  console.warn(`[saveLocalAsset] Skipped MongoDB hosted_assets bloat for ${fname} (isServerless=${isServerless}). Configure Cloudinary.`);
  return '';
}

async function getCloudinaryConfig() {
  const s = await readState().catch(() => ({}));
  const cleanVal = (v) => String(v || '').trim().replace(/^["']|["']$/g, '').trim();
  const cloudName = cleanVal(s.cloudinaryCloudName || process.env.CLOUDINARY_CLOUD_NAME);
  const apiKey = cleanVal(s.cloudinaryApiKey || process.env.CLOUDINARY_API_KEY);
  const apiSecret = cleanVal(s.cloudinaryApiSecret || process.env.CLOUDINARY_API_SECRET);
  const missing = [];
  if (!cloudName) missing.push('CLOUDINARY_CLOUD_NAME');
  if (!apiKey) missing.push('CLOUDINARY_API_KEY');
  if (!apiSecret) missing.push('CLOUDINARY_API_SECRET');
  let reason = '';
  if (missing.length > 0) {
    reason = `Missing ${missing.join(' / ')}`;
  } else if (apiKey.startsWith('public_') || apiSecret.startsWith('private_')) {
    reason = 'ImageKit keys (public_/private_) detected in CLOUDINARY_* — paste your Cloudinary Cloud Name & 15-digit numeric API Key';
  } else if (!/^\d+$/.test(apiKey)) {
    reason = `CLOUDINARY_API_KEY must be the 15-digit numeric API Key (got ${apiKey.length} non-numeric chars — check .env / Render / Vercel)`;
  }
  const configured = missing.length === 0 && /^\d+$/.test(apiKey);
  return { configured, cloudName, apiKey, apiSecret, reason };
}

const CLOUDINARY_CUTOFF_CREDITS = 23;
const CLOUDINARY_USAGE_CACHE_MS = 60 * 1000;
let cloudinaryUsageCache = { fetchedAt: 0, data: null };
let cutoffSyncRunning = false;

async function getCloudinaryUsageStatus(forceRefresh = false) {
  const cdnCfg = await getCloudinaryConfig();
  if (!cdnCfg.configured) {
    return {
      configured: false,
      cloudName: cdnCfg.cloudName || '',
      reason: cdnCfg.reason || 'Missing Cloudinary configuration',
      cutoffActive: false,
      cutoffThreshold: CLOUDINARY_CUTOFF_CREDITS,
    };
  }
  const now = Date.now();
  if (!forceRefresh && cloudinaryUsageCache.data && now - cloudinaryUsageCache.fetchedAt < CLOUDINARY_USAGE_CACHE_MS) {
    return cloudinaryUsageCache.data;
  }
  try {
    const authHeader = 'Basic ' + Buffer.from(`${cdnCfg.apiKey}:${cdnCfg.apiSecret}`).toString('base64');
    const uRes = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cdnCfg.cloudName)}/usage`, {
      headers: { Authorization: authHeader },
      signal: AbortSignal.timeout(2500),
    });
    if (uRes.ok) {
      const u = await uRes.json().catch(() => ({}));
      const creditsUsed = Number(u.credits?.usage ?? 0);
      const creditsLimit = Number(u.credits?.limit ?? 25);
      const storageMB = Number(((u.storage?.usage ?? 0) / (1024 * 1024)).toFixed(2));
      const bandwidthMB = Number(((u.bandwidth?.usage ?? 0) / (1024 * 1024)).toFixed(2));
      const transformations = Number(u.transformations?.usage ?? 0);
      const cutoffActive = creditsUsed >= CLOUDINARY_CUTOFF_CREDITS;
      const result = {
        configured: true,
        cloudName: cdnCfg.cloudName,
        plan: u.plan || 'Free',
        creditsUsed: Number(creditsUsed.toFixed(2)),
        creditsLimit,
        creditsPercent: creditsLimit > 0 ? Number(Math.min(100, (creditsUsed / creditsLimit) * 100).toFixed(1)) : 0,
        storageMB,
        bandwidthMB,
        transformations,
        cutoffActive,
        cutoffThreshold: CLOUDINARY_CUTOFF_CREDITS,
      };
      cloudinaryUsageCache = { fetchedAt: now, data: result };
      if (!cutoffActive) {
        void syncCutoffImgbbToCloudinary();
      }
      return result;
    }
    const errRes = {
      configured: true,
      cloudName: cdnCfg.cloudName,
      error: `HTTP ${uRes.status}`,
      reason: `Cloudinary usage check failed (HTTP ${uRes.status})`,
      cutoffActive: false,
      cutoffThreshold: CLOUDINARY_CUTOFF_CREDITS,
    };
    cloudinaryUsageCache = { fetchedAt: now, data: errRes };
    return errRes;
  } catch (cErr) {
    return {
      configured: true,
      cloudName: cdnCfg.cloudName,
      error: String(cErr?.message || 'Usage fetch failed'),
      reason: String(cErr?.message || 'Usage fetch failed'),
      cutoffActive: false,
      cutoffThreshold: CLOUDINARY_CUTOFF_CREDITS,
    };
  }
}

async function uploadBufferToImgbbFallback(trimmed, kind) {
  try {
    let buffer = null;
    if (trimmed.startsWith('data:')) {
      const m = /^data:image\/[^;]+;base64,(.*)$/is.exec(trimmed);
      if (m) buffer = Buffer.from(m[1].replace(/\s+/g, ''), 'base64');
    } else if (/^https?:\/\//i.test(trimmed)) {
      const r = await fetch(trimmed, { signal: AbortSignal.timeout(15000) });
      if (r.ok) buffer = Buffer.from(await r.arrayBuffer());
    }
    if (!buffer || buffer.length === 0) return null;
    const hosted = await hostImage(buffer, `${kind}-${Date.now()}`);
    if (hosted?.url) {
      return { url: hosted.url, secure_url: hosted.url, publicId: '', viaImgbbCutoff: true, cutoffActive: true };
    }
  } catch (e) {
    console.warn('[cloudinary-cutoff] ImgBB fallback failed:', e?.message || e);
  }
  return null;
}

async function syncCutoffImgbbToCloudinary() {
  if (cutoffSyncRunning) return;
  cutoffSyncRunning = true;
  try {
    const db = await getMongoDb();
    if (!db) return;
    const genDocs = await db.collection('generations').find({ cloudinaryCutoffPending: true }).sort({ cloudinaryCutoffAt: 1, createdAt: 1 }).limit(10).toArray();
    const uploadDocs = await db.collection('user_uploads').find({ cloudinaryCutoffPending: true }).sort({ cloudinaryCutoffAt: 1, createdAt: 1 }).limit(10).toArray();
    if (genDocs.length === 0 && uploadDocs.length === 0) return;

    for (const doc of genDocs) {
      const srcUrl = doc.remoteUrl || doc.url || doc.highResUrl || '';
      if (!srcUrl || srcUrl.includes('res.cloudinary.com')) {
        await db.collection('generations').updateOne({ _id: doc._id }, { $unset: { cloudinaryCutoffPending: '', cloudinaryCutoffAt: '' } });
        continue;
      }
      const cdn = await uploadToCloudinary(srcUrl, doc.userId || 'sync', `restore-${doc.id || Date.now()}`, { bypassCutoffCheck: true }).catch(() => null);
      if (cdn?.secure_url && cdn.secure_url.includes('res.cloudinary.com')) {
        await db.collection('generations').updateOne(
          { _id: doc._id },
          {
            $set: {
              url: cdn.secure_url,
              highResUrl: cdn.secure_url,
              remoteUrl: cdn.secure_url,
              ...(doc.outputUrl ? { outputUrl: cdn.secure_url } : {}),
            },
            $unset: { cloudinaryCutoffPending: '', cloudinaryCutoffAt: '' },
          }
        );
      }
    }

    for (const doc of uploadDocs) {
      const srcUrl = doc.remoteUrl || doc.url || '';
      if (!srcUrl || srcUrl.includes('res.cloudinary.com')) {
        await db.collection('user_uploads').updateOne({ _id: doc._id }, { $unset: { cloudinaryCutoffPending: '', cloudinaryCutoffAt: '' } });
        continue;
      }
      const cdn = await uploadToCloudinary(srcUrl, doc.userId || 'sync', `restore-up-${doc.id || Date.now()}`, { bypassCutoffCheck: true }).catch(() => null);
      if (cdn?.secure_url && cdn.secure_url.includes('res.cloudinary.com')) {
        await db.collection('user_uploads').updateOne(
          { _id: doc._id },
          {
            $set: { url: cdn.secure_url, remoteUrl: cdn.secure_url },
            $unset: { cloudinaryCutoffPending: '', cloudinaryCutoffAt: '' },
          }
        );
      }
    }
  } catch (err) {
    console.warn('[cloudinary-cutoff] Auto-sync failed:', err?.message || err);
  } finally {
    cutoffSyncRunning = false;
  }
}

/* ------------------------------------------- Storage 2 (Backblaze B2) Lifecycle Helpers */
let b2SyncRunning = false;
let lastB2SyncSummary = null;

function extFromMime(mime, fallback = 'webp') {
  const m = String(mime || '').toLowerCase();
  if (m.includes('png')) return 'png';
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
  if (m.includes('webp')) return 'webp';
  if (m.includes('gif')) return 'gif';
  if (m.includes('avif')) return 'avif';
  return fallback;
}

function mimeFromExt(ext) {
  const e = String(ext || '').toLowerCase().replace(/^\./, '');
  if (e === 'png') return 'image/png';
  if (e === 'jpg' || e === 'jpeg') return 'image/jpeg';
  if (e === 'webp') return 'image/webp';
  if (e === 'gif') return 'image/gif';
  if (e === 'avif') return 'image/avif';
  return 'application/octet-stream';
}

async function parseMediaSourceToBuffer(source) {
  if (!source || typeof source !== 'string') return null;
  const trimmed = source.trim();
  if (trimmed.startsWith('data:')) {
    const m = /^data:(image\/[a-zA-Z0-9+.-]+)(?:;[a-zA-Z0-9=._-]+)*;base64,(.*)$/is.exec(trimmed);
    if (!m) return null;
    const buffer = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
    if (buffer.length === 0 || buffer.length > 25 * 1024 * 1024) return null;
    const mime = m[1].toLowerCase();
    return { buffer, contentType: mime, ext: extFromMime(mime) };
  }

  // Local disk asset paths (strictly confined inside known public dirs)
  if (trimmed.startsWith('/')) {
    const cleanRel = trimmed.split(/[?#]/)[0].replace(/^\/+/, '');
    const roots = [
      { prefix: 'models/', dir: MODELS_DIR },
      { prefix: 'uploads/', dir: UPLOADS },
      { prefix: 'generated/', dir: GENERATED },
      { prefix: 'hosted/', dir: path.join(PUBLIC_DIR, 'hosted') },
    ];
    for (const r of roots) {
      if (cleanRel.startsWith(r.prefix)) {
        let sub;
        try { sub = decodeURIComponent(cleanRel.slice(r.prefix.length)); } catch { return null; }
        if (sub.includes('\0')) return null;
        const resolved = path.resolve(r.dir, sub);
        if (!resolved.startsWith(path.resolve(r.dir) + path.sep)) return null;
        const buf = await fs.readFile(resolved).catch(() => null);
        if (!buf || buf.length === 0) return null;
        const ext = path.extname(resolved).replace(/^\./, '').toLowerCase() || 'webp';
        return { buffer: buf, contentType: mimeFromExt(ext), ext: ext === 'jpeg' ? 'jpg' : ext };
      }
    }
    return null;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    let cur = trimmed;
    for (let hop = 0; hop < 3; hop++) {
      let parsed;
      try { parsed = new URL(cur); } catch { return null; }
      if (!['http:', 'https:'].includes(parsed.protocol) || isBlockedSsrfHost(parsed.hostname)) return null;
      const resp = await fetch(cur, { redirect: 'manual', signal: AbortSignal.timeout(20000) });
      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get('location');
        if (!loc) return null;
        cur = new URL(loc, cur).toString();
        continue;
      }
      if (!resp.ok) return null;
      const buf = Buffer.from(await resp.arrayBuffer());
      if (buf.length === 0 || buf.length > 25 * 1024 * 1024) return null;
      const ct = resp.headers.get('content-type') || '';
      const urlExt = (parsed.pathname.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
      const ext = extFromMime(ct, urlExt === 'jpeg' ? 'jpg' : urlExt || 'webp');
      return { buffer: buf, contentType: ct.startsWith('image/') ? ct.split(';')[0] : mimeFromExt(ext), ext };
    }
  }
  return null;
}

async function mirrorGenerationToB2(gen, db) {
  if (!gen || !gen.id || !isB2Configured()) return null;
  if (gen.deleted === true || gen.isDeleted === true || gen.folder !== 'ready') return null;
  if (gen.b2Url && isB2Url(gen.b2Url)) return { url: gen.b2Url, fileId: gen.b2FileId || '', fileName: gen.b2FileName || '' };

  const candidates = [gen.highResUrl, gen.remoteUrl, gen.url, gen.outputUrl]
    .filter((u) => typeof u === 'string' && u.trim().length > 0 && !isB2Url(u));
  const bestSrc = candidates.find((u) => u.includes('res.cloudinary.com')) || candidates[0];
  if (!bestSrc) return null;

  const media = await parseMediaSourceToBuffer(bestSrc).catch(() => null);
  if (!media) return null;

  const safeId = String(gen.id).replace(/[^a-zA-Z0-9._-]+/g, '-');
  const uploaded = await b2UploadBuffer(media.buffer, `ready/${safeId}.${media.ext}`, media.contentType);
  const supportCloudUrl = candidates.find((u) => u.includes('res.cloudinary.com')) || gen.cloudinaryUrl || '';
  const patch = {
    b2Url: uploaded.url,
    b2FileId: uploaded.fileId,
    b2FileName: uploaded.fileName,
    url: uploaded.url,
    highResUrl: uploaded.url,
    remoteUrl: uploaded.url,
    thumbUrl: uploaded.url,
    ...(supportCloudUrl ? { cloudinaryUrl: supportCloudUrl } : {}),
    updatedAt: Date.now(),
  };
  if (db) {
    await db.collection('generations').updateOne({ id: gen.id }, { $set: patch }).catch(() => {});
  }
  Object.assign(gen, patch);
  cachedGenerations = { items: null, time: 0 };
  return uploaded;
}

async function removeGenerationFromB2(gen, db, { restoreSupportUrl = true } = {}) {
  if (!gen) return false;
  const hasB2 = Boolean(gen.b2Url || gen.b2FileId || gen.b2FileName);
  if (!hasB2) return false;

  // Never leave a generation without a working URL when moving Ready -> Edited/Generated
  let fallbackUrl = gen.cloudinaryUrl || '';
  if (!fallbackUrl && typeof gen.url === 'string' && gen.url.includes('res.cloudinary.com')) fallbackUrl = gen.url;
  if (!fallbackUrl && typeof gen.remoteUrl === 'string' && gen.remoteUrl.includes('res.cloudinary.com')) fallbackUrl = gen.remoteUrl;
  if (!fallbackUrl && typeof gen.highResUrl === 'string' && gen.highResUrl.includes('res.cloudinary.com')) fallbackUrl = gen.highResUrl;

  if (restoreSupportUrl && !fallbackUrl && gen.b2Url) {
    const media = await parseMediaSourceToBuffer(gen.b2Url).catch(() => null);
    if (media) {
      const dataUri = `data:${media.contentType};base64,${media.buffer.toString('base64')}`;
      const cdn = await uploadToCloudinary(dataUri, gen.userId || 'moved', `gen-${gen.id || Date.now()}`, { bypassCutoffCheck: true }).catch(() => null);
      if (cdn?.secure_url && cdn.secure_url.startsWith('https://')) {
        fallbackUrl = cdn.secure_url;
      }
    }
    if (!fallbackUrl) {
      console.warn('[b2] Keeping B2 copy for', gen.id, 'because no fallback support URL could be created');
      return false;
    }
  }

  if (gen.b2FileId || gen.b2FileName) {
    await b2DeleteFile({ fileId: gen.b2FileId || '', fileName: gen.b2FileName || '' }).catch((e) => {
      console.warn('[b2] deleteGeneration error:', e?.message || e);
    });
  }
  if (db && gen.id) {
    const update = { $unset: { b2Url: '', b2FileId: '', b2FileName: '' } };
    if (restoreSupportUrl && fallbackUrl) {
      update.$set = {
        url: fallbackUrl,
        highResUrl: fallbackUrl,
        remoteUrl: fallbackUrl,
        thumbUrl: fallbackUrl,
        cloudinaryUrl: fallbackUrl,
        updatedAt: Date.now(),
      };
    }
    await db.collection('generations').updateOne({ id: gen.id }, update).catch(() => {});
  }
  delete gen.b2Url;
  delete gen.b2FileId;
  delete gen.b2FileName;
  if (restoreSupportUrl && fallbackUrl) {
    gen.url = fallbackUrl;
    gen.highResUrl = fallbackUrl;
    gen.remoteUrl = fallbackUrl;
    gen.thumbUrl = fallbackUrl;
    gen.cloudinaryUrl = fallbackUrl;
  }
  cachedGenerations = { items: null, time: 0 };
  return true;
}

async function mirrorModelToB2(modelDoc, db) {
  if (!modelDoc || !modelDoc.id || modelDoc.deleted || !isB2Configured()) return null;
  if (modelDoc.b2Url && isB2Url(modelDoc.b2Url)) return { url: modelDoc.b2Url };

  const parts = String(modelDoc.id).split('/');
  const cat = parts.length > 1 ? parts[0] : (modelDoc.category || 'default');
  const fileName = parts.length > 1 ? parts.slice(1).join('-') : `${modelDoc.name || 'model'}.webp`;
  const candidates = [
    modelDoc.remoteUrl,
    modelDoc.url,
    modelDoc.dataUrl,
    `/models/${encodeURIComponent(cat)}/${encodeURIComponent(fileName)}`,
  ].filter((u) => typeof u === 'string' && u.trim().length > 0 && !isB2Url(u));
  const bestSrc = candidates.find((u) => u.includes('res.cloudinary.com')) || candidates[0];
  if (!bestSrc) return null;

  const media = await parseMediaSourceToBuffer(bestSrc).catch(() => null);
  if (!media) return null;
  const key = safeB2Key(`models/${cat}/${fileName.replace(/\.[^.]+$/, '')}.${media.ext}`);
  const uploaded = await b2UploadBuffer(media.buffer, key, media.contentType);
  const supportCloudUrl = candidates.find((u) => u.includes('res.cloudinary.com')) || modelDoc.cloudinaryUrl || '';
  if (db) {
    const setDoc = {
      id: modelDoc.id,
      category: cat,
      name: modelDoc.name || fileName.replace(/\.[^.]+$/, ''),
      season: modelDoc.season || '',
      b2Url: uploaded.url,
      b2FileId: uploaded.fileId,
      b2FileName: uploaded.fileName,
      url: uploaded.url,
      remoteUrl: uploaded.url,
      ...(supportCloudUrl ? { cloudinaryUrl: supportCloudUrl } : {}),
      deleted: false,
      updatedAt: new Date().toISOString(),
    };
    await db.collection('studio_models').updateOne(
      { id: modelDoc.id },
      { $set: setDoc, $unset: { dataUrl: '' } },
      { upsert: true }
    ).catch(() => {});
  }
  cachedModelCategories = null;
  cachedModelsTime = 0;
  return uploaded;
}

async function syncAllReadyAndModelsToB2() {
  if (b2SyncRunning || !isB2Configured()) return { skipped: true, reason: b2SyncRunning ? 'already_running' : 'not_configured' };
  b2SyncRunning = true;
  const startedAt = Date.now();
  const stats = { readySynced: 0, readyFailed: 0, modelsSynced: 0, modelsFailed: 0, startedAt, finishedAt: 0 };
  try {
    const db = await getMongoDb().catch(() => null);
    if (!db) return { skipped: true, reason: 'db_unavailable' };

    const readyDocs = await db.collection('generations')
      .find({
        folder: 'ready',
        deleted: { $ne: true },
        isDeleted: { $ne: true },
        $or: [{ b2Url: { $exists: false } }, { b2Url: '' }, { b2Url: null }],
      }, { projection: { dataUrl: 0 } })
      .sort({ createdAt: -1 })
      .limit(2000)
      .toArray()
      .catch(() => []);

    // Low concurrency (2) keeps Render free-tier memory flat during initial backfill
    for (let i = 0; i < readyDocs.length; i += 2) {
      const batch = readyDocs.slice(i, i + 2);
      const out = await Promise.allSettled(batch.map((g) => mirrorGenerationToB2(g, db)));
      for (const r of out) {
        if (r.status === 'fulfilled' && r.value) stats.readySynced++;
        else stats.readyFailed++;
      }
    }

    const dbModels = await db.collection('studio_models')
      .find({ deleted: { $ne: true } }, { projection: { dataUrl: 0 } })
      .toArray()
      .catch(() => []);
    const modelMap = new Map(dbModels.map((m) => [m.id, m]));
    const deletedModels = new Set(
      (await db.collection('studio_models').find({ deleted: true }, { projection: { id: 1 } }).toArray().catch(() => []))
        .map((m) => m.id)
    );
    const dirs = await fs.readdir(MODELS_DIR, { withFileTypes: true }).catch(() => []);
    for (const d of dirs.filter((x) => x.isDirectory())) {
      const files = (await fs.readdir(path.join(MODELS_DIR, d.name)).catch(() => []))
        .filter((f) => /\.(webp|png|jpe?g)$/i.test(f));
      for (const f of files) {
        const id = `${d.name}/${f}`;
        if (!deletedModels.has(id) && !modelMap.has(id)) {
          modelMap.set(id, { id, category: d.name, name: f.replace(/\.[^.]+$/, ''), url: `/models/${encodeURIComponent(d.name)}/${encodeURIComponent(f)}` });
        }
      }
    }
    const pendingModels = Array.from(modelMap.values()).filter((m) => !m.b2Url || !isB2Url(m.b2Url));
    for (let i = 0; i < pendingModels.length; i += 2) {
      const batch = pendingModels.slice(i, i + 2);
      const out = await Promise.allSettled(batch.map((m) => mirrorModelToB2(m, db)));
      for (const r of out) {
        if (r.status === 'fulfilled' && r.value) stats.modelsSynced++;
        else stats.modelsFailed++;
      }
    }
    stats.finishedAt = Date.now();
    lastB2SyncSummary = stats;
    console.log(`[b2-sync] Done: ready=${stats.readySynced} (fail=${stats.readyFailed}), models=${stats.modelsSynced} (fail=${stats.modelsFailed})`);
    return stats;
  } catch (err) {
    console.warn('[b2-sync] error:', err?.message || err);
    return { error: err?.message || 'sync_failed', ...stats };
  } finally {
    b2SyncRunning = false;
  }
}

/** Upload an image to Cloudinary; routes to ImgBB at full quality when credits >= 23 until renewal */
async function uploadToCloudinary(dataUrl, userId, kind, opts = {}) {
  if (!dataUrl || typeof dataUrl !== 'string') {
    return { url: '', secure_url: '', publicId: '' };
  }
  const trimmed = dataUrl.trim();
  if (trimmed.includes('res.cloudinary.com')) {
    return { url: trimmed, secure_url: trimmed, publicId: trimmed };
  }
  const isRemoteHttp = /^https?:\/\//i.test(trimmed);
  if (!trimmed.startsWith('data:') && !isRemoteHttp) {
    return { url: trimmed, secure_url: trimmed, publicId: trimmed };
  }

  const { configured, cloudName, apiKey, apiSecret, reason } = await getCloudinaryConfig();

  if (configured && !opts.bypassCutoffCheck) {
    const usage = await getCloudinaryUsageStatus().catch(() => ({ cutoffActive: false }));
    if (usage?.cutoffActive) {
      const imgbbFallback = await uploadBufferToImgbbFallback(trimmed, kind);
      if (imgbbFallback) return imgbbFallback;
    }
  }

  // If Cloudinary credentials look valid (numeric API Key is required by Cloudinary):
  if (configured) {
    try {
      const timestamp = Math.floor(Date.now() / 1000);
      const publicId = `shivnaresh-sets/${userId}/${kind}-${Date.now().toString(36)}`;
      const signParams = { public_id: publicId, timestamp };
      const signStr =
        Object.entries(signParams)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => `${k}=${v}`)
          .join('&') + apiSecret;
      const signature = crypto.createHash('sha1').update(signStr).digest('hex');

      const form = new FormData();
      form.append('file', trimmed);
      form.append('public_id', publicId);
      form.append('timestamp', String(timestamp));
      form.append('api_key', apiKey);
      form.append('signature', signature);

      const response = await fetch(
        `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`,
        { method: 'POST', body: form },
      );
      const data = await response.json().catch(() => ({}));
      if (response.ok && data.secure_url) {
        return { url: data.secure_url, secure_url: data.secure_url, publicId: data.public_id };
      }
      console.warn('[cloudinary] Upload error:', data.error?.message || response.status);
    } catch (cdnErr) {
      console.warn('[cloudinary] Upload exception:', cdnErr.message);
    }
  } else {
    console.warn(`[cloudinary] Skipped upload (${reason || 'not configured'}).`);
  }

  if (isRemoteHttp) {
    return { url: trimmed, secure_url: trimmed, publicId: '' };
  }

  // Fallback to local disk ONLY when not serverless (never writes base64 blobs to MongoDB hosted_assets)
  const localUrl = await saveLocalAsset(trimmed, 'sets', `${userId}-${kind}`);
  if (!localUrl) {
    return { url: '', secure_url: '', publicId: '', error: reason || 'cloudinary_upload_failed' };
  }
  return { url: localUrl, secure_url: localUrl, publicId: `local-${kind}-${Date.now()}` };
}

/** Best-effort Cloudinary asset destruction from a raw or transformed remoteUrl */
async function destroyCloudinaryByUrl(url) {
  if (!url || typeof url !== 'string' || !url.includes('res.cloudinary.com')) return;
  try {
    // Strip any transformation segments (e.g. f_webp,q_auto:good,w_720,c_limit/) before version/public_id
    const uploadIdx = url.indexOf('/upload/');
    const resourceType = url.includes('/video/upload/') ? 'video' : 'image';
    if (uploadIdx < 0) return;
    let rest = url.slice(uploadIdx + '/upload/'.length).split(/[?#]/)[0];
    const parts = rest.split('/').filter(Boolean);
    while (parts.length > 1 && /^[a-z]{1,3}_[^/]+(?:,[a-z]{1,3}_[^/]+)*$/i.test(parts[0]) && !/^v\d+$/i.test(parts[0])) {
      parts.shift();
    }
    if (parts.length > 1 && /^v\d+$/i.test(parts[0])) {
      parts.shift();
    }
    const joined = parts.join('/').replace(/\.[a-z0-9]+$/i, '');
    if (!joined) return;
    const publicId = decodeURIComponent(joined);
    const s = await readState().catch(() => ({}));
    const cloudName = String(s.cloudinaryCloudName || process.env.CLOUDINARY_CLOUD_NAME || '').trim();
    const apiKey = String(s.cloudinaryApiKey || process.env.CLOUDINARY_API_KEY || '').trim();
    const apiSecret = String(s.cloudinaryApiSecret || process.env.CLOUDINARY_API_SECRET || '').trim();
    if (!cloudName || !apiKey || !apiSecret || !/^\d+$/.test(apiKey)) return;

    const timestamp = Math.floor(Date.now() / 1000);
    const signStr = `public_id=${publicId}&timestamp=${timestamp}${apiSecret}`;
    const signature = crypto.createHash('sha1').update(signStr).digest('hex');

    const form = new FormData();
    form.append('public_id', publicId);
    form.append('timestamp', String(timestamp));
    form.append('api_key', apiKey);
    form.append('signature', signature);

    await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/${resourceType}/destroy`, {
      method: 'POST',
      body: form,
    }).catch(() => { });
  } catch { }
}

const mask = (key) => (key ? `${key.slice(0, 6)}…${key.slice(-4)}` : '');

/* -------------------------------------------------------------- helpers */
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

/** Turn any local asset path (or absolute URL) into a data URI FASHN can read.
 *  FASHN's servers cannot reach localhost, so uploaded files must travel inline. */
async function toDataUri(src) {
  if (!src) throw new Error('missing image');
  if (src.startsWith('data:')) return src;

  // If it's a URL, check if it points to an upload or model on this server, or if filename exists locally
  let rawPath = src;
  if (/^https?:\/\//i.test(src)) {
    try {
      const parsed = new URL(src);
      if (parsed.pathname.startsWith('/uploads/') || parsed.pathname.startsWith('/models/')) {
        rawPath = parsed.pathname;
      }
    } catch { }
  }

  // Handle /api/models/asset?id=... URLs (relative or absolute) so toDataUri resolves the underlying model path
  if (rawPath.includes('/api/models/asset')) {
    try {
      const assetId = new URL(src, 'http://localhost').searchParams.get('id');
      if (assetId) rawPath = `/models/${assetId.replace(/^\/+/, '')}`;
    } catch { }
  }

  const cleanPath = decodeURIComponent(rawPath.split('?')[0]).replace(/^\//, '');
  const basename = path.basename(cleanPath);

  const candidates = [
    path.join(UPLOADS, basename),
    path.join(DATA, 'uploads', basename),
    path.join(ROOT, 'server', 'data', 'uploads', basename),
    path.join(PUBLIC_DIR, cleanPath),
    path.join(PUBLIC_DIR, 'models', cleanPath.replace(/^models\//, '')),
    path.join(ROOT, 'public', cleanPath),
    path.join(ROOT, cleanPath),
  ];

  for (const candidate of candidates) {
    try {
      const buf = await fs.readFile(candidate);
      const ext = path.extname(candidate).toLowerCase();
      const mime = MIME[ext] || 'image/webp';
      return `data:${mime};base64,${buf.toString('base64')}`;
    } catch {
      /* try the next candidate */
    }
  }

  // Check hosted map (Cloudinary / permanent CDN)
  try {
    const hosted = await readHosted();
    const remoteUrl = hosted.uploads?.[basename] || hosted.models?.[basename] || hosted.generated?.[basename];
    if (remoteUrl && typeof remoteUrl === 'string' && /^https?:\/\//i.test(remoteUrl)) {
      const resp = await fetch(remoteUrl, { signal: AbortSignal.timeout(6000) });
      if (resp.ok) {
        const buf = Buffer.from(await resp.arrayBuffer());
        const contentType = resp.headers.get('content-type') || 'image/jpeg';
        return `data:${contentType};base64,${buf.toString('base64')}`;
      }
    }
  } catch { }

  // Check MongoDB user_uploads & studio_models if not found on ephemeral disk
  try {
    const db = await getMongoDb();
    if (db) {
      // 1. Check user_uploads
      const uploadDoc = await db.collection('user_uploads').findOne({
        $or: [
          { id: basename },
          { id: cleanPath },
          { url: `/uploads/${basename}` },
          { url: src },
          { remoteUrl: src },
        ],
      });
      if (uploadDoc?.dataUrl) return uploadDoc.dataUrl;
      if (uploadDoc?.remoteUrl && /^https?:\/\//i.test(uploadDoc.remoteUrl)) {
        try {
          const resp = await fetch(uploadDoc.remoteUrl, { signal: AbortSignal.timeout(6000) });
          if (resp.ok) {
            const buf = Buffer.from(await resp.arrayBuffer());
            const contentType = resp.headers.get('content-type') || 'image/jpeg';
            return `data:${contentType};base64,${buf.toString('base64')}`;
          }
        } catch { }
      }

      // 2. Check studio_models
      const modelId = cleanPath.replace(/^models\//, '');
      const doc = await db.collection('studio_models').findOne({
        $or: [{ id: modelId }, { id: cleanPath }, { url: src }, { remoteUrl: src }],
      });
      if (doc?.dataUrl) return doc.dataUrl;
      if (doc?.remoteUrl && /^https?:\/\//i.test(doc.remoteUrl)) {
        try {
          const resp = await fetch(doc.remoteUrl, { signal: AbortSignal.timeout(6000) });
          if (resp.ok) {
            const buf = Buffer.from(await resp.arrayBuffer());
            const contentType = resp.headers.get('content-type') || 'image/jpeg';
            return `data:${contentType};base64,${buf.toString('base64')}`;
          }
        } catch { }
      }
    }
  } catch { }

  // If it is an external URL not found on disk, fetch inline so Fashn always has the bytes
  if (/^https?:\/\//i.test(src)) {
    try {
      const resp = await fetch(src, { signal: AbortSignal.timeout(6000) });
      if (resp.ok) {
        const buf = Buffer.from(await resp.arrayBuffer());
        const contentType = resp.headers.get('content-type') || 'image/jpeg';
        return `data:${contentType};base64,${buf.toString('base64')}`;
      }
    } catch { }
    return src;
  }

  throw new Error(`Garment asset "${basename}" is no longer available on disk or storage. Please re-upload your garment image.`);
}

let cachedModelCategories = null;
let cachedModelsTime = 0;
let hasSyncedModelsDisk = false;

async function syncStudioModelsToDisk() {
  if (hasSyncedModelsDisk) return;
  hasSyncedModelsDisk = true;
  try {
    const db = await getMongoDb();
    if (!db) return;
    const cursor = db.collection('studio_models').find({ deleted: { $ne: true }, dataUrl: { $exists: true } }).batchSize(10);
    while (await cursor.hasNext()) {
      const m = await cursor.next();
      if (!m || !m.category || !m.id || !m.dataUrl) continue;
      const parts = String(m.id).split('/');
      const fileName = parts.length > 1 ? parts[1] : (m.name || 'model');
      const safeCat = String(m.category).replace(/[^a-zA-Z0-9 _-]/g, '').trim();
      if (!safeCat) continue;
      const isServerlessSync = !!(process.env.VERCEL || process.env.LAMBDA_TASK_ROOT);
      const targetDir = path.join(isServerlessSync ? path.join('/tmp', 'models') : MODELS_DIR, safeCat);
      const targetFile = path.join(targetDir, fileName);
      if (!fsSync.existsSync(targetFile)) {
        const match = /^data:image\/([a-zA-Z0-9+.-]+)(?:;[a-zA-Z0-9=._-]+)*;base64,(.*)$/is.exec(m.dataUrl);
        if (match) {
          await fs.mkdir(targetDir, { recursive: true });
          await fs.writeFile(targetFile, Buffer.from(match[2].replace(/\s+/g, ''), 'base64')).catch(() => {});
        }
      }
    }
  } catch (err) {
    console.warn('[sync] studio_models auto-sync error:', err.message);
  }
}

async function listModels(forceFresh = false) {
  const now = Date.now();
  if (!forceFresh && cachedModelCategories && now - cachedModelsTime < 300_000) {
    return cachedModelCategories;
  }
  const categoriesMap = new Map();
  const deletedSet = new Set();

  // Scan public/models once into a memory Set (avoids blocking fsSync.existsSync per model)
  const diskCategories = new Map();
  const diskModelIds = new Set();
  let dirs = [];
  try {
    dirs = await fs.readdir(MODELS_DIR, { withFileTypes: true });
  } catch {
    dirs = [];
  }
  await Promise.all(
    dirs
      .filter((d) => d.isDirectory())
      .map(async (dir) => {
        const files = (await fs.readdir(path.join(MODELS_DIR, dir.name)).catch(() => []))
          .filter((f) => /\.(webp|png|jpe?g)$/i.test(f));
        diskCategories.set(dir.name, files);
        for (const file of files) diskModelIds.add(`${dir.name}/${file}`);
      })
  );

  // 1. Fetch persistent studio models and deleted markers from MongoDB (projection excludes multi-MB dataUrl)
  try {
    const db = await getMongoDb();
    if (db) {
      const dbModels = await db
        .collection('studio_models')
        .find({}, { projection: { dataUrl: 0 } })
        .toArray();
      for (const m of dbModels) {
        if (m.deleted) {
          deletedSet.add(m.id);
          continue;
        }
        if (!m.name || m.name === 'undefined' || !m.category) continue;
        if (!categoriesMap.has(m.category)) {
          categoriesMap.set(m.category, new Map());
        }
        const parts = String(m.id || '').split('/');
        const fileName = parts.length > 1 ? parts[1] : (m.name || 'model');
        const safeLocalUrl = `/models/${encodeURIComponent(m.category)}/${encodeURIComponent(fileName)}`;
        const fallbackAssetUrl = `/api/models/asset?id=${encodeURIComponent(m.id)}`;
        const validB2 = m.b2Url && /^https?:\/\//i.test(m.b2Url) ? m.b2Url : null;
        const validRemote = m.remoteUrl && /^https?:\/\//i.test(m.remoteUrl) ? m.remoteUrl : null;
        const validUrl = m.url && /^https?:\/\//i.test(m.url) ? m.url : null;
        const isUploadedAtRuntime = Number(m.createdAt || 0) > 0;
        const onLocalDisk = diskModelIds.has(`${m.category}/${fileName}`);
        const resolvedUrl =
          validB2 ||
          validRemote ||
          (onLocalDisk ? safeLocalUrl : null) ||
          (validUrl && (!isUploadedAtRuntime || !validUrl.startsWith('/models/')) ? validUrl : null) ||
          (isUploadedAtRuntime ? fallbackAssetUrl : safeLocalUrl);

        categoriesMap.get(m.category).set(m.id, {
          id: m.id,
          name: m.name || fileName.replace(/\.[^.]+$/, ''),
          url: resolvedUrl,
          ...(validB2 ? { b2Url: validB2 } : {}),
          season: m.season || '',
          category: m.category,
          createdAt: m.createdAt || 0,
        });
      }
    }
  } catch (err) {
    console.warn('[models] MongoDB studio_models read error:', err.message);
  }

  // 2. Merge local disk models from public/models (built-in repository models)
  for (const [catName, files] of diskCategories.entries()) {
    if (!categoriesMap.has(catName)) {
      categoriesMap.set(catName, new Map());
    }
    const catItems = categoriesMap.get(catName);

    for (const file of files) {
      const modelId = `${catName}/${file}`;
      if (deletedSet.has(modelId)) continue;

      if (!catItems.has(modelId)) {
        catItems.set(modelId, {
          id: modelId,
          name: file.replace(/\.[^.]+$/, ''),
          url: `/models/${encodeURIComponent(catName)}/${encodeURIComponent(file)}`,
          season: '',
          category: catName,
          createdAt: 0,
        });
      }
    }
  }

  // 3. Merge remote hosted CDN URLs
  try {
    const hosted = await readHosted();
    if (hosted?.models) {
      for (const catItems of categoriesMap.values()) {
        for (const item of catItems.values()) {
          if (item.b2Url) continue; // Storage 2 (B2 CDN) takes priority over legacy hosted URLs
          const remote = hosted.models[item.id];
          if (remote && !remote.includes('ibb.co') && !remote.includes('imgbb')) {
            item.url = remote;
          }
        }
      }
    }
  } catch { }

  // 4. Format into category array with stable sorting & category-level season propagation
  const out = [];
  for (const [category, itemsMap] of categoriesMap.entries()) {
    const rawItems = Array.from(itemsMap.values()).filter((it) => !deletedSet.has(it.id));
    const catDefaultSeason = rawItems.find((i) => i.season && String(i.season).trim())?.season || '';
    const items = rawItems
      .map((i) => (!i.season && catDefaultSeason ? { ...i, season: catDefaultSeason } : i))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0) || a.name.localeCompare(b.name));
    if (items.length > 0) {
      out.push({ category, season: catDefaultSeason, items });
    }
  }
  const state = await readState().catch(() => ({}));
  const orderList = Array.isArray(state?.categoryOrder) ? state.categoryOrder : [];
  const orderMap = new Map(orderList.map((cat, idx) => [String(cat).toLowerCase(), idx]));
  out.sort((a, b) => {
    const idxA = orderMap.get(String(a.category).toLowerCase());
    const idxB = orderMap.get(String(b.category).toLowerCase());
    if (idxA !== undefined && idxB !== undefined) return idxA - idxB;
    if (idxA !== undefined) return -1;
    if (idxB !== undefined) return 1;
    return String(a.category).localeCompare(String(b.category));
  });
  cachedModelCategories = out;
  cachedModelsTime = now;
  return out;
}

/* ------------------------------------------------------------- app boot */
const app = express();

/* Enable Gzip / Brotli response compression to minimize bandwidth usage */
app.use(compression());

/* Allow POST /api/.../delete as a proxy-safe alias for DELETE /api/... */
app.use('/api', (req, _res, next) => {
  if (req.method === 'POST' && req.path.endsWith('/delete') && req.path !== '/admin/models/delete') {
    req.method = 'DELETE';
    req.url = req.url.replace(/\/delete(\?.*)?$/, '$1');
  }
  next();
});

/* Enable Cross-Origin Resource Sharing (CORS) for allowed web origins */
const ALLOWED_CORS_ORIGINS = new Set([
  'http://localhost:5173',
  'http://localhost:8787',
  'https://shivnaresh.vercel.app',
  'https://shivnaresh-9o5q.onrender.com',
  'https://pixeljadu.live',
  'https://www.pixeljadu.live',
  ...(process.env.FRONTEND_URL ? [process.env.FRONTEND_URL.replace(/\/+$/, '')] : []),
]);
const VERCEL_ORIGIN_RE = /^https:\/\/[a-z0-9-]+\.vercel\.app$/;

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && (ALLOWED_CORS_ORIGINS.has(origin) || VERCEL_ORIGIN_RE.test(origin))) {
    res.header('Access-Control-Allow-Origin', origin);
    res.header('Vary', 'Origin');
  }
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, Accept');
  res.header('Access-Control-Allow-Credentials', 'true');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  // Some proxies/browsers block PUT in CORS preflight; accept POST on admin/order update routes
  if (req.method === 'POST' && /^\/api\/(admin\/(settings|plans|developer-profile|users\/[^/]+)|upi-gateway\/(admin\/settings|orders\/[^/]+))\/?$/.test(req.path)) {
    req.method = 'PUT';
  }
  next();
});

// Fast keep-alive health endpoint registered before body parsers, static, and auth (zero DB/disk calls)
app.get(['/api/health', '/health', '/api/ping'], (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true,
    status: 'online',
    uptime: Math.round(process.uptime()),
    memoryMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    timestamp: Date.now(),
    service: 'shivnaresh-augmented-studio',
  });
});

// 490 MB RSS memory guard: reject heavy write/AI requests cleanly before Render 512 MB OOM kill
const MAX_RSS_BYTES = 490 * 1024 * 1024;
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    return next();
  }
  const rss = process.memoryUsage().rss;
  if (rss >= MAX_RSS_BYTES) {
    if (typeof global.gc === 'function') {
      try { global.gc(); } catch {}
    }
    const postGcRss = process.memoryUsage().rss;
    if (postGcRss >= MAX_RSS_BYTES) {
      const mb = Math.round(postGcRss / (1024 * 1024));
      console.warn(`[memory-guard] Rejected ${req.method} ${req.originalUrl} — RSS ${mb} MB >= 490 MB`);
      return res.status(503).json({
        error: 'memory_limit_guard',
        message: `Server memory guard active (${mb} MB / 490 MB). Please retry in a few seconds.`,
      });
    }
  }
  next();
});

app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));
/* Handle client JSON parse / payload size errors gracefully without dropping socket connection */
app.use((err, req, res, next) => {
  if (err && (err.type === 'entity.too.large' || err.status === 413)) {
    return res.status(413).json({ error: 'payload_too_large', message: 'Uploaded images are too large. Please compress or resize before generating.' });
  }
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ error: 'invalid_json', message: 'Malformed JSON payload' });
  }
  next(err);
});
app.use('/uploads', express.static(UPLOADS, { maxAge: '1d' }));
app.use('/uploads', async (req, res, next) => {
  try {
    const filename = path.basename(decodeURIComponent(req.path));
    const candidate1 = path.join(UPLOADS, filename);
    if (fsSync.existsSync(candidate1) && fsSync.statSync(candidate1).isFile()) {
      return res.sendFile(candidate1, { maxAge: '7d' });
    }
    const candidate2 = path.join(DATA, 'uploads', filename);
    if (fsSync.existsSync(candidate2) && fsSync.statSync(candidate2).isFile()) {
      return res.sendFile(candidate2, { maxAge: '7d' });
    }
    const candidate3 = path.join(ROOT, 'server', 'data', 'uploads', filename);
    if (fsSync.existsSync(candidate3) && fsSync.statSync(candidate3).isFile()) {
      return res.sendFile(candidate3, { maxAge: '7d' });
    }
    // Helper: proxy external URL server-side (and auto-migrate ibb.co to Cloudinary) instead of 302 redirecting browser to blocked hosts
    const serveOrMigrateRemoteUrl = async (targetRemoteUrl) => {
      if (!targetRemoteUrl || typeof targetRemoteUrl !== 'string' || !/^https?:\/\//i.test(targetRemoteUrl)) return false;
      if (!targetRemoteUrl.includes('ibb.co') && !targetRemoteUrl.includes('imgbb.com')) {
        res.redirect(302, targetRemoteUrl);
        return true;
      }
      try {
        const upRes = await fetch(targetRemoteUrl, {
          headers: { 'Referer': 'https://ibb.co/', 'User-Agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(8000),
        });
        if (!upRes.ok) return false;
        const cType = upRes.headers.get('content-type') || 'image/jpeg';
        if (cType.includes('text/html')) return false;
        const buf = Buffer.from(await upRes.arrayBuffer());
        if (buf.byteLength <= 20000) return false; // skip tiny imgbb "image deleted" placeholder

        // Best-effort permanent migration to Cloudinary so future loads bypass imgbb completely
        void (async () => {
          try {
            const b64 = `data:${cType};base64,${buf.toString('base64')}`;
            const cdn = await uploadToCloudinary(b64, 'migrated', filename.replace(/\.[^.]+$/, ''));
            if (cdn?.secure_url && cdn.secure_url.includes('res.cloudinary.com')) {
              const db = await getMongoDb();
              if (db) {
                await db.collection('user_uploads').updateOne(
                  { $or: [{ id: filename }, { url: `/uploads/${filename}` }] },
                  { $set: { remoteUrl: cdn.secure_url } }
                ).catch(() => {});
              }
            }
          } catch {}
        })();

        res.set('Content-Type', cType);
        res.set('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');
        res.set('Vercel-CDN-Cache-Control', 'public, s-maxage=31536000, stale-while-revalidate=86400');
        res.send(buf);
        return true;
      } catch {
        return false;
      }
    };

    // Fallback: Check MongoDB user_uploads / admin_delivery_files FIRST (dataUrl or Cloudinary), then hosted.json
    try {
      const db = await getMongoDb();
      if (db) {
        let doc = await db.collection('user_uploads').findOne({
          $or: [{ id: filename }, { url: `/uploads/${filename}` }]
        });
        if (!doc || (!doc.dataUrl && !/^https?:\/\//i.test(doc.remoteUrl || doc.url || ''))) {
          const deliveryDoc = await db.collection('admin_delivery_files').findOne({
            $or: [{ id: filename }, { url: `/uploads/${filename}` }]
          });
          if (deliveryDoc) doc = deliveryDoc;
        }
        if (doc?.dataUrl) {
          const m = /^data:(image\/[a-z0-9+.-]+);base64,(.+)$/i.exec(doc.dataUrl);
          if (m) {
            const buf = Buffer.from(m[2], 'base64');
            res.set('Content-Type', m[1]);
            res.set('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');
            res.set('Vercel-CDN-Cache-Control', 'public, s-maxage=31536000, stale-while-revalidate=86400');
            return res.send(buf);
          }
        }
        const docUrl = [doc?.remoteUrl, doc?.url].find((u) => typeof u === 'string' && /^https?:\/\//i.test(u));
        if (docUrl && await serveOrMigrateRemoteUrl(docUrl)) return;
      }
    } catch { }

    const hosted = await readHosted();
    const remoteUrl = hosted.uploads?.[filename] || hosted.models?.[filename];
    if (remoteUrl && await serveOrMigrateRemoteUrl(remoteUrl)) return;
  } catch { }
  if (req.path && /\.(png|jpe?g|webp|svg)$/i.test(req.path)) {
    return res.status(404).json({ error: 'asset_not_found', path: req.path });
  }
  next();
});

app.use('/generated', express.static(GENERATED, { maxAge: '1d' }));
app.use('/generated', async (req, res, next) => {
  try {
    const filename = path.basename(decodeURIComponent(req.path));
    const candidate1 = path.join(GENERATED, filename);
    if (fsSync.existsSync(candidate1) && fsSync.statSync(candidate1).isFile()) {
      if (fsSync.statSync(candidate1).size > 20000) {
        return res.sendFile(candidate1, { maxAge: '7d' });
      } else {
        try { fsSync.unlinkSync(candidate1); } catch { }
      }
    }
    const candidate2 = path.join(DATA, 'generated', filename);
    if (fsSync.existsSync(candidate2) && fsSync.statSync(candidate2).isFile()) {
      if (fsSync.statSync(candidate2).size > 20000) {
        return res.sendFile(candidate2, { maxAge: '7d' });
      } else {
        try { fsSync.unlinkSync(candidate2); } catch { }
      }
    }

    // Fallback 1: Lookup MongoDB generations collection
    const jobId = filename.replace(/-\d+\.[^.]+$/, '');
    try {
      const db = await getMongoDb();
      if (db) {
        const gen = await db.collection('generations').findOne({
          $or: [
            { id: jobId },
            { id: { $regex: `^${jobId}`, $options: 'i' } },
            { id: filename },
            { url: `/generated/${filename}` },
            { url: { $regex: filename, $options: 'i' } },
            { outputUrl: `/generated/${filename}` },
            { outputUrl: { $regex: filename, $options: 'i' } }
          ]
        });
        if (gen?.dataUrl && typeof gen.dataUrl === 'string' && gen.dataUrl.startsWith('data:image/')) {
          const m = /^data:(image\/[^;]+);base64,(.+)$/i.exec(gen.dataUrl);
          if (m) {
            const buf = Buffer.from(m[2], 'base64');
            try { await fs.writeFile(candidate1, buf); } catch { }
            res.set('Content-Type', m[1]);
            res.set('Cache-Control', 'public, max-age=86400');
            return res.send(buf);
          }
        }
        // Also check user_uploads in case a Manual Upload was referenced under /generated/
        const uploadFallback = await db.collection('user_uploads').findOne({
          $or: [{ id: filename }, { id: jobId }, { url: `/uploads/${filename}` }, { url: `/generated/${filename}` }]
        });
        if (uploadFallback?.dataUrl && typeof uploadFallback.dataUrl === 'string' && uploadFallback.dataUrl.startsWith('data:image/')) {
          const m = /^data:(image\/[^;]+);base64,(.+)$/i.exec(uploadFallback.dataUrl);
          if (m) {
            const buf = Buffer.from(m[2], 'base64');
            res.set('Content-Type', m[1]);
            res.set('Cache-Control', 'public, max-age=86400');
            return res.send(buf);
          }
        }
        let remoteUrl = (gen?.remoteUrl && gen.remoteUrl.startsWith('http') && !gen.remoteUrl.includes('ibb.co')) ? gen.remoteUrl : null;
        if (!remoteUrl && gen?.highResUrl && gen.highResUrl.startsWith('http') && !gen.highResUrl.includes('ibb.co')) {
          remoteUrl = gen.highResUrl;
        }

        // Live upstream recovery if remoteUrl was omitted before disk wiped
        if (!remoteUrl) {
          try {
            const state = await readState();
            const apiKey = state.apiKey || process.env.FASHN_API_KEY;
            const lookupId = gen?.id || jobId;
            if (apiKey && lookupId && lookupId.length > 5) {
              const fashnRes = await fetch(`${FASHN}/status/${lookupId}`, {
                headers: { Authorization: `Bearer ${apiKey}` },
                signal: AbortSignal.timeout(4500),
              });
              if (fashnRes.ok) {
                const fashnData = await fashnRes.json().catch(() => ({}));
                if (fashnData.status === 'completed' && Array.isArray(fashnData.output) && fashnData.output[0]) {
                  remoteUrl = fashnData.output[0];
                  if (gen?.id) {
                    await db.collection('generations').updateOne(
                      { id: gen.id },
                      { $set: { remoteUrl, highResUrl: remoteUrl } }
                    ).catch(() => { });
                  }
                }
              }
            }
          } catch { }
        }

        if (!remoteUrl && gen) {
          const fallbackCand = [gen.remoteUrl, gen.highResUrl, gen.url].find((u) => u && typeof u === 'string' && u.startsWith('http'));
          if (fallbackCand) remoteUrl = fallbackCand;
        }

        if (remoteUrl && typeof remoteUrl === 'string' && remoteUrl.startsWith('http')) {
          const upstream = await fetch(remoteUrl, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            },
            signal: AbortSignal.timeout(4500),
          });
          if (upstream.ok) {
            const buf = Buffer.from(await upstream.arrayBuffer());
            if (remoteUrl.includes('ibb.co') && buf.byteLength <= 20000) {
              // Dead placeholder image, do not serve
            } else {
              const contentType = upstream.headers.get('content-type') || 'image/png';
              try { await fs.writeFile(candidate1, buf); } catch { }
              res.set('Content-Type', contentType);
              res.set('Cache-Control', 'public, max-age=86400');
              return res.send(buf);
            }
          }
        }
      }
    } catch { }

    // Fallback 2: Direct Fashn status check by jobId if missing from DB
    try {
      const state = await readState();
      const apiKey = state.apiKey || process.env.FASHN_API_KEY;
      if (apiKey && jobId && jobId.length > 8) {
        const fashnRes = await fetch(`${FASHN}/status/${jobId}`, {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(4500),
        });
        if (fashnRes.ok) {
          const fashnData = await fashnRes.json().catch(() => ({}));
          if (fashnData.status === 'completed' && Array.isArray(fashnData.output) && fashnData.output[0]) {
            const upstream = await fetch(fashnData.output[0], {
              signal: AbortSignal.timeout(4500),
            });
            if (upstream.ok) {
              const contentType = upstream.headers.get('content-type') || 'image/png';
              const buf = Buffer.from(await upstream.arrayBuffer());
              try { await fs.writeFile(candidate1, buf); } catch { }
              res.set('Content-Type', contentType);
              res.set('Cache-Control', 'public, max-age=86400');
              return res.send(buf);
            }
          }
        }
      }
    } catch { }

    // Fallback 3: Check hosted.json
    try {
      const hosted = await readHosted();
      const remoteUrl = hosted.generated?.[filename];
      if (remoteUrl && typeof remoteUrl === 'string' && !remoteUrl.includes('ibb.co')) {
        return res.redirect(302, remoteUrl);
      }
    } catch { }
  } catch { }
  if (req.path && /\.(png|jpe?g|webp|svg)$/i.test(req.path)) {
    return res.status(404).json({ error: 'asset_not_found', path: req.path });
  }
  next();
});
app.use('/models', express.static(MODELS_DIR, { maxAge: '7d' }));
app.use('/models', express.static(path.join(ROOT, 'dist', 'models'), { maxAge: '7d' }));
app.use('/models', async (req, res, next) => {
  try {
    const decodedPath = decodeURIComponent(req.path.replace(/^\//, ''));
    const candidate1 = path.join(MODELS_DIR, decodedPath);
    if (fsSync.existsSync(candidate1) && fsSync.statSync(candidate1).isFile()) {
      return res.sendFile(candidate1, { maxAge: '30d' });
    }
    const candidate2 = path.join(ROOT, 'dist', 'models', decodedPath);
    if (fsSync.existsSync(candidate2) && fsSync.statSync(candidate2).isFile()) {
      return res.sendFile(candidate2, { maxAge: '30d' });
    }
    const candidate3 = path.join(PUBLIC_DIR, 'models', decodedPath);
    if (fsSync.existsSync(candidate3) && fsSync.statSync(candidate3).isFile()) {
      return res.sendFile(candidate3, { maxAge: '30d' });
    }

    // Fallback: check MongoDB studio_models if ephemeral disk lost the file
    try {
      const db = await getMongoDb();
      if (db) {
        const doc = await db.collection('studio_models').findOne({
          $or: [{ id: decodedPath }, { id: req.path.replace(/^\//, '') }]
        });
        if (doc?.dataUrl) {
          const match = /^data:image\/([a-zA-Z0-9+.-]+)(?:;[a-zA-Z0-9=._-]+)*;base64,(.*)$/is.exec(doc.dataUrl);
          if (match) {
            const rawExt = match[1].toLowerCase().replace(/svg\+xml/, 'svg');
            const ext = rawExt === 'jpg' ? 'jpeg' : rawExt;
            const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
            // Cache on disk so subsequent requests serve directly
            fs.mkdir(path.dirname(candidate1), { recursive: true }).then(() => fs.writeFile(candidate1, buf)).catch(() => {});
            res.setHeader('Content-Type', `image/${ext}`);
            res.setHeader('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');
            res.setHeader('Vercel-CDN-Cache-Control', 'public, s-maxage=31536000, stale-while-revalidate=86400');
            return res.send(buf);
          }
        }
      }
    } catch { }
  } catch { }
  if (req.path && /\.(png|jpe?g|webp|svg)$/i.test(req.path)) {
    return res.status(404).json({ error: 'asset_not_found', path: req.path });
  }
  next();
});

app.use('/hosted', express.static(path.join(PUBLIC_DIR, 'hosted'), { maxAge: '7d' }));
app.use('/hosted', express.static(path.join(ROOT, 'public', 'hosted'), { maxAge: '7d' }));
app.use('/hosted', async (req, res, next) => {
  try {
    const rawPath = decodeURIComponent(req.path);
    const parts = rawPath.split('/').filter(Boolean);
    const filename = parts.length > 0 ? parts[parts.length - 1] : '';
    const subfolder = parts.length > 1 ? parts[0] : 'sets';
    const candidate1 = path.join(PUBLIC_DIR, 'hosted', subfolder, filename);
    if (fsSync.existsSync(candidate1) && fsSync.statSync(candidate1).isFile()) {
      return res.sendFile(candidate1);
    }
    const candidate2 = path.join(ROOT, 'public', 'hosted', subfolder, filename);
    if (fsSync.existsSync(candidate2) && fsSync.statSync(candidate2).isFile()) {
      return res.sendFile(candidate2);
    }

    // Fallback: lookup persistent MongoDB hosted_assets (then generations/user_uploads dataUrl)
    try {
      const db = await getMongoDb();
      if (db && filename) {
        const safeFileRe = filename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const pathCandidates = [`/hosted/${subfolder}/${filename}`, `/hosted/${filename}`];
        let doc = await db.collection('hosted_assets').findOne({
          $or: [
            { id: filename },
            { url: { $in: pathCandidates } },
            { url: { $regex: `${safeFileRe}$`, $options: 'i' } },
          ],
        });
        if (!doc?.dataUrl) {
          doc = await db.collection('generations').findOne({
            dataUrl: { $regex: '^data:image/' },
            $or: [
              { url: { $in: pathCandidates } },
              { highResUrl: { $in: pathCandidates } },
              { remoteUrl: { $in: pathCandidates } },
              { outputUrl: { $in: pathCandidates } },
            ],
          });
        }
        if (!doc?.dataUrl) {
          doc = await db.collection('user_uploads').findOne({
            dataUrl: { $regex: '^data:image/' },
            $or: [{ id: filename }, { url: { $in: pathCandidates } }],
          });
        }
        if (doc && doc.dataUrl) {
          const m = /^data:(image\/[a-z0-9+.-]+);base64,(.+)$/i.exec(doc.dataUrl);
          if (m) {
            const buf = Buffer.from(m[2], 'base64');
            // Write to local disk cache for instant 0ms hits on subsequent requests
            try {
              const targetDir = path.join(PUBLIC_DIR, 'hosted', subfolder);
              await fs.mkdir(targetDir, { recursive: true });
              await fs.writeFile(path.join(targetDir, filename), buf);
            } catch {}
            res.set('Content-Type', m[1]);
            res.set('Cache-Control', 'public, max-age=604800, immutable');
            return res.send(buf);
          }
        }
      }
    } catch { }
  } catch { }
  if (req.path && /\.(png|jpe?g|webp|svg)$/i.test(req.path)) {
    return res.status(404).json({ error: 'asset_not_found', path: req.path });
  }
  next();
});
app.use('/guidelines', express.static(path.join(PUBLIC_DIR, 'guidelines'), { maxAge: '7d' }));
app.use('/guidelines', express.static(path.join(ROOT, 'public', 'guidelines'), { maxAge: '7d' }));

const patchState = async (patch) => {
  const cleanPatch = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (k === '_id' || v === undefined) continue;
    cleanPatch[k] = v;
  }
  const current = cachedAppState || (await readState());
  const next = { ...current, ...cleanPatch };
  delete next._id;
  if (Object.keys(cleanPatch).length > 0) {
    try {
      const db = await getMongoDb();
      if (db) {
        // Atomic partial update: never overwrite unrelated secrets from a stale readState()
        await db.collection('app_state').updateOne(
          { _id: 'global_state' },
          { $set: cleanPatch },
          { upsert: true }
        );
      }
    } catch (err) {
      console.warn('[state] MongoDB patchState warning:', err.message);
    }
  }
  if (hasLoadedDbState || (!process.env.MONGODB_URI && !next.mongoUri)) {
    cachedAppState = next;
    cachedStateTime = Date.now();
  }
  await writeJson(STATE_FILE, next).catch(() => {});
  return next;
};
const updateState = patchState;

// Seed MongoDB Atlas app_state if not yet present
(async () => {
  try {
    const db = await getMongoDb();
    if (db) {
      const existing = await db.collection('app_state').findOne({ _id: 'global_state' });
      if (!existing) {
        const initial = await readState();
        await db.collection('app_state').updateOne(
          { _id: 'global_state' },
          { $set: initial },
          { upsert: true }
        );
        console.log('[state] Seeded initial state to MongoDB Atlas app_state');
      }
    }
  } catch (e) {
    console.warn('[state] Could not seed MongoDB Atlas state:', e.message);
  }
})();

const auth = createAuth({ dataDir: DATA, getState: readState, patchState, getMongoDb, env: process.env });
/* resolve the session before any route — including the auth router itself */
app.use(auth.attachUser);
app.use('/api/auth', auth.router);

/* UPI Payment Gateway & Bank Transfer Engine (compatible with mynkdev-21/upi-gateway) */
const upiGateway = createUpiGateway({
  dataDir: DATA,
  getState: readState,
  patchState,
  auth,
  recordProblem: recordSystemProblem,
});
app.use('/api/upi-gateway', upiGateway.router);
app.use('/api/v1', upiGateway.router);

/* ------------------------------------------------------------- image proxy & catalog direct download */
const isBlockedSsrfHost = (hostname) => {
  const host = String(hostname || '').toLowerCase();
  return (
    !host ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]' ||
    host.includes('::ffff:') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^\d+$/.test(host) ||
    /^0x[0-9a-f]+$/i.test(host) ||
    host.endsWith('.internal') ||
    host.endsWith('.local')
  );
};

app.get('/api/proxy-image', async (req, res) => {
  const imageUrl = req.query.url;
  if (!imageUrl || typeof imageUrl !== 'string') {
    return res.status(400).json({ error: 'Missing image url' });
  }

  try {
    if (imageUrl.startsWith('/')) {
      const cleanPath = imageUrl.replace(/^\/+/, '');
      // SECURITY: Never expose server/data/* (users.json, state.json, logs) — only public image files!
      if (!/\.(png|jpe?g|webp|gif|avif)$/i.test(cleanPath)) {
        return res.status(403).json({ error: 'Only image assets may be proxied' });
      }
      const allowedBase = path.resolve(PUBLIC_DIR);
      const localFile = path.resolve(PUBLIC_DIR, cleanPath);
      if (!localFile.startsWith(allowedBase + path.sep)) {
        return res.status(403).json({ error: 'Forbidden path' });
      }
      if (fsSync.existsSync(localFile) && fsSync.statSync(localFile).isFile()) {
        const buffer = await fs.readFile(localFile);
        const contentType = localFile.endsWith('.jpg') || localFile.endsWith('.jpeg') ? 'image/jpeg' : localFile.endsWith('.webp') ? 'image/webp' : 'image/png';
        res.set('Access-Control-Allow-Origin', '*');
        res.set('Content-Type', contentType);
        res.set('Cache-Control', 'public, max-age=86400');
        return res.send(buffer);
      }
    }

    const parsed = new URL(imageUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return res.status(400).json({ error: 'Invalid URL protocol' });
    }

    const isBlockedHost = isBlockedSsrfHost(parsed.hostname);
    if (isBlockedHost) {
      return res.status(403).json({ error: 'Private network addresses are forbidden' });
    }

    // 1. Instant Cache Hit Check (<1ms) from persistent local proxy cache
    const hash = crypto.createHash('md5').update(imageUrl).digest('hex');
    try {
      if (fsSync.existsSync(PROXY_CACHE_DIR)) {
        const files = fsSync.readdirSync(PROXY_CACHE_DIR);
        const match = files.find((f) => f.startsWith(hash));
        if (match) {
          const hitPath = path.join(PROXY_CACHE_DIR, match);
          const ext = path.extname(hitPath).toLowerCase();
          const ct = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
          res.set('Access-Control-Allow-Origin', '*');
          res.set('Content-Type', ct);
          res.set('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');
          res.set('Vercel-CDN-Cache-Control', 'public, s-maxage=31536000, stale-while-revalidate=86400');
          return res.sendFile(hitPath);
        }
      }
    } catch { }

    const upstream = await fetch(imageUrl, {
      redirect: 'manual',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        'Referer': 'https://ibb.co/',
      },
      signal: AbortSignal.timeout(20000),
    });

    if (!upstream.ok) {
      return res.status(upstream.status).json({ error: `Upstream error HTTP ${upstream.status}` });
    }

    const contentType = upstream.headers.get('content-type') || 'image/jpeg';
    const buffer = Buffer.from(await upstream.arrayBuffer());
    if (imageUrl.includes('ibb.co') && buffer.byteLength <= 20000) {
      return res.status(404).json({ error: 'Upstream image expired or deleted on imgbb' });
    }

    // Write to persistent disk cache for 0ms future reads
    const ext = contentType.includes('png') ? '.png' : contentType.includes('webp') ? '.webp' : '.jpg';
    void fs.writeFile(path.join(PROXY_CACHE_DIR, `${hash}${ext}`), buffer).catch(() => { });

    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.set('Content-Type', contentType);
    res.set('Cache-Control', 'public, max-age=86400, s-maxage=86400');
    return res.send(buffer);
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      return res.status(504).json({ error: 'Upstream image request timed out' });
    }
    return res.status(500).json({ error: 'Failed to proxy image: ' + err.message });
  }
});

app.get('/api/download-proxy', async (req, res) => {
  const imageUrl = req.query.url;
  const filename = req.query.filename || 'catalog-render.png';
  if (!imageUrl || typeof imageUrl !== 'string') {
    return res.status(400).json({ error: 'Missing image url' });
  }

  try {
    let buffer;
    let contentType = 'image/png';

    if (imageUrl.startsWith('/')) {
      const cleanPath = imageUrl.replace(/^\/+/, '');
      const localFile = path.join(DATA, cleanPath);
      if (fsSync.existsSync(localFile) && fsSync.statSync(localFile).isFile()) {
        buffer = await fs.readFile(localFile);
        contentType = localFile.endsWith('.jpg') || localFile.endsWith('.jpeg') ? 'image/jpeg' : 'image/png';
      } else {
        const id = path.basename(cleanPath).replace(/-\d+\.[^.]+$/, '');
        const filename = path.basename(cleanPath);
        const db = await getMongoDb();
        if (db) {
          const gen = await db.collection('generations').findOne({
            $or: [
              { id },
              { id: { $regex: `^${id}`, $options: 'i' } },
              { id: filename },
              { url: imageUrl },
              { url: { $regex: filename, $options: 'i' } },
              { outputUrl: imageUrl },
              { outputUrl: { $regex: filename, $options: 'i' } }
            ]
          });
          let targetUrl = (gen?.remoteUrl && gen.remoteUrl.startsWith('http')) ? gen.remoteUrl : null;
          if (!targetUrl && gen?.highResUrl && gen.highResUrl.startsWith('http')) {
            targetUrl = gen.highResUrl;
          }
          if (!targetUrl) {
            try {
              const state = await readState();
              const apiKey = state.apiKey || process.env.FASHN_API_KEY;
              const lookupId = gen?.id || id;
              if (apiKey && lookupId && lookupId.length > 5) {
                const fashnRes = await fetch(`${FASHN}/status/${lookupId}`, {
                  headers: { Authorization: `Bearer ${apiKey}` },
                });
                if (fashnRes.ok) {
                  const fashnData = await fashnRes.json().catch(() => ({}));
                  if (fashnData.status === 'completed' && Array.isArray(fashnData.output) && fashnData.output[0]) {
                    targetUrl = fashnData.output[0];
                    if (gen?.id) {
                      await db.collection('generations').updateOne(
                        { id: gen.id },
                        { $set: { remoteUrl: targetUrl, highResUrl: targetUrl } }
                      ).catch(() => { });
                    }
                  }
                }
              }
            } catch { }
          }
          if (targetUrl && typeof targetUrl === 'string' && targetUrl.startsWith('http')) {
            const upstream = await fetch(targetUrl);
            if (upstream.ok) {
              buffer = Buffer.from(await upstream.arrayBuffer());
              contentType = upstream.headers.get('content-type') || 'image/png';
            }
          }
        }
        if (!buffer) {
          try {
            const state = await readState();
            const apiKey = state.apiKey || process.env.FASHN_API_KEY;
            if (apiKey && id && id.length > 8) {
              const fashnRes = await fetch(`${FASHN}/status/${id}`, {
                headers: { Authorization: `Bearer ${apiKey}` },
              });
              if (fashnRes.ok) {
                const fashnData = await fashnRes.json().catch(() => ({}));
                if (fashnData.status === 'completed' && Array.isArray(fashnData.output) && fashnData.output[0]) {
                  const upstream = await fetch(fashnData.output[0]);
                  if (upstream.ok) {
                    buffer = Buffer.from(await upstream.arrayBuffer());
                    contentType = upstream.headers.get('content-type') || 'image/png';
                  }
                }
              }
            }
          } catch { }
        }
        if (!buffer) {
          try {
            const hosted = await readHosted();
            const remoteUrl = hosted.generated?.[filename] || hosted.uploads?.[filename];
            if (remoteUrl && typeof remoteUrl === 'string' && remoteUrl.startsWith('http')) {
              const upstream = await fetch(remoteUrl);
              if (upstream.ok) {
                buffer = Buffer.from(await upstream.arrayBuffer());
                contentType = upstream.headers.get('content-type') || 'image/png';
              }
            }
          } catch { }
        }
      }
      if (!buffer) {
        return res.status(404).json({ error: 'Image file not found on server' });
      }
    } else {
      const parsed = new URL(imageUrl);
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        return res.status(400).json({ error: 'Invalid URL protocol' });
      }

      const host = parsed.hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host === '::1' ||
        host.startsWith('10.') ||
        host.startsWith('192.168.') ||
        host.startsWith('172.16.') ||
        host.startsWith('169.254.')
      ) {
        return res.status(403).json({ error: 'Private network addresses are forbidden' });
      }

      const upstream = await fetch(imageUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
      });

      if (!upstream.ok) {
        return res.status(upstream.status).json({ error: `Upstream error HTTP ${upstream.status}` });
      }

      contentType = upstream.headers.get('content-type') || 'image/png';
      buffer = Buffer.from(await upstream.arrayBuffer());
      if (imageUrl.includes('ibb.co') && buffer.byteLength <= 20000) {
        return res.status(404).json({ error: 'Upstream image expired or deleted on imgbb' });
      }
    }

    res.set('Access-Control-Allow-Origin', '*');
    res.set('Content-Disposition', `attachment; filename="${String(filename).replace(/["\r\n]/g, '')}"`);
    res.set('Content-Type', contentType);
    return res.send(buffer);
  } catch (err) {
    return res.status(500).json({ error: 'Failed to download image: ' + err.message });
  }
});

/* what the customer-facing studio is allowed to know */
const DEFAULT_HEADER_LINKS = {
  home: true,
  design: true,
  removeLogo: true,
  pricing: true,
  about: true,
  contact: true,
  terms: true,
  startDesign: true,
};

const normalizeHeaderLinks = (raw) => {
  const out = { ...DEFAULT_HEADER_LINKS };
  if (raw && typeof raw === 'object') {
    for (const k of Object.keys(DEFAULT_HEADER_LINKS)) {
      if (k in raw) out[k] = Boolean(raw[k]);
    }
  }
  return out;
};

const DEFAULT_FEATURE_CONTROLS = {
  mySetTabs: {
    generated: true,
    edited: true,
    ready: true,
    sets: true,
    tempUploads: true,
    bin: true,
  },
  features: {
    hdLogo: true,
    eraser: true,
    aiDesc: true,
    crop: true,
    dropLink: true,
    colorSwap: true,
    angleMemory: true,
    liveHelp: true,
  },
};

const normalizeFeatureControls = (raw, fallback = DEFAULT_FEATURE_CONTROLS) => {
  const baseTabs = { ...DEFAULT_FEATURE_CONTROLS.mySetTabs, ...(fallback?.mySetTabs || {}) };
  const baseFeatures = { ...DEFAULT_FEATURE_CONTROLS.features, ...(fallback?.features || {}) };
  if (raw && typeof raw === 'object') {
    if (raw.mySetTabs && typeof raw.mySetTabs === 'object') {
      for (const k of Object.keys(DEFAULT_FEATURE_CONTROLS.mySetTabs)) {
        if (k in raw.mySetTabs) baseTabs[k] = Boolean(raw.mySetTabs[k]);
      }
    }
    if (raw.features && typeof raw.features === 'object') {
      for (const k of Object.keys(DEFAULT_FEATURE_CONTROLS.features)) {
        if (k in raw.features) baseFeatures[k] = Boolean(raw.features[k]);
      }
    }
  }
  return { mySetTabs: baseTabs, features: baseFeatures };
};

app.get('/api/studio', async (_req, res) => {
  const s = await readState();
  res.json({
    ready: Boolean(s.apiKey),
    defaultPrompt: s.defaultPrompt,
    defaultModel: s.defaultModel,
    resolution: s.resolution,
    generationMode: s.generationMode,
    defaultMode: s.defaultMode,
    headerLinks: normalizeHeaderLinks(s.headerLinks),
    featureControls: normalizeFeatureControls(s.featureControls),
  });
});

/* ------------------------------------------------------------- admin */
const maskUri = (uri) => {
  if (!uri) return '';
  try {
    const parsed = new URL(uri);
    if (parsed.password) parsed.password = '••••';
    return parsed.toString();
  } catch {
    return `${uri.slice(0, 18)}…`;
  }
};

/* ------------------------------------------------------------ admin gate
   Admin email is loaded strictly from ADMIN_EMAIL env (or DB state.adminEmail).
   Access to /admin is only granted after authenticating with the correct password. */
const getPrimaryAdmin = (state) =>
  String(PRIMARY_ADMIN_EMAIL || state?.adminEmail || '').trim().toLowerCase();

const adminList = (state) => {
  const custom = [state?.adminEmail, ...(Array.isArray(state?.adminEmails) ? state.adminEmails : []), ...EXTRA_ADMIN_EMAILS]
    .map((entry) => String(entry || '').trim().toLowerCase())
    .filter(Boolean);
  return Array.from(new Set([PRIMARY_ADMIN_EMAIL, ...custom].filter(Boolean)));
};

const isAdmin = async (req) => {
  if (!req.user || !req.user.email) return false;
  const email = String(req.user.email).trim().toLowerCase();
  const state = await readState();
  const owner = getPrimaryAdmin(state);
  if (!owner || email !== owner) return false;
  if (!state.admin2faEnabled) return true;
  return Boolean(req.user.admin2fa || req.tokenPayload?.admin2fa);
};

const requireAdmin = async (req, res, next) => {
  if (req.authDbUnavailable) {
    return res.status(503).json({
      error: 'db_unavailable',
      message: 'Database temporarily unavailable. Please retry in a moment.',
    });
  }
  if (!req.user || !req.user.email) {
    return res.status(401).json({
      error: 'unauthorized',
      message: 'Please sign in as admin to continue.',
    });
  }
  const email = String(req.user.email).trim().toLowerCase();
  const state = await readState();
  const owner = getPrimaryAdmin(state);
  if (!owner || email !== owner) {
    return res.status(403).json({
      error: 'forbidden',
      message: 'Admin access is restricted to the designated administrator.',
    });
  }
  if (!state.admin2faEnabled) return next();
  if (Boolean(req.user.admin2fa || req.tokenPayload?.admin2fa)) return next();
  return res.status(403).json({
    error: '2fa_required',
    message: 'Admin 2FA verification is required. Please complete OTP verification.',
  });
};

app.get('/api/admin/access', async (req, res) => {
  const email = String(req.user?.email || '').trim().toLowerCase();
  const state = await readState();
  const owner = getPrimaryAdmin(state);
  const isPrimary = Boolean(owner && email === owner);
  const is2faEnforced = Boolean(state.admin2faEnabled);
  const has2fa = Boolean(req.user?.admin2fa || req.tokenPayload?.admin2fa);
  const isAuthorized = Boolean(isPrimary && (!is2faEnforced || has2fa));
  res.json({
    claimed: true,
    admin: isAuthorized,
    isPrimaryAdmin: isPrimary,
    requires2fa: Boolean(isPrimary && is2faEnforced && !has2fa),
    signedIn: Boolean(req.user),
    email: owner ? owner.replace(/^(.)[^@]*(@.*)$/, '$1•••$2') : '',
  });
});

let cachedFashnCredits = null;
let cachedFashnTime = 0;

app.get('/api/admin/fashn-credits', requireAdmin, async (_req, res) => {
  try {
    const state = await readState();
    const apiKey = state.apiKey || process.env.FASHN_API_KEY;
    if (!apiKey) {
      if (!hasLoadedDbState && (process.env.MONGODB_URI || state.mongoUri)) {
        return res.status(503).json({ error: 'db_unavailable', message: 'Database temporarily unavailable while loading API settings.' });
      }
      return res.json({ configured: false, total: 0, subscription: 0, onDemand: 0 });
    }
    // Return cached balance if within 5 seconds, otherwise fetch live from Fashn.ai
    const now = Date.now();
    if (cachedFashnCredits && now - cachedFashnTime < 5000) {
      return res.json(cachedFashnCredits);
    }
    const response = await fetch('https://api.fashn.ai/v1/credits', {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok && data.credits) {
      const result = {
        configured: true,
        total: Number(data.credits.total ?? 0),
        subscription: Number(data.credits.subscription ?? 0),
        onDemand: Number(data.credits.on_demand ?? 0),
        updatedAt: new Date().toISOString(),
      };
      cachedFashnCredits = result;
      cachedFashnTime = now;
      return res.json(result);
    }
    if (cachedFashnCredits) {
      return res.json(cachedFashnCredits);
    }
    return res.json({
      configured: true,
      total: 0,
      subscription: 0,
      onDemand: 0,
      error: data.message || 'Could not fetch credits',
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    if (cachedFashnCredits) return res.json(cachedFashnCredits);
    res.status(500).json({ error: 'credits_fetch_failed', message: err.message });
  }
});

app.post('/api/admin/claim', async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'unauthorized', message: 'Sign in first.' });
  const s = await readState();
  const owners = adminList(s);
  const email = String(req.user.email || '').trim().toLowerCase();

  if (!owners.includes(email)) {
    return res.status(403).json({
      error: 'forbidden',
      message: 'Only the primary designated administrator can access this panel.',
    });
  }
  res.json({ ok: true, admin: true });
});

app.get('/api/admin/settings', requireAdmin, async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const s = await readState(true);
  res.json({
    apiKeySet: Boolean(s.apiKey),
    apiKeyMasked: mask(s.apiKey),
    mongoSet: Boolean(s.mongoUri || process.env.MONGODB_URI),
    mongoMasked: maskUri(s.mongoUri),
    mongoFromEnv: Boolean(!s.mongoUri && process.env.MONGODB_URI),
    storage: (await auth.storage()) ? 'mongodb' : 'local',
    googleClientId: s.googleClientId || process.env.GOOGLE_CLIENT_ID || '',
    googleSecretSet: Boolean(s.googleClientSecret || process.env.GOOGLE_CLIENT_SECRET),
    googleApiKeySet: Boolean(s.googleApiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY),
    googleApiKeyMasked: mask(s.googleApiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || ''),
    descriptionPrompt: s.descriptionPrompt || DEFAULT_DESCRIPTION_PROMPT,
    imgbbSet: Boolean(s.imgbbKey || process.env.IMGBB_KEY),
    imgbbMasked: mask(s.imgbbKey || process.env.IMGBB_KEY || ''),
    imgbbFromEnv: Boolean(!s.imgbbKey && process.env.IMGBB_KEY),
    defaultPrompt: s.defaultPrompt,
    defaultModel: s.defaultModel,
    resolution: s.resolution,
    generationMode: s.generationMode,
    defaultMode: s.defaultMode,
    cloudinaryCloudName: s.cloudinaryCloudName || process.env.CLOUDINARY_CLOUD_NAME || '',
    cloudinaryApiKeySet: Boolean(s.cloudinaryApiKey || process.env.CLOUDINARY_API_KEY),
    cloudinaryApiKeyMasked: mask(s.cloudinaryApiKey || process.env.CLOUDINARY_API_KEY || ''),
    cloudinaryApiSecretSet: Boolean(s.cloudinaryApiSecret || process.env.CLOUDINARY_API_SECRET),
    resendApiKeySet: Boolean(s.resendApiKey || process.env.RESEND_API_KEY || RESEND_DEFAULT_KEY),
    resendApiKeyMasked: mask(s.resendApiKey || process.env.RESEND_API_KEY || RESEND_DEFAULT_KEY),
    resendFromEmail: s.resendFromEmail || process.env.RESEND_FROM || 'Shutterbug AI Studio <onboarding@resend.dev>',
    brevoApiKeySet: Boolean(s.brevoApiKey || process.env.BREVO_API_KEY || getDefaultBrevoKey()),
    brevoApiKeyMasked: mask(s.brevoApiKey || process.env.BREVO_API_KEY || getDefaultBrevoKey()),
    admin2faEnabled: Boolean(s.admin2faEnabled),
    developerImageUrl: s.developerImageUrl || '',
    headerLinks: normalizeHeaderLinks(s.headerLinks),
    featureControls: normalizeFeatureControls(s.featureControls),
    plans: { ...DEFAULT_PLANS, ...(s.plans || {}) },
  });
});

app.get('/api/plans', async (_req, res) => {
  const s = await readState();
  const plans = { ...DEFAULT_PLANS, ...(s.plans || {}) };
  res.json({ ok: true, plans });
});

app.put('/api/admin/plans', requireAdmin, async (req, res) => {
  const body = req.body || {};
  const inputPlans = body.plans || {};
  const current = await readState();
  const mergedPlans = { ...DEFAULT_PLANS, ...(current.plans || {}) };

  for (const [key, p] of Object.entries(inputPlans)) {
    if (!DEFAULT_PLANS[key]) continue;
    const psCount = p.photoshoots !== undefined ? Math.max(0, Number(p.photoshoots)) : (p.maxModels !== undefined ? Math.max(0, Number(p.maxModels)) : mergedPlans[key].photoshoots || mergedPlans[key].maxModels);
    mergedPlans[key] = {
      ...mergedPlans[key],
      ...p,
      priceUSD: p.priceUSD !== undefined ? Math.max(0, Number(p.priceUSD)) : mergedPlans[key].priceUSD,
      priceINR: p.priceINR !== undefined ? Math.max(0, Number(p.priceINR)) : (mergedPlans[key].priceINR || 0),
      credits: p.credits !== undefined ? Math.max(0, Number(p.credits)) : mergedPlans[key].credits,
      maxVideos: p.maxVideos !== undefined ? Math.max(0, Number(p.maxVideos)) : mergedPlans[key].maxVideos,
      maxModels: psCount,
      photoshoots: psCount,
      photoshootRule: '1 photoshoot = 5 poses',
      active: p.active !== undefined ? Boolean(p.active) : (mergedPlans[key].active !== false),
      deleted: p.deleted !== undefined ? Boolean(p.deleted) : Boolean(mergedPlans[key].deleted),
    };
  }

  await patchState({ plans: mergedPlans });
  res.json({ ok: true, message: 'Plan prices updated successfully', plans: mergedPlans });
});

app.post('/api/admin/test-email', requireAdmin, async (_req, res) => {
  const testOtp = String(Math.floor(100000 + Math.random() * 900000));
  const s = await readState();
  const targetEmail = getPrimaryAdmin(s);
  if (!targetEmail) {
    return res.status(400).json({ ok: false, error: 'admin_not_configured', message: 'Set ADMIN_EMAIL on the server first.' });
  }
  const sendRes = await auth.sendOtpEmail({
    email: targetEmail,
    otp: testOtp,
    title: 'Brevo Delivery Test OTP',
    purpose: 'This is a live test email dispatched directly from your Shutterbug AI Studio to verify deliverability.',
  });
  res.json({
    ok: sendRes.ok,
    provider: sendRes.provider || 'unknown',
    id: sendRes.id,
    error: sendRes.error,
    message: sendRes.ok
      ? `Live test email successfully delivered via ${sendRes.provider}! Check your inbox and spam folder.`
      : `Email delivery failed: ${sendRes.error}`,
  });
});

app.get('/api/developer-profile', async (_req, res) => {
  const s = await readState();
  const dp = s.developerProfile || {};
  res.json({
    name: dp.name || 'Pawan Kumar',
    college: dp.college || 'ARSD College, University of Delhi',
    degree: dp.degree || 'B.Sc. Computer Science',
    year: dp.year || '3rd Year Student',
    email: dp.email || 'lpawankumar015221684@gmail.com',
    mobile: dp.mobile || '6398743132',
    avatar: dp.avatar || s.developerImageUrl || '',
    bio: dp.bio || 'Pawan Kumar is a software engineer and AI researcher currently in his 3rd year studying B.Sc. Computer Science at ARSD College, University of Delhi. He conceptualized and engineered the Shutterbug AI Virtual Try-On Studio to pioneer next-generation athletic e-commerce in India.',
  });
});

app.put('/api/admin/developer-profile', requireAdmin, async (req, res) => {
  const body = req.body || {};
  const s = await readState();
  const current = s.developerProfile || {};
  let avatarUrl = typeof body.avatar === 'string' ? body.avatar.trim() : current.avatar || s.developerImageUrl || '';

  // If avatar was passed as a base64 data URL, host it and persist URL permanently
  if (avatarUrl.startsWith('data:image/')) {
    try {
      const match = /^data:(image\/(png|jpe?g|webp));base64,(.+)$/i.exec(avatarUrl);
      if (match) {
        const ext = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' }[match[1].toLowerCase()] || '.png';
        const file = `dev-avatar-${Date.now().toString(36)}${ext}`;
        const buffer = Buffer.from(match[3], 'base64');
        await fs.writeFile(path.join(UPLOADS, file), buffer);
        let hosted = null;
        try {
          hosted = await hostImage(buffer, 'developer-avatar');
          if (hosted) {
            const map = await readHosted();
            map.uploads = map.uploads || {};
            map.uploads[file] = hosted.url;
            await saveHosted(map);
          }
        } catch { }
        avatarUrl = hosted?.url || `/uploads/${file}`;
      }
    } catch (err) {
      console.warn('[developer-profile] Error saving avatar buffer:', err);
    }
  }

  const updatedProfile = {
    name: typeof body.name === 'string' ? body.name.trim() : current.name || 'Pawan Kumar',
    college: typeof body.college === 'string' ? body.college.trim() : current.college || 'ARSD College, University of Delhi',
    degree: typeof body.degree === 'string' ? body.degree.trim() : current.degree || 'B.Sc. Computer Science',
    year: typeof body.year === 'string' ? body.year.trim() : current.year || '3rd Year Student',
    email: typeof body.email === 'string' ? body.email.trim() : current.email || 'lpawankumar015221684@gmail.com',
    mobile: typeof body.mobile === 'string' ? body.mobile.trim() : current.mobile || '6398743132',
    bio: typeof body.bio === 'string' ? body.bio.trim() : current.bio || '',
    avatar: avatarUrl,
  };
  await patchState({
    developerProfile: updatedProfile,
    ...(updatedProfile.avatar ? { developerImageUrl: updatedProfile.avatar } : {}),
  });
  res.json({ ok: true, profile: updatedProfile });
});

async function handleUpdateAdminSettings(req, res) {
  const body = req.body || {};
  const patch = {
    ...('defaultPrompt' in body ? { defaultPrompt: String(body.defaultPrompt) } : {}),
    ...('defaultModel' in body ? { defaultModel: String(body.defaultModel) } : {}),
    ...('resolution' in body ? { resolution: String(body.resolution) } : {}),
    ...('generationMode' in body ? { generationMode: String(body.generationMode) } : {}),
    ...('defaultMode' in body ? { defaultMode: String(body.defaultMode) } : {}),
    ...('googleClientId' in body ? { googleClientId: String(body.googleClientId).trim() } : {}),
    ...('admin2faEnabled' in body ? { admin2faEnabled: Boolean(body.admin2faEnabled) } : {}),
    ...('developerImageUrl' in body ? { developerImageUrl: String(body.developerImageUrl).trim() } : {}),
    ...('descriptionPrompt' in body ? { descriptionPrompt: String(body.descriptionPrompt) } : {}),
    ...(body.headerLinks && typeof body.headerLinks === 'object' ? { headerLinks: normalizeHeaderLinks(body.headerLinks) } : {}),
  };
  if (body.featureControls && typeof body.featureControls === 'object') {
    const cur = await readState();
    patch.featureControls = normalizeFeatureControls(body.featureControls, cur.featureControls);
  }
  if (typeof body.googleApiKey === 'string' && body.googleApiKey.trim() && !body.googleApiKey.includes('•')) {
    patch.googleApiKey = body.googleApiKey.trim();
  }
  if (body.clearGoogleApiKey) patch.googleApiKey = '';
  if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
    const key = body.apiKey.trim();
    if (!key.includes('•') && !key.includes('*') && key.startsWith('fa-') && key.length >= 12) {
      patch.apiKey = key;
    }
  }
  if (body.clearApiKey) patch.apiKey = '';
  if (typeof body.mongoUri === 'string' && body.mongoUri.trim() && !body.mongoUri.includes('••••')) {
    patch.mongoUri = body.mongoUri.trim();
  }
  if (body.clearMongo) patch.mongoUri = '';
  if (typeof body.googleClientSecret === 'string' && body.googleClientSecret.trim() && !body.googleClientSecret.includes('•')) {
    patch.googleClientSecret = body.googleClientSecret.trim();
  }
  if (body.clearGoogleSecret) patch.googleClientSecret = '';
  if (typeof body.imgbbKey === 'string' && body.imgbbKey.trim() && !body.imgbbKey.includes('•')) {
    patch.imgbbKey = body.imgbbKey.trim();
  }
  if (body.clearImgbb) patch.imgbbKey = '';
  if (typeof body.cloudinaryCloudName === 'string') patch.cloudinaryCloudName = body.cloudinaryCloudName.trim();
  if (typeof body.cloudinaryApiKey === 'string' && body.cloudinaryApiKey.trim() && !body.cloudinaryApiKey.includes('•')) {
    patch.cloudinaryApiKey = body.cloudinaryApiKey.trim();
  }
  if (body.clearCloudinaryApiKey) patch.cloudinaryApiKey = '';
  if (typeof body.cloudinaryApiSecret === 'string' && body.cloudinaryApiSecret.trim() && !body.cloudinaryApiSecret.includes('•')) {
    patch.cloudinaryApiSecret = body.cloudinaryApiSecret.trim();
  }
  if (body.clearCloudinaryApiSecret) patch.cloudinaryApiSecret = '';
  if (typeof body.resendApiKey === 'string' && body.resendApiKey.trim() && !body.resendApiKey.includes('•')) {
    patch.resendApiKey = body.resendApiKey.trim();
  }
  if (body.clearResendApiKey) patch.resendApiKey = '';
  if (typeof body.brevoApiKey === 'string' && body.brevoApiKey.trim() && !body.brevoApiKey.includes('•')) {
    patch.brevoApiKey = body.brevoApiKey.trim();
  }
  if (body.clearBrevoApiKey) patch.brevoApiKey = '';
  if (typeof body.resendFromEmail === 'string' && body.resendFromEmail.trim()) patch.resendFromEmail = body.resendFromEmail.trim();

  if (body.plans && typeof body.plans === 'object') {
    const s = await readState();
    const currentPlans = { ...DEFAULT_PLANS, ...(s.plans || {}) };
    for (const [key, p] of Object.entries(body.plans)) {
      if (!DEFAULT_PLANS[key]) continue;
      const psCount = p.photoshoots !== undefined ? Math.max(0, Number(p.photoshoots)) : (p.maxModels !== undefined ? Math.max(0, Number(p.maxModels)) : currentPlans[key].photoshoots || currentPlans[key].maxModels);
      currentPlans[key] = {
        ...currentPlans[key],
        ...p,
        priceUSD: p.priceUSD !== undefined ? Math.max(0, Number(p.priceUSD)) : currentPlans[key].priceUSD,
        priceINR: p.priceINR !== undefined ? Math.max(0, Number(p.priceINR)) : (currentPlans[key].priceINR || 0),
        credits: p.credits !== undefined ? Math.max(0, Number(p.credits)) : currentPlans[key].credits,
        maxVideos: p.maxVideos !== undefined ? Math.max(0, Number(p.maxVideos)) : currentPlans[key].maxVideos,
        maxModels: psCount,
        photoshoots: psCount,
        photoshootRule: '1 photoshoot = 5 poses',
      };
    }
    patch.plans = currentPlans;
  }

  const next = await patchState(patch);
  res.json({
    ok: true,
    apiKeySet: Boolean(next.apiKey),
    apiKeyMasked: mask(next.apiKey),
    mongoSet: Boolean(next.mongoUri || process.env.MONGODB_URI),
    mongoMasked: maskUri(next.mongoUri),
    storage: (await auth.storage()) ? 'mongodb' : 'local',
    featureControls: normalizeFeatureControls(next.featureControls),
  });
}

app.post('/api/admin/settings', requireAdmin, handleUpdateAdminSettings);
app.put('/api/admin/settings', requireAdmin, handleUpdateAdminSettings);
app.patch('/api/admin/settings', requireAdmin, handleUpdateAdminSettings);

const CURSOR_SETTINGS_FILE = path.join(ROOT, 'data', 'cursor-settings.json');
const DEFAULT_CURSOR_SETTINGS = { cursorSize: 96, followSpeed: 0.18, enabled: true };

async function readCursorSettings() {
  try {
    const raw = await fs.readFile(CURSOR_SETTINGS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      cursorSize: Math.min(256, Math.max(32, Number(parsed.cursorSize) || 96)),
      followSpeed: Math.min(0.5, Math.max(0.05, Number(parsed.followSpeed) || 0.18)),
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
    };
  } catch {
    const s = await readState().catch(() => ({}));
    if (s?.cursorSettings && typeof s.cursorSettings === 'object') {
      return {
        cursorSize: Math.min(256, Math.max(32, Number(s.cursorSettings.cursorSize) || 96)),
        followSpeed: Math.min(0.5, Math.max(0.05, Number(s.cursorSettings.followSpeed) || 0.18)),
        enabled: typeof s.cursorSettings.enabled === 'boolean' ? s.cursorSettings.enabled : true,
      };
    }
    return { ...DEFAULT_CURSOR_SETTINGS };
  }
}

app.get('/api/cursor-settings', async (_req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  try {
    const settings = await readCursorSettings();
    res.json(settings);
  } catch {
    res.json({ ...DEFAULT_CURSOR_SETTINGS });
  }
});

app.put('/api/cursor-settings', requireAdmin, async (req, res) => {
  try {
    const body = req.body || {};
    const sizeNum = Number(body.cursorSize);
    const speedNum = Number(body.followSpeed);
    if (!Number.isFinite(sizeNum) || !Number.isFinite(speedNum) || typeof body.enabled !== 'boolean') {
      return res.status(400).json({ error: 'invalid_cursor_settings', message: 'cursorSize (32-256), followSpeed (0.05-0.5), and enabled (boolean) are required.' });
    }
    const next = {
      cursorSize: Math.round(Math.min(256, Math.max(32, sizeNum))),
      followSpeed: Number(Math.min(0.5, Math.max(0.05, speedNum)).toFixed(3)),
      enabled: body.enabled,
    };
    await fs.mkdir(path.dirname(CURSOR_SETTINGS_FILE), { recursive: true }).catch(() => { });
    await fs.writeFile(CURSOR_SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8').catch(() => { });
    await patchState({ cursorSettings: next }).catch(() => { });
    res.json(next);
  } catch (err) {
    res.status(500).json({ error: 'cursor_settings_save_failed', message: err.message });
  }
});

/* ---------------------------------------------------- AI Product Description Studio */
app.post('/api/gemini-relay', async (req, res) => {
  try {
    const relaySecret = String(process.env.AUTH_SECRET || '').trim();
    const providedRelay = String(req.headers['x-relay-secret'] || '').trim();
    const isInternalRelay = Boolean(relaySecret && providedRelay && providedRelay === relaySecret);
    if (!req.user && !isInternalRelay) {
      return res.status(401).json({ error: { message: 'Authentication required' } });
    }
    const apiKey = String(req.headers['x-goog-api-key'] || '').trim();
    const { model, payload } = req.body || {};
    if (!apiKey || !model || !payload) {
      return res.status(400).json({ error: { message: 'Missing Gemini relay parameters' } });
    }
    const endpoint = apiKey.startsWith('AQ.')
      ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`
      : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-goog-api-key': apiKey },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    const data = await upstream.json().catch(() => ({}));
    return res.status(upstream.status).json(data);
  } catch (err) {
    return res.status(502).json({ error: { message: err?.message || 'Gemini relay failed' } });
  }
});

async function callGeminiModel(model, apiKey, payload, signal) {
  const endpoint = apiKey.startsWith('AQ.')
    ? `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`
    : `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const directRes = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-goog-api-key': apiKey },
    body: JSON.stringify(payload),
    signal,
  });
  const directData = await directRes.json().catch(() => ({}));
  const errMsg = String(directData?.error?.message || '').toLowerCase();
  // If Render region is geo-blocked by Google, relay transparently via Vercel US-East (iad1)
  if (!directRes.ok && errMsg.includes('location is not supported') && !isServerless) {
    const relayUrl = process.env.GEMINI_RELAY_URL || 'https://shivnaresh.vercel.app/api/gemini-relay';
    const relayRes = await fetch(relayUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-goog-api-key': apiKey,
        ...(process.env.AUTH_SECRET ? { 'X-relay-secret': process.env.AUTH_SECRET } : {}),
      },
      body: JSON.stringify({ model, payload }),
      signal,
    });
    const relayData = await relayRes.json().catch(() => ({}));
    return { ok: relayRes.ok, status: relayRes.status, data: relayData };
  }
  return { ok: directRes.ok, status: directRes.status, data: directData };
}

app.get('/api/description/settings', async (_req, res) => {
  try {
    const s = await readState(true);
    const effectiveKey = s.googleApiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
    res.json({
      ok: true,
      defaultPrompt: s.descriptionPrompt || DEFAULT_DESCRIPTION_PROMPT,
      hasGoogleKey: Boolean(effectiveKey),
    });
  } catch (err) {
    res.status(500).json({ error: 'settings_failed', message: err.message });
  }
});

app.post('/api/description/generate', auth.requireUser, async (req, res) => {
  try {
    const { images = [], prompt = '', apiKey = '' } = req.body || {};
    const s = await readState(true);
    const effectiveApiKey = String(apiKey || s.googleApiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
    if (!effectiveApiKey) {
      return res.status(400).json({
        error: 'no_api_key',
        message: 'No Google Gemini API Key found. Please add your Gemini API Key in Admin Settings or enter your key in the Description tab.'
      });
    }

    const hasImages = Array.isArray(images) && images.length > 0;
    const effectivePrompt = String(prompt || (hasImages ? (s.descriptionPrompt || DEFAULT_DESCRIPTION_PROMPT) : '')).trim();

    if (!effectivePrompt && !hasImages) {
      return res.status(400).json({
        error: 'bad_request',
        message: 'Please provide either prompt instructions or upload at least 1 garment photo.'
      });
    }

    // Prepare multimodal image parts (up to 8 images per request) if provided
    const limitedImages = hasImages ? images.slice(0, 8) : [];
    const imagePartPromises = limitedImages.map(async (item) => {
      if (!item || typeof item !== 'string') return null;
      let mimeType = 'image/jpeg';
      let base64Data = '';

      // 1. Data URI
      if (item.startsWith('data:')) {
        const match = item.match(/^data:([^;]+);base64,(.+)$/);
        if (match) {
          mimeType = match[1];
          base64Data = match[2];
        }
      }

      // 2. Direct local disk checking for /uploads/
      if (!base64Data && (item.includes('/uploads/') || item.includes('\\uploads\\'))) {
        try {
          const rawName = item.split(/[\/\\]uploads[\/\\]/).pop().split('?')[0].split('#')[0];
          const filename = path.basename(decodeURIComponent(rawName));
          const candidates = [
            path.join(UPLOADS, filename),
            path.join(DATA, 'uploads', filename),
            path.join(ROOT, 'server', 'data', 'uploads', filename),
          ];
          for (const cand of candidates) {
            if (fsSync.existsSync(cand) && fsSync.statSync(cand).isFile()) {
              const ext = path.extname(cand).toLowerCase().replace('.', '');
              mimeType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
              base64Data = (await fs.readFile(cand)).toString('base64');
              break;
            }
          }
        } catch (e) {
          console.warn('[DescriptionStudio] Local uploads disk read error:', e);
        }
      }

      // 3. Direct local disk checking for /generated/
      if (!base64Data && (item.includes('/generated/') || item.includes('\\generated\\'))) {
        try {
          const rawName = item.split(/[\/\\]generated[\/\\]/).pop().split('?')[0].split('#')[0];
          const filename = path.basename(decodeURIComponent(rawName));
          const candidates = [
            path.join(GENERATED, filename),
            path.join(DATA, 'generated', filename),
            path.join(ROOT, 'server', 'data', 'generated', filename),
          ];
          for (const cand of candidates) {
            if (fsSync.existsSync(cand) && fsSync.statSync(cand).isFile()) {
              const ext = path.extname(cand).toLowerCase().replace('.', '');
              mimeType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
              base64Data = (await fs.readFile(cand)).toString('base64');
              break;
            }
          }
        } catch (e) {
          console.warn('[DescriptionStudio] Local generated disk read error:', e);
        }
      }

      // 4. MongoDB fallback (if generation/upload has stored dataUrl)
      if (!base64Data) {
        try {
          const db = await getMongoDb();
          if (db) {
            const cleanUrl = item.replace(/^https?:\/\/[^\/]+/i, '').split('?')[0];
            const filename = path.basename(cleanUrl);
            const doc = await db.collection('user_generations').findOne({
              $or: [
                { url: item },
                { url: cleanUrl },
                { highResUrl: item },
                { highResUrl: cleanUrl },
                { outputUrl: item },
                { outputUrl: cleanUrl },
                { id: filename },
                { id: cleanUrl.replace(/^\//, '') }
              ]
            }) || await db.collection('user_uploads').findOne({
              $or: [{ id: filename }, { url: cleanUrl }, { url: item }]
            });

            const candidateDataUrl = doc?.dataUrl || (doc?.url && doc.url.startsWith('data:') ? doc.url : null) || (doc?.highResUrl && doc.highResUrl.startsWith('data:') ? doc.highResUrl : null);
            if (candidateDataUrl) {
              const m = /^data:([^;]+);base64,(.+)$/.exec(candidateDataUrl);
              if (m) {
                mimeType = m[1];
                base64Data = m[2];
              }
            }
          }
        } catch (dbErr) {
          console.warn('[DescriptionStudio] Mongo fallback search error:', dbErr?.message);
        }
      }

      // 5. HTTP fetch fallback (for remote CDN / hosted URLs)
      if (!base64Data) {
        let fetchUrl = item;
        if (fetchUrl.startsWith('/')) {
          fetchUrl = `http://127.0.0.1:${PORT || 8787}${fetchUrl}`;
        }
        try {
          const imgRes = await fetch(fetchUrl, {
            signal: AbortSignal.timeout(8000),
            headers: { 'User-Agent': 'ShivNaresh-Studio/1.0' },
          });
          if (imgRes.ok) {
            const cType = imgRes.headers.get('content-type');
            if (cType && cType.startsWith('image/')) mimeType = cType.split(';')[0];
            const buf = Buffer.from(await imgRes.arrayBuffer());
            base64Data = buf.toString('base64');
          }
        } catch (err) {
          console.warn('[DescriptionStudio] Error fetching image for Gemini:', item, err?.message);
        }
      }

      if (base64Data) {
        return {
          inlineData: {
            mimeType,
            data: base64Data,
          }
        };
      }
      return null;
    });

    const resolvedImageParts = (await Promise.all(imagePartPromises)).filter(Boolean);
    if (hasImages && resolvedImageParts.length === 0) {
      return res.status(400).json({
        error: 'image_load_failed',
        message: 'Could not load garment images for AI inspection. Please check that the image is accessible.'
      });
    }

    const now = new Date();
    const currentDateStr = now.toLocaleDateString('en-IN', {
      timeZone: 'Asia/Kolkata',
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
    const currentYear = now.getFullYear();

    const timeAwareness = `[Context Note: Real-time active environment. Today's date is ${currentDateStr}. Current year: ${currentYear}. You possess real-time date awareness. Never output any disclaimers about not knowing today's date or lacking real-time information.]\n\n`;

    const finalPromptText = timeAwareness + (effectivePrompt || s.descriptionPrompt || DEFAULT_DESCRIPTION_PROMPT);

    const parts = [
      ...resolvedImageParts,
      { text: finalPromptText }
    ];

    // Try Gemini Free-Tier models (globally supported + high-RPD flash-lite models)
    const candidateModels = [
      'gemini-flash-lite-latest',
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
      'gemini-2.5-flash',
      'gemini-flash-latest',
    ];

    let generatedText = null;
    let lastError = null;

    for (const model of candidateModels) {
      try {
        const { ok, data: geminiData } = await callGeminiModel(
          model,
          effectiveApiKey,
          { contents: [{ parts }], generationConfig: { temperature: 0.2, maxOutputTokens: 1600 } },
          AbortSignal.timeout(12000)
        );
        if (ok && geminiData.candidates?.[0]?.content?.parts?.[0]?.text) {
          generatedText = geminiData.candidates[0].content.parts[0].text;
          break;
        } else if (geminiData.error) {
          lastError = geminiData.error.message || JSON.stringify(geminiData.error);
          if (geminiData.error.code === 400 && lastError.toLowerCase().includes('api key')) {
            break;
          }
        }
      } catch (err) {
        lastError = err.message;
      }
    }

    if (!generatedText) {
      return res.status(502).json({
        error: 'gemini_error',
        message: lastError || 'Google Gemini API was unable to generate content. Please verify your Google API key or try again in a few moments.'
      });
    }

    // Save to user description history
    const userId = req.user.id;
    const cleanTitleLine = (generatedText.split('\n').find((l) => l.trim() && !l.trim().startsWith('#')) || '')
      .replace(/^[#*\s-]+/, '')
      .slice(0, 80);
    const historyItem = {
      id: 'desc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      userId,
      title: cleanTitleLine || 'Sportswear Product Description',
      text: generatedText,
      promptUsed: effectivePrompt,
      imagesCount: parts.length > 1 ? parts.length - 1 : 0,
      imageThumb: limitedImages[0]?.slice(0, 300) || '',
      createdAt: Date.now(),
    };

    try {
      const db = await getMongoDb();
      if (db) {
        await db.collection('user_descriptions').insertOne(historyItem);
      }
    } catch (saveErr) {
      console.warn('[DescriptionStudio] Non-fatal history save error:', saveErr.message);
    }

    res.json({
      ok: true,
      text: generatedText,
      item: historyItem,
      promptUsed: effectivePrompt,
      timestamp: Date.now(),
    });
  } catch (err) {
    console.error('[DescriptionStudio] Error:', err);
    res.status(500).json({ error: 'internal_error', message: err.message });
  }
});

const AI_ASSIST_SYSTEM_PROMPTS = {
  'enhance-prompt': `You are an expert AI fashion & sportswear photography director. Given the user's brief and optional garment/model images, output ONLY a single crisp, studio-grade Try-On prompt (max 55 words, no quotes, no markdown, no bullets). Focus on fabric drape, authentic logo/print preservation, natural studio lighting, fit, and realistic athlete posture.`,
  'inspect-garment': `You are a senior sportswear textile & apparel QC specialist. Inspect the garment image(s) and return a structured breakdown using clean plain-text headings: GARMENT TYPE, PROBABLE FABRIC & GSM, STITCHING & COLLAR/CUFFS, COLOR PALETTE (with approximate HEX codes), BRANDING/LOGO PLACEMENT, and STUDIO TRY-ON RECOMMENDATIONS.`,
  'b2b-pitch': `You are a sportswear B2B sales director for team kits & institutional orders. Write a persuasive, ready-to-send B2B WhatsApp/Email quotation pitch highlighting customization, sublimation durability, bulk sizing (S-3XL), and turnaround readiness. Keep it crisp and professional.`,
  'outfit-stylist': `You are a professional sportswear stylist. Based on the uploaded garment/notes, suggest 3 complete kit combinations (top, bottom, socks/footwear, and accent color hex codes) plus camera/lighting directions for a high-converting catalog photoshoot.`,
  'social-copy': `You are a D2C sportswear growth marketer. Create: 1) Three punchy Instagram Reels hooks, 2) Two high-converting ad captions with CTA, and 3) 12 targeted sportswear hashtags. Keep it clean and directly usable.`,
  'custom': `You are a versatile, intelligent AI assistant built into Shutterbug Studio. You can answer ANY question on any topic (live sports scores, current news, coding, business, math, writing, or general knowledge) as well as sportswear, custom team kits, fabric specs, and studio workflows. Never refuse a general question or claim you only answer sportswear questions.`,
};

app.post('/api/ai/assist', auth.requireUser, async (req, res) => {
  try {
    const { action = 'custom', prompt = '', images = [], context = {} } = req.body || {};
    const s = await readState();
    const effectiveApiKey = String(s.googleApiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
    if (!effectiveApiKey) {
      return res.status(400).json({
        error: 'no_api_key',
        message: 'No Google Gemini API Key configured. Please set GEMINI_API_KEY or add it in Admin Settings.',
      });
    }

    const parts = [];
    const limitedImages = Array.isArray(images) ? images.filter((u) => typeof u === 'string' && u.trim()).slice(0, 4) : [];
    for (const item of limitedImages) {
      let mimeType = 'image/jpeg';
      let base64Data = '';
      if (item.startsWith('data:')) {
        const m = item.match(/^data:([^;]+);base64,(.+)$/);
        if (m) {
          mimeType = m[1];
          base64Data = m[2];
        }
      } else {
        let fetchUrl = item.startsWith('/') ? `http://127.0.0.1:${PORT || 8787}${item}` : item;
        try {
          const r = await fetch(fetchUrl, { signal: AbortSignal.timeout(6000) });
          if (r.ok) {
            const ct = r.headers.get('content-type');
            if (ct && ct.startsWith('image/')) mimeType = ct.split(';')[0];
            base64Data = Buffer.from(await r.arrayBuffer()).toString('base64');
          }
        } catch { }
      }
      if (base64Data) parts.push({ inlineData: { mimeType, data: base64Data } });
    }

    const now = new Date();
    const realTimeStr = now.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    const sysInstruction = AI_ASSIST_SYSTEM_PROMPTS[action] || AI_ASSIST_SYSTEM_PROMPTS.custom;
    const ctxText = context && Object.keys(context).length ? `\nStudio Context: ${JSON.stringify(context)}` : '';
    const userPrompt = String(prompt || '').trim() || 'Analyze the garment and provide expert studio output.';
    parts.push({ text: `[Real-time IST: ${realTimeStr}]\n${sysInstruction}${ctxText}\n\nUser Request: ${userPrompt}` });

    const candidateModels = [
      'gemini-flash-lite-latest',
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
      'gemini-2.5-flash',
      'gemini-flash-latest',
    ];
    let text = null;
    let modelUsed = '';
    let lastError = null;
    for (const model of candidateModels) {
      const tryPayloads = action === 'custom'
        ? [
            {
              contents: [{ parts }],
              tools: [{ google_search: {} }],
              generationConfig: { temperature: 0.45, maxOutputTokens: 1200 },
            },
            {
              contents: [{ parts }],
              generationConfig: { temperature: 0.45, maxOutputTokens: 1200 },
            },
          ]
        : [
            {
              contents: [{ parts }],
              generationConfig: { temperature: action === 'enhance-prompt' ? 0.35 : 0.45, maxOutputTokens: 1200 },
            },
          ];

      for (const payloadBody of tryPayloads) {
        try {
          const { ok, data: geminiData } = await callGeminiModel(
            model,
            effectiveApiKey,
            payloadBody,
            AbortSignal.timeout(12000)
          );
          if (ok && geminiData.candidates?.[0]?.content?.parts?.[0]?.text) {
            text = geminiData.candidates[0].content.parts[0].text.trim();
            modelUsed = model;
            break;
          }
          if (geminiData.error) {
            lastError = geminiData.error.message || JSON.stringify(geminiData.error);
            if (geminiData.error.code === 400 && lastError.toLowerCase().includes('api key')) break;
          }
        } catch (err) {
          lastError = err?.message || 'Gemini request failed';
        }
      }
      if (text) break;
    }

    if (!text) {
      return res.status(502).json({
        error: 'gemini_error',
        message: lastError || 'Gemini AI could not complete the request.',
      });
    }
    res.json({ ok: true, text, action, modelUsed });
  } catch (err) {
    console.error('[AIAssist] Error:', err);
    res.status(500).json({ error: 'internal_error', message: err?.message || 'Internal AI error' });
  }
});

async function resolveAiStudioImagePart(item) {
  if (!item || typeof item !== 'string') return null;
  let mimeType = 'image/jpeg';
  let base64Data = '';

  if (item.startsWith('data:')) {
    const m = item.match(/^data:([^;]+);base64,(.+)$/);
    if (m) {
      mimeType = m[1];
      base64Data = m[2];
    }
  } else {
    const fetchUrl = item.startsWith('/') ? `http://127.0.0.1:${PORT || 8787}${item}` : item;
    try {
      const r = await fetch(fetchUrl, { signal: AbortSignal.timeout(8000) });
      if (r.ok) {
        const ct = r.headers.get('content-type');
        if (ct && ct.startsWith('image/')) mimeType = ct.split(';')[0];
        base64Data = Buffer.from(await r.arrayBuffer()).toString('base64');
      }
    } catch { }
  }

  return base64Data ? { inlineData: { mimeType, data: base64Data } } : null;
}

app.post('/api/ai-studio/chat', auth.requireUser, async (req, res) => {
  const controller = new AbortController();
  let clientAborted = false;
  const onClose = () => {
    if (!res.writableEnded) {
      clientAborted = true;
      controller.abort();
    }
  };
  res.on('close', onClose);
  const timeoutId = setTimeout(() => controller.abort(), 30000);

  try {
    const { messages, systemInstruction, continueMode } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: 'bad_request', message: 'messages array is required.' });
    }

    const s = await readState();
    const effectiveApiKey = String(s.googleApiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
    if (!effectiveApiKey) {
      return res.status(400).json({
        error: 'no_api_key',
        message: 'No Google Gemini API Key configured. Please set GEMINI_API_KEY or add it in Admin Settings.',
      });
    }

    const contents = [];
    for (const msg of messages) {
      if (!msg || typeof msg !== 'object') continue;
      const role = msg.role === 'assistant' ? 'model' : 'user';
      const parts = [];
      const imgs = Array.isArray(msg.images) ? msg.images.filter((u) => typeof u === 'string' && u.trim()).slice(0, 6) : [];
      for (const img of imgs) {
        const imgPart = await resolveAiStudioImagePart(img);
        if (imgPart) parts.push(imgPart);
      }
      const textContent = typeof msg.content === 'string' ? msg.content : '';
      if (textContent.trim() || parts.length === 0) {
        parts.push({ text: textContent || ' ' });
      }
      contents.push({ role, parts });
    }

    if (contents.length === 0) {
      return res.status(400).json({ error: 'bad_request', message: 'At least one valid message is required.' });
    }

    if (continueMode && contents[contents.length - 1]?.role === 'model') {
      contents.push({
        role: 'user',
        parts: [{ text: 'Continue seamlessly from your last response where you left off. Do not repeat anything you already wrote.' }],
      });
    }

    const now = new Date();
    const realTimeStr = now.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    const baseSys = String(systemInstruction || '').trim() ||
      'You are a helpful, accurate, and versatile AI assistant in AI Studio. Use full conversation history for follow-ups and provide clear, well-structured answers. Follow user formatting rules strictly, including exact Markdown **bold** headings/labels, numbered lists, and blank lines between paragraphs.';
    const continueNote = continueMode
      ? '\n\n[Continue Mode]: Seamlessly continue directly from the end of the last assistant message without repeating any prior sentences or headings.'
      : '';
    const fullSystemInstruction = `[Real-time IST: ${realTimeStr}]\n${baseSys}${continueNote}`;

    const candidateModels = [
      'gemini-flash-lite-latest',
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
      'gemini-2.5-flash',
      'gemini-flash-latest',
    ];

    let reply = null;
    let modelUsed = '';
    let groundingSources = [];
    let lastError = null;

    for (const model of candidateModels) {
      if (clientAborted) break;
      const payloads = [
        {
          systemInstruction: { parts: [{ text: fullSystemInstruction }] },
          contents,
          tools: [{ google_search: {} }],
          generationConfig: { temperature: 0.4, maxOutputTokens: 4096 },
        },
        {
          systemInstruction: { parts: [{ text: fullSystemInstruction }] },
          contents,
          generationConfig: { temperature: 0.4, maxOutputTokens: 4096 },
        },
      ];

      for (const payloadBody of payloads) {
        if (clientAborted) break;
        try {
          const { ok, data: geminiData } = await callGeminiModel(
            model,
            effectiveApiKey,
            payloadBody,
            controller.signal
          );
          const candidate = geminiData?.candidates?.[0];
          const textParts = (candidate?.content?.parts || [])
            .map((p) => (typeof p?.text === 'string' ? p.text : ''))
            .filter(Boolean);

          if (ok && textParts.length > 0) {
            reply = textParts.join('\n').trim();
            modelUsed = model;
            const chunks = candidate?.groundingMetadata?.groundingChunks;
            if (Array.isArray(chunks)) {
              groundingSources = chunks
                .filter((c) => c?.web?.uri)
                .map((c) => ({ title: c.web.title || c.web.uri, url: c.web.uri }));
            }
            break;
          }
          if (geminiData?.error) {
            lastError = geminiData.error.message || JSON.stringify(geminiData.error);
            if (geminiData.error.code === 400 && lastError.toLowerCase().includes('api key')) {
              break;
            }
          }
        } catch (err) {
          if (clientAborted || err?.name === 'AbortError') break;
          lastError = err?.message || 'Gemini request failed';
        }
      }
      if (reply || clientAborted) break;
    }

    if (clientAborted) return;

    if (!reply) {
      return res.status(502).json({
        error: 'gemini_error',
        message: lastError || 'Gemini API could not generate a response.',
      });
    }

    const result = { reply, model: modelUsed };
    if (groundingSources.length > 0) result.groundingSources = groundingSources;
    res.json(result);
  } catch (err) {
    if (clientAborted || err?.name === 'AbortError') return;
    console.error('[AIStudioChat] Error:', err);
    res.status(500).json({ error: 'internal_error', message: err?.message || 'Internal AI chat error' });
  } finally {
    clearTimeout(timeoutId);
    res.off('close', onClose);
  }
});

app.post('/api/ai-studio/generate-image', auth.requireUser, async (req, res) => {
  const controller = new AbortController();
  let clientAborted = false;
  const onClose = () => {
    if (!res.writableEnded) {
      clientAborted = true;
      controller.abort();
    }
  };
  res.on('close', onClose);
  const timeoutId = setTimeout(() => controller.abort(), 45000);

  try {
    const { prompt, aspectRatio } = req.body || {};
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) {
      return res.status(400).json({ error: 'bad_request', message: 'prompt is required.' });
    }

    const s = await readState();
    const effectiveApiKey = String(s.googleApiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
    if (!effectiveApiKey) {
      return res.status(400).json({
        error: 'no_api_key',
        message: 'No Google Gemini API Key configured. Please set GEMINI_API_KEY or add it in Admin Settings.',
      });
    }

    const candidateModels = [
      'gemini-2.5-flash-image',
      'gemini-2.0-flash-exp-image-generation',
      'gemini-2.5-flash-preview-image-generation',
    ];

    let imageUrl = null;
    let mimeType = 'image/png';
    let modelUsed = '';
    let lastError = null;

    for (const model of candidateModels) {
      if (clientAborted) break;
      const payloads = aspectRatio
        ? [
            {
              contents: [{ parts: [{ text: cleanPrompt }] }],
              generationConfig: {
                responseModalities: ['IMAGE', 'TEXT'],
                imageConfig: { aspectRatio: String(aspectRatio) },
              },
            },
            {
              contents: [{ parts: [{ text: `${cleanPrompt}\n\nAspect ratio: ${String(aspectRatio)}` }] }],
              generationConfig: { responseModalities: ['IMAGE', 'TEXT'] },
            },
          ]
        : [
            {
              contents: [{ parts: [{ text: cleanPrompt }] }],
              generationConfig: { responseModalities: ['IMAGE', 'TEXT'] },
            },
          ];

      for (const payloadBody of payloads) {
        if (clientAborted) break;
        try {
          const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
          const geminiRes = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-goog-api-key': effectiveApiKey },
            body: JSON.stringify(payloadBody),
            signal: controller.signal,
          });
          const geminiData = await geminiRes.json().catch(() => ({}));
          const parts = geminiData?.candidates?.[0]?.content?.parts || [];
          const imgPart = parts.find((p) => p?.inlineData?.data);
          if (geminiRes.ok && imgPart) {
            mimeType = imgPart.inlineData.mimeType || 'image/png';
            imageUrl = `data:${mimeType};base64,${imgPart.inlineData.data}`;
            modelUsed = model;
            break;
          }
          if (geminiData?.error) {
            lastError = geminiData.error.message || JSON.stringify(geminiData.error);
            if (geminiData.error.code === 400 && lastError.toLowerCase().includes('api key')) {
              break;
            }
          } else if (geminiRes.ok) {
            const textReply = parts.map((p) => p?.text).filter(Boolean).join(' ').trim();
            if (textReply) lastError = `Model ${model} returned text instead of an image: ${textReply.slice(0, 140)}`;
          }
        } catch (err) {
          if (clientAborted || err?.name === 'AbortError') break;
          lastError = err?.message || 'Gemini image generation request failed';
        }
      }
      if (imageUrl || clientAborted) break;
    }

    if (clientAborted) return;

    if (!imageUrl) {
      return res.status(502).json({
        error: 'image_generation_failed',
        message: lastError || 'Gemini image generation failed or is unavailable for this API key.',
      });
    }

    res.json({ imageUrl, mimeType, prompt: cleanPrompt, model: modelUsed });
  } catch (err) {
    if (clientAborted || err?.name === 'AbortError') return;
    console.error('[AIStudioImage] Error:', err);
    res.status(500).json({ error: 'internal_error', message: err?.message || 'Internal AI image error' });
  } finally {
    clearTimeout(timeoutId);
    res.off('close', onClose);
  }
});

app.get('/api/description/history', auth.requireUser, async (req, res) => {
  try {
    const userId = req.user.id;
    const db = await getMongoDb();
    let items = [];
    if (db) {
      items = await db.collection('user_descriptions')
        .find({ userId })
        .sort({ createdAt: -1 })
        .limit(50)
        .toArray();
    }
    res.json({ ok: true, items });
  } catch (err) {
    res.status(500).json({ error: 'history_failed', message: err.message });
  }
});

app.delete('/api/description/history/:id', auth.requireUser, async (req, res) => {
  try {
    const userId = req.user.id;
    const { id } = req.params;
    const db = await getMongoDb();
    if (db) {
      await db.collection('user_descriptions').deleteOne({ id, userId });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'delete_failed', message: err.message });
  }
});

/* ---------------------------------------------------- system problem logs */
app.post('/api/client-error', auth.requireUser, async (req, res) => {
  try {
    const { title, message, module = 'frontend', details, stack } = req.body || {};
    const userEmail = req.user?.email || 'guest';
    const userId = req.user?._id || null;
    await recordSystemProblem({
      module,
      severity: 'error',
      userEmail,
      userId,
      title: title || 'Frontend Technical Error',
      message: message || 'An unexpected client error occurred',
      details,
      stack,
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'log_failed' });
  }
});

app.get('/api/admin/system-logs', requireAdmin, async (_req, res) => {
  try {
    const logs = await readSystemLogs();
    const unresolvedCount = logs.filter((l) => !l.resolved).length;
    res.json({ logs, unresolvedCount, total: logs.length });
  } catch (err) {
    res.status(500).json({ error: 'fetch_logs_failed', message: String(err.message || err) });
  }
});

app.post('/api/admin/system-logs/:id/resolve', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const logs = await readSystemLogs();
    const item = logs.find((l) => l.id === id);
    if (!item) return res.status(404).json({ error: 'not_found' });
    item.resolved = !item.resolved;
    item.resolvedAt = item.resolved ? Date.now() : null;

    try {
      const db = await getMongoDb();
      if (db) {
        await db.collection('system_logs').updateOne(
          { id },
          { $set: { resolved: item.resolved, resolvedAt: item.resolvedAt } }
        );
      }
    } catch { }

    await writeSystemLogs(logs);
    res.json({ ok: true, item });
  } catch (err) {
    res.status(500).json({ error: 'resolve_failed' });
  }
});

app.delete('/api/admin/system-logs/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    try {
      const db = await getMongoDb();
      if (db) {
        await db.collection('system_logs').deleteOne({ id });
      }
    } catch { }

    const logs = await readSystemLogs();
    const filtered = logs.filter((l) => l.id !== id);
    await writeSystemLogs(filtered);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'delete_failed' });
  }
});

app.post('/api/admin/system-logs/clear', requireAdmin, async (_req, res) => {
  try {
    try {
      const db = await getMongoDb();
      if (db) {
        await db.collection('system_logs').deleteMany({});
      }
    } catch { }

    await writeSystemLogs([]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'clear_failed' });
  }
});

/* ---------------------------------------------------- storage status & client error reporting */
app.get('/api/admin/storage-status', requireAdmin, async (_req, res) => {
  try {
    let genFilesCount = 0;
    let genBytes = 0;
    try {
      const genFiles = await fs.readdir(GENERATED);
      genFilesCount = genFiles.length;
      for (const f of genFiles) {
        try {
          const st = await fs.stat(path.join(GENERATED, f));
          genBytes += st.size;
        } catch { }
      }
    } catch { }

    let dataBytes = 0;
    try {
      const dataFiles = await fs.readdir(DATA);
      for (const f of dataFiles) {
        try {
          const st = await fs.stat(path.join(DATA, f));
          dataBytes += st.size;
        } catch { }
      }
    } catch { }

    const formatBytes = (bytes) => {
      if (!bytes || bytes <= 0) return '0 B';
      const k = 1024;
      const dm = 1;
      const sizes = ['B', 'KB', 'MB', 'GB'];
      const i = Math.floor(Math.log(bytes) / Math.log(k));
      return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
    };

    let dbConnected = false;
    let dbDataSize = 0;
    let dbStorageSize = 0;
    let dbCollections = 0;
    try {
      const db = await getMongoDb();
      if (db) {
        dbConnected = true;
        const stats = await db.command({ dbStats: 1 }).catch(() => null);
        if (stats) {
          dbDataSize = stats.dataSize || 0;
          dbStorageSize = stats.storageSize || 0;
          dbCollections = stats.collections || 0;
        }
      }
    } catch { }

    let totalHosted = 0;
    try {
      const hostedMap = await readHosted();
      const mCount = Object.keys(hostedMap.models || {}).length;
      const gCount = Object.keys(hostedMap.generated || {}).length;
      totalHosted = mCount + gCount;
    } catch { }

    res.json({
      disk: {
        generatedCount: genFilesCount,
        generatedBytes: genBytes,
        generatedHuman: formatBytes(genBytes),
        dataBytes,
        dataHuman: formatBytes(dataBytes),
      },
      database: {
        connected: dbConnected,
        dataSizeHuman: formatBytes(dbDataSize),
        storageSizeHuman: formatBytes(dbStorageSize),
        collections: dbCollections,
      },
      hosted: {
        totalHostedImages: totalHosted,
      },
    });
  } catch (err) {
    res.status(500).json({ error: 'storage_status_failed', message: err.message });
  }
});

/* ---------------------------------------------------- admin studio models */
app.post('/api/admin/models', requireAdmin, async (req, res) => {
  try {
    const { category, name, imageData, models } = req.body || {};
    if (!category) {
      return res.status(400).json({ error: 'missing_category', message: 'Category name is required.' });
    }

    const safeCat = String(category).replace(/[^a-zA-Z0-9 _-]/g, '').trim();
    if (!safeCat) {
      return res.status(400).json({ error: 'invalid_category', message: 'Category name contains invalid characters.' });
    }

    const isServerless = !!(process.env.VERCEL || process.env.LAMBDA_TASK_ROOT);
    const baseModelsDir = isServerless ? path.join('/tmp', 'models') : MODELS_DIR;
    const targetDir = path.join(baseModelsDir, safeCat);
    await fs.mkdir(targetDir, { recursive: true });

    // Handle batch upload if models array is provided, otherwise single model
    const itemsToProcess = Array.isArray(models) && models.length > 0
      ? models
      : (name && imageData ? [{ name, imageData }] : []);

    if (itemsToProcess.length === 0) {
      return res.status(400).json({ error: 'missing_fields', message: 'At least one model with name and image data is required.' });
    }

    const map = await readHosted();
    map.models = map.models || {};
    let mapChanged = false;

    const results = [];
    const db = await getMongoDb().catch(() => null);

    for (let i = 0; i < itemsToProcess.length; i++) {
      const item = itemsToProcess[i];
      const rawName = String(item.name || `model-${i + 1}`).replace(/[^a-zA-Z0-9 _-]/g, '').trim().toLowerCase().replace(/\s+/g, '-');
      const safeName = rawName || `model-${Date.now().toString(36)}-${i + 1}`;
      
      let rawBuffer = null;
      let ext = 'jpg';
      const imgStr = typeof item.imageData === 'string' ? item.imageData.trim() : '';
      const match = /^data:image\/([a-zA-Z0-9+.-]+)(?:;[a-zA-Z0-9=._-]+)*;base64,(.*)$/is.exec(imgStr);
      if (match) {
        const rawExt = match[1].toLowerCase().replace(/svg\+xml/, 'svg');
        ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
        rawBuffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
      } else if (/^[A-Za-z0-9+/=]+$/.test(imgStr.replace(/\s+/g, ''))) {
        rawBuffer = Buffer.from(imgStr.replace(/\s+/g, ''), 'base64');
      }

      if (!rawBuffer || rawBuffer.length === 0) {
        console.warn(`[admin-model] Invalid image data for item ${i} (${item.name || 'unnamed'})`);
        continue;
      }
      // Unique suffix ensures previously uploaded models with similar names are NEVER overwritten
      const uniqueSuffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const fileName = `${safeName}-${uniqueSuffix}.${ext}`;
      const modelId = `${safeCat}/${fileName}`;
      const filePath = path.join(targetDir, fileName);
      await fs.writeFile(filePath, rawBuffer);

      let publicUrl = `/api/models/asset?id=${encodeURIComponent(modelId)}`;
      let remoteUrl = null;
      let b2Meta = null;
      if (isB2Configured()) {
        try {
          const uploaded = await b2UploadBuffer(rawBuffer, `models/${safeCat}/${fileName}`, mimeFromExt(ext));
          publicUrl = uploaded.url;
          remoteUrl = uploaded.url;
          b2Meta = { b2Url: uploaded.url, b2FileId: uploaded.fileId, b2FileName: uploaded.fileName };
        } catch (b2Err) {
          console.warn('[admin-model] B2 upload fallback to Cloudinary:', b2Err?.message || b2Err);
        }
      }
      if (!b2Meta) {
        try {
          if (item.imageData) {
            const cdn = await uploadToCloudinary(item.imageData, 'admin-models', `${safeCat}-${fileName}`);
            if (cdn?.url && !cdn.url.startsWith('/') && !cdn.url.includes('ibb.co')) {
              publicUrl = cdn.url;
              remoteUrl = cdn.url;
              map.models[modelId] = cdn.url;
              mapChanged = true;
            }
          }
        } catch (hostErr) {
          console.warn('[admin-model] Cloudinary upload fallback to local static:', hostErr?.message || hostErr);
        }
      }

      // Persist in MongoDB studio_models so models survive Render redeploys and container restarts
      const modelSeason = String(item.season || req.body.season || '').trim();
      if (db) {
        try {
          const modelUpdate = {
            $set: {
              id: modelId,
              category: safeCat,
              season: modelSeason,
              name: item.name || safeName,
              url: publicUrl,
              remoteUrl,
              ...(b2Meta || {}),
              ...(!remoteUrl && item.imageData ? { dataUrl: item.imageData } : {}),
              deleted: false,
              createdAt: Date.now(),
              updatedAt: new Date().toISOString(),
            },
          };
          if (remoteUrl) {
            modelUpdate.$unset = { dataUrl: '' };
          }
          await db.collection('studio_models').updateOne(
            { id: modelId },
            modelUpdate,
            { upsert: true }
          );
        } catch (dbErr) {
          console.warn('[admin-model] MongoDB save error:', dbErr.message);
        }
      }

      results.push({
        id: modelId,
        name: item.name || safeName,
        url: publicUrl,
        season: modelSeason,
      });
    }

    if (results.length === 0) {
      return res.status(400).json({ error: 'invalid_image_data', message: 'Could not process any of the provided model images. Please check file format.' });
    }

    if (mapChanged) {
      await saveHosted(map);
    }
    cachedModelCategories = null;
    cachedModelsTime = 0;

    return res.json({
      ok: true,
      category: safeCat,
      count: results.length,
      model: results[0] || null,
      models: results,
    });
  } catch (err) {
    await recordSystemProblem({
      module: 'admin-models',
      severity: 'error',
      userEmail: req.user?.email,
      title: 'Failed to upload studio model',
      message: err.message,
    });
    res.status(500).json({ error: 'upload_model_failed', message: String(err.message || err) });
  }
});

const handleDeleteModelRoute = async (req, res) => {
  try {
    const rawId = req.body?.id || req.query?.id || (typeof req.query === 'string' ? req.query : '');
    let id = typeof rawId === 'string' ? rawId.trim() : '';
    try {
      id = decodeURIComponent(id).trim();
    } catch { }
    id = id.replace(/^\/+/, '').replace(/\/+$/, '');

    if (!id) {
      return res.status(400).json({ error: 'missing_id', message: 'Model id is required.' });
    }

    if (id.includes('..')) {
      return res.status(400).json({ error: 'invalid_id', message: 'Invalid model ID format.' });
    }

    const firstSlash = id.indexOf('/');
    const category = firstSlash !== -1 ? id.slice(0, firstSlash) : 'default';
    const filename = firstSlash !== -1 ? id.slice(firstSlash + 1) : id;

    // 1. Delete from local disk
    const targetFile = path.join(MODELS_DIR, category, filename);
    await fs.unlink(targetFile).catch(() => { });

    // 2. Delete from Storage 2 (B2) & mark permanently deleted in MongoDB studio_models
    try {
      const db = await getMongoDb();
      if (db) {
        const existingModels = await db.collection('studio_models').find({
          $or: [{ id }, { id: `${category}/${filename}` }, { name: filename }]
        }, { projection: { b2FileId: 1, b2FileName: 1 } }).toArray().catch(() => []);
        await Promise.allSettled(
          existingModels
            .filter((m) => m.b2FileId || m.b2FileName)
            .map((m) => b2DeleteFile({ fileId: m.b2FileId || '', fileName: m.b2FileName || '' }))
        );
        await db.collection('studio_models').deleteMany({
          $or: [{ id }, { id: `${category}/${filename}` }, { name: filename }]
        });
        await db.collection('studio_models').updateOne(
          { id },
          {
            $set: {
              id,
              category,
              deleted: true,
              deletedAt: Date.now(),
            },
          },
          { upsert: true }
        );
      }
    } catch (dbErr) {
      console.warn('[admin-model] MongoDB delete error:', dbErr.message);
    }

    // 3. Delete from hosted map
    try {
      const map = await readHosted(true);
      if (map.models?.[id]) {
        delete map.models[id];
        await saveHosted(map);
      }
    } catch { }

    // 4. Invalidate server memory cache immediately
    cachedModelCategories = null;
    cachedModelsTime = 0;

    return res.json({ ok: true, deleted: id });
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).json({ error: 'delete_model_failed', message: String(err.message || err) });
    }
  }
};

app.delete('/api/admin/models', requireAdmin, handleDeleteModelRoute);
app.post('/api/admin/models/delete', requireAdmin, handleDeleteModelRoute);

app.delete('/api/admin/models/category/:category', requireAdmin, async (req, res) => {
  try {
    const rawCat = decodeURIComponent(String(req.params.category || '')).trim();
    const safeCat = rawCat.replace(/[^a-zA-Z0-9 _-]/g, '').trim();
    if (!safeCat || rawCat.includes('..') || rawCat.includes('/') || rawCat.includes('\\')) {
      return res.status(400).json({ error: 'invalid_category', message: 'Invalid category name.' });
    }
    const escapedCat = safeCat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let deletedCount = 0;

    // 1. Delete local disk files in public/models/<safeCat>
    if (!isServerless) {
      const catDir = path.join(MODELS_DIR, safeCat);
      try {
        const files = await fs.readdir(catDir);
        for (const f of files) {
          await fs.unlink(path.join(catDir, f)).catch(() => { });
          deletedCount++;
        }
        await fs.rmdir(catDir).catch(() => { });
      } catch { }
    }

    // 2. Delete B2 files & remove docs in MongoDB studio_models
    const db = await getMongoDb().catch(() => null);
    if (db) {
      const catModels = await db.collection('studio_models').find({
        $or: [
          { category: safeCat },
          { id: { $regex: `^${escapedCat}/` } },
        ],
      }, { projection: { b2FileId: 1, b2FileName: 1 } }).toArray().catch(() => []);
      await Promise.allSettled(
        catModels
          .filter((m) => m.b2FileId || m.b2FileName)
          .map((m) => b2DeleteFile({ fileId: m.b2FileId || '', fileName: m.b2FileName || '' }))
      );
      const delRes = await db.collection('studio_models').deleteMany({
        $or: [
          { category: safeCat },
          { id: { $regex: `^${escapedCat}/` } },
        ],
      }).catch(() => null);
      if (delRes?.deletedCount) deletedCount = Math.max(deletedCount, delRes.deletedCount);
    }

    // 3. Remove matching entries from hosted.models
    try {
      const map = await readHosted(true);
      let changed = false;
      if (map?.models) {
        for (const key of Object.keys(map.models)) {
          if (key.startsWith(`${safeCat}/`)) {
            delete map.models[key];
            changed = true;
          }
        }
      }
      if (changed) await saveHosted(map);
    } catch { }

    // 4. Remove from saved categoryOrder
    try {
      const state = await readState();
      if (Array.isArray(state.categoryOrder) && state.categoryOrder.includes(safeCat)) {
        await patchState({ categoryOrder: state.categoryOrder.filter((c) => c !== safeCat) });
      }
    } catch { }

    cachedModelCategories = null;
    cachedModelsTime = 0;
    return res.json({ ok: true, category: safeCat, deletedCount });
  } catch (err) {
    return res.status(500).json({ error: 'delete_category_failed', message: String(err.message || err) });
  }
});

app.post('/api/admin/models/move', requireAdmin, async (req, res) => {
  try {
    const { id, targetCategory } = req.body || {};
    if (!id || typeof id !== 'string') {
      return res.status(400).json({ error: 'missing_id', message: 'Model id is required.' });
    }
    if (!targetCategory || typeof targetCategory !== 'string') {
      return res.status(400).json({ error: 'missing_category', message: 'Target category is required.' });
    }

    const safeTargetCat = String(targetCategory).replace(/[^a-zA-Z0-9 _-]/g, '').trim();
    if (!safeTargetCat) {
      return res.status(400).json({ error: 'invalid_category', message: 'Target category contains invalid characters.' });
    }

    const parts = id.split('/');
    if (parts.length !== 2 || parts[0].includes('..') || parts[1].includes('..')) {
      return res.status(400).json({ error: 'invalid_id', message: 'Invalid model ID format.' });
    }

    const [oldCat, filename] = parts;
    if (oldCat === safeTargetCat) {
      return res.json({ ok: true, oldId: id, newId: id, targetCategory: safeTargetCat });
    }

    const newId = `${safeTargetCat}/${filename}`;
    const targetDir = path.join(MODELS_DIR, safeTargetCat);
    await fs.mkdir(targetDir, { recursive: true });

    const oldFilePath = path.join(MODELS_DIR, oldCat, filename);
    const newFilePath = path.join(targetDir, filename);

    // 1. Move or copy file on disk if it exists
    try {
      if (fsSync.existsSync(oldFilePath)) {
        await fs.rename(oldFilePath, newFilePath).catch(async () => {
          await fs.copyFile(oldFilePath, newFilePath).catch(() => { });
          await fs.unlink(oldFilePath).catch(() => { });
        });
      }
    } catch { }

    // 2. Update MongoDB studio_models
    try {
      const db = await getMongoDb();
      if (db) {
        const existing = await db.collection('studio_models').findOne({ id });
        if (existing) {
          await db.collection('studio_models').deleteOne({ id });
          await db.collection('studio_models').updateOne(
            { id: newId },
            {
              $set: {
                id: newId,
                category: safeTargetCat,
                name: existing.name || filename.replace(/\.[^.]+$/, ''),
                url: existing.remoteUrl || `/models/${encodeURIComponent(safeTargetCat)}/${encodeURIComponent(filename)}`,
                remoteUrl: existing.remoteUrl || null,
                dataUrl: existing.dataUrl || null,
                deleted: false,
                createdAt: existing.createdAt || Date.now(),
                updatedAt: new Date().toISOString(),
              },
            },
            { upsert: true }
          );
        } else {
          // Built-in repository model: mark old id deleted so it won't appear under old category
          await db.collection('studio_models').updateOne(
            { id },
            { $set: { id, category: oldCat, deleted: true, deletedAt: Date.now() } },
            { upsert: true }
          );
          // And add into target category!
          await db.collection('studio_models').updateOne(
            { id: newId },
            {
              $set: {
                id: newId,
                category: safeTargetCat,
                name: filename.replace(/\.[^.]+$/, ''),
                url: `/models/${encodeURIComponent(safeTargetCat)}/${encodeURIComponent(filename)}`,
                deleted: false,
                createdAt: Date.now(),
                updatedAt: new Date().toISOString(),
              },
            },
            { upsert: true }
          );
        }
      }
    } catch (dbErr) {
      console.warn('[admin-model] MongoDB move error:', dbErr.message);
    }

    // 3. Update hosted.json map
    try {
      const map = await readHosted();
      if (map.models?.[id]) {
        map.models[newId] = map.models[id];
        delete map.models[id];
        await saveHosted(map);
      }
    } catch { }

    // Invalidate cached models
    cachedModelCategories = null;
    cachedModelsTime = 0;

    res.json({ ok: true, oldId: id, newId, targetCategory: safeTargetCat });
  } catch (err) {
    res.status(500).json({ error: 'move_model_failed', message: String(err.message || err) });
  }
});

app.post('/api/admin/models/rename-category', requireAdmin, async (req, res) => {
  try {
    const { oldCategory, newCategory } = req.body || {};
    if (!oldCategory || typeof oldCategory !== 'string' || !oldCategory.trim()) {
      return res.status(400).json({ error: 'missing_old_category', message: 'Old category is required.' });
    }
    if (!newCategory || typeof newCategory !== 'string' || !newCategory.trim()) {
      return res.status(400).json({ error: 'missing_new_category', message: 'New category name is required.' });
    }

    const safeOldCat = String(oldCategory).replace(/[^a-zA-Z0-9 _-]/g, '').trim();
    const safeNewCat = String(newCategory).replace(/[^a-zA-Z0-9 _-]/g, '').trim();

    if (!safeOldCat || !safeNewCat) {
      return res.status(400).json({ error: 'invalid_category_name', message: 'Category name contains invalid characters.' });
    }
    if (safeOldCat === safeNewCat) {
      return res.json({ ok: true, oldCategory: safeOldCat, newCategory: safeNewCat, filesMoved: 0 });
    }

    // 1. Move or merge files on disk
    const oldDir = path.join(MODELS_DIR, safeOldCat);
    const newDir = path.join(MODELS_DIR, safeNewCat);
    await fs.mkdir(newDir, { recursive: true });

    let filesMoved = 0;
    try {
      if (fsSync.existsSync(oldDir)) {
        const files = await fs.readdir(oldDir).catch(() => []);
        for (const f of files) {
          const oldFilePath = path.join(oldDir, f);
          const newFilePath = path.join(newDir, f);
          try {
            await fs.rename(oldFilePath, newFilePath).catch(async () => {
              await fs.copyFile(oldFilePath, newFilePath).catch(() => { });
              await fs.unlink(oldFilePath).catch(() => { });
            });
            filesMoved++;
          } catch (fileErr) {
            console.warn('[rename-category] File move error:', fileErr.message);
          }
        }
        await fs.rmdir(oldDir).catch(() => { });
      }
    } catch (diskErr) {
      console.warn('[rename-category] Disk error:', diskErr.message);
    }

    // 2. Update hosted.json
    try {
      const map = await readHosted();
      if (map.models) {
        let changed = false;
        const oldPrefix = `${safeOldCat}/`;
        for (const [key, val] of Object.entries(map.models)) {
          if (key.startsWith(oldPrefix)) {
            const newKey = `${safeNewCat}/${key.slice(oldPrefix.length)}`;
            map.models[newKey] = val;
            delete map.models[key];
            changed = true;
          }
        }
        if (changed) {
          await saveHosted(map);
        }
      }
    } catch (hostErr) {
      console.warn('[rename-category] Hosted map error:', hostErr.message);
    }

    // 3. Update MongoDB studio_models
    try {
      const db = await getMongoDb();
      if (db) {
        const oldModels = await db.collection('studio_models').find({
          $or: [
            { category: safeOldCat },
            { category: safeOldCat.toLowerCase() },
            { id: new RegExp(`^${safeOldCat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`, 'i') },
          ],
        }).toArray();

        for (const doc of oldModels) {
          const oldId = doc.id || '';
          const parts = oldId.split('/');
          const filename = parts.length > 1 ? parts.slice(1).join('/') : doc.name || 'model';
          const newId = `${safeNewCat}/${filename}`;

          let newUrl = doc.url;
          if (newUrl && typeof newUrl === 'string' && newUrl.includes(`/models/${encodeURIComponent(safeOldCat)}/`)) {
            newUrl = newUrl.replace(`/models/${encodeURIComponent(safeOldCat)}/`, `/models/${encodeURIComponent(safeNewCat)}/`);
          }

          await db.collection('studio_models').deleteOne({ _id: doc._id });
          await db.collection('studio_models').updateOne(
            { id: newId },
            {
              $set: {
                id: newId,
                category: safeNewCat,
                name: doc.name || filename.replace(/\.[^.]+$/, ''),
                url: newUrl,
                remoteUrl: doc.remoteUrl || null,
                dataUrl: doc.dataUrl || null,
                deleted: doc.deleted || false,
                deletedAt: doc.deletedAt || null,
                createdAt: doc.createdAt || Date.now(),
                updatedAt: new Date().toISOString(),
              },
            },
            { upsert: true }
          );
        }
      }
    } catch (dbErr) {
      console.warn('[rename-category] MongoDB update error:', dbErr.message);
    }

    // 4. Invalidate memory cache immediately
    cachedModelCategories = null;
    cachedModelsTime = 0;

    return res.json({
      ok: true,
      oldCategory: safeOldCat,
      newCategory: safeNewCat,
      filesMoved,
    });
  } catch (err) {
    res.status(500).json({ error: 'rename_category_failed', message: String(err.message || err) });
  }
});

app.post('/api/admin/models/season', requireAdmin, async (req, res) => {
  try {
    const { id, season } = req.body || {};
    if (!id || typeof id !== 'string') {
      return res.status(400).json({ error: 'missing_id', message: 'Model id is required.' });
    }
    const cleanSeason = String(season || '').trim();
    const db = await getMongoDb().catch(() => null);
    if (db) {
      await db.collection('studio_models').updateOne(
        { id },
        { $set: { season: cleanSeason, updatedAt: new Date().toISOString() } },
        { upsert: true }
      );
    }
    cachedModelCategories = null;
    cachedModelsTime = 0;
    res.json({ ok: true, id, season: cleanSeason });
  } catch (err) {
    res.status(500).json({ error: 'season_update_failed', message: String(err.message || err) });
  }
});

app.post('/api/admin/models/category-season', requireAdmin, async (req, res) => {
  try {
    const { category, season } = req.body || {};
    if (!category || typeof category !== 'string') {
      return res.status(400).json({ error: 'missing_category', message: 'Category name is required.' });
    }
    const safeCat = String(category).replace(/[^a-zA-Z0-9 _-]/g, '').trim();
    const cleanSeason = String(season || '').trim();
    const db = await getMongoDb().catch(() => null);
    if (!db) {
      return res.status(500).json({ error: 'db_unavailable', message: 'Database unavailable.' });
    }
    const now = new Date().toISOString();
    const resDb = await db.collection('studio_models').updateMany(
      { category: safeCat, deleted: { $ne: true } },
      { $set: { season: cleanSeason, updatedAt: now } }
    );
    // Also ensure any built-in disk models in public/models/<category> get their season updated
    try {
      const diskFiles = (await fs.readdir(path.join(MODELS_DIR, safeCat)).catch(() => [])).filter((f) =>
        /\.(webp|png|jpe?g)$/i.test(f)
      );
      if (diskFiles.length > 0) {
        const bulk = diskFiles.map((f) => ({
          updateOne: {
            filter: { id: `${safeCat}/${f}` },
            update: {
              $set: { season: cleanSeason, category: safeCat, updatedAt: now },
              $setOnInsert: {
                id: `${safeCat}/${f}`,
                name: f.replace(/\.[^.]+$/, ''),
                url: `/models/${encodeURIComponent(safeCat)}/${encodeURIComponent(f)}`,
                deleted: false,
              },
            },
            upsert: true,
          },
        }));
        await db.collection('studio_models').bulkWrite(bulk, { ordered: false });
      }
    } catch { }
    cachedModelCategories = null;
    cachedModelsTime = 0;
    res.json({ ok: true, category: safeCat, season: cleanSeason, modifiedCount: resDb.modifiedCount });
  } catch (err) {
    res.status(500).json({ error: 'category_season_failed', message: String(err.message || err) });
  }
});

app.post('/api/admin/seasons', requireAdmin, async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) {
      return res.status(400).json({ error: 'invalid_name', message: 'Season name is required.' });
    }
    const state = await readState();
    const currentSeasons = Array.isArray(state.seasons) && state.seasons.length > 0 ? [...state.seasons] : ['Summer', 'Winter'];
    if (!currentSeasons.some((s) => s.toLowerCase() === name.toLowerCase())) {
      currentSeasons.push(name);
      await patchState({ seasons: currentSeasons });
    }
    res.json({ ok: true, seasons: currentSeasons });
  } catch (err) {
    res.status(500).json({ error: 'create_season_failed', message: String(err.message || err) });
  }
});

app.post('/api/admin/models/reorder-categories', requireAdmin, async (req, res) => {
  try {
    const { orderedCategories } = req.body || {};
    if (!Array.isArray(orderedCategories)) {
      return res.status(400).json({ error: 'invalid_order', message: 'orderedCategories array is required.' });
    }
    const categoryOrder = orderedCategories.map((c) => String(c || '').trim()).filter(Boolean);
    await patchState({ categoryOrder });
    cachedModelCategories = null;
    cachedModelsTime = 0;
    res.json({ ok: true, categoryOrder });
  } catch (err) {
    res.status(500).json({ error: 'reorder_categories_failed', message: String(err.message || err) });
  }
});

app.get('/api/models/asset', async (req, res) => {
  try {
    const id = String(req.query.id || '').trim();
    if (!id || id.includes('..')) {
      return res.status(400).json({ error: 'invalid_id' });
    }
    const parts = id.split('/');
    if (parts.length === 2) {
      const candidatePaths = [
        path.join(MODELS_DIR, parts[0], parts[1]),
        path.join('/tmp', 'models', parts[0], parts[1]),
      ];
      for (const p of candidatePaths) {
        try {
          const buf = await fs.readFile(p);
          const ext = path.extname(parts[1]).toLowerCase();
          const mime = ext === '.webp' ? 'image/webp' : ext === '.png' ? 'image/png' : 'image/jpeg';
          res.setHeader('Content-Type', mime);
          res.setHeader('Cache-Control', 'public, max-age=2592000');
          return res.send(buf);
        } catch { }
      }
    }
    const db = await getMongoDb().catch(() => null);
    if (db) {
      const baseName = parts.length > 1 ? parts[1] : id;
      const stem = baseName.replace(/\.[^.]+$/, '');
      const doc = await db.collection('studio_models').findOne({
        deleted: { $ne: true },
        $or: [{ id }, { id: baseName }, ...(stem ? [{ name: stem }] : [])],
      });
      if (doc?.dataUrl && typeof doc.dataUrl === 'string') {
        const match = /^data:([^;]+);base64,(.*)$/is.exec(doc.dataUrl.trim());
        if (match) {
          res.setHeader('Content-Type', match[1]);
          res.setHeader('Cache-Control', 'public, max-age=2592000');
          return res.send(Buffer.from(match[2], 'base64'));
        }
      }
      if (doc?.remoteUrl && /^https?:\/\//i.test(doc.remoteUrl)) {
        return res.redirect(302, doc.remoteUrl);
      }
      if (doc?.url && doc.url.startsWith('/models/')) {
        return res.redirect(302, doc.url);
      }
    }
    if (parts.length === 2) {
      return res.redirect(302, `/models/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}`);
    }
    return res.status(404).json({ error: 'model_not_found' });
  } catch (err) {
    return res.status(500).json({ error: 'model_asset_failed', message: String(err?.message || err) });
  }
});

app.get('/api/models', async (req, res) => {
  const forceFresh = String(req.query?.fresh || '') === '1';
  res.setHeader('Cache-Control', forceFresh ? 'no-store' : 'public, max-age=300, s-maxage=300, stale-while-revalidate=600');
  const categories = await listModels(forceFresh);
  const state = await readState();
  const seasons = Array.isArray(state.seasons) && state.seasons.length > 0 ? state.seasons : ['Summer', 'Winter'];
  res.json({ categories, seasons });
});

app.get('/api/uploads', async (req, res) => {
  try {
    if (!req.user) {
      return res.json({ items: [] });
    }
    const currentUserId = String(req.user._id || req.user.id || '');
    const currentUserEmail = (req.user.email || '').toLowerCase().trim();
    const canViewAll = Boolean(
      req.user.isAdmin ||
      req.user.role === 'admin' ||
      req.user.features?.canViewAllAssets ||
      req.user.canViewAllAssets
    );

    const hosted = await readHosted();
    const diskFiles = canViewAll ? await fs.readdir(UPLOADS).catch(() => []) : [];
    const itemsMap = new Map();

    // 1. From MongoDB user_uploads (persists across Render deploys, exclude heavy dataUrl)
    try {
      const db = await getMongoDb();
      if (db) {
        const uploadQuery = { deleted: { $ne: true } };
        if (!canViewAll) {
          const emailRegex = currentUserEmail ? new RegExp(`^${currentUserEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') : null;
          uploadQuery.$or = [
            { userId: currentUserId },
            ...(emailRegex ? [{ userEmail: emailRegex }] : []),
          ];
        }
        const dbUploads = await db
          .collection('user_uploads')
          .find(uploadQuery, { projection: { dataUrl: 0 } })
          .sort({ createdAt: -1 })
          .limit(25000)
          .toArray();
        for (const u of dbUploads) {
          if (u.deleted) continue;
          const resolvedUrl = u.remoteUrl || u.url || `/uploads/${encodeURIComponent(u.id || '')}`;
          itemsMap.set(u.id || u.url, {
            id: u.id || u.url,
            name: u.name || (u.kind === 'model' ? 'Uploaded Model' : 'Uploaded Garment'),
            url: resolvedUrl,
            kind: u.kind || (String(u.id || '').startsWith('model') ? 'model' : 'cloth'),
            at: u.createdAt || Date.now(),
          });
        }
      }
    } catch { }

    // 2. From uploadSets (Saved outfit sets from My Sets)
    try {
      const setList = await readUploadSets();
      for (const s of setList) {
        if (!canViewAll) {
          const sUid = String(s.userId || '');
          const sEmail = String(s.userEmail || '').toLowerCase().trim();
          const owns = (sUid && sUid === currentUserId) || (sEmail && currentUserEmail && sEmail === currentUserEmail);
          if (!owns) continue;
        }
        if (s.clothUrl && !itemsMap.has(s.clothUrl)) {
          itemsMap.set(s.clothUrl, {
            id: s.id || s.clothUrl,
            name: s.clothName || 'Studio Garment',
            url: s.clothUrl,
            kind: 'cloth',
            at: s.createdAt || Date.now(),
          });
        }
        if (s.modelUrl && !itemsMap.has(s.modelUrl)) {
          itemsMap.set(s.modelUrl, {
            id: s.id || s.modelUrl,
            name: s.modelName || 'Studio Model',
            url: s.modelUrl,
            kind: 'model',
            at: s.createdAt || Date.now(),
          });
        }
      }
    } catch { }

    // 3. From local disk and hosted map (only when user has All Assets / Admin access)
    const allFilesSet = canViewAll ? new Set([...diskFiles, ...Object.keys(hosted.uploads || {})]) : new Set();
    for (const file of allFilesSet) {
      const remote = hosted.uploads?.[file];
      const localUrl = `/uploads/${file}`;
      const urlToUse = remote || localUrl;
      if (!itemsMap.has(urlToUse) && !itemsMap.has(localUrl)) {
        itemsMap.set(urlToUse, {
          id: file,
          name: file,
          url: urlToUse,
          kind: file.startsWith('model') ? 'model' : 'cloth',
          at: Date.now(),
        });
      }
    }

    const diskFilesSet = new Set(diskFiles);
    const items = Array.from(itemsMap.values())
      .filter((it) => {
        if (!it || !it.url) return false;
        const u = String(it.url);
        if (u.startsWith('http://') || u.startsWith('https://') || u.startsWith('data:')) return true;
        if (u.startsWith('/uploads/')) {
          const fname = path.basename(u);
          return diskFilesSet.has(fname);
        }
        return true;
      })
      .sort((a, b) => b.at - a.at);
    res.json({ items });
  } catch {
    res.json({ items: [] });
  }
});

async function findUploadFilter(rawId) {
  let file = String(rawId || '').trim();
  try { file = decodeURIComponent(file).trim(); } catch { }
  if (!file || file.includes('..')) return { file: '', orFilters: [], isSafeFilename: false };
  const isSafeFilename = !file.includes('/') && !file.includes('\\');
  const orFilters = [{ id: file }, { url: file }, { remoteUrl: file }];
  if (/^[0-9a-fA-F]{24}$/.test(file)) {
    try { orFilters.push({ _id: new ObjectId(file) }); } catch { }
  }
  return { file, orFilters, isSafeFilename };
}

function userOwnsUpload(doc, reqUser, admin) {
  if (admin) return true;
  if (!doc || !reqUser) return false;
  const uid = String(reqUser._id || reqUser.id || '');
  const uEmail = String(reqUser.email || '').toLowerCase().trim();
  const docUid = String(doc.userId || '');
  const docEmail = String(doc.userEmail || '').toLowerCase().trim();
  return Boolean((uid && docUid && docUid === uid) || (uEmail && docEmail && docEmail === uEmail));
}

async function deleteUploadById(rawId, { db, reqUser, admin, permanent = false }) {
  const { file, orFilters, isSafeFilename } = await findUploadFilter(rawId);
  if (!file) return { status: 400, error: 'bad_id', message: 'Invalid file name.' };

  const now = Date.now();
  const deletedBy = reqUser?.email || String(reqUser?._id || 'user');
  if (db) {
    const docs = await db.collection('user_uploads').find({ $or: orFilters }).toArray().catch(() => []);
    if (docs.length === 0) {
      if (!admin) return { status: 404, error: 'not_found', message: 'Upload not found.' };
      if (!permanent && isSafeFilename) {
        await db.collection('user_uploads').updateOne(
          { id: file },
          { $set: { id: file, deleted: true, deletedAt: now, deletedBy } },
          { upsert: true }
        );
      }
    } else {
      for (const d of docs) {
        if (!userOwnsUpload(d, reqUser, admin)) {
          return { status: 403, error: 'forbidden', message: 'You do not have permission to delete this upload.' };
        }
      }
      if (permanent) {
        await Promise.allSettled(docs.map((d) => (d.remoteUrl ? destroyCloudinaryByUrl(d.remoteUrl) : Promise.resolve())));
        await db.collection('user_uploads').deleteMany({ _id: { $in: docs.map((d) => d._id) } });
      } else {
        await db.collection('user_uploads').updateMany(
          { _id: { $in: docs.map((d) => d._id) } },
          { $set: { deleted: true, deletedAt: now, deletedBy } }
        );
      }
    }
  } else if (!admin) {
    return { status: 503, error: 'db_unavailable', message: 'Database unavailable.' };
  }

  if (isSafeFilename) {
    await fs.unlink(path.join(UPLOADS, file)).catch(() => { });
  }
  try {
    const hosted = await readHosted();
    if (hosted.uploads?.[file]) {
      delete hosted.uploads[file];
      await saveHosted(hosted);
    }
  } catch { /* non-fatal */ }
  return { status: 200, ok: true, deleted: file, permanent, inBin: !permanent };
}

app.delete('/api/uploads/:id', auth.requireUser, async (req, res) => {
  try {
    const admin = (await isAdmin(req)) || req.user?.isAdmin || req.user?.role === 'admin';
    const permanent = req.query?.permanent === 'true' || req.body?.permanent === true;
    const db = await getMongoDb().catch(() => null);
    const result = await deleteUploadById(req.params.id, { db, reqUser: req.user, admin, permanent });
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error, message: result.message });
    }
    res.json({ ok: true, deleted: result.deleted, permanent: result.permanent, inBin: result.inBin });
  } catch (error) {
    res.status(500).json({ error: 'delete_failed', message: String(error.message || error) });
  }
});

app.post('/api/uploads/batch-delete', auth.requireUser, async (req, res) => {
  try {
    const { ids, permanent = false } = req.body || {};
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 200) {
      return res.status(400).json({ error: 'invalid_ids', message: 'ids must be an array of 1 to 200 items.' });
    }
    const admin = (await isAdmin(req)) || req.user?.isAdmin || req.user?.role === 'admin';
    const db = await getMongoDb().catch(() => null);
    const deleted = [];
    const failed = [];
    for (const id of ids) {
      const r = await deleteUploadById(id, { db, reqUser: req.user, admin, permanent: Boolean(permanent) });
      if (r.ok) deleted.push(r.deleted);
      else failed.push({ id, error: r.error, message: r.message });
    }
    res.json({ ok: true, deleted, failed, count: deleted.length, permanent: Boolean(permanent) });
  } catch (error) {
    res.status(500).json({ error: 'batch_delete_failed', message: String(error.message || error) });
  }
});

/* ---------------------------------------------------- Public Drop Link API */
const RESERVED_SHARE_SLUGS = new Set([
  'design', 'admin', 'login', 'register', 'pricing', 'about', 'contact', 'terms',
  'bulk-studio', 'api', 'share', 'assets', 'logos', 'models', 'garment-options',
  'hosted', 'generated', 'uploads', 'fonts', 'robots.txt', 'sitemap.xml',
  'manifest.webmanifest', 'sw.js',
]);
const SHARE_TOKEN_RE = /^(?:[a-f0-9]{16,64}|[a-z0-9][a-z0-9-]{0,58}-[a-f0-9]{6})$/i;

function buildShareSlug(title) {
  const base = String(title || 'image')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'image';
  const suffix = crypto.randomBytes(3).toString('hex');
  const candidate = `${base}-${suffix}`;
  return RESERVED_SHARE_SLUGS.has(candidate) ? `item-${candidate}` : candidate;
}

async function generateUniqueShareToken(db, title) {
  for (let i = 0; i < 4; i++) {
    const tok = buildShareSlug(title);
    const exists = await db.collection('share_links').findOne({ token: tok }, { projection: { _id: 1 } }).catch(() => null);
    if (!exists) return tok;
  }
  return buildShareSlug(`${title || 'image'}-${Date.now().toString(36).slice(-3)}`);
}

async function preferB2UrlForShareItem(db, item) {
  if (!item?.id || !db) return item;
  try {
    const gen = await db.collection('generations').findOne({ id: item.id }, { projection: { b2Url: 1 } });
    if (gen?.b2Url && /^https?:\/\//i.test(gen.b2Url)) {
      return { ...item, url: gen.b2Url };
    }
  } catch { }
  return item;
}

app.post('/api/share-links', auth.requireUser, async (req, res) => {
  try {
    const rawItems = req.body?.items;
    if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 50) {
      return res.status(400).json({ error: 'invalid_items', message: 'items must be an array of 1 to 50 entries.' });
    }
    const db = await getMongoDb();
    if (!db) {
      return res.status(503).json({ error: 'db_unavailable', message: 'Database unavailable.' });
    }
    const items = [];
    for (const it of rawItems) {
      if (!it || typeof it !== 'object') {
        return res.status(400).json({ error: 'invalid_item', message: 'Each item must be an object with a valid url.' });
      }
      const url = String(it.url || '').trim();
      if (!url || !(/^(https?:\/\/|\/)/i.test(url))) {
        return res.status(400).json({ error: 'invalid_url', message: 'Each item url must start with http://, https://, or /.' });
      }
      const cleanItem = {
        url,
        ...(it.title !== undefined ? { title: String(it.title).slice(0, 200) } : {}),
        ...(it.id !== undefined ? { id: String(it.id).slice(0, 120) } : {}),
      };
      items.push(await preferB2UrlForShareItem(db, cleanItem));
    }
    const token = await generateUniqueShareToken(db, items[0]?.title || 'pixeljadu');
    const ownerId = String(req.user._id || req.user.id || '');
    const ownerEmail = String(req.user.email || '').toLowerCase().trim();
    const createdAt = Date.now();
    await db.collection('share_links').insertOne({ token, items, ownerId, ownerEmail, createdAt });
    res.json({ ok: true, token, sharePath: '/' + token, items });
  } catch (err) {
    res.status(500).json({ error: 'share_create_failed', message: err.message });
  }
});

app.post('/api/share-links/batch', auth.requireUser, async (req, res) => {
  try {
    const rawItems = req.body?.items;
    if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 50) {
      return res.status(400).json({ error: 'invalid_items', message: 'items must be an array of 1 to 50 entries.' });
    }
    const db = await getMongoDb();
    if (!db) {
      return res.status(503).json({ error: 'db_unavailable', message: 'Database unavailable.' });
    }
    const ownerId = String(req.user._id || req.user.id || '');
    const ownerEmail = String(req.user.email || '').toLowerCase().trim();
    const createdAt = Date.now();
    const docs = [];
    const links = [];
    for (const it of rawItems) {
      if (!it || typeof it !== 'object') {
        return res.status(400).json({ error: 'invalid_item', message: 'Each item must be an object with a valid url.' });
      }
      const url = String(it.url || '').trim();
      if (!url || !(/^(https?:\/\/|\/)/i.test(url))) {
        return res.status(400).json({ error: 'invalid_url', message: 'Each item url must start with http://, https://, or /.' });
      }
      const cleanItem = await preferB2UrlForShareItem(db, {
        url,
        ...(it.title !== undefined ? { title: String(it.title).slice(0, 200) } : {}),
        ...(it.id !== undefined ? { id: String(it.id).slice(0, 120) } : {}),
      });
      const token = await generateUniqueShareToken(db, cleanItem.title || 'pixeljadu');
      docs.push({ token, items: [cleanItem], ownerId, ownerEmail, createdAt });
      links.push({ token, sharePath: '/' + token, item: cleanItem });
    }
    await db.collection('share_links').insertMany(docs, { ordered: true });
    res.json({ ok: true, links });
  } catch (err) {
    res.status(500).json({ error: 'share_batch_failed', message: err.message });
  }
});

app.get('/api/share-links/:token', async (req, res) => {
  try {
    const token = String(req.params.token || '').trim().toLowerCase();
    if (!SHARE_TOKEN_RE.test(token)) {
      return res.status(404).json({ error: 'not_found' });
    }
    const db = await getMongoDb();
    if (!db) {
      return res.status(503).json({ error: 'db_unavailable' });
    }
    const doc = await db.collection('share_links').findOne(
      { token },
      { projection: { _id: 0, token: 1, items: 1, createdAt: 1 } }
    );
    if (!doc) {
      return res.status(404).json({ error: 'not_found' });
    }
    // Upgrade resolved share link items to Storage 2 (B2) automatically if mirrored later
    const hydrated = await Promise.all((doc.items || []).map((it) => preferB2UrlForShareItem(db, it)));
    res.set('Cache-Control', 'public, max-age=300, s-maxage=300, stale-while-revalidate=600');
    res.json({ token: doc.token, items: hydrated, createdAt: doc.createdAt });
  } catch (err) {
    res.status(500).json({ error: 'share_fetch_failed', message: err.message });
  }
});

app.delete('/api/share-links/:token', auth.requireUser, async (req, res) => {
  try {
    const token = String(req.params.token || '').trim().toLowerCase();
    if (!SHARE_TOKEN_RE.test(token)) {
      return res.status(404).json({ error: 'not_found' });
    }
    const db = await getMongoDb();
    if (!db) {
      return res.status(503).json({ error: 'db_unavailable' });
    }
    const doc = await db.collection('share_links').findOne({ token });
    if (!doc) {
      return res.status(404).json({ error: 'not_found' });
    }
    const admin = (await isAdmin(req)) || req.user?.isAdmin || req.user?.role === 'admin';
    const uid = String(req.user._id || req.user.id || '');
    const uEmail = String(req.user.email || '').toLowerCase().trim();
    const isOwner = Boolean((uid && doc.ownerId === uid) || (uEmail && doc.ownerEmail === uEmail));
    if (!isOwner && !admin) {
      return res.status(403).json({ error: 'forbidden', message: 'You do not have permission to delete this share link.' });
    }
    await db.collection('share_links').deleteOne({ token });
    res.json({ ok: true, deleted: token });
  } catch (err) {
    res.status(500).json({ error: 'share_delete_failed', message: err.message });
  }
});

/* ------------------------------------------- Brand Presets (Text + Logo Angle Memory) & Font Detection */
const CURATED_BRAND_FONTS = [
  'Oswald',
  'Bebas Neue',
  'Anton',
  'Barlow Condensed',
  'Teko',
  'Russo One',
  'Rajdhani',
  'Montserrat',
  'Black Ops One',
  'Playfair Display',
  'Pacifico',
  'Inter',
];

app.get('/api/brand-presets', auth.requireUser, async (req, res) => {
  try {
    const db = await getMongoDb();
    if (!db) return res.status(503).json({ error: 'db_unavailable', message: 'Database unavailable.' });
    const kind = typeof req.query?.kind === 'string' ? req.query.kind.trim() : '';
    const ownerEmail = String(req.user.email || '').toLowerCase().trim();
    const ownerId = String(req.user._id || req.user.id || '').trim();
    const clauses = [{ shared: true }];
    if (ownerId) clauses.push({ ownerId });
    if (ownerEmail) clauses.push({ ownerEmail });
    const filter = {
      $or: clauses,
      ...(kind && ['text', 'angle', 'logo'].includes(kind) ? { kind } : {}),
    };
    const items = await db
      .collection('brand_presets')
      .find(filter, { projection: { _id: 0 } })
      .sort({ updatedAt: -1 })
      .limit(200)
      .toArray();
    res.json({ ok: true, items });
  } catch (err) {
    console.error('[brand-presets] fetch failed:', err?.message);
    res.status(500).json({ error: 'brand_presets_fetch_failed', message: 'Failed to load presets.' });
  }
});

app.post('/api/brand-presets', auth.requireUser, async (req, res) => {
  try {
    const { id, kind, name, payload, shared = false } = req.body || {};
    if (!['text', 'angle', 'logo'].includes(kind)) {
      return res.status(400).json({ error: 'invalid_kind', message: 'kind must be text, angle, or logo.' });
    }
    const cleanName = String(name || '').trim().slice(0, 80);
    if (!cleanName) {
      return res.status(400).json({ error: 'name_required', message: 'Preset name is required.' });
    }
    if (!payload || typeof payload !== 'object') {
      return res.status(400).json({ error: 'invalid_payload', message: 'Preset payload object is required.' });
    }
    if (JSON.stringify(payload).length > 32768) {
      return res.status(413).json({ error: 'payload_too_large', message: 'Preset payload exceeds 32 KB limit.' });
    }
    const db = await getMongoDb();
    if (!db) return res.status(503).json({ error: 'db_unavailable', message: 'Database unavailable.' });
    const ownerId = String(req.user._id || req.user.id || '').trim();
    const ownerEmail = String(req.user.email || '').toLowerCase().trim();
    const presetId = typeof id === 'string' && id.trim() ? id.trim().slice(0, 80) : `${kind}_${crypto.randomBytes(6).toString('hex')}`;
    const now = Date.now();
    const doc = {
      id: presetId,
      kind,
      name: cleanName,
      payload,
      shared: Boolean(shared && (req.user.isAdmin || req.user.role === 'admin')),
      ownerId,
      ownerEmail,
      updatedAt: now,
    };
    await db.collection('brand_presets').updateOne(
      { id: presetId, ownerId },
      { $set: doc, $setOnInsert: { createdAt: now } },
      { upsert: true }
    );
    res.json({ ok: true, item: doc });
  } catch (err) {
    console.error('[brand-presets] save failed:', err?.message);
    res.status(500).json({ error: 'brand_preset_save_failed', message: 'Failed to save preset.' });
  }
});

app.delete('/api/brand-presets/:id', auth.requireUser, async (req, res) => {
  try {
    const presetId = String(req.params.id || '').trim();
    if (!presetId) return res.status(400).json({ error: 'invalid_id' });
    const db = await getMongoDb();
    if (!db) return res.status(503).json({ error: 'db_unavailable', message: 'Database unavailable.' });
    const ownerId = String(req.user._id || req.user.id || '').trim();
    const isAdminUser = Boolean(req.user.isAdmin || req.user.role === 'admin');
    const del = await db.collection('brand_presets').deleteOne(isAdminUser ? { id: presetId } : { id: presetId, ownerId });
    if (!del.deletedCount) return res.status(404).json({ error: 'not_found' });
    res.json({ ok: true, deleted: presetId });
  } catch (err) {
    console.error('[brand-presets] delete failed:', err?.message);
    res.status(500).json({ error: 'brand_preset_delete_failed', message: 'Failed to delete preset.' });
  }
});

app.post('/api/detect-text-font', auth.requireUser, async (req, res) => {
  try {
    const { image } = req.body || {};
    if (!image || typeof image !== 'string') {
      return res.status(400).json({ error: 'image_required', message: 'Garment image URL or data URL is required.' });
    }
    const state = await readState();
    const apiKey = String(state.googleApiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
    if (!apiKey) {
      return res.status(503).json({ error: 'gemini_not_configured', message: 'Gemini API key is not configured in Admin settings.' });
    }
    let dataUrl = image.trim();
    if (/^https?:\/\//i.test(dataUrl)) {
      let parsedImgUrl;
      try {
        parsedImgUrl = new URL(dataUrl);
      } catch {
        return res.status(400).json({ error: 'invalid_url', message: 'Invalid image URL.' });
      }
      if (!['http:', 'https:'].includes(parsedImgUrl.protocol) || isBlockedSsrfHost(parsedImgUrl.hostname)) {
        return res.status(403).json({ error: 'forbidden_url', message: 'URL host is not allowed.' });
      }
      const imgRes = await fetch(parsedImgUrl.toString(), { redirect: 'manual', signal: AbortSignal.timeout(10000) });
      if (imgRes.status >= 300 && imgRes.status < 400) {
        return res.status(400).json({ error: 'redirect_blocked', message: 'Image redirects are not allowed.' });
      }
      if (!imgRes.ok) return res.status(400).json({ error: 'image_fetch_failed', message: 'Could not read garment image.' });
      const mime = (imgRes.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!/^image\/(png|jpe?g|webp|gif)$/i.test(mime)) {
        return res.status(400).json({ error: 'invalid_content_type', message: 'URL did not return a supported image.' });
      }
      const contentLen = Number(imgRes.headers.get('content-length') || 0);
      if (contentLen > 8 * 1024 * 1024) {
        return res.status(413).json({ error: 'image_too_large', message: 'Image exceeds 8 MB limit.' });
      }
      const buf = Buffer.from(await imgRes.arrayBuffer());
      if (buf.length > 8 * 1024 * 1024) {
        return res.status(413).json({ error: 'image_too_large', message: 'Image exceeds 8 MB limit.' });
      }
      dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
    }
    const match = /^data:(image\/[a-z0-9+.-]+);base64,(.+)$/i.exec(dataUrl);
    if (!match) {
      return res.status(400).json({ error: 'invalid_image', message: 'Invalid image format.' });
    }
    const prompt = `Analyze any printed/embroidered text visible on this sportswear garment.
Respond ONLY with strict valid JSON (no markdown):
{
  "text": "exact visible text with \\n for multiple lines, or empty string if none",
  "colorHex": "#FFFFFF",
  "outlineColor": "",
  "outlineWidth": 0,
  "uppercase": true,
  "bold": true,
  "italic": false,
  "letterSpacing": 2,
  "styleTags": ["condensed", "athletic"],
  "suggestedFonts": ["top 3 closest fonts from: ${CURATED_BRAND_FONTS.join(', ')}"]
}`;
    const payload = {
      contents: [
        {
          parts: [
            { text: prompt },
            { inline_data: { mime_type: match[1], data: match[2].replace(/\s+/g, '') } },
          ],
        },
      ],
      generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
    };
    const { ok, status, data } = await callGeminiModel('gemini-2.5-flash', apiKey, payload, AbortSignal.timeout(20000));
    if (!ok) {
      const msg = data?.error?.message || `Font detection failed (HTTP ${status})`;
      return res.status(status === 429 ? 429 : 502).json({ error: 'detect_failed', message: msg });
    }
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
    let parsed = {};
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      parsed = {};
    }
    const suggested = Array.isArray(parsed.suggestedFonts)
      ? parsed.suggestedFonts.filter((f) => CURATED_BRAND_FONTS.includes(f)).slice(0, 3)
      : [];
    res.json({
      ok: true,
      text: String(parsed.text || ''),
      colorHex: /^#[0-9a-f]{6}$/i.test(String(parsed.colorHex || '')) ? String(parsed.colorHex) : '#FFFFFF',
      outlineColor: /^#[0-9a-f]{6}$/i.test(String(parsed.outlineColor || '')) ? String(parsed.outlineColor) : '',
      outlineWidth: Math.max(0, Math.min(10, Number(parsed.outlineWidth) || 0)),
      uppercase: parsed.uppercase !== false,
      bold: parsed.bold !== false,
      italic: Boolean(parsed.italic),
      letterSpacing: Math.max(-2, Math.min(16, Number(parsed.letterSpacing) || 2)),
      styleTags: Array.isArray(parsed.styleTags) ? parsed.styleTags.slice(0, 6).map(String) : [],
      suggestedFonts: suggested.length > 0 ? suggested : ['Oswald', 'Bebas Neue', 'Montserrat'],
    });
  } catch (err) {
    res.status(500).json({ error: 'detect_text_font_failed', message: err.message });
  }
});

/** Push bytes to imgbb so the render provider can fetch a public URL.
 *  Returns null when no key is configured; throws only when the host says no. */
async function hostImage(buffer, name) {
  const state = await readState();
  const key = String(state.imgbbKey || process.env.IMGBB_KEY || '').trim();
  if (!key) return null;

  const body = new URLSearchParams({
    key,
    image: buffer.toString('base64'),
    name: String(name || 'shivnaresh').replace(/\.[^.]+$/, '').slice(0, 60),
  });
  const response = await fetch(IMGBB, { method: 'POST', body });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data?.data?.url) {
    const reason = data?.error?.message || `image host rejected the upload (${response.status})`;
    throw new Error(reason);
  }
  return {
    url: data.data.url,
    thumb: data.data.thumb?.url || data.data.url,
    viewer: data.data.url_viewer || data.data.url,
  };
}

/* ---------------------------------------------------------- imgbb sync
   Uploads already go straight to imgbb. This pushes everything that was
   created before, or produced by the render service, so all of it survives
   the local disk and the provider's 3-day links. */
const syncJob = { running: false, total: 0, done: 0, failed: 0, startedAt: 0, finishedAt: 0, message: '' };

async function* walkImages(dir) {
  let entries = [];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walkImages(full);
    else if (/\.(webp|png|jpe?g)$/i.test(entry.name)) yield full;
  }
}

async function syncImagesToHost() {
  if (syncJob.running) return;
  Object.assign(syncJob, { running: true, total: 0, done: 0, failed: 0, startedAt: Date.now(), finishedAt: 0, message: '' });

  const hosted = await readHosted();
  const queue = [];
  for await (const file of walkImages(MODELS_DIR)) {
    queue.push({ kind: 'models', key: path.relative(MODELS_DIR, file).split(path.sep).join('/'), file });
  }
  for await (const file of walkImages(GENERATED)) {
    queue.push({ kind: 'generated', key: path.basename(file), file });
  }

  const pending = queue.filter((item) => !hosted[item.kind]?.[item.key]);
  syncJob.total = pending.length;

  for (const item of pending) {
    try {
      const buffer = await fs.readFile(item.file);
      const ext = path.extname(item.file).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg';
      const cdn = await uploadToCloudinary(`data:${ext};base64,${buffer.toString('base64')}`, 'sync', item.kind).catch(() => null);
      const permanentUrl = (cdn?.secure_url && cdn.secure_url.includes('res.cloudinary.com')) ? cdn.secure_url : '';
      if (!permanentUrl) throw new Error('Cloudinary upload failed or not configured');
      if (!hosted[item.kind]) hosted[item.kind] = {};
      hosted[item.kind][item.key] = permanentUrl;
      await saveHosted(hosted);
      syncJob.done += 1;
    } catch (error) {
      syncJob.failed += 1;
      syncJob.message = String(error.message || error);
    }
    /* the free endpoint is rate limited — pace it */
    await new Promise((resolve) => setTimeout(resolve, 400));
  }

  syncJob.running = false;
  syncJob.finishedAt = Date.now();
}

app.get('/api/admin/host', requireAdmin, async (_req, res) => {
  const hosted = await readHosted();
  const models = (await listModels()).flatMap((group) => group.items);
  let generatedFiles = [];
  try {
    generatedFiles = (await fs.readdir(GENERATED)).filter((f) => /\.(png|jpe?g|webp)$/i.test(f));
  } catch {
    /* none yet */
  }

  res.json({
    running: syncJob.running,
    total: syncJob.total,
    done: syncJob.done,
    failed: syncJob.failed,
    message: syncJob.message,
    finishedAt: syncJob.finishedAt,
    models: {
      total: models.length,
      hosted: models.filter((item) => hosted.models?.[item.id]).length,
    },
    generated: {
      total: generatedFiles.length,
      hosted: generatedFiles.filter((f) => hosted.generated?.[f]).length,
    },
  });
});

app.post('/api/admin/host', requireAdmin, async (_req, res) => {
  if (syncJob.running) return res.json({ started: false, running: true });
  void syncImagesToHost();
  res.json({ started: true, running: true });
});

app.get('/api/cloudinary-signature', auth.requireUser, async (_req, res) => {
  try {
    const { configured, cloudName, apiKey, apiSecret } = await getCloudinaryConfig();
    if (!configured) {
      return res.json({ configured: false });
    }
    const usage = await getCloudinaryUsageStatus().catch(() => ({ cutoffActive: false }));
    if (usage?.cutoffActive) {
      return res.json({
        configured: false,
        cutoffActive: true,
        reason: `Cloudinary auto-cutoff guard active (${usage.creditsUsed}/${usage.creditsLimit || 25} credits, limit ${CLOUDINARY_CUTOFF_CREDITS})`,
      });
    }
    const timestamp = Math.floor(Date.now() / 1000);
    const folder = 'shivnaresh/uploads';
    const signature = crypto.createHash('sha1').update(`folder=${folder}&timestamp=${timestamp}${apiSecret}`).digest('hex');
    res.json({ configured: true, cloudName, apiKey, timestamp, signature, folder });
  } catch (error) {
    res.status(500).json({ configured: false, error: String(error?.message || error) });
  }
});

app.post('/api/upload', auth.requireUser, async (req, res) => {
  try {
    const { name = 'upload', dataUrl, url: directUrl, thumbUrl: directThumbUrl = '', kind = 'cloth', skipTempRecord = false, sync = false } = req.body || {};

    // Direct HTTPS URL upload (e.g. client-side direct Cloudinary upload)
    if (typeof directUrl === 'string' && /^https:\/\//i.test(directUrl.trim()) && !dataUrl) {
      const cleanUrl = directUrl.trim();
      const cleanThumb = typeof directThumbUrl === 'string' && /^https:\/\//i.test(directThumbUrl.trim()) ? directThumbUrl.trim() : '';
      const extMatch = /\.([a-z0-9]{3,4})(?:[?#]|$)/i.exec(cleanUrl);
      const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : '.jpg';
      const file = `${kind}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}${ext}`;
      if (!skipTempRecord) {
        try {
          const db = await getMongoDb();
          if (db) {
            await db.collection('user_uploads').insertOne({
              id: file,
              name: String(name || file),
              url: cleanUrl,
              remoteUrl: cleanUrl,
              ...(cleanThumb ? { thumbUrl: cleanThumb } : {}),
              kind: String(kind || 'cloth'),
              ...(req.user ? {
                userId: String(req.user._id || req.user.id || ''),
                userEmail: String(req.user.email || '').toLowerCase().trim(),
              } : {}),
              createdAt: Date.now(),
            });
          }
        } catch { }
      }
      return res.json({
        url: cleanUrl,
        remoteUrl: cleanUrl,
        preview: cleanUrl,
        thumb: cleanThumb || cleanUrl,
        ...(cleanThumb ? { thumbUrl: cleanThumb } : {}),
        hosted: true,
        name,
      });
    }

    const imgStr = String(dataUrl || '').trim();
    const match = /^data:(image\/(png|jpe?g|webp));base64,(.*)$/is.exec(imgStr);
    if (!match) return res.status(400).json({ error: 'bad_image', message: 'Only PNG/JPEG/WEBP images are allowed.' });
    const rawExt = match[1].toLowerCase();
    const ext = rawExt === 'image/png' ? '.png' : rawExt === 'image/webp' ? '.webp' : rawExt === 'image/svg+xml' ? '.svg' : '.jpg';
    const file = `${kind}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}${ext}`;
    const buffer = Buffer.from(match[3].replace(/\s+/g, ''), 'base64');

    // When sync or skipTempRecord is requested (e.g. My Set upload), upload to Cloudinary/ImgBB first so URL is permanent HTTPS
    if (sync || skipTempRecord) {
      const cdn = await uploadToCloudinary(imgStr, String(req.user?._id || 'anon'), String(kind || 'cloth')).catch(() => null);
      const permanentUrl = cdn?.url && /^https?:\/\//i.test(cdn.url) ? cdn.url : '';
      if (permanentUrl) {
        if (!skipTempRecord) {
          try {
            const db = await getMongoDb();
            if (db) {
              await db.collection('user_uploads').insertOne({
                id: file,
                name: String(name || file),
                url: permanentUrl,
                remoteUrl: permanentUrl,
                kind: String(kind || 'cloth'),
                ...(cdn?.viaImgbbCutoff ? { cloudinaryCutoffPending: true, cloudinaryCutoffAt: Date.now() } : {}),
                ...(req.user ? {
                  userId: String(req.user._id || req.user.id || ''),
                  userEmail: String(req.user.email || '').toLowerCase().trim(),
                } : {}),
                createdAt: Date.now(),
              });
            }
          } catch { }
        }
        return res.json({
          url: permanentUrl,
          remoteUrl: permanentUrl,
          preview: permanentUrl,
          thumb: permanentUrl,
          hosted: true,
          name,
        });
      }
    }

    await fs.writeFile(path.join(UPLOADS, file), buffer);

    const localUrl = `/uploads/${file}`;

    // Persist upload into MongoDB immediately so it survives Render redeploys
    if (!skipTempRecord) {
      try {
        const db = await getMongoDb();
        if (db) {
          await db.collection('user_uploads').insertOne({
            id: file,
            name: String(name || file),
            url: localUrl,
            dataUrl: String(dataUrl || ''),
            kind: String(kind || 'cloth'),
            ...(req.user ? {
              userId: String(req.user._id || req.user.id || ''),
              userEmail: String(req.user.email || '').toLowerCase().trim(),
            } : {}),
            createdAt: Date.now(),
          });
        }
      } catch { }
    }

    // Return response immediately — ultra-fast upload response in under 50ms!
    res.json({
      url: localUrl,
      preview: localUrl,
      thumb: localUrl,
      hosted: true,
      name,
    });

    // Run Cloudinary sync (or ImgBB cutoff fallback when credits >= 23)
    (async () => {
      const cdn = await uploadToCloudinary(imgStr, String(req.user?._id || 'anon'), String(kind || 'cloth')).catch(() => null);
      const remoteUrl = cdn?.url && /^https?:\/\//i.test(cdn.url) ? cdn.url : null;
      if (remoteUrl) {
        const map = await readHosted();
        map.uploads = map.uploads || {};
        map.uploads[file] = remoteUrl;
        await saveHosted(map);

        const db = await getMongoDb();
        if (db) {
          await db.collection('user_uploads').updateOne(
            { id: file },
            {
              $set: {
                remoteUrl,
                ...(cdn?.viaImgbbCutoff ? { cloudinaryCutoffPending: true, cloudinaryCutoffAt: Date.now() } : {}),
              },
              $unset: { dataUrl: '' },
            }
          );
        }
      }
    })().catch(() => { });
  } catch (error) {
    res.status(500).json({ error: 'upload_failed', message: String(error.message || error) });
  }
});

/* --------------------------------------------------- AI GARMENT SEGMENTATION (UPPER, LOWER, BOTH) */
// Option B: WebAssembly Client-Side Inference runs 100% in browser (0% Server RAM used, zero Render crash)
app.post('/api/segment-garment', async (req, res) => {
  return res.json({ success: false, clientSidePreferred: true, message: 'WebAssembly client inference handles garment segmentation' });
});

/* -------------------------------------------------------------- FASHN */
/* NOTE: Fashn API only accepts specific fields inside `inputs`:
   - product_image, model_image, prompt (for tryon-max)
   - product_image, prompt (for product-to-model)
   - model_image, prompt (for model-swap)
   - image, prompt (for edit)
   Do NOT put num_images, resolution, generation_mode, output_format inside
   inputs — they are not Fashn API parameters and will cause failures. */

function buildRequest(mode, state, src, is2k = false) {
  const { cloth, model, prompt, color } = src;
  let text = (prompt || '').trim() || state.defaultPrompt || 'wear this clothing on model with perfect fit, realistic texture, professional athletic studio presentation';

  const userWantsRemoveLogo = /remove.*(?:logo|brand|text|shiv-naresh|shiv naresh)|no.*logo|unbranded/i.test(prompt || '');

  // Mandatory brand name: SHIV-NARESH (only if user did not request logo removal)
  if (!userWantsRemoveLogo && !text.toLowerCase().includes('shiv-naresh')) {
    text = `SHIV-NARESH athletic sportswear: ${text}`.trim();
  }

  // Mandatory fabric color & dye preservation
  if (color && typeof color === 'string' && color.trim()) {
    const colorInstruction = `Exact fabric color: ${color.trim()}. Maintain true garment dye and athlete kit tones with zero color deviation.`;
    if (!text.toLowerCase().includes(color.trim().toLowerCase())) {
      text = `${text} · ${colorInstruction}`;
    }
  } else if (!text.toLowerCase().includes('color')) {
    text = `${text} · Maintain exact garment fabric colors, logos, and athletic dye with high fidelity.`;
  }

  switch (mode) {
    case 'product':
      return { model_name: 'product-to-model', fields: { product_image: cloth, ...(text ? { prompt: text } : {}) } };
    case 'swap': {
      const sourceImg = src.sourceModel || src.model || src.cloth;
      let swapText = text;
      if (src.targetModel) {
        swapText = `${swapText} · Athletic model swap: swap model appearance to match athletic studio persona with perfect sportswear fit and crisp posture. Strictly preserve natural hands, fingers, and any hand-held sports objects, props, or balls intact.`.trim();
      }
      return { model_name: 'model-swap', fields: { model_image: sourceImg, ...(swapText ? { prompt: swapText } : {}) } };
    }
    case 'edit':
      return { model_name: 'edit', fields: { image: src.source || cloth, prompt: text || 'refine the image' } };
    case 'packshot':
      return {
        model_name: 'edit',
        fields: {
          image: cloth,
          prompt: text || 'clean e-commerce packshot: product centred on a seamless light grey studio background, soft contact shadow, no model',
        },
      };
    case 'outfit': {
      // Full outfit = top garment application (bottom will be chained separately after)
      // This case is used for the first step of two-step chaining
      if (!is2k) {
        return {
          model_name: 'tryon-v1.6',
          fields: {
            garment_image: src.topCloth || cloth,
            model_image: model,
            category: 'tops',
            mode: 'quality',
            garment_photo_type: 'auto',
          },
        };
      }
      return {
        model_name: 'tryon-max',
        fields: {
          product_image: src.topCloth || cloth,
          model_image: model,
        },
      };
    }
    case 'tryon':
    default: {
      // For 1K image: use tryon-v1.6 with quality mode for highest pose, hands & prop (e.g. sports ball) fidelity
      // For 2K Ultra HD: use tryon-max (strictly product_image & model_image only)
      if (!is2k) {
        return {
          model_name: 'tryon-v1.6',
          fields: {
            garment_image: cloth,
            model_image: model,
            category: src.category || 'tops',
            mode: 'quality',
            garment_photo_type: 'auto',
          },
        };
      }
      return {
        model_name: 'tryon-max',
        fields: {
          product_image: cloth,
          model_image: model,
        },
      };
    }
  }
}

/* track active jobs and enforce strict single concurrency per user */
const activeJobs = new Set();
const activeUserGenerations = new Map();
const EPHEMERAL_TTL_MS = 60 * 60 * 1000;
let ephemeralIndexReady = false;

async function ephemeralGet(ns, key, l1Map) {
  const mem = l1Map.get(key);
  if (mem) return mem;
  try {
    const db = await getMongoDb();
    if (!db) return undefined;
    const doc = await db.collection('ephemeral_state').findOne({ _id: `${ns}:${key}` });
    if (doc && (!doc.expiresAt || Date.now() <= doc.expiresAt)) {
      l1Map.set(key, doc.value);
      return doc.value;
    }
  } catch { }
  return undefined;
}

function ephemeralSet(ns, key, value, l1Map, ttlMs = EPHEMERAL_TTL_MS) {
  l1Map.set(key, value);
  const { abortController, clearTimer, ...serializable } = value || {};
  const expiresAt = Date.now() + ttlMs;
  void (async () => {
    try {
      const db = await getMongoDb();
      if (!db) return;
      if (!ephemeralIndexReady) {
        ephemeralIndexReady = true;
        await db.collection('ephemeral_state').createIndex({ expiresAtDate: 1 }, { expireAfterSeconds: 0 }).catch(() => { });
      }
      await db.collection('ephemeral_state').updateOne(
        { _id: `${ns}:${key}` },
        { $set: { ns, key, value: serializable, expiresAt, expiresAtDate: new Date(expiresAt) } },
        { upsert: true }
      );
    } catch { }
  })();
}

function ephemeralDelete(ns, key, l1Map) {
  l1Map.delete(key);
  void (async () => {
    try {
      const db = await getMongoDb();
      if (db) await db.collection('ephemeral_state').deleteOne({ _id: `${ns}:${key}` });
    } catch { }
  })();
}

function getUserLockKey(req) {
  if (req.user && req.user._id) return `usr_${req.user._id}`;
  return `ip_${req.ip || req.socket.remoteAddress || 'guest'}`;
}

function isUserGenerating(_req) {
  return false;
}

function lockUser(req, jobId, fingerprint = '') {
  const key = getUserLockKey(req);
  const val = { jobId, fingerprint, startedAt: Date.now() };
  ephemeralSet('activeGen', key, val, activeUserGenerations, 10 * 60 * 1000);
  if (req.user && req.user._id) {
    ephemeralSet('activeGen', `usr_${req.user._id}`, val, activeUserGenerations, 10 * 60 * 1000);
  }
}

function unlockUser(jobId) {
  for (const [key, val] of activeUserGenerations.entries()) {
    if (!jobId || val.jobId === jobId) {
      ephemeralDelete('activeGen', key, activeUserGenerations);
    }
  }
  if (jobId) {
    void getMongoDb().then((db) => {
      if (db) return db.collection('ephemeral_state').deleteMany({ ns: 'activeGen', 'value.jobId': jobId });
    }).catch(() => { });
  }
}

async function refundUserCredits(userId, amount, { decrementModels = false } = {}) {
  const amt = Number(amount) || 0;
  if (!userId || amt <= 0) return { ok: false, remainingCredits: 0, billingId: userId };
  const u = await auth.findUserById(userId).catch(() => null);
  if (!u) return { ok: false, remainingCredits: 0, billingId: userId };
  const parentId = u.creditOwnerId ? String(u.creditOwnerId).trim() : '';
  const billingUser = (parentId && parentId !== String(u._id || ''))
    ? (await auth.findUserById(parentId).catch(() => null)) || u
    : u;
  const billingId = billingUser?._id || u._id;
  const db = await getMongoDb().catch(() => null);
  if (db && billingId) {
    const rawId = String(billingId).trim();
    const idClauses = [{ _id: rawId }, { id: rawId }];
    if (/^[0-9a-fA-F]{24}$/.test(rawId)) {
      try { idClauses.push({ _id: new ObjectId(rawId) }); } catch { }
    }
    const inc = { credits: amt };
    if (decrementModels) {
      if ((Number(billingUser.modelsGenerated) || 0) > 0) inc.modelsGenerated = -1;
      if ((Number(billingUser.dailyModelsUsed) || 0) > 0) inc.dailyModelsUsed = -1;
    }
    const res = await db.collection('users').findOneAndUpdate(
      { $or: idClauses },
      { $inc: inc },
      { returnDocument: 'after' }
    );
    const updated = res?.value ?? res;
    if (updated) {
      const remainingCredits = Math.max(0, typeof updated.credits === 'number' ? updated.credits : (Number(billingUser.credits) || 0) + amt);
      const patch = { credits: remainingCredits };
      if (decrementModels) {
        patch.modelsGenerated = Math.max(0, typeof updated.modelsGenerated === 'number' ? updated.modelsGenerated : 0);
        patch.dailyModelsUsed = Math.max(0, typeof updated.dailyModelsUsed === 'number' ? updated.dailyModelsUsed : 0);
      }
      await auth.patchUser(billingId, patch);
      return { ok: true, remainingCredits, billingId };
    }
  }
  const remainingCredits = (Number(billingUser.credits) || 0) + amt;
  const patch = { credits: remainingCredits };
  if (decrementModels) {
    patch.modelsGenerated = Math.max(0, (Number(billingUser.modelsGenerated) || 0) - 1);
    patch.dailyModelsUsed = Math.max(0, (Number(billingUser.dailyModelsUsed) || 0) - 1);
  }
  await auth.patchUser(billingId, patch);
  return { ok: true, remainingCredits, billingId };
}

async function refundOutfitCredits(userId, amount) {
  try {
    const r = await refundUserCredits(userId, amount);
    if (r.ok) {
      console.log(`[billing] Restored ${amount} credits to billing account ${r.billingId} (for ${userId}) on outfit failure. Balance: ${r.remainingCredits}`);
    }
  } catch (err) {
    console.error('[billing] Failed to restore outfit credits:', err.message);
  }
}

/* Atomic single-document generation upsert (prevents concurrent write overwrites across users) */
async function upsertGenerationAtomic(doc) {
  if (!doc || !doc.id) return;
  const { _id, ...cleanDoc } = doc;
  cachedGenerations = { items: null, time: 0 };
  const db = await getMongoDb().catch(() => null);
  if (db) {
    await db.collection('generations').updateOne(
      { id: cleanDoc.id },
      { $set: cleanDoc },
      { upsert: true }
    );
    return;
  }
  const genList = await readGenerations();
  const idx = genList.findIndex((g) => g.id === cleanDoc.id);
  if (idx >= 0) genList[idx] = { ...genList[idx], ...cleanDoc };
  else genList.unshift(cleanDoc);
  await writeGenerations(genList);
}

/* Lightweight FIFO concurrency queue for background FASHN agent jobs (prevents 429 storms & 512MB RAM spikes) */
const MAX_GLOBAL_AGENT_JOBS = 4;
const MAX_PER_USER_AGENT_JOBS = 2;
let activeGlobalAgentJobs = 0;
const activeAgentJobsByUser = new Map();
const agentJobQueue = [];

function drainAgentQueue() {
  for (let i = 0; i < agentJobQueue.length && activeGlobalAgentJobs < MAX_GLOBAL_AGENT_JOBS; ) {
    const entry = agentJobQueue[i];
    const userCount = activeAgentJobsByUser.get(entry.userKey) || 0;
    if (userCount >= MAX_PER_USER_AGENT_JOBS) {
      i += 1;
      continue;
    }
    agentJobQueue.splice(i, 1);
    activeGlobalAgentJobs += 1;
    activeAgentJobsByUser.set(entry.userKey, userCount + 1);
    Promise.resolve()
      .then(entry.fn)
      .catch(() => {})
      .finally(() => {
        activeGlobalAgentJobs = Math.max(0, activeGlobalAgentJobs - 1);
        const cur = (activeAgentJobsByUser.get(entry.userKey) || 1) - 1;
        if (cur <= 0) activeAgentJobsByUser.delete(entry.userKey);
        else activeAgentJobsByUser.set(entry.userKey, cur);
        drainAgentQueue();
      });
  }
}

function enqueueAgentJob(userId, fn) {
  const userKey = String(userId || 'guest');
  agentJobQueue.push({ userKey, fn });
  drainAgentQueue();
}

/* In-memory job registry for asynchronous Multimodal Agent jobs */
const localJobMap = new Map();

async function runAgentJob(args) {
  const { jobId, userId, creditsNeeded } = args;
  const existing = localJobMap.get(jobId);
  if (!existing) {
    ephemeralSet('localJob', jobId, {
      id: jobId,
      status: 'processing',
      output: null,
      error: null,
      userId,
      creditsUsed: creditsNeeded,
      startedAt: Date.now(),
    }, localJobMap);
  }
  enqueueAgentJob(userId, () => executeAgentJob(args));
}

async function executeAgentJob({ jobId, state, prompt, images, userId, creditsNeeded }) {
  const abortController = new AbortController();
  const timeoutId = setTimeout(() => {
    abortController.abort(new Error('Generation request timed out after 3 minutes'));
  }, 180_000);

  const existing = localJobMap.get(jobId);
  if (existing?.status === 'cancelled') {
    clearTimeout(timeoutId);
    return;
  }
  if (existing) {
    existing.abortController = abortController;
  } else {
    ephemeralSet('localJob', jobId, {
      id: jobId,
      status: 'processing',
      output: null,
      error: null,
      userId,
      creditsUsed: creditsNeeded,
      startedAt: Date.now(),
      abortController,
    }, localJobMap);
  }

  try {
    const response = await fetch(`${FASHN}/agent/images`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${state.apiKey}`,
      },
      body: JSON.stringify({
        prompt,
        images,
      }),
      signal: abortController.signal,
    });
    clearTimeout(timeoutId);

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const msg = data.message || data.detail || `Agent service rejected request (${response.status})`;
      throw new Error(msg);
    }

    // Extract outputs from Fashn agent response
    let generatedUrls = [];
    if (Array.isArray(data.predictions)) {
      for (const pred of data.predictions) {
        if (Array.isArray(pred.results)) generatedUrls.push(...pred.results);
        else if (Array.isArray(pred.output)) generatedUrls.push(...pred.output);
        else if (typeof pred.url === 'string') generatedUrls.push(pred.url);
        else if (typeof pred.image === 'string') generatedUrls.push(pred.image);
      }
    }
    if (generatedUrls.length === 0 && Array.isArray(data.output)) {
      generatedUrls = data.output;
    }
    if (generatedUrls.length === 0 && Array.isArray(data.results)) {
      generatedUrls = data.results;
    }
    if (generatedUrls.length === 0 && typeof data.image === 'string') {
      generatedUrls = [data.image];
    }

    if (generatedUrls.length === 0) {
      throw new Error('Fashn AI Agent completed successfully but returned no image outputs.');
    }

    // Duplicate & unchanged output guard: ensure credits are not wasted on no-op renders
    const isUnchangedDuplicate = generatedUrls.some((u) => {
      return images.some((img) => typeof img === 'string' && img === u);
    });
    if (isUnchangedDuplicate) {
      throw new Error('Render returned an unchanged image without applying garments. Zero credits charged — balance restored.');
    }

    // Download and store locally
    const localOutputs = [];
    for (let i = 0; i < generatedUrls.length; i++) {
      const remote = generatedUrls[i];
      if (!/^https?:/.test(remote)) {
        localOutputs.push(remote);
        continue;
      }
      const file = `${jobId}-${i}.png`;
      const target = path.join(GENERATED, file);
      let savedLocally = false;
      try {
        await fs.access(target);
        savedLocally = true;
      } catch {
        try {
          const img = await fetch(remote);
          if (img.ok) {
            await fs.writeFile(target, Buffer.from(await img.arrayBuffer()));
            savedLocally = true;
          }
        } catch { }
      }

      let permanent = '';
      try {
        const map = await readHosted();
        permanent = map.generated?.[file] || '';
        if (!permanent && savedLocally) {
          const uploaded = await hostImage(await fs.readFile(target), file);
          if (uploaded) {
            permanent = uploaded.url;
            map.generated = map.generated || {};
            map.generated[file] = permanent;
            await saveHosted(map);
          }
        }
      } catch { }

      // Safe fallback: prioritize permanent cloud URL, then verified local copy, then original remote CDN URL
      const finalUrl = permanent || (savedLocally ? `/generated/${file}` : remote) || remote;
      localOutputs.push(finalUrl);
    }

    const job = localJobMap.get(jobId);
    if (job && job.status !== 'cancelled') {
      job.status = 'completed';
      job.output = localOutputs;
      ephemeralSet('localJob', jobId, job, localJobMap);
    }

    // Atomic single-doc completion update (no readGenerations/writeGenerations race)
    try {
      const primaryUrl = localOutputs[0] || generatedUrls[0];
      await upsertGenerationAtomic({
        id: jobId,
        status: 'completed',
        outputUrl: primaryUrl,
        url: primaryUrl,
        remoteUrl: generatedUrls[0] || primaryUrl,
        highResUrl: generatedUrls[0] || primaryUrl,
        completedAt: Date.now(),
      });

      // Sync MongoDB record so watchdog never flags completed generations (and store dataUrl backup if no CDN URL)
      try {
        const db = await getMongoDb();
        if (db) {
          let backupDataUrl = null;
          if (!localOutputs[0]?.startsWith('http') && primaryUrl?.startsWith('/generated/')) {
            try {
              const localFile = path.join(GENERATED, path.basename(primaryUrl));
              const buf = await fs.readFile(localFile);
              if (buf.byteLength > 0 && buf.byteLength <= 4 * 1024 * 1024) {
                const ext = path.extname(localFile).toLowerCase();
                backupDataUrl = `data:${MIME[ext] || 'image/png'};base64,${buf.toString('base64')}`;
              }
            } catch { }
          }
          await db.collection('generations').updateOne(
            { id: jobId },
            {
              $set: {
                status: 'completed',
                url: primaryUrl,
                outputUrl: primaryUrl,
                remoteUrl: generatedUrls[0] || primaryUrl,
                highResUrl: generatedUrls[0] || primaryUrl,
                ...(backupDataUrl ? { dataUrl: backupDataUrl } : {}),
                completedAt: Date.now(),
              },
            }
          );
        }
      } catch (mongoSaveErr) {
        console.warn('[agent] MongoDB status sync warning:', mongoSaveErr.message);
      }
    } catch (saveErr) {
      console.warn('[agent] Failed to update completed generation status:', saveErr.message);
    }

  } catch (err) {
    if (abortController.signal.aborted) {
      console.log(`[agent] Job ${jobId} was aborted by user cancel.`);
      const job = localJobMap.get(jobId);
      if (job && !job.refunded && userId && creditsNeeded > 0) {
        job.refunded = true;
        try {
          const u = await auth.findUserById(userId);
          if (u) {
            const restored = (Number(u.credits) || 0) + creditsNeeded;
            await auth.patchUser(userId, {
              credits: restored,
              modelsGenerated: Math.max(0, (Number(u.modelsGenerated) || 1) - 1),
              dailyModelsUsed: Math.max(0, (Number(u.dailyModelsUsed) || 1) - 1),
            });
            console.log(`[billing] Restored ${creditsNeeded} credits to ${userId} on abort. Balance: ${restored}`);
          }
        } catch (rfErr) {
          console.error('[billing] Failed to restore credits on abort:', rfErr.message);
        }
      }
      return;
    }
    console.error(`[agent] Job ${jobId} failed:`, err.message);
    const job = localJobMap.get(jobId);
    if (job && job.status !== 'cancelled') {
      job.status = 'failed';
      job.error = { message: err.message };
      ephemeralSet('localJob', jobId, job, localJobMap);
    }

    try {
      let userEmail = 'user';
      if (userId) {
        const u = await auth.findUserById(userId);
        if (u?.email) userEmail = u.email;
      }
      await recordSystemProblem({
        module: 'agent-fashn',
        severity: 'error',
        userEmail,
        userId: userId || null,
        title: 'Fashn Multimodal Agent Render Failed',
        message: err.message,
        stack: err.stack,
      });
    } catch { }

    // Auto-refund user credits and restore quota on any failure
    if (userId && creditsNeeded > 0) {
      try {
        const u = await auth.findUserById(userId);
        if (u) {
          const restored = (Number(u.credits) || 0) + creditsNeeded;
          const restoredModels = Math.max(0, (Number(u.modelsGenerated) || 1) - 1);
          const restoredDaily = Math.max(0, (Number(u.dailyModelsUsed) || 1) - 1);
          await auth.patchUser(userId, {
            credits: restored,
            modelsGenerated: restoredModels,
            dailyModelsUsed: restoredDaily,
          });
          console.log(`[billing] Restored ${creditsNeeded} credits to ${userId} on agent failure. Quotas restored. Balance: ${restored}`);
        }
      } catch (refundErr) {
        console.error('[billing] Failed to restore agent credits:', refundErr.message);
      }
    }

    // Atomic single-doc failure update so concurrent jobs never overwrite each other
    try {
      await upsertGenerationAtomic({
        id: jobId,
        status: 'failed',
        error: err.message,
        completedAt: Date.now(),
      });
    } catch { }

    try {
      const db = await getMongoDb();
      if (db) {
        await db.collection('generations').updateOne(
          { id: jobId },
          {
            $set: {
              status: 'failed',
              error: err.message,
              completedAt: Date.now(),
            },
          }
        );
      }
    } catch { }
  } finally {
    unlockUser(jobId);
  }
}

const recentUserGenerations = new Map();

async function deductUserCredits(user, creditsNeeded, dailyModels = 0) {
  const parentId = user?.creditOwnerId ? String(user.creditOwnerId).trim() : '';
  const billingUser = (parentId && parentId !== String(user?._id || ''))
    ? (await auth.findUserById(parentId).catch(() => null)) || user
    : user;
  const billingId = billingUser?._id || user?._id;
  const userCredits = typeof billingUser?.credits === 'number' ? billingUser.credits : 10;
  const db = await getMongoDb().catch(() => null);
  if (db && billingId) {
    const rawId = String(billingId).trim();
    const idClauses = [{ _id: rawId }, { id: rawId }];
    if (/^[0-9a-fA-F]{24}$/.test(rawId)) {
      try { idClauses.push({ _id: new ObjectId(rawId) }); } catch { }
    }
    const res = await db.collection('users').findOneAndUpdate(
      { $or: idClauses, credits: { $gte: creditsNeeded } },
      { $inc: { credits: -creditsNeeded, modelsGenerated: 1, dailyModelsUsed: 1 } },
      { returnDocument: 'after' }
    );
    const updated = res?.value ?? res;
    if (!updated) {
      return { ok: false, remainingCredits: userCredits };
    }
    const remainingCredits = typeof updated.credits === 'number' ? updated.credits : Math.max(0, userCredits - creditsNeeded);
    const nextModelsGenerated = typeof updated.modelsGenerated === 'number' ? updated.modelsGenerated : (Number(billingUser.modelsGenerated) || 0) + 1;
    const nextDailyModels = typeof updated.dailyModelsUsed === 'number' ? updated.dailyModelsUsed : dailyModels + 1;
    await auth.patchUser(billingId, {
      credits: remainingCredits,
      modelsGenerated: nextModelsGenerated,
      dailyModelsUsed: nextDailyModels,
    });
    return { ok: true, remainingCredits, modelsGenerated: nextModelsGenerated, dailyModelsUsed: nextDailyModels };
  }
  if (userCredits < creditsNeeded) {
    return { ok: false, remainingCredits: userCredits };
  }
  const remainingCredits = Math.max(0, userCredits - creditsNeeded);
  const nextModelsGenerated = (Number(billingUser?.modelsGenerated) || 0) + 1;
  const nextDailyModels = dailyModels + 1;
  if (billingId) {
    await auth.patchUser(billingId, {
      credits: remainingCredits,
      modelsGenerated: nextModelsGenerated,
      dailyModelsUsed: nextDailyModels,
    });
  }
  return { ok: true, remainingCredits, modelsGenerated: nextModelsGenerated, dailyModelsUsed: nextDailyModels };
}

const composeGarmentOptionsServerPrompt = (opts, target = 'both') => {
  if (!opts || typeof opts !== 'object') {
    return { promptText: '', negativeAdditions: [], allowHood: false, removeLogo: false, removeText: false };
  }
  const t = target === 'upper' || target === 'lower' ? target : 'both';
  const show = (k) => {
    if (t === 'upper') return k === 'sleeve' || k === 'collarType' || k === 'logo' || k === 'text' || k === 'zip' || k === 'capType';
    if (t === 'lower') return k === 'lowerLength' || k === 'lowerHem' || k === 'logo' || k === 'text';
    return true;
  };
  const parts = [];
  const negs = [];
  let allowHood = false;
  let removeLogo = false;
  let removeText = false;

  if (show('sleeve')) {
    if (opts.sleeve === 'half') parts.push('SLEEVE LENGTH (MANDATORY): half sleeves / short sleeves ending near bicep or elbow');
    else if (opts.sleeve === 'full') parts.push('SLEEVE LENGTH (MANDATORY): full-length long sleeves reaching all the way to the wrists');
    else if (opts.sleeve === 'same_as_model') parts.push('SLEEVE LENGTH: follow exact sleeve length shown on reference model/garment');
  }

  if (show('lowerLength')) {
    if (opts.lowerLength === 'half') {
      parts.push('LOWER LENGTH (MANDATORY): half-length athletic shorts ending above or at the knee');
    } else if (opts.lowerLength === 'full') {
      parts.push('LOWER LENGTH (MANDATORY): full-length athletic track pants reaching sneakers');
    } else if (opts.lowerLength === 'same_as_model') {
      parts.push('LOWER LENGTH: follow exact lower length shown on reference model/garment');
    }
  }

  if (show('lowerHem') && opts.lowerLength !== 'half') {
    if (opts.lowerHem === 'rubber') {
      parts.push('LOWER BOTTOM HEM (MANDATORY): elastic rubber cuffed/jogger ankles gathered snugly above sneakers');
    } else if (opts.lowerHem === 'open') {
      parts.push('LOWER BOTTOM HEM (MANDATORY): straight open-hem leg openings falling freely over sneakers (no elastic ankle cuff)');
      negs.push('no jogger cuff', 'no elastic ankle cuff');
    } else if (opts.lowerHem === 'same_as_model') {
      parts.push('LOWER BOTTOM HEM: keep exact bottom ankle hem style shown on reference model/garment');
    }
  }

  if (show('logo')) {
    if (opts.logo === 'with') {
      parts.push('LOGO (MANDATORY): keep authentic brand logo visible on the garment (no duplicate logos)');
    } else if (opts.logo === 'none') {
      removeLogo = true;
      parts.push('LOGO (MANDATORY): remove all brand logos and emblems completely — render unbranded clean matching fabric');
      negs.push('no logo', 'no brand emblem', 'no manufacturer logo');
    } else if (opts.logo === 'same_as_model') {
      parts.push('LOGO: match exact logo presence and placement shown on reference garment/model');
    }
  }

  if (show('text')) {
    if (opts.text === 'with') {
      parts.push('TEXT (MANDATORY): preserve authentic printed/embroidered text graphics on the garment accurately');
    } else if (opts.text === 'none') {
      removeText = true;
      parts.push('TEXT (MANDATORY): remove all printed/embroidered text, wordmarks, and lettering completely — clean matching fabric only');
      negs.push('no text on garment', 'no lettering', 'no wordmark', 'no printed slogan');
    } else if (opts.text === 'same_as_model') {
      parts.push('TEXT: match exact text graphics shown on reference garment/model');
    }
  }

  if (show('zip')) {
    if (opts.zip === 'open') {
      parts.push('ZIP (MANDATORY): jacket/top zipper must be OPEN showing the neckline/inner layer naturally');
    } else if (opts.zip === 'close') {
      parts.push('ZIP (MANDATORY): jacket/top zipper must be fully CLOSED neatly up to the collar');
    } else if (opts.zip === 'same_as_model') {
      parts.push('ZIP: follow exact zipper open/close state shown on reference model/garment');
    }
  }

  if (show('capType')) {
    if (opts.capType === 'wear_on_model') {
      allowHood = true;
      parts.push('HOODIE CAP (MANDATORY): attached hoodie cap worn UP over the model’s head naturally');
    } else if (opts.capType === 'on_back') {
      allowHood = true;
      parts.push('HOODIE CAP (MANDATORY): attached hoodie cap resting DOWN neatly on the model’s upper back and shoulders');
    } else if (opts.capType === 'same_as_model') {
      parts.push('HOODIE CAP / COLLAR: keep the exact hood/collar style matching the reference garment and model');
    }
  }

  if (show('collarType') && opts.collarType && opts.collarType !== 'skip') {
    if (opts.collarType === 'same_as_model') {
      parts.push('COLLAR / NECKLINE TYPE: keep exact collar/neckline style shown on reference model/garment');
    } else {
      // Allowlist collar IDs so untrusted client input cannot inject arbitrary prompt text
      const COLLAR_PROMPT_MAP = {
        'round-neck': 'Round Neck (classic round circular neckline)',
        'crew-neck': 'Crew Neck (close-fitting crew neck ribbed round neckline)',
        'scoop-neck': 'Scoop Neck (wider and deeper scoop round neckline)',
        'v-neck': 'V-Neck (V-shaped V-neck collar)',
        'deep-v-neck': 'Deep V-Neck (pronounced deep V-neck collar)',
        'double-v-neck': 'Double V-Neck (double-layered striped V-neck collar)',
        'funnel-neck': 'Funnel Neck (high snug funnel neck collar)',
        'turtleneck': 'Turtleneck (high folded turtleneck collar covering the neck)',
        'mock-neck': 'Mock Neck (short stand-up mock neck collar)',
        'stand-collar': 'Stand Collar (neat upright mandarin/stand collar without folds)',
        'hooded-neck': 'Hooded Neck (attached hooded neckline with hoodie cap)',
        'cowl-neck': 'Cowl Neck (loose draped cowl neckline)',
        'polo-collar': 'Polo Collar (sporty folded polo collar with button placket)',
        'shirt-collar': 'Shirt Collar (classic pointed shirt collar)',
        'henley-neck': 'Henley Neck (round henley neckline with front button placket)',
        'spread-collar': 'Spread Collar (wide spread collar)',
      };
      const collarDesc = typeof opts.collarType === 'string' && Object.prototype.hasOwnProperty.call(COLLAR_PROMPT_MAP, opts.collarType)
        ? COLLAR_PROMPT_MAP[opts.collarType]
        : '';
      if (collarDesc) {
        if (opts.collarType === 'hooded-neck') allowHood = true;
        parts.push(`COLLAR / NECKLINE TYPE (MANDATORY): ${collarDesc}`);
      }
    }
  }

  return { promptText: parts.join('. '), negativeAdditions: negs, allowHood, removeLogo, removeText };
};

app.post('/api/generate', auth.requireUser, async (req, res) => {
  try {
    const isForce = Boolean(req.body?.forceUnlock || req.query?.force === 'true');

    /* Prevent duplicate rapid double-clicks (within 2 seconds) */
    const genFingerprint = `${req.user._id}_${req.body?.mode || ''}_${req.body?.cloth || ''}_${req.body?.model || ''}_${req.body?.prompt || ''}_${req.body?.tryOnTarget || ''}`;
    const userLockKey = getUserLockKey(req);
    const existingActive = (await ephemeralGet('activeGen', userLockKey, activeUserGenerations)) || (req.user?._id ? (await ephemeralGet('activeGen', `usr_${req.user._id}`, activeUserGenerations)) : null);

    // ZERO-CREDIT-WASTE RULE 1: If an identical generation is currently running, return that active job without deducting new credits
    if (existingActive?.jobId && existingActive.fingerprint === genFingerprint) {
      const activeJob = await ephemeralGet('localJob', existingActive.jobId, localJobMap);
      if (activeJob && (activeJob.status === 'processing' || activeJob.status === 'starting')) {
        console.log(`[generate] Identical job ${existingActive.jobId} is already in-flight. Returning without duplicate credit deduction.`);
        return res.json({
          id: existingActive.jobId,
          mode: req.body?.mode || 'tryon',
          credits: req.user.credits,
          creditsUsed: 0,
          dedup: true,
        });
      }
    }

    const prevGen = recentUserGenerations.get(req.user._id);
    if (!isForce && prevGen && prevGen.key === genFingerprint && Date.now() - prevGen.time < 2000) {
      return res.status(429).json({
        error: 'duplicate_generation',
        message: 'Please wait a moment before sending another render request.',
      });
    }
    recentUserGenerations.set(req.user._id, { key: genFingerprint, time: Date.now() });

    /* Allow multiple queued/concurrent poses per user (3x5 = 15 safe) — never auto-abort previous in-flight jobs!
       Duplicate identical double-clicks are already handled by ZERO-CREDIT-WASTE RULE 1 above. */

    const state = await readState();
    if (!state.apiKey) {
      return res.status(400).json({ error: 'not_ready', message: 'The studio is being set up — no render API key is configured yet.' });
    }
    /* quick key format check — Fashn keys start with fa- */
    if (!state.apiKey.startsWith('fa-')) {
      return res.status(400).json({ error: 'bad_key', message: 'The configured API key does not look valid. It should start with "fa-". Update it in the admin panel.' });
    }

    if (req.user.creditsLocked) {
      return res.status(403).json({
        error: 'credits_locked',
        message: 'Your account credits have been locked by the administrator. Please contact support.',
      });
    }

    const now = Date.now();
    if (req.user.planExpiresAt && now > req.user.planExpiresAt && req.user.tier !== 'free') {
      await auth.patchUser(req.user._id, { tier: 'free' });
      return res.status(403).json({
        error: 'plan_expired',
        message: 'Your monthly subscription plan has expired. Please renew your plan on the pricing page.',
      });
    }

    const body = req.body || {};
    let mode = body.mode || state.defaultMode;
    const resolution = String(body.resolution || state.resolution || '1k').toLowerCase();
    const is2k = resolution === '2k' || resolution === '4k';
    const creditsNeeded = is2k ? 3 : 1; // Strictly 3 credits for 2K Ultra HD, 1 credit for 1K Standard

    /* 2K resolution permission check - Ultra tier only */
    if (is2k) {
      const allowed2k = Boolean(req.user.features?.hd2k || req.user.tier === 'ultra');
      if (!allowed2k) {
        return res.status(403).json({
          error: 'tier_restricted',
          message: '2K Ultra HD resolution is reserved exclusively for Ultra tier accounts.',
        });
      }
    }

    /* Model generation limits (Total quota: 1 photoshoot = 5 generations/poses) */
    const rawPhotoshoots = typeof req.user.photoshoots === 'number' && req.user.photoshoots > 0
      ? req.user.photoshoots
      : (typeof req.user.maxModels === 'number' && req.user.maxModels > 0 ? req.user.maxModels : 0);
    const maxAllowedGenerations = rawPhotoshoots > 0 ? rawPhotoshoots * 5 : 0;
    const modelsGenerated = typeof req.user.modelsGenerated === 'number' ? req.user.modelsGenerated : 0;
    if (maxAllowedGenerations > 0 && modelsGenerated >= maxAllowedGenerations) {
      return res.status(403).json({
        error: 'photoshoot_limit_reached',
        message: `You have reached your allocated photoshoot limit (${Math.floor(modelsGenerated / 5)}/${rawPhotoshoots} photoshoots · ${modelsGenerated}/${maxAllowedGenerations} poses generated). Wrong or imperfect attempts are also counted in the photoshoot limit. Contact administrator to increase your photoshoot quota.`,
      });
    }

    /* Credits are permanent (admin-allocated). No daily quota reset. */
    const dailyModels = Number(req.user.dailyModelsUsed || 0);
    const isSameDay = true; // kept for compatibility

    /* check user credit balance */
    const userCredits = typeof req.user.credits === 'number' ? req.user.credits : 10;
    if (userCredits < creditsNeeded) {
      return res.status(402).json({
        error: 'insufficient_credits',
        message: `You have ${userCredits} credit${userCredits === 1 ? '' : 's'} remaining, but ${creditsNeeded} credits are required for ${resolution.toUpperCase()} quality. Please upgrade your plan.`,
      });
    }

    /* strict validation: refuse early so no credit is wasted */
    if (mode === 'swap') {
      const sourceImg = body.sourceModel || body.model;
      const targetImg = body.targetModel;
      if (!sourceImg || !targetImg) {
        return res.status(400).json({
          error: 'missing_images',
          message: 'Model Swap requires both: (1) Kis model ko change karna hai and (2) Kis model ke sath change karna hai.',
        });
      }
    } else {
      const needs = { tryon: ['cloth', 'model'], outfit: ['model'], product: ['cloth'], edit: [], packshot: ['cloth'] };
      const required = needs[mode] || ['cloth', 'model'];
      const missing = required.filter((key) => !body[key]);
      if (missing.length) {
        const friendly = missing.map(k => k === 'cloth' ? 'garment image' : k === 'model' ? 'model image' : `${k} image`);
        return res.status(400).json({
          error: 'missing_images',
          message: `Please add ${friendly.join(' and ')} before generating. Mode "${mode}" requires: ${required.join(', ')}.`,
        });
      }
    }
    /* edit mode: needs at least one image (source, cloth, or model) */
    if (mode === 'edit' && !body.source && !body.cloth && !body.model) {
      return res.status(400).json({
        error: 'missing_images',
        message: 'Edit mode needs at least one image — upload a garment or select a model.',
      });
    }

    /* ==============================================================
       DRY-RUN INSPECTION TEST (0 CREDITS - NO CHARGE)
       Allows verifying exact reference images, angle types, color codes,
       targets (upper/lower/both), and prompt before generating.
       ============================================================== */
    const garmentViews = Array.isArray(body.garmentViews) && body.garmentViews.length > 0 ? body.garmentViews : null;

    // Strict Auto-Target Determination from garment views:
    // If only bottoms/lower views are present, force lower body try-on!
    // If only tops/upper views are present, force upper body try-on!
    // If both exist, allow full outfit!
    if (garmentViews && garmentViews.length > 0) {
      const hasLower = garmentViews.some(v => /bottom|lower|pant|short|trouser|thigh|leg/i.test(`${v.role || ''} ${v.label || ''}`));
      const hasUpper = garmentViews.some(v => /top|upper|shirt|jacket|hoodie|jersey|chest|sleeve|collar/i.test(`${v.role || ''} ${v.label || ''}`));
      if (hasLower && !hasUpper) {
        body.tryOnTarget = 'lower';
        body.category = 'bottoms';
        mode = 'tryon';
      } else if (hasUpper && !hasLower) {
        body.tryOnTarget = 'upper';
        body.category = 'tops';
        mode = 'tryon';
      } else if (hasLower && hasUpper) {
        body.tryOnTarget = 'both';
        mode = 'outfit';
      }
    } else {
      if (body.category === 'bottoms' || body.tryOnTarget === 'lower') {
        body.tryOnTarget = 'lower';
        body.category = 'bottoms';
        mode = 'tryon';
      }
    }

    let isOutfit = mode === 'outfit' || (mode === 'tryon' && (body.tryOnTarget === 'both' || (body.topCloth && body.bottomCloth)));
    if (body.tryOnTarget === 'lower' || body.category === 'bottoms') {
      isOutfit = false;
    }
    const isSwap = mode === 'swap' && Boolean((body.sourceModel || body.source || body.cloth) && (body.targetModel || body.model));

    if (body.dryRun || req.query.dryRun === 'true') {
      const viewsToUse = garmentViews ? garmentViews.slice(0, 5) : [];
      let testPrompt = 'SHIV-NARESH athletic sportswear. ';
      if (isSwap) {
        testPrompt += 'Target Model Garment Replacement: Dress the target model in Image 1 wearing the athletic sportswear clothing from Image 2. ' +
          'CRITICAL TARGET MODEL PRESERVATION: Maintain target model pose, physique, facial identity, and hair with 100% fidelity. ';
      } else if (viewsToUse.length > 0) {
        const viewLabels = viewsToUse.map((v, i) => `Image ${i + 2}: ${v.label || v.role || `View ${i + 1}`}`).join(', ');
        testPrompt += `Multi-Angle Garment Synthesis: Dress the athlete model in Image 1 with authentic sportswear shown across reference views (${viewLabels}). ` +
          'Accurately transfer collar, zipper, chest graphics, sleeve stripes, side panels, and back patterns onto model in Image 1. ';
        if (body.tryOnTarget === 'lower' || body.category === 'bottoms') {
          testPrompt += 'TARGET LOWER BODY / PANTS: Dress the lower body (legs) of the athlete in Image 1 with the bottom garment from reference views. Worn as full-length athletic track pants reaching down to sneakers. ';
        } else if (body.tryOnTarget === 'both' || isOutfit) {
          testPrompt += 'TARGET FULL OUTFIT: Dress the athlete in Image 1 wearing complete matching sportswear outfit from reference views, applying top to upper body and bottom pants to legs reaching sneakers. ';
        } else {
          testPrompt += 'TARGET UPPER BODY: Dress upper torso of athlete in Image 1 with authentic sportswear from reference views, keeping existing pants and shoes intact. ';
        }
      } else {
        if (body.tryOnTarget === 'lower' || body.category === 'bottoms') {
          testPrompt += 'Replace pants on athlete in Image 1 with bottom garment from Image 2 as full-length athletic track pants. ';
        } else if (body.tryOnTarget === 'both' || isOutfit) {
          testPrompt += 'Dress athlete in Image 1 wearing matching top and bottom sportswear outfit. ';
        } else {
          testPrompt += 'Put athletic garment from Image 2 onto athlete in Image 1 with realistic sportswear fit and high fidelity. ';
        }
      }
      if (body.color && typeof body.color === 'string' && body.color.trim()) {
        testPrompt += `Exact fabric color: ${body.color.trim()}. Maintain true garment dye and athlete kit tones with accurate color matching. `;
      }
      if (body.prompt && typeof body.prompt === 'string' && body.prompt.trim()) {
        testPrompt += `User Instructions: ${body.prompt.trim()}. `;
      }
      const dryGarmentOpts = composeGarmentOptionsServerPrompt(body.garmentOptions);
      if (dryGarmentOpts.promptText) {
        testPrompt += `${dryGarmentOpts.promptText}. `;
      }
      testPrompt += "CRITICAL POSE & PROP PRESERVATION: Keep model's exact face, skin tone, hair, posture, and props (basketball/gear) completely untouched.";

      return res.json({
        ok: true,
        dryRun: true,
        creditsUsed: 0,
        userCredits: typeof req.user?.credits === 'number' ? req.user.credits : 0,
        target: body.tryOnTarget || (body.category === 'bottoms' ? 'lower' : (isOutfit ? 'both' : 'upper')),
        color: body.color || '',
        modelPose: body.model || body.targetModel || 'Selected Model Pose',
        garmentViews: viewsToUse,
        totalImagesSent: (viewsToUse.length > 0 ? viewsToUse.length + 1 : 2),
        maxAllowedImages: 6,
        withinLimit: (viewsToUse.length > 0 ? viewsToUse.length + 1 : 2) <= 6,
        composedPrompt: testPrompt.trim(),
        resolution: resolution.toUpperCase(),
        mode: isSwap ? 'swap' : (isOutfit ? 'outfit' : 'tryon')
      });
    }

    /* ==============================================================
       Fashn AI Multimodal Agent: 1-Pass Full Outfit, Try-On & Swap
       (1 Credit, 1 Generation, Preserves Props/Basketball & Colors)
       ============================================================== */
    const hasSpecialPromptOrProps = Boolean(
      (body.prompt && body.prompt.trim()) ||
      (body.color && body.color.trim()) ||
      body.category === 'bottoms' ||
      body.preserveProps ||
      garmentViews
    );

    if (isOutfit || isSwap || (mode === 'tryon' && (body.cloth || garmentViews) && body.model)) {
      // Deduct credits atomically ONCE before running (1 credit for 1K, 3 for 2K)
      const deducted = await deductUserCredits(req.user, creditsNeeded, dailyModels);
      if (!deducted.ok) {
        return res.status(402).json({
          error: 'insufficient_credits',
          message: `You have ${deducted.remainingCredits} credit${deducted.remainingCredits === 1 ? '' : 's'} remaining, but ${creditsNeeded} credits are required for ${resolution.toUpperCase()} quality. Please upgrade your plan.`,
        });
      }
      const remainingCredits = deducted.remainingCredits;
      req.user.credits = remainingCredits;

      const agentJobId = `agent_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      lockUser(req, agentJobId, genFingerprint);

      let images = [];
      let agentPrompt = '';

      if (isSwap) {
        const [targetUri, sourceUri] = await Promise.all([
          toDataUri(body.targetModel || body.model),
          toDataUri(body.sourceModel || body.source || body.cloth),
        ]);
        images = [targetUri, sourceUri];
        agentPrompt += 'Model Garment Replacement: Dress the target model in Image 1 with the exact clothing from Image 2, fitted naturally to their pose and physique. ' +
          'HAND & HELD OBJECT PRESERVATION: If either model in Image 1 or Image 2 is holding an object, sports ball (basketball, football, volleyball, cricket ball), racket, bat, prop, or equipment in their hands, STRICTLY PRESERVE the object and hand grip intact with 100% fidelity. Do NOT remove or erase hand-held sports objects. ';
      } else if (garmentViews) {
        const viewsToUse = garmentViews.slice(0, 5);
        const [modelUri, ...garmentUris] = await Promise.all([
          toDataUri(body.model),
          ...viewsToUse.map((v) => toDataUri(v.url)),
        ]);
        images = [modelUri, ...garmentUris];

        const viewLabels = viewsToUse.map((v, i) => `Image ${i + 2}: ${v.label || v.role || `View ${i + 1}`}`).join(', ');
        agentPrompt += `Multi-Angle Garment Synthesis: Dress the model in Image 1 with the authentic garment shown across the reference photos (${viewLabels}). ` +
          'Synthesize all provided reference views dynamically: transfer the front design, back patterns, collar, sleeves, and graphics onto the model in Image 1 matching the model’s posture and natural styling. ';

        if (body.tryOnTarget === 'lower' || body.category === 'bottoms') {
          agentPrompt += 'Target: Lower body. Dress the model’s legs with the bottom garment from the reference views, matching its exact silhouette, length, waistband, and side details. Keep top shirt, face, shoes, and posture intact. ';
        } else if (body.tryOnTarget === 'both' || isOutfit) {
          agentPrompt += 'Target: Complete outfit. Dress the model in the complete matching outfit from the reference views, applying top to torso and bottom to legs. ';
        } else {
          agentPrompt += 'Target: Upper body. Dress the model’s upper torso with the garment from the reference views, keeping existing pants, shoes, and body intact. ';
        }
      } else if (isOutfit) {
        const [modelUri, topClothUri, bottomClothUri] = await Promise.all([
          toDataUri(body.model),
          toDataUri(body.topCloth || body.cloth),
          body.bottomCloth ? toDataUri(body.bottomCloth) : Promise.resolve(null),
        ]);
        images = bottomClothUri ? [modelUri, topClothUri, bottomClothUri] : [modelUri, topClothUri];
        if (bottomClothUri) {
          agentPrompt += 'Dress the model in Image 1 wearing both garments simultaneously: the top garment from Image 2 and the bottom garment from Image 3 as a complete matching outfit. ';
        } else {
          agentPrompt += 'Put the garment from Image 2 onto the model in Image 1 with realistic fit and natural style. ';
        }
      } else {
        const [modelUri, singleClothUri] = await Promise.all([
          toDataUri(body.model),
          toDataUri(body.cloth),
        ]);
        images = [modelUri, singleClothUri];
        const isTracksuitOrSet = Boolean(
          body.category === 'one-pieces' ||
          body.tryOnTarget === 'both' ||
          (typeof body.clothName === 'string' && /tracksuit|suit|outfit|set|kit|combo|track/i.test(body.clothName)) ||
          (typeof body.prompt === 'string' && /tracksuit|suit|outfit|both|track\s*pant/i.test(body.prompt))
        );
        if (isTracksuitOrSet) {
          agentPrompt += 'Target: Complete Tracksuit / Sports Outfit. Dress the model in Image 1 wearing the complete athletic tracksuit from Image 2 (both the upper jacket/top and the matching track pants/bottoms simultaneously). Ensure matching fabric, colors, and side patterns on both top and bottom with 100% fidelity. ';
        } else if (body.category === 'bottoms' || body.tryOnTarget === 'lower') {
          agentPrompt += 'Target: Lower body. Dress the model’s legs in Image 1 with the bottom garment from Image 2, matching its exact length, waistband, and details. Keep existing top, face, and shoes intact. ';
        } else {
          agentPrompt += 'Target: Upper body. Dress the model’s upper torso in Image 1 with the garment from Image 2, faithfully replicating its cut, sleeve length, neckline, and graphics. Keep existing pants, shoes, and body intact. ';
        }
      }

      const userPrompt = (body.prompt || '').trim();
      const effectiveTarget = body.tryOnTarget || (body.category === 'bottoms' ? 'lower' : body.category === 'one-pieces' ? 'both' : 'upper');
      const garmentOptInfo = composeGarmentOptionsServerPrompt(body.garmentOptions, effectiveTarget);
      const userWantsRemoveShivNaresh = /remove.*(?:company.*logo|company.*text|shiv-naresh|shiv naresh)|without.*(?:shiv-naresh|shiv naresh)/i.test(userPrompt);
      const userWantsRemoveAllLogo = garmentOptInfo.removeLogo || /remove.*(?:all\s+logos?|every\s+logo|all\s+branding|unbranded)/i.test(userPrompt);
      const userWantsRemoveLogo = userWantsRemoveShivNaresh || userWantsRemoveAllLogo || /remove.*(?:logo|brand)/i.test(userPrompt);

      // Universal dynamic fidelity rules: Full-body vertical preservation, 3D realism, true fabric drape, and natural styling matching model
      const hoodRuleBlock = garmentOptInfo.allowHood
        ? `${garmentOptInfo.promptText ? garmentOptInfo.promptText + '. ' : ''}Render the hoodie cap/hood cleanly and naturally attached to the neckline with realistic fabric folds. `
        : 'COLLAR & HOOD INTEGRITY (STRICT HOODLESS STAND-COLLAR DEFAULT): Derive collar, neckline, and hood styling strictly from the reference garment in Image 2. ' +
          'If the reference garment in Image 2 is a track jacket, windcheater, zip jacket, jersey, or tracksuit with a stand collar or funnel neck (or if prompt specifies stand collar / zipped / hoodless), the garment MUST be rendered 100% HOODLESS. ' +
          'Do NOT invent, attach, or drape any hood, cap, hoodie pouch, drawstrings, or bunched fabric behind the neck, ears, or across the upper back/shoulders. ' +
          'The nape and back of neck must show only the neat, clean upright stand collar seam and natural skin/hairline. ' +
          'Only render a hood if the reference garment in Image 2 is explicitly an attached pullover/zip hoodie with an attached hood. ';

      let dynamicFidelityRules =
        'FULL-BODY HEAD-TO-TOE PRESERVATION: Render the complete athlete model from top of head/hair down to sneakers without cropping the edges, shoes, or head. Keep the entire full-body vertical frame complete and centered. ' +
        'MODEL INTEGRITY: Strictly preserve the model in Image 1 intact — maintain their exact face, facial expression, skin tone, natural hair, athletic physique, posture, and shoes with 100% fidelity. ' +
        hoodRuleBlock +
        (garmentOptInfo.promptText && !garmentOptInfo.allowHood ? `${garmentOptInfo.promptText}. ` : '') +
        'GARMENT ACCENTS & PATTERN FIDELITY: Faithfully replicate all garment patterns, bold accent lines, side panels, seam details, color gradients, and textures directly from the reference garment photos with 100% precision. ' +
        'Preserve the exact original garment color scheme, all accent stripes, shoulder patterns, and panel details with exact 1:1 reproduction, sharp and visible without solid-color flattening, color alteration, or inventing unuploaded colors. ' +
        'If the model in Image 1 is facing backwards (back view), synthesize the back view of the garment corresponding faithfully to the front garment design, color palette, and textures. ' +
        'MODEL ACCESSORIES & INTEGRITY: Strictly preserve the model’s natural posture, accessories, watches, wristbands, and shoes from Image 1 intact with 100% fidelity. Do NOT remove worn accessories or alter the model’s natural stance. ' +
        'CRITICAL HANDS & HELD PROPS PRESERVATION: Strictly preserve the model’s hands, fingers, and any object, sports ball (basketball, football, volleyball, cricket ball), racket, bat, bottle, equipment, or prop held in the hands with 100% fidelity. Do NOT erase, blur, alter, or remove hand-held objects or sports equipment. If the model or reference is holding an object in their hand, retain that exact hand-held object with natural fingers and grip. ' +
        '3D REALISTIC FABRIC DEPTH & ANATOMICAL WRAPPING: The athletic sportswear must NOT appear as a flat 2D decal, sticker, or painted texture. Render authentic three-dimensional physical depth, dynamic fabric drape, and realistic micro-tension wrinkles around seams, waist, armpits, and elbows conforming to the athlete’s muscular physique and posture. ' +
        'STRICT VISUAL REFERENCE FIDELITY: Mirror the exact garment shown in the reference photos with complete fidelity. Accurately replicate its cut, sleeve length, closures, textures, and patterns. ';

      if (userWantsRemoveShivNaresh && !userWantsRemoveAllLogo) {
        dynamicFidelityRules +=
          'REMOVE ONLY COMPANY BRANDING: Remove ONLY the company manufacturer logo (white animal emblem) and company name text "SHIV-NARESH". Naturally fill that exact area with the original fabric color, texture, and shading. STRICTLY PRESERVE all other graphic patterns, design stripes, sleeve prints, team typography, and garment styles intact without altering them. ';
      } else if (userWantsRemoveAllLogo) {
        dynamicFidelityRules +=
          'REMOVE ALL BRAND LOGOS: Strictly remove all brand logos and manufacturer emblems from the clothing, naturally restoring the fabric so the garment is unbranded. Preserve all underlying fabric patterns and stripes. ';
      } else if (userWantsRemoveLogo) {
        dynamicFidelityRules +=
          'REMOVE BRAND LOGOS: Remove brand logos from the clothing while preserving all underlying fabric patterns, seam lines, and graphic styling. ';
      } else {
        dynamicFidelityRules +=
          'BRAND LOGO FIDELITY & NO DUPLICATION: Render only authentic single brand logos present on the garment reference photos (one on chest, one on thigh). Do NOT invent duplicate or repeated second logos. ';
      }

      let universalNegative = garmentOptInfo.allowHood
        ? 'no baseball cap, no beanie, no helmet, no visor (unless worn by the reference model in Image 1), no deformed fingers, no missing fingers, no mutilated hands, no different face, no plastic skin, no cartoon, no text artefacts, no watermark'
        : 'no baseball cap, no beanie, no helmet, no visor (unless worn by the reference model in Image 1), no hood behind neck, no draped hood, no bunched fabric at nape, no hanging hoodie pouch, no cap behind neck, no deformed fingers, no missing fingers, no mutilated hands, no different face, no plastic skin, no cartoon, no text artefacts, no watermark';

      if (garmentOptInfo.negativeAdditions.length > 0) {
        universalNegative += ', ' + garmentOptInfo.negativeAdditions.join(', ');
      }

      if (userWantsRemoveShivNaresh && !userWantsRemoveAllLogo) {
        universalNegative += ', no shiv-naresh text, no manufacturer animal logo';
      } else if (userWantsRemoveAllLogo || userWantsRemoveLogo) {
        universalNegative += ', no logo, no company text, no shiv-naresh, no brand name, no wordmark, no emblem';
      } else {
        universalNegative += ', no extra logos, no duplicate logos';
      }

      dynamicFidelityRules += `UNIVERSAL NEGATIVE PROMPT: ${universalNegative}. `;

      agentPrompt += dynamicFidelityRules;

      if (body.color && typeof body.color === 'string' && body.color.trim()) {
        agentPrompt += `Exact fabric color: ${body.color.trim()}. Maintain true garment dye and athlete kit tones with accurate color matching. `;
      }
      if (body.prompt && typeof body.prompt === 'string' && body.prompt.trim()) {
        const cleanedUserPrompt = body.prompt
          .replace(/ATHLETIC HOODED TRACKSUIT \([^)]+\):[^.]*\./gi, '')
          .replace(/CLASSIC ZIP JACKET \([^)]+\):[^.]*\./gi, '')
          .replace(/ACTIVE SPORTS \([^)]+\):[^.]*\./gi, '')
          .replace(/WINDCHEATER JACKET \([^)]+\):[^.]*\./gi, '')
          .replace(/PULLOVER HOODIE \([^)]+\):[^.]*\./gi, '')
          .replace(/do not change the clothing['’]?s shape[^.]*\./gi, '')
          .replace(/do not add any new logo[^.]*\./gi, '')
          .replace(/STRICT RULE: Remove ONLY the company logo[^.]*\./gi, '')
          .replace(/The final result must look like a real, unbranded version of the original clothing[^.]*\./gi, '')
          .replace(/·\s*·/g, '·')
          .trim();
        if (cleanedUserPrompt) {
          agentPrompt += `Specific styling instructions: ${cleanedUserPrompt}. `;
        }
      }
      if (is2k) {
        agentPrompt += 'Render in 2K Ultra HD studio resolution with razor-sharp fabric weave and realistic texture. ';
      }

      ephemeralSet('localJob', agentJobId, {
        id: agentJobId,
        status: 'processing',
        output: null,
        error: null,
        userId: req.user._id,
        creditsUsed: creditsNeeded,
        startedAt: Date.now(),
      }, localJobMap);

      // Record atomically in MongoDB (no full-list read/write race across concurrent users)
      try {
        await upsertGenerationAtomic({
          id: agentJobId,
          userId: req.user._id,
          userEmail: req.user.email || 'user',
          userName: req.user.name || '',
          type: isSwap ? 'model-swap' : 'tryon',
          mode: isSwap ? 'swap' : (isOutfit ? 'outfit' : 'tryon'),
          resolution: resolution.toUpperCase(),
          creditsUsed: creditsNeeded,
          status: 'processing',
          error: null,
          prompt: (body.prompt && body.prompt.trim()) ? body.prompt.trim() : (body.clothName ? `Sportswear Render · ${body.clothName}` : 'Studio Sportswear Render'),
          systemPrompt: agentPrompt,
          cloth: isSwap ? 'Model Swap Persona' : (isOutfit ? 'Full Outfit (Top + Bottom)' : 'Athletic Garment'),
          model: typeof body.model === 'string' ? (body.model.startsWith('data:') ? 'Custom Model' : body.model) : (body.sourceModel || ''),
          outputUrl: null,
          createdAt: Date.now(),
        });
      } catch { }

      // Fire off agent job in background
      runAgentJob({
        jobId: agentJobId,
        state,
        prompt: agentPrompt,
        images,
        userId: req.user._id,
        creditsNeeded,
      });

      return res.json({
        id: agentJobId,
        mode: isSwap ? 'swap' : (isOutfit ? 'outfit' : 'tryon'),
        credits: remainingCredits,
        creditsUsed: creditsNeeded,
      });
    }

    /* validate that image URLs/paths actually exist before calling Fashn */
    const { model_name, fields } = buildRequest(mode, state, {
      ...body,
      cloth: body.cloth,
      model: body.model,
      source: body.source,
      sourceModel: body.sourceModel || body.model,
      targetModel: body.targetModel,
    }, is2k);

    /* convert every referenced image into a format FASHN can read in parallel */
    const entries = Object.entries(fields);
    let inputs;
    try {
      const convertedEntries = await Promise.all(
        entries.map(async ([key, value]) => {
          if (typeof value === 'string' && /^(\/|https?:|data:)/.test(value) && key !== 'prompt') {
            const uri = await toDataUri(value);
            return [key, uri];
          }
          return [key, value];
        })
      );
      inputs = Object.fromEntries(convertedEntries);
    } catch (imgErr) {
      return res.status(400).json({
        error: 'image_error',
        message: imgErr.message || 'Could not load input images for rendering. Please re-upload.',
      });
    }

    /* sanitize inputs strictly for Fashn API: Fashn only allows model-specific image/prompt fields */
    delete inputs.generation_mode;
    delete inputs.resolution;
    delete inputs.target_image;
    delete inputs.face_image;
    if (model_name === 'tryon-max') {
      delete inputs.category;
      delete inputs.mode;
      delete inputs.garment_photo_type;
      delete inputs.prompt;
    } else if (model_name.startsWith('tryon') || mode === 'tryon') {
      delete inputs.prompt;
      // keep mode='quality', category, and garment_photo_type for tryon-v1.6
    } else {
      delete inputs.mode;
    }

    /* unique request ID to track job without colliding on field names */
    const requestKey = `job-${req.user?._id || 'guest'}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    activeJobs.add(requestKey);

    /* auto-clear after 120s regardless */
    const clearTimer = setTimeout(() => activeJobs.delete(requestKey), 120000);

    try {
      const response = await fetch(`${FASHN}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.apiKey}` },
        body: JSON.stringify({ model_name, inputs }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        activeJobs.delete(requestKey);
        clearTimeout(clearTimer);
        let msg = data.message || data.detail || `The render service rejected the request (${response.status})`;
        /* Fashn.ai sometimes returns "Rendering is off" for auth/key problems — clarify */
        if (
          typeof msg === 'string' &&
          (msg.toLowerCase().includes('rendering is off') ||
            msg.toLowerCase().includes('no render key') ||
            response.status === 401 ||
            response.status === 403)
        ) {
          msg = `Fashn.ai rejected the API key (${response.status}). Please re-save your API key in the Admin panel. Original: ${msg}`;
        }
        await recordSystemProblem({
          module: 'image-generation',
          severity: 'error',
          userEmail: req.user?.email || 'guest',
          userId: req.user?._id,
          title: `Image Generation Rejected (HTTP ${response.status})`,
          message: msg,
          details: { mode, resolution, responseData: data },
        });
        /* Record rejection atomically for Admin ledger */
        try {
          await upsertGenerationAtomic({
            id: crypto.randomUUID(),
            userId: req.user?._id || 'guest',
            userEmail: req.user?.email || 'guest',
            userName: req.user?.name || '',
            type: mode === 'swap' ? 'model-swap' : 'tryon',
            mode: mode || 'tryon',
            resolution: resolution.toUpperCase(),
            creditsUsed: 0,
            status: 'failed',
            error: msg,
            prompt: body.prompt || '',
            createdAt: Date.now(),
          });
        } catch { }

        return res.status(response.status).json({
          error: data.error || 'render_error',
          message: msg,
        });
      }
      /* store the job id → key mapping so we can clean up when it completes */
      if (data.id) {
        lockUser(req, data.id, genFingerprint);
        ephemeralSet('jobKey', data.id, {
          requestKey,
          clearTimer,
          userId: req.user?._id,
          userLockKey: getUserLockKey(req),
          creditsUsed: creditsNeeded,
          createdAt: Date.now(),
        }, jobKeyMap);

        /* Record active generation atomically so concurrent users never overwrite each other */
        try {
          await upsertGenerationAtomic({
            id: data.id,
            userId: req.user?._id || 'guest',
            userEmail: req.user?.email || 'guest',
            userName: req.user?.name || '',
            type: mode === 'swap' ? 'model-swap' : 'tryon',
            mode,
            resolution: resolution.toUpperCase(),
            creditsUsed: creditsNeeded,
            status: 'processing',
            error: null,
            prompt: body.prompt || '',
            cloth: typeof body.cloth === 'string' ? (body.cloth.startsWith('data:') ? 'Custom Upload' : body.cloth) : '',
            model: typeof body.model === 'string' ? (body.model.startsWith('data:') ? 'Custom Model' : body.model) : (body.sourceModel || ''),
            sourceModel: typeof body.sourceModel === 'string' ? (body.sourceModel.startsWith('data:') ? 'Custom Model' : body.sourceModel) : '',
            targetModel: typeof body.targetModel === 'string' ? (body.targetModel.startsWith('data:') ? 'Target Model' : body.targetModel) : '',
            outputUrl: null,
            createdAt: Date.now(),
          });
        } catch (logErr) {
          console.error('[generations] Failed to write generation log:', logErr.message);
        }
      }

      /* deduct credits and increment model usage counters (credits are permanent — no daily reset) */
      let remainingCredits = userCredits;
      if (req.user && req.user._id) {
        const deducted = await deductUserCredits(req.user, creditsNeeded, dailyModels);
        remainingCredits = deducted.ok ? deducted.remainingCredits : Math.max(0, userCredits - creditsNeeded);
        req.user.credits = remainingCredits;
        if (deducted.ok) {
          req.user.modelsGenerated = deducted.modelsGenerated;
          req.user.dailyModelsUsed = deducted.dailyModelsUsed;
        }
        console.log(`[billing] Deducted ${creditsNeeded} credit(s) for ${resolution.toUpperCase()} generation (${mode}). User ${req.user.email} remaining: ${remainingCredits}`);
      }

      res.json({ id: data.id, mode, credits: remainingCredits, creditsUsed: creditsNeeded });
    } catch (fetchErr) {
      activeJobs.delete(requestKey);
      clearTimeout(clearTimer);
      await recordSystemProblem({
        module: 'image-generation',
        severity: 'error',
        userEmail: req.user?.email || 'guest',
        userId: req.user?._id,
        title: 'Image Generation Network/Fetch Failure',
        message: fetchErr.message,
        stack: fetchErr.stack,
      });
      throw fetchErr;
    }
  } catch (error) {
    try {
      await upsertGenerationAtomic({
        id: crypto.randomUUID(),
        userId: req.user?._id || 'guest',
        userEmail: req.user?.email || 'guest',
        userName: req.user?.name || '',
        type: req.body?.mode === 'swap' ? 'model-swap' : 'tryon',
        mode: req.body?.mode || 'tryon',
        resolution: String(req.body?.resolution || '1k').toUpperCase(),
        creditsUsed: 0,
        status: 'failed',
        error: String(error.message || error),
        prompt: req.body?.prompt || '',
        createdAt: Date.now(),
      });
    } catch { }
    const isMissingAsset = /no longer available|image not found|missing image/i.test(error.message || '');
    if (!isMissingAsset) {
      await recordSystemProblem({
        module: 'image-generation',
        severity: 'error',
        userEmail: req.user?.email || 'guest',
        userId: req.user?._id,
        title: 'Image Generation Exception',
        message: error.message,
        stack: error.stack,
      });
    }
    res.status(isMissingAsset ? 400 : 500).json({
      error: isMissingAsset ? 'missing_asset' : 'generate_failed',
      message: String(error.message || error),
    });
  }
});

/* map job id to its active-job key so we can clean up on completion */
const jobKeyMap = new Map();

if (!isServerless && process.env.NODE_ENV !== 'test') {
  const ONE_HOUR_MS = 60 * 60 * 1000;
  setInterval(() => {
    const cutoff = Date.now() - ONE_HOUR_MS;
    for (const [k, v] of localJobMap) {
      if ((v?.startedAt || 0) < cutoff) localJobMap.delete(k);
    }
    for (const [k, v] of recentUserGenerations) {
      if ((v?.time || 0) < cutoff) recentUserGenerations.delete(k);
    }
    for (const [k, v] of jobKeyMap) {
      if ((v?.createdAt || 0) < cutoff) {
        if (v?.clearTimer) clearTimeout(v.clearTimer);
        jobKeyMap.delete(k);
      }
    }
  }, 15 * 60 * 1000).unref?.();
}

app.get('/api/job/:id', auth.requireUser, async (req, res) => {
  try {
    const local = await ephemeralGet('localJob', req.params.id, localJobMap);
    if (local) {
      const isOwner = !local.userId || String(local.userId) === String(req.user._id || req.user.id) || req.user.isAdmin || req.user.role === 'admin';
      if (!isOwner) return res.status(403).json({ error: 'forbidden', message: 'Not authorized to access this job.' });
      if (local.status === 'completed') {
        unlockUser(req.params.id);
        return res.json({ id: req.params.id, status: 'completed', output: local.output });
      }
      if (local.status === 'failed') {
        unlockUser(req.params.id);
        return res.json({ id: req.params.id, status: 'failed', error: local.error || { message: 'Generation failed' } });
      }
      if (local.status === 'cancelled') {
        unlockUser(req.params.id);
        return res.json({ id: req.params.id, status: 'failed', error: { message: 'Generation cancelled by user' } });
      }
      return res.json({ id: req.params.id, status: 'processing' });
    }

    const mapping = await ephemeralGet('jobKey', req.params.id, jobKeyMap);
    const state = await readState();
    if (!state.apiKey) {
      return res.status(400).json({ error: 'not_ready', message: 'No API key configured.' });
    }
    const response = await fetch(`${FASHN}/status/${req.params.id}`, {
      headers: { Authorization: `Bearer ${state.apiKey}` },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      /* clean up active job on error */
      unlockUser(req.params.id);
      if (mapping) {
        if (mapping.userLockKey) ephemeralDelete('activeGen', mapping.userLockKey, activeUserGenerations);
        if (mapping.userId) ephemeralDelete('activeGen', `usr_${mapping.userId}`, activeUserGenerations);
        activeJobs.delete(mapping.requestKey);
        clearTimeout(mapping.clearTimer);
        ephemeralDelete('jobKey', req.params.id, jobKeyMap);
      }
      ephemeralDelete('activeGen', getUserLockKey(req), activeUserGenerations);
      return res.status(response.status).json({ error: data.error || 'render_error', message: data.message || data.detail || 'The render could not be checked.' });
    }

    /* clean up active job on completion or failure */
    if (data.status === 'completed' || data.status === 'failed') {
      unlockUser(req.params.id);
      if (mapping) {
        if (mapping.userLockKey) ephemeralDelete('activeGen', mapping.userLockKey, activeUserGenerations);
        if (mapping.userId) ephemeralDelete('activeGen', `usr_${mapping.userId}`, activeUserGenerations);
        activeJobs.delete(mapping.requestKey);
        clearTimeout(mapping.clearTimer);
        if (data.status === 'failed' && mapping.userId && mapping.creditsUsed > 0) {
          try {
            const r = await refundUserCredits(mapping.userId, mapping.creditsUsed);
            if (r.ok) {
              console.log(`[billing] Refunded ${mapping.creditsUsed} credits to billing account ${r.billingId} (for ${mapping.userId}) due to generation failure.`);
            }
          } catch (refundErr) {
            console.error('[billing] Failed to refund credits:', refundErr.message);
          }
        }
        ephemeralDelete('jobKey', req.params.id, jobKeyMap);
      }
    }

    if (data.status === 'completed' && Array.isArray(data.output)) {
      const originalRemoteUrls = [...data.output];
      const local = [];
      for (let i = 0; i < data.output.length; i += 1) {
        const remote = data.output[i];
        if (!/^https?:/.test(remote)) {
          local.push(remote);
          continue;
        }
        const isVideo = remote.endsWith('.mp4') || remote.includes('.mp4');
        const ext = isVideo ? 'mp4' : 'png';
        const file = `${req.params.id}-${i}.${ext}`;
        const target = path.join(GENERATED, file);
        let savedLocally = false;
        try {
          await fs.access(target);
          savedLocally = true;
        } catch {
          try {
            const img = await fetch(remote);
            if (img.ok) {
              await fs.writeFile(target, Buffer.from(await img.arrayBuffer()));
              savedLocally = true;
            }
          } catch { }
        }

        /* Persist generated image permanently to Cloudinary (never imgbb) */
        let permanent = '';
        if (!isVideo) {
          try {
            const map = await readHosted();
            const cachedHosted = map.generated?.[file] || '';
            if (cachedHosted && cachedHosted.includes('res.cloudinary.com')) {
              permanent = cachedHosted;
            } else {
              let cdn = await uploadToCloudinary(remote, String(req.user?._id || 'gen'), `gen-${req.params.id}`).catch(() => null);
              if ((!cdn?.secure_url || (!cdn.secure_url.includes('res.cloudinary.com') && !cdn.viaImgbbCutoff)) && savedLocally) {
                const buf = await fs.readFile(target);
                cdn = await uploadToCloudinary(`data:image/png;base64,${buf.toString('base64')}`, String(req.user?._id || 'gen'), `gen-${req.params.id}`).catch(() => null);
              }
              if (cdn?.secure_url && (cdn.secure_url.includes('res.cloudinary.com') || cdn.viaImgbbCutoff)) {
                permanent = cdn.secure_url;
                if (cdn.viaImgbbCutoff) {
                  data.cloudinaryCutoffPending = true;
                }
                map.generated = map.generated || {};
                map.generated[file] = permanent;
                await saveHosted(map);
              }
            }
          } catch {
            /* local copy still works */
          }
        }

        // Safe fallback: prioritize non-expiring cloud URL or verified local copy over fragile hosts
        const safePermanent = (permanent && (!permanent.includes('ibb.co') || data.cloudinaryCutoffPending)) ? permanent : '';
        const finalUrl = safePermanent || (savedLocally ? `/generated/${file}` : remote) || remote;
        local.push(finalUrl);
      }
      data.output = local;
      data.remoteUrl = originalRemoteUrls[0] || local[0];
      data.highResUrl = local[0] || originalRemoteUrls[0];

      if (data.status === 'completed' || data.status === 'failed') {
        try {
          const genList = await readGenerations();
          let found = genList.find((g) => g.id === req.params.id);
          const rawOutput = (Array.isArray(data.output) && data.output[0]) ? data.output[0] : null;
          const directUpstream = (Array.isArray(originalRemoteUrls) && originalRemoteUrls[0] && /^https?:/.test(originalRemoteUrls[0])) ? originalRemoteUrls[0] : null;
          const finalUrl = rawOutput || directUpstream;

          if (found) {
            found.status = data.status === 'completed' ? 'completed' : 'failed';
            if (data.status === 'completed') {
              found.outputUrl = finalUrl;
              found.url = finalUrl;
              found.remoteUrl = directUpstream || finalUrl;
              found.highResUrl = finalUrl || directUpstream;
              if (data.cloudinaryCutoffPending) {
                found.cloudinaryCutoffPending = true;
                found.cloudinaryCutoffAt = Date.now();
              }
            } else {
              found.error = data.error || data.message || data.detail || 'Render rejected or failed on cluster.';
            }
            found.completedAt = Date.now();
          } else {
            found = {
              id: req.params.id,
              userId: req.user?._id || mapping?.userId || 'guest',
              userEmail: req.user?.email || 'guest',
              userName: req.user?.name || '',
              type: 'tryon',
              mode: 'tryon',
              status: data.status === 'completed' ? 'completed' : 'failed',
              outputUrl: finalUrl,
              url: finalUrl,
              remoteUrl: directUpstream || finalUrl,
              highResUrl: finalUrl || directUpstream,
              createdAt: Date.now(),
              completedAt: Date.now(),
              ...(data.cloudinaryCutoffPending ? { cloudinaryCutoffPending: true, cloudinaryCutoffAt: Date.now() } : {}),
            };
            genList.unshift(found);
          }
          await writeGenerations(genList);
        } catch (genUpdateErr) {
          console.error('[generations] Failed to update status in generations.json:', genUpdateErr.message);
        }
      }
    }

    res.json(data);
  } catch (error) {
    res.status(500).json({ error: 'status_failed', message: String(error.message || error) });
  }
});

/* Cancel a running job and refund the credit — strictly available during first 8 seconds */
app.post('/api/job/:id/cancel', auth.requireUser, async (req, res) => {
  try {
    const local = await ephemeralGet('localJob', req.params.id, localJobMap);
    if (local) {
      const elapsedSec = (Date.now() - (local.startedAt || Date.now())) / 1000;
      if (elapsedSec > 10) {
        return res.status(400).json({
          error: 'cancellation_window_expired',
          message: 'The 8-second cancellation window has expired. GPU render is already locked in processing.',
        });
      }
      local.status = 'cancelled';
      if (local.abortController) {
        try { local.abortController.abort(); } catch { }
      }
      unlockUser(req.params.id);
      let refunded = false;
      let refundedCredits = 0;
      if (local.userId && local.creditsUsed > 0 && !local.refunded) {
        local.refunded = true;
        try {
          const r = await refundUserCredits(local.userId, local.creditsUsed);
          if (r.ok) {
            refundedCredits = local.creditsUsed;
            refunded = true;
            console.log(`[billing] Refunded ${refundedCredits} credits to billing account ${r.billingId} (for ${local.userId}) on agent cancel within 8s window.`);
          }
        } catch (refundErr) {
          console.error('[billing] Failed to refund agent credits on cancel:', refundErr.message);
        }
      }
      ephemeralSet('localJob', req.params.id, local, localJobMap);
      return res.json({ ok: true, cancelled: true, refunded, refundedCredits, message: 'Generation cancelled within 8s window. Credits refunded.' });
    }

    const mapping = await ephemeralGet('jobKey', req.params.id, jobKeyMap);
    if (mapping?.startedAt) {
      const elapsedSec = (Date.now() - mapping.startedAt) / 1000;
      if (elapsedSec > 10) {
        return res.status(400).json({
          error: 'cancellation_window_expired',
          message: 'The 8-second cancellation window has expired. GPU render is already locked in processing.',
        });
      }
    }

    const state = await readState();
    if (!state.apiKey) return res.status(400).json({ error: 'not_ready' });

    // Try to cancel at Fashn.ai (best-effort — may already be processing)
    const cancelResp = await fetch(`${FASHN}/cancel/${req.params.id}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${state.apiKey}` },
    }).catch(() => null);

    // Refund credits regardless of whether Fashn cancel succeeds
    let refunded = false;
    let refundedCredits = 0;
    if (mapping && mapping.userId && mapping.creditsUsed > 0) {
      try {
        const r = await refundUserCredits(mapping.userId, mapping.creditsUsed);
        if (r.ok) {
          refundedCredits = mapping.creditsUsed;
          refunded = true;
          console.log(`[billing] Refunded ${refundedCredits} credits to billing account ${r.billingId} (for ${mapping.userId}) on user cancel.`);
        }
      } catch (refundErr) {
        console.error('[billing] Cancel refund failed:', refundErr.message);
      }
      if (mapping) {
        if (mapping.userLockKey) ephemeralDelete('activeGen', mapping.userLockKey, activeUserGenerations);
        if (mapping.userId) ephemeralDelete('activeGen', `usr_${mapping.userId}`, activeUserGenerations);
        activeJobs.delete(mapping.requestKey);
        clearTimeout(mapping.clearTimer);
        ephemeralDelete('jobKey', req.params.id, jobKeyMap);
      }
    }
    unlockUser(req.params.id);
    ephemeralDelete('activeGen', getUserLockKey(req), activeUserGenerations);

    res.json({
      ok: true,
      cancelled: cancelResp?.ok ?? false,
      refunded,
      refundedCredits,
      message: refunded ? `Job cancelled and ${refundedCredits} credit${refundedCredits !== 1 ? 's' : ''} refunded.` : 'Job cancelled.',
    });
  } catch (err) {
    res.status(500).json({ error: 'cancel_failed', message: String(err.message || err) });
  }
});

/* Self-healing unlock endpoint to clear any lingering generation locks */
app.post('/api/user/unlock', auth.requireUser, (req, res) => {
  ephemeralDelete('activeGen', getUserLockKey(req), activeUserGenerations);
  if (req.user?._id) {
    ephemeralDelete('activeGen', `usr_${req.user._id}`, activeUserGenerations);
    recentUserGenerations.delete(req.user._id);
  }
  res.json({ ok: true });
});

/* --------------------------------------------------- user generations (library) */
export function buildGenerationOwnerFilter(user, { allowViewAll = false } = {}) {
  if (!user) return { _id: { $exists: false } };
  const isAdmin = Boolean(user.isAdmin || user.role === 'admin');
  const canViewAll = allowViewAll && Boolean(user.features?.canViewAllAssets || user.canViewAllAssets);
  if (isAdmin || canViewAll) return null;

  const currentUserId = String(user._id || user.id || '').trim();
  const currentUserEmail = String(user.email || '').toLowerCase().trim();
  const ownerOr = [];
  if (currentUserId) {
    ownerOr.push({ userId: currentUserId });
    if (/^[0-9a-fA-F]{24}$/.test(currentUserId)) {
      ownerOr.push({ userId: new ObjectId(currentUserId) });
    }
  }
  if (currentUserEmail) {
    const emailRegex = new RegExp(`^${currentUserEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    ownerOr.push({ userEmail: emailRegex });
  }
  if (ownerOr.length === 0) return { _id: { $exists: false } };
  return ownerOr.length === 1 ? ownerOr[0] : { $or: ownerOr };
}

export function isGenerationOwner(item, user) {
  if (!item || !user) return false;
  if (user.isAdmin || user.role === 'admin') return true;
  const currentUserId = String(user._id || user.id || '').trim();
  const currentUserEmail = String(user.email || '').toLowerCase().trim();
  const gUserId = item.userId ? String(item.userId).trim() : '';
  const gEmail = String(item.userEmail || '').toLowerCase().trim();
  return Boolean(
    (currentUserId && gUserId && gUserId === currentUserId) ||
    (currentUserEmail && gEmail && gEmail === currentUserEmail)
  );
}

export function buildGenerationIdFilter(rawIdOrIds) {
  if (Array.isArray(rawIdOrIds)) {
    const strIds = rawIdOrIds.map((v) => String(v || '').trim()).filter(Boolean);
    if (strIds.length === 0) return { _id: { $exists: false } };
    const orFilters = [{ id: { $in: strIds } }, { jobId: { $in: strIds } }];
    const objIds = strIds.filter((v) => /^[0-9a-fA-F]{24}$/.test(v)).map((v) => new ObjectId(v));
    if (objIds.length > 0) orFilters.push({ _id: { $in: objIds } });
    return { $or: orFilters };
  }
  const id = String(rawIdOrIds || '').trim();
  if (!id) return { _id: { $exists: false } };
  const orFilters = [{ id }, { jobId: id }];
  if (/^[0-9a-fA-F]{24}$/.test(id)) {
    orFilters.push({ _id: new ObjectId(id) });
  }
  return { $or: orFilters };
}

export function sortUserGenerations(items) {
  return [...items].sort((a, b) => {
    const timeA = Math.max(a.folderMovedAt || 0, a.createdAt || 0);
    const timeB = Math.max(b.folderMovedAt || 0, b.createdAt || 0);
    const orderA = typeof a.sortOrder === 'number' ? a.sortOrder : -timeA;
    const orderB = typeof b.sortOrder === 'number' ? b.sortOrder : -timeB;
    if (orderA !== orderB) return orderA - orderB;
    return timeB - timeA;
  });
}

async function cleanupGenerationMedia(gen, db) {
  if (!gen) return;
  const rawUrls = [
    gen.remoteUrl,
    gen.url,
    gen.outputUrl,
    gen.highResUrl,
    gen.thumbUrl,
    ...(Array.isArray(gen.output) ? gen.output : []),
  ].filter((u) => typeof u === 'string' && u.trim().length > 0);
  const uniqueUrls = [...new Set(rawUrls.map((u) => u.trim()))];

  const uploadFiles = new Set();
  const generatedFiles = new Set();
  const hostedAssetIds = new Set();

  const safeId = typeof gen.id === 'string' && gen.id && !gen.id.includes('..') && !gen.id.includes('/') && !gen.id.includes('\\')
    ? gen.id
    : null;
  if (safeId) {
    generatedFiles.add(`${safeId}-0.png`);
    hostedAssetIds.add(safeId);
  }

  if (gen.b2FileId || gen.b2FileName) {
    await b2DeleteFile({ fileId: gen.b2FileId || '', fileName: gen.b2FileName || '' }).catch(() => {});
  }

  for (const u of uniqueUrls) {
    if (u.includes('res.cloudinary.com')) {
      await destroyCloudinaryByUrl(u);
    }
    const cleanPath = u.split(/[?#]/)[0];
    const upMatch = /\/uploads\/([^/]+)$/i.exec(cleanPath);
    if (upMatch && !upMatch[1].includes('..')) {
      uploadFiles.add(upMatch[1]);
    }
    const genMatch = /\/generated\/([^/]+)$/i.exec(cleanPath);
    if (genMatch && !genMatch[1].includes('..')) {
      generatedFiles.add(genMatch[1]);
    }
    const hostedMatch = /\/hosted\/([^/]+)\/([^/]+)$/i.exec(cleanPath);
    if (hostedMatch && !hostedMatch[1].includes('..') && !hostedMatch[2].includes('..')) {
      hostedAssetIds.add(hostedMatch[2]);
      await fs.unlink(path.join(PUBLIC_DIR, 'hosted', hostedMatch[1], hostedMatch[2])).catch(() => {});
    }
  }

  await Promise.allSettled([
    ...[...uploadFiles].map((f) => fs.unlink(path.join(UPLOADS, f)).catch(() => {})),
    ...[...generatedFiles].map((f) => fs.unlink(path.join(GENERATED, f)).catch(() => {})),
  ]);

  if (db) {
    if (hostedAssetIds.size > 0) {
      await db.collection('hosted_assets').deleteMany({ id: { $in: [...hostedAssetIds] } }).catch(() => {});
    }
    // Remove orphaned user_uploads & share_links referencing this exact permanently-deleted image
    const ownerOr = [];
    if (gen.userId) ownerOr.push({ userId: String(gen.userId) });
    if (gen.userEmail) ownerOr.push({ userEmail: String(gen.userEmail).toLowerCase().trim() });
    const urlClauses = uniqueUrls.flatMap((u) => [{ url: u }, { remoteUrl: u }]);
    const idClauses = [...uploadFiles].map((id) => ({ id }));
    if ((urlClauses.length > 0 || idClauses.length > 0) && ownerOr.length > 0) {
      await db.collection('user_uploads').deleteMany({
        $and: [{ $or: [...urlClauses, ...idClauses] }, { $or: ownerOr }],
      }).catch(() => {});
    }
    if (safeId || uniqueUrls.length > 0) {
      const linkOr = [
        ...(safeId ? [{ 'items.id': safeId }] : []),
        ...(uniqueUrls.length > 0 ? [{ 'items.url': { $in: uniqueUrls } }] : []),
      ];
      if (linkOr.length > 0) {
        await db.collection('share_links').deleteMany({ $or: linkOr }).catch(() => {});
      }
    }
  }

  try {
    const hosted = await readHosted();
    let changed = false;
    for (const bucket of ['generated', 'uploads']) {
      if (!hosted[bucket] || typeof hosted[bucket] !== 'object') continue;
      for (const key of Object.keys(hosted[bucket])) {
        if (
          (safeId && key.includes(safeId)) ||
          generatedFiles.has(key) ||
          uploadFiles.has(key)
        ) {
          delete hosted[bucket][key];
          changed = true;
        }
      }
    }
    if (changed) await saveHosted(hosted);
  } catch { }
}

app.get('/api/user/generations', auth.requireUser, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const canViewAll = Boolean(
      req.user.isAdmin ||
      req.user.role === 'admin' ||
      req.user.features?.canViewAllAssets ||
      req.user.canViewAllAssets
    );
    const ownerFilter = buildGenerationOwnerFilter(req.user, { allowViewAll: true });
    const db = await getMongoDb();

    let list = [];
    let fetchedFromDb = false;
    if (db) {
      try {
        const baseQuery = {
          deleted: { $ne: true },
          isDeleted: { $ne: true },
          status: { $ne: 'failed' },
          $nor: [
            {
              status: 'processing',
              createdAt: { $lt: Date.now() - 5 * 60 * 1000 },
            },
          ],
        };
        const query = ownerFilter ? { $and: [baseQuery, ownerFilter] } : baseQuery;
        const docs = await db.collection('generations').find(query, { projection: { dataUrl: 0 } }).sort({ createdAt: -1 }).limit(25000).toArray();
        list = (docs || []).map((it) => {
          const clean = { ...it };
          delete clean._id;
          return clean;
        });
        fetchedFromDb = true;
      } catch (dbErr) {
        console.warn('[generations] MongoDB direct fetch warning:', dbErr.message);
      }
    }
    if (!fetchedFromDb) {
      list = await readGenerations();
    }

    let generatedFilesSet = null;
    const ensureGeneratedFiles = async () => {
      if (generatedFilesSet) return generatedFilesSet;
      try {
        const entries = await fs.readdir(GENERATED);
        generatedFilesSet = new Set(entries);
      } catch {
        generatedFilesSet = new Set();
      }
      return generatedFilesSet;
    };
    const filteredList = list.filter((g) => {
      if (g.deleted === true || g.isDeleted === true) return false;
      if (canViewAll) return true;
      return isGenerationOwner(g, req.user);
    });
    const needsLocalCheck = filteredList.some((g) => {
      const cands = [g.outputUrl, g.highResUrl, g.url, g.remoteUrl, (Array.isArray(g.output) ? g.output[0] : '')]
        .filter((u) => typeof u === 'string' && u.trim().length > 0);
      return cands.length > 0 && !cands.some((u) => u.includes('res.cloudinary.com') || (!u.includes('ibb.co') && !u.includes('imgbb.com')));
    });
    if (needsLocalCheck) await ensureGeneratedFiles();

    const items = filteredList.map((g) => {
      const candidates = [g.outputUrl, g.highResUrl, g.url, g.remoteUrl, (Array.isArray(g.output) ? g.output[0] : '')]
        .filter(Boolean)
        .filter((u) => typeof u === 'string' && u.trim().length > 0);

      // Skip records that failed or have no actual image outputs
      if (candidates.length === 0 || g.status === 'failed') {
        return null;
      }

      const b2Candidate = (g.b2Url && /^https?:\/\//i.test(g.b2Url) ? g.b2Url : null) || candidates.find((u) => isB2Url(u)) || null;
      const cloudinaryCandidate = candidates.find((u) => u.includes('res.cloudinary.com')) || null;
      const cleanCandidate = b2Candidate || cloudinaryCandidate || candidates.find((u) => !u.includes('ibb.co') && !u.includes('imgbb.com')) || null;
      let fallbackUrl = '';
      if (!cleanCandidate && g.id && g.id.length > 5 && !g.id.startsWith('agent_')) {
        if (generatedFilesSet?.has(`${g.id}-0.png`)) {
          fallbackUrl = `/generated/${g.id}-0.png`;
        }
      }
      const resolvedUrl = cleanCandidate || fallbackUrl || candidates[0] || '';
      if (!resolvedUrl) return null;

      const isEditedCalculated = Boolean(
        g.isEdited ||
        g.isNewSnapshot ||
        g.type === 'edit' ||
        (g.prompt && /\b(edit|edited|option b|hd vector|cropped)\b/i.test(g.prompt))
      );

      return {
        ...g,
        url: resolvedUrl,
        highResUrl: cleanCandidate || fallbackUrl || candidates[0] || resolvedUrl,
        isEdited: isEditedCalculated,
        folder: g.folder || (g.isManualUpload ? 'ready' : isEditedCalculated ? 'edited' : 'generated'),
      };
    }).filter(Boolean);

    res.json({ items: sortUserGenerations(items) });
  } catch (error) {
    res.status(500).json({ error: 'fetch_failed', message: error.message });
  }
});

app.get('/api/user/generations/bin', auth.requireUser, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const ownerFilter = buildGenerationOwnerFilter(req.user);
    const db = await getMongoDb();

    let list = [];
    let fetchedFromDb = false;
    if (db) {
      try {
        const deletedFilter = { $or: [{ deleted: true }, { isDeleted: true }] };
        const query = ownerFilter ? { $and: [deletedFilter, ownerFilter] } : deletedFilter;
        const docs = await db.collection('generations').find(query, { projection: { dataUrl: 0 } }).sort({ deletedAt: -1, createdAt: -1 }).limit(25000).toArray();
        list = (docs || []).map((it) => {
          const clean = { ...it };
          delete clean._id;
          return clean;
        });
        fetchedFromDb = true;
      } catch (dbErr) {
        console.warn('[generations/bin] MongoDB fetch warning:', dbErr.message);
      }
    }
    if (!fetchedFromDb) {
      list = await readGenerations();
    }

    const items = list
      .filter((g) => (g.deleted === true || g.isDeleted === true) && isGenerationOwner(g, req.user))
      .sort((a, b) => (b.deletedAt || b.createdAt || 0) - (a.deletedAt || a.createdAt || 0));

    res.json({ items });
  } catch (error) {
    res.status(500).json({ error: 'bin_fetch_failed', message: error.message });
  }
});

app.post('/api/user/generations', auth.requireUser, async (req, res) => {
  try {
    const {
      type = 'image',
      url,
      highResUrl,
      remoteUrl,
      thumbUrl = '',
      prompt = '',
      color = '',
      colorName = '',
      resolution = '1k',
      duration = 5,
      aspectRatio = '9:16',
      title = '',
    } = req.body || {};
    const safeThumbUrl = typeof thumbUrl === 'string' && /^(https?:\/\/|\/)/i.test(thumbUrl.trim()) ? thumbUrl.trim() : '';

    if (!url) {
      return res.status(400).json({ error: 'url_required', message: 'Generation URL is required.' });
    }

    let resolvedRemoteUrl = remoteUrl || '';
    let finalUrl = url;
    let finalHighRes = highResUrl || url;
    const targetId = req.body.id || req.body.jobId || crypto.randomUUID();

    // Convert raw data URLs (from canvas inpaint/stamp edits or Bulk Studio Send to Live).
    // Ready to Use uploads go straight to Storage 2 (B2) at max quality to preserve Cloudinary credits.
    let cutoffDiverted = false;
    let directB2Meta = null;
    const requestedFolder = req.body.folder || (Boolean(req.body.isEdited || type === 'edit' || (prompt && /\b(edit|edited|option b)\b/i.test(prompt))) ? 'edited' : 'generated');
    if (typeof finalUrl === 'string' && finalUrl.startsWith('data:')) {
      try {
        if (requestedFolder === 'ready' && isB2Configured()) {
          const media = await parseMediaSourceToBuffer(finalUrl).catch(() => null);
          if (media) {
            const safeId = String(targetId).replace(/[^a-zA-Z0-9._-]+/g, '-');
            const uploaded = await b2UploadBuffer(media.buffer, `ready/${safeId}.${media.ext}`, media.contentType).catch((e) => {
              console.warn('[generations] B2 direct upload fallback to Cloudinary:', e?.message || e);
              return null;
            });
            if (uploaded?.url) {
              directB2Meta = {
                b2Url: uploaded.url,
                b2FileId: uploaded.fileId,
                b2FileName: uploaded.fileName,
              };
              finalUrl = uploaded.url;
              finalHighRes = uploaded.url;
              resolvedRemoteUrl = uploaded.url;
            }
          }
        }
        if (!directB2Meta) {
          const cdn = await uploadToCloudinary(finalUrl, req.user._id, `gen-${Date.now()}`).catch(() => null);
          if (cdn?.secure_url && cdn.secure_url.startsWith('https://')) {
            finalUrl = cdn.secure_url;
            finalHighRes = cdn.secure_url;
            resolvedRemoteUrl = cdn.secure_url;
            if (cdn.viaImgbbCutoff) cutoffDiverted = true;
          } else {
            const imgbbUrl = await uploadBufferToImgbbFallback(finalUrl, 'edited').catch(() => null);
            if (imgbbUrl?.secure_url) {
              finalUrl = imgbbUrl.secure_url;
              finalHighRes = imgbbUrl.secure_url;
              resolvedRemoteUrl = imgbbUrl.secure_url;
            } else {
              const localUrl = await saveLocalAsset(finalUrl, 'sets', `${req.user._id}-gen`);
              if (localUrl) {
                finalUrl = localUrl;
                finalHighRes = localUrl;
                resolvedRemoteUrl = localUrl;
              }
            }
          }
        }
      } catch (uploadErr) {
        console.warn('[generations] saveLocalAsset error:', uploadErr.message);
        return res.status(500).json({ error: 'asset_save_failed', message: 'Failed to process edited image asset.' });
      }
    }

    // Safety guard: NEVER permit large raw base64 data URLs to be stored in Mongo url/highResUrl
    if (typeof finalUrl === 'string' && finalUrl.startsWith('data:') && finalUrl.length > 50000) {
      return res.status(400).json({ error: 'invalid_data_url', message: 'Raw data URL must be processed to asset.' });
    }

    if (!resolvedRemoteUrl && typeof finalUrl === 'string' && finalUrl.startsWith('/generated/')) {
      try {
        const filename = path.basename(finalUrl);
        const jobId = filename.replace(/-\d+\.[^.]+$/, '');
        const db = await getMongoDb();
        if (db) {
          const orig = await db.collection('generations').findOne({
            $or: [
              { id: jobId },
              { id: { $regex: `^${jobId}`, $options: 'i' } },
              { id: filename },
              { url: finalUrl },
              { outputUrl: finalUrl }
            ]
          });
          if (orig) {
            resolvedRemoteUrl = orig.remoteUrl || orig.highResUrl || '';
          }
        }
      } catch { }
    }

    const list = await readGenerations();

    const isEditedValue = Boolean(req.body.isEdited || type === 'edit' || (prompt && /\b(edit|edited|option b)\b/i.test(prompt)));

    // Check if an existing generation record matches this id or url:
    let existing = null;
    if (!isEditedValue && !req.body.isNewSnapshot) {
      if (targetId) {
        existing = list.find((g) => g.id === targetId || g.jobId === targetId);
      }
      if (!existing) {
        const incomingKeys = new Set([url, resolvedRemoteUrl, highResUrl, targetId].filter(Boolean));
        try {
          const u = new URL(url, 'http://localhost');
          incomingKeys.add(u.pathname);
          const base = path.basename(u.pathname);
          if (base && base.length > 5) incomingKeys.add(base);
        } catch { }

        existing = list.find((g) => {
          // Never reuse a soft-deleted / Recycle Bin record (otherwise GET hides the newly uploaded image forever!)
          if (g.deleted === true || g.isDeleted === true || g.deletedAt) return false;
          if (req.body.isManualUpload && isGenerationOwner(g, req.user)) {
            // Only match exact URL for manual uploads — never collapse distinct images sharing a filename
            return Boolean(finalUrl && (g.url === finalUrl || g.remoteUrl === finalUrl));
          }
          const gKeys = getGenerationKeys(g);
          for (const k of incomingKeys) {
            if (gKeys.has(k)) return true;
          }
          return false;
        });
      }
    }
    if (existing) {
      const now = Date.now();
      // Update in place, do NOT duplicate, and guarantee visibility flags stay cleared!
      if (!existing.id) existing.id = targetId || crypto.randomUUID();
      existing.deleted = false;
      existing.isDeleted = false;
      delete existing.deletedAt;
      existing.url = finalUrl || existing.url;
      existing.highResUrl = finalHighRes || resolvedRemoteUrl || existing.highResUrl || finalUrl;
      existing.remoteUrl = resolvedRemoteUrl || existing.remoteUrl || '';
      if (safeThumbUrl) existing.thumbUrl = safeThumbUrl;
      existing.status = 'completed';
      existing.updatedAt = now;
      if (prompt && !prompt.startsWith('Multi-Angle Garment Synthesis')) existing.prompt = String(prompt).slice(0, 600);
      if (title) existing.title = title;
      if (color) existing.color = color;
      if (colorName) existing.colorName = colorName;
      if (req.body.isManualUpload) existing.isManualUpload = true;
      if (isEditedValue) existing.isEdited = true;
      if (req.body.folder) {
        existing.folder = req.body.folder;
        existing.folderMovedAt = now;
      }
      if (!existing.userId && req.user?._id) existing.userId = req.user._id;
      if (!existing.userEmail && req.user?.email) existing.userEmail = req.user.email;
      if (cutoffDiverted) {
        existing.cloudinaryCutoffPending = true;
        existing.cloudinaryCutoffAt = now;
      }
      try {
        const db = await getMongoDb();
        if (db) {
          const { _id, ...docToSave } = existing;
          await db.collection('generations').updateOne(
            { id: existing.id },
            { $set: docToSave, $unset: { deletedAt: '' } },
            { upsert: true }
          );
        }
      } catch (dbErr) {
        console.warn('[generations] direct MongoDB existing-item update warning:', dbErr.message);
      }
      cachedGenerations = { items: null, time: 0 };
      await writeJson(GENERATIONS_FILE, deduplicateGenerations(list).slice(0, 25000)).catch(() => { });
      return res.json(existing);
    }

    const item = {
      id: targetId || crypto.randomUUID(),
      userId: req.user._id,
      userEmail: req.user.email || '',
      userName: req.user.name || '',
      type: type === 'video' ? 'video' : 'image',
      isEdited: isEditedValue,
      folder: req.body.folder || (isEditedValue ? 'edited' : 'generated'),
      url: finalUrl,
      highResUrl: finalHighRes || resolvedRemoteUrl || finalUrl,
      remoteUrl: resolvedRemoteUrl || (typeof finalHighRes === 'string' && /^https?:/.test(finalHighRes) ? finalHighRes : ''),
      ...(safeThumbUrl ? { thumbUrl: directB2Meta ? directB2Meta.b2Url : safeThumbUrl } : directB2Meta ? { thumbUrl: directB2Meta.b2Url } : {}),
      ...(directB2Meta || {}),
      ...(finalUrl && finalUrl.includes('res.cloudinary.com') ? { cloudinaryUrl: finalUrl } : {}),
      prompt: String(prompt || '').slice(0, 600),
      color: String(color || ''),
      colorName: String(colorName || ''),
      resolution: String(resolution || '1k'),
      duration: Number(duration) || 5,
      aspectRatio: String(aspectRatio || '9:16'),
      title: String(title || (type === 'video' ? `Fashion Video (${duration}s)` : `Studio Pose (${resolution})`)),
      status: 'completed',
      isManualUpload: Boolean(req.body.isManualUpload),
      createdAt: Date.now(),
      ...(cutoffDiverted ? { cloudinaryCutoffPending: true, cloudinaryCutoffAt: Date.now() } : {}),
    };

    // Immediately commit single-item upsert to MongoDB so GET /api/user/generations sees it instantly
    const dbForSync = await getMongoDb().catch(() => null);
    try {
      if (dbForSync) {
        await dbForSync.collection('generations').updateOne(
          { id: item.id },
          { $set: item },
          { upsert: true }
        );
      }
    } catch (dbErr) {
      console.warn('[generations] direct MongoDB single-item upsert warning:', dbErr.message);
    }

    // Auto-mirror Ready to Use items uploaded via Cloudinary directly into Storage 2 (B2)
    if (item.folder === 'ready' && !item.b2Url && isB2Configured()) {
      void mirrorGenerationToB2(item, dbForSync).catch(() => {});
    }

    list.unshift(item);
    cachedGenerations = { items: null, time: 0 };
    await writeJson(GENERATIONS_FILE, deduplicateGenerations(list).slice(0, 25000)).catch(() => { });

    res.json(item);
  } catch (error) {
    res.status(500).json({ error: 'save_failed', message: error.message });
  }
});

/* PATCH / POST update generation to move between subtabs ('ready', 'edited', 'generated') or update metadata */
const handleUpdateUserGeneration = async (req, res) => {
  try {
    const { folder, title, isEdited } = req.body || {};
    const db = await getMongoDb();
    const now = Date.now();
    const updateFields = { updatedAt: now };
    if (folder !== undefined) {
      updateFields.folder = folder;
      updateFields.folderMovedAt = now;
    }
    if (title !== undefined) updateFields.title = title;
    if (isEdited !== undefined) updateFields.isEdited = Boolean(isEdited);

    const idFilter = buildGenerationIdFilter(req.params.id);
    const ownerFilter = buildGenerationOwnerFilter(req.user);
    const query = ownerFilter ? { $and: [idFilter, ownerFilter] } : idFilter;
    let matchedCount = 0;
    let dbExistingDoc = null;
    if (db) {
      dbExistingDoc = await db.collection('generations').findOne(query, { projection: { dataUrl: 0 } }).catch(() => null);
      const updateResult = await db.collection('generations').updateOne(query, { $set: updateFields });
      matchedCount = updateResult?.matchedCount || 0;
    }
    cachedGenerations = { items: null, time: 0 };
    const list = await readGenerations();
    const item = list.find((g) => g.id === req.params.id || g.jobId === req.params.id);
    if (item) {
      if (isGenerationOwner(item, req.user)) {
        Object.assign(item, updateFields);
        if (db && matchedCount === 0 && item.id) {
          const { _id, ...docToSave } = item;
          const upRes = await db.collection('generations').updateOne(
            { id: item.id },
            { $set: docToSave },
            { upsert: true }
          );
          if (upRes?.matchedCount || upRes?.upsertedCount) matchedCount = 1;
        }
        await writeJson(GENERATIONS_FILE, deduplicateGenerations(list).slice(0, 25000)).catch(() => {});
      } else if (matchedCount === 0) {
        return res.status(403).json({ error: 'forbidden', message: 'You do not have permission to update this item.' });
      }
    }
    // Sync Storage 2 (B2): mirror on move TO 'ready', remove on move FROM 'ready' to 'edited'/'generated'
    const targetDoc = dbExistingDoc ? { ...dbExistingDoc, ...updateFields } : item;
    if (targetDoc && folder !== undefined) {
      if (folder === 'ready' && isB2Configured()) {
        await mirrorGenerationToB2(targetDoc, db).catch(() => {});
      } else if (folder !== 'ready' && (targetDoc.b2Url || targetDoc.b2FileId || targetDoc.b2FileName)) {
        await removeGenerationFromB2(targetDoc, db, { restoreSupportUrl: true }).catch(() => {});
      }
    }
    cachedGenerations = { items: null, time: 0 };
    if (matchedCount === 0 && !item) {
      return res.status(404).json({ error: 'not_found', message: 'Generation not found.' });
    }
    res.json({ ok: true, matchedCount, item: targetDoc || { id: req.params.id, ...updateFields } });
  } catch (error) {
    res.status(500).json({ error: 'update_failed', message: error.message });
  }
};
app.patch('/api/user/generations/:id', auth.requireUser, handleUpdateUserGeneration);
app.post('/api/user/generations/:id/update', auth.requireUser, handleUpdateUserGeneration);

/* POST /api/user/generations/:id/recover: Recover ONLY one expired/broken generation from surviving backups */
app.post('/api/user/generations/:id/recover', auth.requireUser, async (req, res) => {
  try {
    const db = await getMongoDb();
    const idFilter = buildGenerationIdFilter(req.params.id);
    let doc = db ? await db.collection('generations').findOne(idFilter).catch(() => null) : null;
    if (!doc) {
      const list = await readGenerations();
      doc = list.find((g) => g.id === req.params.id || g.jobId === req.params.id) || null;
    }
    if (!doc) {
      return res.status(404).json({ ok: false, recovered: false, reason: 'not_found' });
    }
    if (!isGenerationOwner(doc, req.user)) {
      return res.status(403).json({ ok: false, recovered: false, reason: 'forbidden' });
    }

    const escRe = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const urlList = [
      doc.remoteUrl,
      doc.highResUrl,
      doc.outputUrl,
      doc.url,
      Array.isArray(doc.output) ? doc.output[0] : '',
    ].filter((u) => typeof u === 'string' && u.trim().length > 0);
    const failedUrl = urlList[0] || '';

    const probeHttpImage = async (rawUrl) => {
      try {
        const parsed = new URL(rawUrl);
        if (!['http:', 'https:'].includes(parsed.protocol) || isBlockedSsrfHost(parsed.hostname)) return null;
        const headers = { 'User-Agent': 'Mozilla/5.0' };
        if (/ibb\.co|imgbb\.com/i.test(parsed.hostname)) headers.Referer = 'https://ibb.co/';
        const r = await fetch(rawUrl, { redirect: 'manual', headers, signal: AbortSignal.timeout(8000) });
        if (!r.ok) return null;
        const ct = String(r.headers.get('content-type') || '').toLowerCase();
        if (!ct.startsWith('image/')) return null;
        const buf = Buffer.from(await r.arrayBuffer());
        // Skip tiny ImgBB "image deleted" placeholders
        if (buf.byteLength < 1024 || (/ibb\.co|imgbb\.com/i.test(parsed.hostname) && buf.byteLength <= 20000)) {
          return null;
        }
        return { url: rawUrl, dataUrl: `data:${ct.split(';')[0]};base64,${buf.toString('base64')}`, host: parsed.hostname };
      } catch {
        return null;
      }
    };

    const persistRecovered = async (finalUrl, source, thumbUrl = '') => {
      const now = Date.now();
      const setFields = {
        url: finalUrl,
        highResUrl: finalUrl,
        remoteUrl: /^https?:\/\//i.test(finalUrl) ? finalUrl : (doc.remoteUrl || ''),
        status: 'completed',
        updatedAt: now,
      };
      if (thumbUrl) setFields.thumbUrl = thumbUrl;
      const updateOp = thumbUrl ? { $set: setFields } : { $set: setFields, $unset: { thumbUrl: '' } };
      if (db) {
        await db.collection('generations').updateOne(idFilter, updateOp).catch(() => {});
      }
      cachedGenerations = { items: null, time: 0 };
      const { _id, dataUrl: _drop, ...clean } = doc;
      const merged = { ...clean, ...setFields };
      if (!thumbUrl) delete merged.thumbUrl;
      return res.json({ ok: true, recovered: true, source, item: merged });
    };

    const promoteDataUrl = async (dataUrl, source) => {
      if (!dataUrl || !/^data:image\//i.test(dataUrl)) return null;
      const cdn = await uploadToCloudinary(dataUrl, String(req.user?._id || 'recovered'), `rec-${Date.now().toString(36)}`).catch(() => null);
      const permUrl = cdn?.secure_url || cdn?.url || '';
      if (permUrl && (/^https?:\/\//i.test(permUrl) || permUrl.startsWith('/hosted/'))) {
        return persistRecovered(permUrl, source);
      }
      return null;
    };

    // 1. Inline dataUrl still stored on this exact MongoDB generations doc
    if (typeof doc.dataUrl === 'string' && doc.dataUrl.startsWith('data:image/')) {
      const promoted = await promoteDataUrl(doc.dataUrl, 'generations_dataUrl');
      if (promoted) return promoted;
    }

    // 2. Alternate live HTTP URLs already on this doc
    for (const u of [...new Set(urlList)]) {
      if (!/^https?:\/\//i.test(u)) continue;
      const hit = await probeHttpImage(u);
      if (!hit) continue;
      if (hit.host.includes('res.cloudinary.com')) {
        return persistRecovered(hit.url, 'cloudinary_alt');
      }
      const promoted = await promoteDataUrl(hit.dataUrl, 'remote_migrated');
      if (promoted) return promoted;
      return persistRecovered(hit.url, 'remote_live');
    }

    // 3. Extract filename hints (from URLs + "Manual Upload · <name>" prompt) for exact-match backup lookup
    const pathCandidates = new Set();
    const fileNames = new Set();
    for (const u of urlList) {
      if (u.startsWith('/')) pathCandidates.add(u.split(/[?#]/)[0]);
      const base = path.basename(u.split(/[?#]/)[0]);
      if (base && base.length > 4 && base.includes('.')) fileNames.add(base);
    }
    const promptMatch = /Manual Upload\s*[·-]\s*(.+)$/i.exec(String(doc.prompt || '').trim());
    if (promptMatch?.[1]) {
      const pname = promptMatch[1].trim();
      if (pname.length > 2) fileNames.add(pname);
    }

    // 4. Surviving hosted_assets record (if any)
    if (db && (pathCandidates.size > 0 || fileNames.size > 0)) {
      const hOr = [];
      for (const p of pathCandidates) hOr.push({ url: p });
      for (const f of fileNames) {
        hOr.push({ id: f });
        hOr.push({ url: { $regex: `${escRe(f)}$`, $options: 'i' } });
      }
      const hDoc = await db.collection('hosted_assets').findOne({ $or: hOr }).catch(() => null);
      if (hDoc?.dataUrl) {
        const promoted = await promoteDataUrl(hDoc.dataUrl, 'hosted_assets');
        if (promoted) return promoted;
      }
    }

    // 5. Same-owner user_uploads backup (exact filename or URL match)
    if (db && (pathCandidates.size > 0 || fileNames.size > 0)) {
      const ownerFilter = buildGenerationOwnerFilter(req.user);
      const uOr = [];
      for (const p of pathCandidates) uOr.push({ url: p });
      for (const f of fileNames) {
        uOr.push({ id: f });
        uOr.push({ name: { $regex: `^${escRe(f)}$`, $options: 'i' } });
      }
      const uQuery = ownerFilter ? { $and: [{ $or: uOr }, ownerFilter] } : { $or: uOr };
      const uDoc = await db.collection('user_uploads').findOne(uQuery).catch(() => null);
      if (uDoc?.dataUrl && uDoc.dataUrl.startsWith('data:image/')) {
        const promoted = await promoteDataUrl(uDoc.dataUrl, 'user_uploads_dataUrl');
        if (promoted) return promoted;
      }
      const uUrl = [uDoc?.remoteUrl, uDoc?.url].find((x) => typeof x === 'string' && /^https?:\/\//i.test(x));
      if (uUrl) {
        const hit = await probeHttpImage(uUrl);
        if (hit) {
          if (hit.host.includes('res.cloudinary.com')) {
            return persistRecovered(hit.url, 'user_uploads_cloudinary', uDoc?.thumbUrl || '');
          }
          const promoted = await promoteDataUrl(hit.dataUrl, 'user_uploads_migrated');
          if (promoted) return promoted;
        }
      }
    }

    // 6. Local disk fallback (for non-serverless deployments)
    for (const f of fileNames) {
      const safeBase = path.basename(f);
      const diskPaths = [
        path.join(UPLOADS, safeBase),
        path.join(GENERATED, safeBase),
        path.join(PUBLIC_DIR, 'hosted', 'sets', safeBase),
        path.join(PUBLIC_DIR, 'hosted', 'uploads', safeBase),
      ];
      for (const dp of diskPaths) {
        if (fsSync.existsSync(dp) && fsSync.statSync(dp).isFile()) {
          const buf = await fs.readFile(dp);
          const ext = path.extname(dp).toLowerCase();
          const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
          const promoted = await promoteDataUrl(`data:${mime};base64,${buf.toString('base64')}`, 'local_disk');
          if (promoted) return promoted;
        }
      }
    }

    // 7. Live Fashn API fallback (only for non-manual jobs with a valid jobId)
    if (!doc.isManualUpload) {
      const state = await readState().catch(() => ({}));
      const apiKey = state.apiKey || process.env.FASHN_API_KEY;
      const lookupId = doc.jobId || doc.id;
      if (apiKey && lookupId && String(lookupId).length > 8) {
        const fr = await fetch(`${FASHN}/status/${lookupId}`, {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(5000),
        }).catch(() => null);
        if (fr?.ok) {
          const fd = await fr.json().catch(() => ({}));
          const outUrl = fd?.status === 'completed' && Array.isArray(fd.output) ? fd.output[0] : '';
          if (outUrl && /^https?:\/\//i.test(outUrl)) {
            const hit = await probeHttpImage(outUrl);
            if (hit) {
              const promoted = await promoteDataUrl(hit.dataUrl, 'fashn_status');
              if (promoted) return promoted;
              return persistRecovered(outUrl, 'fashn_status');
            }
          }
        }
      }
    }

    return res.json({ ok: true, recovered: false, reason: 'missing_everywhere', failedUrl });
  } catch (error) {
    res.status(500).json({ ok: false, recovered: false, reason: error.message || 'recover_failed' });
  }
});

/* POST /api/user/generations/batch-rename: Rename multiple selected generation images at once */
app.post('/api/user/generations/batch-rename', auth.requireUser, async (req, res) => {
  try {
    const { ids = [], title = '' } = req.body || {};
    const cleanTitle = String(title || '').trim();

    if (!Array.isArray(ids) || ids.length === 0 || !cleanTitle) {
      return res.status(400).json({ error: 'invalid_request', message: 'ids array and title are required' });
    }

    const db = await getMongoDb();
    const now = Date.now();
    const idSet = new Set(ids.map((v) => String(v)));
    let matchedCount = 0;

    if (db) {
      const idFilter = buildGenerationIdFilter(ids);
      const ownerFilter = buildGenerationOwnerFilter(req.user);
      const query = ownerFilter ? { $and: [idFilter, ownerFilter] } : idFilter;
      const updateRes = await db.collection('generations').updateMany(query, { $set: { title: cleanTitle, updatedAt: now } });
      matchedCount = updateRes?.matchedCount || 0;
    }

    const list = await readGenerations();
    let updatedCount = 0;
    for (const item of list) {
      if ((idSet.has(String(item.id)) || (item.jobId && idSet.has(String(item.jobId)))) && isGenerationOwner(item, req.user)) {
        item.title = cleanTitle;
        item.updatedAt = now;
        updatedCount++;
      }
    }
    await writeJson(GENERATIONS_FILE, deduplicateGenerations(list).slice(0, 25000)).catch(() => {});
    cachedGenerations = { items: null, time: 0 };

    const finalCount = Math.max(matchedCount, updatedCount);
    res.json({ ok: true, matchedCount: finalCount, count: finalCount, title: cleanTitle });
  } catch (error) {
    res.status(500).json({ error: 'batch_rename_failed', message: error.message });
  }
});

app.post('/api/user/generations/reorder', auth.requireUser, async (req, res) => {
  try {
    const { orderedIds } = req.body || {};
    if (!Array.isArray(orderedIds)) {
      return res.status(400).json({ error: 'bad_request', message: 'orderedIds array required' });
    }
    const ownerFilter = buildGenerationOwnerFilter(req.user);
    const db = await getMongoDb();
    if (db) {
      const bulk = orderedIds.map((id, idx) => {
        const idFilter = buildGenerationIdFilter(String(id));
        const filter = ownerFilter ? { $and: [idFilter, ownerFilter] } : idFilter;
        return {
          updateOne: {
            filter,
            update: { $set: { sortOrder: idx } },
          },
        };
      });
      if (bulk.length > 0) await db.collection('generations').bulkWrite(bulk, { ordered: false }).catch(() => { });
    }
    const list = await readGenerations();
    const orderMap = new Map(orderedIds.map((id, idx) => [String(id), idx]));
    for (const item of list) {
      const matchedId = orderMap.has(String(item.id))
        ? String(item.id)
        : (item.jobId && orderMap.has(String(item.jobId)) ? String(item.jobId) : null);
      if (matchedId !== null && isGenerationOwner(item, req.user)) {
        item.sortOrder = orderMap.get(matchedId);
      }
    }
    await writeJson(GENERATIONS_FILE, deduplicateGenerations(list).slice(0, 25000)).catch(() => { });
    cachedGenerations = { items: null, time: 0 };
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: 'reorder_failed', message: error.message });
  }
});

const handleDeleteUserGeneration = async (req, res) => {
  try {
    const currentUserId = String(req.user._id || req.user.id || '');
    const currentUserEmail = (req.user.email || '').toLowerCase().trim();
    const db = await getMongoDb();
    const idFilter = buildGenerationIdFilter(req.params.id);

    let gen = null;
    if (db) {
      try {
        gen = await db.collection('generations').findOne(idFilter);
      } catch { }
    }
    const list = await readGenerations();
    const listGen = list.find((g) => g.id === req.params.id || g.jobId === req.params.id);
    if (!gen) gen = listGen;

    if (!gen) {
      return res.json({ ok: true, deleted: req.params.id, inBin: true, alreadyGone: true });
    }

    if (!isGenerationOwner(gen, req.user)) {
      return res.status(403).json({ error: 'forbidden', message: 'You do not have permission to delete this item.' });
    }

    let refunded = false;
    let refundedCredits = 0;
    const isRecent = gen.createdAt && (Date.now() - gen.createdAt < 15 * 60 * 1000);
    // SECURITY: Never allow arbitrary ?refund=true on already-completed jobs (prevents infinite credit minting).
    if (isRecent && gen.status !== 'completed' && gen.creditsUsed > 0 && !gen.refunded) {
      const r = await refundUserCredits(req.user._id, gen.creditsUsed);
      if (r.ok) {
        refundedCredits = gen.creditsUsed;
        gen.refunded = true;
        refunded = true;
        console.log(`[billing] Refunded ${refundedCredits} credits to billing account ${r.billingId} (for ${req.user._id}) on generation discard.`);
      }
    }

    // Soft delete: move safely into Recycle Bin
    const now = Date.now();
    const deletedBy = currentUserEmail || currentUserId || 'user';
    const deletePatch = {
      deleted: true,
      isDeleted: true,
      deletedAt: now,
      deletedBy,
      ...(gen.refunded ? { refunded: true } : {}),
    };
    Object.assign(gen, deletePatch);

    if (listGen) {
      Object.assign(listGen, deletePatch);
      await writeJson(GENERATIONS_FILE, deduplicateGenerations(list).slice(0, 25000)).catch(() => {});
    }

    if (db) {
      const ownerFilter = buildGenerationOwnerFilter(req.user);
      const dbFilter = ownerFilter ? { $and: [idFilter, ownerFilter] } : idFilter;
      const upd = await db.collection('generations').updateOne(dbFilter, { $set: deletePatch });
      if ((upd.matchedCount || 0) === 0 && !listGen) {
        return res.status(404).json({ error: 'not_found', message: 'Item not found or you do not have permission to delete it.' });
      }
    }
    // Remove soft-deleted Ready to Use copy from Storage 2 (B2) while keeping fallback URL intact for restore
    if (gen.b2Url || gen.b2FileId || gen.b2FileName) {
      void removeGenerationFromB2(gen, db, { restoreSupportUrl: true }).catch(() => {});
    }
    cachedGenerations = { items: null, time: 0 };

    res.json({ ok: true, deleted: req.params.id, inBin: true, refunded, refundedCredits });
  } catch (error) {
    res.status(500).json({ error: 'delete_failed', message: error.message });
  }
};

app.delete('/api/user/generations/:id', auth.requireUser, handleDeleteUserGeneration);
app.post('/api/user/generations/:id/delete', auth.requireUser, handleDeleteUserGeneration);

app.post('/api/user/generations/:id/restore', auth.requireUser, async (req, res) => {
  try {
    const db = await getMongoDb();
    const idFilter = buildGenerationIdFilter(req.params.id);

    let gen = null;
    if (db) {
      gen = await db.collection('generations').findOne(idFilter).catch(() => null);
    }
    const list = await readGenerations();
    const listGen = list.find((g) => g.id === req.params.id || g.jobId === req.params.id);
    if (!gen) gen = listGen;

    if (!gen) {
      return res.status(404).json({ error: 'not_found', message: 'Generation not found.' });
    }
    if (!isGenerationOwner(gen, req.user)) {
      return res.status(403).json({ error: 'forbidden', message: 'You do not have permission to restore this item.' });
    }

    if (db) {
      const ownerFilter = buildGenerationOwnerFilter(req.user);
      const dbFilter = ownerFilter ? { $and: [idFilter, ownerFilter] } : idFilter;
      await db.collection('generations').updateOne(dbFilter, {
        $set: { deleted: false, isDeleted: false },
        $unset: { deletedAt: '', deletedBy: '' },
      });
    }
    if (listGen) {
      listGen.deleted = false;
      listGen.isDeleted = false;
      delete listGen.deletedAt;
      delete listGen.deletedBy;
      await writeJson(GENERATIONS_FILE, deduplicateGenerations(list).slice(0, 25000)).catch(() => {});
    }
    if (gen.folder === 'ready' && isB2Configured()) {
      void mirrorGenerationToB2({ ...gen, deleted: false, isDeleted: false }, db).catch(() => {});
    }
    cachedGenerations = { items: null, time: 0 };

    res.json({ ok: true, restored: req.params.id });
  } catch (error) {
    res.status(500).json({ error: 'restore_failed', message: error.message });
  }
});

const handlePermanentDeleteUserGeneration = async (req, res) => {
  try {
    const db = await getMongoDb();
    const idFilter = buildGenerationIdFilter(req.params.id);

    let gen = null;
    if (db) {
      gen = await db.collection('generations').findOne(idFilter).catch(() => null);
    }
    const list = await readGenerations();
    const listGen = list.find((g) => g.id === req.params.id || g.jobId === req.params.id);
    if (!gen) gen = listGen;

    if (!gen) {
      return res.status(404).json({ error: 'not_found', message: 'Generation not found.' });
    }
    if (!isGenerationOwner(gen, req.user)) {
      return res.status(403).json({ error: 'forbidden', message: 'You do not have permission to permanently delete this item.' });
    }
    if (gen.deleted !== true && gen.isDeleted !== true) {
      return res.status(400).json({ error: 'not_in_bin', message: 'Item must be in Recycle Bin before permanent deletion.' });
    }

    await cleanupGenerationMedia(gen, db);
    if (listGen && listGen !== gen) {
      await cleanupGenerationMedia(listGen, db);
    }

    if (db) {
      const ownerFilter = buildGenerationOwnerFilter(req.user);
      const dbFilter = ownerFilter ? { $and: [idFilter, ownerFilter] } : idFilter;
      await db.collection('generations').deleteOne(dbFilter);
    }
    const filtered = list.filter((g) => !(
      (g.id === req.params.id || g.jobId === req.params.id || (gen.id && g.id === gen.id)) &&
      isGenerationOwner(g, req.user)
    ));
    if (filtered.length !== list.length) {
      await writeJson(GENERATIONS_FILE, deduplicateGenerations(filtered).slice(0, 25000)).catch(() => {});
    }
    cachedGenerations = { items: null, time: 0 };

    res.json({ ok: true, deleted: req.params.id, permanent: true });
  } catch (error) {
    res.status(500).json({ error: 'permanent_delete_failed', message: error.message });
  }
};
app.delete('/api/user/generations/:id/permanent', auth.requireUser, handlePermanentDeleteUserGeneration);
app.post('/api/user/generations/:id/permanent-delete', auth.requireUser, handlePermanentDeleteUserGeneration);

app.post('/api/user/generations/bin/batch-delete', auth.requireUser, async (req, res) => {
  try {
    const rawIds = req.body?.ids;
    if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > 200) {
      return res.status(400).json({
        error: 'invalid_ids',
        message: 'ids must be a non-empty array of at most 200 string IDs.',
      });
    }
    const cleanIds = [];
    for (const v of rawIds) {
      if (typeof v !== 'string' || !v.trim()) {
        return res.status(400).json({
          error: 'invalid_ids',
          message: 'Every id must be a non-empty string.',
        });
      }
      cleanIds.push(v.trim());
    }
    const uniqueIds = [...new Set(cleanIds)];
    const idSet = new Set(uniqueIds);
    const isAdmin = Boolean(req.user?.isAdmin || req.user?.role === 'admin');
    const canDeleteDoc = (doc) => isAdmin || isGenerationOwner(doc, req.user);
    const isInBin = (doc) => Boolean(doc && (doc.deleted === true || doc.isDeleted === true));

    const db = await getMongoDb();
    const idFilter = buildGenerationIdFilter(uniqueIds);
    const binFilter = { $or: [{ deleted: true }, { isDeleted: true }] };

    let dbDocs = [];
    if (db) {
      dbDocs = await db
        .collection('generations')
        .find({ $and: [idFilter, binFilter] })
        .toArray()
        .catch(() => []);
    }

    const list = await readGenerations();
    const matchesId = (g) =>
      idSet.has(String(g?.id || '')) ||
      (g?.jobId && idSet.has(String(g.jobId))) ||
      (g?._id && idSet.has(String(g._id)));
    const localDocs = list.filter((g) => isInBin(g) && matchesId(g));

    for (const doc of [...dbDocs, ...localDocs]) {
      if (!canDeleteDoc(doc)) {
        return res.status(403).json({
          error: 'forbidden',
          message: 'You do not have permission to permanently delete one or more items.',
        });
      }
    }

    await Promise.allSettled([...dbDocs, ...localDocs].map((g) => cleanupGenerationMedia(g, db)));

    let dbDeletedCount = 0;
    if (db && dbDocs.length > 0) {
      const ownerFilter = buildGenerationOwnerFilter(req.user, { allowViewAll: true });
      const dbFilter = ownerFilter ? { $and: [idFilter, binFilter, ownerFilter] } : { $and: [idFilter, binFilter] };
      const delRes = await db.collection('generations').deleteMany(dbFilter).catch((err) => {
        console.warn('[generations/bin/batch-delete] MongoDB delete error:', err.message);
        return null;
      });
      if (delRes) {
        dbDeletedCount = delRes.deletedCount || 0;
      }
    }

    const filtered = list.filter((g) => !(isInBin(g) && matchesId(g) && canDeleteDoc(g)));
    const localDeletedCount = list.length - filtered.length;
    if (localDeletedCount > 0) {
      await writeJson(GENERATIONS_FILE, deduplicateGenerations(filtered).slice(0, 25000)).catch(() => {});
    }
    cachedGenerations = { items: null, time: 0 };

    res.json({
      ok: true,
      deletedCount: Math.max(dbDeletedCount, localDeletedCount),
    });
  } catch (error) {
    res.status(500).json({ error: 'batch_permanent_delete_failed', message: error.message });
  }
});

app.post('/api/user/generations/batch-delete', auth.requireUser, async (req, res) => {
  try {
    const { ids } = req.body || {};
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'ids_required', message: 'Array of generation IDs is required.' });
    }
    const currentUserId = String(req.user._id || req.user.id || '');
    const currentUserEmail = (req.user.email || '').toLowerCase().trim();
    const db = await getMongoDb();
    const now = Date.now();
    const deletedBy = currentUserEmail || currentUserId || 'user';

    const idSet = new Set(ids.map((v) => String(v)));
    const list = await readGenerations();
    let localDeletedCount = 0;
    for (const g of list) {
      if ((idSet.has(String(g.id)) || (g.jobId && idSet.has(String(g.jobId)))) && isGenerationOwner(g, req.user)) {
        g.deleted = true;
        g.isDeleted = true;
        g.deletedAt = now;
        g.deletedBy = deletedBy;
        localDeletedCount++;
      }
    }
    await writeJson(GENERATIONS_FILE, deduplicateGenerations(list).slice(0, 25000)).catch(() => { });

    let dbMatchedCount = 0;
    let dbDeletedCount = 0;
    if (db) {
      const idFilter = buildGenerationIdFilter(ids);
      const ownerFilter = buildGenerationOwnerFilter(req.user, { allowViewAll: true });
      const filter = ownerFilter ? { $and: [idFilter, ownerFilter] } : idFilter;
      const delRes = await db.collection('generations').updateMany(filter, {
        $set: { deleted: true, isDeleted: true, deletedAt: now, deletedBy },
      }).catch((err) => {
        console.warn('[generations] batch delete MongoDB error:', err.message);
        return null;
      });
      if (delRes) {
        dbMatchedCount = delRes.matchedCount || 0;
        dbDeletedCount = delRes.modifiedCount ?? delRes.matchedCount ?? 0;
      }
    }
    cachedGenerations = { items: null, time: 0 };

    // Also trigger background B2 removal for deleted Ready to Use items
    if (db) {
      const idFilter = buildGenerationIdFilter(ids);
      const ownerFilter = buildGenerationOwnerFilter(req.user, { allowViewAll: true });
      const b2Candidates = await db.collection('generations')
        .find(ownerFilter ? { $and: [idFilter, ownerFilter, { b2Url: { $exists: true, $ne: '' } }] } : { $and: [idFilter, { b2Url: { $exists: true, $ne: '' } }] }, { projection: { dataUrl: 0 } })
        .toArray()
        .catch(() => []);
      if (b2Candidates.length > 0) {
        void (async () => {
          for (const d of b2Candidates) {
            await removeGenerationFromB2(d, db, { restoreSupportUrl: true }).catch(() => {});
          }
        })();
      }
    }

    res.json({
      ok: true,
      deletedCount: Math.max(dbDeletedCount, localDeletedCount),
      matchedCount: Math.max(dbMatchedCount, localDeletedCount),
      inBin: true,
    });
  } catch (error) {
    res.status(500).json({ error: 'batch_delete_failed', message: error.message });
  }
});

app.post('/api/user/generations/batch-folder', auth.requireUser, async (req, res) => {
  try {
    const { ids, folder } = req.body || {};
    if (!Array.isArray(ids) || ids.length === 0 || !folder) {
      return res.status(400).json({ error: 'invalid_params', message: 'ids array and folder are required.' });
    }
    const db = await getMongoDb();

    const baseNow = Date.now();
    const idMoveTimes = new Map();
    ids.forEach((id, idx) => {
      idMoveTimes.set(String(id), baseNow + (ids.length - idx) * 10);
    });

    cachedGenerations = { items: null, time: 0 };
    const list = await readGenerations();
    let localUpdatedCount = 0;
    for (const g of list) {
      const matchedKey = idMoveTimes.has(String(g.id)) ? String(g.id) : (g.jobId && idMoveTimes.has(String(g.jobId)) ? String(g.jobId) : null);
      if (matchedKey && isGenerationOwner(g, req.user)) {
        g.folder = folder;
        g.folderMovedAt = idMoveTimes.get(matchedKey);
        g.updatedAt = baseNow;
        localUpdatedCount += 1;
      }
    }
    cachedGenerations = { items: null, time: 0 };
    await writeJson(GENERATIONS_FILE, deduplicateGenerations(list).slice(0, 25000)).catch(() => { });

    let matchedCount = localUpdatedCount;
    if (db) {
      const ownerFilter = buildGenerationOwnerFilter(req.user);
      const existingDocs = await db.collection('generations')
        .find(ownerFilter ? { $and: [buildGenerationIdFilter(ids), ownerFilter] } : buildGenerationIdFilter(ids), { projection: { dataUrl: 0 } })
        .toArray()
        .catch(() => []);
      const bulkOps = ids.map((id) => {
        const idFilter = buildGenerationIdFilter(String(id));
        const filter = ownerFilter ? { $and: [idFilter, ownerFilter] } : idFilter;
        return {
          updateOne: {
            filter,
            update: {
              $set: {
                folder,
                folderMovedAt: idMoveTimes.get(String(id)) || baseNow,
                updatedAt: baseNow,
              },
            },
          },
        };
      });
      if (bulkOps.length > 0) {
        const bulkRes = await db.collection('generations').bulkWrite(bulkOps, { ordered: false }).catch((err) => {
          console.warn('[generations] batch folder bulkWrite error:', err.message);
          return null;
        });
        if (bulkRes) matchedCount = bulkRes.matchedCount || 0;
      }
      // Keep Storage 2 (B2) strictly limited to Ready to Use items
      if (existingDocs.length > 0) {
        if (folder === 'ready' && isB2Configured()) {
          void (async () => {
            for (const d of existingDocs) {
              await mirrorGenerationToB2({ ...d, folder: 'ready' }, db).catch(() => {});
            }
          })();
        } else if (folder !== 'ready') {
          const b2Docs = existingDocs.filter((d) => d.b2Url || d.b2FileId || d.b2FileName);
          if (b2Docs.length > 0) {
            void (async () => {
              for (const d of b2Docs) {
                await removeGenerationFromB2({ ...d, folder }, db, { restoreSupportUrl: true }).catch(() => {});
              }
            })();
          }
        }
      }
    }

    res.json({ ok: true, updatedCount: matchedCount, matchedCount, folder });
  } catch (error) {
    res.status(500).json({ error: 'batch_folder_failed', message: error.message });
  }
});

/* --------------------------------------------------- upload sets */
app.get('/api/upload-sets', auth.requireUser, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const currentUserId = String(req.user._id || req.user.id || '');
    const currentUserEmail = (req.user.email || '').toLowerCase().trim();
    const canViewAll = Boolean(
      req.user.isAdmin ||
      req.user.role === 'admin' ||
      req.user.features?.canViewAllAssets ||
      req.user.canViewAllAssets
    );
    const allSets = await readUploadSets(true);
    const sets = allSets.filter((s) => {
      if (canViewAll) return true;
      const sUserId = s.userId ? String(s.userId) : '';
      const sEmail = (s.userEmail || '').toLowerCase().trim();
      return (sUserId && sUserId === currentUserId) || (sEmail && currentUserEmail && sEmail === currentUserEmail);
    });
    sets.sort((a, b) => (a.setNumber || 0) - (b.setNumber || 0));
    res.json({ items: sets });
  } catch (error) {
    res.status(500).json({ error: 'fetch_failed', message: String(error.message || error) });
  }
});

app.post('/api/upload-sets', auth.requireUser, async (req, res) => {
  try {
    const { clothDataUrl, clothName, modelDataUrl, modelName, prompt = '' } = req.body || {};
    if (!clothDataUrl && !modelDataUrl) {
      return res.status(400).json({ error: 'no_images', message: 'Upload at least one image (cloth or model).' });
    }

    const userId = req.user._id;
    const userEmail = req.user.email || '';
    const userName = req.user.name || '';

    const allSets = await readUploadSets();
    const currentUserId = String(userId);
    const userSets = allSets.filter((s) => String(s.userId) === currentUserId || (s.userEmail && s.userEmail === userEmail));
    const setNumber = userSets.length > 0 ? Math.max(...userSets.map((s) => s.setNumber)) + 1 : 1;

    let clothUrl = '';
    let modelUrl = '';

    if (clothDataUrl) {
      try {
        const r = await uploadToCloudinary(clothDataUrl, userId, `cloth-set${setNumber}`);
        clothUrl = r.url;
      } catch (cErr) {
        console.warn('[upload-sets] Cloudinary cloth upload fallback:', cErr?.message || cErr);
      }
      if (!clothUrl && typeof clothDataUrl === 'string' && clothDataUrl.startsWith('data:image')) {
        try {
          const match = /^data:(image\/(png|jpe?g|webp|svg\+xml));base64,(.*)$/is.exec(clothDataUrl);
          if (match) {
            const rawExt = match[1].toLowerCase();
            const ext = rawExt === 'image/png' ? '.png' : rawExt === 'image/webp' ? '.webp' : '.jpg';
            const file = `cloth-set-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}${ext}`;
            const buffer = Buffer.from(match[3].replace(/\s+/g, ''), 'base64');
            await fs.writeFile(path.join(UPLOADS, file), buffer);
            clothUrl = `/uploads/${file}`;
          }
        } catch (fErr) {
          console.warn('[upload-sets] Local cloth write error:', fErr);
        }
      }
      if (!clothUrl) {
        clothUrl = clothDataUrl;
      }
    }
    if (modelDataUrl) {
      try {
        const r = await uploadToCloudinary(modelDataUrl, userId, `model-set${setNumber}`);
        modelUrl = r.url;
      } catch (mErr) {
        console.warn('[upload-sets] Cloudinary model upload fallback:', mErr?.message || mErr);
      }
      if (!modelUrl && typeof modelDataUrl === 'string' && modelDataUrl.startsWith('data:image')) {
        try {
          const match = /^data:(image\/(png|jpe?g|webp|svg\+xml));base64,(.*)$/is.exec(modelDataUrl);
          if (match) {
            const rawExt = match[1].toLowerCase();
            const ext = rawExt === 'image/png' ? '.png' : rawExt === 'image/webp' ? '.webp' : '.jpg';
            const file = `model-set-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}${ext}`;
            const buffer = Buffer.from(match[3].replace(/\s+/g, ''), 'base64');
            await fs.writeFile(path.join(UPLOADS, file), buffer);
            modelUrl = `/uploads/${file}`;
          }
        } catch (fErr) {
          console.warn('[upload-sets] Local model write error:', fErr);
        }
      }
      if (!modelUrl) {
        modelUrl = modelDataUrl;
      }
    }

    const newSet = {
      id: crypto.randomUUID(),
      userId,
      userEmail,
      userName,
      setNumber,
      clothUrl,
      clothName: String(clothName || 'cloth.jpg').slice(0, 120),
      modelUrl,
      modelName: String(modelName || 'model.jpg').slice(0, 120),
      prompt: String(prompt).slice(0, 600),
      createdAt: Date.now(),
    };

    allSets.push(newSet);
    await writeUploadSets(allSets);
    res.json(newSet);
  } catch (error) {
    res.status(500).json({ error: 'create_set_failed', message: String(error.message || error) });
  }
});

app.post('/api/upload-sets/reorder', auth.requireUser, async (req, res) => {
  try {
    const { orderedIds } = req.body || {};
    if (!Array.isArray(orderedIds)) {
      return res.status(400).json({ error: 'invalid_order', message: 'orderedIds array is required.' });
    }
    const allSets = await readUploadSets();

    const orderMap = new Map(orderedIds.map((id, idx) => [String(id), idx + 1]));
    let nextNumber = orderedIds.length + 1;
    const userSets = [];
    for (const s of allSets) {
      if (!isGenerationOwner(s, req.user)) continue;
      if (orderMap.has(String(s.id))) {
        s.setNumber = orderMap.get(String(s.id));
      } else {
        s.setNumber = nextNumber++;
      }
      userSets.push(s);
    }

    await writeUploadSets(allSets);
    userSets.sort((a, b) => (a.setNumber || 0) - (b.setNumber || 0));
    res.json({ ok: true, items: userSets });
  } catch (error) {
    res.status(500).json({ error: 'reorder_failed', message: String(error.message || error) });
  }
});

app.delete('/api/upload-sets/:id', auth.requireUser, async (req, res) => {
  try {
    const allSets = await readUploadSets();
    const idx = allSets.findIndex((s) => s.id === req.params.id && isGenerationOwner(s, req.user));
    if (idx === -1) return res.status(404).json({ error: 'not_found', message: 'Set not found.' });
    allSets.splice(idx, 1);
    await writeUploadSets(allSets);
    cachedUploadSets = { items: null, time: 0 };
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: 'delete_failed', message: String(error.message || error) });
  }
});

app.get('/api/admin/upload-sets', requireAdmin, async (_req, res) => {
  try {
    const sets = await readUploadSets();
    sets.sort((a, b) => b.createdAt - a.createdAt);
    res.json({ items: sets, total: sets.length });
  } catch (error) {
    res.status(500).json({ error: 'fetch_failed', message: String(error.message || error) });
  }
});

/* ---------------------------------------------------- custom studio requests */
app.get('/api/custom-requests', auth.requireUser, async (req, res) => {
  try {
    const all = await readCustomRequests();
    let updated = false;
    for (const r of all) {
      /* Auto SLA: after 1 hour queued, move to in_progress */
      if (r.status === 'queued' && Date.now() - r.createdAt >= 60 * 60 * 1000) {
        r.status = 'in_progress';
        updated = true;
      }
    }
    if (updated) await writeCustomRequests(all);

    const items = all.filter((r) => r.userId === req.user._id && !r.deleted);
    items.sort((a, b) => b.createdAt - a.createdAt);
    res.json({ items });
  } catch (error) {
    res.status(500).json({ error: 'fetch_failed', message: String(error.message || error) });
  }
});

app.post('/api/custom-requests', auth.requireUser, async (req, res) => {
  try {
    const {
      cloth,
      clothImages = [],
      model,
      modelImages = [],
      prompt = '',
      color = '',
      clothName = 'Garment',
      modelName = 'Model',
      requestType = 'still',
    } = req.body || {};

    if (!cloth && !model && (!Array.isArray(modelImages) || modelImages.length === 0) && (!Array.isArray(clothImages) || clothImages.length === 0) && !prompt) {
      return res.status(400).json({
        error: 'empty_request',
        message: 'Please provide at least a garment image, model image, or design instructions.',
      });
    }

    const userId = req.user._id;
    const userEmail = req.user.email || '';

    let clothUrl = cloth || '';
    let modelUrl = model || '';
    const uploadedCloths = [];
    const uploadedModels = [];

    /* Process all uploaded garments quickly using instant local storage */
    const rawClothList = [];
    if (Array.isArray(clothImages) && clothImages.length > 0) {
      rawClothList.push(...clothImages);
    } else if (cloth) {
      rawClothList.push(cloth);
    }

    for (let i = 0; i < rawClothList.length; i += 1) {
      const img = rawClothList[i];
      if (!img) continue;
      if (typeof img === 'string' && img.startsWith('data:')) {
        try {
          const loc = await saveLocalAsset(img, 'sets', `${userId}-req-cloth-${Date.now()}-${i + 1}`);
          uploadedCloths.push(loc);
        } catch {
          uploadedCloths.push(img);
        }
      } else if (typeof img === 'string' && img.trim()) {
        uploadedCloths.push(img.trim());
      }
    }
    if (uploadedCloths.length > 0) {
      clothUrl = uploadedCloths[0];
    }
    const finalClothImages = uploadedCloths.length > 0 ? uploadedCloths : (clothUrl ? [clothUrl] : []);

    /* Process all uploaded model poses quickly */
    const rawModelList = [];
    if (Array.isArray(modelImages) && modelImages.length > 0) {
      rawModelList.push(...modelImages);
    } else if (model) {
      rawModelList.push(model);
    }

    for (let i = 0; i < rawModelList.length; i += 1) {
      const img = rawModelList[i];
      if (!img) continue;
      if (typeof img === 'string' && img.startsWith('data:')) {
        try {
          const loc = await saveLocalAsset(img, 'sets', `${userId}-req-model-${Date.now()}-${i + 1}`);
          uploadedModels.push(loc);
        } catch {
          uploadedModels.push(img);
        }
      } else if (typeof img === 'string' && img.trim()) {
        uploadedModels.push(img.trim());
      }
    }

    if (uploadedModels.length > 0) {
      modelUrl = uploadedModels[0];
    }
    const finalModelImages = uploadedModels.length > 0 ? uploadedModels : (modelUrl ? [modelUrl] : []);

    const newRequest = {
      id: crypto.randomUUID(),
      userId,
      userEmail,
      clothUrl,
      clothName,
      clothImages: finalClothImages,
      modelUrl,
      modelName,
      modelImages: finalModelImages,
      color: String(color || '').slice(0, 80),
      requestType: String(requestType || 'still'),
      prompt: String(prompt).trim(),
      status: 'queued', // queued | in_progress | delivered
      createdAt: Date.now(),
      deadlineHours: 48,
      adminReply: '',
      deliveredImageUrl: '',
      deliveredAt: null,
      readByAdmin: false,
    };

    const all = await readCustomRequests();
    all.unshift(newRequest);
    await writeCustomRequests(all);

    // Background permanent CDN backup without blocking client response
    (async () => {
      try {
        let needsUpdate = false;
        const cdnCloths = await Promise.all(
          rawClothList.map(async (img, idx) => {
            if (typeof img === 'string' && img.startsWith('data:')) {
              const r = await uploadToCloudinary(img, userId, `req-cloth-${Date.now()}-${idx + 1}`).catch(() => null);
              if (r && (r.secure_url || r.url)) {
                needsUpdate = true;
                return r.secure_url || r.url;
              }
            }
            return uploadedCloths[idx] || img;
          })
        );
        const cdnModels = await Promise.all(
          rawModelList.map(async (img, idx) => {
            if (typeof img === 'string' && img.startsWith('data:')) {
              const r = await uploadToCloudinary(img, userId, `req-model-${Date.now()}-${idx + 1}`).catch(() => null);
              if (r && (r.secure_url || r.url)) {
                needsUpdate = true;
                return r.secure_url || r.url;
              }
            }
            return uploadedModels[idx] || img;
          })
        );
        if (needsUpdate) {
          const curAll = await readCustomRequests();
          const target = curAll.find((r) => r.id === newRequest.id);
          if (target) {
            target.clothImages = cdnCloths;
            target.clothUrl = cdnCloths[0] || target.clothUrl;
            target.modelImages = cdnModels;
            target.modelUrl = cdnModels[0] || target.modelUrl;
            await writeCustomRequests(curAll);
          }
        }
      } catch (bgErr) {
        console.warn('[custom-request] Background CDN upload note:', bgErr);
      }
    })();

    res.json(newRequest);
  } catch (error) {
    res.status(500).json({ error: 'create_failed', message: String(error.message || error) });
  }
});

app.delete('/api/custom-requests/:id', auth.requireUser, async (req, res) => {
  try {
    const { id } = req.params;
    const all = await readCustomRequests();
    const item = all.find((r) => r.id === id);
    if (!item) return res.status(404).json({ error: 'not_found', message: 'Custom request not found.' });
    if (item.userId !== req.user._id) return res.status(403).json({ error: 'forbidden', message: 'You can only manage your own requests.' });

    // Soft delete -> moves to Admin Recycle Bin
    item.deleted = true;
    item.deletedAt = Date.now();
    item.deletedBy = req.user.email || 'user';
    await writeCustomRequests(all);
    const db = await getMongoDb().catch(() => null);
    if (db) {
      await db.collection('custom_requests').updateOne(
        { id },
        { $set: { deleted: true, deletedAt: item.deletedAt, deletedBy: item.deletedBy } }
      );
    }
    cachedCustomRequests = { items: null, time: 0 };
    res.json({ ok: true, deleted: id, message: 'Custom request moved to bin.' });
  } catch (error) {
    res.status(500).json({ error: 'delete_failed', message: error.message });
  }
});

app.delete('/api/admin/custom-requests/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const all = await readCustomRequests();
    const item = all.find((r) => r.id === id);
    if (!item) return res.status(404).json({ error: 'not_found', message: 'Custom request not found.' });

    // Soft delete -> moves to Admin Recycle Bin
    item.deleted = true;
    item.deletedAt = Date.now();
    item.deletedBy = req.user?.email || 'admin';
    await writeCustomRequests(all);
    const db = await getMongoDb().catch(() => null);
    if (db) {
      await db.collection('custom_requests').updateOne(
        { id },
        { $set: { deleted: true, deletedAt: item.deletedAt, deletedBy: item.deletedBy } }
      );
    }
    cachedCustomRequests = { items: null, time: 0 };
    res.json({ ok: true, deleted: id, message: 'Custom request moved to bin.' });
  } catch (error) {
    res.status(500).json({ error: 'delete_failed', message: error.message });
  }
});

app.put('/api/custom-requests/:id', auth.requireUser, async (req, res) => {
  try {
    const { id } = req.params;
    const all = await readCustomRequests();
    const item = all.find((r) => r.id === id);
    if (!item) return res.status(404).json({ error: 'not_found', message: 'Custom request not found.' });
    if (item.userId !== req.user._id) return res.status(403).json({ error: 'forbidden', message: 'You can only manage your own requests.' });

    const { prompt, color, requestType } = req.body || {};
    if (typeof prompt === 'string') item.prompt = prompt.trim();
    if (typeof color === 'string') item.color = color.trim();
    if (typeof requestType === 'string') item.requestType = requestType;
    item.updatedAt = Date.now();

    await writeCustomRequests(all);
    res.json(item);
  } catch (error) {
    res.status(500).json({ error: 'update_failed', message: error.message });
  }
});

app.get('/api/admin/custom-requests', requireAdmin, async (_req, res) => {
  try {
    const all = await readCustomRequests();
    let updated = false;
    for (const r of all) {
      if (r.status === 'queued' && Date.now() - r.createdAt >= 60 * 60 * 1000) {
        r.status = 'in_progress';
        updated = true;
      }
    }
    if (updated) await writeCustomRequests(all);

    const activeRequests = all.filter((r) => !r.deleted);
    activeRequests.sort((a, b) => b.createdAt - a.createdAt);
    res.json({ items: activeRequests, total: activeRequests.length });
  } catch (error) {
    res.status(500).json({ error: 'fetch_failed', message: String(error.message || error) });
  }
});

app.get('/api/admin/custom-requests/:id/download-zip', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const all = await readCustomRequests();
    const reqItem = all.find((r) => r.id === id);
    if (!reqItem) {
      return res.status(404).json({ error: 'not_found', message: 'Order request not found.' });
    }

    const zip = new JSZip();

    // 1. All text content in one text file
    const textSummary = [
      '================================================================================',
      'SHUTTERBUG ATELIER - BESPOKE CUSTOM ORDER DETAILS',
      '================================================================================',
      `Order ID:          ${reqItem.id}`,
      `Client Email:      ${reqItem.userEmail || 'N/A'}`,
      `Client User ID:    ${reqItem.userId || 'N/A'}`,
      `Date Submitted:    ${new Date(reqItem.createdAt).toISOString()} (${new Date(reqItem.createdAt).toLocaleString()})`,
      `Order Status:      ${(reqItem.status || 'queued').toUpperCase()}`,
      `Request Type:      ${(reqItem.requestType || 'still').toUpperCase()}`,
      `Color / Swatch:    ${reqItem.color || 'Not specified'}`,
      `Garment Name:      ${reqItem.clothName || 'Garment'}`,
      `Model Name:        ${reqItem.modelName || 'Model'}`,
      `Total Model Poses: ${reqItem.modelImages?.length || (reqItem.modelUrl ? 1 : 0)}`,
      '',
      'CUSTOMER INSTRUCTIONS & PROMPT:',
      '--------------------------------------------------------------------------------',
      reqItem.prompt ? reqItem.prompt.trim() : 'No special instructions provided by customer.',
      '--------------------------------------------------------------------------------',
      '',
      'SLA DEADLINE WINDOW:',
      '--------------------------------------------------------------------------------',
      `Window:            ${reqItem.deadlineHours || 48} Hours`,
      `Hours Elapsed:     ${((Date.now() - reqItem.createdAt) / (1000 * 60 * 60)).toFixed(1)} Hours`,
      `Time Remaining:    ${Math.max(0, (reqItem.deadlineHours || 48) - (Date.now() - reqItem.createdAt) / (1000 * 60 * 60)).toFixed(1)} Hours`,
      '--------------------------------------------------------------------------------',
      '',
      'DELIVERY STATUS & ADMIN REPLY:',
      '--------------------------------------------------------------------------------',
      `Admin Reply:       ${reqItem.adminReply || 'No reply recorded yet.'}`,
      `Delivered Image:   ${reqItem.deliveredImageUrl || 'None'}`,
      `Delivered File:    ${reqItem.deliveredFileName || 'None'}`,
      '================================================================================',
    ].join('\n');

    zip.file('order_details.txt', textSummary);
    zip.file('order_details.json', JSON.stringify(reqItem, null, 2));

    // Helper to fetch/load image buffers across local directories, data URIs, and external hosts
    const fetchAssetBuffer = async (url) => {
      if (!url || typeof url !== 'string') return null;
      try {
        if (url.startsWith('data:')) {
          const parts = url.split(',');
          if (parts.length > 1) {
            return Buffer.from(parts[1], 'base64');
          }
        }
        if (url.startsWith('/')) {
          const cleanPath = decodeURIComponent(url.split('?')[0]).replace(/^\//, '');
          const filename = path.basename(cleanPath);
          const candidates = [
            path.join(UPLOADS, filename),
            path.join(DATA, 'uploads', filename),
            path.join(ROOT, 'server', 'data', 'uploads', filename),
            path.join(PUBLIC_DIR, cleanPath),
            path.join(MODELS_DIR, filename),
            path.join(ROOT, 'public', cleanPath),
            path.join(ROOT, 'dist', cleanPath),
            path.join(ROOT, 'dist', 'models', filename),
            path.join(ROOT, cleanPath),
          ];
          for (const cand of candidates) {
            if (fsSync.existsSync(cand) && fsSync.statSync(cand).isFile()) {
              return await fs.readFile(cand);
            }
          }
        }
        if (url.startsWith('http://') || url.startsWith('https://')) {
          const resp = await fetch(url, { headers: { 'User-Agent': 'ShivNaresh/1.0' } });
          if (resp.ok) {
            const arr = await resp.arrayBuffer();
            return Buffer.from(arr);
          }
        }
      } catch (err) {
        console.warn(`[download-zip] Could not load asset from ${url}:`, err.message);
      }
      return null;
    };

    const getExtension = (url, defaultExt = 'jpg') => {
      try {
        if (!url || typeof url !== 'string') return defaultExt;
        if (url.startsWith('data:image/')) {
          const mime = url.substring(11, url.indexOf(';'));
          return mime === 'jpeg' ? 'jpg' : mime;
        }
        const pathname = new URL(url, 'http://localhost').pathname;
        const ext = path.extname(pathname).replace(/^\./, '').toLowerCase();
        if (ext && ['jpg', 'jpeg', 'png', 'webp', 'gif', 'svg'].includes(ext)) {
          return ext === 'jpeg' ? 'jpg' : ext;
        }
      } catch { }
      return defaultExt;
    };

    // All photos and models placed cleanly into photos_and_models/ directory
    const mediaFolder = zip.folder('photos_and_models');

    // Load garment
    if (reqItem.clothUrl) {
      const clothBuf = await fetchAssetBuffer(reqItem.clothUrl);
      if (clothBuf) {
        const ext = getExtension(reqItem.clothUrl, 'jpg');
        mediaFolder.file(`01_garment.${ext}`, clothBuf);
      }
    }

    // Load model poses (up to 5)
    const modelUrls = Array.isArray(reqItem.modelImages) && reqItem.modelImages.length > 0
      ? reqItem.modelImages
      : reqItem.modelUrl ? [reqItem.modelUrl] : [];

    for (let i = 0; i < modelUrls.length; i++) {
      const mUrl = modelUrls[i];
      const modelBuf = await fetchAssetBuffer(mUrl);
      if (modelBuf) {
        const ext = getExtension(mUrl, 'jpg');
        mediaFolder.file(`02_model_pose_${i + 1}.${ext}`, modelBuf);
      }
    }

    // Load delivered asset if present
    if (reqItem.deliveredImageUrl) {
      const delBuf = await fetchAssetBuffer(reqItem.deliveredImageUrl);
      if (delBuf) {
        const ext = getExtension(reqItem.deliveredImageUrl, 'jpg');
        mediaFolder.file(`03_delivered_asset.${ext}`, delBuf);
      }
    }

    // Generate combined master zip with DOS platform compatibility for Windows Explorer
    const masterZipBuffer = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
      platform: 'DOS',
    });

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="custom-order-${reqItem.id}.zip"`);
    res.setHeader('Content-Length', masterZipBuffer.length);
    res.send(masterZipBuffer);
  } catch (error) {
    console.error('[download-zip] Error generating zip:', error);
    res.status(500).json({ error: 'zip_generation_failed', message: error.message });
  }
});

app.put('/api/admin/custom-requests/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const {
      status,
      adminReply,
      deliveredImageUrl,
      deliveredImage,
      deliveredFile,
      deliveredFileName,
      deliveredFileType,
      deliveredFileSize,
    } = req.body || {};

    const all = await readCustomRequests();
    const idx = all.findIndex((r) => r.id === id);
    if (idx === -1) return res.status(404).json({ error: 'not_found', message: 'Request not found.' });

    const reqItem = all[idx];
    if (status) reqItem.status = status;
    if (typeof adminReply === 'string') reqItem.adminReply = adminReply.trim();

    /* Save delivered file of any format (ZIP, PDF, Video, Image, PSD) */
    if (typeof deliveredFile === 'string' && deliveredFile.startsWith('data:')) {
      const match = /^data:([^;]+);base64,(.+)$/.exec(deliveredFile);
      if (match) {
        const mime = match[1];
        const rawBuf = Buffer.from(match[2], 'base64');
        const safeName = (deliveredFileName || 'delivered-asset').replace(/[^a-zA-Z0-9._-]/g, '_');
        const filename = `delivery-${Date.now()}-${safeName}`;
        await fs.writeFile(path.join(UPLOADS, filename), rawBuf);
        reqItem.deliveredFileUrl = `/uploads/${filename}`;
        reqItem.deliveredFileName = deliveredFileName || safeName;
        reqItem.deliveredFileType = mime;
        reqItem.deliveredFileSize = rawBuf.length;
        if (mime.startsWith('image/')) {
          reqItem.deliveredImageUrl = `/uploads/${filename}`;
        }
      }
    } else if (deliveredFileName && deliveredFile) {
      reqItem.deliveredFileUrl = deliveredFile;
      reqItem.deliveredFileName = deliveredFileName;
      reqItem.deliveredFileType = deliveredFileType || 'application/octet-stream';
      reqItem.deliveredFileSize = deliveredFileSize || 0;
    }

    let finalDeliveredUrl = deliveredImageUrl || deliveredImage || '';
    if (typeof finalDeliveredUrl === 'string' && finalDeliveredUrl.startsWith('data:')) {
      try {
        const r = await uploadToCloudinary(finalDeliveredUrl, reqItem.userId || 'admin', `delivered-${id}`);
        finalDeliveredUrl = r.url || r.secure_url;
      } catch (cdnErr) {
        console.warn('[delivered-image] Cloudinary upload fallback:', cdnErr.message);
      }
    }

    if (finalDeliveredUrl) {
      reqItem.deliveredImageUrl = finalDeliveredUrl;
    }

    if (status === 'delivered' && !reqItem.deliveredAt) {
      reqItem.deliveredAt = Date.now();
    }

    all[idx] = reqItem;
    await writeCustomRequests(all);

    res.json(reqItem);
  } catch (error) {
    res.status(500).json({ error: 'update_failed', message: String(error.message || error) });
  }
});

/* ---------------------------------------------------- Custom Studio Deliveries & Dispatch */
app.get('/api/user/deliveries', auth.requireUser, async (req, res) => {
  try {
    const userId = String(req.user._id || req.user.id || '');
    const userEmail = String(req.user.email || '').trim().toLowerCase();

    const all = await readAdminDeliveries();
    const items = all.filter((d) => {
      if (d.deleted) return false;
      const matchId = d.recipientUserId && String(d.recipientUserId) === userId;
      const matchEmail = d.recipientEmail && String(d.recipientEmail).trim().toLowerCase() === userEmail;
      return matchId || matchEmail;
    });
    items.sort((a, b) => {
      const timeA = Math.max(a.folderMovedAt || 0, a.updatedAt || 0, a.createdAt || 0);
      const timeB = Math.max(b.folderMovedAt || 0, b.updatedAt || 0, b.createdAt || 0);
      return timeB - timeA;
    });

    const unreadCount = items.filter((d) => d.readByUser === false).length;
    res.json({ items, unreadCount });
  } catch (err) {
    res.status(500).json({ error: 'fetch_deliveries_failed', message: err.message });
  }
});

app.delete('/api/user/deliveries/:id', auth.requireUser, async (req, res) => {
  try {
    const { id } = req.params;
    const all = await readAdminDeliveries();
    const userId = String(req.user._id || req.user.id || '');
    const userEmail = String(req.user.email || '').trim().toLowerCase();

    const item = all.find((d) => d.id === id && (d.recipientUserId === userId || (d.recipientEmail && d.recipientEmail.toLowerCase() === userEmail)));
    if (!item) {
      return res.status(404).json({ error: 'not_found', message: 'Delivery not found.' });
    }
    item.deleted = true;
    item.deletedAt = Date.now();
    item.deletedBy = req.user.email || 'user';
    await writeAdminDeliveries(all);
    const db = await getMongoDb().catch(() => null);
    if (db) {
      await db.collection('admin_deliveries').updateOne(
        { id },
        { $set: { deleted: true, deletedAt: item.deletedAt, deletedBy: item.deletedBy } }
      );
    }
    cachedAdminDeliveries = { items: null, time: 0 };
    res.json({ ok: true, message: 'Delivery moved to bin.' });
  } catch (err) {
    res.status(500).json({ error: 'delete_failed', message: err.message });
  }
});

app.post('/api/user/deliveries/mark-read', auth.requireUser, async (req, res) => {
  try {
    const all = await readAdminDeliveries();
    const userId = String(req.user._id || req.user.id || '');
    const userEmail = String(req.user.email || '').trim().toLowerCase();
    let updated = false;

    for (const d of all) {
      const matchId = d.recipientUserId && d.recipientUserId === userId;
      const matchEmail = d.recipientEmail && d.recipientEmail.toLowerCase() === userEmail;
      if ((matchId || matchEmail) && d.readByUser === false) {
        d.readByUser = true;
        updated = true;
      }
    }

    if (updated) await writeAdminDeliveries(all);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'mark_read_failed', message: err.message });
  }
});

app.post('/api/admin/custom-requests/mark-read', requireAdmin, async (_req, res) => {
  try {
    const all = await readCustomRequests();
    let updated = false;
    for (const r of all) {
      if (r.readByAdmin === false) {
        r.readByAdmin = true;
        updated = true;
      }
    }
    if (updated) await writeCustomRequests(all);
    try {
      const db = await getMongoDb();
      if (db) {
        await db.collection('custom_requests').updateMany(
          { readByAdmin: false },
          { $set: { readByAdmin: true } }
        );
      }
    } catch { }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'mark_read_failed', message: err.message });
  }
});

app.get('/api/admin/deliveries', requireAdmin, async (_req, res) => {
  try {
    const all = await readAdminDeliveries();
    const activeDeliveries = all.filter((d) => !d.deleted);
    activeDeliveries.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    res.json({ items: activeDeliveries, total: activeDeliveries.length });
  } catch (err) {
    res.status(500).json({ error: 'fetch_failed', message: err.message });
  }
});

app.post('/api/admin/deliveries', requireAdmin, async (req, res) => {
  try {
    const body = req.body || {};
    const {
      recipientUserId,
      recipientEmail,
      recipientName,
      type = 'photo', // 'photo' | 'video' | 'zip' | 'folder' | 'text' | 'package'
      title,
      textMessage,
      file,
      fileName,
      fileType,
      fileSize,
      mediaUrls = [],
      assets = [],
    } = body;

    if (!recipientEmail && !recipientUserId) {
      return res.status(400).json({ error: 'missing_recipient', message: 'Please select a recipient user.' });
    }

    const mediaToBackup = [];
    let finalFileUrl = '';
    let finalFileName = fileName || '';
    let finalFileSize = fileSize || 0;

    // Fast parallel processing for multi-asset attachments (photos, videos, zip, folders)
    const incomingAssets = Array.isArray(assets) ? assets.filter(Boolean) : [];
    const processedAssets = [];

    if (incomingAssets.length > 0) {
      await Promise.all(
        incomingAssets.map(async (ast, idx) => {
          if (!ast) return;
          const rawName = String(ast.name || `asset-${idx + 1}`);
          const safeName = rawName.replace(/[^a-zA-Z0-9._-]/g, '_');
          let aUrl = '';
          let aSize = Number(ast.size || 0);

          if (typeof ast.dataUrl === 'string' && ast.dataUrl.startsWith('data:')) {
            const match = /^data:([^;]+);base64,(.+)$/.exec(ast.dataUrl);
            if (match) {
              const mime = match[1].toLowerCase();
              let ext = path.extname(safeName);
              if (!ext) {
                if (mime.includes('png')) ext = '.png';
                else if (mime.includes('webp')) ext = '.webp';
                else if (mime.includes('zip') || mime.includes('compressed')) ext = '.zip';
                else if (mime.includes('mp4') || mime.includes('video')) ext = '.mp4';
                else if (mime.includes('quicktime')) ext = '.mov';
                else ext = '.jpg';
              }
              const filename = `dispatch-asset-${Date.now()}-${idx + 1}-${crypto.randomBytes(3).toString('hex')}${ext}`;
              const rawBuf = Buffer.from(match[2], 'base64');
              const filepath = path.join(UPLOADS, filename);
              await fs.writeFile(filepath, rawBuf);
              aUrl = `/uploads/${filename}`;
              aSize = rawBuf.length;
              mediaToBackup.push({ localUrl: aUrl, filepath, dataUrl: ast.dataUrl, filename });
            }
          } else if (typeof ast.dataUrl === 'string' && ast.dataUrl.trim()) {
            aUrl = ast.dataUrl.trim();
          } else if (typeof ast.url === 'string' && ast.url.trim()) {
            aUrl = ast.url.trim();
          }

          if (aUrl) {
            const detectedType =
              ast.type ||
              (aUrl.match(/\.(mp4|mov|webm|mkv)$/i) || ast.mimeType?.startsWith('video/')
                ? 'video'
                : aUrl.match(/\.(zip|rar|tar\.gz)$/i) || ast.mimeType?.includes('zip')
                  ? 'zip'
                  : aUrl.match(/\.(png|jpe?g|webp|gif|svg)$/i) || ast.mimeType?.startsWith('image/')
                    ? 'photo'
                    : 'folder');

            processedAssets[idx] = {
              url: aUrl,
              name: rawName,
              size: aSize,
              type: detectedType,
              mimeType: ast.mimeType || '',
            };
          }
        })
      );
    }

    const finalAssets = processedAssets.filter(Boolean);

    // Fast parallel disk write for legacy base64 single file payload
    if (typeof file === 'string' && file.startsWith('data:')) {
      const match = /^data:([^;]+);base64,(.+)$/.exec(file);
      if (match) {
        const mime = match[1];
        const rawBuf = Buffer.from(match[2], 'base64');
        const ext = mime.includes('png') ? '.png' : mime.includes('webp') ? '.webp' : mime.includes('zip') ? '.zip' : mime.includes('mp4') ? '.mp4' : '.jpg';
        const safeName = (fileName || `delivery-${Date.now()}`).replace(/[^a-zA-Z0-9._-]/g, '_');
        const filename = `dispatch-${Date.now()}-${safeName}${safeName.includes('.') ? '' : ext}`;
        await fs.writeFile(path.join(UPLOADS, filename), rawBuf);
        finalFileUrl = `/uploads/${filename}`;
        finalFileName = fileName || safeName;
        finalFileSize = rawBuf.length;
        mediaToBackup.push({ localUrl: finalFileUrl, filepath: path.join(UPLOADS, filename), dataUrl: file, filename });
      }
    } else if (typeof file === 'string' && file.trim()) {
      finalFileUrl = file.trim();
    }

    if (!finalFileUrl && finalAssets.length > 0) {
      finalFileUrl = finalAssets[0].url;
      finalFileName = finalAssets[0].name;
      finalFileSize = finalAssets[0].size;
    }

    const allMedia = Array.isArray(mediaUrls) ? mediaUrls.filter(Boolean) : [];
    // Also include any photo assets into mediaUrls for backward compatibility
    for (const ast of finalAssets) {
      if ((ast.type === 'photo' || ast.mimeType?.startsWith('image/')) && !allMedia.includes(ast.url)) {
        allMedia.push(ast.url);
      }
    }

    const hostedMedia = [];

    // Process all mediaUrls in parallel without blocking on slow cloud uploads
    await Promise.all(
      allMedia.map(async (mUrl, idx) => {
        if (typeof mUrl === 'string' && mUrl.startsWith('data:')) {
          const match = /^data:([^;]+);base64,(.+)$/.exec(mUrl);
          if (match) {
            const mime = match[1];
            const ext = mime.includes('png') ? '.png' : mime.includes('webp') ? '.webp' : '.jpg';
            const filename = `dispatch-media-${Date.now()}-${idx + 1}-${crypto.randomBytes(3).toString('hex')}${ext}`;
            const filepath = path.join(UPLOADS, filename);
            await fs.writeFile(filepath, Buffer.from(match[2], 'base64'));
            const localUrl = `/uploads/${filename}`;
            hostedMedia[idx] = localUrl;
            mediaToBackup.push({ localUrl, filepath, dataUrl: mUrl, idx, filename });
            return;
          }
        }
        hostedMedia[idx] = mUrl;
      })
    );

    const cleanHosted = hostedMedia.filter(Boolean);
    if (finalFileUrl && !cleanHosted.includes(finalFileUrl) && (type === 'photo' || finalAssets.some(a => a.url === finalFileUrl && a.type === 'photo'))) {
      cleanHosted.unshift(finalFileUrl);
    }

    const effectiveType = finalAssets.length > 1 ? 'package' : (type || (finalAssets[0]?.type ?? 'photo'));

    const newDelivery = {
      id: `del_${crypto.randomUUID()}`,
      recipientUserId: String(recipientUserId || '').trim(),
      recipientEmail: String(recipientEmail || '').trim().toLowerCase(),
      recipientName: String(recipientName || '').trim(),
      senderEmail: req.user.email,
      type: String(effectiveType), // 'photo' | 'video' | 'zip' | 'folder' | 'text' | 'package'
      title: String(title || (type === 'text' ? 'Message from Studio' : `${effectiveType.toUpperCase()} Delivery`)).trim(),
      textMessage: String(textMessage || '').trim(),
      fileUrl: finalFileUrl,
      fileName: finalFileName,
      fileSize: finalFileSize,
      mediaUrls: cleanHosted,
      assets: finalAssets,
      readByUser: false,
      createdAt: Date.now(),
    };

    const all = await readAdminDeliveries();
    all.unshift(newDelivery);
    await writeAdminDeliveries(all);

    // Return immediate response to Admin (completes in < 200ms instead of 10 minutes)
    res.status(201).json(newDelivery);

    // Asynchronously save persistent dataUrls in MongoDB so deliveries never 404 after redeploys
    if (mediaToBackup.length > 0) {
      (async () => {
        try {
          const db = await getMongoDb();
          if (db) {
            const bulk = mediaToBackup.map((item) => ({
              updateOne: {
                filter: { id: item.filename || path.basename(item.localUrl) },
                update: {
                  $set: {
                    id: item.filename || path.basename(item.localUrl),
                    url: item.localUrl,
                    dataUrl: item.dataUrl,
                    deliveryId: newDelivery.id,
                    createdAt: Date.now(),
                  },
                },
                upsert: true,
              },
            }));
            await db.collection('admin_delivery_files').bulkWrite(bulk, { ordered: false });
          }
        } catch { }

        // Non-blocking background Cloudinary sync if configured
        try {
          const s = await readState().catch(() => ({}));
          if (s.cloudinaryCloudName && s.cloudinaryApiKey && /^\d+$/.test(s.cloudinaryApiKey)) {
            for (const item of mediaToBackup) {
              try {
                const cdn = await uploadToCloudinary(item.dataUrl, recipientUserId || 'delivery', `media-${Date.now()}`);
                if (cdn?.url && /^https?:\/\//i.test(cdn.url)) {
                  const db = await getMongoDb().catch(() => null);
                  if (db) {
                    await db.collection('admin_delivery_files').updateOne(
                      { id: item.filename || path.basename(item.localUrl) },
                      { $set: { remoteUrl: cdn.url }, $unset: { dataUrl: '' } }
                    ).catch(() => { });
                  }
                  const freshAll = await readAdminDeliveries();
                  const target = freshAll.find((d) => d.id === newDelivery.id);
                  if (target) {
                    target.mediaUrls = (target.mediaUrls || []).map((u) => (u === item.localUrl ? cdn.url : u));
                    if (target.fileUrl === item.localUrl) target.fileUrl = cdn.url;
                    await writeAdminDeliveries(freshAll);
                  }
                }
              } catch { }
            }
          }
        } catch { }
      })().catch(() => { });
    }
  } catch (err) {
    console.error('[admin-deliveries] Dispatch error:', err);
    res.status(500).json({ error: 'dispatch_failed', message: err.message });
  }
});

app.delete('/api/admin/deliveries/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const all = await readAdminDeliveries();
    const item = all.find((d) => d.id === id);
    if (!item) {
      return res.status(404).json({ error: 'not_found', message: 'Delivery not found.' });
    }
    item.deleted = true;
    item.deletedAt = Date.now();
    item.deletedBy = req.user?.email || 'admin';
    await writeAdminDeliveries(all);
    const db = await getMongoDb().catch(() => null);
    if (db) {
      await db.collection('admin_deliveries').updateOne(
        { id },
        { $set: { deleted: true, deletedAt: item.deletedAt, deletedBy: item.deletedBy } }
      );
    }
    cachedAdminDeliveries = { items: null, time: 0 };
    res.json({ ok: true, message: 'Delivery moved to bin.' });
  } catch (err) {
    res.status(500).json({ error: 'delete_failed', message: err.message });
  }
});

/* ---------------------------------------------------- Admin Recycle Bin (Deleted Requests, Deliveries, Generations & Uploads) */
app.get('/api/admin/bin', requireAdmin, async (_req, res) => {
  try {
    const db = await getMongoDb();
    const [allRequests, allDeliveries, allGenerations] = await Promise.all([
      readCustomRequests(),
      readAdminDeliveries(),
      readGenerations(),
    ]);
    const deletedRequests = allRequests.filter((r) => r.deleted === true);
    const deletedDeliveries = allDeliveries.filter((d) => d.deleted === true);
    let deletedGenerations = [];
    let deletedUploads = [];
    if (db) {
      try {
        const dbDeleted = await db.collection('generations').find({ $or: [{ deleted: true }, { isDeleted: true }] }, { projection: { dataUrl: 0 } }).sort({ deletedAt: -1 }).limit(25000).toArray();
        deletedGenerations = (dbDeleted || []).map((it) => {
          const clean = { ...it };
          delete clean._id;
          return clean;
        });
      } catch { }
      try {
        const dbDeletedUploads = await db.collection('user_uploads')
          .find({ deleted: true }, { projection: { dataUrl: 0 } })
          .sort({ deletedAt: -1 })
          .toArray();
        deletedUploads = (dbDeletedUploads || []).map((it) => {
          const clean = { ...it };
          delete clean._id;
          return clean;
        });
      } catch { }
    }
    if (deletedGenerations.length === 0) {
      deletedGenerations = allGenerations.filter((g) => g.deleted === true || g.isDeleted === true);
    }
    deletedRequests.sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
    deletedDeliveries.sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
    deletedGenerations.sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
    deletedUploads.sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
    res.json({
      requests: deletedRequests,
      deliveries: deletedDeliveries,
      generations: deletedGenerations,
      uploads: deletedUploads,
      total: deletedRequests.length + deletedDeliveries.length + deletedGenerations.length + deletedUploads.length,
    });
  } catch (err) {
    res.status(500).json({ error: 'fetch_bin_failed', message: err.message });
  }
});

async function restoreBinItem(db, type, id) {
  if (!id || typeof id !== 'string') return { ok: false, error: 'invalid_id' };
  if (type === 'request' || type === 'custom_request') {
    const all = await readCustomRequests();
    const item = all.find((r) => r.id === id);
    if (item) {
      item.deleted = false;
      delete item.deletedAt;
      delete item.deletedBy;
      await writeCustomRequests(all);
    }
    if (db) {
      await db.collection('custom_requests').updateOne({ id }, { $unset: { deleted: '', deletedAt: '', deletedBy: '' } });
    }
    cachedCustomRequests = { items: null, time: 0 };
    return { ok: true, type, id };
  } else if (type === 'delivery') {
    const all = await readAdminDeliveries();
    const item = all.find((d) => d.id === id);
    if (item) {
      item.deleted = false;
      delete item.deletedAt;
      delete item.deletedBy;
      await writeAdminDeliveries(all);
    }
    if (db) {
      await db.collection('admin_deliveries').updateOne({ id }, { $unset: { deleted: '', deletedAt: '', deletedBy: '' } });
    }
    cachedAdminDeliveries = { items: null, time: 0 };
    return { ok: true, type, id };
  } else if (type === 'generation' || type === 'image') {
    const all = await readGenerations();
    const item = all.find((g) => g.id === id);
    if (item) {
      item.deleted = false;
      item.isDeleted = false;
      delete item.deletedAt;
      delete item.deletedBy;
      await writeGenerations(all);
    }
    if (db) {
      await db.collection('generations').updateOne(
        { id },
        { $unset: { deleted: '', isDeleted: '', deletedAt: '', deletedBy: '' } }
      );
    }
    cachedGenerations = { items: null, time: 0 };
    return { ok: true, type, id };
  } else if (type === 'upload' || type === 'user_upload') {
    if (db) {
      await db.collection('user_uploads').updateOne(
        { id },
        { $unset: { deleted: '', deletedAt: '', deletedBy: '' } }
      );
    }
    return { ok: true, type, id };
  }
  return { ok: false, error: 'invalid_type' };
}

async function deleteBinItemPermanently(db, type, id) {
  if (!id || typeof id !== 'string') return { ok: false, error: 'invalid_id', deletedCount: 0 };
  const rawId = id.trim();
  const buildSimpleIdFilter = (val) => {
    const or = [{ id: val }, { _id: val }];
    if (/^[0-9a-fA-F]{24}$/.test(val)) {
      try { or.push({ _id: new ObjectId(val) }); } catch { }
    }
    return { $or: or };
  };
  if (type === 'request' || type === 'custom_request') {
    const all = await readCustomRequests();
    const target = all.find((r) => String(r?.id) === rawId || String(r?._id) === rawId);
    if (target?.remoteUrl) await destroyCloudinaryByUrl(target.remoteUrl);
    if (target?.deliveredImageUrl) await destroyCloudinaryByUrl(target.deliveredImageUrl);
    const filtered = all.filter((r) => String(r?.id) !== rawId && String(r?._id) !== rawId);
    const localDeleted = all.length - filtered.length;
    if (localDeleted > 0) {
      await writeJson(CUSTOM_REQUESTS_FILE, filtered).catch(() => { });
    }
    let dbDeleted = 0;
    if (db) {
      const f = buildSimpleIdFilter(rawId);
      const doc = await db.collection('custom_requests').findOne(f).catch(() => null);
      if (doc?.remoteUrl) await destroyCloudinaryByUrl(doc.remoteUrl);
      if (doc?.deliveredImageUrl) await destroyCloudinaryByUrl(doc.deliveredImageUrl);
      const res = await db.collection('custom_requests').deleteMany(f).catch(() => null);
      dbDeleted = res?.deletedCount || 0;
    }
    cachedCustomRequests = { items: null, time: 0 };
    return { ok: true, type, id: rawId, deletedCount: Math.max(dbDeleted, localDeleted), message: 'Custom request permanently deleted from bin.' };
  } else if (type === 'delivery') {
    const all = await readAdminDeliveries();
    const target = all.find((d) => String(d?.id) === rawId || String(d?._id) === rawId);
    if (target?.remoteUrl) await destroyCloudinaryByUrl(target.remoteUrl);
    const filtered = all.filter((d) => String(d?.id) !== rawId && String(d?._id) !== rawId);
    const localDeleted = all.length - filtered.length;
    if (localDeleted > 0) {
      await writeJson(ADMIN_DELIVERIES_FILE, filtered).catch(() => { });
    }
    let dbDeleted = 0;
    if (db) {
      const f = buildSimpleIdFilter(rawId);
      const doc = await db.collection('admin_deliveries').findOne(f).catch(() => null);
      if (doc?.remoteUrl) await destroyCloudinaryByUrl(doc.remoteUrl);
      const res = await db.collection('admin_deliveries').deleteMany(f).catch(() => null);
      dbDeleted = res?.deletedCount || 0;
    }
    cachedAdminDeliveries = { items: null, time: 0 };
    return { ok: true, type, id: rawId, deletedCount: Math.max(dbDeleted, localDeleted), message: 'Delivery permanently deleted from bin.' };
  } else if (type === 'generation' || type === 'image') {
    const idFilter = buildGenerationIdFilter(rawId);
    const all = await readGenerations();
    const target = all.find((g) => String(g?.id) === rawId || String(g?.jobId) === rawId || String(g?._id) === rawId);
    if (target) await cleanupGenerationMedia(target, db);
    const filtered = all.filter((g) => String(g?.id) !== rawId && String(g?.jobId) !== rawId && String(g?._id) !== rawId);
    const localDeleted = all.length - filtered.length;
    if (localDeleted > 0) {
      await writeJson(GENERATIONS_FILE, deduplicateGenerations(filtered).slice(0, 25000)).catch(() => { });
    }
    let dbDeleted = 0;
    if (db) {
      const docs = await db.collection('generations').find(idFilter).toArray().catch(() => []);
      await Promise.allSettled(docs.map((d) => cleanupGenerationMedia(d, db)));
      const res = await db.collection('generations').deleteMany(idFilter).catch(() => null);
      dbDeleted = res?.deletedCount || 0;
    }
    cachedGenerations = { items: null, time: 0 };
    return { ok: true, type, id: rawId, deletedCount: Math.max(dbDeleted, localDeleted), message: 'Generation permanently deleted from bin.' };
  } else if (type === 'upload' || type === 'user_upload') {
    let dbDeleted = 0;
    if (db) {
      const f = buildSimpleIdFilter(rawId);
      const doc = await db.collection('user_uploads').findOne(f).catch(() => null);
      if (doc?.remoteUrl) await destroyCloudinaryByUrl(doc.remoteUrl);
      const res = await db.collection('user_uploads').deleteMany(f).catch(() => null);
      dbDeleted = res?.deletedCount || 0;
    }
    let diskDeleted = 0;
    if (rawId && !rawId.includes('..') && !rawId.includes('/') && !rawId.includes('\\')) {
      try {
        await fs.unlink(path.join(UPLOADS, rawId));
        diskDeleted = 1;
      } catch { }
    }
    try {
      const hosted = await readHosted();
      if (hosted.uploads?.[rawId]) {
        delete hosted.uploads[rawId];
        await saveHosted(hosted);
      }
    } catch { }
    return { ok: true, type, id: rawId, deletedCount: Math.max(dbDeleted, diskDeleted), message: 'Upload permanently deleted from bin.' };
  }
  return { ok: false, error: 'invalid_type', deletedCount: 0 };
}

app.post('/api/admin/bin/restore', requireAdmin, async (req, res) => {
  try {
    const { type, id } = req.body || {};
    const db = await getMongoDb();
    const r = await restoreBinItem(db, type, id);
    if (!r.ok) return res.status(400).json({ error: r.error });
    res.json({ ok: true, id });
  } catch (err) {
    res.status(500).json({ error: 'restore_failed', message: err.message });
  }
});

app.post('/api/admin/bin/batch-restore', requireAdmin, async (req, res) => {
  try {
    const { items } = req.body || {};
    if (!Array.isArray(items) || items.length === 0 || items.length > 50) {
      return res.status(400).json({ error: 'invalid_items', message: 'items must be an array of 1 to 50 { type, id } entries.' });
    }
    const db = await getMongoDb();
    const restored = [];
    const failed = [];
    for (const it of items) {
      const r = await restoreBinItem(db, it?.type, it?.id);
      if (r.ok) restored.push({ type: it.type, id: it.id });
      else failed.push({ type: it?.type, id: it?.id, error: r.error });
    }
    res.json({ ok: true, restored, failed, count: restored.length });
  } catch (err) {
    res.status(500).json({ error: 'batch_restore_failed', message: err.message });
  }
});

app.post('/api/admin/bin/batch-delete', requireAdmin, async (req, res) => {
  try {
    const { items } = req.body || {};
    if (!Array.isArray(items) || items.length === 0 || items.length > 50) {
      return res.status(400).json({ error: 'invalid_items', message: 'items must be an array of 1 to 50 { type, id } entries.' });
    }
    const db = await getMongoDb();
    const deleted = [];
    const failed = [];
    let deletedCount = 0;
    for (const it of items) {
      const r = await deleteBinItemPermanently(db, it?.type, it?.id);
      if (r.ok) {
        deleted.push({ type: it.type, id: it.id });
        deletedCount += Number(r.deletedCount || 0);
      } else {
        failed.push({ type: it?.type, id: it?.id, error: r.error });
      }
    }
    res.json({ ok: true, deleted, failed, count: deleted.length, deletedCount });
  } catch (err) {
    res.status(500).json({ error: 'batch_delete_failed', message: err.message });
  }
});

app.delete('/api/admin/bin/:type/:id', requireAdmin, async (req, res) => {
  try {
    const { type, id } = req.params;
    const db = await getMongoDb();
    const r = await deleteBinItemPermanently(db, type, id);
    if (!r.ok) return res.status(400).json({ error: r.error });
    res.json({ ok: true, deletedCount: Number(r.deletedCount || 0), message: r.message });
  } catch (err) {
    res.status(500).json({ error: 'permanent_delete_failed', message: err.message });
  }
});

/* ---------------------------------------------------- Admin Storage Tab APIs */
app.get('/api/admin/storage-stats', requireAdmin, async (_req, res) => {
  try {
    const LIMIT_MB = 512;
    const targetCollections = ['generations', 'user_uploads', 'hosted_assets', 'studio_models', 'custom_requests', 'users'];
    const db = await getMongoDb();
    if (!db) {
      const cdnCfg = await getCloudinaryConfig().catch(() => ({ configured: false, reason: 'Missing Cloudinary configuration', cloudName: '' }));
      return res.json({
        ok: true,
        dbConnected: false,
        limitMB: LIMIT_MB,
        storageBytes: 0,
        totalBytes: 0,
        totalMB: 0,
        totalUsedMB: 0,
        remainingMB: LIMIT_MB,
        collections: {},
        cloudinary: {
          configured: cdnCfg.configured,
          cloudName: cdnCfg.cloudName || '',
          ...(cdnCfg.configured ? {} : { reason: cdnCfg.reason || 'Missing Cloudinary configuration' }),
        },
      });
    }
    const collections = {};
    let totalBytes = 0;
    const collResults = await Promise.all(
      targetCollections.map(async (name) => {
        try {
          const stats = await db.command({ collStats: name });
          const sizeBytes = Number(stats.size || 0);
          const storageBytes = Number(stats.storageSize || 0);
          const count = Number(stats.count || 0);
          return { name, count, sizeBytes, storageBytes, sizeMB: Number((storageBytes / (1024 * 1024)).toFixed(2)) };
        } catch {
          const count = await db.collection(name).countDocuments().catch(() => 0);
          return { name, count, sizeBytes: 0, storageBytes: 0, sizeMB: 0 };
        }
      })
    );
    for (const r of collResults) {
      collections[r.name] = { count: r.count, sizeBytes: r.sizeBytes, storageBytes: r.storageBytes, sizeMB: r.sizeMB };
      totalBytes += r.storageBytes;
    }
    const totalMB = Number((totalBytes / (1024 * 1024)).toFixed(2));
    const remainingMB = Number(Math.max(0, LIMIT_MB - totalMB).toFixed(2));
    const usedPercent = Number(Math.min(100, (totalMB / LIMIT_MB) * 100).toFixed(1));

    const cloudinary = await getCloudinaryUsageStatus(true);
    let pendingCutoffSyncCount = 0;
    try {
      const [gCount, uCount] = await Promise.all([
        db.collection('generations').countDocuments({ cloudinaryCutoffPending: true }),
        db.collection('user_uploads').countDocuments({ cloudinaryCutoffPending: true }),
      ]);
      pendingCutoffSyncCount = Number(gCount || 0) + Number(uCount || 0);
    } catch { }
    cloudinary.pendingCutoffSyncCount = pendingCutoffSyncCount;

    res.json({
      ok: true,
      dbConnected: true,
      limitMB: LIMIT_MB,
      storageBytes: totalBytes,
      totalBytes,
      totalMB,
      totalUsedMB: totalMB,
      usedPercent,
      remainingMB,
      collections,
      cloudinary,
    });
  } catch (err) {
    res.status(500).json({ error: 'storage_stats_failed', message: err.message });
  }
});

app.get('/api/admin/storage/uploads', requireAdmin, async (_req, res) => {
  try {
    const db = await getMongoDb();
    if (!db) {
      return res.json({ ok: true, items: [], total: 0 });
    }
    const docs = await db.collection('user_uploads')
      .find({}, { projection: { dataUrl: 0 } })
      .sort({ createdAt: 1 })
      .limit(300)
      .toArray();
    const items = docs.map((d) => {
      const clean = { ...d };
      delete clean._id;
      return clean;
    });
    res.json({ ok: true, items, total: items.length });
  } catch (err) {
    res.status(500).json({ error: 'storage_uploads_failed', message: err.message });
  }
});

app.delete('/api/admin/storage/hosted-assets', requireAdmin, async (_req, res) => {
  try {
    const db = await getMongoDb();
    if (!db) return res.status(503).json({ ok: false, error: 'db_unavailable' });
    const countBefore = await db.collection('hosted_assets').countDocuments().catch(() => 0);
    // WiredTiger only releases pre-allocated disk blocks (e.g. 654 MB) on drop(), not deleteMany({})
    await db.collection('hosted_assets').drop().catch(async (err) => {
      if (err?.codeName !== 'NamespaceNotFound') {
        await db.collection('hosted_assets').deleteMany({});
      }
    });
    res.json({ ok: true, deletedCount: countBefore, dropped: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'purge_hosted_failed', message: err.message });
  }
});

app.post('/api/admin/storage/purge-all-media', requireAdmin, async (_req, res) => {
  try {
    const db = await getMongoDb();
    if (!db) return res.status(503).json({ ok: false, error: 'db_unavailable' });
    const counts = {
      hosted_assets: await db.collection('hosted_assets').countDocuments().catch(() => 0),
      generations: await db.collection('generations').countDocuments().catch(() => 0),
      user_uploads: await db.collection('user_uploads').countDocuments().catch(() => 0),
      upload_sets: await db.collection('upload_sets').countDocuments().catch(() => 0),
    };
    const dropSafe = async (name) => {
      await db.collection(name).drop().catch(async (err) => {
        if (err?.codeName !== 'NamespaceNotFound') {
          await db.collection(name).deleteMany({}).catch(() => {});
        }
      });
    };
    await Promise.all([
      dropSafe('hosted_assets'),
      dropSafe('generations'),
      dropSafe('user_uploads'),
      dropSafe('upload_sets'),
      db.collection('app_data').deleteOne({ _id: 'upload_sets' }).catch(() => {}),
    ]);
    cachedGenerations = { items: null, time: 0 };
    await writeJson(GENERATIONS_FILE, []).catch(() => {});
    await writeJson(UPLOAD_SETS_FILE, []).catch(() => {});
    res.json({ ok: true, deleted: counts, dropped: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'purge_all_failed', message: err.message });
  }
});

app.post('/api/admin/migrate-to-cloudinary', requireAdmin, async (req, res) => {
  try {
    const cdnCfg = await getCloudinaryConfig();
    if (!cdnCfg.configured) {
      return res.status(400).json({
        ok: false,
        error: 'cloudinary_not_configured',
        message: 'Cloudinary credentials (CLOUD_NAME, numeric API_KEY, API_SECRET) are not configured on this server.',
      });
    }
    const db = await getMongoDb();
    if (!db) return res.status(503).json({ ok: false, error: 'db_unavailable' });

    const batchSize = Math.min(15, Math.max(1, Number(req.body?.batchSize) || 8));
    const docs = await db.collection('hosted_assets')
      .find({ dataUrl: { $regex: '^data:image/' } })
      .limit(batchSize)
      .toArray();

    let migrated = 0;
    let failed = 0;
    for (const doc of docs) {
      try {
        const publicKey = String(doc.id || doc._id).replace(/\.[^.]+$/, '');
        const cdn = await uploadToCloudinary(doc.dataUrl, 'migrated', publicKey);
        if (!cdn?.secure_url || !cdn.secure_url.includes('res.cloudinary.com')) {
          failed++;
          continue;
        }
        const localUrl = doc.url || `/hosted/${doc.subfolder || 'sets'}/${doc.id}`;
        const genMatch = {
          $or: [{ url: localUrl }, { highResUrl: localUrl }, { remoteUrl: localUrl }, { outputUrl: localUrl }],
        };
        await db.collection('generations').updateMany(genMatch, {
          $set: { url: cdn.secure_url, highResUrl: cdn.secure_url, remoteUrl: cdn.secure_url, outputUrl: cdn.secure_url },
        });
        await db.collection('user_uploads').updateMany(
          { $or: [{ url: localUrl }, { remoteUrl: localUrl }] },
          { $set: { url: cdn.secure_url, remoteUrl: cdn.secure_url }, $unset: { dataUrl: '' } }
        );
        // Only remove from hosted_assets AFTER Cloudinary upload and reference updates succeeded
        await db.collection('hosted_assets').deleteOne({ _id: doc._id });
        migrated++;
      } catch {
        failed++;
      }
    }
    const remaining = await db.collection('hosted_assets').countDocuments({ dataUrl: { $regex: '^data:image/' } });
    res.json({ ok: true, migrated, failed, remaining, done: remaining === 0 });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'migration_failed', message: err.message });
  }
});

app.post('/api/admin/uploads/batch-delete', requireAdmin, async (req, res) => {
  try {
    const { ids, permanent = false } = req.body || {};
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 50) {
      return res.status(400).json({ error: 'invalid_ids', message: 'ids must be an array of 1 to 50 strings.' });
    }
    const db = await getMongoDb().catch(() => null);
    const deleted = [];
    const failed = [];
    for (const id of ids) {
      const r = await deleteUploadById(id, { db, reqUser: req.user, admin: true, permanent: Boolean(permanent) });
      if (r.ok) deleted.push(r.deleted);
      else failed.push({ id, error: r.error, message: r.message });
    }
    res.json({ ok: true, deleted, failed, count: deleted.length, deletedCount: deleted.length, permanent: Boolean(permanent) });
  } catch (err) {
    res.status(500).json({ error: 'admin_uploads_batch_delete_failed', message: err.message });
  }
});

app.post('/api/admin/import-ready-batch', requireAdmin, async (req, res) => {
  try {
    const rawEmail = String(req.body?.userEmail || '').trim().toLowerCase();
    const items = req.body?.items;
    if (!rawEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawEmail)) {
      return res.status(400).json({ error: 'invalid_email', message: 'A valid userEmail is required.' });
    }
    if (!Array.isArray(items) || items.length === 0 || items.length > 15) {
      return res.status(400).json({ error: 'invalid_items', message: 'items must be an array of 1 to 15 entries.' });
    }
    const targetUser = await auth.findUserByEmail(rawEmail).catch(() => null);
    if (!targetUser) {
      return res.status(404).json({ error: 'user_not_found', message: `User not found for email: ${rawEmail}` });
    }
    const targetUserId = String(targetUser._id || targetUser.id || '');
    const db = await getMongoDb().catch(() => null);
    if (!db) {
      return res.status(503).json({ error: 'db_unavailable', message: 'Database unavailable.' });
    }

    const imported = [];
    const failed = [];
    const now = Date.now();
    for (let idx = 0; idx < items.length; idx++) {
      const it = items[idx] || {};
      const safeName = String(it.name || `ready-${idx + 1}`).trim().slice(0, 120);
      const dataUrl = typeof it.dataUrl === 'string' ? it.dataUrl.trim() : '';
      const orderIndex = Number.isFinite(Number(it.orderIndex)) ? Number(it.orderIndex) : idx;
      if (!dataUrl || (!dataUrl.startsWith('data:image/') && !/^https:\/\//i.test(dataUrl))) {
        failed.push({ name: safeName, orderIndex, error: 'invalid_data_url' });
        continue;
      }
      try {
        const slug = safeName.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || `item-${idx + 1}`;
        const cdn = await uploadToCloudinary(dataUrl, targetUserId, `ready-${orderIndex}-${slug}`);
        const finalUrl = cdn?.secure_url || cdn?.url || '';
        if (!finalUrl || finalUrl.startsWith('data:')) {
          failed.push({ name: safeName, orderIndex, error: cdn?.error || 'cloudinary_upload_failed' });
          continue;
        }
        let backupUrl = '';
        if (dataUrl.startsWith('data:image/')) {
          try {
            const b64 = dataUrl.replace(/^data:image\/[^;]+;base64,/, '');
            const buf = Buffer.from(b64, 'base64');
            const imgbb = await hostImage(buf, safeName);
            if (imgbb?.url) backupUrl = imgbb.url;
          } catch (imgbbErr) {
            console.warn('[import-ready-batch] ImgBB backup skipped:', imgbbErr?.message);
          }
        }
        const genId = `ready-${now.toString(36)}-${orderIndex}-${crypto.randomBytes(3).toString('hex')}`;
        const doc = {
          id: genId,
          jobId: genId,
          userId: targetUserId,
          userEmail: rawEmail,
          type: 'image',
          url: finalUrl,
          highResUrl: finalUrl,
          remoteUrl: finalUrl,
          outputUrl: finalUrl,
          backupUrl,
          title: safeName,
          prompt: safeName,
          folder: 'ready',
          isManualUpload: true,
          sortOrder: orderIndex,
          status: 'completed',
          createdAt: now + idx,
          folderMovedAt: now + idx,
          ...(cdn?.viaImgbbCutoff ? { cloudinaryCutoffPending: true, cloudinaryCutoffAt: now } : {}),
        };
        await db.collection('generations').insertOne(doc);
        const { _id, ...cleanDoc } = doc;
        imported.push(cleanDoc);
      } catch (itemErr) {
        failed.push({ name: safeName, orderIndex, error: String(itemErr?.message || 'import_failed') });
      }
    }
    cachedGenerations = { items: null, time: 0 };
    res.json({
      ok: true,
      importedCount: imported.length,
      failedCount: failed.length,
      imported,
      failed,
    });
  } catch (err) {
    res.status(500).json({ error: 'import_ready_batch_failed', message: String(err?.message || err) });
  }
});

app.post('/api/admin/bin/empty', requireAdmin, async (_req, res) => {
  try {
    const db = await getMongoDb();
    const [allRequests, allDeliveries, allGenerations] = await Promise.all([
      readCustomRequests(),
      readAdminDeliveries(),
      readGenerations(),
    ]);

    const activeRequests = allRequests.filter((r) => !r.deleted);
    const deletedReqCount = allRequests.length - activeRequests.length;
    await writeJson(CUSTOM_REQUESTS_FILE, activeRequests).catch(() => { });
    if (db) {
      await db.collection('custom_requests').deleteMany({ deleted: true });
    }
    cachedCustomRequests = { items: null, time: 0 };

    const activeDeliveries = allDeliveries.filter((d) => !d.deleted);
    const deletedDelCount = allDeliveries.length - activeDeliveries.length;
    await writeJson(ADMIN_DELIVERIES_FILE, activeDeliveries).catch(() => { });
    if (db) {
      await db.collection('admin_deliveries').deleteMany({ deleted: true });
    }
    cachedAdminDeliveries = { items: null, time: 0 };

    const deletedGenerations = allGenerations.filter((g) => g.deleted === true || g.isDeleted === true);
    const activeGenerations = allGenerations.filter((g) => !g.deleted && !g.isDeleted);
    const deletedGenCount = deletedGenerations.length;
    await Promise.allSettled(deletedGenerations.map((g) => cleanupGenerationMedia(g, db)));
    await writeJson(GENERATIONS_FILE, deduplicateGenerations(activeGenerations).slice(0, 25000)).catch(() => { });
    if (db) {
      const dbDeletedGens = await db.collection('generations').find({ $or: [{ deleted: true }, { isDeleted: true }] }, { projection: { dataUrl: 0 } }).limit(200).toArray().catch(() => []);
      await Promise.allSettled(dbDeletedGens.map((g) => cleanupGenerationMedia(g, db)));
      await db.collection('generations').deleteMany({ $or: [{ deleted: true }, { isDeleted: true }] });
    }
    cachedGenerations = { items: null, time: 0 };

    let deletedUploadCount = 0;
    if (db) {
      const deletedUploads = await db.collection('user_uploads').find({ deleted: true }, { projection: { id: 1, remoteUrl: 1 } }).toArray().catch(() => []);
      await Promise.allSettled(deletedUploads.map((u) => (u.remoteUrl ? destroyCloudinaryByUrl(u.remoteUrl) : Promise.resolve())));
      const delRes = await db.collection('user_uploads').deleteMany({ deleted: true });
      deletedUploadCount = delRes.deletedCount || 0;
    }

    res.json({ ok: true, purged: deletedReqCount + deletedDelCount + deletedGenCount + deletedUploadCount });
  } catch (err) {
    res.status(500).json({ error: 'empty_bin_failed', message: err.message });
  }
});

/* ---------------------------------------------------- admin user management */
app.get('/api/admin/users', requireAdmin, async (_req, res) => {
  try {
    const rawUsers = await auth.getAllUsers();
    const items = rawUsers.map((u) => ({
      id: u._id,
      email: u.email,
      name: u.name || '',
      provider: u.provider || 'password',
      credits: typeof u.credits === 'number' ? u.credits : 10,
      creditsLocked: Boolean(u.creditsLocked),
      tier: u.tier || 'free',
      maxVideos: typeof u.maxVideos === 'number' ? u.maxVideos : 15,
      videosGenerated: typeof u.videosGenerated === 'number' ? u.videosGenerated : 0,
      photoshoots: typeof u.photoshoots === 'number' ? u.photoshoots : (typeof u.maxModels === 'number' ? u.maxModels : (u.tier === 'ultra' ? 100 : u.tier === 'pro' ? 60 : u.tier === 'ondemand' ? 20 : 3)),
      photoshootsDone: typeof u.photoshootsDone === 'number' ? u.photoshootsDone : Math.floor((u.modelsGenerated || 0) / 5),
      photoshootsLeft: Math.max(0, (typeof u.photoshoots === 'number' ? u.photoshoots : (u.maxModels || 20)) - (typeof u.photoshootsDone === 'number' ? u.photoshootsDone : Math.floor((u.modelsGenerated || 0) / 5))),
      maxModels: typeof u.maxModels === 'number' ? u.maxModels : (typeof u.photoshoots === 'number' ? u.photoshoots : (u.tier === 'ultra' ? 100 : u.tier === 'pro' ? 60 : u.tier === 'ondemand' ? 20 : 3)),
      maxGenerations: (typeof u.photoshoots === 'number' ? u.photoshoots : (typeof u.maxModels === 'number' ? u.maxModels : (u.tier === 'ultra' ? 100 : u.tier === 'pro' ? 60 : u.tier === 'ondemand' ? 20 : 3))) * 6,
      modelsGenerated: typeof u.modelsGenerated === 'number' ? u.modelsGenerated : 0,
      dailyModelsUsed: typeof u.dailyModelsUsed === 'number' ? u.dailyModelsUsed : 0,
      dailyVideosUsed: typeof u.dailyVideosUsed === 'number' ? u.dailyVideosUsed : 0,
      features: {
        hd2k: Boolean(u.features?.hd2k || u.tier === 'ultra'),
        fivePose: Boolean(u.features?.fivePose || u.tier !== 'free'),
        video: Boolean(u.features?.video || u.tier !== 'free'),
        customRequests: Boolean(u.features?.customRequests || ['pro', 'ultra'].includes(u.tier)),
      },
      photoshootOffer: u.photoshootOffer || null,
      planExpiresAt: u.planExpiresAt || null,
      createdAt: u.createdAt || null,
    }));
    items.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    res.json({ items, total: items.length });
  } catch (error) {
    res.status(500).json({ error: 'fetch_users_failed', message: String(error.message || error) });
  }
});

app.post('/api/admin/users/:id/video-limit', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { maxVideos } = req.body || {};
    const user = await auth.findUserById(id);
    if (!user) return res.status(404).json({ error: 'user_not_found', message: 'User not found.' });

    const limit = typeof maxVideos === 'number' ? Math.max(0, maxVideos) : 15;
    await auth.patchUser(id, { maxVideos: limit });
    res.json({ ok: true, id, maxVideos: limit });
  } catch (error) {
    res.status(500).json({ error: 'update_video_limit_failed', message: String(error.message || error) });
  }
});

app.post('/api/admin/users/:id/credits', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { credits, add } = req.body || {};
    const user = await auth.findUserById(id);
    if (!user) return res.status(404).json({ error: 'user_not_found', message: 'User not found.' });

    let newBalance = typeof user.credits === 'number' ? user.credits : 10;
    if (typeof credits === 'number') {
      newBalance = Math.max(0, credits);
    } else if (typeof add === 'number') {
      newBalance = Math.max(0, newBalance + add);
    }

    await auth.patchUser(id, { credits: newBalance });
    res.json({ ok: true, id, credits: newBalance });
  } catch (error) {
    res.status(500).json({ error: 'update_credits_failed', message: String(error.message || error) });
  }
});

app.post('/api/admin/users/:id/photoshoots', requireAdmin, async (req, res) => {
  try {
    const rawParam = decodeURIComponent(String(req.params.id || '').trim());
    const { photoshoots, note, email } = req.body || {};

    let user = await auth.findUserById(rawParam);
    if (!user && (email || rawParam)) {
      user = await auth.findUserByEmail(email || rawParam);
    }
    if (!user) {
      const all = await auth.getAllUsers();
      user = all.find((u) => String(u._id) === rawParam || String(u.id) === rawParam || u.email === rawParam || (email && u.email === email));
    }
    if (!user) {
      try {
        const local = (await auth.readLocal?.()) || [];
        user = local.find((u) => String(u._id) === rawParam || String(u.id) === rawParam || u.email === rawParam || (email && u.email === email));
      } catch { }
    }
    if (!user) return res.status(404).json({ error: 'user_not_found', message: 'User not found.' });

    const targetUserId = String(user._id || user.id || rawParam);
    const newQuota = typeof photoshoots === 'number' ? Math.max(0, Math.floor(photoshoots)) : 20;
    const oldQuota = typeof user.photoshoots === 'number' ? user.photoshoots : (user.maxModels || 20);

    const offer = {
      newQuota,
      oldQuota,
      note: String(note || '').slice(0, 300),
      offeredAt: Date.now(),
      status: 'pending', // 'pending' | 'agreed' | 'queried'
      userQuery: '',
    };

    await auth.patchUser(targetUserId, {
      photoshootOffer: offer,
    });

    res.json({ ok: true, id: targetUserId, photoshootOffer: offer });
  } catch (error) {
    res.status(500).json({ error: 'update_photoshoots_failed', message: error.message });
  }
});

app.post('/api/admin/users/:id/photoshoots-progress', requireAdmin, async (req, res) => {
  try {
    const rawParam = decodeURIComponent(String(req.params.id || '').trim());
    const {
      photoshootsDone,
      photoshoots,
      videosDone,
      videoQuota,
      maxVideos,
      email,
      notifyEmail,
      sendEmail,
      emailSubject,
      emailBody,
      sendNotification,
    } = req.body || {};

    let user = await auth.findUserById(rawParam);
    if (!user && (email || rawParam)) {
      user = await auth.findUserByEmail(email || rawParam);
    }
    if (!user) {
      const all = await auth.getAllUsers();
      user = all.find((u) => String(u._id) === rawParam || String(u.id) === rawParam || u.email === rawParam || (email && u.email === email));
    }
    if (!user) {
      try {
        const local = (await auth.readLocal?.()) || [];
        user = local.find((u) => String(u._id) === rawParam || String(u.id) === rawParam || u.email === rawParam || (email && u.email === email));
      } catch { }
    }

    if (!user) return res.status(404).json({ error: 'user_not_found', message: 'User not found.' });

    const targetUserId = String(user._id || user.id || rawParam);
    const patch = {};
    if (typeof photoshootsDone === 'number') {
      const doneVal = Math.max(0, Math.floor(photoshootsDone));
      patch.photoshootsDone = doneVal;
      patch.modelsGenerated = doneVal * 5;
    }
    if (typeof photoshoots === 'number') {
      const val = Math.max(0, Math.floor(photoshoots));
      patch.photoshoots = val;
      patch.maxModels = val;
    }
    if (typeof videosDone === 'number') {
      const vDoneVal = Math.max(0, Math.floor(videosDone));
      patch.videosGenerated = vDoneVal;
      patch.videosDone = vDoneVal;
    }
    const nextVideoQuota = typeof videoQuota === 'number' ? videoQuota : (typeof maxVideos === 'number' ? maxVideos : undefined);
    if (typeof nextVideoQuota === 'number') {
      const vqVal = Math.max(0, Math.floor(nextVideoQuota));
      patch.maxVideos = vqVal;
      patch.videoQuota = vqVal;
    }
    if (typeof notifyEmail === 'string') {
      patch.notifyEmail = notifyEmail.trim();
    }

    await auth.patchUser(targetUserId, patch);
    const updated = (await auth.findUserById(targetUserId)) || { ...user, ...patch };
    const total = updated.photoshoots ?? updated.maxModels ?? 20;
    const done = typeof updated.photoshootsDone === 'number' ? updated.photoshootsDone : Math.floor((updated.modelsGenerated || 0) / 5);
    const left = Math.max(0, total - done);

    const vTotal = typeof updated.maxVideos === 'number' ? updated.maxVideos : (typeof updated.videoQuota === 'number' ? updated.videoQuota : 15);
    const vDone = typeof updated.videosGenerated === 'number' ? updated.videosGenerated : (typeof updated.videosDone === 'number' ? updated.videosDone : 0);
    const vLeft = Math.max(0, vTotal - vDone);

    let emailSent = false;
    let emailError = '';
    const recipientEmail = (typeof notifyEmail === 'string' && notifyEmail.trim()) || updated.notifyEmail || user.email;
    if (sendEmail !== false && recipientEmail) {
      try {
        const s = await readState();
        const rawBrevoKey = s.brevoApiKey || process.env.BREVO_API_KEY || '';
        const brevoKey = String(rawBrevoKey).split(/[\r\n]/)[0].trim();
        const brevoSenderEmail = String(s.brevoSenderEmail || process.env.BREVO_SENDER_EMAIL || getPrimaryAdmin(s)).split(/[\r\n]/)[0].trim();
        const brevoSenderName = String(s.brevoSenderName || process.env.BREVO_SENDER_NAME || 'Shutterbug AI Studio').split(/[\r\n]/)[0].trim();

        const rawResendKey = s.resendApiKey || process.env.RESEND_API_KEY || RESEND_DEFAULT_KEY || '';
        const apiKey = String(rawResendKey).split(/[\r\n]/)[0].trim();
        const rawFromEmail = s.resendFromEmail || process.env.RESEND_FROM_EMAIL || 'Shutterbug AI Studio <onboarding@resend.dev>';
        const fromEmail = String(rawFromEmail).split(/[\r\n]/)[0].trim();

        const subject = (typeof emailSubject === 'string' && emailSubject.trim())
          ? emailSubject.trim()
          : `Shutterbug AI Studio: Quota Updated (${left} Photoshoots · ${vLeft} Videos Left)`;
        const customNoteHtml = (typeof emailBody === 'string' && emailBody.trim())
          ? `<div style="margin:16px 0;padding:14px 16px;border-left:3px solid #e5373f;background:#16161b;border-radius:8px;color:#e5e7eb;font-size:14px;white-space:pre-line;">${emailBody.trim().replace(/</g, '&lt;').replace(/>/g, '&gt;')}</div>`
          : '';
        const html = `
            <div style="font-family:Arial,Helvetica,sans-serif;max-width:580px;margin:0 auto;background:#0a0a0d;color:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #26262e;">
              <div style="background:linear-gradient(135deg,#e5373f,#9e1b22);padding:26px 30px;">
                <h1 style="margin:0;font-size:20px;font-weight:800;letter-spacing:0.5px;color:#ffffff;">SHUTTERBUG AI STUDIO</h1>
                <p style="margin:6px 0 0;font-size:13px;color:rgba(255,255,255,0.88);">Photoshoot &amp; Video Quota Update</p>
              </div>
              <div style="padding:28px 30px;line-height:1.65;">
                <p style="margin:0 0 12px;font-size:15px;">Hi <strong>${updated.name || user.email}</strong>,</p>
                <p style="margin:0 0 18px;font-size:14px;color:#d1d5db;">Your studio photoshoot and video quota has been updated. Here is your live balance:</p>
                ${customNoteHtml}
                <table style="width:100%;border-collapse:collapse;margin:18px 0;font-size:14px;background:#121217;border-radius:12px;overflow:hidden;">
                  <tr>
                    <td style="padding:12px 16px;border-bottom:1px solid #24242c;color:#9ca3af;">📸 Photoshoots</td>
                    <td style="padding:12px 16px;border-bottom:1px solid #24242c;text-align:right;color:#e5e7eb;">${done} / ${total} used</td>
                    <td style="padding:12px 16px;border-bottom:1px solid #24242c;text-align:right;font-weight:800;color:#34d399;">${left} Left</td>
                  </tr>
                  <tr>
                    <td style="padding:12px 16px;color:#9ca3af;">🎬 Videos</td>
                    <td style="padding:12px 16px;text-align:right;color:#e5e7eb;">${vDone} / ${vTotal} used</td>
                    <td style="padding:12px 16px;text-align:right;font-weight:800;color:#38bdf8;">${vLeft} Left</td>
                  </tr>
                </table>
                <a href="https://shivnaresh.vercel.app/design" style="display:inline-block;padding:12px 26px;background:#e5373f;color:#ffffff;text-decoration:none;border-radius:10px;font-weight:700;font-size:14px;margin-top:8px;">Open AI Studio →</a>
              </div>
              <div style="padding:14px 30px;font-size:11px;color:#6b7280;border-top:1px solid #1f1f27;">Shutterbug AI Studio · Automated Quota Notification</div>
            </div>`;

        if (brevoKey) {
          const brevoRes = await fetch('https://api.brevo.com/v3/smtp/email', {
            method: 'POST',
            headers: { accept: 'application/json', 'api-key': brevoKey, 'content-type': 'application/json' },
            body: JSON.stringify({
              sender: { name: brevoSenderName, email: brevoSenderEmail },
              replyTo: { name: 'PixelJadu Support', email: brevoSenderEmail },
              to: [{ email: recipientEmail }],
              subject,
              htmlContent: html,
            }),
          });
          if (brevoRes.ok) {
            emailSent = true;
          } else {
            const bErr = await brevoRes.json().catch(() => ({}));
            emailError = bErr?.message || `Brevo HTTP ${brevoRes.status}`;
          }
        }

        if (!emailSent && apiKey) {
          const mailRes = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ from: fromEmail, to: [recipientEmail], subject, html }),
          });
          if (mailRes.ok) {
            emailSent = true;
            emailError = '';
          } else {
            const errJson = await mailRes.json().catch(() => ({}));
            emailError = emailError || errJson?.message || `HTTP ${mailRes.status}`;
          }
        } else if (!emailSent && !brevoKey) {
          emailError = 'Email API key (Brevo / Resend) not configured';
        }
      } catch (e) {
        emailError = e?.message || 'Email failed';
      }
    }

    if (sendNotification !== false) {
      try {
        const db = await getMongoDb().catch(() => null);
        if (db) {
          await db.collection('notifications').insertOne({
            userId: targetUserId,
            userEmail: user.email,
            type: 'quota_update',
            title: 'Quota Updated by Admin',
            message: `Photoshoots: ${left} remaining (${done}/${total} used) · Videos: ${vLeft} remaining (${vDone}/${vTotal} used).`,
            photoshootsLeft: left,
            videosLeft: vLeft,
            seen: false,
            createdAt: new Date().toISOString(),
          });
        }
      } catch { }
    }

    res.json({
      ok: true,
      id: targetUserId,
      photoshootsDone: done,
      photoshoots: total,
      photoshootsLeft: left,
      videosGenerated: vDone,
      maxVideos: vTotal,
      videosLeft: vLeft,
      notifyEmail: updated.notifyEmail || '',
      emailSent,
      emailError,
    });
  } catch (error) {
    res.status(500).json({ error: 'update_photoshoots_progress_failed', message: error.message });
  }
});

app.get('/api/notifications', auth.requireUser, async (req, res) => {
  try {
    const userId = String(req.user._id || req.user.id || '');
    const db = await getMongoDb().catch(() => null);
    if (!db) return res.json({ notifications: [] });
    const notifs = await db.collection('notifications')
      .find({ $or: [{ userId }, { userEmail: req.user.email }], seen: false })
      .sort({ createdAt: -1 })
      .limit(20)
      .toArray();
    res.json({
      notifications: notifs.map((n) => ({
        id: String(n._id),
        type: n.type,
        title: n.title,
        message: n.message,
        photoshootsLeft: n.photoshootsLeft,
        videosLeft: n.videosLeft,
        createdAt: n.createdAt,
      })),
    });
  } catch {
    res.json({ notifications: [] });
  }
});

app.post('/api/notifications/mark-seen', auth.requireUser, async (req, res) => {
  try {
    const { ids } = req.body || {};
    const db = await getMongoDb().catch(() => null);
    if (!db) return res.json({ ok: true });
    if (Array.isArray(ids) && ids.length > 0) {
      const { ObjectId } = await import('mongodb');
      const objIds = ids.map((id) => { try { return new ObjectId(id); } catch { return id; } });
      await db.collection('notifications').updateMany(
        { _id: { $in: objIds } },
        { $set: { seen: true } }
      );
    } else {
      const userId = String(req.user._id || req.user.id || '');
      await db.collection('notifications').updateMany(
        { $or: [{ userId }, { userEmail: req.user.email }] },
        { $set: { seen: true } }
      );
    }
    res.json({ ok: true });
  } catch {
    res.json({ ok: false });
  }
});

app.get('/api/tab-visibility', async (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
  try {
    const db = await getMongoDb().catch(() => null);
    if (!db) return res.json({ allowedTabs: null });
    const doc = await db.collection('app_data').findOne({ _id: 'tab_visibility' });
    res.json({ allowedTabs: Array.isArray(doc?.allowedTabs) ? doc.allowedTabs : null });
  } catch {
    res.json({ allowedTabs: null });
  }
});

app.get('/api/admin/tab-visibility', requireAdmin, async (_req, res) => {
  try {
    const db = await getMongoDb().catch(() => null);
    if (!db) return res.json({ allowedTabs: null });
    const doc = await db.collection('app_data').findOne({ _id: 'tab_visibility' });
    res.json({ allowedTabs: Array.isArray(doc?.allowedTabs) ? doc.allowedTabs : null });
  } catch {
    res.json({ allowedTabs: null });
  }
});

app.post('/api/admin/tab-visibility', requireAdmin, async (req, res) => {
  try {
    const { allowedTabs, applyToExisting } = req.body || {};
    if (!Array.isArray(allowedTabs)) {
      return res.status(400).json({ error: 'invalid_tabs', message: 'allowedTabs array is required.' });
    }
    const db = await getMongoDb().catch(() => null);
    if (!db) return res.status(500).json({ error: 'db_unavailable' });
    await db.collection('app_data').updateOne(
      { _id: 'tab_visibility' },
      { $set: { allowedTabs, updatedAt: new Date().toISOString() } },
      { upsert: true }
    );
    if (applyToExisting !== false) {
      await db.collection('users').updateMany({}, { $set: { allowedTabs } }).catch(() => {});
    }
    res.json({ ok: true, allowedTabs });
  } catch (err) {
    res.status(500).json({ error: 'tab_visibility_failed', message: err.message });
  }
});

app.post('/api/admin/clean-broken-cache', requireAdmin, async (_req, res) => {
  try {
    cachedCustomRequests = { items: null, time: 0 };
    cachedAdminDeliveries = { items: null, time: 0 };
    const diskFiles = await fs.readdir(UPLOADS).catch(() => []);
    const diskFilesSet = new Set(diskFiles);
    let cleanedCount = 0;
    try {
      const db = await getMongoDb();
      if (db) {
        const dbUploads = await db.collection('user_uploads').find({ $or: [{ dataUrl: { $exists: false } }, { dataUrl: '' }, { dataUrl: null }] }, { projection: { dataUrl: 0 } }).limit(200).toArray();
        const idsToDelete = [];
        for (const u of dbUploads) {
          const urlStr = String(u.url || u.id || '');
          if (urlStr.includes('/uploads/')) {
            const fname = path.basename(urlStr);
            if (!diskFilesSet.has(fname) && !u.dataUrl && !u.remoteUrl) {
              idsToDelete.push(u._id);
            }
          }
        }
        if (idsToDelete.length > 0) {
          await db.collection('user_uploads').deleteMany({ _id: { $in: idsToDelete } });
          cleanedCount = idsToDelete.length;
        }
      }
    } catch { }
    res.json({ ok: true, message: `Server caches purged. Cleaned ${cleanedCount} dead upload records.` });
  } catch (err) {
    res.status(500).json({ error: 'cache_clean_failed', message: err.message });
  }
});

app.post('/api/admin/compact-storage', requireAdmin, async (_req, res) => {
  try {
    const db = await getMongoDb();
    if (!db) return res.status(503).json({ error: 'db_unavailable' });

    const httpsFilter = { remoteUrl: { $regex: /^https:\/\//i }, dataUrl: { $exists: true } };
    const [uploadsRes, modelsRes, deliveryFilesRes] = await Promise.all([
      db.collection('user_uploads').updateMany(httpsFilter, { $unset: { dataUrl: '' } }),
      db.collection('studio_models').updateMany(httpsFilter, { $unset: { dataUrl: '' } }),
      db.collection('admin_delivery_files').updateMany(httpsFilter, { $unset: { dataUrl: '' } }),
    ]);

    const keepLogs = await db
      .collection('system_logs')
      .find({}, { projection: { _id: 1 } })
      .sort({ timestamp: -1 })
      .limit(100)
      .toArray();
    let trimmedSystemLogs = 0;
    if (keepLogs.length === 100) {
      const keepIds = keepLogs.map((d) => d._id);
      const trimRes = await db.collection('system_logs').deleteMany({ _id: { $nin: keepIds } });
      trimmedSystemLogs = trimRes.deletedCount || 0;
    }

    res.json({
      ok: true,
      strippedUserUploads: uploadsRes.modifiedCount || 0,
      strippedStudioModels: modelsRes.modifiedCount || 0,
      strippedDeliveryFiles: deliveryFilesRes.modifiedCount || 0,
      trimmedSystemLogs,
    });
  } catch (err) {
    res.status(500).json({ error: 'compact_storage_failed', message: err.message });
  }
});

app.post('/api/user/clean-cache', auth.requireUser, async (_req, res) => {
  cachedCustomRequests = { items: null, time: 0 };
  cachedAdminDeliveries = { items: null, time: 0 };
  res.json({ ok: true, message: 'User cache refreshed successfully.' });
});

app.post('/api/user/photoshoot-response', auth.requireUser, async (req, res) => {
  try {
    const userId = req.user._id;
    const user = await auth.findUserById(userId);
    if (!user) return res.status(404).json({ error: 'user_not_found' });

    const { action, queryText } = req.body || {};
    const offer = user.photoshootOffer;
    if (!offer) {
      return res.status(400).json({ error: 'no_active_offer', message: 'No active photoshoot offer found.' });
    }

    if (action === 'agree') {
      const newLimit = typeof offer.newQuota === 'number' ? offer.newQuota : 20;
      await auth.patchUser(userId, {
        photoshoots: newLimit,
        maxModels: newLimit,
        photoshootOffer: {
          ...offer,
          status: 'agreed',
          agreedAt: Date.now(),
        },
      });
      return res.json({ ok: true, status: 'agreed', photoshoots: newLimit });
    } else if (action === 'query') {
      const qText = String(queryText || '').trim();
      if (!qText) {
        return res.status(400).json({ error: 'query_empty', message: 'Please write your query before sending.' });
      }
      await auth.patchUser(userId, {
        photoshootOffer: {
          ...offer,
          status: 'queried',
          userQuery: qText,
          queriedAt: Date.now(),
        },
      });
      return res.json({ ok: true, status: 'queried', userQuery: qText });
    }

    res.status(400).json({ error: 'invalid_action' });
  } catch (error) {
    res.status(500).json({ error: 'response_failed', message: error.message });
  }
});

app.post('/api/admin/users/:id/lock', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const user = await auth.findUserById(id);
    if (!user) return res.status(404).json({ error: 'user_not_found', message: 'User not found.' });

    const creditsLocked = !Boolean(user.creditsLocked);
    await auth.patchUser(id, { creditsLocked });
    res.json({ ok: true, id, creditsLocked });
  } catch (error) {
    res.status(500).json({ error: 'toggle_lock_failed', message: String(error.message || error) });
  }
});

app.post('/api/admin/users/:id/tier', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { tier = 'free' } = req.body || {};
    const user = await auth.findUserById(id);
    if (!user) return res.status(404).json({ error: 'user_not_found', message: 'User not found.' });

    const isPaid = ['ondemand', 'pro', 'ultra'].includes(tier);
    const isProOrUltra = ['pro', 'ultra'].includes(tier);
    const patch = {
      tier,
      features: {
        hd2k: isPaid,
        fivePose: isPaid,
        video: isPaid,
        customRequests: isProOrUltra,
      },
    };
    if (tier === 'ultra') {
      if ((user.maxVideos || 0) < 6) patch.maxVideos = 6;
      if ((user.maxModels || 0) < 100) patch.maxModels = 100;
    } else if (tier === 'pro') {
      if ((user.maxVideos || 0) < 4) patch.maxVideos = 4;
      if ((user.maxModels || 0) < 60) patch.maxModels = 60;
    } else if (tier === 'ondemand') {
      if ((user.maxVideos || 0) < 2) patch.maxVideos = 2;
      if ((user.maxModels || 0) < 20) patch.maxModels = 20;
    }

    await auth.patchUser(id, patch);
    res.json({ ok: true, id, tier, features: patch.features });
  } catch (error) {
    res.status(500).json({ error: 'update_tier_failed', message: String(error.message || error) });
  }
});

app.put('/api/admin/users/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const user = await auth.findUserById(id);
    if (!user) return res.status(404).json({ error: 'user_not_found', message: 'User not found.' });

    const body = req.body || {};
    const patch = {};
    if (typeof body.credits === 'number') patch.credits = Math.max(0, Math.floor(body.credits));
    if (typeof body.maxVideos === 'number') patch.maxVideos = Math.max(0, Math.floor(body.maxVideos));
    if (typeof body.videosGenerated === 'number') patch.videosGenerated = Math.max(0, Math.floor(body.videosGenerated));
    if (typeof body.maxModels === 'number') {
      const val = Math.max(0, Math.floor(body.maxModels));
      patch.maxModels = val;
      patch.photoshoots = val;
    }
    if (typeof body.photoshoots === 'number') {
      const val = Math.max(0, Math.floor(body.photoshoots));
      patch.photoshoots = val;
      patch.maxModels = val;
    }
    if (typeof body.photoshootsDone === 'number') patch.photoshootsDone = Math.max(0, Math.floor(body.photoshootsDone));
    if (typeof body.modelsGenerated === 'number') patch.modelsGenerated = Math.max(0, Math.floor(body.modelsGenerated));
    if (typeof body.tier === 'string') patch.tier = body.tier;
    if (typeof body.creditsLocked === 'boolean') patch.creditsLocked = body.creditsLocked;
    if (typeof body.watermarkAccess === 'boolean') patch.watermarkAccess = body.watermarkAccess;
    if (Array.isArray(body.allowedTabs)) patch.allowedTabs = body.allowedTabs;
    if (body.featureControls === null) {
      patch.featureControls = null;
    } else if (body.featureControls && typeof body.featureControls === 'object') {
      patch.featureControls = normalizeFeatureControls(body.featureControls);
    }
    if (typeof body.planExpiresAt === 'number') patch.planExpiresAt = body.planExpiresAt;
    if (typeof body.creditOwnerId === 'string') {
      const targetOwnerId = body.creditOwnerId.trim();
      if (!targetOwnerId) {
        patch.creditOwnerId = '';
        patch.creditOwnerEmail = '';
      } else if (targetOwnerId === String(user._id)) {
        return res.status(400).json({ error: 'self_link', message: 'Cannot link an account to itself.' });
      } else {
        const parentUser = await auth.findUserById(targetOwnerId).catch(() => null);
        if (!parentUser) {
          return res.status(404).json({ error: 'parent_not_found', message: 'Selected main account not found.' });
        }
        if (parentUser.creditOwnerId) {
          return res.status(400).json({ error: 'nested_link', message: 'Cannot link to an account that already shares another account\'s credits.' });
        }
        patch.creditOwnerId = String(parentUser._id);
        patch.creditOwnerEmail = parentUser.email || '';
      }
    }

    const targetTier = patch.tier || user.tier || 'free';
    const isPaid = ['ondemand', 'pro', 'ultra'].includes(targetTier);
    const isProOrUltra = ['pro', 'ultra'].includes(targetTier);

    if (body.features && typeof body.features === 'object') {
      patch.features = {
        hd2k: Boolean(body.features.hd2k || targetTier === 'ultra'),
        fivePose: Boolean(body.features.fivePose || isPaid),
        video: Boolean(body.features.video || isPaid),
        customRequests: Boolean(body.features.customRequests || isProOrUltra),
      };
    } else if (patch.tier || !user.features) {
      patch.features = {
        hd2k: targetTier === 'ultra',
        fivePose: isPaid,
        video: isPaid,
        customRequests: isProOrUltra,
      };
    }

    if (targetTier === 'ultra') {
      if (typeof patch.maxVideos !== 'number' && typeof user.maxVideos !== 'number') patch.maxVideos = 6;
      if (typeof patch.maxModels !== 'number' && typeof user.maxModels !== 'number' && typeof user.photoshoots !== 'number') patch.maxModels = 100;
    } else if (targetTier === 'pro') {
      if (typeof patch.maxVideos !== 'number' && typeof user.maxVideos !== 'number') patch.maxVideos = 4;
      if (typeof patch.maxModels !== 'number' && typeof user.maxModels !== 'number' && typeof user.photoshoots !== 'number') patch.maxModels = 60;
    } else if (targetTier === 'ondemand') {
      if (typeof patch.maxVideos !== 'number' && typeof user.maxVideos !== 'number') patch.maxVideos = 2;
      if (typeof patch.maxModels !== 'number' && typeof user.maxModels !== 'number' && typeof user.photoshoots !== 'number') patch.maxModels = 20;
    }

    const creditsChanged = typeof patch.credits === 'number' && patch.credits !== (Number(user.credits) || 0);
    const tierChanged = typeof patch.tier === 'string' && patch.tier !== (user.tier || 'free');
    const photoshootsChanged =
      (typeof patch.photoshoots === 'number' && patch.photoshoots !== (Number(user.photoshoots ?? user.maxModels) || 0)) ||
      (typeof patch.maxModels === 'number' && patch.maxModels !== (Number(user.maxModels ?? user.photoshoots) || 0));
    const maxVideosChanged = typeof patch.maxVideos === 'number' && patch.maxVideos !== (Number(user.maxVideos) || 0);
    const allowedTabsChanged = Array.isArray(patch.allowedTabs) && JSON.stringify(patch.allowedTabs) !== JSON.stringify(user.allowedTabs || []);

    await auth.patchUser(id, patch);
    const updated = await auth.findUserById(id);

    if (creditsChanged || tierChanged || photoshootsChanged || maxVideosChanged || allowedTabsChanged) {
      try {
        const db = await getMongoDb().catch(() => null);
        if (db && updated) {
          const totalPhotoshoots = Number(updated.photoshoots ?? updated.maxModels) || 0;
          const donePhotoshoots = Number(updated.photoshootsDone ?? updated.modelsGenerated) || 0;
          const photoshootsLeft = Math.max(0, totalPhotoshoots - donePhotoshoots);
          const totalVideos = Number(updated.maxVideos) || 0;
          const doneVideos = Number(updated.videosGenerated) || 0;
          const videosLeft = Math.max(0, totalVideos - doneVideos);
          const parts = [];
          if (tierChanged) parts.push(`Plan: ${String(updated.tier || 'free').toUpperCase()}`);
          if (creditsChanged) parts.push(`Credits: ${updated.credits ?? 0}`);
          if (photoshootsChanged) parts.push(`Photoshoots: ${photoshootsLeft} remaining`);
          if (maxVideosChanged) parts.push(`Videos: ${videosLeft} remaining`);
          if (allowedTabsChanged) parts.push('Feature tabs updated');
          await db.collection('notifications').insertOne({
            userId: String(updated._id || updated.id || id),
            userEmail: updated.email,
            type: 'quota_update',
            title: 'Account Updated by Admin',
            message: parts.join(' · '),
            credits: updated.credits,
            tier: updated.tier,
            photoshootsLeft,
            videosLeft,
            seen: false,
            createdAt: new Date().toISOString(),
          });
        }
      } catch { }
    }

    res.json({ ok: true, user: auth.publicUser(updated) });
  } catch (error) {
    res.status(500).json({ error: 'update_user_failed', message: error.message });
  }
});

app.delete('/api/admin/users/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    await auth.deleteUser(id);
    res.json({ ok: true, id });
  } catch (error) {
    res.status(500).json({ error: 'delete_user_failed', message: String(error.message || error) });
  }
});

/* ---------------------------------------------------- admin all generations view */
app.get('/api/admin/generations', requireAdmin, async (_req, res) => {
  try {
    const db = await getMongoDb();
    let list = [];
    if (db) {
      try {
        const docs = await db.collection('generations').find({
          deleted: { $ne: true },
          isDeleted: { $ne: true },
        }, { projection: { dataUrl: 0 } }).sort({ createdAt: -1 }).limit(25000).toArray();
        if (docs && docs.length > 0) {
          list = docs.map((it) => {
            const clean = { ...it };
            delete clean._id;
            return clean;
          });
        }
      } catch (dbErr) {
        console.warn('[admin generations] MongoDB fetch warning:', dbErr.message);
      }
    }
    if (list.length === 0) {
      list = await readGenerations();
    }

    const sorted = [...list]
      .filter((g) => g.deleted !== true && g.isDeleted !== true)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .map((g) => ({
      ...g,
      isEdited: Boolean(
        g.isEdited ||
        g.isNewSnapshot ||
        g.type === 'edit' ||
        (g.prompt && /\b(edit|edited|option b|hd vector|cropped)\b/i.test(g.prompt))
      ),
    }));
    const totalCreditsDeducted = sorted.reduce((sum, g) => sum + (Number(g.creditsUsed) || 0), 0);
    const successCount = sorted.filter((g) => g.status === 'completed' || (!g.status && (g.url || g.outputUrl))).length;
    const failedCount = sorted.filter((g) => g.status === 'failed').length;
    const processingCount = sorted.filter((g) => g.status === 'processing').length;
    res.json({
      items: sorted,
      total: sorted.length,
      totalCreditsDeducted,
      successCount,
      failedCount,
      processingCount,
    });
  } catch (err) {
    res.status(500).json({ error: 'fetch_generations_failed', message: err.message });
  }
});

app.delete('/api/admin/generations/:id', requireAdmin, async (req, res) => {
  try {
    const db = await getMongoDb();
    if (db) {
      const idFilter = await buildGenerationIdFilter(req.params.id);
      await db.collection('generations').deleteMany(idFilter);
    }
    const list = await readGenerations();
    const filtered = list.filter((g) => g.id !== req.params.id);
    await writeJson(GENERATIONS_FILE, filtered).catch(() => { });
    cachedGenerations = { items: null, time: 0 };
    res.json({ ok: true, deleted: req.params.id });
  } catch (err) {
    res.status(500).json({ error: 'delete_failed', message: err.message });
  }
});

app.post('/api/admin/generations/:id/refund', requireAdmin, async (req, res) => {
  try {
    const list = await readGenerations();
    const item = list.find((g) => g.id === req.params.id);
    if (!item) return res.status(404).json({ error: 'not_found', message: 'Generation record not found' });
    if (item.status === 'refunded') {
      return res.status(400).json({ error: 'already_refunded', message: 'This generation has already been refunded.' });
    }
    const toRefund = Number(item.creditsUsed) || 0;
    if (toRefund <= 0) {
      return res.status(400).json({ error: 'zero_credits', message: 'This generation used 0 credits; nothing to refund.' });
    }
    const user = await auth.findUserById(item.userId);
    if (!user) return res.status(404).json({ error: 'user_not_found', message: 'User not found' });
    const newBalance = (Number(user.credits) || 0) + toRefund;
    await auth.patchUser(user._id, { credits: newBalance });
    item.status = 'refunded';
    item.creditsRefunded = toRefund;
    await writeGenerations(list);
    res.json({ ok: true, refundedCredits: toRefund, userEmail: user.email, newBalance });
  } catch (err) {
    res.status(500).json({ error: 'refund_failed', message: err.message });
  }
});

/* ---------------------------------------------------- video preview pipeline */
app.post('/api/generate-video', auth.requireUser, async (req, res) => {
  let creditsDeducted = false;
  let creditsNeeded = 6;
  try {
    /* Seamless concurrency handling: gracefully abort any previous active job for this user and proceed */
    const userLockKey = getUserLockKey(req);
    const existingActive = (await ephemeralGet('activeGen', userLockKey, activeUserGenerations)) || (req.user?._id ? (await ephemeralGet('activeGen', `usr_${req.user._id}`, activeUserGenerations)) : null);
    if (existingActive) {
      if (existingActive.jobId) {
        const prevLocal = await ephemeralGet('localJob', existingActive.jobId, localJobMap);
        if (prevLocal && prevLocal.status === 'processing') {
          try {
            prevLocal.status = 'cancelled';
            prevLocal.abortController?.abort();
            ephemeralSet('localJob', existingActive.jobId, prevLocal, localJobMap);
          } catch { }
        }
      }
      ephemeralDelete('activeGen', userLockKey, activeUserGenerations);
      if (req.user?._id) {
        ephemeralDelete('activeGen', `usr_${req.user._id}`, activeUserGenerations);
      }
    }

    const state = await readState();
    if (!state.apiKey) {
      return res.status(400).json({
        error: 'not_ready',
        message: 'No render API key is configured. Please configure your Fashn.ai API key in the admin panel.',
      });
    }

    if (req.user && req.user.creditsLocked) {
      return res.status(403).json({
        error: 'credits_locked',
        message: 'Your account credits have been locked by the administrator. Please contact support.',
      });
    }

    /* Check user video generation limits */
    const maxVideos = typeof req.user.maxVideos === 'number' ? req.user.maxVideos : 15;
    const videosGenerated = typeof req.user.videosGenerated === 'number' ? req.user.videosGenerated : 0;
    if (maxVideos > 0 && videosGenerated >= maxVideos) {
      return res.status(403).json({
        error: 'video_limit_reached',
        message: `You have reached your allocated video limit (${videosGenerated}/${maxVideos} videos generated). Please contact the administrator to increase your video quota.`,
      });
    }

    /* Credits are permanent. No daily video reset. */
    const dailyVideos = Number(req.user.dailyVideosUsed || 0);

    const body = req.body || {};
    const rawImages = Array.isArray(body.images) && body.images.length > 0
      ? body.images.filter(Boolean)
      : (body.image || body.cloth || body.model ? [body.image || body.cloth || body.model] : []);

    if (rawImages.length === 0) {
      return res.status(400).json({
        error: 'image_required',
        message: 'Please provide at least one garment or model image to generate a fashion video.',
      });
    }

    const primaryImage = rawImages[0];

    /* Duration: 5 sec = 6 credits max; 10 sec = 12 credits max — strictly fixed regardless of image count */
    const duration = Number(body.duration) === 10 ? 10 : 5;
    creditsNeeded = duration === 10 ? 12 : 6;
    const aspectRatio = String(body.aspect_ratio || body.aspectRatio || '9:16');

    const userCredits = req.user ? (typeof req.user.credits === 'number' ? req.user.credits : 10) : 10;
    if (userCredits < creditsNeeded) {
      return res.status(402).json({
        error: 'insufficient_credits',
        message: `You have ${userCredits} credit${userCredits === 1 ? '' : 's'} remaining, but ${creditsNeeded} credits are required for a ${duration}-second 1080p fashion video. Please upgrade your plan.`,
      });
    }

    let imageUri;
    try {
      imageUri = await toDataUri(primaryImage);
    } catch (imgErr) {
      return res.status(400).json({
        error: 'image_error',
        message: `Could not load base image for video: ${imgErr.message}`,
      });
    }

    /* Structured prompt with logo & brand preservation */
    let prompt = String(body.prompt || '').trim();
    if (!prompt.toLowerCase().includes('shiv-naresh')) {
      prompt = `SHIV-NARESH athletic sportswear presentation: ${prompt || 'fashion runway video with dynamic athletic movements'}`.trim();
    }
    if (rawImages.length > 1) {
      prompt = `${prompt}, highlighting all ${rawImages.length} apparel angles and sportswear features seamlessly in high-definition runway motion`;
    }
    prompt = `${prompt}, maintaining sharp sportswear details, clear athlete motion, exact fabric color tones, and preserving the SHIV-NARESH name and branding`;

    const response = await fetch(`${FASHN}/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${state.apiKey}`,
      },
      body: JSON.stringify({
        model_name: 'image-to-video',
        inputs: {
          image: imageUri,
          ...(prompt ? { prompt } : {}),
          duration,
          resolution: '1080p',
          aspect_ratio: aspectRatio,
        },
      }),
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      let msg = data.message || data.detail || `Video render service rejected the request (${response.status})`;
      if (
        typeof msg === 'string' &&
        (msg.toLowerCase().includes('rendering is off') ||
          msg.toLowerCase().includes('no render key') ||
          response.status === 401 ||
          response.status === 403)
      ) {
        msg = `Fashn.ai rejected the API key (${response.status}). Please re-save your API key in the Admin panel.`;
      }
      await recordSystemProblem({
        module: 'video-generation',
        severity: 'error',
        userEmail: req.user?.email || 'guest',
        userId: req.user?._id,
        title: `Video Generation Rejected (HTTP ${response.status})`,
        message: msg,
        details: { duration, aspectRatio, responseData: data },
      });
      try {
        const genList = await readGenerations();
        genList.unshift({
          id: crypto.randomUUID(),
          userId: req.user?._id || 'guest',
          userEmail: req.user?.email || 'guest',
          userName: req.user?.name || '',
          type: 'video',
          mode: 'runway-video',
          resolution: 'HD',
          creditsUsed: 0,
          status: 'failed',
          error: msg,
          prompt: prompt || '',
          createdAt: Date.now(),
        });
        await writeGenerations(genList);
      } catch { }

      return res.status(response.status).json({
        error: data.error || 'render_error',
        message: msg,
      });
    }

    let remainingCredits = userCredits;
    const newVideosGenerated = videosGenerated + 1;
    const nextDailyVideos = dailyVideos + 1;
    creditsDeducted = false;

    if (req.user && req.user._id) {
      remainingCredits = Math.max(0, userCredits - creditsNeeded);
      await auth.patchUser(req.user._id, {
        credits: remainingCredits,
        videosGenerated: newVideosGenerated,
        dailyVideosUsed: nextDailyVideos,
      });
      req.user.credits = remainingCredits;
      req.user.videosGenerated = newVideosGenerated;
      req.user.dailyVideosUsed = nextDailyVideos;
      creditsDeducted = true;
    }

    if (data.id) {
      lockUser(req, data.id);
      ephemeralSet('jobKey', data.id, { requestKey: `video-${data.id}`, userKey: getUserLockKey(req), userId: req.user?._id, creditsUsed: creditsNeeded, createdAt: Date.now() }, jobKeyMap);
      try {
        const genList = await readGenerations();
        genList.unshift({
          id: data.id,
          userId: req.user?._id || 'guest',
          userEmail: req.user?.email || '',
          userName: req.user?.name || '',
          type: 'video',
          mode: 'runway-video',
          resolution: 'HD',
          creditsUsed: creditsNeeded,
          status: 'processing',
          error: null,
          prompt: prompt || '',
          model: imageUri || primaryImage || '',
          images: rawImages.slice(0, 10),
          outputUrl: null,
          createdAt: Date.now(),
        });
        await writeGenerations(genList);
      } catch (genErr) {
        console.warn('[video] Non-fatal genList write warning:', genErr.message);
      }
    }

    res.json({
      ok: true,
      id: data.id,
      duration,
      aspect_ratio: aspectRatio,
      credits: remainingCredits,
      creditsUsed: creditsNeeded,
      videosGenerated: newVideosGenerated,
      maxVideos,
      status: 'starting',
    });
  } catch (error) {
    // If credits were deducted before an unexpected error occurred, automatically refund them!
    if (creditsDeducted && req.user?._id) {
      try {
        const currentU = await auth.findUserById(req.user._id);
        if (currentU) {
          const restored = (Number(currentU.credits) || 0) + creditsNeeded;
          await auth.patchUser(req.user._id, { credits: restored });
          console.log(`[billing] Automatically refunded ${creditsNeeded} credits to user ${req.user._id} due to unexpected video error.`);
        }
      } catch (refundErr) {
        console.error('[billing] Failed to restore credits after error:', refundErr.message);
      }
    }
    try {
      const genList = await readGenerations();
      genList.unshift({
        id: crypto.randomUUID(),
        userId: req.user?._id || 'guest',
        userEmail: req.user?.email || 'guest',
        userName: req.user?.name || '',
        type: req.body?.mode === 'swap' ? 'model-swap' : 'tryon',
        mode: req.body?.mode || 'tryon',
        resolution: String(req.body?.resolution || '1k').toUpperCase(),
        creditsUsed: 0,
        status: 'failed',
        error: String(error.message || error),
        prompt: req.body?.prompt || '',
        createdAt: Date.now(),
      });
      await writeGenerations(genList);
    } catch { }
    await recordSystemProblem({
      module: 'video-generation',
      severity: 'error',
      userEmail: req.user?.email || 'guest',
      userId: req.user?._id,
      title: 'Video Generation Exception',
      message: error.message,
      stack: error.stack,
    });
    res.status(500).json({ error: 'video_generate_failed', message: String(error.message || error) });
  }
});

/* -------------------------------------------------------- collections */
/* collections belong to the signed-in account */
const ownerOf = (req) => (req.user ? req.user._id : null);

app.get('/api/collections', auth.requireUser, async (req, res) => {
  const owner = ownerOf(req);
  const items = (await readCollections()).filter((c) => c.owner === owner);
  res.json({ items });
});

app.post('/api/collections', auth.requireUser, async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 60);
  if (!name) return res.status(400).json({ error: 'name_required', message: 'Give the collection a name.' });
  const items = await readCollections();
  const collection = {
    id: crypto.randomBytes(4).toString('hex'),
    name,
    owner: ownerOf(req),
    createdAt: Date.now(),
    items: [],
  };
  items.push(collection);
  await writeCollections(items);
  res.json(collection);
});

app.post('/api/collections/:id/items', auth.requireUser, async (req, res) => {
  const items = await readCollections();
  const collection = items.find((c) => c.id === req.params.id && c.owner === ownerOf(req));
  if (!collection) return res.status(404).json({ error: 'not_found', message: 'Collection not found.' });
  const { url, label = '' } = req.body || {};
  if (!url) return res.status(400).json({ error: 'url_required', message: 'Nothing to save.' });
  collection.items.unshift({ url, label, at: Date.now() });
  await writeCollections(items);
  res.json(collection);
});

/* ---------------------------------------------------- cronjob for daily reset & monthly expiry */
async function runDailyAndExpiryMaintenance() {
  try {
    const rawUsers = await auth.getAllUsers();
    const now = Date.now();
    for (const u of rawUsers) {
      const updates = {};
      // 1. Reset daily limits if new calendar day
      if (u.lastDailyReset) {
        const last = new Date(u.lastDailyReset);
        const today = new Date();
        const isSame =
          last.getFullYear() === today.getFullYear() &&
          last.getMonth() === today.getMonth() &&
          last.getDate() === today.getDate();
        if (!isSame && ((u.dailyModelsUsed || 0) > 0 || (u.dailyVideosUsed || 0) > 0)) {
          updates.dailyModelsUsed = 0;
          updates.dailyVideosUsed = 0;
          updates.lastDailyReset = now;
        }
      }
      // 2. Monthly plan expiry check
      if (u.planExpiresAt && now > u.planExpiresAt && u.tier && u.tier !== 'free') {
        updates.tier = 'free';
      }
      if (Object.keys(updates).length > 0) {
        await auth.patchUser(u._id, updates);
      }
    }
  } catch (err) {
    console.warn('[maintenance-cron] Cycle notice:', err.message);
  }
}

if (process.env.NODE_ENV !== 'test') {
  setInterval(runDailyAndExpiryMaintenance, 30 * 60 * 1000);
  setTimeout(runDailyAndExpiryMaintenance, 5000);
}

/* production build, if present */
const dist = path.join(ROOT, 'dist');
const indexPath = path.join(dist, 'index.html');

// dist/index.html missing = build step didn't run; log and serve boot page (do NOT block event loop with execSync build)
// shortcut: no auto-rebuild; ensure Render build command is `npm install && npm run build`
if (!fsSync.existsSync(indexPath)) {
  console.warn('[boot] dist/index.html not found — serving fallback boot page. Ensure build command includes `npm run build`.');
}

app.use(express.static(PUBLIC_DIR, { maxAge: '7d' }));

app.use(express.static(dist, {
  maxAge: '1d',
  setHeaders: (res, filePath) => {
    // 1-year immutable caching on hashed assets eliminates repeat asset bandwidth
    if (filePath.includes(path.sep + 'assets' + path.sep) || filePath.includes('/assets/')) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
  }
}));
app.get(/^\/(?!api|uploads|generated|models|hosted|guidelines).*/, async (_req, res) => {
  if (fsSync.existsSync(indexPath)) {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    return res.sendFile(indexPath, (err) => {
      if (err && !res.headersSent) {
        res.status(200).send(renderBootHtml());
      }
    });
  }
  res.status(200).send(renderBootHtml());
});

function renderBootHtml() {
  return `<!DOCTYPE html>
<html>
  <head>
    <title>Shiv Naresh AI Studio - Initializing</title>
    <meta http-equiv="refresh" content="5">
    <style>
      body { font-family: system-ui, sans-serif; background: #0b0f17; color: white; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; text-align: center; }
      .card { background: #151d2c; padding: 2.5rem; border-radius: 1rem; border: 1px solid #233149; max-width: 480px; }
      .spinner { width: 40px; height: 40px; border: 3px solid rgba(255,255,255,0.1); border-top-color: #ef4444; border-radius: 50%; animation: spin 1s linear infinite; margin: 0 auto 1.5rem; }
      @keyframes spin { to { transform: rotate(360deg); } }
      h2 { margin: 0 0 0.5rem; color: #fff; font-size: 1.25rem; }
      p { margin: 0; color: #94a3b8; font-size: 0.9rem; line-height: 1.5; }
    </style>
  </head>
  <body>
    <div class="card">
      <div class="spinner"></div>
      <h2>Shiv Naresh AI Studio Initializing</h2>
      <p>Compiling assets. Page will refresh automatically in 5 seconds…</p>
    </div>
  </body>
</html>`;
}

/* Express Global Error Handler — catches all unhandled controller errors and records to system logs */
app.use((err, req, res, _next) => {
  if (/dist\/index\.html|ENOENT.*index\.html/i.test(err.message || '')) {
    // Ignore harmless static asset startup checks
    return;
  }
  // Client 400 Bad Requests & malformed payloads are client input issues, not server errors
  if (err.status === 400 || err.statusCode === 400 || err instanceof SyntaxError) {
    if (!res.headersSent) {
      return res.status(400).json({ error: 'bad_request', message: err.message || 'Bad Request' });
    }
    return;
  }
  console.error('[EXPRESS ROUTE ERROR]', err);
  recordSystemProblem({
    module: 'express-route',
    severity: 'error',
    userEmail: req.user?.email || 'guest',
    userId: req.user?._id,
    title: `Error on ${req.method} ${req.originalUrl}: ${err.message || 'Route failure'}`,
    message: String(err.message || err),
    stack: String(err.stack || ''),
  }).catch(() => { });
  if (!res.headersSent) {
    res.status(500).json({ error: 'internal_server_error', message: err.message || 'An unexpected error occurred.' });
  }
});

/* Local-PC-only Gemini Watermark Remover CLI (`gwr` from E:\clean_zip.ps1).
   Refuses non-loopback cloud requests so Render/Vercel never carry heavy image load. */
let cachedGwrCmd = undefined;
async function resolveLocalGwrCommand() {
  if (cachedGwrCmd !== undefined) return cachedGwrCmd;
  const candidates = process.platform === 'win32'
    ? [
        path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@pilio', 'gemini-watermark-remover', 'bin', 'gwr.mjs'),
        'gwr.cmd',
      ]
    : ['gwr'];
  for (const cand of candidates) {
    try {
      if (cand.endsWith('.mjs')) {
        if (fsSync.existsSync(cand)) {
          cachedGwrCmd = { bin: process.execPath, prefixArgs: [cand] };
          return cachedGwrCmd;
        }
      } else {
        await execFileAsync(cand, ['--help'], { timeout: 3000 });
        cachedGwrCmd = { bin: cand, prefixArgs: [] };
        return cachedGwrCmd;
      }
    } catch { }
  }
  cachedGwrCmd = null;
  return null;
}

function isLocalPcRequest(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').trim();
  if (fwd) return false; // behind cloud proxy (Render/Vercel) -> never execute local CLI
  const addr = String(req.socket?.remoteAddress || '').toLowerCase();
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

app.get('/api/bulk/gwr-status', async (req, res) => {
  if (!isLocalPcRequest(req)) {
    return res.json({ ok: true, available: false, reason: 'cloud_uses_browser' });
  }
  const cmd = await resolveLocalGwrCommand();
  res.json({ ok: true, available: Boolean(cmd), engine: cmd ? 'gwr-local' : 'browser' });
});

app.post('/api/bulk/remove-watermark', async (req, res) => {
  if (!isLocalPcRequest(req)) {
    return res.status(503).json({ error: 'local_only', message: 'Use browser processing on cloud deployments.' });
  }
  const cmd = await resolveLocalGwrCommand();
  if (!cmd) {
    return res.status(503).json({ error: 'gwr_unavailable', message: 'Local gwr CLI not found.' });
  }
  const { dataUrl, name = 'image.png' } = req.body || {};
  const match = /^data:(image\/(png|jpeg|jpg|webp));base64,(.+)$/i.exec(String(dataUrl || ''));
  if (!match) {
    return res.status(400).json({ error: 'invalid_image', message: 'Expected PNG, JPEG, or WebP data URL.' });
  }
  const ext = match[2].toLowerCase() === 'jpeg' ? 'jpg' : match[2].toLowerCase();
  const buf = Buffer.from(match[3], 'base64');
  if (buf.length > 15 * 1024 * 1024) {
    return res.status(413).json({ error: 'image_too_large', message: 'Image exceeds 15 MB limit.' });
  }
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pj_gwr_'));
  const inFile = path.join(tmpDir, `in.${ext}`);
  const outFile = path.join(tmpDir, 'out.png');
  try {
    await fs.writeFile(inFile, buf);
    await execFileAsync(cmd.bin, [...cmd.prefixArgs, 'remove', inFile, '--output', outFile, '--overwrite'], { timeout: 60000 });
    const outBuf = fsSync.existsSync(outFile) ? await fs.readFile(outFile) : buf;
    res.json({ ok: true, engine: 'gwr-local', name, dataUrl: `data:image/png;base64,${outBuf.toString('base64')}` });
  } catch (err) {
    console.error('[bulk/gwr] failed:', err?.message);
    res.status(500).json({ error: 'gwr_failed', message: 'Local watermark removal failed.' });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => { });
  }
});

/* Stalled Generation Watchdog: Detects orphaned/interrupted generations and restores credits */
async function recoverStaleGenerations() {
  try {
    const db = await getMongoDb().catch(() => null);
    if (!db) return;
    const staleThreshold = Date.now() - 10 * 60 * 1000; // 10 minutes
    const staleGens = await db.collection('generations').find({
      status: 'processing',
      createdAt: { $lt: staleThreshold },
    }, { projection: { dataUrl: 0 } }).limit(200).toArray();

    for (const g of staleGens) {
      console.log(`[watchdog] Auto-recovering stalled generation ${g.id}`);
      await db.collection('generations').updateOne(
        { id: g.id },
        {
          $set: {
            status: 'failed',
            error: 'Render timed out or server restarted while processing. Credits automatically restored.',
            completedAt: Date.now(),
          },
        }
      );
      if (g.userId && (Number(g.creditsUsed) || 0) > 0) {
        try {
          const u = await auth.findUserById(g.userId);
          if (u) {
            const restored = (Number(u.credits) || 0) + Number(g.creditsUsed);
            await auth.patchUser(g.userId, {
              credits: restored,
              modelsGenerated: Math.max(0, (Number(u.modelsGenerated) || 1) - 1),
            });
            console.log(`[watchdog] Restored ${g.creditsUsed} credits to user ${g.userId}`);
          }
        } catch {}
      }
      await recordSystemProblem({
        module: 'image-generation',
        severity: 'warning',
        userEmail: g.userEmail || 'user',
        userId: g.userId || null,
        title: 'Stalled Generation Automatically Recovered',
        message: `Generation job ${g.id} was stalled in processing state. System marked it as failed and restored user credits.`,
        details: { jobId: g.id, model: g.model, mode: g.mode, createdAt: g.createdAt },
      });
    }
  } catch (err) {
    console.warn('[watchdog] Error checking stale generations:', err.message);
  }
}

/* ------------------------------------------- Admin Storage 2 (Backblaze B2) Status & Manual Sync */
app.get('/api/admin/b2/status', requireAdmin, async (_req, res) => {
  try {
    const cfg = getB2Config();
    const db = await getMongoDb().catch(() => null);
    let readyTotal = 0;
    let readyOnB2 = 0;
    let modelsTotal = 0;
    let modelsOnB2 = 0;
    if (db) {
      readyTotal = await db.collection('generations').countDocuments({ folder: 'ready', deleted: { $ne: true }, isDeleted: { $ne: true } }).catch(() => 0);
      readyOnB2 = await db.collection('generations').countDocuments({ folder: 'ready', deleted: { $ne: true }, isDeleted: { $ne: true }, b2Url: { $regex: '^https?://' } }).catch(() => 0);
      modelsTotal = await db.collection('studio_models').countDocuments({ deleted: { $ne: true } }).catch(() => 0);
      modelsOnB2 = await db.collection('studio_models').countDocuments({ deleted: { $ne: true }, b2Url: { $regex: '^https?://' } }).catch(() => 0);
    }
    res.json({
      configured: cfg.configured,
      bucketName: cfg.bucketName || '',
      publicBaseUrl: cfg.publicBaseUrl || '',
      missing: cfg.missing,
      syncRunning: b2SyncRunning,
      lastSync: lastB2SyncSummary,
      readyTotal,
      readyOnB2,
      modelsTotal,
      modelsOnB2,
    });
  } catch (err) {
    res.status(500).json({ error: 'b2_status_failed', message: err.message });
  }
});

app.post('/api/admin/b2/sync', requireAdmin, async (_req, res) => {
  if (!isB2Configured()) {
    return res.status(400).json({ error: 'b2_not_configured', message: 'Set B2_BUCKET_NAME, B2_KEY_ID, B2_APP_KEY, and B2_PUBLIC_BASE_URL on Render.' });
  }
  if (b2SyncRunning) {
    return res.json({ ok: true, started: false, alreadyRunning: true, lastSync: lastB2SyncSummary });
  }
  void syncAllReadyAndModelsToB2();
  res.json({ ok: true, started: true, message: 'Background sync started for Ready to Use images and Models.' });
});

/* ------------------------------------------- Real-Time Website-Only Live Help (Co-Browse) */
registerLiveHelpRoutes(app, { auth, requireAdmin, readState });

// Start HTTP server in persistent environments (Local / Docker / Render). In serverless (Vercel) or tests, export app directly.
if (!process.env.VERCEL && !process.env.AWS_LAMBDA_FUNCTION_NAME && process.env.NODE_ENV !== 'test') {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[shivnaresh] api listening on 0.0.0.0:${PORT}`);

    // Run watchdog immediately on startup, then every 5 minutes
    void recoverStaleGenerations();
    setInterval(recoverStaleGenerations, 5 * 60_000);

    // Automatically mirror existing Ready to Use images & Models to Storage 2 (B2) once server settles
    if (isB2Configured()) {
      setTimeout(() => { void syncAllReadyAndModelsToB2(); }, 12_000);
    }

    // Automated Self Keep-Alive: Pings server public URL every 10 minutes to prevent Render idle spin-down
    const KEEP_ALIVE_URL = process.env.KEEP_ALIVE_URL || process.env.RENDER_EXTERNAL_URL || process.env.VITE_API_URL || 'https://shivnaresh-9o5q.onrender.com';
    if (KEEP_ALIVE_URL && !KEEP_ALIVE_URL.includes('localhost') && !KEEP_ALIVE_URL.includes('127.0.0.1')) {
      const PING_INTERVAL = 10 * 60 * 1000; // 10 minutes (Render sleeps after 15 minutes of inactivity)
      setInterval(async () => {
        try {
          const pingTarget = `${KEEP_ALIVE_URL.replace(/\/+$/, '')}/api/health`;
          const resp = await fetch(pingTarget, {
            method: 'GET',
            headers: { 'User-Agent': 'ShivNaresh-KeepAlive-Worker/1.0' },
          });
          console.log(`[KeepAlive] Pinged ${pingTarget} -> HTTP ${resp.status}`);
        } catch (err) {
          console.warn('[KeepAlive] Self-ping notice (will retry):', err.message);
        }
      }, PING_INTERVAL);
    }
  });
}

export default app;
