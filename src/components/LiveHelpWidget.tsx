import { useEffect, useRef, useState } from 'react';
import { Headset, MousePointerClick, X } from 'lucide-react';
import { API_BASE, api, getToken } from '../lib/api';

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

function buildSafeDomSnapshot(): string {
  try {
    const headParts: string[] = [];
    document.head.querySelectorAll('link[rel="stylesheet"]').forEach((lnk) => {
      const href = lnk.getAttribute('href');
      if (href) headParts.push(`<link rel="stylesheet" href="${absolutizeUrl(href).replace(/"/g, '&quot;')}">`);
    });
    document.head.querySelectorAll('style').forEach((st) => {
      const txt = st.textContent || '';
      if (txt && txt.length < 60_000) headParts.push(`<style>${txt}</style>`);
    });

    const clone = document.body.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('script, iframe, object, embed, applet, [data-live-help-ui]').forEach((n) => n.remove());

    // Mirror current non-password input/textarea/select states so Admin sees live typed context safely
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
      }
    });

    clone.querySelectorAll('*').forEach((el) => {
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on') || name === 'srcdoc') {
          el.removeAttribute(attr.name);
        } else if (name === 'src' || name === 'href') {
          const val = attr.value.trim();
          if (/^javascript:/i.test(val)) {
            el.setAttribute(attr.name, '#');
          } else if (val.startsWith('/')) {
            el.setAttribute(attr.name, absolutizeUrl(val));
          }
        }
      }
    });

    const bodyCls = (document.body.className || '').replace(/"/g, '&quot;');
    const html = `<!doctype html><html><head><meta charset="utf-8">${headParts.join('')}<style>html,body{margin:0;padding:0;pointer-events:none!important;overflow:hidden!important;}</style></head><body class="${bodyCls}">${clone.innerHTML}</body></html>`;
    return html.slice(0, 250_000);
  } catch {
    return '';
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
  const esRef = useRef<EventSource | null>(null);
  const lastSnapSigRef = useRef('');

  useEffect(() => {
    allowClickRef.current = allowAdminClick;
  }, [allowAdminClick]);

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
    lastSnapSigRef.current = '';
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

  // Real-time SSE listener + throttled pointer/click/scroll/snapshot sender ONLY while session is active
  useEffect(() => {
    if (!active || !code || !userToken) return;

    const sendEvent = (payload: Record<string, unknown>) => {
      void fetch(`${API_BASE}/api/live-help/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, userToken, ...payload }),
      }).catch(() => {});
    };

    const sendSnapshot = (force = false) => {
      const html = buildSafeDomSnapshot();
      if (!html) return;
      const path = window.location.pathname + window.location.search;
      const sig = `${path}:${window.scrollY}:${html.length}:${html.slice(0, 64)}:${html.slice(-64)}`;
      if (!force && sig === lastSnapSigRef.current) return;
      lastSnapSigRef.current = sig;
      sendEvent({
        type: 'snapshot',
        path,
        viewport: { w: window.innerWidth, h: window.innerHeight },
        scrollY: window.scrollY,
        scrollH: Math.max(1, document.documentElement.scrollHeight),
        html,
      });
    };

    const es = new EventSource(
      `${API_BASE}/api/live-help/stream?code=${encodeURIComponent(code)}&token=${encodeURIComponent(userToken)}`
    );
    esRef.current = es;

    es.addEventListener('connected', (ev) => {
      try {
        const d = JSON.parse((ev as MessageEvent).data);
        setAdminConnected(Boolean(d.adminConnected));
      } catch { }
      sendSnapshot(true);
    });
    es.addEventListener('admin_presence', (ev) => {
      try {
        const d = JSON.parse((ev as MessageEvent).data);
        setAdminConnected(Boolean(d.connected));
        if (d.connected) sendSnapshot(true);
        else setAdminPointer(null);
      } catch { }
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
        setTimeout(() => sendSnapshot(true), 250);
      } catch { }
    });
    es.addEventListener('session_end', () => {
      void stopSession(false);
    });

    let lastMove = 0;
    const onMove = (e: PointerEvent) => {
      const now = Date.now();
      if (now - lastMove < 80) return;
      lastMove = now;
      sendEvent({
        type: 'cursor',
        xPct: (e.clientX / Math.max(1, window.innerWidth)) * 100,
        yPct: (e.clientY / Math.max(1, window.innerHeight)) * 100,
      });
    };
    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-live-help-ui]')) return;
      sendEvent({
        type: 'click',
        xPct: (e.clientX / Math.max(1, window.innerWidth)) * 100,
        yPct: (e.clientY / Math.max(1, window.innerHeight)) * 100,
        label: (target?.textContent || '').trim().slice(0, 50),
      });
      setTimeout(() => sendSnapshot(false), 300);
    };
    let scrollTimer: number | null = null;
    const onScroll = () => {
      if (scrollTimer) return;
      scrollTimer = window.setTimeout(() => {
        scrollTimer = null;
        sendEvent({
          type: 'scroll',
          scrollY: window.scrollY,
          scrollH: Math.max(1, document.documentElement.scrollHeight),
        });
      }, 150);
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('click', onClick, true);
    window.addEventListener('scroll', onScroll, { passive: true });
    const snapTimer = window.setInterval(() => sendSnapshot(false), 2000);
    const ringCleanup = window.setInterval(() => {
      setClickRing((cur) => (cur && Date.now() - cur.at > 2000 ? null : cur));
    }, 500);

    return () => {
      es.close();
      esRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('click', onClick, true);
      window.removeEventListener('scroll', onScroll);
      window.clearInterval(snapTimer);
      window.clearInterval(ringCleanup);
      if (scrollTimer) window.clearTimeout(scrollTimer);
    };
  }, [active, code, userToken]);

  if (!allowed) return null;

  return (
    <div data-live-help-ui="1">
      {/* Live Admin Guide Pointer Overlay */}
      {active && adminPointer && (
        <div
          className="fixed z-[210] pointer-events-none transition-[left,top] duration-75 ease-out"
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
