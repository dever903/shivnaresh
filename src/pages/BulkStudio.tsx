import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  ArrowLeft,
  Check,
  Download,
  Eraser,
  ExternalLink,
  FolderArchive,
  FolderOpen,
  Image as ImageIcon,
  Palette,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { getToken, uploadDirectToCloudinaryWithThumb } from '../lib/api';
import {
  idbDeleteItems,
  idbGetAllItems,
  idbPutItems,
  type BulkFolder,
  type StoredBulkItem,
} from '../lib/bulkIdb';
import { removeGeminiWatermarkInBrowser } from '../lib/geminiWatermark';
import { replaceBackgroundWithAI, type BgAiQuality } from '../lib/aiBgRemove';
import { InstallAppButton } from '../components/InstallAppButton';

const Design = lazy(() => import('./Design'));

type BulkItem = Omit<StoredBulkItem, 'blob'> & {
  blob: Blob;
  url: string;
  thumbUrl?: string;
};

type BulkTab = 'upload' | 'watermark' | 'bg' | 'erase' | 'mysets';

const FOLDERS: Array<{ id: BulkFolder; label: string; short: string }> = [
  { id: 'ready', label: '1. Ready to Use', short: 'Ready' },
  { id: 'generated', label: '2. Generated', short: 'Generated' },
  { id: 'edited', label: '3. Edited', short: 'Edited' },
  { id: 'watermark', label: 'Watermark Cleaned', short: 'Clean WM' },
  { id: 'bg', label: 'BG Replaced', short: 'BG Done' },
  { id: 'originals', label: 'Originals / Uploaded', short: 'Original' },
  { id: 'bin', label: 'Recycle Bin', short: 'Bin' },
];

const BG_PRESETS = [
  { id: 'demo-grey', label: 'Demo Grey (#8D8D8D)', hex: '#8D8D8D', transparent: false },
  { id: 'demo-light', label: 'Demo Light (#C5CAD4)', hex: '#C5CAD4', transparent: false },
  { id: 'white', label: 'Pure White', hex: '#FFFFFF', transparent: false },
  { id: 'light-grey', label: 'Light Grey', hex: '#E5E7EB', transparent: false },
  { id: 'cream', label: 'Warm Cream', hex: '#F5F0E7', transparent: false },
  { id: 'charcoal', label: 'Studio Dark', hex: '#1F2124', transparent: false },
  { id: 'black', label: 'Pure Black', hex: '#000000', transparent: false },
  { id: 'transparent', label: 'Transparent PNG', hex: 'transparent', transparent: true },
] as const;

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|bmp|gif)$/i;

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0').slice(0, 6);
  return [
    parseInt(full.slice(0, 2), 16) || 255,
    parseInt(full.slice(2, 4), 16) || 255,
    parseInt(full.slice(4, 6), 16) || 255,
  ];
}

function loadBlobImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      reject(new Error('Could not decode image'));
    };
    img.src = objUrl;
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(new Error('File read failed'));
    r.readAsDataURL(blob);
  });
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  return await res.blob();
}

function toStoredItem(it: BulkItem): StoredBulkItem {
  const { url: _unused, thumbUrl: _unusedThumb, ...rest } = it;
  return rest;
}

/** Generate a tiny WebP preview (~25-45 KB) so card grids don't decode multi-MB lossless PNGs. */
async function createSmallThumbBlob(blob: Blob, maxDim = 360, quality = 0.85): Promise<Blob | undefined> {
  try {
    const img = await loadBlobImage(blob);
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h || Math.max(w, h) <= maxDim) return undefined;
    const s = maxDim / Math.max(w, h);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * s));
    c.height = Math.max(1, Math.round(h * s));
    const ctx = c.getContext('2d');
    if (!ctx) return undefined;
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const out = await new Promise<Blob | null>((r) => c.toBlob((b) => r(b), 'image/webp', quality));
    c.width = 0;
    c.height = 0;
    return out || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Keep transparent images as lossless PNG; convert heavy solid-background images to HD WebP
 * capped near `maxBytes` (default ~700 KB) with zero visible quality loss.
 */
async function prepareLiveUploadBlob(blob: Blob, maxBytes = 700 * 1024): Promise<{ blob: Blob; ext: string }> {
  const origExt = blob.type.includes('jpeg') ? 'jpg' : blob.type.includes('webp') ? 'webp' : 'png';
  if (blob.size <= maxBytes && (origExt === 'webp' || origExt === 'jpg')) {
    return { blob, ext: origExt };
  }
  try {
    const img = await loadBlobImage(blob);
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) return { blob, ext: origExt };

    // Sample alpha across image: keep lossless PNG if ANY pixel is transparent
    const sCanvas = document.createElement('canvas');
    const sampleScale = Math.min(1, 256 / Math.max(w, h));
    sCanvas.width = Math.max(1, Math.round(w * sampleScale));
    sCanvas.height = Math.max(1, Math.round(h * sampleScale));
    const sCtx = sCanvas.getContext('2d', { willReadFrequently: true });
    if (sCtx) {
      sCtx.drawImage(img, 0, 0, sCanvas.width, sCanvas.height);
      const sd = sCtx.getImageData(0, 0, sCanvas.width, sCanvas.height).data;
      let hasAlpha = false;
      for (let i = 3; i < sd.length; i += 4) {
        if (sd[i] < 250) { hasAlpha = true; break; }
      }
      sCanvas.width = 0;
      sCanvas.height = 0;
      if (hasAlpha) return { blob, ext: 'png' };
    }

    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) return { blob, ext: origExt };
    ctx.drawImage(img, 0, 0, w, h);

    let best: Blob | null = null;
    for (const q of [0.94, 0.90, 0.86, 0.82]) {
      const candidate = await new Promise<Blob | null>((r) => c.toBlob((b) => r(b), 'image/webp', q));
      if (!candidate) continue;
      best = candidate;
      if (candidate.size <= maxBytes) break;
    }
    c.width = 0;
    c.height = 0;
    if (best && best.size < blob.size) return { blob: best, ext: 'webp' };
  } catch { }
  return { blob, ext: origExt };
}

/**
 * Chroma-safe border BFS background replacement (runs 100% on user's own PC in browser Canvas).
 * Preserves original garment hues while replacing only connected studio backdrop pixels.
 */
async function replaceBackgroundLossless(
  sourceBlob: Blob,
  opts: { targetHex: string; transparent: boolean; tolerance: number; feather: number }
): Promise<{ blob: Blob; width: number; height: number }> {
  const img = await loadBlobImage(sourceBlob);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas context unavailable');
  ctx.drawImage(img, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;

  // Sample TOP-LEFT & TOP-RIGHT studio backdrop bands independently (never polluted by shoes/floor/legs)
  const samplePatch = (xStart: number, xEnd: number, yEnd: number): Array<[number, number, number]> => {
    const out: Array<[number, number, number]> = [];
    const xs = Math.max(1, Math.floor((xEnd - xStart) / 14));
    const ys = Math.max(1, Math.floor(yEnd / 14));
    for (let y = 2; y < yEnd; y += ys) {
      for (let x = xStart; x < xEnd; x += xs) {
        const p = (y * w + x) * 4;
        if (d[p + 3] > 200) out.push([d[p], d[p + 1], d[p + 2]]);
      }
    }
    return out;
  };
  const bandW = Math.max(12, Math.floor(w * 0.14));
  const bandH = Math.max(12, Math.floor(h * 0.22));
  const leftPts = samplePatch(2, bandW, bandH);
  const rightPts = samplePatch(Math.max(0, w - bandW), w - 2, bandH);
  const medianRgb = (pts: Array<[number, number, number]>) => {
    const rs = pts.map((s) => s[0]).sort((a, b) => a - b);
    const gs = pts.map((s) => s[1]).sort((a, b) => a - b);
    const bs = pts.map((s) => s[2]).sort((a, b) => a - b);
    const m = Math.floor(pts.length / 2);
    const r = rs[m], g = gs[m], b = bs[m];
    let mad = 0;
    for (let i = 0; i < pts.length; i++) mad += Math.hypot(pts[i][0] - r, pts[i][1] - g, pts[i][2] - b);
    return { r, g, b, mad: pts.length ? mad / pts.length : 999 };
  };
  const candidates = [leftPts, rightPts].filter((p) => p.length > 0).map(medianRgb).sort((a, b) => a.mad - b.mad);
  const bgR = candidates[0]?.r ?? 255;
  const bgG = candidates[0]?.g ?? 255;
  const bgB = candidates[0]?.b ?? 255;

  const bgRG = bgR - bgG;
  const bgGB = bgG - bgB;
  // Soft vignette-safe thresholds so studio lighting gradients & floor shadows get cleared cleanly
  const rgbThresh = Math.max(18, Math.min(130, opts.tolerance * 1.45));
  const chromaThresh = Math.max(10, Math.min(48, Math.round(opts.tolerance * 0.45)));
  const stepThresh = Math.max(18, Math.round(opts.tolerance * 0.85));

  const n = w * h;
  const visited = new Uint8Array(n);
  const bgMask = new Uint8Array(n);
  const queue = new Int32Array(n);
  let qHead = 0;
  let qTail = 0;

  const isBgColor = (idx: number): boolean => {
    const p = idx * 4;
    if (d[p + 3] < 20) return true;
    const r = d[p], g = d[p + 1], b = d[p + 2];
    if (Math.hypot(r - bgR, g - bgG, b - bgB) > rgbThresh) return false;
    return Math.abs((r - g) - bgRG) <= chromaThresh && Math.abs((g - b) - bgGB) <= chromaThresh;
  };

  const canStep = (fromIdx: number, toIdx: number): boolean => {
    if (!isBgColor(toIdx)) return false;
    const p1 = fromIdx * 4, p2 = toIdx * 4;
    return Math.hypot(d[p1] - d[p2], d[p1 + 1] - d[p2 + 1], d[p1 + 2] - d[p2 + 2]) <= stepThresh;
  };

  const seed = (x: number, y: number) => {
    const idx = y * w + x;
    if (!visited[idx] && isBgColor(idx)) {
      visited[idx] = 1;
      bgMask[idx] = 1;
      queue[qTail++] = idx;
    }
  };

  for (let x = 0; x < w; x++) { seed(x, 0); if (h > 1) seed(x, h - 1); }
  for (let y = 1; y < h - 1; y++) { seed(0, y); if (w > 1) seed(w - 1, y); }

  while (qHead < qTail) {
    const idx = queue[qHead++];
    const x = idx % w;
    const y = (idx - x) / w;
    if (x > 0) { const ni = idx - 1; if (!visited[ni] && canStep(idx, ni)) { visited[ni] = 1; bgMask[ni] = 1; queue[qTail++] = ni; } }
    if (x < w - 1) { const ni = idx + 1; if (!visited[ni] && canStep(idx, ni)) { visited[ni] = 1; bgMask[ni] = 1; queue[qTail++] = ni; } }
    if (y > 0) { const ni = idx - w; if (!visited[ni] && canStep(idx, ni)) { visited[ni] = 1; bgMask[ni] = 1; queue[qTail++] = ni; } }
    if (y < h - 1) { const ni = idx + w; if (!visited[ni] && canStep(idx, ni)) { visited[ni] = 1; bgMask[ni] = 1; queue[qTail++] = ni; } }
  }

  const [tr, tg, tb] = opts.transparent ? [0, 0, 0] : hexToRgb(opts.targetHex);
  const fRad = Math.max(0, Math.min(3, Math.round(opts.feather)));

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const p = idx * 4;
      let bgWeight = bgMask[idx] ? 1 : 0;
      if (!bgWeight && fRad > 0) {
        let hits = 0, total = 0;
        for (let dy = -fRad; dy <= fRad; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -fRad; dx <= fRad; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= w) continue;
            if (bgMask[ny * w + nx]) hits++;
            total++;
          }
        }
        if (hits > 0) bgWeight = Math.min(0.85, hits / total);
      }
      if (bgWeight <= 0) continue;
      if (opts.transparent) {
        d[p + 3] = Math.round(d[p + 3] * (1 - bgWeight));
      } else {
        const keep = 1 - bgWeight;
        d[p] = Math.round(d[p] * keep + tr * bgWeight);
        d[p + 1] = Math.round(d[p + 1] * keep + tg * bgWeight);
        d[p + 2] = Math.round(d[p + 2] * keep + tb * bgWeight);
        d[p + 3] = 255;
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed'))), 'image/png');
  });
  canvas.width = 0;
  canvas.height = 0;
  return { blob, width: w, height: h };
}

export default function BulkStudio() {
  const [tab, setTab] = useState<BulkTab>('upload');
  const [visitedEraseTab, setVisitedEraseTab] = useState(false);
  const [eraseTargetUrl, setEraseTargetUrl] = useState<string | null>(null);
  const [eraseTargetName, setEraseTargetName] = useState<string>('edited-image.png');

  const [items, setItems] = useState<BulkItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [activeFolder, setActiveFolder] = useState<BulkFolder>('originals');
  const [syncFolder, setSyncFolder] = useState<'edited' | 'ready' | 'generated'>('edited');
  const [previewItem, setPreviewItem] = useState<BulkItem | null>(null);
  const [hydrating, setHydrating] = useState(true);

  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ label: string; current: number; total: number } | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [gwrLocalAvailable, setGwrLocalAvailable] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const dragDepthRef = useRef(0);

  // BG Replace controls
  const [bgEngine, setBgEngine] = useState<'ai' | 'color-key'>('ai');
  const [bgAiQuality, setBgAiQuality] = useState<BgAiQuality>('pro');
  const [studioLighting, setStudioLighting] = useState<boolean>(true);
  const [targetHex, setTargetHex] = useState('#8D8D8D');
  const [transparentBg, setTransparentBg] = useState(false);
  const [tolerance, setTolerance] = useState(42);
  const [feather, setFeather] = useState(1);

  const zipInputRef = useRef<HTMLInputElement>(null);
  const imgInputRef = useRef<HTMLInputElement>(null);
  const itemsRef = useRef<BulkItem[]>([]);
  itemsRef.current = items;

  const apiBase = useMemo(() => {
    if (typeof window !== 'undefined' && /^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname)) {
      return ''; // Always use local Vite /api proxy on localhost — never accidentally hit remote Render
    }
    return (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');
  }, []);

  // Load saved local My Sets from IndexedDB on mount (persists across F5 — 0 cloud cost)
  useEffect(() => {
    let cancelled = false;
    idbGetAllItems()
      .then((stored) => {
        if (cancelled) return;
        const hydrated: BulkItem[] = stored.map((s) => ({
          ...s,
          url: URL.createObjectURL(s.blob),
          thumbUrl: s.thumbBlob ? URL.createObjectURL(s.thumbBlob) : undefined,
        }));
        setItems(hydrated);
      })
      .finally(() => {
        if (!cancelled) setHydrating(false);
      });
    return () => {
      cancelled = true;
      for (const it of itemsRef.current) {
        try { URL.revokeObjectURL(it.url); } catch { }
        if (it.thumbUrl) { try { URL.revokeObjectURL(it.thumbUrl); } catch { } }
      }
    };
  }, []);

  // Check if local PC has `gwr` CLI installed (never invokes cloud server processing)
  useEffect(() => {
    const isLocal = typeof window !== 'undefined' && /^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname);
    if (!isLocal) return;
    fetch(`${apiBase}/api/bulk/gwr-status`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.available) setGwrLocalAvailable(true);
      })
      .catch(() => { });
  }, [apiBase]);

  useEffect(() => {
    if (tab === 'erase' && !visitedEraseTab) setVisitedEraseTab(true);
  }, [tab, visitedEraseTab]);

  const flash = (msg: string) => {
    setNotice(msg);
    setError('');
    setTimeout(() => setNotice((cur) => (cur === msg ? '' : cur)), 5000);
  };

  const folderCounts = useMemo(() => {
    const counts: Record<BulkFolder, number> = {
      ready: 0, generated: 0, edited: 0, watermark: 0, bg: 0, originals: 0, bin: 0,
    };
    for (const it of items) counts[it.folder] = (counts[it.folder] || 0) + 1;
    return counts;
  }, [items]);

  const visibleFolderItems = useMemo(
    () => items.filter((it) => it.folder === activeFolder),
    [items, activeFolder]
  );

  const nonBinItems = useMemo(() => items.filter((it) => it.folder !== 'bin'), [items]);
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const addItemsPersisted = async (newItems: BulkItem[]) => {
    if (newItems.length === 0) return;
    // Generate small card preview thumbs so grids don't decode full lossless PNGs
    for (const it of newItems) {
      if (!it.thumbBlob) {
        const tb = await createSmallThumbBlob(it.blob);
        if (tb) {
          it.thumbBlob = tb;
          it.thumbUrl = URL.createObjectURL(tb);
        }
      }
    }
    try {
      await idbPutItems(newItems.map(toStoredItem));
      setItems((prev) => [...newItems, ...prev]);
    } catch (err: any) {
      setItems((prev) => [...newItems, ...prev]);
      const msg = err?.name === 'QuotaExceededError'
        ? 'Browser storage full — items kept in this tab only! Download ZIP or clear Recycle Bin before refreshing.'
        : `Could not save locally (${err?.message || 'storage error'}) — kept in memory for this tab only.`;
      setError(msg);
      throw new Error(msg);
    }
  };

  const moveItemsToFolder = async (ids: string[], targetFolder: BulkFolder) => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    const updated: StoredBulkItem[] = [];
    const nextList = items.map((it) => {
      if (!idSet.has(it.id)) return it;
      const next: BulkItem = {
        ...it,
        prevFolder: targetFolder === 'bin' ? (it.folder === 'bin' ? it.prevFolder : it.folder) : undefined,
        folder: targetFolder,
      };
      updated.push(toStoredItem(next));
      return next;
    });
    try {
      await idbPutItems(updated);
      setItems(nextList);
      setSelectedIds([]);
    } catch (err: any) {
      setError(`Could not move items in local storage: ${err?.message || 'quota exceeded'}`);
    }
  };

  const restoreFromBin = async (ids: string[]) => {
    const idSet = new Set(ids);
    const updated: StoredBulkItem[] = [];
    const nextList = items.map((it) => {
      if (!idSet.has(it.id) || it.folder !== 'bin') return it;
      const next: BulkItem = { ...it, folder: it.prevFolder || 'originals', prevFolder: undefined };
      updated.push(toStoredItem(next));
      return next;
    });
    try {
      await idbPutItems(updated);
      setItems(nextList);
      setSelectedIds([]);
    } catch (err: any) {
      setError(`Could not restore items in local storage: ${err?.message || 'quota exceeded'}`);
    }
  };

  const permanentDelete = async (ids: string[]) => {
    if (ids.length === 0) return;
    if (!window.confirm(`Permanently delete ${ids.length} selected local image${ids.length > 1 ? 's' : ''} from this device? This cannot be undone.`)) {
      return;
    }
    const idSet = new Set(ids);
    try {
      await idbDeleteItems(ids);
      setItems((prev) => {
        prev.forEach((it) => {
          if (idSet.has(it.id)) {
            try { URL.revokeObjectURL(it.url); } catch { }
            if (it.thumbUrl) { try { URL.revokeObjectURL(it.thumbUrl); } catch { } }
          }
        });
        return prev.filter((it) => !idSet.has(it.id));
      });
      setSelectedIds([]);
      setPreviewItem((cur) => (cur && idSet.has(cur.id) ? null : cur));
      flash(`Permanently deleted ${ids.length} image${ids.length > 1 ? 's' : ''} from local storage.`);
    } catch (err: any) {
      setError(`Could not delete items from local storage: ${err?.message || 'delete failed'}`);
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const ingestBlobs = async (entries: Array<{ name: string; blob: Blob }>, label: string) => {
    if (entries.length === 0) return;
    setBusy(true);
    setError('');
    setProgress({ label, current: 0, total: entries.length });
    const created: BulkItem[] = [];
    try {
      for (let i = 0; i < entries.length; i++) {
        const { name, blob } = entries[i];
        try {
          const img = await loadBlobImage(blob);
          created.push({
            id: `orig_${Date.now().toString(36)}_${i}_${Math.random().toString(36).slice(2, 6)}`,
            name,
            url: URL.createObjectURL(blob),
            blob,
            folder: 'originals',
            badge: 'Original',
            width: img.naturalWidth || 0,
            height: img.naturalHeight || 0,
            createdAt: Date.now() + i,
          });
        } catch { }
        setProgress({ label, current: i + 1, total: entries.length });
        if (i % 4 === 3) await new Promise((r) => setTimeout(r, 0));
      }
      if (created.length > 0) {
        try {
          await addItemsPersisted(created);
          setSelectedIds(created.map((c) => c.id));
          flash(`Saved ${created.length} image${created.length > 1 ? 's' : ''} locally in Originals (refresh-safe, 0 cloud credits).`);
          setTab('watermark');
        } catch {
          setSelectedIds(created.map((c) => c.id));
          setTab('watermark');
        }
      } else {
        setError('No readable images found.');
      }
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const processZipFile = async (file: File) => {
    setBusy(true);
    setError('');
    setProgress({ label: `Extracting ${file.name} locally`, current: 0, total: 1 });
    try {
      const zip = await JSZip.loadAsync(file);
      const imageFiles = Object.values(zip.files)
        .filter((f) => !f.dir && !f.name.includes('__MACOSX') && IMAGE_EXT_RE.test(f.name))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      if (imageFiles.length === 0) {
        setError('No image files found inside this ZIP.');
        return;
      }
      const entries: Array<{ name: string; blob: Blob }> = [];
      for (let i = 0; i < imageFiles.length; i++) {
        const zf = imageFiles[i];
        const blob = await zf.async('blob');
        entries.push({ name: zf.name.split('/').pop() || zf.name, blob });
        setProgress({ label: `Extracting ${file.name} locally`, current: i + 1, total: imageFiles.length });
      }
      await ingestBlobs(entries, 'Saving images to your PC');
    } catch (err: any) {
      setError(err?.message || 'Failed to read ZIP file.');
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const handleZipUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await processZipFile(file);
  };

  const handleImageFilesUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length === 0) return;
    const sorted = files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    await ingestBlobs(sorted.map((f) => ({ name: f.name, blob: f })), 'Saving images to your PC');
  };

  const handleMixedDroppedFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    const zips = files.filter((f) => /\.zip$/i.test(f.name) || f.type === 'application/zip');
    const imgs = files
      .filter((f) => IMAGE_EXT_RE.test(f.name) || f.type.startsWith('image/'))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    for (const z of zips) await processZipFile(z);
    if (imgs.length > 0) {
      await ingestBlobs(imgs.map((f) => ({ name: f.name, blob: f })), 'Saving dropped images to your PC');
    }
    if (zips.length === 0 && imgs.length === 0) {
      setError('Drop .zip folders or PNG / JPEG / WebP image files.');
    }
  };

  const handleRunBulkWatermarkRemove = async () => {
    const targets = nonBinItems.filter((it) => selectedIdSet.has(it.id));
    if (targets.length === 0) {
      setError('Select at least one image first.');
      return;
    }
    setBusy(true);
    setError('');
    const engineLabel = gwrLocalAvailable ? 'local gwr CLI' : 'exact gwr browser engine';
    setProgress({ label: `Removing watermarks (${engineLabel})`, current: 0, total: targets.length });
    const outputs: BulkItem[] = [];
    let cleanedCount = 0;
    let skippedCount = 0;
    try {
      for (let i = 0; i < targets.length; i++) {
        const src = targets[i];
        let outBlob: Blob | null = null;
        let outW = src.width;
        let outH = src.height;
        let usedEngine = 'gwr';
        let wasApplied = true;

        if (gwrLocalAvailable) {
          try {
            const dataUrl = await blobToDataUrl(src.blob);
            const r = await fetch(`${apiBase}/api/bulk/remove-watermark`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ dataUrl, name: src.name }),
            });
            if (r.ok) {
              const json = await r.json().catch(() => null);
              if (json?.dataUrl) {
                outBlob = await dataUrlToBlob(json.dataUrl);
                usedEngine = 'gwr CLI';
              }
            }
          } catch { }
        }

        if (!outBlob) {
          const browserGwr = await removeGeminiWatermarkInBrowser(src.blob);
          outBlob = browserGwr.blob;
          outW = browserGwr.width;
          outH = browserGwr.height;
          wasApplied = browserGwr.applied;
          usedEngine = wasApplied ? `gwr (${browserGwr.passes}p)` : 'No WM';
        }

        if (wasApplied) cleanedCount++;
        else skippedCount++;

        const baseName = src.name.replace(/\.[^/.]+$/, '');
        outputs.push({
          id: `wm_${Date.now().toString(36)}_${i}_${Math.random().toString(36).slice(2, 6)}`,
          name: `${baseName}_clean.png`,
          url: URL.createObjectURL(outBlob),
          blob: outBlob,
          folder: 'watermark',
          sourceId: src.id,
          badge: `WM · ${usedEngine}`,
          width: outW,
          height: outH,
          createdAt: Date.now() + i,
        });
        setProgress({ label: `Removing watermarks (${engineLabel})`, current: i + 1, total: targets.length });
        await new Promise((r) => setTimeout(r, 0));
      }
      await addItemsPersisted(outputs);
      setSelectedIds(outputs.map((o) => o.id));
      setActiveFolder('watermark');
      setTab('mysets');
      flash(
        `Processed ${outputs.length} image${outputs.length > 1 ? 's' : ''} (${cleanedCount} watermark${cleanedCount === 1 ? '' : 's'} removed${skippedCount > 0 ? `, ${skippedCount} had no Gemini watermark` : ''}) → My Sets → Watermark Cleaned.`
      );
    } catch (err: any) {
      setError(err?.message || 'Watermark removal failed.');
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const handleRunBulkBgReplace = async () => {
    const targets = nonBinItems.filter((it) => selectedIdSet.has(it.id));
    if (targets.length === 0) {
      setError('Select at least one image first.');
      return;
    }
    setBusy(true);
    setError('');
    const engineLabel = bgEngine === 'ai' ? 'AI Cutout' : 'Color Key';
    const startedAt = Date.now();
    setProgress({ label: `Replacing backgrounds — ${engineLabel}`, current: 0, total: targets.length });
    const bgLabel = transparentBg ? 'Clear PNG' : targetHex.toUpperCase();
    const outputs: BulkItem[] = [];
    const itemById = new Map(items.map((it) => [it.id, it]));
    const resolveOriginalSource = (it: BulkItem): BulkItem => {
      // Never re-run BG cutout on an already BG-replaced output (causes blotches & double hood holes!)
      let cur: BulkItem = it;
      const seen = new Set<string>();
      while (cur.folder === 'bg' && cur.sourceId && !seen.has(cur.sourceId)) {
        seen.add(cur.id);
        const parent = itemById.get(cur.sourceId);
        if (!parent) break;
        cur = parent;
      }
      return cur;
    };

    try {
      for (let i = 0; i < targets.length; i++) {
        const picked = targets[i];
        const src = resolveOriginalSource(picked);
        const result = bgEngine === 'ai'
          ? await replaceBackgroundWithAI(src.blob, {
              targetHex,
              transparent: transparentBg,
              feather,
              quality: bgAiQuality,
              studioLighting,
              onStatus: (msg) => setProgress({ label: msg, current: i, total: targets.length }),
            })
          : await replaceBackgroundLossless(src.blob, {
              targetHex, transparent: transparentBg, tolerance, feather,
            });
        const { blob, width, height } = result;
        const baseName = src.name.replace(/\.[^/.]+$/, '');
        outputs.push({
          id: `bg_${Date.now().toString(36)}_${i}_${Math.random().toString(36).slice(2, 6)}`,
          name: `${baseName}-bg-${transparentBg ? 'clear' : targetHex.replace('#', '')}.png`,
          url: URL.createObjectURL(blob),
          blob,
          folder: 'bg',
          sourceId: src.id,
          badge: `${bgEngine === 'ai' ? 'AI' : 'Key'} · ${bgLabel}`,
          width,
          height,
          createdAt: Date.now() + i,
        });
        const done = i + 1;
        const elapsedSec = (Date.now() - startedAt) / 1000;
        const perImg = elapsedSec / done;
        const leftSec = Math.max(0, Math.round(perImg * (targets.length - done)));
        setProgress({
          label: `Replacing backgrounds — ${engineLabel}${done < targets.length ? ` (~${leftSec}s left)` : ''}`,
          current: done,
          total: targets.length,
        });
        await new Promise((r) => setTimeout(r, 0));
      }
      await addItemsPersisted(outputs);
      setSelectedIds(outputs.map((o) => o.id));
      setActiveFolder('bg');
      setTab('mysets');
      flash(`Created ${outputs.length} output${outputs.length > 1 ? 's' : ''} → saved in My Sets → BG Replaced (originals untouched).`);
    } catch (err: any) {
      setError(err?.message || 'Background replacement failed.');
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const handleOpenInEraseTab = async (item: BulkItem) => {
    try {
      const dataUrl = await blobToDataUrl(item.blob);
      setEraseTargetName(item.name);
      setEraseTargetUrl(dataUrl);
      setVisitedEraseTab(true);
      setTab('erase');
    } catch {
      setError('Could not load image into Erase / Replace tab.');
    }
  };

  const handleSaveEditedFromErase = async (dataUrl: string, origName: string) => {
    try {
      const blob = await dataUrlToBlob(dataUrl);
      const img = await loadBlobImage(blob);
      const base = origName.replace(/\.[^/.]+$/, '') || 'edited-image';
      const newItem: BulkItem = {
        id: `ed_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        name: `${base}_edited.png`,
        url: URL.createObjectURL(blob),
        blob,
        folder: 'edited',
        badge: 'Edited',
        width: img.naturalWidth || 0,
        height: img.naturalHeight || 0,
        createdAt: Date.now(),
      };
      await addItemsPersisted([newItem]);
      setActiveFolder('edited');
      flash(`Saved "${newItem.name}" to Bulk My Sets → 3. Edited.`);
    } catch {
      setError('Could not save edited image.');
    }
  };

  const handleDownloadSingle = (item: BulkItem) => {
    const a = document.createElement('a');
    a.href = item.url;
    a.download = item.name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleDownloadSelectedZip = async () => {
    const targets = items.filter((it) => selectedIdSet.has(it.id));
    if (targets.length === 0) {
      setError('Select at least one image to download.');
      return;
    }
    setBusy(true);
    setProgress({ label: 'Building ZIP locally', current: 0, total: targets.length });
    try {
      const zip = new JSZip();
      for (let i = 0; i < targets.length; i++) {
        zip.file(targets[i].name, targets[i].blob);
        setProgress({ label: 'Building ZIP locally', current: i + 1, total: targets.length });
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `pixeljadu-bulk-${Date.now().toString(36)}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      flash(`Downloaded ZIP with ${targets.length} lossless image${targets.length > 1 ? 's' : ''}.`);
    } catch (err: any) {
      setError(err?.message || 'Failed to build ZIP.');
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const handleSendToMainSite = async () => {
    const targets = items.filter((it) => selectedIdSet.has(it.id) && it.folder !== 'bin');
    if (targets.length === 0) {
      setError('Select images to send to live My Sets.');
      return;
    }
    const token = getToken();
    if (!token) {
      setError('Sign in on the main website first to sync outputs into live My Sets.');
      return;
    }
    setBusy(true);
    setError('');
    setProgress({ label: `Sending to Live My Sets (${syncFolder})`, current: 0, total: targets.length });
    const sentIds: string[] = [];
    const maxBytes = syncFolder === 'ready' ? 700 * 1024 : 500 * 1024;
    try {
      for (let i = 0; i < targets.length; i++) {
        const it = targets[i];
        const prepared = await prepareLiveUploadBlob(it.blob, maxBytes);
        const uploadName = `${it.name.replace(/\.[^/.]+$/, '')}.${prepared.ext}`;
        let finalUrl = '';
        let thumbUrl = '';

        if (syncFolder === 'ready') {
          // Send Ready to Use straight to backend -> Storage 2 (B2) at max quality (0 wasted Cloudinary credits)
          finalUrl = await blobToDataUrl(prepared.blob);
        } else {
          const direct = await uploadDirectToCloudinaryWithThumb(prepared.blob, 'bulk-studio');
          if (direct?.url) {
            finalUrl = direct.url;
            thumbUrl = direct.thumbUrl || '';
          } else {
            const dataUrl = await blobToDataUrl(prepared.blob);
            const upRes = await fetch(`${apiBase}/api/upload`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify({ dataUrl, kind: 'cloth', name: uploadName, skipTempRecord: true, sync: true }),
            });
            if (!upRes.ok) continue;
            const up = await upRes.json().catch(() => null);
            finalUrl = up?.url || '';
          }
        }
        if (!finalUrl) continue;

        const genRes = await fetch(`${apiBase}/api/user/generations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            type: 'image',
            url: finalUrl,
            ...(thumbUrl ? { thumbUrl } : {}),
            title: it.name.replace(/\.[^/.]+$/, ''),
            prompt: `Bulk Studio (${it.badge || it.folder})`,
            folder: syncFolder,
            isEdited: syncFolder === 'edited',
          }),
        });
        if (!genRes.ok) continue;
        sentIds.push(it.id);
        setProgress({ label: `Sending to Live My Sets (${syncFolder})`, current: i + 1, total: targets.length });
      }
      if (sentIds.length > 0) {
        // Remove confirmed-sent items from local Bulk Studio storage so nothing is duplicated or wasted
        const sentSet = new Set(sentIds);
        await idbDeleteItems(sentIds).catch(() => {});
        setItems((prev) => {
          prev.forEach((it) => {
            if (sentSet.has(it.id)) {
              try { URL.revokeObjectURL(it.url); } catch { }
              if (it.thumbUrl) { try { URL.revokeObjectURL(it.thumbUrl); } catch { } }
            }
          });
          return prev.filter((it) => !sentSet.has(it.id));
        });
        setSelectedIds((prev) => prev.filter((id) => !sentSet.has(id)));
        setPreviewItem((cur) => (cur && sentSet.has(cur.id) ? null : cur));
        const failedCount = targets.length - sentIds.length;
        flash(
          `Sent ${sentIds.length} image${sentIds.length > 1 ? 's' : ''} to Live My Sets → ${syncFolder} and removed from Bulk Studio.` +
          (failedCount > 0 ? ` (${failedCount} failed kept locally.)` : '')
        );
      } else {
        setError('Could not transfer images — check login or backend connection.');
      }
    } catch (err: any) {
      setError(err?.message || 'Transfer failed.');
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const renderPickerGrid = (sourceItems: BulkItem[]) => (
    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
      {sourceItems.map((it) => {
        const selected = selectedIdSet.has(it.id);
        return (
          <div
            key={it.id}
            onClick={() => toggleSelect(it.id)}
            onDoubleClick={() => setPreviewItem(it)}
            className={`group relative rounded-xl overflow-hidden border cursor-pointer transition ${
              selected ? 'border-[#C9A468] ring-2 ring-[#C9A468]/40' : 'border-white/10 hover:border-white/30'
            }`}
          >
            <div
              className="aspect-[3/4] flex items-center justify-center"
              style={{ backgroundImage: 'conic-gradient(#26282c 25%, #1a1c20 0 50%, #26282c 0 75%, #1a1c20 0)', backgroundSize: '14px 14px' }}
            >
              <img src={it.thumbUrl || it.url} alt={it.name} loading="lazy" className="h-full w-full object-contain" />
            </div>
            <span className="absolute top-2 left-2 rounded px-1.5 py-0.5 text-[9px] font-semibold bg-black/80 text-white/90">
              {it.badge || FOLDERS.find((f) => f.id === it.folder)?.short}
            </span>
            {selected && (
              <span className="absolute top-2 right-2 h-5 w-5 rounded-full bg-[#C9A468] text-[#14110B] flex items-center justify-center">
                <Check className="h-3 w-3 stroke-[3]" />
              </span>
            )}
            <div className="bg-black/80 px-2 py-1.5 text-[10px] truncate">{it.name}</div>
          </div>
        );
      })}
    </div>
  );

  return (
    <div
      className="min-h-screen overflow-x-hidden bg-[#0E0F11] text-[#F5F2EC] relative"
      onDragEnter={(e) => {
        if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setIsDraggingFiles(true);
      }}
      onDragOver={(e) => {
        if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
        e.preventDefault();
      }}
      onDragLeave={() => {
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setIsDraggingFiles(false);
      }}
      onDrop={(e) => {
        if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
        // Let embedded Erase tab handle its own drop zone when active
        if (tab === 'erase') {
          dragDepthRef.current = 0;
          setIsDraggingFiles(false);
          return;
        }
        e.preventDefault();
        dragDepthRef.current = 0;
        setIsDraggingFiles(false);
        void handleMixedDroppedFiles(e.dataTransfer.files);
      }}
    >
      {/* Hidden shared pickers accessible from header on every tab */}
      <input ref={zipInputRef} type="file" accept=".zip" className="hidden" onChange={(e) => void handleZipUpload(e)} />
      <input ref={imgInputRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => void handleImageFilesUpload(e)} />

      {/* Full-screen Drag & Drop Overlay */}
      {isDraggingFiles && tab !== 'erase' && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-[#0E0F11]/85 backdrop-blur-sm border-4 border-dashed border-[#C9A468] pointer-events-none">
          <div className="text-center space-y-2 px-6">
            <Upload className="h-10 w-10 text-[#C9A468] mx-auto" />
            <p className="text-lg font-bold text-[#F5F2EC]">Drop Images or .ZIP File Here</p>
            <p className="text-xs text-white/65">Saved locally on your PC inside Originals — zero server upload</p>
          </div>
        </div>
      )}

      {/* Header */}
      <header className="sticky top-0 z-40 border-b border-white/10 bg-[#0E0F11]/95 backdrop-blur-md">
        <div className="mx-auto max-w-7xl px-5 py-3 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3">
            <img src="/pixeljadu-logo.png" alt="PixelJadu" className="h-7 w-7 rounded bg-white p-0.5 object-contain" />
            <div>
              <h1 className="text-sm font-bold tracking-wide">PixelJadu Editing Studio</h1>
              <p className="text-[11px] text-white/55">Runs locally on your PC · Refresh-safe IndexedDB · Zero live-site load</p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs flex-wrap">
            <InstallAppButton compact />
            <button
              type="button"
              disabled={busy}
              onClick={() => imgInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#C9A468] hover:bg-[#b89256] disabled:opacity-50 px-3 py-1.5 text-xs font-bold text-[#14110B] cursor-pointer transition"
              title="Select one or more images from your local PC"
            >
              <Upload className="h-3.5 w-3.5" />
              Add Images
            </button>
            <span className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] text-white/75 tabular-nums">
              {nonBinItems.length} files stored locally (0 cloud credits)
            </span>
            <a
              href="/design"
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 px-3 py-1.5 text-xs font-medium transition"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Main Studio
            </a>
          </div>
        </div>

        {/* 5 Clean Tabs */}
        <div className="mx-auto max-w-7xl px-5 pb-2.5 flex items-center gap-2 overflow-x-auto">
          {([
            { id: 'upload', label: 'ZIP & Upload', icon: FolderArchive },
            { id: 'watermark', label: 'Watermark Remove', icon: Sparkles },
            { id: 'bg', label: 'BG Replace', icon: Palette },
            { id: 'erase', label: 'Erase / Replace Logo', icon: Eraser },
            { id: 'mysets', label: `My Sets (${nonBinItems.length})`, icon: FolderOpen },
          ] as const).map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                  active
                    ? 'border-[#C9A468] bg-[#C9A468] text-[#14110B]'
                    : 'border-white/10 bg-white/[0.03] text-white/75 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
      </header>

      {/* Persistent status bar (visible across all tabs while background task runs) */}
      {(progress || notice || error) && (
        <div className="mx-auto max-w-7xl px-5 pt-4 space-y-2">
          {progress && (
            <div className="rounded-xl border border-[#C9A468]/40 bg-[#16181C] p-3.5 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#C9A468]">{progress.label}…</span>
                <span className="font-mono font-bold tabular-nums">
                  {progress.current}/{progress.total} ({Math.round((progress.current / Math.max(1, progress.total)) * 100)}%)
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full bg-[#C9A468] transition-all duration-150"
                  style={{ width: `${Math.max(3, Math.round((progress.current / Math.max(1, progress.total)) * 100))}%` }}
                />
              </div>
            </div>
          )}
          {notice && (
            <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-300 flex items-center gap-2">
              <Check className="h-4 w-4 shrink-0" />
              <span>{notice}</span>
            </div>
          )}
          {error && (
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-2 text-xs text-rose-300 flex items-center justify-between gap-2">
              <span>{error}</span>
              <button type="button" onClick={() => setError('')} className="opacity-70 hover:opacity-100 cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Main Content */}
      <main className={tab === 'erase' ? 'w-full' : 'mx-auto max-w-7xl px-5 py-6 space-y-5'}>
        {/* TAB 1: ZIP & Upload */}
        {tab === 'upload' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div
              onDragOver={(e) => { e.preventDefault(); }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                void handleMixedDroppedFiles(e.dataTransfer.files);
              }}
              className="rounded-2xl border-2 border-dashed border-white/25 hover:border-[#C9A468]/70 bg-[#16181C] p-8 flex flex-col items-center text-center space-y-3 transition"
            >
              <FolderArchive className="h-9 w-9 text-[#C9A468]" />
              <div>
                <h2 className="text-base font-semibold">Drag &amp; Drop or Upload ZIP Folder</h2>
                <p className="text-xs text-white/60 mt-1 max-w-sm">
                  Extracts directly on your PC in exact filename order and saves into local My Sets → Originals. Zero server RAM, zero Cloudinary credits.
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => zipInputRef.current?.click()}
                className="rounded-lg bg-[#C9A468] hover:bg-[#b89256] disabled:opacity-50 px-5 py-2.5 text-xs font-bold text-[#14110B] cursor-pointer transition inline-flex items-center gap-2"
              >
                <Upload className="h-3.5 w-3.5" />
                Choose .zip File
              </button>
            </div>

            <div
              onDragOver={(e) => { e.preventDefault(); }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                void handleMixedDroppedFiles(e.dataTransfer.files);
              }}
              className="rounded-2xl border-2 border-dashed border-white/25 hover:border-emerald-400/70 bg-[#16181C] p-8 flex flex-col items-center text-center space-y-3 transition"
            >
              <ImageIcon className="h-9 w-9 text-emerald-400" />
              <div>
                <h2 className="text-base font-semibold">Drag &amp; Drop or Select Local Images</h2>
                <p className="text-xs text-white/60 mt-1 max-w-sm">
                  Select PNG, JPEG, or WebP garment images from your PC. Every original stays untouched; outputs from each tool go into their own My Sets folder.
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => imgInputRef.current?.click()}
                className="rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-5 py-2.5 text-xs font-bold text-white cursor-pointer transition inline-flex items-center gap-2"
              >
                <Upload className="h-3.5 w-3.5" />
                Select Images
              </button>
            </div>
          </div>
        )}

        {/* TAB 2: Bulk Gemini Watermark Remove */}
        {tab === 'watermark' && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-white/10 bg-[#16181C] p-5 flex items-center justify-between gap-4 flex-wrap">
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-sm font-bold">Bulk Gemini Watermark Remover</h2>
                  <span className="rounded-md px-2 py-0.5 text-[10px] font-semibold border border-emerald-500/40 bg-emerald-500/15 text-emerald-300">
                    {gwrLocalAvailable ? 'Exact gwr CLI (Local PC)' : 'Exact gwr Engine (In-Browser on Your PC)'}
                  </span>
                </div>
                <p className="text-xs text-white/60">
                  Select images below and click Remove Watermark. Cleaned lossless PNGs are saved into <strong>My Sets → Watermark Cleaned</strong> without touching originals.
                </p>
              </div>

              <div className="flex items-center gap-2 flex-wrap text-xs">
                <button
                  type="button"
                  onClick={() => setSelectedIds(items.filter((i) => i.folder === 'originals').map((i) => i.id))}
                  className="rounded-lg border border-white/15 px-3 py-2 hover:bg-white/10 cursor-pointer"
                >
                  Select Originals ({folderCounts.originals})
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  className="rounded-lg border border-white/15 px-3 py-2 hover:bg-white/10 cursor-pointer"
                >
                  Clear
                </button>
                <button
                  type="button"
                  disabled={busy || selectedIds.length === 0}
                  onClick={() => void handleRunBulkWatermarkRemove()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#C9A468] hover:bg-[#b89256] disabled:opacity-45 px-4 py-2 font-bold text-[#14110B] cursor-pointer"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Remove Watermark ({selectedIds.length})
                </button>
              </div>
            </div>

            <div className="rounded-2xl border border-white/10 bg-[#16181C] p-5">
              {nonBinItems.length === 0 ? (
                <div className="py-14 text-center text-xs text-white/50">
                  Upload a ZIP or images in <strong>ZIP &amp; Upload</strong> first.
                </div>
              ) : (
                renderPickerGrid(nonBinItems)
              )}
            </div>
          </div>
        )}

        {/* TAB 3: Bulk Background Replace */}
        {tab === 'bg' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-4 rounded-2xl border border-white/10 bg-[#16181C] p-5 space-y-4">
              <div>
                <h2 className="text-sm font-bold">Target Background Color</h2>
                <p className="text-[11px] text-white/55 mt-0.5">
                  100% on your local PC (0% server load). Outputs save into <strong>My Sets → BG Replaced</strong>.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-white/10 bg-black/30 p-1">
                <button
                  type="button"
                  onClick={() => setBgEngine('ai')}
                  className={`rounded-md py-1.5 text-[11px] font-semibold cursor-pointer transition ${
                    bgEngine === 'ai' ? 'bg-[#C9A468] text-[#14110B] font-bold' : 'text-white/70 hover:text-white'
                  }`}
                >
                  AI Cutout (Best)
                </button>
                <button
                  type="button"
                  onClick={() => setBgEngine('color-key')}
                  className={`rounded-md py-1.5 text-[11px] font-semibold cursor-pointer transition ${
                    bgEngine === 'color-key' ? 'bg-[#C9A468] text-[#14110B] font-bold' : 'text-white/70 hover:text-white'
                  }`}
                >
                  Color Key (Fast)
                </button>
              </div>
              {bgEngine === 'ai' && (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-1.5 text-[10px]">
                    <button
                      type="button"
                      onClick={() => setBgAiQuality('pro')}
                      className={`rounded-lg border py-1.5 font-semibold cursor-pointer transition ${
                        bgAiQuality === 'pro' ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300' : 'border-white/10 bg-black/25 text-white/65'
                      }`}
                    >
                      Studio Pro (RMBG-1.4)
                    </button>
                    <button
                      type="button"
                      onClick={() => setBgAiQuality('fast')}
                      className={`rounded-lg border py-1.5 font-semibold cursor-pointer transition ${
                        bgAiQuality === 'fast' ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300' : 'border-white/10 bg-black/25 text-white/65'
                      }`}
                    >
                      Fast (MODNet 512)
                    </button>
                  </div>
                  <label className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/25 px-3 py-2 text-[11px] cursor-pointer">
                    <span className="text-white/85">Studio Wall Depth &amp; Shoe Shadow</span>
                    <input
                      type="checkbox"
                      checked={studioLighting}
                      onChange={(e) => setStudioLighting(e.target.checked)}
                      className="accent-[#C9A468] h-3.5 w-3.5 cursor-pointer"
                    />
                  </label>
                </div>
              )}
              <div className="grid grid-cols-2 gap-2">
                {BG_PRESETS.map((p) => {
                  const active = p.transparent ? transparentBg : !transparentBg && targetHex.toUpperCase() === p.hex.toUpperCase();
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        if (p.transparent) setTransparentBg(true);
                        else { setTransparentBg(false); setTargetHex(p.hex); }
                      }}
                      className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-[11px] font-semibold cursor-pointer transition ${
                        active ? 'border-[#C9A468] bg-[#C9A468]/15 text-white' : 'border-white/10 bg-black/25 text-white/75 hover:bg-white/5'
                      }`}
                    >
                      <span
                        className="h-4 w-4 rounded border border-white/30 shrink-0"
                        style={
                          p.transparent
                            ? { backgroundImage: 'conic-gradient(#555 25%, #222 0 50%, #555 0 75%, #222 0)', backgroundSize: '8px 8px' }
                            : { background: p.hex }
                        }
                      />
                      <span className="truncate">{p.label}</span>
                    </button>
                  );
                })}
              </div>
              <label className="flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-black/25 px-3 py-2 text-xs">
                <span className="text-white/75">Custom Color</span>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] text-white/65">{transparentBg ? 'NONE' : targetHex.toUpperCase()}</span>
                  <input
                    type="color"
                    value={targetHex}
                    onChange={(e) => { setTransparentBg(false); setTargetHex(e.target.value); }}
                    className="h-6 w-8 rounded border border-white/20 bg-transparent cursor-pointer"
                  />
                </div>
              </label>
              <div className="space-y-3 pt-1">
                <label className="block space-y-1 text-xs">
                  <span className="flex justify-between"><span className="text-white/75">Edge Tolerance</span><span className="font-mono tabular-nums">{tolerance}</span></span>
                  <input type="range" min={12} max={100} step={1} value={tolerance} onChange={(e) => setTolerance(Number(e.target.value))} className="w-full accent-[#C9A468]" />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="flex justify-between"><span className="text-white/75">Edge Feather (px)</span><span className="font-mono tabular-nums">{feather}</span></span>
                  <input type="range" min={0} max={3} step={1} value={feather} onChange={(e) => setFeather(Number(e.target.value))} className="w-full accent-[#C9A468]" />
                </label>
              </div>
              <button
                type="button"
                disabled={busy || selectedIds.length === 0}
                onClick={() => void handleRunBulkBgReplace()}
                className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 py-3 text-xs font-bold text-white cursor-pointer transition"
              >
                Replace Background ({selectedIds.length} Selected)
              </button>
            </div>

            <div className="lg:col-span-8 rounded-2xl border border-white/10 bg-[#16181C] p-5 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-bold uppercase tracking-wider text-white/70">
                  Select Images ({selectedIds.length} / {nonBinItems.length})
                </span>
                <div className="flex items-center gap-2 text-[11px]">
                  <button type="button" onClick={() => setSelectedIds(items.filter((i) => i.folder === 'watermark').map((i) => i.id))} className="rounded border border-white/15 px-2.5 py-1 hover:bg-white/10 cursor-pointer">
                    Cleaned WM ({folderCounts.watermark})
                  </button>
                  <button type="button" onClick={() => setSelectedIds(items.filter((i) => i.folder === 'originals').map((i) => i.id))} className="rounded border border-white/15 px-2.5 py-1 hover:bg-white/10 cursor-pointer">
                    Originals ({folderCounts.originals})
                  </button>
                  <button type="button" onClick={() => setSelectedIds([])} className="rounded border border-white/15 px-2.5 py-1 hover:bg-white/10 cursor-pointer">
                    Clear
                  </button>
                </div>
              </div>
              {nonBinItems.length === 0 ? (
                <div className="py-16 text-center text-xs text-white/50">Upload a ZIP or images in <strong>ZIP &amp; Upload</strong> first.</div>
              ) : (
                renderPickerGrid(nonBinItems)
              )}
            </div>
          </div>
        )}

        {/* TAB 4: Exact Same Main-Site Erase / Replace Logo Studio (kept mounted once opened) */}
        {visitedEraseTab && (
          <div className={tab === 'erase' ? 'block' : 'hidden'}>
            <Suspense fallback={<div className="py-20 text-center text-xs text-white/60">Loading full Erase &amp; Replace Logo Studio…</div>}>
              <Design
                embeddedEraseMode
                initialEraseImageUrl={eraseTargetUrl}
                initialEraseImageName={eraseTargetName}
                onExportEditedToBulk={(dataUrl, name) => void handleSaveEditedFromErase(dataUrl, name)}
              />
            </Suspense>
          </div>
        )}

        {/* TAB 5: Organized Local My Sets (IndexedDB + Sync to Live My Sets) */}
        {tab === 'mysets' && (
          <div className="rounded-2xl border border-white/10 bg-[#16181C] p-5 space-y-4">
            {/* Folder Tabs */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-2 border-b border-white/10">
              {FOLDERS.map((f) => {
                const active = activeFolder === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => { setActiveFolder(f.id); setSelectedIds([]); }}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold whitespace-nowrap cursor-pointer transition ${
                      active
                        ? 'border-[#C9A468] bg-[#C9A468]/20 text-[#F5F2EC]'
                        : 'border-white/10 bg-black/20 text-white/65 hover:text-white'
                    }`}
                  >
                    {f.label} ({folderCounts[f.id]})
                  </button>
                );
              })}
            </div>

            {/* Action Toolbar */}
            <div className="flex items-center justify-between gap-3 flex-wrap text-xs">
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => setSelectedIds(visibleFolderItems.map((i) => i.id))}
                  className="rounded-lg border border-white/15 px-3 py-1.5 hover:bg-white/10 cursor-pointer"
                >
                  Select All ({visibleFolderItems.length})
                </button>
                {activeFolder !== 'bin' && selectedIds.length > 0 && (
                  <>
                    <button
                      type="button"
                      onClick={() => void moveItemsToFolder(selectedIds, 'ready')}
                      className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-emerald-300 font-semibold cursor-pointer"
                    >
                      Move → Ready
                    </button>
                    <button
                      type="button"
                      onClick={() => void moveItemsToFolder(selectedIds, 'edited')}
                      className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 cursor-pointer"
                    >
                      Move → Edited
                    </button>
                    <button
                      type="button"
                      onClick={() => void moveItemsToFolder(selectedIds, 'bin')}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-rose-300 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Move to Bin
                    </button>
                  </>
                )}
                {activeFolder === 'bin' && selectedIds.length > 0 && (
                  <>
                    <button
                      type="button"
                      onClick={() => void restoreFromBin(selectedIds)}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-emerald-300 cursor-pointer"
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> Restore
                    </button>
                    <button
                      type="button"
                      onClick={() => void permanentDelete(selectedIds)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/20 px-2.5 py-1.5 text-rose-200 font-semibold cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete Permanently
                    </button>
                  </>
                )}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  disabled={busy || selectedIds.length === 0}
                  onClick={() => void handleDownloadSelectedZip()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#C9A468] hover:bg-[#b89256] disabled:opacity-45 px-3 py-1.5 font-bold text-[#14110B] cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download ZIP ({selectedIds.length})
                </button>
                {activeFolder !== 'bin' && (
                  <div className="inline-flex items-center rounded-lg overflow-hidden border border-emerald-500/40">
                    <select
                      value={syncFolder}
                      onChange={(e) => setSyncFolder(e.target.value as 'edited' | 'ready' | 'generated')}
                      className="bg-[#0E0F11] text-white/90 text-[11px] px-2 py-1.5 outline-none border-r border-white/10"
                      title="Target folder on live website My Sets"
                    >
                      <option value="edited">→ Edited</option>
                      <option value="ready">→ Ready to Use</option>
                      <option value="generated">→ Generated</option>
                    </select>
                    <button
                      type="button"
                      disabled={busy || selectedIds.length === 0}
                      onClick={() => void handleSendToMainSite()}
                      className="inline-flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 px-3 py-1.5 font-bold text-white cursor-pointer"
                      title="Manual only — uploads selected images to live Cloudinary/My Sets (uses cloud credits only when clicked)"
                    >
                      <Send className="h-3.5 w-3.5" />
                      Push to Cloud ({selectedIds.length})
                    </button>
                  </div>
                )}
              </div>
            </div>

            {hydrating ? (
              <div className="py-16 text-center text-xs text-white/50">Loading local My Sets from your PC…</div>
            ) : visibleFolderItems.length === 0 ? (
              <div className="py-16 text-center text-xs text-white/50">No images in this folder yet.</div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                {visibleFolderItems.map((it) => {
                  const selected = selectedIdSet.has(it.id);
                  return (
                    <div
                      key={it.id}
                      onClick={() => toggleSelect(it.id)}
                      onDoubleClick={() => setPreviewItem(it)}
                      className={`relative rounded-xl overflow-hidden border cursor-pointer transition ${
                        selected ? 'border-[#C9A468] ring-2 ring-[#C9A468]/40' : 'border-white/10 hover:border-white/30'
                      }`}
                    >
                      <div
                        className="aspect-[3/4] flex items-center justify-center"
                        style={{ backgroundImage: 'conic-gradient(#26282c 25%, #1a1c20 0 50%, #26282c 0 75%, #1a1c20 0)', backgroundSize: '14px 14px' }}
                      >
                        <img src={it.thumbUrl || it.url} alt={it.name} loading="lazy" className="h-full w-full object-contain" />
                      </div>
                      {it.badge && (
                        <span className="absolute top-2 left-2 rounded px-1.5 py-0.5 text-[9px] font-semibold bg-black/80 text-white/90">
                          {it.badge}
                        </span>
                      )}
                      {selected && (
                        <span className="absolute top-2 right-2 h-5 w-5 rounded-full bg-[#C9A468] text-[#14110B] flex items-center justify-center">
                          <Check className="h-3 w-3 stroke-[3]" />
                        </span>
                      )}
                      <div className="bg-black/85 px-2 py-1.5 space-y-1">
                        <div className="text-[10px] truncate">{it.name}</div>
                        <div className="flex items-center justify-between gap-1">
                          {activeFolder !== 'bin' ? (
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); void handleOpenInEraseTab(it); }}
                              className="inline-flex items-center gap-1 rounded bg-white/10 hover:bg-[#C9A468] hover:text-[#14110B] px-1.5 py-0.5 text-[9px] font-semibold cursor-pointer transition"
                            >
                              <Eraser className="h-2.5 w-2.5" /> Edit / Logo
                            </button>
                          ) : <span />}
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); handleDownloadSingle(it); }}
                            className="opacity-75 hover:opacity-100 cursor-pointer"
                            title="Download lossless PNG"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </main>

      {/* Lightbox Preview */}
      {previewItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4 backdrop-blur-sm"
          onClick={() => setPreviewItem(null)}
        >
          <div className="relative max-w-4xl max-h-[90vh] flex flex-col items-center gap-3" onClick={(e) => e.stopPropagation()}>
            <img
              src={previewItem.url}
              alt={previewItem.name}
              className="max-h-[80vh] max-w-full object-contain rounded-xl border border-white/15"
              style={{ backgroundImage: 'conic-gradient(#26282c 25%, #1a1c20 0 50%, #26282c 0 75%, #1a1c20 0)', backgroundSize: '16px 16px' }}
            />
            <div className="flex items-center gap-2 text-xs flex-wrap justify-center">
              <span className="font-semibold">{previewItem.name}</span>
              <span className="text-white/50">{previewItem.width}×{previewItem.height}</span>
              <button
                type="button"
                onClick={() => { const it = previewItem; setPreviewItem(null); void handleOpenInEraseTab(it); }}
                className="inline-flex items-center gap-1 rounded-lg bg-white/15 hover:bg-white/25 px-3 py-1 font-semibold cursor-pointer"
              >
                <Eraser className="h-3 w-3" /> Edit / Logo
              </button>
              <button
                type="button"
                onClick={() => handleDownloadSingle(previewItem)}
                className="inline-flex items-center gap-1 rounded-lg bg-[#C9A468] px-3 py-1 font-bold text-[#14110B] cursor-pointer"
              >
                <Download className="h-3 w-3" /> Download
              </button>
              <a
                href={previewItem.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-white/20 px-3 py-1 hover:bg-white/10"
              >
                <ExternalLink className="h-3 w-3" /> Open Tab
              </a>
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                className="rounded-lg border border-white/20 px-3 py-1 hover:bg-white/10 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
