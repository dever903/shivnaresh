import { useEffect, useRef, useState } from 'react';
import { Headset, MousePointer, MousePointerClick, RefreshCw, Send, Square } from 'lucide-react';
import { API_BASE, getToken } from '../lib/api';

type LiveSessionSummary = {
  code: string;
  userId: string;
  userName: string;
  userEmail: string;
  path: string;
  viewport: { w: number; h: number };
  allowAdminClick: boolean;
  adminCount: number;
  connectedAt: number;
  lastSeen: number;
};

type SnapshotMeta = {
  activeTabs: string[];
  alerts: string[];
  modalTitle: string;
  totalImgs: number;
  brokenImgs: number;
  canvasCount: number;
  truncated: boolean;
};

// Keep at most 1 in-flight pointer action so rapid mouse moves never stall the UI
function createMoveSender(sendFn: (payload: Record<string, unknown>) => Promise<void>, minGapMs = 140) {
  let inFlight = false;
  let lastSent = 0;
  let pending: Record<string, unknown> | null = null;
  let timer: number | null = null;

  const flush = () => {
    if (inFlight || !pending) return;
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
        if (pending) flush();
      });
  };

  return {
    push(payload: Record<string, unknown>) {
      pending = payload;
      flush();
    },
    destroy() {
      pending = null;
      if (timer != null) {
        window.clearTimeout(timer);
        timer = null;
      }
    },
  };
}

// Always replace stale user stylesheet links with Admin's active same-origin CSS and drop blocking font CSS
function patchSnapshotStyles(rawHtml: string): string {
  if (!rawHtml) return '';
  let out = rawHtml
    .replace(/<link\b[^>]*fonts\.googleapis\.com[^>]*>/gi, '')
    .replace(/<link\b[^>]*\/assets\/index-[^"'>\s]+\.css[^>]*>/gi, '');

  const activeLinks: string[] = [];
  if (typeof document !== 'undefined') {
    document.head.querySelectorAll('link[rel="stylesheet"]').forEach((lnk) => {
      const href = lnk.getAttribute('href') || '';
      if (!href || /fonts\.googleapis\.com/i.test(href)) return;
      try {
        const abs = new URL(href, window.location.origin);
        if (abs.origin === window.location.origin) {
          activeLinks.push(`<link rel="stylesheet" href="${abs.toString().replace(/"/g, '&quot;')}">`);
        }
      } catch { }
    });
  }
  const safeStyle = `${activeLinks.join('')}<style>img,svg{max-width:100%;}img[src*="pixeljadu-logo"]{max-height:64px;width:auto;}</style>`;
  if (/<head\b[^>]*>/i.test(out)) {
    return out.replace(/<head\b[^>]*>/i, (m) => `${m}${safeStyle}`);
  }
  return `${safeStyle}${out}`;
}

export function AdminLiveHelpTab({ isLight }: { isLight: boolean }) {
  const [sessions, setSessions] = useState<LiveSessionSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [manualCode, setManualCode] = useState('');
  const [activeCode, setActiveCode] = useState('');
  const [activeUser, setActiveUser] = useState<{ name: string; email: string; path: string }>({ name: '', email: '', path: '' });
  const [viewport, setViewport] = useState<{ w: number; h: number }>({ w: 1280, h: 720 });
  const [scrollState, setScrollState] = useState<{ scrollY: number; scrollH: number }>({ scrollY: 0, scrollH: 1 });
  const [allowAdminClick, setAllowAdminClick] = useState(false);
  const [mode, setMode] = useState<'guide' | 'click'>('guide');
  const [summary, setSummary] = useState<SnapshotMeta | null>(null);
  const [lastSnapAt, setLastSnapAt] = useState(0);
  const [userClick, setUserClick] = useState<{ xPct: number; yPct: number; label: string } | null>(null);
  const [noteInput, setNoteInput] = useState('');
  const [status, setStatus] = useState('');
  const [stageWidth, setStageWidth] = useState(960);
  const [remoteField, setRemoteField] = useState<{
    xPct: number;
    yPct: number;
    tag: string;
    inputType: string;
    value: string;
    label: string;
    options?: Array<{ value: string; label: string }>;
  } | null>(null);

  // Double-buffered iframe state: load new snapshot in hidden back frame, swap cleanly onLoad (zero blank flash!)
  const [frontSlot, setFrontSlot] = useState<0 | 1>(0);
  const [frameDocs, setFrameDocs] = useState<[string, string]>(['', '']);
  const frontSlotRef = useRef<0 | 1>(0);
  const frameDocsRef = useRef<[string, string]>(['', '']);
  const swapTimerRef = useRef<number | null>(null);
  const pendingBackRef = useRef<0 | 1 | null>(null);

  const esRef = useRef<EventSource | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const cursorDotRef = useRef<HTMLDivElement>(null);
  const clickTimerRef = useRef<number | null>(null);
  const activeCodeRef = useRef('');
  const noteRef = useRef('');
  const moveSenderRef = useRef<ReturnType<typeof createMoveSender> | null>(null);

  useEffect(() => {
    activeCodeRef.current = activeCode;
  }, [activeCode]);

  useEffect(() => {
    noteRef.current = noteInput;
  }, [noteInput]);

  useEffect(() => {
    frontSlotRef.current = frontSlot;
  }, [frontSlot]);

  const applyCursorDom = (cursor: { xPct: number; yPct: number } | null) => {
    const dot = cursorDotRef.current;
    if (!dot) return;
    if (!cursor) {
      dot.style.opacity = '0';
      return;
    }
    dot.style.opacity = '1';
    dot.style.left = `${cursor.xPct}%`;
    dot.style.top = `${cursor.yPct}%`;
  };

  const commitFrame = (slot: 0 | 1) => {
    if (pendingBackRef.current !== slot) return;
    pendingBackRef.current = null;
    if (swapTimerRef.current != null) {
      window.clearTimeout(swapTimerRef.current);
      swapTimerRef.current = null;
    }
    frontSlotRef.current = slot;
    setFrontSlot(slot);
  };

  const pushSnapshotHtml = (rawHtml: string, at?: number) => {
    const html = patchSnapshotStyles(rawHtml);
    if (!html) return;
    if (at) setLastSnapAt(at);
    const hasFront = Boolean(frameDocsRef.current[frontSlotRef.current]);
    const targetSlot: 0 | 1 = hasFront ? (frontSlotRef.current === 0 ? 1 : 0) : frontSlotRef.current;
    pendingBackRef.current = targetSlot;
    if (swapTimerRef.current != null) window.clearTimeout(swapTimerRef.current);
    const next: [string, string] = [frameDocsRef.current[0], frameDocsRef.current[1]];
    next[targetSlot] = html;
    frameDocsRef.current = next;
    setFrameDocs(next);
    if (!hasFront) {
      commitFrame(targetSlot);
    } else {
      // Wait up to 2.5s for CSS & images in hidden back iframe before swapping so unstyled frames never flash
      swapTimerRef.current = window.setTimeout(() => commitFrame(targetSlot), 2500);
    }
  };

  const loadSessions = async () => {
    if (document.hidden) return;
    const token = getToken();
    if (!token) return;
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/admin/live-help/sessions`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.items)) setSessions(data.items);
    } catch { }
    finally { setLoading(false); }
  };

  useEffect(() => {
    void loadSessions();
    const timer = window.setInterval(() => void loadSessions(), 4000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const update = () => {
      if (stageRef.current) setStageWidth(Math.max(320, stageRef.current.clientWidth));
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [activeCode]);

  const sendAction = async (payload: Record<string, unknown>, codeOverride?: string) => {
    const code = codeOverride || activeCodeRef.current;
    if (!code) return;
    const token = getToken();
    if (!token) return;
    await fetch(`${API_BASE}/api/admin/live-help/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ code, ...payload }),
    }).catch(() => {});
  };

  useEffect(() => {
    const sender = createMoveSender((p) => sendAction(p), 140);
    moveSenderRef.current = sender;
    return () => {
      sender.destroy();
      moveSenderRef.current = null;
    };
  }, []);

  const allowClickRef = useRef(false);
  const modeRef = useRef<'guide' | 'click'>('guide');
  useEffect(() => { allowClickRef.current = allowAdminClick; }, [allowAdminClick]);
  useEffect(() => { modeRef.current = mode; }, [mode]);

  // Forward mouse wheel scroll over the preview straight to the user's page / inner scrollable panel
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !activeCode) return;
    let wheelPending: { xPct: number; yPct: number; dx: number; dy: number } | null = null;
    let wheelTimer: number | null = null;
    const onWheel = (e: WheelEvent) => {
      if (!allowClickRef.current || modeRef.current !== 'click') return;
      e.preventDefault();
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const xPct = ((e.clientX - rect.left) / rect.width) * 100;
      const yPct = ((e.clientY - rect.top) / rect.height) * 100;
      if (wheelPending) {
        wheelPending.dx += e.deltaX;
        wheelPending.dy += e.deltaY;
        wheelPending.xPct = xPct;
        wheelPending.yPct = yPct;
      } else {
        wheelPending = { xPct, yPct, dx: e.deltaX, dy: e.deltaY };
      }
      if (wheelTimer == null) {
        wheelTimer = window.setTimeout(() => {
          wheelTimer = null;
          const p = wheelPending;
          wheelPending = null;
          if (p) void sendAction({ type: 'wheel', xPct: p.xPct, yPct: p.yPct, deltaX: p.dx, deltaY: p.dy });
        }, 90);
      }
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      stage.removeEventListener('wheel', onWheel);
      if (wheelTimer != null) window.clearTimeout(wheelTimer);
    };
  }, [activeCode]);

  const disconnect = () => {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
    if (swapTimerRef.current != null) {
      window.clearTimeout(swapTimerRef.current);
      swapTimerRef.current = null;
    }
    if (clickTimerRef.current != null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    pendingBackRef.current = null;
    frameDocsRef.current = ['', ''];
    setActiveCode('');
    setFrameDocs(['', '']);
    setFrontSlot(0);
    frontSlotRef.current = 0;
    setSummary(null);
    setLastSnapAt(0);
    applyCursorDom(null);
    setUserClick(null);
    setRemoteField(null);
    setAllowAdminClick(false);
    setMode('guide');
  };

  const connect = async (targetCode: string) => {
    const code = targetCode.replace(/\D/g, '').slice(0, 6);
    if (code.length !== 6) {
      setStatus('Enter a valid 6-digit code.');
      return;
    }
    const token = getToken();
    if (!token) return;
    disconnect();
    setStatus('Connecting...');
    try {
      const tRes = await fetch(`${API_BASE}/api/admin/live-help/ticket`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ code }),
      });
      const tData = await tRes.json().catch(() => ({}));
      if (!tRes.ok || !tData.ticket) {
        setStatus(tRes.status === 404 ? 'No active user session for that code.' : 'Could not connect.');
        return;
      }
      const es = new EventSource(
        `${API_BASE}/api/admin/live-help/stream?code=${encodeURIComponent(code)}&ticket=${encodeURIComponent(tData.ticket)}`
      );
      esRef.current = es;
      setActiveCode(code);
      setStatus(`Connected to ${code}`);

      es.addEventListener('init', (ev) => {
        try {
          const d = JSON.parse((ev as MessageEvent).data);
          setActiveUser({ name: d.userName || 'User', email: d.userEmail || '', path: d.path || '/' });
          if (d.viewport?.w && d.viewport?.h) setViewport(d.viewport);
          setScrollState({ scrollY: d.scrollY || 0, scrollH: Math.max(1, d.scrollH || 1) });
          const canClick = Boolean(d.allowAdminClick);
          setAllowAdminClick(canClick);
          setMode(canClick ? 'click' : 'guide');
          if (d.summary) setSummary(d.summary);
          if (d.html) pushSnapshotHtml(d.html, d.at);
          if (d.userCursor) applyCursorDom(d.userCursor);
        } catch { }
      });
      es.addEventListener('snapshot', (ev) => {
        try {
          const d = JSON.parse((ev as MessageEvent).data);
          if (d.path) setActiveUser((u) => ({ ...u, path: d.path }));
          if (d.viewport?.w && d.viewport?.h) setViewport(d.viewport);
          setScrollState({ scrollY: d.scrollY || 0, scrollH: Math.max(1, d.scrollH || 1) });
          if (d.summary) setSummary(d.summary);
          if (d.html) pushSnapshotHtml(d.html, d.at);
        } catch { }
      });
      es.addEventListener('user_cursor', (ev) => {
        try { applyCursorDom(JSON.parse((ev as MessageEvent).data)); } catch { }
      });
      es.addEventListener('user_click', (ev) => {
        try {
          const d = JSON.parse((ev as MessageEvent).data);
          setUserClick({ xPct: d.xPct, yPct: d.yPct, label: d.label || '' });
          if (clickTimerRef.current != null) window.clearTimeout(clickTimerRef.current);
          clickTimerRef.current = window.setTimeout(() => setUserClick(null), 2000);
        } catch { }
      });
      es.addEventListener('admin_click_result', (ev) => {
        try {
          const d = JSON.parse((ev as MessageEvent).data);
          if (d.ok) {
            setStatus(`✓ ${d.label ? `Clicked: ${d.label}` : 'Action applied'}`);
            if (d.tag === 'input' || d.tag === 'textarea' || d.tag === 'select') {
              setRemoteField({
                xPct: d.xPct,
                yPct: d.yPct,
                tag: d.tag,
                inputType: d.inputType || 'text',
                value: d.value || '',
                label: d.label || d.tag,
                options: Array.isArray(d.options) ? d.options : undefined,
              });
            } else {
              setRemoteField(null);
            }
          } else {
            setStatus(`Blocked: ${d.reason || 'protected control'}${d.label ? ` (${d.label})` : ''}`);
          }
        } catch { }
      });
      es.addEventListener('user_scroll', (ev) => {
        try {
          const d = JSON.parse((ev as MessageEvent).data);
          setScrollState({ scrollY: d.scrollY || 0, scrollH: Math.max(1, d.scrollH || 1) });
        } catch { }
      });
      es.addEventListener('consent', (ev) => {
        try {
          const allowed = Boolean(JSON.parse((ev as MessageEvent).data).allowAdminClick);
          setAllowAdminClick(allowed);
          setMode(allowed ? 'click' : 'guide');
          setStatus(allowed ? 'Co-Click ON — click, scroll, and interact directly with user site.' : 'Guide Pointer mode (user disabled Allow Clicks).');
        } catch { }
      });
      es.addEventListener('session_end', () => {
        setStatus('Session ended.');
        disconnect();
        void loadSessions();
      });
      es.onerror = () => {
        setStatus('Connection lost. Click Connect to retry.');
      };
    } catch {
      setStatus('Could not connect.');
    }
  };

  useEffect(() => {
    return () => {
      if (esRef.current) esRef.current.close();
      if (swapTimerRef.current != null) window.clearTimeout(swapTimerRef.current);
      if (clickTimerRef.current != null) window.clearTimeout(clickTimerRef.current);
    };
  }, []);

  const handleStageMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!activeCodeRef.current || !moveSenderRef.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xPct = ((e.clientX - rect.left) / rect.width) * 100;
    const yPct = ((e.clientY - rect.top) / rect.height) * 100;
    moveSenderRef.current.push({ type: 'move', xPct, yPct, note: noteRef.current.trim().slice(0, 80) });
  };

  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!activeCode) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xPct = ((e.clientX - rect.left) / rect.width) * 100;
    const yPct = ((e.clientY - rect.top) / rect.height) * 100;
    if (mode === 'click' && allowAdminClick) {
      void sendAction({ type: 'remote_click', xPct, yPct });
      setStatus(`Clicked at ${Math.round(xPct)}%, ${Math.round(yPct)}%`);
    } else {
      void sendAction({ type: 'click', xPct, yPct, note: noteInput.trim().slice(0, 80) || 'Click here' });
    }
  };

  const scale = Math.min(1, stageWidth / Math.max(1, viewport.w));
  const scaledH = Math.round(viewport.h * scale);
  const maxScroll = Math.max(1, scrollState.scrollH - viewport.h);
  const scrollPct = Math.max(0, Math.min(100, Math.round((scrollState.scrollY / maxScroll) * 100)));
  const hasAnyFrame = Boolean(frameDocs[0] || frameDocs[1]);

  return (
    <div className="space-y-4">
      <div className={`rounded-2xl border p-5 space-y-4 ${isLight ? 'border-gray-200 bg-white text-gray-900' : 'border-white/10 bg-white/[0.02] text-white'}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold flex items-center gap-2">
              <Headset className="h-4 w-4 text-[#e5373f]" />
              <span>Live Help Sessions</span>
            </h2>
            <p className="text-xs opacity-65 mt-0.5">
              Users who press Live Help appear here automatically with their 6-digit code (website-only, no PC access).
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="6-digit code"
              className={`w-28 rounded-lg border px-2.5 py-1.5 text-xs font-mono ${isLight ? 'border-gray-300 bg-gray-50 text-gray-900' : 'border-white/15 bg-black/40 text-white'}`}
            />
            <button
              type="button"
              onClick={() => void connect(manualCode)}
              className="rounded-lg border border-[#264173] bg-[#0f1f3d] px-3 py-1.5 text-xs font-semibold text-[#eef4ff] hover:bg-[#162d57] cursor-pointer"
            >
              Connect
            </button>
            <button
              type="button"
              onClick={() => void loadSessions()}
              className={`rounded-lg border p-1.5 cursor-pointer ${isLight ? 'border-gray-300 hover:bg-gray-100' : 'border-white/15 hover:bg-white/10'}`}
              title="Refresh active sessions"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {status && <p className="text-xs opacity-75">{status}</p>}

        {sessions.length === 0 ? (
          <div className={`rounded-xl border border-dashed p-6 text-center text-xs opacity-60 ${isLight ? 'border-gray-300' : 'border-white/15'}`}>
            No active user sessions right now. When a user taps Live Help on PixelJadu, their name, page, and 6-digit code show up here.
          </div>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {sessions.map((s) => {
              const isCurrent = activeCode === s.code;
              return (
                <div
                  key={s.code}
                  className={`rounded-xl border p-3 flex flex-col gap-2 ${
                    isCurrent
                      ? 'border-[#264173] bg-[#0f1f3d] text-[#eef4ff]'
                      : isLight
                        ? 'border-gray-200 bg-gray-50'
                        : 'border-white/10 bg-black/30'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold truncate">{s.userName}</p>
                      <p className="text-[11px] opacity-65 truncate">{s.userEmail}</p>
                    </div>
                    <span className="shrink-0 rounded-md border border-[#264173] bg-[#0f1f3d] px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-[#eef4ff]">
                      {s.code}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[10px]">
                    <span className="truncate opacity-70">{s.path}</span>
                    <span className={`shrink-0 rounded px-1.5 py-0.5 font-semibold ${s.allowAdminClick ? 'bg-emerald-500/20 text-emerald-400' : 'bg-white/10 opacity-70'}`}>
                      {s.allowAdminClick ? 'Clicks ON' : 'Guide only'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void connect(s.code)}
                    className={`w-full rounded-lg py-1.5 text-xs font-semibold cursor-pointer transition ${
                      isCurrent ? 'bg-emerald-600 text-white' : 'bg-[#e5373f] text-white hover:bg-[#d42d35]'
                    }`}
                  >
                    {isCurrent ? 'Viewing Live' : 'Connect'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {activeCode && (
        <div className={`rounded-2xl border p-4 space-y-3 ${isLight ? 'border-gray-200 bg-white text-gray-900' : 'border-white/10 bg-white/[0.02] text-white'}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs">
              <strong>{activeUser.name}</strong> <span className="opacity-65">({activeUser.path})</span>
              <span className="ml-2 font-mono text-[11px] opacity-70">Code {activeCode}</span>
              {lastSnapAt > 0 && (
                <span className="ml-2 text-[10px] opacity-55">
                  Updated {new Date(lastSnapAt).toLocaleTimeString()}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  void sendAction({ type: 'request_snapshot' });
                  setStatus('Refreshing live view...');
                }}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold cursor-pointer ${isLight ? 'border-gray-300 hover:bg-gray-100' : 'border-white/15 hover:bg-white/10'}`}
                title="Request an instant fresh snapshot of user screen"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Refresh View
              </button>
              <button
                type="button"
                onClick={() => setMode('guide')}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold cursor-pointer ${
                  mode === 'guide' ? 'border-[#264173] bg-[#0f1f3d] text-[#eef4ff]' : isLight ? 'border-gray-300' : 'border-white/15'
                }`}
              >
                <MousePointer className="h-3.5 w-3.5" />
                Guide Pointer
              </button>
              <button
                type="button"
                disabled={!allowAdminClick}
                onClick={() => setMode('click')}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold cursor-pointer disabled:opacity-40 ${
                  mode === 'click' ? 'bg-emerald-600 border-emerald-500 text-white' : isLight ? 'border-gray-300' : 'border-white/15'
                }`}
                title={allowAdminClick ? 'Click safe buttons directly on user page' : 'Ask user to enable Allow Clicks'}
              >
                <MousePointerClick className="h-3.5 w-3.5" />
                Co-Click {!allowAdminClick && '(locked)'}
              </button>
              <button
                type="button"
                onClick={() => {
                  void sendAction({ type: 'stop' });
                  disconnect();
                  void loadSessions();
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-[#e5373f] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#d42d35] cursor-pointer"
              >
                <Square className="h-3 w-3" />
                End
              </button>
            </div>
          </div>

          {summary && (
            <div className={`flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-[11px] ${isLight ? 'border-gray-200 bg-gray-50 text-gray-800' : 'border-white/10 bg-black/25 text-white/85'}`}>
              <span className="font-semibold">Images: {summary.totalImgs}</span>
              {summary.brokenImgs > 0 && (
                <span className="rounded bg-red-500/20 px-1.5 py-0.5 font-semibold text-red-400">
                  Broken: {summary.brokenImgs}
                </span>
              )}
              {summary.canvasCount > 0 && (
                <span className="opacity-75">Canvases: {summary.canvasCount}</span>
              )}
              {summary.modalTitle && (
                <span className="rounded border border-[#264173] bg-[#0f1f3d] px-2 py-0.5 font-medium text-[#eef4ff]">
                  Modal: {summary.modalTitle}
                </span>
              )}
              {summary.activeTabs.map((t, i) => (
                <span key={`${t}-${i}`} className="rounded bg-white/10 px-1.5 py-0.5 font-medium">
                  Tab: {t}
                </span>
              ))}
              {summary.truncated && (
                <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-semibold text-amber-400">
                  Large DOM trimmed
                </span>
              )}
              {summary.alerts.map((a, i) => (
                <span key={`al-${i}`} className="rounded bg-red-500/15 px-1.5 py-0.5 text-red-300">
                  Alert: {a}
                </span>
              ))}
            </div>
          )}

          <div className={`rounded-xl border px-3 py-1.5 text-[11px] font-medium ${
            allowAdminClick && mode === 'click'
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
              : 'border-amber-500/35 bg-amber-500/10 text-amber-200'
          }`}>
            {allowAdminClick && mode === 'click'
              ? 'Co-Click ON — click buttons/tabs/inputs, or scroll mouse wheel right on the preview below.'
              : allowAdminClick
                ? 'Guide Pointer mode — switch to Co-Click to operate the user site directly.'
                : 'Guide only — ask the user to tap "Allow Clicks" in their bottom-left Live Help pill to click, scroll & type directly.'}
          </div>

          {remoteField && allowAdminClick && (
            <div className={`flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-xs ${isLight ? 'border-gray-200 bg-gray-50' : 'border-[#264173] bg-[#0f1f3d]/60'}`}>
              <span className="font-semibold opacity-85">Field: {remoteField.label}</span>
              {remoteField.inputType === 'select' && remoteField.options ? (
                <select
                  value={remoteField.value}
                  onChange={(e) => {
                    const v = e.target.value;
                    setRemoteField((f) => (f ? { ...f, value: v } : null));
                    void sendAction({ type: 'remote_input', xPct: remoteField.xPct, yPct: remoteField.yPct, value: v });
                  }}
                  className={`rounded-lg border px-2 py-1 text-xs ${isLight ? 'border-gray-300 bg-white text-gray-900' : 'border-white/20 bg-black/50 text-white'}`}
                >
                  {remoteField.options.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              ) : (
                <>
                  <input
                    type="text"
                    value={remoteField.value}
                    onChange={(e) => setRemoteField((f) => (f ? { ...f, value: e.target.value } : null))}
                    placeholder="Type value to send into user's field..."
                    className={`flex-1 min-w-[180px] rounded-lg border px-2.5 py-1 text-xs ${isLight ? 'border-gray-300 bg-white text-gray-900' : 'border-white/20 bg-black/50 text-white'}`}
                  />
                  <button
                    type="button"
                    onClick={() => void sendAction({ type: 'remote_input', xPct: remoteField.xPct, yPct: remoteField.yPct, value: remoteField.value })}
                    className="rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-500 cursor-pointer"
                  >
                    Apply
                  </button>
                  <button
                    type="button"
                    onClick={() => void sendAction({ type: 'remote_input', xPct: remoteField.xPct, yPct: remoteField.yPct, value: remoteField.value, key: 'Enter' })}
                    className="rounded-lg border border-white/20 bg-white/10 px-2.5 py-1 text-xs font-semibold hover:bg-white/15 cursor-pointer"
                  >
                    Enter
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setRemoteField(null)}
                className="text-[11px] opacity-65 hover:opacity-100 cursor-pointer"
              >
                Close
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={noteInput}
              onChange={(e) => setNoteInput(e.target.value.slice(0, 120))}
              placeholder="Short note shown beside your pointer on user screen..."
              className={`flex-1 min-w-[200px] rounded-lg border px-3 py-1.5 text-xs ${isLight ? 'border-gray-300 bg-gray-50 text-gray-900' : 'border-white/15 bg-black/40 text-white'}`}
            />
            <button
              type="button"
              onClick={() => void sendAction({ type: 'note', note: noteInput.trim() })}
              className="inline-flex items-center gap-1 rounded-lg border border-[#264173] bg-[#0f1f3d] px-3 py-1.5 text-xs font-semibold text-[#eef4ff] hover:bg-[#162d57] cursor-pointer"
            >
              <Send className="h-3 w-3" />
              Send Note
            </button>
            <input
              type="range"
              min={0}
              max={100}
              value={scrollPct}
              onChange={(e) => void sendAction({ type: 'scroll', scrollPct: Number(e.target.value) })}
              className="w-28 accent-[#264173] cursor-pointer"
              title={`Scroll user page (${scrollPct}%) when Allow Clicks is ON`}
            />
          </div>

          <div ref={stageRef} className="w-full overflow-hidden rounded-xl border border-white/15 bg-[#0b0e14]">
            <div
              onPointerMove={handleStageMove}
              onClick={handleStageClick}
              className="relative cursor-crosshair select-none"
              style={{ width: '100%', height: `${scaledH}px` }}
            >
              {hasAnyFrame ? (
                <>
                  {[0, 1].map((slot) => {
                    const idx = slot as 0 | 1;
                    const doc = frameDocs[idx];
                    if (!doc) return null;
                    const isFront = frontSlot === idx;
                    return (
                      <iframe
                        key={idx}
                        title={`User Live Website Preview ${idx}`}
                        sandbox=""
                        srcDoc={doc}
                        onLoad={() => commitFrame(idx)}
                        className="pointer-events-none absolute top-0 left-0 border-0 origin-top-left"
                        style={{
                          width: `${viewport.w}px`,
                          height: `${viewport.h}px`,
                          transform: `scale(${scale})`,
                          opacity: isFront ? 1 : 0,
                          zIndex: isFront ? 1 : 0,
                        }}
                      />
                    );
                  })}
                </>
              ) : (
                <div className="flex h-full items-center justify-center text-xs text-white/60">
                  Waiting for user page snapshot...
                </div>
              )}

              {/* User Live Cursor (positioned directly via ref — zero React re-render lag) */}
              <div
                ref={cursorDotRef}
                className="pointer-events-none absolute z-10 -translate-x-1 -translate-y-1 transition-[left,top] duration-100 ease-out"
                style={{ left: '0%', top: '0%', opacity: 0 }}
              >
                <span className="block h-3 w-3 rounded-full bg-emerald-400 border-2 border-white shadow" />
              </div>

              {/* User Last Click */}
              {userClick && (
                <div
                  className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2 flex flex-col items-center gap-0.5"
                  style={{ left: `${userClick.xPct}%`, top: `${userClick.yPct}%` }}
                >
                  <span className="rounded-full border-2 border-emerald-400 h-8 w-8" />
                  {userClick.label && (
                    <span className="whitespace-nowrap rounded bg-[#0f1f3d] border border-[#264173] px-1.5 py-0.5 text-[9px] text-[#eef4ff] shadow">
                      {userClick.label}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
          <p className="text-[11px] opacity-60">
            Double-buffered live view (zero flash). Shows images, canvases, tabs, form states, modals, and scroll position in real time (passwords, billing, delete, and sign-out stay blocked).
          </p>
        </div>
      )}
    </div>
  );
}
