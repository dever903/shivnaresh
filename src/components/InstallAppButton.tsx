import { useEffect, useState } from 'react';
import { Download, PlusSquare, Share, X } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let cachedPromptEvent: BeforeInstallPromptEvent | null = null;
const promptListeners = new Set<(ev: BeforeInstallPromptEvent | null) => void>();

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    cachedPromptEvent = e as BeforeInstallPromptEvent;
    promptListeners.forEach((fn) => fn(cachedPromptEvent));
  });
  window.addEventListener('appinstalled', () => {
    cachedPromptEvent = null;
    promptListeners.forEach((fn) => fn(null));
  });
}

function isStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function InstallAppButton({
  className = '',
  compact = false,
}: {
  className?: string;
  compact?: boolean;
}) {
  const [installed, setInstalled] = useState(isStandaloneMode);
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(cachedPromptEvent);
  const [showGuide, setShowGuide] = useState(false);

  useEffect(() => {
    const onChange = (ev: BeforeInstallPromptEvent | null) => {
      setDeferredPrompt(ev);
      if (isStandaloneMode()) setInstalled(true);
    };
    promptListeners.add(onChange);
    const mq = window.matchMedia?.('(display-mode: standalone)');
    const onMq = (e: MediaQueryListEvent) => {
      if (e.matches) setInstalled(true);
    };
    mq?.addEventListener?.('change', onMq);
    return () => {
      promptListeners.delete(onChange);
      mq?.removeEventListener?.('change', onMq);
    };
  }, []);

  if (installed) return null;

  const ios = isIosDevice();

  const handleClick = async () => {
    if (deferredPrompt) {
      try {
        await deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        if (choice.outcome === 'accepted') {
          setInstalled(true);
          cachedPromptEvent = null;
          setDeferredPrompt(null);
        }
        return;
      } catch {
        setShowGuide(true);
        return;
      }
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        className={
          className ||
          'inline-flex items-center gap-1.5 rounded-full border border-[#C9A468]/60 bg-[#263B32] px-3 py-1.5 text-[11px] font-semibold text-[#f5f0e7] hover:bg-[#1E3028] active:scale-[0.98] transition cursor-pointer whitespace-nowrap'
        }
        title="Install PixelJadu as a mobile app (Android & iOS)"
      >
        <Download className="h-3.5 w-3.5 shrink-0" />
        <span>{compact ? 'App' : 'Install App'}</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-[200] flex items-end sm:items-center justify-center bg-black/75 p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-white/15 bg-[#121417] p-5 text-[#F5F2EC] shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <img src="/pwa-192.png" alt="PixelJadu" className="h-10 w-10 rounded-xl border border-white/15" />
                <div>
                  <h3 className="text-sm font-semibold">Install PixelJadu App</h3>
                  <p className="text-[11px] text-white/60">
                    {ios ? 'iPhone / iPad (Safari)' : 'Android / Chrome / Desktop'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="rounded-lg p-1 text-white/60 hover:bg-white/10 hover:text-white cursor-pointer"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {ios ? (
              <ol className="space-y-2.5 text-xs text-white/85">
                <li className="flex items-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5">
                  <Share className="h-4 w-4 shrink-0 text-[#C9A468]" />
                  <span>1. Tap <strong>Share</strong> at the bottom of Safari</span>
                </li>
                <li className="flex items-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5">
                  <PlusSquare className="h-4 w-4 shrink-0 text-[#C9A468]" />
                  <span>2. Select <strong>Add to Home Screen</strong></span>
                </li>
                <li className="flex items-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5">
                  <Download className="h-4 w-4 shrink-0 text-[#C9A468]" />
                  <span>3. Tap <strong>Add</strong> — PixelJadu opens full-screen</span>
                </li>
              </ol>
            ) : (
              <ol className="space-y-2.5 text-xs text-white/85">
                <li className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5">
                  1. Open browser menu (<strong>⋮</strong>) in Chrome / Edge
                </li>
                <li className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5">
                  2. Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>
                </li>
                <li className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5">
                  3. Launch directly from your home screen with zero address bar
                </li>
              </ol>
            )}

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full rounded-xl bg-[#C9A468] py-2.5 text-xs font-semibold text-[#1A1408] hover:brightness-105 active:scale-[0.98] transition cursor-pointer"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
}
