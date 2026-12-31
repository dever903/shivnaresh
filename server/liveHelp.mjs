import crypto from 'node:crypto';

const MAX_SESSIONS = 25;
const SESSION_IDLE_MS = 30 * 60 * 1000;
const TICKET_TTL_MS = 60 * 1000;
const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
const MAX_HEAD_BYTES = 256 * 1024;

// shortcut: in-memory relay for single Render instance; move to Redis pub/sub if scaling horizontally
const sessions = new Map();
const adminTickets = new Map();

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function makeCode() {
  for (let i = 0; i < 20; i++) {
    const code = String(crypto.randomInt(100000, 999999));
    if (!sessions.has(code)) return code;
  }
  return String(Date.now()).slice(-6);
}

export function sanitizeSnapshotHtml(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.slice(0, MAX_SNAPSHOT_BYTES);
  // Strip executable elements, inline handlers, javascript: URLs, and nested active frames
  s = s.replace(/<script\b[\s\S]*?<\/script>/gi, '');
  s = s.replace(/<(?:iframe|object|embed|applet|base|meta)\b[^>]*?(?:\/?>|>[\s\S]*?<\/(?:iframe|object|embed|applet)>)/gi, '');
  s = s.replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  s = s.replace(/\s+srcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  s = s.replace(/(href|src|action|formaction)\s*=\s*(['"])\s*javascript:[\s\S]*?\2/gi, '$1=$2#$2');
  // Defense-in-depth: mask password input values regardless of attribute order
  s = s.replace(/<input\b([^>]*\btype\s*=\s*["']?password["']?[^>]*)>/gi, (m) =>
    m.replace(/(\bvalue\s*=\s*["'])[^"']*(["'])/i, '$1••••••$2')
  );
  return s;
}

function sanitizeSummary(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const cleanArr = (arr, maxLen = 6, maxChars = 40) =>
    Array.isArray(arr)
      ? arr.slice(0, maxLen).map((v) => String(v || '').trim().slice(0, maxChars)).filter(Boolean)
      : [];
  return {
    activeTabs: cleanArr(raw.activeTabs, 8, 40),
    alerts: cleanArr(raw.alerts, 4, 120),
    modalTitle: String(raw.modalTitle || '').trim().slice(0, 80),
    totalImgs: Math.max(0, Math.min(50000, Number(raw.totalImgs) || 0)),
    brokenImgs: Math.max(0, Math.min(50000, Number(raw.brokenImgs) || 0)),
    canvasCount: Math.max(0, Math.min(500, Number(raw.canvasCount) || 0)),
    truncated: Boolean(raw.truncated),
  };
}

function writeSse(res, event, data) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    return true;
  } catch {
    return false;
  }
}

function broadcast(set, event, data) {
  for (const res of [...set]) {
    if (!writeSse(res, event, data)) set.delete(res);
  }
}

function closeSession(code, reason = 'ended') {
  const sess = sessions.get(code);
  if (!sess) return false;
  sessions.delete(code);
  broadcast(sess.userStreams, 'session_end', { code, reason });
  broadcast(sess.adminStreams, 'session_end', { code, reason });
  for (const res of [...sess.userStreams, ...sess.adminStreams]) {
    try { res.end(); } catch { }
  }
  sess.userStreams.clear();
  sess.adminStreams.clear();
  return true;
}

function clampPct(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n * 100) / 100));
}

function getEffectiveLiveHelpAllowed(req, state) {
  const globalVal = state?.featureControls?.features?.liveHelp;
  const userVal = req.user?.featureControls?.features?.liveHelp;
  if (typeof userVal === 'boolean') return userVal;
  if (typeof globalVal === 'boolean') return globalVal;
  return true;
}

const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [code, sess] of sessions.entries()) {
    if (now - sess.lastSeen > SESSION_IDLE_MS) closeSession(code, 'idle_timeout');
  }
  for (const [ticket, info] of adminTickets.entries()) {
    if (now > info.exp) adminTickets.delete(ticket);
  }
}, 60_000);
if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

export function registerLiveHelpRoutes(app, { auth, requireAdmin, readState }) {
  app.post('/api/live-help/start', auth.requireUser, async (req, res) => {
    try {
      const state = await readState().catch(() => ({}));
      if (!getEffectiveLiveHelpAllowed(req, state)) {
        return res.status(403).json({ error: 'feature_disabled', message: 'Live Help is disabled by admin.' });
      }
      const userId = String(req.user._id || req.user.id || '');
      // Reuse existing live session for the same user instead of leaking duplicate slots
      for (const sess of sessions.values()) {
        if (sess.userId === userId) {
          sess.lastSeen = Date.now();
          sess.path = String(req.body?.path || sess.path || '/design').slice(0, 200);
          return res.json({
            ok: true,
            code: sess.code,
            userToken: sess.userToken,
            allowAdminClick: sess.allowAdminClick,
            reused: true,
          });
        }
      }
      if (sessions.size >= MAX_SESSIONS) {
        return res.status(429).json({ error: 'too_many_sessions', message: 'Live Help is busy. Try again shortly.' });
      }
      const code = makeCode();
      const userToken = crypto.randomBytes(24).toString('hex');
      const now = Date.now();
      const sess = {
        code,
        userToken,
        userId,
        userName: String(req.user.name || req.user.email || 'User').slice(0, 80),
        userEmail: String(req.user.email || '').toLowerCase().trim().slice(0, 120),
        path: String(req.body?.path || '/design').slice(0, 200),
        viewport: { w: 1280, h: 720 },
        scrollY: 0,
        scrollX: 0,
        scrollH: 1,
        userCursor: null,
        snapshotHtml: '',
        snapshotHead: '',
        snapshotHeadHash: '',
        snapshotBodyHash: '',
        snapshotSummary: null,
        snapshotAt: 0,
        allowAdminClick: false,
        connectedAt: now,
        lastSeen: now,
        userStreams: new Set(),
        adminStreams: new Set(),
      };
      sessions.set(code, sess);
      return res.json({ ok: true, code, userToken, allowAdminClick: false });
    } catch (err) {
      return res.status(500).json({ error: 'live_help_start_failed', message: err.message });
    }
  });

  app.post('/api/live-help/consent', (req, res) => {
    const code = String(req.body?.code || '').trim();
    const token = String(req.body?.userToken || req.headers['x-live-token'] || '');
    const sess = sessions.get(code);
    if (!sess || !safeEqual(sess.userToken, token)) return res.status(401).json({ error: 'unauthorized' });
    sess.allowAdminClick = Boolean(req.body?.allowAdminClick);
    sess.lastSeen = Date.now();
    broadcast(sess.adminStreams, 'consent', { allowAdminClick: sess.allowAdminClick });
    return res.json({ ok: true, allowAdminClick: sess.allowAdminClick });
  });

  app.post('/api/live-help/event', (req, res) => {
    const code = String(req.body?.code || '').trim();
    const token = String(req.body?.userToken || req.headers['x-live-token'] || '');
    const sess = sessions.get(code);
    if (!sess || !safeEqual(sess.userToken, token)) return res.status(401).json({ error: 'unauthorized' });
    sess.lastSeen = Date.now();
    const type = String(req.body?.type || '');

    if (type === 'cursor') {
      sess.userCursor = { xPct: clampPct(req.body?.xPct), yPct: clampPct(req.body?.yPct), at: Date.now() };
      broadcast(sess.adminStreams, 'user_cursor', sess.userCursor);
    } else if (type === 'click_result') {
      broadcast(sess.adminStreams, 'admin_click_result', {
        ok: Boolean(req.body?.ok),
        reason: String(req.body?.reason || '').slice(0, 80),
        label: String(req.body?.label || '').slice(0, 80),
        tag: String(req.body?.tag || '').slice(0, 20),
        inputType: String(req.body?.inputType || '').slice(0, 20),
        value: String(req.body?.value || '').slice(0, 300),
        options: Array.isArray(req.body?.options)
          ? req.body.options.slice(0, 40).map((o) => ({
              value: String(o?.value ?? '').slice(0, 120),
              label: String(o?.label ?? '').slice(0, 80),
            }))
          : undefined,
        xPct: clampPct(req.body?.xPct),
        yPct: clampPct(req.body?.yPct),
        at: Date.now(),
      });
    } else if (type === 'click') {
      const payload = {
        xPct: clampPct(req.body?.xPct),
        yPct: clampPct(req.body?.yPct),
        label: String(req.body?.label || '').slice(0, 60),
        at: Date.now(),
      };
      broadcast(sess.adminStreams, 'user_click', payload);
    } else if (type === 'scroll') {
      sess.scrollY = Math.max(0, Number(req.body?.scrollY) || 0);
      sess.scrollX = Math.max(0, Number(req.body?.scrollX) || 0);
      sess.scrollH = Math.max(1, Number(req.body?.scrollH) || 1);
      broadcast(sess.adminStreams, 'user_scroll', { scrollY: sess.scrollY, scrollX: sess.scrollX, scrollH: sess.scrollH });
    } else if (type === 'snapshot') {
      sess.path = String(req.body?.path || sess.path || '/').slice(0, 200);
      sess.viewport = {
        w: Math.max(240, Math.min(3840, Number(req.body?.viewport?.w) || 1280)),
        h: Math.max(240, Math.min(2400, Number(req.body?.viewport?.h) || 720)),
      };
      sess.scrollY = Math.max(0, Number(req.body?.scrollY) || 0);
      sess.scrollX = Math.max(0, Number(req.body?.scrollX) || 0);
      sess.scrollH = Math.max(1, Number(req.body?.scrollH) || 1);

      const summary = sanitizeSummary(req.body?.summary);
      if (summary) sess.snapshotSummary = summary;

      const rawHead = typeof req.body?.headHtml === 'string' ? req.body.headHtml.slice(0, MAX_HEAD_BYTES) : '';
      const headHash = String(req.body?.headHash || '').slice(0, 32);
      const bodyHash = String(req.body?.bodyHash || '').slice(0, 32);
      const rawHtml = typeof req.body?.html === 'string' ? req.body.html : '';

      if (rawHead) {
        sess.snapshotHead = sanitizeSnapshotHtml(rawHead);
        sess.snapshotHeadHash = headHash || sess.snapshotHeadHash;
      }

      let changed = false;
      if (rawHtml) {
        if (!bodyHash || bodyHash !== sess.snapshotBodyHash || !sess.snapshotHtml) {
          const cleanHtml = sanitizeSnapshotHtml(rawHtml);
          if (cleanHtml) {
            sess.snapshotHtml = cleanHtml;
            sess.snapshotBodyHash = bodyHash;
            sess.snapshotAt = Date.now();
            changed = true;
          }
        }
      }

      if (sess.adminStreams.size > 0 && (changed || rawHead || req.body?.force)) {
        broadcast(sess.adminStreams, 'snapshot', {
          path: sess.path,
          viewport: sess.viewport,
          scrollY: sess.scrollY,
          scrollX: sess.scrollX,
          scrollH: sess.scrollH,
          headHtml: sess.snapshotHead,
          html: sess.snapshotHtml,
          summary: sess.snapshotSummary,
          at: sess.snapshotAt,
        });
      }
    }
    return res.json({ ok: true });
  });

  app.post('/api/live-help/stop', (req, res) => {
    const code = String(req.body?.code || '').trim();
    const token = String(req.body?.userToken || req.headers['x-live-token'] || '');
    const sess = sessions.get(code);
    if (!sess) return res.json({ ok: true, alreadyEnded: true });
    if (!safeEqual(sess.userToken, token)) return res.status(401).json({ error: 'unauthorized' });
    closeSession(code, 'user_stopped');
    return res.json({ ok: true });
  });

  app.get('/api/live-help/stream', (req, res) => {
    const code = String(req.query?.code || '').trim();
    const token = String(req.query?.token || '');
    const sess = sessions.get(code);
    if (!sess || !safeEqual(sess.userToken, token)) return res.status(401).json({ error: 'unauthorized' });

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    sess.userStreams.add(res);
    sess.lastSeen = Date.now();
    writeSse(res, 'connected', { code, adminConnected: sess.adminStreams.size > 0, allowAdminClick: sess.allowAdminClick });
    const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { } }, 20_000);
    req.on('close', () => {
      clearInterval(ping);
      sess.userStreams.delete(res);
    });
  });

  /* --------------------------- Admin Live Help Endpoints (requireAdmin) */
  app.get('/api/admin/live-help/sessions', requireAdmin, (_req, res) => {
    const items = [];
    for (const sess of sessions.values()) {
      items.push({
        code: sess.code,
        userId: sess.userId,
        userName: sess.userName,
        userEmail: sess.userEmail,
        path: sess.path,
        viewport: sess.viewport,
        allowAdminClick: sess.allowAdminClick,
        adminCount: sess.adminStreams.size,
        connectedAt: sess.connectedAt,
        lastSeen: sess.lastSeen,
      });
    }
    items.sort((a, b) => b.lastSeen - a.lastSeen);
    return res.json({ ok: true, items });
  });

  // Short-lived single-use SSE ticket so Admin JWT never appears in URL query strings/logs
  app.post('/api/admin/live-help/ticket', requireAdmin, (req, res) => {
    const code = String(req.body?.code || '').trim();
    if (!sessions.has(code)) return res.status(404).json({ error: 'session_not_found' });
    const ticket = crypto.randomBytes(24).toString('hex');
    adminTickets.set(ticket, { code, exp: Date.now() + TICKET_TTL_MS });
    return res.json({ ok: true, ticket, code });
  });

  app.get('/api/admin/live-help/stream', (req, res) => {
    const code = String(req.query?.code || '').trim();
    const ticket = String(req.query?.ticket || '');
    const info = adminTickets.get(ticket);
    if (!info || Date.now() > info.exp || info.code !== code) {
      return res.status(401).json({ error: 'invalid_ticket' });
    }
    adminTickets.delete(ticket); // single-use
    const sess = sessions.get(code);
    if (!sess) return res.status(404).json({ error: 'session_not_found' });

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    sess.adminStreams.add(res);
    writeSse(res, 'init', {
      code: sess.code,
      userName: sess.userName,
      userEmail: sess.userEmail,
      path: sess.path,
      viewport: sess.viewport,
      scrollY: sess.scrollY,
      scrollX: sess.scrollX,
      scrollH: sess.scrollH,
      allowAdminClick: sess.allowAdminClick,
      userCursor: sess.userCursor,
      headHtml: sess.snapshotHead,
      html: sess.snapshotHtml,
      summary: sess.snapshotSummary,
      at: sess.snapshotAt,
    });
    broadcast(sess.userStreams, 'admin_presence', { connected: true });
    const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { } }, 20_000);
    req.on('close', () => {
      clearInterval(ping);
      sess.adminStreams.delete(res);
      if (sess.adminStreams.size === 0) broadcast(sess.userStreams, 'admin_presence', { connected: false });
    });
  });

  app.post('/api/admin/live-help/action', requireAdmin, (req, res) => {
    const code = String(req.body?.code || '').trim();
    const sess = sessions.get(code);
    if (!sess) return res.status(404).json({ error: 'session_not_found' });
    const type = String(req.body?.type || '');
    const at = Date.now();

    if (type === 'move') {
      broadcast(sess.userStreams, 'admin_pointer', {
        xPct: clampPct(req.body?.xPct),
        yPct: clampPct(req.body?.yPct),
        note: String(req.body?.note || '').slice(0, 80),
        at,
      });
    } else if (type === 'click') {
      broadcast(sess.userStreams, 'admin_click_ring', {
        xPct: clampPct(req.body?.xPct),
        yPct: clampPct(req.body?.yPct),
        note: String(req.body?.note || '').slice(0, 80),
        at,
      });
    } else if (type === 'remote_click') {
      if (!sess.allowAdminClick) {
        return res.status(403).json({ error: 'consent_required', message: 'User has not enabled Allow Admin Clicks.' });
      }
      broadcast(sess.userStreams, 'admin_remote_click', {
        xPct: clampPct(req.body?.xPct),
        yPct: clampPct(req.body?.yPct),
        at,
      });
    } else if (type === 'scroll') {
      if (!sess.allowAdminClick) {
        return res.status(403).json({ error: 'consent_required', message: 'User has not enabled Allow Admin Clicks.' });
      }
      broadcast(sess.userStreams, 'admin_scroll', {
        scrollPct: clampPct(req.body?.scrollPct),
        at,
      });
    } else if (type === 'wheel') {
      if (!sess.allowAdminClick) {
        return res.status(403).json({ error: 'consent_required', message: 'User has not enabled Allow Admin Clicks.' });
      }
      broadcast(sess.userStreams, 'admin_wheel', {
        xPct: clampPct(req.body?.xPct),
        yPct: clampPct(req.body?.yPct),
        deltaX: Math.max(-1200, Math.min(1200, Number(req.body?.deltaX) || 0)),
        deltaY: Math.max(-1200, Math.min(1200, Number(req.body?.deltaY) || 0)),
        at,
      });
    } else if (type === 'remote_input') {
      if (!sess.allowAdminClick) {
        return res.status(403).json({ error: 'consent_required', message: 'User has not enabled Allow Admin Clicks.' });
      }
      broadcast(sess.userStreams, 'admin_remote_input', {
        xPct: clampPct(req.body?.xPct),
        yPct: clampPct(req.body?.yPct),
        value: typeof req.body?.value === 'string' ? req.body.value.slice(0, 300) : undefined,
        key: req.body?.key === 'Enter' || req.body?.key === 'Escape' ? req.body.key : undefined,
        at,
      });
    } else if (type === 'note') {
      broadcast(sess.userStreams, 'admin_note', {
        note: String(req.body?.note || '').slice(0, 120),
        at,
      });
    } else if (type === 'request_snapshot') {
      broadcast(sess.userStreams, 'request_snapshot', { at });
    } else if (type === 'stop') {
      closeSession(code, 'admin_ended');
      return res.json({ ok: true, ended: true });
    } else {
      return res.status(400).json({ error: 'invalid_action' });
    }
    sess.lastSeen = at;
    return res.json({ ok: true });
  });
}
