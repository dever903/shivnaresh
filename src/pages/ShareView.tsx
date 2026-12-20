import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Maximize2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { getApiUrl, resolveImageUrl } from '../lib/api';
import { ThemeToggle, useTheme } from '../lib/theme';

type ShareItem = {
  id?: string;
  url: string;
  title?: string;
};

type SharePayload = {
  token: string;
  items: ShareItem[];
  createdAt?: number;
};

function sanitizeFilename(name: string, index: number, url: string): string {
  const base = (name || `shutterbug-${index + 1}`)
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '') || `shutterbug-${index + 1}`;
  if (/\.(png|jpe?g|webp|gif|avif)$/i.test(base)) return base;
  const match = url.split('?')[0].match(/\.(png|jpe?g|webp|gif|avif)$/i);
  return `${base}${match ? match[0].toLowerCase() : '.png'}`;
}

export default function ShareView({ token: tokenProp }: { token?: string }) {
  const { theme, toggleTheme } = useTheme();
  const isLight = theme === 'light';

  const token =
    tokenProp ||
    (typeof window !== 'undefined'
      ? decodeURIComponent(window.location.pathname.replace(/^\/share\/?/, '').split('/')[0] || '')
      : '');

  const [data, setData] = useState<SharePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [downloadingIdx, setDownloadingIdx] = useState<number | null>(null);
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    if (!token) {
      setError('Invalid share link.');
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError('');

    fetch(getApiUrl(`/api/share-links/${encodeURIComponent(token)}`), {
      method: 'GET',
      cache: 'default',
    })
      .then(async (res) => {
        if (res.status === 404) throw new Error('This share link was not found or has been removed.');
        if (!res.ok) throw new Error('Unable to load shared images right now.');
        return (await res.json()) as SharePayload;
      })
      .then((payload) => {
        if (cancelled) return;
        const items = Array.isArray(payload?.items)
          ? payload.items.filter((item) => item && typeof item.url === 'string' && item.url.trim())
          : [];
        if (!items.length) {
          setError('No images found in this share link.');
        } else {
          setData({ ...payload, items });
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Unable to load shared images.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  const items = data?.items ?? [];

  const handleCopyLink = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      const input = document.createElement('input');
      input.value = window.location.href;
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      document.body.removeChild(input);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }
  }, []);

  const handleDownload = useCallback(async (item: ShareItem, index: number) => {
    const url = resolveImageUrl(item.url);
    if (!url) return;
    const filename = sanitizeFilename(item.title || '', index, url);
    setDownloadingIdx(index);
    try {
      const res = await fetch(url, { mode: 'cors' });
      if (!res.ok) throw new Error('Fetch failed');
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer');
    } finally {
      setDownloadingIdx((prev) => (prev === index ? null : prev));
    }
  }, []);

  const openLightbox = (index: number) => {
    setZoom(1);
    setLightboxIdx(index);
  };

  const closeLightbox = () => {
    setLightboxIdx(null);
    setZoom(1);
  };

  useEffect(() => {
    if (lightboxIdx === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeLightbox();
      if (e.key === 'ArrowRight' && items.length > 1) {
        setZoom(1);
        setLightboxIdx((i) => (i === null ? null : (i + 1) % items.length));
      }
      if (e.key === 'ArrowLeft' && items.length > 1) {
        setZoom(1);
        setLightboxIdx((i) => (i === null ? null : (i - 1 + items.length) % items.length));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxIdx, items.length]);

  const createdLabel =
    data?.createdAt && Number.isFinite(data.createdAt)
      ? new Date(data.createdAt).toLocaleDateString(undefined, {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        })
      : '';

  const activeItem = lightboxIdx !== null ? items[lightboxIdx] : null;
  const activeUrl = activeItem ? resolveImageUrl(activeItem.url) : '';

  return (
    <div
      className={`min-h-screen flex flex-col transition-colors ${
        isLight
          ? 'bg-[#756357] text-[#F5F0E7]'
          : 'bg-[var(--ink-0,#0C0C0E)] text-[var(--text-hi,#F5F2EC)]'
      }`}
    >
      <header
        className={`sticky top-0 z-40 border-b backdrop-blur-md ${
          isLight
            ? 'border-[#C9A468]/30 bg-[#756357]/90'
            : 'border-white/10 bg-[var(--ink-0,#0C0C0E)]/90'
        }`}
      >
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 sm:px-6 py-3.5">
          <a
            href="/"
            className="flex items-center gap-2.5 min-w-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent,#C9A468)]"
          >
            <img
              src="/shutterbug-logo.png"
              alt="Shutterbug"
              className="h-8 w-auto shrink-0 object-contain rounded-sm"
            />
            <span className="truncate text-sm font-semibold tracking-wider">Shutterbug</span>
            <span
              className={`hidden sm:inline-block rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                isLight
                  ? 'border-[#C9A468]/30 bg-[#263B32] text-[#E7CFA4]'
                  : 'border-white/15 bg-white/5 text-white/70'
              }`}
            >
              Shared View
            </span>
          </a>

          <div className="flex items-center gap-2 shrink-0">
            {items.length > 0 && (
              <button
                type="button"
                onClick={handleCopyLink}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent,#C9A468)] ${
                  isLight
                    ? 'border-[#C9A468]/35 bg-[#5E4F45] text-[#F5F0E7] hover:bg-[#4A3E36]'
                    : 'border-white/15 bg-white/5 text-white/90 hover:bg-white/10'
                }`}
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copied ? 'Copied' : 'Copy link'}</span>
              </button>
            )}
            <ThemeToggle theme={theme} toggleTheme={toggleTheme} />
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 sm:px-6 py-8 sm:py-10">
        {loading && (
          <div className="space-y-6">
            <div className="h-6 w-48 animate-pulse rounded bg-white/10" />
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {[0, 1, 2].map((n) => (
                <div
                  key={n}
                  className="aspect-[3/4] animate-pulse rounded-xl border border-white/10 bg-white/5"
                />
              ))}
            </div>
          </div>
        )}

        {!loading && error && (
          <div
            className={`mx-auto max-w-md rounded-2xl border p-8 text-center space-y-4 ${
              isLight
                ? 'border-[#C9A468]/30 bg-[#5E4F45]'
                : 'border-white/10 bg-[var(--ink-1,#141418)]'
            }`}
          >
            <h1 className="text-lg font-semibold">Link unavailable</h1>
            <p className="text-sm opacity-75">{error}</p>
            <a
              href="/"
              className="inline-flex items-center justify-center rounded-lg bg-[var(--accent,#C9A468)] px-4 py-2 text-xs font-semibold text-[var(--accent-ink,#1A1408)] transition-opacity hover:opacity-90"
            >
              Go to Shutterbug
            </a>
          </div>
        )}

        {!loading && !error && items.length > 0 && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h1 className="text-xl sm:text-2xl font-medium tracking-tight">
                  {items.length === 1
                    ? items[0].title || 'Shared Image'
                    : `${items.length} Shared Images`}
                </h1>
                <p className="mt-1 text-xs opacity-70">
                  Shared via Shutterbug{createdLabel ? ` · ${createdLabel}` : ''}
                </p>
              </div>
            </div>

            <div
              className={
                items.length === 1
                  ? 'mx-auto max-w-2xl'
                  : 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5'
              }
            >
              {items.map((item, idx) => {
                const imgUrl = resolveImageUrl(item.url);
                const label = item.title || `Image ${idx + 1}`;
                const isDownloading = downloadingIdx === idx;

                return (
                  <article
                    key={item.id || `${idx}-${item.url}`}
                    className={`overflow-hidden rounded-xl border transition-colors ${
                      isLight
                        ? 'border-[#C9A468]/30 bg-[#5E4F45]'
                        : 'border-white/10 bg-[var(--ink-1,#141418)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => openLightbox(idx)}
                      aria-label={`Preview ${label}`}
                      className="group relative block w-full overflow-hidden bg-black/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent,#C9A468)]"
                    >
                      <img
                        src={imgUrl}
                        alt={label}
                        loading={idx < 3 ? 'eager' : 'lazy'}
                        className={`w-full object-contain transition-transform duration-300 group-hover:scale-[1.015] ${
                          items.length === 1 ? 'max-h-[72vh]' : 'aspect-[4/5]'
                        }`}
                      />
                      <span className="pointer-events-none absolute right-2.5 top-2.5 inline-flex h-8 w-8 items-center justify-center rounded-lg bg-black/60 text-white opacity-0 transition-opacity group-hover:opacity-100">
                        <Maximize2 className="h-4 w-4" />
                      </span>
                    </button>

                    <div
                      className={`flex items-center justify-between gap-2 border-t px-3.5 py-2.5 ${
                        isLight ? 'border-[#C9A468]/20' : 'border-white/10'
                      }`}
                    >
                      <span className="truncate text-xs font-medium opacity-90">{label}</span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => openLightbox(idx)}
                          title="Zoom preview"
                          className={`inline-flex items-center justify-center rounded-lg border p-1.5 text-xs transition-colors ${
                            isLight
                              ? 'border-[#C9A468]/30 hover:bg-[#4A3E36]'
                              : 'border-white/15 hover:bg-white/10'
                          }`}
                        >
                          <ZoomIn className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isDownloading}
                          onClick={() => handleDownload(item, idx)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent,#C9A468)] px-2.5 py-1.5 text-xs font-semibold text-[var(--accent-ink,#1A1408)] transition-opacity hover:opacity-90 disabled:opacity-60"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>{isDownloading ? 'Saving…' : 'Download'}</span>
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        )}
      </main>

      <footer
        className={`border-t py-5 text-center text-xs opacity-65 ${
          isLight ? 'border-[#C9A468]/25' : 'border-white/10'
        }`}
      >
        &copy; {new Date().getFullYear()} Shutterbug Studio
      </footer>

      {activeItem && lightboxIdx !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={activeItem.title || 'Image preview'}
          className="fixed inset-0 z-50 flex flex-col bg-black/92 text-white backdrop-blur-sm"
          onClick={closeLightbox}
        >
          <div
            className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="truncate text-xs sm:text-sm font-medium">
              {activeItem.title || `Image ${lightboxIdx + 1}`}
              {items.length > 1 ? ` (${lightboxIdx + 1} / ${items.length})` : ''}
            </span>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(1, Number((z - 0.5).toFixed(1))))}
                disabled={zoom <= 1}
                aria-label="Zoom out"
                className="rounded-lg border border-white/15 bg-white/5 p-1.5 hover:bg-white/10 disabled:opacity-40"
              >
                <ZoomOut className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setZoom(1)}
                className="min-w-[3.2rem] rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-xs font-mono hover:bg-white/10"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(3, Number((z + 0.5).toFixed(1))))}
                disabled={zoom >= 3}
                aria-label="Zoom in"
                className="rounded-lg border border-white/15 bg-white/5 p-1.5 hover:bg-white/10 disabled:opacity-40"
              >
                <ZoomIn className="h-4 w-4" />
              </button>
              <a
                href={activeUrl}
                target="_blank"
                rel="noopener noreferrer"
                title="Open original"
                className="rounded-lg border border-white/15 bg-white/5 p-1.5 hover:bg-white/10"
              >
                <ExternalLink className="h-4 w-4" />
              </a>
              <button
                type="button"
                onClick={() => handleDownload(activeItem, lightboxIdx)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent,#C9A468)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-ink,#1A1408)] hover:opacity-90"
              >
                <Download className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Download</span>
              </button>
              <button
                type="button"
                onClick={closeLightbox}
                aria-label="Close preview"
                className="rounded-lg border border-white/15 bg-white/5 p-1.5 hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div
            className="relative flex flex-1 items-center justify-center overflow-auto p-4"
            onClick={closeLightbox}
          >
            {items.length > 1 && (
              <button
                type="button"
                aria-label="Previous image"
                onClick={(e) => {
                  e.stopPropagation();
                  setZoom(1);
                  setLightboxIdx((lightboxIdx - 1 + items.length) % items.length);
                }}
                className="absolute left-3 top-1/2 z-10 -translate-y-1/2 rounded-full border border-white/20 bg-black/60 p-2 hover:bg-black/80"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
            )}

            <img
              src={activeUrl}
              alt={activeItem.title || `Image ${lightboxIdx + 1}`}
              onClick={(e) => {
                e.stopPropagation();
                setZoom((z) => (z === 1 ? 2 : 1));
              }}
              style={{ transform: `scale(${zoom})`, transformOrigin: 'center center' }}
              className={`max-h-[82vh] max-w-[92vw] object-contain transition-transform duration-200 select-none ${
                zoom > 1 ? 'cursor-zoom-out' : 'cursor-zoom-in'
              }`}
            />

            {items.length > 1 && (
              <button
                type="button"
                aria-label="Next image"
                onClick={(e) => {
                  e.stopPropagation();
                  setZoom(1);
                  setLightboxIdx((lightboxIdx + 1) % items.length);
                }}
                className="absolute right-3 top-1/2 z-10 -translate-y-1/2 rounded-full border border-white/20 bg-black/60 p-2 hover:bg-black/80"
              >
                <ChevronRight className="h-5 w-5" />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
