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
  const [snapshotHtml, setSnapshotHtml] = useState('');
  const [userCursor, setUserCursor] = useState<{ xPct: number; yPct: number } | null>(null);
  const [userClick, setUserClick] = useState<{ xPct: number; yPct: number; label: string; at: number } | null>(null);
  const [noteInput, setNoteInput] = useState('');
  const [status, setStatus] = useState('');
  const [stageWidth, setStageWidth] = useState(960);

  const esRef = useRef<EventSource | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const lastMoveRef = useRef(0);

  const loadSessions = async () => {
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

  const disconnect = () => {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
    setActiveCode('');
    setSnapshotHtml('');
    setUserCursor(null);
    setUserClick(null);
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
          setAllowAdminClick(Boolean(d.allowAdminClick));
          if (d.html) setSnapshotHtml(d.html);
          if (d.userCursor) setUserCursor(d.userCursor);
        } catch { }
      });
      es.addEventListener('snapshot', (ev) => {
        try {
          const d = JSON.parse((ev as MessageEvent).data);
          if (d.path) setActiveUser((u) => ({ ...u, path: d.path }));
          if (d.viewport?.w && d.viewport?.h) setViewport(d.viewport);
          setScrollState({ scrollY: d.scrollY || 0, scrollH: Math.max(1, d.scrollH || 1) });
          if (d.html) setSnapshotHtml(d.html);
        } catch { }
      });
      es.addEventListener('user_cursor', (ev) => {
        try { setUserCursor(JSON.parse((ev as MessageEvent).data)); } catch { }
      });
      es.addEventListener('user_click', (ev) => {
        try { setUserClick({ ...JSON.parse((ev as MessageEvent).data), at: Date.now() }); } catch { }
      });
      es.addEventListener('user_scroll', (ev) => {
        try { setScrollState(JSON.parse((ev as MessageEvent).data)); } catch { }
      });
      es.addEventListener('consent', (ev) => {
        try {
          const allowed = Boolean(JSON.parse((ev as MessageEvent).data).allowAdminClick);
          setAllowAdminClick(allowed);
          if (!allowed) setMode('guide');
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
    };
  }, []);

  const sendAction = async (payload: Record<string, unknown>) => {
    if (!activeCode) return;
    const token = getToken();
    if (!token) return;
    await fetch(`${API_BASE}/api/admin/live-help/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ code: activeCode, ...payload }),
    }).catch(() => {});
  };

  const handleStageMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const now = Date.now();
    if (now - lastMoveRef.current < 80 || !activeCode) return;
    lastMoveRef.current = now;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xPct = ((e.clientX - rect.left) / rect.width) * 100;
    const yPct = ((e.clientY - rect.top) / rect.height) * 100;
    void sendAction({ type: 'move', xPct, yPct, note: noteInput.trim().slice(0, 80) });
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
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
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
              defaultValue={Math.round((scrollState.scrollY / Math.max(1, scrollState.scrollH)) * 100)}
              onChange={(e) => void sendAction({ type: 'scroll', scrollPct: Number(e.target.value) })}
              className="w-28 accent-[#264173] cursor-pointer"
              title="Scroll user page (when Allow Clicks is ON)"
            />
          </div>

          <div ref={stageRef} className="w-full overflow-hidden rounded-xl border border-white/15 bg-[#0b0e14]">
            <div
              onPointerMove={handleStageMove}
              onClick={handleStageClick}
              className="relative cursor-crosshair select-none"
              style={{ width: '100%', height: `${scaledH}px` }}
            >
              {snapshotHtml ? (
                <iframe
                  title="User Live Website Preview"
                  sandbox=""
                  srcDoc={snapshotHtml}
                  className="pointer-events-none border-0 origin-top-left"
                  style={{ width: `${viewport.w}px`, height: `${viewport.h}px`, transform: `scale(${scale})` }}
                />
              ) : (
                <div className="flex h-full items-center justify-center text-xs text-white/60">
                  Waiting for user page snapshot...
                </div>
              )}

              {/* User Live Cursor */}
              {userCursor && (
                <div
                  className="pointer-events-none absolute -translate-x-1 -translate-y-1 transition-[left,top] duration-75"
                  style={{ left: `${userCursor.xPct}%`, top: `${userCursor.yPct}%` }}
                >
                  <span className="block h-3 w-3 rounded-full bg-emerald-400 border-2 border-white shadow" />
                </div>
              )}

              {/* User Last Click */}
              {userClick && Date.now() - userClick.at < 2500 && (
                <div
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-emerald-400 h-8 w-8"
                  style={{ left: `${userClick.xPct}%`, top: `${userClick.yPct}%` }}
                />
              )}
            </div>
          </div>
          <p className="text-[11px] opacity-60">
            Move cursor to guide user live. Click sends a ring in Guide Pointer mode, or clicks safe controls in Co-Click mode (passwords, billing, delete, and sign-out are blocked on user side).
          </p>
        </div>
      )}
    </div>
  );
}
