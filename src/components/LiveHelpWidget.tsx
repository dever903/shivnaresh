import { useEffect, useRef, useState } from 'react';
import { Headset, MousePointerClick, X } from 'lucide-react';
import { API_BASE, api, getToken } from '../lib/api';

const MAX_BODY_CHARS = 1_600_000;
const MAX_BLOB_THUMBS = 30;
const MAX_CANVAS_THUMBS = 12;
const MAX_THUMB_CACHE = 80;
const CURSOR_INTERVAL_MS = 140;

const UNSAFE_REMOTE_RE =
  /password|sign\s*out|log\s*out|delete|permanent|remove\s+account|refund|billing|payment|checkout|upgrade|pay\b|stripe|razorpay|upi|secret|api[\s_-]*key|token/i;

function isUnsafeRemoteTarget(el: Element | null): boolean {
  if (!el) return true;
  let cur: Element | null = el;
  for (let i = 0; i < 4 && cur; i++) {
    if (cur.hasAttribute('data-no-remote-click') || cur.hasAttribute('data-live-help-ui')) return true;
    const tag = cur.tagName.toLowerCase();
    if (tag === 'input' && (cur as HTMLInputElement).type === 'password') return true;
    const meta = [
      cur.getAttribute('aria-label') || '',
      cur.getAttribute('title') || '',
      cur.getAttribute('name') || '',
      cur.getAttribute('href') || '',
      (cur.textContent || '').trim().slice(0, 80),
    ].join(' ');
    if (UNSAFE_REMOTE_RE.test(meta)) return true;
    if (tag === 'button' || tag === 'a' || tag === 'input' || tag === 'select' || tag === 'textarea') break;
    cur = cur.parentElement;
  }
  return false;
}

function resolveClickable(el: Element | null): HTMLElement | null {
  if (!el) return null;
  const match = el.closest('button, a, [role="button"], [role="switch"], [role="tab"], input, select, textarea, label');
  return (match || el) as HTMLElement;
}

function absolutizeUrl(raw: string): string {
  if (!raw || raw.startsWith('data:') || raw.startsWith('blob:') || raw.startsWith('#') || /^https?:\/\//i.test(raw)) {
    return raw;
  }
  try {
    return new URL(raw, window.location.origin).toString();
  } catch {
    return raw;
  }
}

function fnv1a(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(36)}_${str.length.toString(36)}`;
}

// Single-slot coalescing sender: prevents HTTP request pile-up on slow networks
function createCoalescedSender(sendFn: (payload: Record<string, unknown>) => Promise<void>, minGapMs: number) {
  let inFlight = false;
  let lastSent = 0;
  let pending: Record<string, unknown> | null = null;
  let timer: number | null = null;
  let closed = false;

  const flush = () => {
    if (closed || inFlight || !pending) return;
    const wait = minGapMs - (Date.now() - lastSent);
    if (wait > 0) {
      if (timer == null) {
        timer = window.setTimeout(() => {
          timer = null;
          flush();
        }, wait);
      }
      return;
    }
    const next = pending;
    pending = null;
    inFlight = true;
    lastSent = Date.now();
    sendFn(next)
      .catch(() => {})
      .finally(() => {
        inFlight = false;
        if (pending && !closed) flush();
      });
  };

  return {
    push(payload: Record<string, unknown>) {
      if (closed) return;
      pending = payload;
      flush();
    },
    destroy() {
      closed = true;
      pending = null;
      if (timer != null) {
        window.clearTimeout(timer);
        timer = null;
      }
    },
  };
}

function isNearViewport(rect: DOMRect, pad = 260): boolean {
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom >= -pad &&
    rect.right >= -pad &&
    rect.top <= window.innerHeight + pad &&
    rect.left <= window.innerWidth + pad
  );
}

function downscaleToDataUrl(
  source: HTMLImageElement | HTMLCanvasElement,
  srcW: number,
  srcH: number,
  maxDim: number,
  quality: number
): string {
  try {
    const scale = Math.min(1, maxDim / Math.max(1, srcW, srcH));
    const tw = Math.max(1, Math.round(srcW * scale));
    const th = Math.max(1, Math.round(srcH * scale));
    const tmp = document.createElement('canvas');
    tmp.width = tw;
    tmp.height = th;
    const ctx = tmp.getContext('2d');
    if (!ctx) return '';
    ctx.drawImage(source, 0, 0, tw, th);
    return tmp.toDataURL('image/jpeg', quality);
  } catch {
    return ''; // tainted cross-origin canvas stays safe & silent
  }
}

function buildSnapshotHead(): { headHtml: string; headHash: string } {
  const parts: string[] = [];
  document.head.querySelectorAll('link[rel="stylesheet"]').forEach((lnk) => {
    const href = lnk.getAttribute('href');
    if (!href) return;
    // Strip crossorigin/integrity/media="print" so stylesheets load reliably inside sandbox="" opaque origin
    parts.push(`<link rel="stylesheet" href="${absolutizeUrl(href).replace(/"/g, '&quot;')}">`);
  });
  document.head.querySelectorAll('style').forEach((st) => {
    const txt = st.textContent || '';
    if (txt && txt.length < 30_000) parts.push(`<style>${txt}</style>`);
  });
  const headHtml = parts.join('');
  return { headHtml, headHash: fnv1a(headHtml) };
}

type SnapshotPayload = {
  html: string;
  bodyHash: string;
  headHtml: string;
  headHash: string;
  summary: {
    activeTabs: string[];
    alerts: string[];
    modalTitle: string;
    totalImgs: number;
    brokenImgs: number;
    canvasCount: number;
    truncated: boolean;
  };
};

function buildSafeDomSnapshot(thumbCache: Map<string, string>): SnapshotPayload | null {
  try {
    const { headHtml, headHash } = buildSnapshotHead();
    const clone = document.body.cloneNode(true) as HTMLElement;

    // Collect live state BEFORE removing any element so parallel index alignment stays exact
    const liveInputs = document.body.querySelectorAll('input, textarea, select');
    const cloneInputs = clone.querySelectorAll('input, textarea, select');
    liveInputs.forEach((src, i) => {
      const dst = cloneInputs[i];
      if (!dst) return;
      if (src.tagName === 'INPUT') {
        const inp = src as HTMLInputElement;
        if (inp.type === 'password' || /password|secret|key|token/i.test(`${inp.name} ${inp.id} ${inp.placeholder}`)) {
          dst.setAttribute('value', '••••••');
        } else if (inp.type === 'checkbox' || inp.type === 'radio') {
          if (inp.checked) dst.setAttribute('checked', 'checked');
          else dst.removeAttribute('checked');
        } else {
          dst.setAttribute('value', (inp.value || '').slice(0, 180));
        }
      } else if (src.tagName === 'TEXTAREA') {
        dst.textContent = ((src as HTMLTextAreaElement).value || '').slice(0, 300);
      } else if (src.tagName === 'SELECT') {
        const sel = src as HTMLSelectElement;
        const dstOpts = dst.querySelectorAll('option');
        for (let k = 0; k < dstOpts.length; k++) {
          if (k === sel.selectedIndex) dstOpts[k].setAttribute('selected', 'selected');
          else dstOpts[k].removeAttribute('selected');
        }
      }
    });

    // Mirror visible images FIRST (before canvas replacement adds extra <img> nodes and shifts indices!)
    const liveImgs = document.body.querySelectorAll('img');
    const cloneImgs = clone.querySelectorAll('img');
    let blobThumbs = 0;
    let brokenImgs = 0;
    let totalImgs = 0;
    const tBudgetStart = performance.now();

    liveImgs.forEach((src, i) => {
      const dst = cloneImgs[i];
      if (!dst || src.closest('[data-live-help-ui]')) return;
      totalImgs++;
      if (src.complete && src.naturalWidth === 0) brokenImgs++;

      dst.removeAttribute('loading');
      dst.removeAttribute('decoding');
      dst.removeAttribute('crossorigin');
      dst.removeAttribute('integrity');
      dst.setAttribute('loading', 'eager');
      dst.setAttribute('referrerpolicy', 'no-referrer');

      const rawSrc = src.getAttribute('src') || '';
      if (rawSrc.startsWith('blob:') || (rawSrc.startsWith('data:image/') && rawSrc.length > 48_000)) {
        const cached = thumbCache.get(rawSrc);
        if (cached) {
          dst.setAttribute('src', cached);
        } else if (
          blobThumbs < MAX_BLOB_THUMBS &&
          performance.now() - tBudgetStart < 120 &&
          src.complete &&
          src.naturalWidth > 0 &&
          isNearViewport(src.getBoundingClientRect(), 320)
        ) {
          const thumb = downscaleToDataUrl(
            src,
            src.naturalWidth,
            src.naturalHeight,
            rawSrc.startsWith('blob:') ? 260 : 420,
            0.55
          );
          if (thumb) {
            if (thumbCache.size >= MAX_THUMB_CACHE) {
              const firstKey = thumbCache.keys().next().value;
              if (firstKey) thumbCache.delete(firstKey);
            }
            thumbCache.set(rawSrc, thumb);
            dst.setAttribute('src', thumb);
            blobThumbs++;
          } else {
            dst.removeAttribute('src');
          }
        } else if (rawSrc.startsWith('data:image/') && rawSrc.length > 48_000) {
          // Drop huge offscreen raw base64 so it never truncates the rest of the DOM
          dst.removeAttribute('src');
        } else {
          // blob: URLs cannot load in sandbox="" opaque origin anyway
          dst.removeAttribute('src');
        }
      } else if (rawSrc && !rawSrc.startsWith('data:') && !/^https?:\/\//i.test(rawSrc) && !rawSrc.startsWith('#')) {
        dst.setAttribute('src', absolutizeUrl(rawSrc));
      }
      if (dst.hasAttribute('srcset')) dst.removeAttribute('srcset');
    });

    // Mirror inner scrollable containers (My Sets list, sidebars, tab bars, modals)
    const liveEls = document.body.querySelectorAll('*');
    const cloneEls = clone.querySelectorAll('*');
    for (let i = 0; i < liveEls.length && i < cloneEls.length; i++) {
      const sEl = liveEls[i] as HTMLElement;
      if (sEl.scrollTop < 12 && sEl.scrollLeft < 12) continue;
      if (sEl.closest('[data-live-help-ui]')) continue;
      const dEl = cloneEls[i] as HTMLElement;
      const st = window.getComputedStyle(sEl);
      if (/(auto|scroll)/.test(st.overflowY) || /(auto|scroll)/.test(st.overflowX)) {
        const dx = -Math.round(sEl.scrollLeft || 0);
        const dy = -Math.round(sEl.scrollTop || 0);
        dEl.style.overflow = 'hidden';
        Array.from(dEl.children).forEach((ch) => {
          const cEl = ch as HTMLElement;
          if (!cEl.style) return;
          cEl.style.transform = cEl.style.transform
            ? `${cEl.style.transform} translate3d(${dx}px,${dy}px,0)`
            : `translate3d(${dx}px,${dy}px,0)`;
        });
      }
    }

    // Mirror visible <canvas> elements LAST so earlier live/clone index pairs never shift
    const liveCanvases = document.body.querySelectorAll('canvas');
    const cloneCanvases = clone.querySelectorAll('canvas');
    let canvasThumbs = 0;
    liveCanvases.forEach((src, i) => {
      const dst = cloneCanvases[i];
      if (!dst || canvasThumbs >= MAX_CANVAS_THUMBS) return;
      if (src.closest('[data-live-help-ui]')) return;
      const rect = src.getBoundingClientRect();
      if (!isNearViewport(rect, 180) || src.width === 0 || src.height === 0) return;
      const dataUrl = downscaleToDataUrl(src, src.width, src.height, 480, 0.62);
      if (!dataUrl) return;
      canvasThumbs++;
      const img = document.createElement('img');
      img.setAttribute('src', dataUrl);
      if (dst.className) img.className = dst.className;
      const origStyle = dst.getAttribute('style') || '';
      img.setAttribute('style', `${origStyle};width:${Math.round(rect.width)}px;height:${Math.round(rect.height)}px;object-fit:contain;`);
      dst.replaceWith(img);
    });

    // NOW strip executable / widget nodes cleanly
    clone.querySelectorAll('script, iframe, object, embed, applet, noscript, [data-live-help-ui]').forEach((n) => n.remove());

    // Sanitize attributes & absolutize relative URLs (including inline style background-image url(/...))
    clone.querySelectorAll('*').forEach((el) => {
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on') || name === 'srcdoc') {
          el.removeAttribute(attr.name);
        } else if (name === 'src' || name === 'href') {
          const val = attr.value.trim();
          if (/^javascript:/i.test(val)) el.setAttribute(attr.name, '#');
          else if (val.startsWith('/')) el.setAttribute(attr.name, absolutizeUrl(val));
        } else if (name === 'style' && /url\s*\(\s*['"]?\//i.test(attr.value)) {
          const fixed = attr.value.replace(
            /url\s*\(\s*(['"]?)(\/[^'")]+)\1\s*\)/gi,
            (_m, q, p) => `url(${q}${absolutizeUrl(p)}${q})`
          );
          el.setAttribute('style', fixed);
        }
      }
    });

    // Build compact context summary so Admin sees tabs, broken images & alerts immediately
    const activeTabs: string[] = [];
    document.body.querySelectorAll('[aria-selected="true"], [data-state="active"], [aria-current="page"]').forEach((el) => {
      if (activeTabs.length >= 8 || el.closest('[data-live-help-ui]')) return;
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40);
      if (t && !activeTabs.includes(t)) activeTabs.push(t);
    });
    const alerts: string[] = [];
    document.body.querySelectorAll('[role="alert"]').forEach((el) => {
      if (alerts.length >= 4 || el.closest('[data-live-help-ui]')) return;
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      if (t) alerts.push(t);
    });
    const modalEl = document.body.querySelector('[role="dialog"] h1, [role="dialog"] h2, [role="dialog"] h3');
    const modalTitle = (modalEl?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);

    const htmlCls = (document.documentElement.className || '').replace(/"/g, '&quot;');
    const htmlTheme = (document.documentElement.getAttribute('data-theme') || '').replace(/"/g, '&quot;');
    const htmlStyle = (document.documentElement.getAttribute('style') || '').replace(/"/g, '&quot;');
    const bodyCls = (document.body.className || '').replace(/"/g, '&quot;');
    const scrollX = Math.round(window.scrollX || 0);
    const scrollY = Math.round(window.scrollY || 0);

    let bodyHtml = clone.innerHTML;
    let truncated = false;
    if (bodyHtml.length > MAX_BODY_CHARS) {
      // Strip giant data URLs from non-visible elements before resorting to slicing
      bodyHtml = bodyHtml.replace(/src="data:image\/[^"]{20000,}"/gi, 'src=""');
      if (bodyHtml.length > MAX_BODY_CHARS) {
        bodyHtml = bodyHtml.slice(0, MAX_BODY_CHARS);
        truncated = true;
      }
    }

    // Wrap normal flow in relative top/left offset (no transform!) so position:fixed headers/modals stay pinned
    const html = `<!doctype html><html class="${htmlCls}"${htmlTheme ? ` data-theme="${htmlTheme}"` : ''}${htmlStyle ? ` style="${htmlStyle}"` : ''}><head><meta charset="utf-8">${headHtml}<style>html,body{margin:0;padding:0;pointer-events:none!important;overflow:hidden!important;width:${window.innerWidth}px;height:${window.innerHeight}px;}#__lh_flow{position:relative;top:-${scrollY}px;left:-${scrollX}px;min-height:100%;}</style></head><body class="${bodyCls}"><div id="__lh_flow">${bodyHtml}</div></body></html>`;

    return {
      html,
      bodyHash: fnv1a(`${scrollX}:${scrollY}:${bodyHtml}`),
      headHtml,
      headHash,
      summary: {
        activeTabs,
        alerts,
        modalTitle,
        totalImgs,
        brokenImgs,
        canvasCount: liveCanvases.length,
        truncated,
      },
    };
  } catch {
    return null;
  }
}

export function LiveHelpWidget() {
  const [allowed, setAllowed] = useState(false);
  const [active, setActive] = useState(false);
  const [starting, setStarting] = useState(false);
  const [code, setCode] = useState('');
  const [userToken, setUserToken] = useState('');
  const [allowAdminClick, setAllowAdminClick] = useState(false);
  const [adminConnected, setAdminConnected] = useState(false);
  const [adminPointer, setAdminPointer] = useState<{ xPct: number; yPct: number; note?: string; at: number } | null>(null);
  const [clickRing, setClickRing] = useState<{ xPct: number; yPct: number; label: string; at: number } | null>(null);
  const [adminNote, setAdminNote] = useState('');
  const [error, setError] = useState('');

  const allowClickRef = useRef(false);
  const adminConnectedRef = useRef(false);
  const esRef = useRef<EventSource | null>(null);
  const lastBodyHashRef = useRef('');
  const lastHeadHashRef = useRef('');
  const thumbCacheRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    allowClickRef.current = allowAdminClick;
  }, [allowAdminClick]);

  useEffect(() => {
    adminConnectedRef.current = adminConnected;
  }, [adminConnected]);

  // Show widget only for signed-in users when Admin Feature Control enables liveHelp
  useEffect(() => {
    if (!getToken()) return;
    let cancelled = false;
    Promise.all([
      api.me().catch(() => null),
      api.studio().catch(() => null),
    ]).then(([meRes, studioRes]) => {
      if (cancelled || !meRes?.user) return;
      const gVal = (studioRes as any)?.featureControls?.features?.liveHelp;
      const uVal = (meRes.user as any)?.featureControls?.features?.liveHelp;
      const enabled = typeof uVal === 'boolean' ? uVal : typeof gVal === 'boolean' ? gVal : true;
      setAllowed(enabled);
    });
    return () => { cancelled = true; };
  }, []);

  const stopSession = async (notifyServer = true) => {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
    const prevCode = code;
    const prevToken = userToken;
    setActive(false);
    setCode('');
    setUserToken('');
    setAllowAdminClick(false);
    setAdminConnected(false);
    setAdminPointer(null);
    setClickRing(null);
    setAdminNote('');
    lastBodyHashRef.current = '';
    lastHeadHashRef.current = '';
    thumbCacheRef.current.clear();
    if (notifyServer && prevCode && prevToken) {
      await fetch(`${API_BASE}/api/live-help/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: prevCode, userToken: prevToken }),
      }).catch(() => {});
    }
  };

  const startSession = async () => {
    const token = getToken();
    if (!token) return;
    setStarting(true);
    setError('');
    try {
      const res = await fetch(`${API_BASE}/api/live-help/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ path: window.location.pathname + window.location.search }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.code || !data?.userToken) {
        setError(data?.message || 'Could not start Live Help.');
        return;
      }
      setCode(String(data.code));
      setUserToken(String(data.userToken));
      setAllowAdminClick(Boolean(data.allowAdminClick));
      setActive(true);
    } catch {
      setError('Connection failed.');
    } finally {
      setStarting(false);
    }
  };

  const toggleConsent = async () => {
    const next = !allowAdminClick;
    setAllowAdminClick(next);
    if (!code || !userToken) return;
    await fetch(`${API_BASE}/api/live-help/consent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, userToken, allowAdminClick: next }),
    }).catch(() => {});
  };

  // Real-time SSE listener + coalesced snapshot/cursor sender (only streams live when Admin is connected)
  useEffect(() => {
    if (!active || !code || !userToken) return;

    const postEvent = (payload: Record<string, unknown>) =>
      fetch(`${API_BASE}/api/live-help/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, userToken, ...payload }),
      }).then(() => {});

    const cursorSender = createCoalescedSender(postEvent, CURSOR_INTERVAL_MS);
    const scrollSender = createCoalescedSender(postEvent, 180);
    const snapSender = createCoalescedSender(postEvent, 450);

    let snapScheduled = false;
    const scheduleSnapshot = (force = false) => {
      if (snapScheduled && !force) return;
      snapScheduled = true;
      const run = () => {
        snapScheduled = false;
        const snap = buildSafeDomSnapshot(thumbCacheRef.current);
        if (!snap) return;
        const path = window.location.pathname + window.location.search;
        if (!force && snap.bodyHash === lastBodyHashRef.current && snap.headHash === lastHeadHashRef.current) return;
        const sendHead = force || snap.headHash !== lastHeadHashRef.current;
        lastBodyHashRef.current = snap.bodyHash;
        lastHeadHashRef.current = snap.headHash;
        snapSender.push({
          type: 'snapshot',
          path,
          viewport: { w: window.innerWidth, h: window.innerHeight },
          scrollY: Math.round(window.scrollY || 0),
          scrollX: Math.round(window.scrollX || 0),
          scrollH: Math.max(1, document.documentElement.scrollHeight),
          bodyHash: snap.bodyHash,
          headHash: snap.headHash,
          headHtml: sendHead ? snap.headHtml : '',
          html: snap.html,
          summary: snap.summary,
          force,
        });
      };
      const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
      if (force) {
        window.setTimeout(run, 60);
      } else if (ric) {
        ric.call(window, run, { timeout: 600 });
      } else {
        window.setTimeout(run, 180);
      }
    };

    const es = new EventSource(
      `${API_BASE}/api/live-help/stream?code=${encodeURIComponent(code)}&token=${encodeURIComponent(userToken)}`
    );
    esRef.current = es;

    es.addEventListener('connected', (ev) => {
      try {
        const d = JSON.parse((ev as MessageEvent).data);
        const connected = Boolean(d.adminConnected);
        adminConnectedRef.current = connected;
        setAdminConnected(connected);
      } catch { }
      scheduleSnapshot(true);
    });
    es.addEventListener('admin_presence', (ev) => {
      try {
        const d = JSON.parse((ev as MessageEvent).data);
        const connected = Boolean(d.connected);
        adminConnectedRef.current = connected;
        setAdminConnected(connected);
        if (connected) scheduleSnapshot(true);
        else setAdminPointer(null);
      } catch { }
    });
    es.addEventListener('request_snapshot', () => {
      lastBodyHashRef.current = '';
      lastHeadHashRef.current = '';
      scheduleSnapshot(true);
    });
    es.addEventListener('admin_pointer', (ev) => {
      try {
        const d = JSON.parse((ev as MessageEvent).data);
        setAdminPointer({ xPct: d.xPct, yPct: d.yPct, note: d.note || '', at: Date.now() });
      } catch { }
    });
    es.addEventListener('admin_click_ring', (ev) => {
      try {
        const d = JSON.parse((ev as MessageEvent).data);
        setClickRing({ xPct: d.xPct, yPct: d.yPct, label: d.note || 'Look here', at: Date.now() });
      } catch { }
    });
    es.addEventListener('admin_note', (ev) => {
      try {
        const d = JSON.parse((ev as MessageEvent).data);
        setAdminNote(String(d.note || ''));
      } catch { }
    });
    es.addEventListener('admin_scroll', (ev) => {
      if (!allowClickRef.current) return;
      try {
        const d = JSON.parse((ev as MessageEvent).data);
        const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        window.scrollTo({ top: Math.round((Number(d.scrollPct || 0) / 100) * maxY), behavior: 'smooth' });
        window.setTimeout(() => scheduleSnapshot(false), 300);
      } catch { }
    });
    es.addEventListener('admin_remote_click', (ev) => {
      if (!allowClickRef.current) return;
      try {
        const d = JSON.parse((ev as MessageEvent).data);
        const x = (Number(d.xPct) / 100) * window.innerWidth;
        const y = (Number(d.yPct) / 100) * window.innerHeight;
        const rawEl = document.elementFromPoint(x, y);
        const target = resolveClickable(rawEl);
        if (!target || isUnsafeRemoteTarget(target)) {
          setClickRing({ xPct: d.xPct, yPct: d.yPct, label: 'Blocked (protected control)', at: Date.now() });
          return;
        }
        setClickRing({ xPct: d.xPct, yPct: d.yPct, label: 'Admin clicked', at: Date.now() });
        target.click();
        window.setTimeout(() => scheduleSnapshot(true), 220);
      } catch { }
    });
    es.addEventListener('session_end', () => {
      void stopSession(false);
    });

    const onMove = (e: PointerEvent) => {
      if (!adminConnectedRef.current) return;
      cursorSender.push({
        type: 'cursor',
        xPct: (e.clientX / Math.max(1, window.innerWidth)) * 100,
        yPct: (e.clientY / Math.max(1, window.innerHeight)) * 100,
      });
    };
    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-live-help-ui]')) return;
      if (adminConnectedRef.current) {
        void postEvent({
          type: 'click',
          xPct: (e.clientX / Math.max(1, window.innerWidth)) * 100,
          yPct: (e.clientY / Math.max(1, window.innerHeight)) * 100,
          label: (target?.textContent || '').trim().slice(0, 50),
        }).catch(() => {});
        window.setTimeout(() => scheduleSnapshot(false), 240);
      }
    };
    let scrollSnapTimer: number | null = null;
    const onScroll = () => {
      if (!adminConnectedRef.current) return;
      scrollSender.push({
        type: 'scroll',
        scrollY: Math.round(window.scrollY || 0),
        scrollX: Math.round(window.scrollX || 0),
        scrollH: Math.max(1, document.documentElement.scrollHeight),
      });
      if (scrollSnapTimer != null) window.clearTimeout(scrollSnapTimer);
      scrollSnapTimer = window.setTimeout(() => {
        scrollSnapTimer = null;
        scheduleSnapshot(false);
      }, 280);
    };
    const onInput = () => {
      if (!adminConnectedRef.current) return;
      window.setTimeout(() => scheduleSnapshot(false), 250);
    };

    // Debounced MutationObserver captures tab switches, image loads, modals & state changes fast
    let mutTimer: number | null = null;
    const observer = new MutationObserver((mutations) => {
      if (!adminConnectedRef.current || mutTimer != null) return;
      // Ignore our own overlay updates
      const meaningful = mutations.some((m) => {
        const el = m.target instanceof Element ? m.target : m.target.parentElement;
        return !el?.closest('[data-live-help-ui]');
      });
      if (!meaningful) return;
      mutTimer = window.setTimeout(() => {
        mutTimer = null;
        scheduleSnapshot(false);
      }, 400);
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'src', 'aria-selected', 'open', 'data-state', 'hidden'] });

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('click', onClick, true);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('input', onInput, true);
    window.addEventListener('change', onInput, true);
    const snapTimer = window.setInterval(() => {
      if (adminConnectedRef.current) scheduleSnapshot(false);
    }, 2200);
    const ringCleanup = window.setInterval(() => {
      setClickRing((cur) => (cur && Date.now() - cur.at > 2000 ? null : cur));
    }, 500);

    return () => {
      es.close();
      esRef.current = null;
      cursorSender.destroy();
      scrollSender.destroy();
      snapSender.destroy();
      observer.disconnect();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('click', onClick, true);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('input', onInput, true);
      window.removeEventListener('change', onInput, true);
      window.clearInterval(snapTimer);
      window.clearInterval(ringCleanup);
      if (scrollSnapTimer != null) window.clearTimeout(scrollSnapTimer);
      if (mutTimer != null) window.clearTimeout(mutTimer);
    };
  }, [active, code, userToken]);

  if (!allowed) return null;

  return (
    <div data-live-help-ui="1">
      {/* Live Admin Guide Pointer Overlay */}
      {active && adminPointer && (
        <div
          className="fixed z-[210] pointer-events-none transition-[left,top] duration-100 ease-out"
          style={{ left: `${adminPointer.xPct}%`, top: `${adminPointer.yPct}%` }}
        >
          <svg width="22" height="22" viewBox="0 0 24 24" className="drop-shadow-md -translate-x-1 -translate-y-1">
            <path d="M4 3l16 9-7 2-3 7z" fill="#e5373f" stroke="#ffffff" strokeWidth="1.6" strokeLinejoin="round" />
          </svg>
          <span className="ml-3 -mt-2 inline-block whitespace-nowrap rounded-md bg-[#0f1f3d] border border-[#264173] px-2 py-0.5 text-[10px] font-semibold text-[#eef4ff] shadow-md">
            {adminPointer.note || 'Support'}
          </span>
        </div>
      )}

      {/* Admin Click / Guide Ring */}
      {active && clickRing && (
        <div
          className="fixed z-[209] pointer-events-none -translate-x-1/2 -translate-y-1/2 flex flex-col items-center gap-1"
          style={{ left: `${clickRing.xPct}%`, top: `${clickRing.yPct}%` }}
        >
          <span className="h-10 w-10 rounded-full border-2 border-[#e5373f] bg-[#e5373f]/15 shadow-sm" />
          <span className="whitespace-nowrap rounded bg-[#0f1f3d] border border-[#264173] px-1.5 py-0.5 text-[9px] font-semibold text-[#eef4ff] shadow">
            {clickRing.label}
          </span>
        </div>
      )}

      {/* Admin Note Banner */}
      {active && adminNote && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[211] flex items-center gap-2 rounded-full border border-[#264173] bg-[#0f1f3d] px-4 py-1.5 text-xs font-medium text-[#eef4ff] shadow-lg">
          <span>Support: {adminNote}</span>
          <button
            type="button"
            onClick={() => setAdminNote('')}
            className="opacity-70 hover:opacity-100 cursor-pointer"
            aria-label="Dismiss note"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Bottom-left Compact Control Pill */}
      <div className="fixed bottom-4 left-4 z-[205] flex flex-col items-start gap-1.5">
        {error && (
          <div className="rounded-lg border border-red-400/40 bg-[#0f1f3d] px-2.5 py-1 text-[10px] text-red-200 shadow-md">
            {error}
          </div>
        )}
        {!active ? (
          <button
            type="button"
            data-no-remote-click="1"
            disabled={starting}
            onClick={() => void startSession()}
            className="inline-flex items-center gap-1.5 rounded-full border border-[#264173] bg-[#0f1f3d] px-3 py-1.5 text-[11px] font-semibold text-[#eef4ff] shadow-md transition hover:bg-[#162d57] active:scale-[0.98] cursor-pointer disabled:opacity-60"
            title="Start real-time website-only help with support"
          >
            <Headset className="h-3.5 w-3.5 text-[#e5373f]" />
            <span>{starting ? 'Starting...' : 'Live Help'}</span>
          </button>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5 rounded-full border border-[#264173] bg-[#0f1f3d] px-3 py-1.5 text-[11px] text-[#eef4ff] shadow-lg">
            <span className={`h-2 w-2 rounded-full ${adminConnected ? 'bg-emerald-400' : 'bg-amber-400'}`} />
            <span className="font-mono font-semibold tabular-nums">{code}</span>
            <button
              type="button"
              data-no-remote-click="1"
              onClick={() => void toggleConsent()}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition cursor-pointer ${
                allowAdminClick
                  ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200'
                  : 'border-white/20 bg-white/10 text-white/80 hover:bg-white/15'
              }`}
              title="Let support click safe website buttons (passwords, billing, delete stay blocked)"
            >
              <MousePointerClick className="h-3 w-3" />
              <span>{allowAdminClick ? 'Clicks ON' : 'Allow Clicks'}</span>
            </button>
            <button
              type="button"
              data-no-remote-click="1"
              onClick={() => void stopSession(true)}
              className="rounded-full bg-[#e5373f] px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-[#d42d35] transition cursor-pointer"
            >
              Stop
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
