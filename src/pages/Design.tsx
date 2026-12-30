import { type ClipboardEvent, lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { SeasonDockFilter } from '../components/SeasonDockFilter';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Bell,
  Bookmark,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Columns,
  Crop,
  Download,
  Edit3,
  Eraser,
  ExternalLink,
  FileArchive,
  FileText,
  Film,
  Folder,
  Inbox,
  Layers,
  Link2,
  Lock,
  Maximize2,
  MessageSquare,
  Minus,
  Move,
  Paintbrush,
  Paperclip,
  Plus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Scissors,
  Send,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  User as UserIcon,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useTheme, ThemeToggle } from '../lib/theme';
import {
  api,
  ApiError,
  compressImageForUpload,
  downloadDirectFile,
  fileToDataUrl,
  getProxiedImageUrl,
  getThumbnailUrl,
  prepareAndStandardizeImage,
  scaleToEcommerceCatalog,
  resolveImageUrl,
  uploadDirectToCloudinaryWithThumb,
  getToken,
  setToken,
  type AdminDelivery,
  type CustomRequest,
  type Job,
  type ModelCategory,
  type Studio,
  type UploadSet,
  type User,
  type UserGeneration,
} from '../lib/api';
import { renderRealisticLogoSlot, renderBrandTextLayers, rasterizeBrandTextLayer, warpTextCanvasPreview, type BrandTextLayer, type LogoCutStroke, type LogoPrintFinish } from '../lib/logoFabricBlend';
import { BrandComposer } from '../components/BrandComposer';
import { InstallAppButton } from '../components/InstallAppButton';
import {
  GarmentOptionsPanel,
  composeGarmentOptionsPrompt,
  isGarmentOptionsComplete,
  type GarmentOptions,
} from '../components/GarmentOptionsPanel';
const ColorSwapStudio = lazy(() => import('../components/ColorSwapStudio'));
const DescriptionStudio = lazy(() => import('../components/DescriptionStudio'));

type Pick = { url: string; name: string; preview?: string } | null;

// Strip dark-mode HTML styling when users copy selected prompt text with Ctrl+C
function handlePlainTextCopy(e: ClipboardEvent<HTMLElement>): void {
  const selectedText = window.getSelection()?.toString();
  if (!selectedText || !e.clipboardData) return;
  e.preventDefault();
  e.clipboardData.setData('text/plain', selectedText);
}

const clampFinite = (val: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
};

const normalizeAngle180 = (deg: unknown, fallback = 0): number => {
  const n = typeof deg === 'number' ? deg : Number(deg);
  if (!Number.isFinite(n)) return fallback;
  let r = ((n + 180) % 360 + 360) % 360 - 180;
  if (r === -180 && n > 0) r = 180;
  return Math.round(r * 10) / 10;
};

const normalizeHexColor = (raw: string): string | null => {
  const s = (raw || '').trim();
  const m3 = /^#?([0-9a-f]{3})$/i.exec(s);
  if (m3) {
    const [r, g, b] = m3[1].split('');
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  const m6 = /^#?([0-9a-f]{6})$/i.exec(s);
  if (m6) return `#${m6[1]}`.toLowerCase();
  return null;
};

const DEFAULT_SLOT_CONFIG: Record<LogoTarget, { x: number; y: number; scale: number; angle: number; style: LogoStyle }> = {
  chest: { x: 43.5, y: 20.5, scale: 48, angle: -2, style: 'classic' },
  pant: { x: 63, y: 61, scale: 36, angle: -1, style: 'modern' },
  back: { x: 50, y: 26, scale: 56, angle: 0, style: 'embroidered' },
  extra: { x: 20, y: 26, scale: 34, angle: 0, style: 'modern' },
};

const formatLogoPreviewTransform = (angleDeg: number, turn: number, tilt: number): string => {
  const safeAngle = normalizeAngle180(angleDeg, 0);
  const safeTurn = clampFinite(turn, -1, 1, 0);
  const safeTilt = clampFinite(tilt, -1, 1, 0);
  // Matches buildTurnTiltQuad (±45°, gentle lens distance, NO double cos*scale squashing!)
  const rotY = Math.round(safeTurn * 44.7 * 10) / 10;
  const rotX = Math.round(safeTilt * 44.7 * 10) / 10;
  return `translate(-50%, -50%) rotate(${safeAngle}deg) perspective(560px) rotateY(${rotY}deg) rotateX(${rotX}deg)`;
};

function isTransientLocalAssetUrl(url: string): boolean {
  return (
    url.startsWith('/uploads/') ||
    url.startsWith('/api/') ||
    url.startsWith('/hosted/') ||
    url.startsWith('/generated/') ||
    url.includes('/uploads/')
  );
}

function normalizeStudioAssetUrl(url: string | null | undefined): string {
  if (!url) return '';
  const cleaned = url.replace(/^https?:\/\/shivnaresh-api\.onrender\.com/i, '');
  return resolveImageUrl(cleaned);
}

function loadCleanedBrokenUrls(): Set<string> {
  try {
    if (localStorage.getItem('sn_broken_urls_v') !== '2') {
      localStorage.removeItem('sn_broken_urls');
      localStorage.setItem('sn_broken_urls_v', '2');
      return new Set();
    }
    const stored = localStorage.getItem('sn_broken_urls');
    if (!stored) return new Set();
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((u): u is string => typeof u === 'string' && !isTransientLocalAssetUrl(u)));
  } catch {
    return new Set();
  }
}

function persistBrokenUrl(prev: Set<string>, url: string): Set<string> {
  if (!url || isTransientLocalAssetUrl(url)) return prev;
  const next = new Set(prev);
  next.add(url);
  try {
    localStorage.setItem('sn_broken_urls', JSON.stringify(Array.from(next)));
  } catch { }
  return next;
}

function handleLibraryImgError(e: React.SyntheticEvent<HTMLImageElement>, rawUrl: string) {
  const el = e.currentTarget;
  const resolved = normalizeStudioAssetUrl(rawUrl);
  if (resolved && resolved.startsWith('http') && !el.dataset.proxiedTried) {
    el.dataset.proxiedTried = '1';
    el.src = getProxiedImageUrl(resolved);
    return;
  }
  el.style.display = 'none';
}

export type GarmentRole =
  | 'top-front'
  | 'top-back'
  | 'bottom'
  | 'collar'
  | 'logo'
  | 'detail'
  | 'left-sleeve'
  | 'right-sleeve'
  | 'left-bottom'
  | 'right-bottom'
  | 'custom'
  | 'tops-front'
  | 'tops-back'
  | 'bottoms'
  | 'unknown';

export type TryOnTarget = 'upper' | 'lower' | 'both';

export const GARMENT_ROLE_LABELS: Record<string, string> = {
  'top-front': 'Top Front',
  'top-back': 'Top Back',
  'bottom': 'Bottom',
  'collar': 'Collar / Neck',
  'logo': 'Logo / Brand Close-Up',
  'detail': 'Fabric / Tag / Detail',
  'left-sleeve': 'Left Sleeve',
  'right-sleeve': 'Right Sleeve',
  'left-bottom': 'Left Bottom',
  'right-bottom': 'Right Bottom',
  'custom': 'Custom View',
  'tops-front': 'Top Front',
  'tops-back': 'Top Back',
  'bottoms': 'Bottom',
  'unknown': 'Garment Angle',
};

export interface ClassifiedGarment {
  url: string;
  preview?: string;
  name: string;
  role: GarmentRole;
  customLabel?: string;
}

const MODES = [
  { id: 'tryon', label: 'Try-On', needs: ['cloth', 'model'], hint: 'Fit your garment onto a studio model, preserving pose and athletic posture.' },
  { id: 'swap', label: 'Model Swap', needs: ['sourceModel', 'targetModel'], hint: 'Swap model or face in an outfit with another model or persona.' },
  { id: 'removelogo', label: 'Erase / Replace Logo', needs: [], hint: 'Select unwanted AI logos on any image to erase them or snap crisp HD vector logos.' },
] as const;

type ModeId = (typeof MODES)[number]['id'] | 'edit';

const PROGRESS_STAGES: Record<string, { label: string; percent: number }> = {
  starting: { label: 'Starting render cluster…', percent: 8 },
  in_queue: { label: 'In GPU queue…', percent: 20 },
  processing: { label: 'Generating studio image…', percent: 65 },
  completed: { label: 'Complete!', percent: 100 },
  failed: { label: 'Failed', percent: 0 },
};

/* ----------------------------------------------------------------
   5-Pose Multi-Angle Engine Configuration
   ---------------------------------------------------------------- */
export interface PoseItem {
  id: string;
  name: string;
  angle: string;
  icon: string;
  promptSuffix?: string;
  status: 'pending' | 'generating' | 'completed' | 'failed';
  url?: string;
  jobId?: string;
  model?: Pick;
}

function sendDesktopNotification(title: string, body: string, icon?: string) {
  if (!('Notification' in window)) return;
  if (Notification.permission === 'granted') {
    const n = new Notification(title, { body, icon: icon || '/brand-mark-white.png', tag: 'shivnaresh-gen' });
    n.onclick = () => { window.focus(); n.close(); };
  } else if (!('Notification' in window)) {
    return;
  } else if (Notification.permission !== 'denied') {
    Notification.requestPermission().then((perm) => {
      if (perm === 'granted') {
        const n = new Notification(title, { body, icon: icon || '/brand-mark-white.png', tag: 'shivnaresh-gen' });
        n.onclick = () => { window.focus(); n.close(); };
      }
    });
  }
}

export const BRAND_COLOR_PRESETS = [
  { name: 'Pure White', hex: '#ffffff' },
  { name: 'Jet Black', hex: '#111111' },
  { name: 'PixelJadu Red', hex: '#e5373f' },
  { name: 'Athletic Gold', hex: '#f59e0b' },
  { name: 'Cyan Blue', hex: '#00d2ff' },
  { name: 'Royal Blue', hex: '#2563eb' },
  { name: 'Neon Lime', hex: '#84cc16' },
  { name: 'Sports Orange', hex: '#f97316' },
  { name: 'Hot Pink', hex: '#ec4899' },
  { name: 'Silver Grey', hex: '#94a3b8' },
];

export interface HoodPairFormat {
  id: string;
  name: string;
  badge: string;
  icon: string;
  tagline: string;
  frontTitle: string;
  frontDesc: string;
  backTitle: string;
  backDesc: string;
  frontPrompt: string;
  backPrompt: string;
  recommendedFor: string;
  frontThumb: string;
  backThumb: string;
}

export const HOOD_PAIR_FORMATS: HoodPairFormat[] = [
  {
    id: 'pair-1',
    name: 'Format 1: Black-Red Cricket Windcheater (Hood-Down + 4cm Stand Collar)',
    badge: 'Cricket Windcheater',
    icon: '',
    frontThumb: '/hood-presets/pair1-front.webp',
    backThumb: '/hood-presets/pair1-back.webp',
    tagline: '4cm Stand Collar + Pointed Kite Hood Back',
    frontTitle: 'Front: 4cm Stand Collar + Hood Folded Behind Neck',
    frontDesc: 'Zip to top, throat 3cm visible, hood bulk only behind neck. Natural athlete hair, no cap.',
    backTitle: 'Back: Pointed Kite Hood Between Shoulder Blades',
    backDesc: 'Pointed kite shape lying flat between blades, tip mid-blade, 3cm clean nape skin above collar.',
    frontPrompt: 'HEAD & HAIR: Clean athletic male haircut, neat natural trimmed hair, bare forehead and natural exposed hairline matching Image 1. FRONT COLLAR & HOOD: Front-facing sportswear catalogue pose. Model facing camera. 4 cm matte black stand collar zipped closed around throat. Attached jacket hood is folded away neatly resting behind the neck only (NOT on head, NOT on shoulders). Clean chest and front panel presentation with authentic Shiv-Naresh chest logo. ',
    backPrompt: 'HEAD & HAIR: Rear view of model head and neck. Clean natural hairline at nape. BACK COLLAR & HOOD: Attached jacket hood hanging down flat in a pointed kite shape along the center spine between shoulder blades, tip ending at mid-shoulder-blade, no fabric bunching on shoulders. Short stand collar visible at nape with clean seam. Smooth plain black back panel with no front graphics bleeding onto the back. ',
    recommendedFor: 'Windcheaters & tracksuits with foldable/draped hoods (7924 / 7925 style)',
  },
  {
    id: 'pair-2',
    name: 'Format 2: White Track Jacket Tape-Print (5cm Stand Collar, 100% Hoodless)',
    badge: '100% Hoodless',
    icon: '',
    frontThumb: '/hood-presets/pair2-front.webp',
    backThumb: '/hood-presets/pair2-back.webp',
    tagline: '5cm Black Stand Collar + Smooth Nape Back (NO Hood)',
    frontTitle: 'Front: 5cm Athletic Stand Collar (No Hood)',
    frontDesc: '5cm black stand collar upright, full zip closed, NO hood anywhere on garment, natural hair.',
    backTitle: 'Back: Smooth Nape Collar (No Hood)',
    backDesc: '5cm collar sitting low on nape, hairline 2cm above it, 100% hoodless with clean smooth back panel.',
    frontPrompt: 'HEAD & HAIR: Clean athletic male haircut, neat natural trimmed hair, bare forehead and natural exposed hairline matching Image 1. FRONT COLLAR: Front-facing sportswear pose. Model facing camera. 5 cm athletic stand collar standing upright around throat, full zipper closed to top of collar. Completely 100% hoodless with NO hood anywhere on this garment. Clean front neck presentation. ',
    backPrompt: 'HEAD & HAIR: Rear view of model head and neck. Clean natural hairline at nape. BACK COLLAR: Crisp 5 cm stand collar sitting low across nape of neck with clean center-back seam. 100% hoodless with completely smooth upper back panel and zero draped fabric. ',
    recommendedFor: 'Classic zippered track jackets without hoods (8625 / 8628 style)',
  },
  {
    id: 'pair-3',
    name: 'Format 3: Funnel Collar Windcheater (7cm Tall Funnel + Packable Hood Flat)',
    badge: 'Tall Funnel Collar',
    icon: '‍',
    frontThumb: '/hood-presets/pair3-front.webp',
    backThumb: '/hood-presets/pair3-back.webp',
    tagline: '7cm Chin Funnel Collar + Packable Hood Laid Flat Back',
    frontTitle: 'Front: 7cm Tall Funnel Collar Touching Chin',
    frontDesc: '7cm funnel collar zipped to top, touching underside of chin, throat covered, packable hood folded flat.',
    backTitle: 'Back: Packable Hood Folded Flat Down Upper Back',
    backDesc: 'Packable hood folded DOWN across upper back in soft pointed shape, 7cm funnel collar visible at nape.',
    frontPrompt: 'HEAD & HAIR: Clean athletic male haircut, neat natural trimmed hair, bare forehead and natural exposed hairline matching Image 1. FRONT COLLAR: Front-facing pose. Model facing camera. 7 cm tall funnel stand collar zipped completely to top touching underside of chin. Attached packable hood folded away flat behind neck only. ',
    backPrompt: 'HEAD & HAIR: Rear view of model head and neck. Clean natural hairline at nape. BACK COLLAR & HOOD: Packable hood folded down flat across upper back in soft pointed shape between shoulder blades. Tall funnel collar visible at nape. Plain black back panel. ',
    recommendedFor: 'Technical windcheaters with tall funnel neck & packable hood (8776 / 8777 style)',
  },
  {
    id: 'pair-4',
    name: 'Format 4: Royal Blue Tracksuit (4.5cm Collar + Flat Pointed Hood Fold)',
    badge: 'Tonal Tracksuit',
    icon: '',
    frontThumb: '/hood-presets/pair4-front.webp',
    backThumb: '/hood-presets/pair4-back.webp',
    tagline: '4.5cm Blue Stand Collar + Flat Center-Fold Hood Back',
    frontTitle: 'Front: 4.5cm Stand Collar + Hood Folded Behind Neck',
    frontDesc: '4.5cm royal blue stand collar upright, full blue zip to top, throat 3cm visible, hood folded behind.',
    backTitle: 'Back: Flat Pointed Hood Fold with Defined Center Line',
    backDesc: 'Hood flat across upper back, pointed tip at mid-blade, 4.5cm stand collar at nape, 2.5cm nape skin.',
    frontPrompt: 'HEAD & HAIR: Clean athletic male haircut, neat natural trimmed hair, bare forehead and natural exposed hairline matching Image 1. FRONT COLLAR: Front-facing pose. Model facing camera. 4.5 cm stand collar standing upright, full zipper closed to top, attached hood folded away neatly behind neck only. ',
    backPrompt: 'HEAD & HAIR: Rear view of model head and neck. Clean natural hairline at nape. BACK COLLAR & HOOD: Attached hood folded down and lying flat across upper back with defined center fold between shoulder blades. Stand collar visible at nape with clean seam. Plain back panel. ',
    recommendedFor: 'Tonal lightweight polyester tracksuits (10365 / 10366 style)',
  },
  {
    id: 'pair-5',
    name: 'Format 5: GLA University Fleece Hoodie (Thick Nape Hood Roll + Chest Drawstrings)',
    badge: 'Fleece Hoodie',
    icon: '',
    frontThumb: '/hood-presets/pair5-front.webp',
    backThumb: '/hood-presets/pair5-back.webp',
    tagline: 'Rolled Inner Collar & Drawstrings + Thick Nape Hood Roll Back',
    frontTitle: 'Front: Soft Rolled Collar Well + Dual Chest Drawstrings',
    frontDesc: 'Hood is DOWN, inner lining rolled into soft 3cm collar well, 2 black drawcords hanging straight down.',
    backTitle: 'Back: Thick Fleece Hood Roll at Nape',
    backDesc: 'Thick fleece roll at nape (raised 3cm ridge), rounded tip between blades.',
    frontPrompt: 'HEAD & HAIR: Clean athletic male haircut, neat natural trimmed hair, bare forehead and natural exposed hairline matching Image 1. FRONT HOOD: Front-facing pose. Model facing camera. The hood is DOWN, inner lining rolled into soft 3 cm collar around neck forming visible well behind head, two drawcords hanging straight down onto chest. Hood is NOT worn on head. ',
    backPrompt: 'HEAD & HAIR: Rear view of model head and neck. Clean natural hairline at nape. BACK HOOD: Thick fleece hood lying down across upper back with raised roll at nape, hood tip falling into soft rounded point between shoulder blades. Smooth plain fleece back panel. ',
    recommendedFor: 'Heavy cotton-fleece pullover hoodies & sweatshirts (10627 / 10628 style)',
  },
];

export const HOOD_STYLE_OPTIONS = [
  {
    id: 'auto' as const,
    name: 'Auto Detect',
    badge: 'Smart AI',
    icon: '',
    tagline: 'Automatic Hood Detection',
    description: 'AI flat-lay photo ko scan karke khud decide karega hood lagana hai ya nahi.',
    recommendedFor: 'T-Shirts, Jackets & Tracksuits',
  },
  {
    id: 'draped' as const,
    name: 'Draped (Catalog)',
    badge: 'Standard E-Com',
    icon: '',
    tagline: 'Peeche Gira Hua (Shoulder Draped)',
    description: 'Hood gale ke peeche neatly folded rahega, drawstrings aage chest par hanging. 90% catalog me yahi use hota hai.',
    recommendedFor: 'Catalog Shoots (Front & Back)',
  },
  {
    id: 'on-head' as const,
    name: 'On Head (Sports)',
    badge: 'Athletic Look',
    icon: '‍',
    tagline: 'Sar Par Pehna Hua (Hood Up)',
    description: 'Model hood ko sar par pehnega athletic running, training aur warm-up look me.',
    recommendedFor: 'Winter Training & Running',
  },
  {
    id: 'none' as const,
    name: 'No Hood (Stand Collar)',
    badge: 'Classic Zip',
    icon: '',
    tagline: 'Stand-Up Zip Collar / Bina Hood',
    description: 'Clean high-zip stand collar bina kisi hood attachment ke.',
    recommendedFor: 'Classic Tracksuits, Zip Jackets',
  },
];

export type LogoStyle = 'classic' | 'modern' | 'embroidered' | 'sn' | 'sn-chrome' | 'dualtone' | 'custom';
export type LogoTarget = 'chest' | 'pant' | 'back' | 'extra';

export const SN_MONOGRAM_PATHS = [
  "M 56 16 L 132 16 C 138 16 144 19 148 25 L 204 110 C 209 118 206 128 199 133 C 191 138 182 135 177 127 L 128 50 C 125 44 121 40 114 40 L 58 40 C 50 40 46 44 46 48 C 46 52 50 56 58 56 L 94 56 C 116 56 130 70 130 90 C 130 110 116 124 94 124 L 24 124 L 35 100 L 92 100 C 101 100 106 96 106 90 C 106 84 101 80 92 80 L 56 80 C 34 80 22 67 22 48 C 22 29 36 16 56 16 Z",
  "M 186 26 L 210 26 L 210 109 L 186 72 Z",
];

export const MODERN_SLASH_PATHS = [
  "M 301.1 81.6 L 299.5 78.4 L 291.6 75.2 L 286.8 75.2 L 282.1 72.1 L 258.3 68.9 L 239.3 68.9 L 210.7 72.1 L 206.0 75.2 L 199.6 75.2 L 193.3 78.4 L 131.5 76.8 L 107.7 83.2 L 104.5 86.3 L 98.2 87.9 L 96.6 91.1 L 107.7 86.3 L 136.2 81.6 L 158.4 83.2 L 174.3 86.3 L 190.1 94.3 L 202.8 107.0 L 225.0 124.4 L 247.2 137.1 L 250.4 137.1 L 253.5 140.2 L 259.9 141.8 L 263.0 145.0 L 267.8 141.8 L 266.2 138.7 L 256.7 133.9 L 247.2 126.0 L 242.4 124.4 L 236.1 118.0 L 229.8 114.9 L 220.2 103.8 L 213.9 92.7 L 215.5 86.3 L 220.2 81.6 L 229.8 76.8 L 247.2 73.7 L 266.2 73.7 L 288.4 76.8 L 293.2 80.0 Z",
  "M 145.7 70.5 L 155.2 68.9 L 172.7 70.5 L 182.2 73.7 L 194.9 73.7 L 196.5 72.1 L 199.6 70.5 L 182.2 70.5 L 175.9 67.3 L 167.9 65.7 L 153.7 65.7 L 148.9 67.3 Z",
  "M 77.6 54.6 L 72.8 49.9 L 68.0 46.7 L 55.4 40.4 L 55.4 43.5 L 58.5 46.7 L 53.8 49.9 L 41.1 49.9 L 42.7 53.0 L 52.2 53.0 L 66.5 59.4 L 69.6 62.6 L 71.2 62.6 L 72.8 67.3 L 63.3 80.0 L 57.0 86.3 L 44.3 92.7 L 39.5 94.3 L 22.1 94.3 L 18.9 95.9 L 18.9 102.2 L 22.1 103.8 L 30.0 103.8 L 33.2 100.6 L 45.9 100.6 L 57.0 95.9 L 61.7 92.7 L 76.0 78.4 L 80.7 70.5 L 80.7 64.1 Z",
  "M 220.2 64.1 L 213.9 59.4 L 206.0 59.4 L 199.6 56.2 L 177.4 53.0 L 179.0 49.9 L 161.6 49.9 L 152.1 48.3 L 134.6 43.5 L 123.5 37.2 L 120.4 37.2 L 125.1 42.0 L 139.4 48.3 L 145.7 48.3 L 156.8 53.0 L 141.0 54.6 L 115.6 61.0 L 109.3 65.7 L 106.1 65.7 L 87.1 76.8 L 60.1 100.6 L 49.0 103.8 L 37.9 103.8 L 34.8 105.4 L 34.8 108.5 L 37.9 108.5 L 39.5 110.1 L 63.3 108.5 L 104.5 76.8 L 125.1 65.7 L 129.9 64.1 L 136.2 64.1 L 145.7 59.4 L 160.0 57.8 L 188.5 57.8 L 201.2 59.4 L 209.1 62.6 L 215.5 62.6 L 217.1 64.1 Z",
  "M 102.9 29.3 L 104.5 32.4 L 99.8 34.0 L 101.3 37.2 L 102.9 37.2 L 109.3 42.0 L 114.0 46.7 L 117.2 53.0 L 120.4 53.0 L 118.8 45.1 L 115.6 38.8 L 109.3 32.4 Z",
  "M 63.3 35.6 L 68.0 42.0 L 72.8 43.5 L 77.6 46.7 L 83.9 53.0 L 90.2 65.7 L 90.2 59.4 L 88.7 54.6 L 85.5 49.9 L 82.3 46.7 L 74.4 42.0 L 79.1 40.4 L 87.1 43.5 L 98.2 54.6 L 99.8 59.4 L 99.8 42.0 L 96.6 38.8 L 96.6 37.2 L 95.0 35.6 L 77.6 27.7 L 79.1 35.6 L 74.4 37.2 L 71.2 37.2 Z",
  "M 23.7 35.6 L 23.7 42.0 L 28.4 40.4 L 28.4 38.8 L 34.8 38.8 L 34.8 42.0 L 31.6 45.1 L 34.8 51.5 L 47.4 37.2 L 60.1 29.3 L 68.0 26.1 L 80.7 22.9 L 91.8 21.3 L 109.3 26.1 L 125.1 32.4 L 128.3 35.6 L 144.1 42.0 L 148.9 42.0 L 145.7 38.8 L 137.8 37.2 L 134.6 34.0 L 117.2 26.1 L 112.4 26.1 L 104.5 21.3 L 90.2 18.2 L 66.5 15.0 L 42.7 15.0 L 42.7 19.8 L 36.3 22.9 Z"
];

export const EMBROIDERED_BODY_PATH =
  "M 8 177 L 30 185 L 37 185 L 46 182 L 99 179 L 115 173 L 141 170 L 150 164 L 169 159 L 201 144 L 227 137 L 240 127 L 255 124 L 272 115 L 282 114 L 296 107 L 319 105 L 326 101 L 355 101 L 373 107 L 401 131 L 438 154 L 476 165 L 483 171 L 499 175 L 515 186 L 527 191 L 540 193 L 545 187 L 545 181 L 542 177 L 523 164 L 500 144 L 468 124 L 457 120 L 439 106 L 418 83 L 411 65 L 413 59 L 454 63 L 506 61 L 518 56 L 518 52 L 514 50 L 493 50 L 488 48 L 469 50 L 440 47 L 424 48 L 413 43 L 380 40 L 369 37 L 344 37 L 336 34 L 295 36 L 290 38 L 282 37 L 264 40 L 250 36 L 232 35 L 215 28 L 197 27 L 180 22 L 170 22 L 154 17 L 128 13 L 109 13 L 87 23 L 76 37 L 73 60 L 79 70 L 90 73 L 91 87 L 95 92 L 127 87 L 135 93 L 137 99 L 137 117 L 131 127 L 120 139 L 100 151 L 83 154 L 76 158 L 45 167 L 35 167 L 20 173 L 11 173 Z";

export const EMBROIDERED_TEXT_PATH =
  "M 199 235 L 198 242 L 200 246 L 213 247 L 218 242 L 217 234 L 203 233 Z M 507 209 L 504 213 L 503 222 L 504 225 L 502 239 L 505 259 L 507 261 L 515 260 L 517 256 L 517 245 L 520 242 L 529 242 L 533 247 L 532 252 L 534 261 L 543 260 L 546 250 L 545 243 L 547 228 L 547 213 L 546 211 L 539 209 L 534 213 L 534 219 L 532 224 L 526 229 L 518 229 L 517 227 L 518 216 L 517 212 L 514 209 Z M 102 210 L 98 209 L 95 210 L 92 214 L 91 228 L 88 232 L 82 232 L 78 230 L 76 226 L 76 214 L 74 211 L 67 210 L 63 213 L 62 216 L 62 248 L 65 265 L 69 267 L 74 264 L 76 260 L 77 248 L 78 246 L 83 244 L 89 245 L 92 247 L 93 249 L 93 262 L 96 266 L 101 266 L 105 263 L 106 260 L 106 228 L 105 214 Z M 133 208 L 123 209 L 121 211 L 120 215 L 122 248 L 121 257 L 123 266 L 126 267 L 132 266 L 135 263 L 137 256 L 136 212 Z M 18 208 L 14 212 L 10 213 L 7 220 L 7 229 L 9 233 L 15 238 L 5 245 L 6 254 L 11 260 L 21 265 L 39 265 L 44 261 L 48 251 L 47 239 L 40 232 L 46 226 L 45 216 L 37 208 Z M 190 207 L 182 207 L 178 211 L 176 217 L 173 221 L 172 229 L 167 232 L 161 219 L 161 214 L 158 210 L 155 208 L 150 208 L 145 210 L 144 216 L 145 220 L 148 224 L 149 230 L 152 235 L 152 238 L 157 246 L 159 254 L 162 257 L 163 262 L 166 264 L 171 264 L 176 261 L 181 245 L 181 241 L 187 231 L 190 223 L 190 219 L 192 216 L 192 208 Z M 459 207 L 454 209 L 449 215 L 450 229 L 456 235 L 454 237 L 449 237 L 446 239 L 445 242 L 446 246 L 450 254 L 453 255 L 454 258 L 459 260 L 473 260 L 485 254 L 488 248 L 488 238 L 485 234 L 485 229 L 489 224 L 488 219 L 484 211 L 478 208 L 468 206 Z M 397 205 L 394 208 L 393 211 L 393 251 L 394 255 L 398 257 L 421 257 L 432 255 L 435 250 L 434 248 L 430 246 L 412 245 L 409 242 L 411 239 L 417 238 L 418 239 L 423 239 L 430 236 L 432 232 L 430 228 L 414 226 L 412 225 L 411 221 L 413 219 L 417 218 L 421 219 L 430 217 L 433 214 L 434 211 L 433 209 L 423 208 L 411 205 L 403 206 L 402 205 Z M 341 205 L 338 208 L 337 256 L 338 258 L 344 259 L 346 258 L 350 252 L 352 242 L 356 241 L 368 256 L 373 258 L 379 258 L 382 256 L 382 250 L 377 244 L 376 240 L 373 238 L 373 235 L 378 230 L 379 224 L 381 222 L 380 213 L 372 207 L 357 207 L 348 205 Z M 310 205 L 302 205 L 298 208 L 297 213 L 287 231 L 287 235 L 281 249 L 281 253 L 279 256 L 279 259 L 281 261 L 286 262 L 292 259 L 298 251 L 309 250 L 318 259 L 325 260 L 329 258 L 329 252 L 326 245 L 325 238 L 319 230 L 313 208 Z M 267 204 L 261 204 L 257 206 L 256 208 L 257 219 L 256 225 L 254 227 L 249 218 L 249 213 L 245 208 L 238 205 L 230 207 L 228 214 L 229 228 L 228 258 L 231 261 L 235 262 L 240 260 L 242 251 L 241 247 L 244 243 L 254 253 L 258 260 L 261 261 L 268 260 L 271 256 L 270 207 Z";

const SN_CHROME_PRESETS: Array<{ label: string; left: string; right: string }> = [
  { label: 'Original', left: '#e6eaf0', right: '#536fa3' },
  { label: 'Chrome', left: '#ffffff', right: '#8f9bad' },
  { label: 'Gold', left: '#fff1b8', right: '#c99322' },
  { label: 'Ruby', left: '#ffc2c7', right: '#c41f2e' },
  { label: 'Ice Blue', left: '#e6f6ff', right: '#1f74b5' },
  { label: 'Stealth', left: '#7b8494', right: '#222834' },
];

function mixHexColor(hex: string, targetHex: string, t: number): string {
  const parse = (h: string): [number, number, number] => {
    const c = (h || '#888888').replace('#', '').trim();
    const f = c.length === 3 ? c.split('').map((ch) => ch + ch).join('') : c.padEnd(6, '8').slice(0, 6);
    return [parseInt(f.slice(0, 2), 16) || 136, parseInt(f.slice(2, 4), 16) || 136, parseInt(f.slice(4, 6), 16) || 136];
  };
  const [r1, g1, b1] = parse(hex);
  const [r2, g2, b2] = parse(targetHex);
  const ch = (a: number, b: number) => Math.max(0, Math.min(255, Math.round(a + (b - a) * t))).toString(16).padStart(2, '0');
  return `#${ch(r1, r2)}${ch(g1, g2)}${ch(b1, b2)}`;
}

/** Shared SVG inner markup for the 3D glossy metallic SN badge (identical in live preview & HD export). */
function buildSnChromeSvgInner(rawId: string, leftHex: string, rightHex: string): string {
  const safeL = (leftHex || '#e6eaf0').replace(/[^#a-fA-F0-9]/g, '') || '#e6eaf0';
  const safeR = (rightHex || '#536fa3').replace(/[^#a-fA-F0-9]/g, '') || '#536fa3';
  const lHi = mixHexColor(safeL, '#ffffff', 0.48);
  const lLo = mixHexColor(safeL, '#18202c', 0.34);
  const rHi = mixHexColor(safeR, '#ffffff', 0.36);
  const rLo = mixHexColor(safeR, '#0e131d', 0.42);
  const rimId = `snc-rim-${rawId}`;
  const coreId = `snc-core-${rawId}`;
  const specId = `snc-spec-${rawId}`;
  const clipId = `snc-clip-${rawId}`;
  const dPaths = SN_MONOGRAM_PATHS.map((d) => `<path d="${d}" />`).join('');
  return `<defs>
    <linearGradient id="${rimId}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" />
      <stop offset="28%" stop-color="#d7dde6" />
      <stop offset="56%" stop-color="#697383" />
      <stop offset="82%" stop-color="#cfd6e0" />
      <stop offset="100%" stop-color="#8c96a5" />
    </linearGradient>
    <linearGradient id="${coreId}" x1="4%" y1="22%" x2="96%" y2="78%">
      <stop offset="0%" stop-color="${lHi}" />
      <stop offset="28%" stop-color="${safeL}" />
      <stop offset="48%" stop-color="${lLo}" />
      <stop offset="56%" stop-color="${rHi}" />
      <stop offset="78%" stop-color="${safeR}" />
      <stop offset="100%" stop-color="${rLo}" />
    </linearGradient>
    <linearGradient id="${specId}" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.72" />
      <stop offset="38%" stop-color="#ffffff" stop-opacity="0.16" />
      <stop offset="52%" stop-color="#000000" stop-opacity="0.18" />
      <stop offset="78%" stop-color="#ffffff" stop-opacity="0.22" />
      <stop offset="100%" stop-color="#000000" stop-opacity="0.34" />
    </linearGradient>
    <clipPath id="${clipId}">${dPaths}</clipPath>
  </defs>
  <g transform="translate(8,8) scale(0.93,0.90)" stroke-linejoin="round" stroke-linecap="round">
    <g fill="#0b0e14" stroke="#0b0e14" stroke-width="20">${dPaths}</g>
    <g fill="url(#${rimId})" stroke="url(#${rimId})" stroke-width="13">${dPaths}</g>
    <g fill="#1b222e" stroke="#1b222e" stroke-width="5.5">${dPaths}</g>
    <g fill="url(#${coreId})">${dPaths}</g>
    <rect x="-10" y="-10" width="260" height="180" fill="url(#${specId})" clip-path="url(#${clipId})" />
  </g>`;
}

export function ShivNareshSvgLogo({
  color = '#ffffff',
  textColor,
  className = '',
  curved = true,
  curvatureDepth = 14,
  curveDirection = 'standard',
  logoStyle = 'classic',
  customLogoUrl = null,
}: {
  color?: string;
  textColor?: string;
  className?: string;
  curved?: boolean;
  curvatureDepth?: number;
  curveDirection?: 'standard' | 'left' | 'right';
  logoStyle?: LogoStyle;
  customLogoUrl?: string | null;
}) {
  const curveId = useId();
  const rawId = curveId.replace(/[^a-zA-Z0-9_-]/g, '');
  const arcPathId = `sn-arc-${rawId}`;
  const threadFilterId = `sn-thread-3d-${rawId}`;

  const resolvedColor = color || (logoStyle === 'embroidered' ? '#e52b38' : '#ffffff');
  const resolvedTextColor = textColor || '#ffffff';

  if (logoStyle === 'dualtone') {
    const symFilterId = `sn-dual-sym-${rawId}`;
    const txtFilterId = `sn-dual-txt-${rawId}`;
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 489 212"
        width="100%"
        height="100%"
        className={className}
      >
        <defs>
          <filter id={symFilterId} colorInterpolationFilters="sRGB">
            <feFlood floodColor={resolvedColor} result="flood" />
            <feComposite in="flood" in2="SourceGraphic" operator="arithmetic" k1="1" k2="0" k3="0" k4="0" result="tinted" />
            <feComposite in="tinted" in2="SourceAlpha" operator="in" />
          </filter>
          <filter id={txtFilterId} colorInterpolationFilters="sRGB">
            <feFlood floodColor={resolvedTextColor} result="flood" />
            <feComposite in="flood" in2="SourceGraphic" operator="arithmetic" k1="1" k2="0" k3="0" k4="0" result="tinted" />
            <feComposite in="tinted" in2="SourceAlpha" operator="in" />
          </filter>
        </defs>
        <image href="/logos/dualtone-symbol.png" width="489" height="212" filter={`url(#${symFilterId})`} />
        <image href="/logos/dualtone-text.png" width="489" height="212" filter={`url(#${txtFilterId})`} />
      </svg>
    );
  }

  if (logoStyle === 'custom' && customLogoUrl) {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 400 200"
        width="100%"
        height="100%"
        className={className}
      >
        <image
          href={customLogoUrl}
          width="400"
          height="200"
          preserveAspectRatio="xMidYMid meet"
        />
      </svg>
    );
  }

  if (logoStyle === 'modern') {
    // 1. Modern Speed-Slash Cheetah Icon (Negative Space Claw Cuts - No text)
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 320 160"
        width="100%"
        height="100%"
        className={className}
        style={{ color: resolvedColor }}
      >
        <g fill={resolvedColor}>
          {MODERN_SLASH_PATHS.map((d, i) => (
            <path key={i} d={d} />
          ))}
        </g>
      </svg>
    );
  }

  if (logoStyle === 'sn-chrome') {
    const leftTone = color && color.toLowerCase() !== '#ffffff' ? color : '#e6eaf0';
    const rightTone = textColor && textColor.toLowerCase() !== '#ffffff' ? textColor : '#536fa3';
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 236 156"
        width="100%"
        height="100%"
        className={className}
        dangerouslySetInnerHTML={{ __html: buildSnChromeSvgInner(rawId, leftTone, rightTone) }}
      />
    );
  }

  if (logoStyle === 'sn') {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 236 156"
        width="100%"
        height="100%"
        className={className}
        style={{ color: resolvedColor }}
      >
        <g fill={resolvedColor}>
          {SN_MONOGRAM_PATHS.map((d, i) => (
            <path key={i} d={d} />
          ))}
        </g>
      </svg>
    );
  }

  if (logoStyle === 'embroidered') {
    // 2. Authentic Needle & Thread Embroidered Cheetah + Block Lettering from Transparent Master Asset
    const isRed = resolvedColor.toLowerCase() === '#e52b38' || resolvedColor.toLowerCase() === '#e5373f' || resolvedColor.toLowerCase() === '#ff0000';
    const isWhite = resolvedColor.toLowerCase() === '#ffffff' || resolvedColor.toLowerCase() === '#fff';
    const logoSrc = isRed ? '/logos/shivnaresh-embroidery-red.png' : '/logos/shivnaresh-embroidery-white.png';

    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 939 409"
        width="100%"
        height="100%"
        className={className}
        style={{ color: resolvedColor }}
      >
        <defs>
          <filter id={threadFilterId} colorInterpolationFilters="sRGB">
            <feFlood floodColor={resolvedColor} result="flood" />
            <feComposite in="flood" in2="SourceGraphic" operator="arithmetic" k1="1" k2="0" k3="0" k4="0" result="tinted" />
            <feComposite in="tinted" in2="SourceAlpha" operator="in" />
          </filter>
        </defs>
        <image
          href={logoSrc}
          filter={!isRed && !isWhite ? `url(#${threadFilterId})` : undefined}
          width="939"
          height="409"
        />
      </svg>
    );
  }

  // 3. Classic Cheetah Logo + Curved/Straight SHIV-NARESH
  const yStart = curveDirection === 'left' ? 188 : curveDirection === 'right' ? 180 : 185;
  const yMid = 185 - Math.max(0, curvatureDepth);
  const yEnd = curveDirection === 'left' ? 180 : curveDirection === 'right' ? 188 : 185;
  const emblemRot = curveDirection === 'left' ? -2.5 : curveDirection === 'right' ? +1.5 : -0.8;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 360 210"
      width="100%"
      height="100%"
      className={className}
      style={{ color: resolvedColor }}
    >
      <defs>
        <path id={arcPathId} d={`M 28,${yStart} Q 180,${yMid} 332,${yEnd}`} fill="none" />
      </defs>
      <g transform={`translate(14, 15) rotate(${emblemRot}, 180, 60)`}>
        <path
          fill={resolvedColor}
          d="M 70 2 L 66 3 L 60 6 L 55 10 L 50 15 L 47 19 L 45 22 L 42 28 L 41 31 L 41 38 L 43 41 L 46 43 L 49 43 L 51 42 L 52 39 L 54 37 L 58 37 L 60 39 L 60 42 L 59 44 L 56 47 L 56 50 L 59 53 L 61 53 L 63 52 L 65 51 L 67 49 L 73 46 L 76 45 L 79 46 L 81 47 L 83 49 L 83 50 L 86 53 L 87 55 L 87 64 L 86 67 L 85 70 L 82 75 L 74 83 L 71 85 L 67 87 L 61 90 L 54 93 L 49 95 L 33 100 L 19 103 L 12 105 L 9 106 L 6 107 L 4 108 L 4 113 L 35 113 L 39 112 L 46 110 L 56 107 L 62 105 L 71 102 L 79 99 L 97 92 L 106 87 L 111 86 L 122 80 L 142 71 L 151 67 L 158 64 L 170 59 L 175 57 L 180 55 L 196 49 L 200 48 L 211 48 L 214 49 L 220 52 L 223 54 L 230 60 L 238 65 L 243 68 L 250 72 L 256 75 L 266 80 L 269 81 L 272 82 L 277 82 L 281 83 L 285 84 L 290 86 L 298 90 L 318 102 L 320 103 L 322 104 L 329 104 L 329 99 L 327 95 L 322 91 L 314 87 L 307 82 L 300 76 L 293 71 L 290 70 L 283 64 L 276 60 L 274 60 L 271 58 L 267 55 L 262 51 L 261 50 L 257 46 L 253 41 L 251 38 L 249 35 L 248 33 L 246 28 L 245 25 L 246 19 L 287 19 L 297 18 L 298 17 L 305 17 L 307 14 L 308 12 L 308 9 L 306 9 L 302 11 L 294 12 L 257 12 L 246 10 L 241 8 L 225 5 L 217 4 L 201 4 L 192 5 L 179 7 L 166 10 L 158 11 L 140 11 L 130 10 L 122 9 L 102 6 L 89 3 L 79 2 Z"
        />
      </g>
      {curved ? (
        <text
          fontFamily="-apple-system, BlinkMacSystemFont, Arial, sans-serif"
          fontSize="35"
          fontWeight="900"
          letterSpacing="4"
          fill={resolvedColor}
        >
          <textPath href={`#${arcPathId}`} startOffset="50%" textAnchor="middle">
            SHIV-NARESH
          </textPath>
        </text>
      ) : (
        <text
          x="180"
          y="180"
          textAnchor="middle"
          fontFamily="-apple-system, BlinkMacSystemFont, Arial, sans-serif"
          fontSize="36"
          fontWeight="900"
          letterSpacing="4"
          fill={resolvedColor}
        >
          SHIV-NARESH
        </text>
      )}
    </svg>
  );
}

/* ----------------------------------------------------------------
   Image confirmation popup — shown after the user selects a file
   ---------------------------------------------------------------- */
function ImageConfirmPopup({
  preview,
  kind,
  onConfirm,
  onCancel,
}: {
  preview: string;
  kind: 'cloth' | 'model';
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/85 p-4 backdrop-blur-md">
      <div className="w-full max-w-sm rounded-2xl border border-white/20 bg-[#111116] p-6 shadow-2xl">
        <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-white/50">
          Confirm {kind === 'cloth' ? 'Garment' : 'Model'} Image
        </p>
        <div className="mt-4 flex justify-center overflow-hidden rounded-2xl border border-white/10 bg-black/40">
          <img
            src={preview}
            alt="Preview"
            className="max-h-64 w-auto rounded-xl object-contain shadow-lg"
          />
        </div>
        <p className="mt-4 text-center text-xs text-white/70">
          Ensure the image is sharp and properly lit. Click <strong className="text-white">OK</strong> to accept.
        </p>
        <div className="mt-5 flex gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="flex-1 rounded-full border border-white/20 py-2.5 text-xs font-semibold text-white/60 hover:border-white/40 hover:text-white transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="flex-1 rounded-full bg-white py-2.5 text-xs font-bold uppercase tracking-wider text-gray-900 hover:bg-gray-100 transition-colors"
          >
            OK, Use This
          </button>
        </div>
      </div>
    </div>
  );
}

export function safeOpenMediaInNewTab(
  mediaUrl: string,
  title = 'PixelJadu Media Preview',
  targetWin?: Window | null,
  gallery?: { items: Array<{ url: string; title?: string }>; startIndex?: number }
) {
  if (!mediaUrl) return;
  const normalizeSafeUrl = (raw: string): string => {
    let u = resolveImageUrl(raw);
    if (/fashn\.ai/i.test(u)) u = getProxiedImageUrl(u);
    if (u && !u.startsWith('http') && !u.startsWith('data:') && !u.startsWith('blob:')) {
      u = window.location.origin + (u.startsWith('/') ? u : '/' + u);
    }
    const ok =
      /^https?:\/\//i.test(u) ||
      /^data:image\/(png|jpe?g|webp|gif|svg\+xml);base64,/i.test(u) ||
      /^blob:/i.test(u);
    return ok ? u : '';
  };

  const resolved = normalizeSafeUrl(mediaUrl);
  if (!resolved) {
    console.warn('[safeOpenMediaInNewTab] Blocked unsafe media URL scheme');
    return;
  }

  const escapeHtmlAttr = (s: string) =>
    String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  const safeResolved = escapeHtmlAttr(resolved);
  const safeTitle = escapeHtmlAttr(title);

  // Sanitized gallery list for arrow navigation across Ready to Use / current folder images
  const rawGallery = Array.isArray(gallery?.items)
    ? gallery!.items
        .map((it) => ({ url: normalizeSafeUrl(it.url), title: String(it.title || 'PixelJadu Render') }))
        .filter((it) => Boolean(it.url) && !/\.mp4(\?|$)/i.test(it.url))
    : [];
  const hasGallery = rawGallery.length > 1;
  const startIdx = hasGallery
    ? Math.max(0, Math.min(rawGallery.length - 1, Number.isFinite(gallery?.startIndex) ? Number(gallery!.startIndex) : rawGallery.findIndex((it) => it.url === resolved)))
    : 0;
  const safeGalleryJson = JSON.stringify(rawGallery).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');

  const win = targetWin && !targetWin.closed ? targetWin : window.open('', '_blank');
  if (win) {
    try {
      const isVideo = resolved.endsWith('.mp4') || resolved.includes('.mp4');
      win.document.open();
      win.document.write(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${safeTitle}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { width: 100%; height: 100%; background: #070709; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; overflow: hidden; user-select: none; }
    #topBar { position: fixed; top: 14px; left: 50%; transform: translateX(-50%); z-index: 100; display: flex; align-items: center; gap: 8px; background: rgba(14, 14, 18, 0.92); border: 1px solid rgba(255, 255, 255, 0.15); border-radius: 9999px; padding: 6px 14px; box-shadow: 0 16px 36px rgba(0, 0, 0, 0.8); font-size: 12px; max-width: 96vw; flex-wrap: nowrap; white-space: nowrap; }
    .brand { color: #e5373f; font-weight: 800; letter-spacing: 0.5px; font-size: 11px; margin-right: 4px; text-transform: uppercase; }
    .btn { background: rgba(255, 255, 255, 0.08); border: 1px solid rgba(255, 255, 255, 0.14); color: #fff; border-radius: 9999px; padding: 4px 10px; font-size: 11px; font-weight: 600; cursor: pointer; transition: all 0.15s; display: inline-flex; align-items: center; justify-content: center; text-decoration: none; }
    .btn:hover { background: #e5373f; border-color: #e5373f; }
    .btn:active { transform: scale(0.95); }
    #counter { font-weight: 700; color: #C9A468; font-size: 11px; font-variant-numeric: tabular-nums; padding: 0 4px; }
    #zoomVal { font-weight: 700; color: #38bdf8; min-width: 44px; text-align: center; font-variant-numeric: tabular-nums; font-size: 11px; }
    #viewport { width: 100vw; height: 100vh; display: flex; align-items: center; justify-content: center; cursor: grab; overflow: hidden; position: relative; }
    #viewport.dragging { cursor: grabbing; }
    #previewImg { max-width: 88vw; max-height: 88vh; object-fit: contain; border-radius: 6px; box-shadow: 0 25px 60px -15px rgba(0, 0, 0, 0.95); transform-origin: center center; transition: transform 0.06s ease-out; pointer-events: auto; }
    .navArrow { position: fixed; top: 50%; transform: translateY(-50%); z-index: 95; width: 46px; height: 46px; border-radius: 9999px; background: rgba(14, 14, 18, 0.85); border: 1px solid rgba(255, 255, 255, 0.22); color: #fff; font-size: 28px; line-height: 1; display: flex; align-items: center; justify-content: center; cursor: pointer; transition: background 0.15s, border-color 0.15s, transform 0.12s; box-shadow: 0 12px 30px rgba(0,0,0,0.65); }
    .navArrow:hover { background: #C9A468; color: #14110B; border-color: #C9A468; }
    .navArrow:active { transform: translateY(-50%) scale(0.92); }
    #btnPrev { left: 16px; }
    #btnNext { right: 16px; }
    #hints { position: fixed; bottom: 14px; left: 50%; transform: translateX(-50%); font-size: 11px; color: rgba(255, 255, 255, 0.6); pointer-events: none; background: rgba(0,0,0,0.72); padding: 4px 12px; border-radius: 9999px; border: 1px solid rgba(255,255,255,0.08); white-space: nowrap; }
    video { max-width: 90vw; max-height: 90vh; border-radius: 8px; box-shadow: 0 25px 60px rgba(0,0,0,0.9); }
  </style>
</head>
<body>
  ${isVideo ? `
    <div id="viewport">
      <video src="${safeResolved}" controls autoplay loop playsinline></video>
    </div>
  ` : `
    <div id="topBar">
      <span class="brand">PixelJadu</span>
      ${hasGallery ? `<button class="btn" id="btnPrevTop" title="Previous (Left Arrow)">‹</button><span id="counter">${startIdx + 1} / ${rawGallery.length}</span><button class="btn" id="btnNextTop" title="Next (Right Arrow)">›</button>` : ''}
      <button class="btn" id="btnZoomOut" title="Zoom Out (–)">–</button>
      <span id="zoomVal">100%</span>
      <button class="btn" id="btnZoomIn" title="Zoom In (+)">+</button>
      <button class="btn" id="btnFit" title="Fit to Screen (0)">Fit</button>
      <button class="btn" id="btnActual" title="100% Actual Size">1:1</button>
      <a class="btn" id="btnDownload" href="${safeResolved}" download="shivnaresh-master-view.png" style="background:#059669;border-color:#10b981;">Download</a>
    </div>
    ${hasGallery ? `<button class="navArrow" id="btnPrev" title="Previous image (Left Arrow)" aria-label="Previous image">‹</button><button class="navArrow" id="btnNext" title="Next image (Right Arrow)" aria-label="Next image">›</button>` : ''}
    <div id="viewport">
      <img id="previewImg" src="${safeResolved}" alt="Preview" draggable="false" />
    </div>
    <div id="hints">${hasGallery ? 'Left / Right arrow keys or ‹ › buttons to switch images &bull; ' : ''}Scroll to zoom &bull; Drag to pan &bull; Double click to zoom</div>
    <script>
      (function() {
        var img = document.getElementById('previewImg');
        var vp = document.getElementById('viewport');
        var zoomVal = document.getElementById('zoomVal');
        var dlBtn = document.getElementById('btnDownload');
        var counterEl = document.getElementById('counter');
        var gallery = ${safeGalleryJson};
        var idx = ${startIdx};
        var scale = 1;
        var panX = 0;
        var panY = 0;
        var isDragging = false;
        var startX = 0;
        var startY = 0;

        function update() {
          img.style.transform = 'translate(' + panX + 'px, ' + panY + 'px) scale(' + scale + ')';
          zoomVal.textContent = Math.round(scale * 100) + '%';
        }

        function preload(i) {
          if (!gallery || gallery.length < 2) return;
          var wrapped = (i + gallery.length) % gallery.length;
          var p = new Image();
          p.src = gallery[wrapped].url;
        }

        function showIndex(nextIdx) {
          if (!gallery || gallery.length < 2) return;
          idx = (nextIdx + gallery.length) % gallery.length;
          var item = gallery[idx];
          scale = 1; panX = 0; panY = 0;
          update();
          img.src = item.url;
          document.title = item.title || 'PixelJadu Media Preview';
          if (dlBtn) {
            dlBtn.href = item.url;
            var slug = (item.title || 'render').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 40) || 'render';
            dlBtn.download = 'pixeljadu-' + slug + '.png';
          }
          if (counterEl) counterEl.textContent = (idx + 1) + ' / ' + gallery.length;
          preload(idx + 1);
          preload(idx - 1);
        }

        function zoom(factor, cx, cy) {
          var prevScale = scale;
          scale = Math.min(8, Math.max(0.2, scale * factor));
          if (cx !== undefined && cy !== undefined) {
            panX -= (cx - window.innerWidth / 2 - panX) * (scale / prevScale - 1);
            panY -= (cy - window.innerHeight / 2 - panY) * (scale / prevScale - 1);
          }
          update();
        }

        document.getElementById('btnZoomIn').onclick = function() { zoom(1.25); };
        document.getElementById('btnZoomOut').onclick = function() { zoom(0.8); };
        document.getElementById('btnFit').onclick = function() { scale = 1; panX = 0; panY = 0; update(); };
        document.getElementById('btnActual').onclick = function() {
          if (img.naturalWidth && img.clientWidth) {
            scale = img.naturalWidth / img.clientWidth;
          } else {
            scale = 1.6;
          }
          panX = 0; panY = 0;
          update();
        };

        if (gallery && gallery.length > 1) {
          document.getElementById('btnPrev').onclick = function() { showIndex(idx - 1); };
          document.getElementById('btnNext').onclick = function() { showIndex(idx + 1); };
          document.getElementById('btnPrevTop').onclick = function() { showIndex(idx - 1); };
          document.getElementById('btnNextTop').onclick = function() { showIndex(idx + 1); };
          preload(idx + 1);
          preload(idx - 1);
        }

        vp.addEventListener('wheel', function(e) {
          e.preventDefault();
          var factor = e.deltaY < 0 ? 1.15 : 0.87;
          zoom(factor, e.clientX, e.clientY);
        }, { passive: false });

        vp.addEventListener('mousedown', function(e) {
          if (e.target.tagName === 'BUTTON' || e.target.tagName === 'A') return;
          isDragging = true;
          vp.classList.add('dragging');
          startX = e.clientX - panX;
          startY = e.clientY - panY;
        });

        window.addEventListener('mousemove', function(e) {
          if (!isDragging) return;
          panX = e.clientX - startX;
          panY = e.clientY - startY;
          update();
        });

        window.addEventListener('mouseup', function() {
          isDragging = false;
          vp.classList.remove('dragging');
        });

        vp.addEventListener('dblclick', function(e) {
          if (scale > 1.2) {
            scale = 1; panX = 0; panY = 0;
          } else {
            zoom(2.5, e.clientX, e.clientY);
          }
          update();
        });

        window.addEventListener('keydown', function(e) {
          if (e.key === 'ArrowLeft' && gallery && gallery.length > 1) { e.preventDefault(); showIndex(idx - 1); }
          else if (e.key === 'ArrowRight' && gallery && gallery.length > 1) { e.preventDefault(); showIndex(idx + 1); }
          else if (e.key === '+' || e.key === '=') zoom(1.2);
          else if (e.key === '-' || e.key === '_') zoom(0.8);
          else if (e.key === '0') { scale = 1; panX = 0; panY = 0; update(); }
        });
      })();
    </script>
  `}
</body>
</html>`);
      win.document.close();
      return;
    } catch (e) {
      console.warn('Direct document write error, navigating to URL:', e);
      try {
        win.location.href = resolved;
        return;
      } catch { }
    }
  }

  const a = document.createElement('a');
  a.href = resolved;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.title = title;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    try { document.body.removeChild(a); } catch { }
  }, 1000);
}

function classifyGarmentByHeuristic(name: string): GarmentRole {
  const n = name.toLowerCase();
  if (/left.*(bottom|leg|pant)|(bottom|pant).*left/.test(n)) return 'left-bottom';
  if (/right.*(bottom|leg|pant)|(bottom|pant).*right/.test(n)) return 'right-bottom';
  if (/left.*sleeve|sleeve.*left/.test(n)) return 'left-sleeve';
  if (/right.*sleeve|sleeve.*right/.test(n)) return 'right-sleeve';
  if (/logo|badge|crest|brand|emblem|patch/.test(n)) return 'logo';
  if (/pant|trouser|short|bottom|lower|leg|waist|cargo|jean|denim|jogger/.test(n)) return 'bottom';
  if (/back|rear|behind|dorsal/.test(n)) return 'top-back';
  if (/front|chest|jacket|hoodie|shirt|tee|top|upper|jersey|coat|sweater/.test(n)) return 'top-front';
  return 'top-front';
}

/* ----------------------------------------------------------------
   Garment Photography Tour & Guidelines (DO vs DON'T Real References)
   ---------------------------------------------------------------- */
interface PhotoGuideStep {
  step: number;
  badge: string;
  title: string;
  tagline: string;
  doBadge: string;
  doImage: string;
  doHeadline: string;
  doBullets: string[];
  dontBadge: string;
  dontImage: string;
  dontHeadline: string;
  dontBullets: string[];
  whyItMatters: string;
}

const PHOTO_GUIDE_STEPS: PhotoGuideStep[] = [
  {
    step: 1,
    badge: 'Step 1 of 4',
    title: 'Surface & Background: Pure White vs Textured Turf',
    tagline: 'Clean background segmentation is the foundation of high-fidelity garment synthesis',
    doBadge: 'DO · Pure White Seamless Surface',
    doImage: '/guidelines/white-shirt-clean-bg.jpg',
    doHeadline: 'Clean white studio surface for crisp garment extraction',
    doBullets: [
      'Clean, flat white surface with high overhead lighting.',
      'Pure seamless contrast on every outer seam and cuff.',
      'Enables AI to cleanly isolate the garment without background spill.',
    ],
    dontBadge: 'AVOID · Artificial Grass, Turf, or Printed Sheets',
    dontImage: '/guidelines/hoodie-wide-turf.jpg',
    dontHeadline: 'Textured green turf & floor wrinkles',
    dontBullets: [
      'Green turf texture bleeds directly into fabric edges.',
      'Floor wrinkles and ground shadows distort silhouette outlines.',
      'Forces neural network to guess boundaries, causing messy cuts and color tinting.',
    ],
    whyItMatters:
      'Notice the contrast between the white shirt on white background vs the hoodie on green turf: textured backgrounds like artificial grass confuse AI edge segmentation, resulting in messy outlines and greenish reflections on the model.',
  },
  {
    step: 2,
    badge: 'Step 2 of 4',
    title: 'Sleeve Placement: Spread Wide at 45° (Front & Back Photos)',
    tagline: 'Lay garment completely flat with arms spread wide at 45° angles and cuffs flat',
    doBadge: 'DO · Sleeves Spread Wide at 45°',
    doImage: '/guidelines/white-shirt-45deg.jpg',
    doHeadline: 'White shirt with both sleeves spread wide at 45° angles',
    doBullets: [
      'Both sleeves extended wide at natural 45° angles.',
      'Wrist cuffs flat, armpit seams open, and collar centered.',
      'Allows AI to accurately map arm trajectory and sleeve length.',
    ],
    dontBadge: 'AVOID · Bunched Sleeves & Red Collar Tags',
    dontImage: '/guidelines/hoodie-wide-turf.jpg',
    dontHeadline: 'Garment flat-lay with bunched folds & hanging price tags',
    dontBullets: [
      'Never fold sleeves across the chest or tuck cuffs under.',
      'Red price tags near collar trick AI into hallucinating a quarter-zip zipper!',
      'Bunched fabric curves distort sleeve striping and proportions.',
    ],
    whyItMatters:
      'Notice the 45° sleeve spread of the white shirt: wide, straight arm angles give the AI accurate spatial geometry. Bunched sleeves or collar tags trick the AI into inventing unwanted zippers or twisting sleeve graphics.',
  },
  {
    step: 3,
    badge: 'Step 3 of 4',
    title: 'Chest Artwork & Small Typography Macro Zoom',
    tagline: 'Dedicated macro zoom crop centered directly on central graphics and slogans',
    doBadge: 'DO · Dedicated Macro Zoom on Artwork',
    doImage: '/guidelines/logo-zoom-right.jpg',
    doHeadline: 'High-resolution macro crop of text & icons',
    doBullets: [
      'Close-up photo focused directly on chest graphics ("CHEAT CODE // ACTIVATED").',
      'Pixel icons (dinosaur, cactus) and letterforms are sharp and flat.',
      'Zero fold creases or wrinkles cutting through typography.',
    ],
    dontBadge: 'AVOID · Distant Wide Shot (No Macro Crop)',
    dontImage: '/guidelines/hoodie-wide-turf.jpg',
    dontHeadline: 'Far-away wide shot where small text is tiny & unreadable',
    dontBullets: [
      'Relying solely on a distant wide photo where chest text is low-res.',
      'Low-resolution typography forces AI to scramble text into gibberish.',
      'Always upload an extra macro zoom photo for any logo or text print.',
    ],
    whyItMatters:
      'When AI only receives a distant wide photo of the full garment, small chest letters lack pixel resolution, causing the neural network to hallucinate scrambled letters. A dedicated macro zoom guarantees 100% sharp text.',
  },
  {
    step: 4,
    badge: 'Step 4 of 4',
    title: 'Track Pants & Lowers: Both Legs Separated',
    tagline: 'Bottoms must be laid flat showing both legs separated down to the ankle cuffs',
    doBadge: 'DO · Both Legs Separated to Ankle Cuffs',
    doImage: '/guidelines/pants-right.jpg',
    doHeadline: 'Full-length track pants laid flat with both legs open',
    doBullets: [
      'Both legs spread wide and straight down to the ankle cuffs.',
      'Waistband, pockets, and brand logo ("D Sports") fully visible.',
      'Seamless white background ensures crisp leg cutouts.',
    ],
    dontBadge: 'AVOID · Pants Folded in Half (Single Leg)',
    dontImage: '/guidelines/pants-wrong.jpg',
    dontHeadline: 'Pants folded sideways with only one leg visible',
    dontBullets: [
      'Never fold pants in half so only one leg is in view.',
      'Avoid bunching knees or shooting on green artificial grass.',
      'AI cannot detect bilateral length and may generate shorts or merged legs!',
    ],
    whyItMatters:
      'When track pants are folded sideways showing only one leg, the AI model lacks bilateral leg data and often generates knee-length shorts or asymmetric trousers.',
  },
];

function GarmentPhotoTourModal({
  isOpen,
  onClose,
  onStartUpload,
  step,
  setStep,
  alwaysShow,
  setAlwaysShow,
  isLight,
}: {
  isOpen: boolean;
  onClose: () => void;
  onStartUpload: () => void;
  step: number;
  setStep: (s: number | ((prev: number) => number)) => void;
  alwaysShow: boolean;
  setAlwaysShow: (val: boolean) => void;
  isLight: boolean;
}) {
  // Preload all guideline reference photos synchronously so step transitions have 0 latency/flicker
  useEffect(() => {
    PHOTO_GUIDE_STEPS.forEach((s) => {
      const img1 = new Image();
      img1.src = s.doImage;
      const img2 = new Image();
      img2.src = s.dontImage;
    });
  }, []);

  if (!isOpen) return null;
  const isLast = step === PHOTO_GUIDE_STEPS.length - 1;

  return (
    <div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/80 p-3 sm:p-5 backdrop-blur-md animate-in fade-in duration-150">
      <div
        className={`w-full max-w-3xl h-[88vh] max-h-[700px] rounded-2xl border shadow-2xl overflow-hidden flex flex-col select-none ${isLight ? 'bg-white border-zinc-300 text-zinc-900' : 'bg-[#0f0f14] border-zinc-800 text-zinc-100'
          }`}
      >
        {/* Header */}
        <div
          className={`shrink-0 px-5 py-4 border-b flex items-center justify-between ${isLight ? 'border-zinc-200 bg-zinc-50' : 'border-zinc-800/80 bg-zinc-900/40'
            }`}
        >
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-zinc-800 text-base text-zinc-200 border border-zinc-700/60 shadow-inner">

            </span>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold tracking-tight">Garment Photography Guidelines</h3>
                <span className="rounded-full bg-zinc-800 border border-zinc-700 px-2 py-0.5 text-[10px] font-medium text-zinc-300">
                  Step {step + 1} of {PHOTO_GUIDE_STEPS.length}
                </span>
              </div>
              <p className={`text-[11px] ${isLight ? 'text-zinc-600' : 'text-zinc-400'}`}>
                Side-by-side real camera references for 100% accurate AI photoshoot synthesis
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close photo tour"
            className={`h-8 w-8 rounded-lg flex items-center justify-center transition text-sm cursor-pointer ${isLight ? 'hover:bg-zinc-200 text-zinc-600' : 'hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100'
              }`}
          >
            ✕
          </button>
        </div>

        {/* Segmented Bar (Dynamic per step count) */}
        <div
          className="shrink-0 grid gap-1.5 px-5 pt-3 pb-1"
          style={{ gridTemplateColumns: `repeat(${PHOTO_GUIDE_STEPS.length}, minmax(0, 1fr))` }}
        >
          {PHOTO_GUIDE_STEPS.map((s, idx) => (
            <button
              key={s.step}
              type="button"
              onClick={() => setStep(idx)}
              className={`h-1.5 rounded-full transition-colors duration-150 cursor-pointer ${idx === step
                ? 'bg-[#e5373f] ring-2 ring-[#e5373f]/30'
                : idx < step
                  ? 'bg-emerald-500'
                  : isLight ? 'bg-zinc-200' : 'bg-zinc-800'
                }`}
              title={`Step ${s.step}: ${s.title}`}
            />
          ))}
        </div>

        {/* Main Content Area - Pre-renders all steps into DOM so all images remain decoded with 0ms transition lag */}
        <div className="p-5 flex-1 overflow-y-auto">
          {PHOTO_GUIDE_STEPS.map((s, idx) => {
            const isCurrent = idx === step;
            return (
              <div
                key={s.step}
                className={`space-y-3.5 ${isCurrent ? 'block' : 'hidden'}`}
                style={{ display: isCurrent ? 'block' : 'none' }}
              >
                {/* Step Headline */}
                <div>
                  <h4 className="text-base font-semibold tracking-tight">{s.title}</h4>
                  <p className={`text-xs mt-0.5 ${isLight ? 'text-zinc-600' : 'text-zinc-400'}`}>{s.tagline}</p>
                </div>

                {/* Real Photos DO vs DON'T Side-by-Side Comparison */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  {/* DO Card */}
                  <div
                    className={`rounded-xl border p-3.5 flex flex-col ${isLight
                      ? 'border-emerald-300 bg-emerald-50/40 text-emerald-950'
                      : 'border-emerald-500/25 bg-emerald-950/20 text-emerald-100'
                      }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border border-emerald-500/40 bg-emerald-500/15 text-emerald-400">
                        <span className="font-bold">✓</span> {s.doBadge}
                      </span>
                    </div>
                    <div className="relative aspect-[4/3] w-full rounded-lg overflow-hidden bg-black/70 border border-emerald-500/20 mb-2.5 flex items-center justify-center">
                      <img
                        src={s.doImage}
                        alt={s.doBadge}
                        className="h-full w-full object-contain"
                        loading="eager"
                        decoding="sync"
                      />
                    </div>
                    <p className={`text-xs font-semibold mb-1.5 ${isLight ? 'text-emerald-900' : 'text-emerald-200'}`}>
                      {s.doHeadline}
                    </p>
                    <ul className="space-y-1 text-[11px] min-h-[64px]">
                      {s.doBullets.map((bullet, i) => (
                        <li key={i} className={`flex items-start gap-1.5 leading-snug ${isLight ? 'text-emerald-950' : 'text-emerald-200/80'}`}>
                          <span className="text-emerald-500 font-bold shrink-0">✓</span>
                          <span>{bullet}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {/* DON'T Card */}
                  <div
                    className={`rounded-xl border p-3.5 flex flex-col ${isLight
                      ? 'border-rose-300 bg-rose-50/40 text-rose-950'
                      : 'border-rose-500/25 bg-rose-950/20 text-rose-100'
                      }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border border-rose-500/40 bg-rose-500/15 text-rose-400">
                        <span className="font-bold">✕</span> {s.dontBadge}
                      </span>
                    </div>
                    <div className="relative aspect-[4/3] w-full rounded-lg overflow-hidden bg-black/70 border border-rose-500/20 mb-2.5 flex items-center justify-center">
                      <img
                        src={s.dontImage}
                        alt={s.dontBadge}
                        className="h-full w-full object-contain"
                        loading="eager"
                        decoding="sync"
                      />
                    </div>
                    <p className={`text-xs font-semibold mb-1.5 ${isLight ? 'text-rose-900' : 'text-rose-200'}`}>
                      {s.dontHeadline}
                    </p>
                    <ul className="space-y-1 text-[11px] min-h-[64px]">
                      {s.dontBullets.map((bullet, i) => (
                        <li key={i} className={`flex items-start gap-1.5 leading-snug ${isLight ? 'text-rose-950' : 'text-rose-200/80'}`}>
                          <span className="text-rose-500 font-bold shrink-0">✕</span>
                          <span>{bullet}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>

                {/* Technical Reason Callout */}
                <div
                  className={`rounded-xl border p-3 min-h-[52px] ${isLight
                    ? 'border-[#264173] bg-[#0f1f3d] text-[#eef4ff]'
                    : 'border-amber-500/20 bg-amber-950/30 text-amber-200/90'
                    }`}
                >
                  <div className="flex items-start gap-2.5">
                    <span className="text-amber-400 text-sm font-bold shrink-0 mt-0.5"></span>
                    <div className="text-[11px] leading-relaxed">
                      <strong className={`font-semibold ${isLight ? 'text-amber-900' : 'text-amber-300'}`}>Why this matters: </strong>
                      {s.whyItMatters}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Footer Controls */}
        <div
          className={`shrink-0 px-5 py-3.5 border-t flex items-center justify-between gap-3 ${isLight ? 'border-zinc-200 bg-zinc-50' : 'border-zinc-800/80 bg-zinc-900/60'
            }`}
        >
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={alwaysShow}
              onChange={(e) => {
                setAlwaysShow(e.target.checked);
                localStorage.setItem('shivnaresh_always_photo_tour', e.target.checked ? 'true' : 'false');
              }}
              className="rounded accent-[#e5373f] h-3.5 w-3.5 cursor-pointer"
            />
            <span className={`text-[11px] ${isLight ? 'text-zinc-600' : 'text-zinc-400'}`}>
              Always show guidelines before upload
            </span>
          </label>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onClose();
                onStartUpload();
              }}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition cursor-pointer ${isLight ? 'text-zinc-600 hover:text-zinc-900' : 'text-zinc-400 hover:text-zinc-200'
                }`}
            >
              Skip to Upload
            </button>
            {step > 0 && (
              <button
                type="button"
                onClick={() => setStep((prev) => Math.max(0, prev - 1))}
                className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${isLight
                  ? 'border-zinc-300 bg-white text-zinc-800 hover:bg-zinc-100'
                  : 'border-zinc-700 bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
                  }`}
              >
                &larr; Back
              </button>
            )}
            {!isLast ? (
              <button
                type="button"
                onClick={() => setStep((prev) => Math.min(PHOTO_GUIDE_STEPS.length - 1, prev + 1))}
                className="rounded-lg bg-[#e5373f] hover:bg-[#d42d35] text-white px-4 py-1.5 text-xs font-bold transition shadow cursor-pointer flex items-center gap-1.5"
              >
                <span>Next Guideline</span>
                <span>&rarr;</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onStartUpload();
                }}
                className="rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-1.5 text-xs font-bold transition shadow cursor-pointer flex items-center gap-1.5"
              >
                <span> Start Uploading Now</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------
   Safe Image Loader for Canvas Operations (Zero Taint Guarantee)
   ---------------------------------------------------------------- */
export async function loadSafeCanvasImage(rawUrl: string): Promise<HTMLImageElement> {
  const resolved = resolveImageUrl(rawUrl);
  if (!resolved) throw new Error('No image URL provided');

  // Reliable image decoder helper with decode API + onload + timeout protection
  const decodeSafely = async (img: HTMLImageElement, srcUrl: string): Promise<HTMLImageElement> => {
    img.src = srcUrl;
    if (typeof img.decode === 'function') {
      try {
        await Promise.race([
          img.decode(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('decode timeout')), 3000)),
        ]);
        if (img.naturalWidth > 0 && img.naturalHeight > 0) return img;
      } catch {
        // Fallback to onload listener below
      }
    }
    await new Promise<void>((resolve, reject) => {
      if (img.complete && img.naturalWidth > 0) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        if (img.complete && img.naturalWidth > 0) resolve();
        else reject(new Error('Image decode timed out'));
      }, 4000);
      img.onload = () => {
        clearTimeout(timer);
        resolve();
      };
      img.onerror = () => {
        clearTimeout(timer);
        reject(new Error('Failed to load image for canvas operations'));
      };
    });
    return img;
  };

  // 1. If already a data/blob URL, decode directly without hanging
  if (resolved.startsWith('data:') || resolved.startsWith('blob:')) {
    const img = new Image();
    return await decodeSafely(img, resolved);
  }

  // 2. Resolve candidates that can return image bytes
  const proxied = getProxiedImageUrl(resolved);
  const candidates: string[] = [];
  if (proxied && proxied !== resolved) candidates.push(proxied);
  const directProxy = `/api/proxy-image?url=${encodeURIComponent(resolved)}`;
  if (!candidates.includes(directProxy)) candidates.push(directProxy);
  if (!candidates.includes(resolved)) candidates.push(resolved);

  for (const candidate of candidates) {
    try {
      const resp = await fetch(candidate, { mode: 'cors' });
      if (resp.ok) {
        const blob = await resp.blob();
        if (blob && blob.size > 0) {
          // Convert Blob to pure Data URL via FileReader (guaranteed 100% same-origin, zero taint)
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
          });
          const img = new Image();
          return await decodeSafely(img, dataUrl);
        }
      }
    } catch {
      // try next candidate
    }
  }

  // 3. Fallback: load directly with crossOrigin = 'anonymous' (NEVER without crossOrigin!)
  const img = new Image();
  img.crossOrigin = 'anonymous';
  const fallbackUrl = proxied || resolved;
  const bustUrl = fallbackUrl.includes('?') ? `${fallbackUrl}&_cb=${Date.now()}` : `${fallbackUrl}?_cb=${Date.now()}`;
  return await decodeSafely(img, bustUrl);
}

/* ----------------------------------------------------------------
   Zoom & Macro Crop Download Modal (Exact 1807 × 3000 px Export)
   ---------------------------------------------------------------- */
function ZoomCropDownloadModal({
  isOpen,
  onClose,
  imageUrl,
  imageTitle,
  isLight,
  onUseCrop,
  onUseInEdit,
  onSaveCrop,
}: {
  isOpen: boolean;
  onClose: () => void;
  imageUrl: string | null;
  imageTitle?: string;
  isLight: boolean;
  onUseCrop?: (croppedDataUrl: string) => void;
  onUseInEdit?: (croppedDataUrl: string) => void;
  onSaveCrop?: (croppedDataUrl: string, targetFolder: 'ready' | 'edited') => Promise<void> | void;
}) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isExporting, setIsExporting] = useState(false);
  const [currentImage, setCurrentImage] = useState<string | null>(imageUrl);
  const [rotating, setRotating] = useState(false);

  const imgRef = useRef<HTMLImageElement>(null);
  const cachedSafeImgRef = useRef<{ url: string; img: HTMLImageElement } | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const isDraggingRef = useRef(false);
  const dragStartRef = useRef({ x: 0, y: 0, panX: 0, panY: 0 });

  // Reset viewport state & preload safe image once so Crop/Edit/Save/Download are instant
  useEffect(() => {
    if (isOpen) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      setIsExporting(false);
      setCurrentImage(imageUrl);
      if (imageUrl && cachedSafeImgRef.current?.url !== imageUrl) {
        let cancelled = false;
        loadSafeCanvasImage(imageUrl)
          .then((img) => {
            if (!cancelled) cachedSafeImgRef.current = { url: imageUrl, img };
          })
          .catch(() => { });
        return () => { cancelled = true; };
      }
    }
  }, [isOpen, imageUrl]);

  if (!isOpen || !imageUrl) return null;

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    isDraggingRef.current = true;
    dragStartRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isDraggingRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    setPan({ x: dragStartRef.current.panX + dx, y: dragStartRef.current.panY + dy });
  };

  const handleMouseUp = () => {
    isDraggingRef.current = false;
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      isDraggingRef.current = true;
      dragStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, panX: pan.x, panY: pan.y };
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!isDraggingRef.current || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - dragStartRef.current.x;
    const dy = e.touches[0].clientY - dragStartRef.current.y;
    setPan({ x: dragStartRef.current.panX + dx, y: dragStartRef.current.panY + dy });
  };

  const handleTouchEnd = () => {
    isDraggingRef.current = false;
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 0.88;
    setZoom((prev) => Math.min(5.0, Math.max(1.0, Number((prev * factor).toFixed(2)))));
  };

  const getCachedSafeImage = async (rawTarget: string): Promise<HTMLImageElement> => {
    if (cachedSafeImgRef.current && cachedSafeImgRef.current.url === rawTarget) {
      return cachedSafeImgRef.current.img;
    }
    const img = await loadSafeCanvasImage(rawTarget);
    cachedSafeImgRef.current = { url: rawTarget, img };
    return img;
  };

  const renderCropCanvas = async (canvasW: number, canvasH?: number): Promise<HTMLCanvasElement> => {
    const rawTarget = currentImage || imageUrl;
    if (!rawTarget || !viewportRef.current) throw new Error('Image not ready');
    const tempImg = await getCachedSafeImage(rawTarget);
    const vRect = viewportRef.current.getBoundingClientRect();
    const V_w = vRect.width;
    const V_h = vRect.height;
    const realW = tempImg.naturalWidth || imgRef.current?.naturalWidth || imgRef.current?.width || 1807;
    const realH = tempImg.naturalHeight || imgRef.current?.naturalHeight || imgRef.current?.height || 3000;
    const baseScale = Math.min(V_w / realW, V_h / realH);
    const screenW = realW * baseScale * zoom;
    const screenH = realH * baseScale * zoom;
    const screenX = (V_w / 2 + pan.x) - screenW / 2;
    const screenY = (V_h / 2 + pan.y) - screenH / 2;

    const targetW = canvasW;
    const targetH = canvasH ?? Math.round((canvasW * V_h) / V_w);
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context not available');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    // Fill background with sampled corner color cleanly
    let fill = '#ffffff';
    try {
      ctx.drawImage(tempImg, 0, 0, 1, 1, 0, 0, 1, 1);
      const p = ctx.getImageData(0, 0, 1, 1).data;
      fill = `rgb(${p[0]}, ${p[1]}, ${p[2]})`;
    } catch { }
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, targetW, targetH);

    const projScale = targetW / V_w;
    ctx.drawImage(tempImg, 0, 0, realW, realH, screenX * projScale, screenY * projScale, screenW * projScale, screenH * projScale);
    return canvas;
  };

  const canvasToFastDataUrl = (canvas: HTMLCanvasElement, preferWebp = false): string => {
    if (preferWebp) {
      for (const q of [0.94, 0.90, 0.86]) {
        const wUrl = canvas.toDataURL('image/webp', q);
        if (wUrl.startsWith('data:image/webp') && Math.floor(wUrl.length * 0.75) <= 720 * 1024) return wUrl;
      }
      const fallback = canvas.toDataURL('image/webp', 0.84);
      if (fallback.startsWith('data:image/webp')) return fallback;
    }
    return canvas.toDataURL('image/png');
  };

  const handleExportCrop = async () => {
    if (!(currentImage || imageUrl) || !viewportRef.current) return;
    setIsExporting(true);
    try {
      const canvas = await renderCropCanvas(1807, 3000);
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('Failed to create image blob'))),
          'image/png'
        );
      });
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      const cleanTitle = (imageTitle || 'render').toLowerCase().replace(/[^a-z0-9_-]/g, '-');
      a.download = `shivnaresh-zoom-crop-1807x3000-${cleanTitle}-${Date.now().toString(36)}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(objectUrl), 2000);
    } catch (err: any) {
      console.error('[zoom-crop] Export error:', err);
      alert(`Could not export 1807×3000 crop: ${err.message || err}`);
    } finally {
      setIsExporting(false);
    }
  };

  const handleApplyCropForGeneration = async () => {
    if (!(currentImage || imageUrl) || !viewportRef.current || !onUseCrop) return;
    setIsExporting(true);
    try {
      const canvas = await renderCropCanvas(1600);
      onUseCrop(canvasToFastDataUrl(canvas));
      onClose();
    } catch (err: any) {
      console.error('[zoom-crop] Apply crop error:', err);
      alert(`Could not apply crop: ${err.message || err}`);
    } finally {
      setIsExporting(false);
    }
  };

  const handleUseCropInEdit = async () => {
    if (!(currentImage || imageUrl) || !viewportRef.current || !onUseInEdit) return;
    setIsExporting(true);
    try {
      const canvas = await renderCropCanvas(1807, 3000);
      onUseInEdit(canvasToFastDataUrl(canvas));
      onClose();
    } catch (err: any) {
      console.error('[zoom-crop] Use in Edit error:', err);
      alert(`Could not open zoomed crop in Edit: ${err.message || err}`);
    } finally {
      setIsExporting(false);
    }
  };

  const handleSaveCropToFolder = async (folder: 'ready' | 'edited') => {
    if (!(currentImage || imageUrl) || !viewportRef.current || !onSaveCrop) return;
    setIsExporting(true);
    try {
      const canvas = await renderCropCanvas(1807, 3000);
      // HD WebP (<= ~700 KB) saves 8-12x faster and avoids 413 body limits
      const croppedDataUrl = canvasToFastDataUrl(canvas, true);
      canvas.width = 0;
      canvas.height = 0;
      onClose();
      void Promise.resolve(onSaveCrop(croppedDataUrl, folder)).catch((err) => {
        console.error('[zoom-crop] Background save error:', err);
      });
    } catch (err: any) {
      console.error('[zoom-crop] Save crop error:', err);
      alert(`Could not save crop: ${err.message || err}`);
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[135] flex items-center justify-center bg-black/85 p-3 sm:p-5 backdrop-blur-md animate-in fade-in duration-150">
      <div
        className={`w-full max-w-4xl max-h-[94vh] rounded-2xl border shadow-2xl overflow-hidden flex flex-col select-none ${isLight ? 'bg-white border-zinc-200 text-zinc-900' : 'bg-[#0e0e12] border-zinc-800 text-zinc-100'
          }`}
      >
        {/* Header */}
        <div
          className={`shrink-0 px-5 py-3.5 border-b flex items-center justify-between ${isLight ? 'border-zinc-200 bg-zinc-50' : 'border-zinc-800/80 bg-zinc-900/40'
            }`}
        >
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-zinc-800 text-base text-zinc-200 border border-zinc-700/60 shadow-inner">
              <Maximize2 size={16} />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold tracking-tight">Zoom & Macro Crop Download</h3>
                <span className="rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-bold text-emerald-400">
                  1807 × 3000 px
                </span>
              </div>
              <p className={`text-[11px] ${isLight ? 'text-zinc-600' : 'text-zinc-400'}`}>
                Drag and pan across any detail (logo, sleeves, collar, cuffs) and export a high-resolution 1807×3000 portrait crop.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className={`h-8 w-8 rounded-lg flex items-center justify-center transition text-sm cursor-pointer ${isLight ? 'hover:bg-zinc-200 text-zinc-600' : 'hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100'
              }`}
          >
            ✕
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-4 sm:p-6 flex-1 overflow-y-auto flex flex-col lg:flex-row gap-6 items-center lg:items-start justify-center">
          {/* Interactive Viewport (1807:3000 Portrait Frame) */}
          <div className="flex flex-col items-center">
            <div
              ref={viewportRef}
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
              onMouseLeave={handleMouseUp}
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={handleTouchEnd}
              onWheel={handleWheel}
              style={{
                width: 'min(330px, calc(66vh * 1807 / 3000))',
                height: 'min(calc(330px * 3000 / 1807), 66vh)',
                aspectRatio: '1807 / 3000',
              }}
              className={`relative rounded-xl overflow-hidden border shadow-inner flex items-center justify-center cursor-grab active:cursor-grabbing bg-black select-none ${isLight ? 'border-zinc-300 ring-1 ring-zinc-200' : 'border-zinc-700/70 ring-1 ring-white/10'
                }`}
            >
              {/* Scaled & Panned Image */}
              <img
                ref={imgRef}
                src={getProxiedImageUrl(resolveImageUrl(currentImage || imageUrl))}
                alt="Zoom Preview"
                draggable={false}
                crossOrigin="anonymous"
                style={{
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                  transformOrigin: 'center center',
                  transition: isDraggingRef.current ? 'none' : 'transform 0.08s ease-out',
                }}
                className="max-h-full max-w-full object-contain pointer-events-none select-none"
              />

              {/* Viewport Framing Guides */}
              <div className="absolute inset-0 pointer-events-none border border-white/20 rounded-xl" />
              <div className="absolute top-2 left-2 pointer-events-none rounded bg-black/60 backdrop-blur-md px-1.5 py-0.5 text-[9px] font-bold text-white/80 border border-white/10">
                1807 × 3000 Frame
              </div>
              <div className="absolute bottom-2 inset-x-2 pointer-events-none flex items-center justify-between text-[9px] text-white/60 bg-black/60 backdrop-blur-md px-2 py-1 rounded-lg border border-white/10">
                <span>Drag to Pan</span>
                <span>{Math.round(zoom * 100)}%</span>
                <span>Wheel to Zoom</span>
              </div>
            </div>
            <p className={`text-[10px] mt-2 ${isLight ? 'text-zinc-500' : 'text-zinc-400'}`}>
              Click & drag anywhere inside frame to reposition crop
            </p>
          </div>

          {/* Controls Side Panel */}
          <div className="w-full lg:w-72 flex flex-col gap-4">
            {/* Zoom Slider Control */}
            <div className={`rounded-xl border p-3.5 space-y-2 ${isLight ? 'border-zinc-200 bg-zinc-50' : 'border-zinc-800 bg-zinc-900/40'}`}>
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold flex items-center gap-1.5">
                  <ZoomIn size={14} className="text-emerald-500" />
                  <span>Zoom Level</span>
                </span>
                <span className="text-xs font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded">
                  {Math.round(zoom * 100)}%
                </span>
              </div>
              <input
                type="range"
                min="1.0"
                max="5.0"
                step="0.05"
                value={zoom}
                onChange={(e) => setZoom(parseFloat(e.target.value))}
                className="w-full accent-[#e5373f] cursor-pointer h-1.5 bg-zinc-700 rounded-lg"
              />
              {/* Quick Presets */}
              <div className="grid grid-cols-4 gap-1.5 pt-1">
                {[
                  { label: '1x Fit', val: 1.0 },
                  { label: '1.8x', val: 1.8 },
                  { label: '3x Macro', val: 3.0 },
                  { label: '5x Max', val: 5.0 },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setZoom(preset.val)}
                    className={`py-1 text-[10px] font-bold rounded-lg border transition cursor-pointer ${Math.abs(zoom - preset.val) < 0.1
                      ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                      : isLight
                        ? 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-100'
                        : 'border-zinc-700 bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
                      }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {/* View Alignment Controls */}
            <div className={`rounded-xl border p-3 flex items-center justify-between ${isLight ? 'border-zinc-200 bg-zinc-50' : 'border-zinc-800 bg-zinc-900/40'}`}>
              <span className="text-xs font-semibold flex items-center gap-1.5">
                <Move size={13} className="text-zinc-400" />
                <span>Pan Position</span>
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPan({ x: 0, y: 0 })}
                  className={`px-2.5 py-1 text-[10px] font-semibold rounded-lg border transition cursor-pointer ${isLight ? 'border-zinc-300 bg-white hover:bg-zinc-100' : 'border-zinc-700 bg-zinc-800 hover:bg-zinc-700'
                    }`}
                  title="Center pan position"
                >
                  Center
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setZoom(1);
                    setPan({ x: 0, y: 0 });
                  }}
                  className={`px-2.5 py-1 text-[10px] font-semibold rounded-lg border transition cursor-pointer flex items-center gap-1 ${isLight ? 'border-zinc-300 bg-white hover:bg-zinc-100' : 'border-zinc-700 bg-zinc-800 hover:bg-zinc-700'
                    }`}
                  title="Reset zoom and pan"
                >
                  <RotateCcw size={10} />
                  <span>Reset</span>
                </button>
              </div>
            </div>

            {/* Rotate Image Control */}
            <div className={`rounded-xl border p-3 flex items-center justify-between ${isLight ? 'border-zinc-200 bg-zinc-50' : 'border-zinc-800 bg-zinc-900/40'}`}>
              <span className="text-xs font-semibold flex items-center gap-1.5">
                <RotateCw size={13} className="text-zinc-400" />
                <span>Orientation</span>
              </span>
              <button
                type="button"
                disabled={rotating}
                onClick={async () => {
                  const targetImg = currentImage || imageUrl;
                  if (!targetImg) return;
                  setRotating(true);
                  try {
                    const rot = await rotateImage(targetImg, 90);
                    setCurrentImage(rot.dataUrl);
                  } finally {
                    setRotating(false);
                  }
                }}
                className={`px-2.5 py-1 text-[10px] font-semibold rounded-lg border transition cursor-pointer flex items-center gap-1.5 ${isLight ? 'border-zinc-300 bg-white hover:bg-zinc-100 text-zinc-800' : 'border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-zinc-200'
                  }`}
                title="Rotate 90° clockwise"
              >
                <RotateCw size={11} className={rotating ? 'animate-spin' : ''} />
                <span>{rotating ? 'Rotating…' : 'Rotate 90°'}</span>
              </button>
            </div>

            {/* Export Specifications Box */}
            <div className={`rounded-xl border p-3 text-[11px] space-y-1.5 ${isLight ? 'border-zinc-200 bg-zinc-50' : 'border-zinc-800 bg-zinc-900/40'}`}>
              <div className="flex items-center justify-between text-zinc-400">
                <span>Output Resolution:</span>
                <span className="font-bold text-zinc-200">1807 × 3000 px</span>
              </div>
              <div className="flex items-center justify-between text-zinc-400">
                <span>Aspect Ratio:</span>
                <span className="font-bold text-zinc-200">~1 : 1.66 (Portrait)</span>
              </div>
              <div className="flex items-center justify-between text-zinc-400">
                <span>Interpolation:</span>
                <span className="font-bold text-emerald-400">Bicubic High-Res</span>
              </div>
            </div>
          </div>
        </div>

        {/* Sticky Always-Visible Action Footer (Download / Save / Edit never scroll off-screen!) */}
        <div
          className={`shrink-0 px-4 sm:px-6 py-3 border-t flex flex-wrap items-center justify-between gap-2 ${isLight ? 'border-zinc-200 bg-zinc-50' : 'border-zinc-800 bg-[#0b0b0f]'
            }`}
        >
          <div className="flex flex-wrap items-center gap-2">
            {onUseCrop && (
              <button
                type="button"
                disabled={isExporting}
                onClick={() => void handleApplyCropForGeneration()}
                className="rounded-xl bg-[#e5373f] hover:bg-[#c92a32] text-white py-2.5 px-3.5 text-[11px] font-bold uppercase tracking-wider transition shadow-md cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                <span>Use for Generation</span>
              </button>
            )}

            {onUseInEdit && (
              <button
                type="button"
                disabled={isExporting}
                onClick={() => void handleUseCropInEdit()}
                className="rounded-xl bg-[#00827F] hover:bg-[#006b68] text-white py-2.5 px-3.5 text-[11px] font-bold uppercase tracking-wider transition shadow-md cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50"
                title="Open this zoomed/cropped view directly in Edit / Erase Studio without saving to Ready or Edited"
              >
                <span>Use in Edit (Direct)</span>
              </button>
            )}

            {onSaveCrop && (
              <>
                <button
                  type="button"
                  disabled={isExporting}
                  onClick={() => void handleSaveCropToFolder('ready')}
                  className="rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] hover:brightness-105 py-2.5 px-3.5 text-[11px] font-bold uppercase tracking-wider transition shadow-md cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50"
                  title="Save cropped image directly to My Sets in Ready to Use sub-tab"
                >
                  <span>Save to Ready</span>
                </button>
                <button
                  type="button"
                  disabled={isExporting}
                  onClick={() => void handleSaveCropToFolder('edited')}
                  className="rounded-xl bg-blue-600 hover:bg-blue-500 text-white py-2.5 px-3.5 text-[11px] font-bold uppercase tracking-wider transition shadow-md cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50"
                  title="Save cropped image directly to My Sets in Edited sub-tab"
                >
                  <span>Save to Edited</span>
                </button>
              </>
            )}
          </div>

          <button
            type="button"
            disabled={isExporting}
            onClick={() => void handleExportCrop()}
            className="rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white py-2.5 px-4 text-xs font-bold uppercase tracking-wider transition shadow-lg cursor-pointer flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {isExporting ? (
              <>
                <div className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                <span>Rendering 1807×3000…</span>
              </>
            ) : (
              <>
                <Download size={14} />
                <span>Download Zoomed Crop</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------
   SLA 24-48h Confirmation Popup for Custom Requests
   ---------------------------------------------------------------- */
function RequestSubmittedPopup({ onClose }: { onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#111116] p-6 shadow-2xl">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#e5373f]/10 text-[#e5373f]">
            <Clock className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-white">Custom studio order placed</h3>
            <p className="text-xs text-white/50">Transferred to master tailor queue</p>
          </div>
        </div>

        <div className="mt-4 rounded-xl border border-white/10 bg-black/40 p-4">
          <p className="text-xs leading-relaxed text-white/80">
            Your custom garment and styling instructions have been received by our studio team.
          </p>
          <div className="mt-3 flex items-center gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-300 border border-amber-500/20">
            <Clock className="h-3.5 w-3.5 flex-shrink-0" />
            <span>Delivery within <strong>24–48 hours</strong></span>
          </div>
        </div>

        <p className="mt-4 text-xs leading-relaxed text-white/50">
          You can track status and review completed deliveries in your <strong>Custom Requests</strong> tab anytime.
        </p>

        <button
          type="button"
          onClick={onClose}
          className="mt-6 w-full rounded-lg bg-white py-2.5 text-xs font-semibold text-gray-900 hover:bg-gray-100 transition-colors"
        >
          Close
        </button>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------
   Live Countdown Timer Component (24-48h SLA)
   ---------------------------------------------------------------- */
function LiveCountdownTimer({ createdAt, deadlineHours }: { createdAt: number; deadlineHours: number }) {
  const { theme } = useTheme();
  const isLight = theme === 'light';
  const [timeLeft, setTimeLeft] = useState<{ hours: number; minutes: number; seconds: number; isExpired: boolean }>({
    hours: deadlineHours,
    minutes: 0,
    seconds: 0,
    isExpired: false,
  });

  useEffect(() => {
    const targetMs = createdAt + deadlineHours * 60 * 60 * 1000;

    const tick = () => {
      const now = Date.now();
      const diff = targetMs - now;
      if (diff <= 0) {
        setTimeLeft({ hours: 0, minutes: 0, seconds: 0, isExpired: true });
        return;
      }
      const totalSec = Math.floor(diff / 1000);
      const hours = Math.floor(totalSec / 3600);
      const minutes = Math.floor((totalSec % 3600) / 60);
      const seconds = totalSec % 60;
      setTimeLeft({ hours, minutes, seconds, isExpired: false });
    };

    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [createdAt, deadlineHours]);

  if (timeLeft.isExpired) {
    return <span className={`font-mono font-bold ${isLight ? 'text-emerald-950 font-black' : 'text-emerald-400'}`}>Delivery Window Met</span>;
  }

  return (
    <span className={`font-mono font-bold ${isLight ? 'text-amber-950 font-black' : 'text-amber-300'}`}>
      {String(timeLeft.hours).padStart(2, '0')}h : {String(timeLeft.minutes).padStart(2, '0')}m :{' '}
      {String(timeLeft.seconds).padStart(2, '0')}s left
    </span>
  );
}

/* ----------------------------------------------------------------
   Instruction popup — shown before the first upload in My Sets
   ---------------------------------------------------------------- */
function InstructionPopup({ onGotIt }: { onGotIt: () => void }) {
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#111114] p-6 shadow-2xl">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 text-white">
            <Camera className="h-5 w-5" />
          </div>
          <h3 className="text-sm font-semibold text-white">How upload sets work</h3>
        </div>
        <ul className="mt-5 space-y-3 text-xs text-white/70">
          <li className="flex items-start gap-2">
            <span className="text-[#e5373f] font-bold">1.</span>
            <span>Upload a <strong className="text-white">garment image</strong> (flat lay or worn &mdash; PNG, JPEG, WEBP).</span>
          </li>
          <li className="flex items-start gap-2">
            <span className="text-[#e5373f] font-bold">2.</span>
            <span>Upload a <strong className="text-white">model image</strong> (optional).</span>
          </li>
          <li className="flex items-start gap-2">
            <span className="text-[#e5373f] font-bold">3.</span>
            <span>Add custom <strong className="text-white">styling instructions</strong>.</span>
          </li>
          <li className="flex items-start gap-2">
            <span className="text-[#e5373f] font-bold">4.</span>
            <span>Press <strong className="text-white">Save Set</strong>. Stored on Cloudinary permanently in your account.</span>
          </li>
        </ul>
        <button
          type="button"
          onClick={onGotIt}
          className="mt-6 w-full rounded-full bg-white py-3 text-xs font-bold uppercase tracking-wider text-gray-900 hover:bg-gray-100"
        >
          Got it &mdash; Let's Upload &rarr;
        </button>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------
   Avatar Crop & Position Adjuster Modal
   ---------------------------------------------------------------- */
function AvatarCropModal({
  imageUrl,
  onCancel,
  onApplyCrop,
}: {
  imageUrl: string;
  onCancel: () => void;
  onApplyCrop: (croppedDataUrl: string) => void;
}) {
  const [zoom, setZoom] = useState(1);
  const [panX, setPanX] = useState(0);
  const [panY, setPanY] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      imgRef.current = img;
      drawCanvas();
    };
    img.src = imageUrl;
  }, [imageUrl]);

  const drawCanvas = () => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const size = canvas.width;
    ctx.save();
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
    ctx.clip();

    const baseScale = Math.max(size / img.width, size / img.height);
    const scale = baseScale * zoom;
    const w = img.width * scale;
    const h = img.height * scale;
    const x = (size - w) / 2 + panX;
    const y = (size - h) / 2 + panY;

    ctx.drawImage(img, x, y, w, h);
    ctx.restore();
  };

  useEffect(() => {
    drawCanvas();
  }, [zoom, panX, panY]);

  const handleApply = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
    onApplyCrop(dataUrl);
  };

  return (
    <div className="fixed inset-0 z-[160] flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm">
      <div className="modal-scale-in w-full max-w-sm rounded-2xl border border-white/20 bg-[#121217] p-6 text-white shadow-2xl">
        <h3 className="text-base font-bold">Crop & Position Profile Picture</h3>
        <p className="text-xs text-white/50 mt-1">Adjust zoom and alignment for your avatar</p>

        <div className="my-5 flex justify-center">
          <div className="relative rounded-full overflow-hidden border-2 border-[#e5373f] shadow-xl w-44 h-44 bg-black">
            <canvas ref={canvasRef} width={256} height={256} className="w-full h-full" />
          </div>
        </div>

        <div className="space-y-3 text-xs">
          <div>
            <div className="flex justify-between text-white/60 mb-1">
              <span>Zoom</span>
              <span>{zoom.toFixed(1)}x</span>
            </div>
            <input
              type="range"
              min="1"
              max="3"
              step="0.05"
              value={zoom}
              onChange={(e) => setZoom(parseFloat(e.target.value))}
              className="w-full accent-[#e5373f]"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <span className="text-[10px] uppercase text-white/50 block mb-1">Pan Horizontal</span>
              <input
                type="range"
                min="-60"
                max="60"
                value={panX}
                onChange={(e) => setPanX(parseInt(e.target.value))}
                className="w-full accent-[#e5373f]"
              />
            </div>
            <div>
              <span className="text-[10px] uppercase text-white/50 block mb-1">Pan Vertical</span>
              <input
                type="range"
                min="-60"
                max="60"
                value={panY}
                onChange={(e) => setPanY(parseInt(e.target.value))}
                className="w-full accent-[#e5373f]"
              />
            </div>
          </div>
        </div>

        <div className="mt-6 flex gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="flex-1 rounded-full border border-white/20 py-2.5 text-xs font-semibold text-white/60 hover:text-white"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleApply}
            className="flex-1 rounded-full bg-[#e5373f] hover:bg-[#d42d35] py-2.5 text-xs font-bold uppercase tracking-wider text-white"
          >
            Crop & Apply
          </button>
        </div>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------
   User Profile Modal (View & Edit Name, 10-digit Phone, Avatar)
   ---------------------------------------------------------------- */
function UserProfileModal({
  user,
  onClose,
  onUserUpdated,
  isLight,
}: {
  user: User;
  onClose: () => void;
  onUserUpdated: (u: User) => void;
  isLight: boolean;
}) {
  const [name, setName] = useState(user.name || '');
  const [phone, setPhone] = useState(user.phone || '');
  const [avatar, setAvatar] = useState(user.avatar || '');
  const [tempCropImage, setTempCropImage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const avatarFileRef = useRef<HTMLInputElement>(null);

  async function handleAvatarSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await fileToDataUrl(file);
      setTempCropImage(dataUrl);
    } catch {
      setError('Could not process avatar image.');
    }
  }

  async function handleSave() {
    setError('');
    setSuccess('');
    const cleanPhone = phone.trim().replace(/\D/g, '');
    if (cleanPhone.length > 0 && cleanPhone.length !== 10) {
      setError('Phone number must be exactly 10 digits (e.g. 9876543210).');
      return;
    }
    if (!name.trim()) {
      setError('Please enter your full name.');
      return;
    }
    setSaving(true);
    try {
      const res = await api.updateProfile({
        name: name.trim(),
        phone: cleanPhone,
        avatar,
      });
      onUserUpdated(res.user);
      setSuccess('Profile updated successfully!');
      setTimeout(() => setSuccess(''), 3000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update profile.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[150] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
      {tempCropImage && (
        <AvatarCropModal
          imageUrl={tempCropImage}
          onCancel={() => setTempCropImage(null)}
          onApplyCrop={(croppedUrl) => {
            setAvatar(croppedUrl);
            setTempCropImage(null);
          }}
        />
      )}
      <div
        className={`modal-scale-in w-full max-w-md rounded-2xl border p-7 shadow-2xl transition-colors ${isLight ? 'bg-white border-gray-200 text-gray-900' : 'bg-[#121217] border-white/20 text-white'
          }`}
      >
        {/* Header */}
        <div className={`flex items-center justify-between border-b pb-4 ${isLight ? 'border-gray-200' : 'border-white/10'}`}>
          <div className="flex items-center gap-2.5">
            <UserIcon className="h-5 w-5 text-current/70" />
            <div>
              <h2 className="text-base font-bold">User Profile</h2>
              <p className="text-xs opacity-60">Manage your identity and contact details</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className={`rounded-full p-2 transition-colors ${isLight ? 'bg-gray-100 hover:bg-gray-200 text-gray-700' : 'bg-white/10 hover:bg-white/20 text-white'
              }`}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Profile Avatar & Tier Banner */}
        <div className="mt-5 flex items-center gap-4">
          <div className="relative">
            {avatar ? (
              <img
                src={avatar}
                alt="Profile"
                className="h-20 w-20 rounded-full object-cover border-2 border-[#e5373f] shadow-md"
              />
            ) : (
              <div className="flex h-20 w-20 items-center justify-center rounded-full bg-[#e5373f] text-2xl font-bold text-white shadow-md">
                {name ? name[0].toUpperCase() : <UserIcon className="h-8 w-8 text-white" />}
              </div>
            )}
            <input
              ref={avatarFileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={handleAvatarSelected}
            />
            <button
              type="button"
              onClick={() => avatarFileRef.current?.click()}
              className="absolute bottom-0 right-0 rounded-full bg-[#e5373f] p-2 text-white shadow hover:bg-[#d42d35]"
              title="Change Profile Picture (Crop & Adjust)"
            >
              <Camera className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex-1 min-w-0">
            <h3 className="text-sm font-bold truncate">{name || 'Studio Member'}</h3>
            <p className="text-xs opacity-60 truncate">{user.email}</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5 items-center">
              <span className={`rounded-full px-2.5 py-0.5 text-[9px] font-bold uppercase border ${isLight ? 'bg-amber-100 text-amber-950 border-amber-300' : 'bg-amber-500/15 border-amber-500/30 text-amber-500'
                }`}>
                {user.credits} credits
              </span>
              <span className="rounded-full bg-[#C9A468]/15 border border-[#C9A468]/40 px-2 py-0.5 text-[9px] font-bold text-[#E7CFA4] uppercase">
                {user.tier || 'Free'} Tier
              </span>
              <span className={`rounded-full px-2.5 py-0.5 text-[9px] font-bold uppercase border ${isLight ? 'bg-cyan-100 text-cyan-950 border-cyan-300' : 'bg-cyan-500/15 border-cyan-500/30 text-cyan-400'
                }`}>
                {Math.floor((user.modelsGenerated || 0) / 5)} / {user.photoshoots || user.maxModels || 20} Photoshoots
              </span>
            </div>
            <p className="mt-1 text-[9px] opacity-60">
              1 photoshoot = 5 poses. All generated poses (including test/imperfect) count toward quota ({user.modelsGenerated || 0}/{(user.photoshoots || user.maxModels || 20) * 5} poses).
            </p>
          </div>
        </div>

        {/* Inputs Form */}
        <div className="mt-5 space-y-3.5 text-xs">
          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wider opacity-60 mb-1">
              Full Name (Editable)
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Ravi Jaatshab"
              className={`w-full rounded-xl border p-2.5 focus:outline-none transition-colors ${isLight
                ? 'border-gray-300 bg-gray-50 text-gray-900 focus:bg-white focus:border-gray-500'
                : 'border-white/10 bg-black/50 text-white focus:border-white/40'
                }`}
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wider opacity-60 mb-1">
              Email Address (Account Identity &middot; Read Only)
            </label>
            <input
              type="email"
              value={user.email}
              disabled
              className={`w-full rounded-xl border p-2.5 opacity-60 cursor-not-allowed ${isLight ? 'border-gray-200 bg-gray-100 text-gray-600' : 'border-white/5 bg-black/20 text-white/50'
                }`}
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wider opacity-60 mb-1">
              10-Digit Mobile / Phone Number (Editable)
            </label>
            <div className="relative">
              <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-xs opacity-50">+91</span>
              <input
                type="tel"
                maxLength={10}
                value={phone}
                onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                placeholder="9876543210"
                className={`w-full rounded-xl border p-2.5 pl-12 focus:outline-none transition-colors ${isLight
                  ? 'border-gray-300 bg-gray-50 text-gray-900 focus:bg-white focus:border-gray-500'
                  : 'border-white/10 bg-black/50 text-white focus:border-white/40'
                  }`}
              />
            </div>
            <p className="mt-1 text-[10px] opacity-40">Enter 10 numeric digits for studio updates and alerts.</p>
          </div>
        </div>

        {error && (
          <p className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-500">
            {error}
          </p>
        )}
        {success && (
          <p className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-500">
            {success}
          </p>
        )}

        <div className={`mt-6 flex items-center justify-end gap-3 border-t pt-4 ${isLight ? 'border-gray-200' : 'border-white/10'}`}>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full px-5 py-2 text-xs opacity-60 hover:opacity-100"
          >
            Close
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="rounded-full bg-[#e5373f] px-6 py-2.5 text-xs font-bold uppercase tracking-wider text-white hover:bg-[#d42d35] disabled:opacity-50 transition-colors shadow-md"
          >
            {saving ? 'Saving Profile…' : 'Save Profile'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------
   My Sets panel — Production Archive & Generated Media Gallery
   ---------------------------------------------------------------- */
function getGenFolder(g: UserGeneration): 'ready' | 'edited' | 'generated' {
  if (g.folder === 'ready' || g.folder === 'edited' || g.folder === 'generated') return g.folder;
  if (g.isManualUpload) return 'ready';
  if (g.isEdited) return 'edited';
  return 'generated';
}

function normalizeGen(g: UserGeneration): UserGeneration {
  const rawId = g.id || (g as any)._id || g.jobId || '';
  return rawId && rawId !== g.id ? { ...g, id: String(rawId) } : g;
}

function cacheUserGenerations(_items: UserGeneration[]) {
  try {
    localStorage.removeItem('cached_user_generations');
  } catch { }
}

export function getGenUrlCandidates(g: UserGeneration): string[] {
  const raw = [g.b2Url, g.highResUrl, g.remoteUrl, g.outputUrl, g.url, (g as any).dataUrl]
    .filter((u): u is string => typeof u === 'string' && u.trim().length > 0);
  const deduped = Array.from(new Set(raw));
  const score = (u: string) => {
    // Storage 2 (Backblaze B2 + Cloudflare Worker CDN) always wins for $0 egress & max HD quality
    if (u.includes('cdn.pixeljadu.live/') || u.includes('pixeljadu-b2-cdn.') || u.includes('backblazeb2.com/file/')) return -1;
    if (u.includes('cloudinary.com')) return 0;
    if (u.startsWith('data:') || u.startsWith('blob:')) return 1;
    if (u.startsWith('/hosted/') || u.startsWith('/generated/') || u.startsWith('/uploads/') || u.includes('/hosted/') || u.includes('/generated/')) return 2;
    if (!/fashn\.ai|ibb\.co|imgbb\.com/i.test(u)) return 3;
    return 4;
  };
  return deduped.sort((a, b) => score(a) - score(b));
}

export function getBestGenUrl(g: UserGeneration): string {
  return getGenUrlCandidates(g)[0] || g.url || g.highResUrl || g.remoteUrl || '';
}

function parseTimestampMs(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    const num = Number(v);
    if (Number.isFinite(num)) return num;
    const parsed = Date.parse(v);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function getLatestItemTimestamp(item: {
  folderMovedAt?: unknown;
  updatedAt?: unknown;
  createdAt?: unknown;
  timestamp?: unknown;
}): number {
  return Math.max(
    parseTimestampMs(item.folderMovedAt),
    parseTimestampMs(item.createdAt),
    parseTimestampMs(item.timestamp),
  );
}

function MySetsPanel({
  uploadSets,
  loadingSets,
  generations,
  loadingGenerations,
  uploads = [],
  onDeleteUpload,
  onBatchDeleteUploads,
  onSendUploadToStudio,
  onMoveUploadToReady,
  featureControls,
  setError,
  onUseSet,
  onDeleteSet,
  onReorderSets,
  refreshSets,
  refreshGenerations,
  onDeleteGeneration,
  onMoveFolder,
  onBatchMoveFolder,
  onZoomCrop,
  onAddLogo,
  onEditLogo,
  onBatchAddLogo: _onBatchAddLogo,
  onAddGenerations,
  onRenameGeneration,
  onBatchRenameGenerations,
  onReorderGenerations,
  onSendToDescription,
  onUploadProgressChange,
  isBatchBranding,
  batchBrandProgress: _batchBrandProgress,
  isLight,
}: {
  uploadSets: UploadSet[];
  loadingSets: boolean;
  generations: UserGeneration[];
  loadingGenerations: boolean;
  uploads?: Array<{ id: string; name: string; url: string; kind?: string; at?: number }>;
  onDeleteUpload?: (id: string, permanent?: boolean) => Promise<void> | void;
  onBatchDeleteUploads?: (ids: string[], permanent?: boolean) => Promise<void> | void;
  onSendUploadToStudio?: (item: { id: string; name: string; url: string; kind?: string; at?: number }) => void;
  onMoveUploadToReady?: (item: { id: string; name: string; url: string; kind?: string; at?: number }) => Promise<void> | void;
  featureControls?: {
    mySetTabs?: Partial<Record<'generated' | 'edited' | 'ready' | 'sets' | 'tempUploads' | 'bin', boolean>>;
    features?: Partial<Record<'hdLogo' | 'eraser' | 'aiDesc' | 'crop' | 'dropLink' | 'colorSwap' | 'angleMemory', boolean>>;
  };
  setError: (msg: string) => void;
  onUseSet: (set: UploadSet) => void;
  onDeleteSet?: (id: string) => void;
  onReorderSets?: (ordered: UploadSet[]) => void;
  refreshSets: () => void;
  refreshGenerations: () => void;
  onDeleteGeneration: (id: string) => void;
  onMoveFolder?: (id: string, folder: 'ready' | 'edited' | 'generated') => Promise<void> | void;
  onBatchMoveFolder?: (ids: string[], folder: 'ready' | 'edited' | 'generated') => Promise<{ failedIds?: string[] } | void> | void;
  onZoomCrop?: (url: string, title: string) => void;
  onAddLogo?: (gen: UserGeneration) => void;
  onEditLogo?: (gen: UserGeneration) => void;
  onBatchAddLogo?: (targets: UserGeneration[]) => Promise<void>;
  onAddGenerations?: (items: UserGeneration[]) => void;
  onRenameGeneration?: (id: string, newTitle: string) => Promise<void> | void;
  onBatchRenameGenerations?: (ids: string[], newTitle: string) => Promise<void> | void;
  onReorderGenerations?: (orderedIds: string[]) => void;
  onSendToDescription?: (targets: UserGeneration[]) => void;
  onUploadProgressChange?: (p: { current: number; total: number; pct?: number } | null) => void;
  isBatchBranding?: boolean;
  batchBrandProgress?: { current: number; total: number } | null;
  isLight: boolean;
}) {
  const fcTabs = featureControls?.mySetTabs || {};
  const fcFeat = featureControls?.features || {};
  const isTabAllowed = (id: 'ready' | 'edited' | 'generated' | 'all' | 'videos' | 'sets' | 'tempUploads' | 'bin') => {
    if (id === 'all' || id === 'videos') return true;
    return fcTabs[id] !== false;
  };
  const [filter, setFilter] = useState<'ready' | 'edited' | 'generated' | 'all' | 'videos' | 'sets' | 'tempUploads' | 'bin'>('ready');
  const [sharingGenId, setSharingGenId] = useState('');
  const [selectedUploadIds, setSelectedUploadIds] = useState<string[]>([]);
  const [deletingUploadId, setDeletingUploadId] = useState('');
  const [batchUploadDeleting, setBatchUploadDeleting] = useState(false);
  const [movingUploadId, setMovingUploadId] = useState('');
  const [dragOverGenId, setDragOverGenId] = useState<string | null>(null);
  const dragOverGenIdRef = useRef<string | null>(null);
  const dragScrollRafRef = useRef<number | null>(null);
  const dragPointerYRef = useRef<number>(0);

  const stopDragAutoScroll = useCallback(() => {
    if (dragScrollRafRef.current !== null) {
      cancelAnimationFrame(dragScrollRafRef.current);
      dragScrollRafRef.current = null;
    }
  }, []);

  useEffect(() => () => stopDragAutoScroll(), [stopDragAutoScroll]);

  const kickDragAutoScroll = useCallback((clientY: number) => {
    dragPointerYRef.current = clientY;
    if (dragScrollRafRef.current !== null) return;
    const step = () => {
      const y = dragPointerYRef.current;
      const edge = 140;
      if (y > 0 && y < edge) {
        window.scrollBy(0, -Math.max(4, Math.round((edge - y) * 0.22)));
        dragScrollRafRef.current = requestAnimationFrame(step);
      } else if (y > window.innerHeight - edge) {
        window.scrollBy(0, Math.max(4, Math.round((y - (window.innerHeight - edge)) * 0.22)));
        dragScrollRafRef.current = requestAnimationFrame(step);
      } else {
        dragScrollRafRef.current = null;
      }
    };
    dragScrollRafRef.current = requestAnimationFrame(step);
  }, []);

  // Keep filter valid when Admin disables a sub-tab
  useEffect(() => {
    if (!isTabAllowed(filter)) {
      const fallback = (['ready', 'edited', 'generated', 'all', 'sets', 'tempUploads', 'bin'] as const).find(isTabAllowed) || 'all';
      setFilter(fallback);
    }
  }, [filter, featureControls]);

  const [copyingLinks, setCopyingLinks] = useState(false);

  const handleCopySelectedLinks = async () => {
    const targets = displayedImages.filter((g) => selectedGenIds.includes(g.id));
    if (targets.length === 0) return;
    setCopyingLinks(true);
    try {
      const urls: string[] = [];
      const payloadItems = targets
        .map((gen) => {
          const url = getBestGenUrl(gen);
          if (!url) return null;
          return { id: gen.id, url, title: gen.title || gen.prompt || `Render #${gen.id.slice(0, 6)}` };
        })
        .filter((it): it is { id: string; url: string; title: string } => Boolean(it));
      for (let i = 0; i < payloadItems.length; i += 50) {
        const chunk = payloadItems.slice(i, i + 50);
        const res = await api.createShareLinksBatch(chunk);
        for (const link of res?.links || []) {
          urls.push(`${window.location.origin}${link.sharePath || `/share/${link.token}`}`);
        }
      }
      if (urls.length === 0) {
        setError('Could not create share links for selected images');
        return;
      }
      const joined = urls.join('\n');
      let copiedOk = false;
      try {
        await navigator.clipboard.writeText(joined);
        copiedOk = true;
      } catch {
        try {
          const ta = document.createElement('textarea');
          ta.value = joined;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          copiedOk = document.execCommand('copy');
          document.body.removeChild(ta);
        } catch { }
      }
      if (copiedOk) {
        setFolderActionNotice(`✓ Copied ${urls.length} DropLink${urls.length > 1 ? 's' : ''}`);
      } else {
        window.prompt('Copy these DropLinks:', joined);
        setFolderActionNotice(`Created ${urls.length} DropLink${urls.length > 1 ? 's' : ''}`);
      }
      setTimeout(() => setFolderActionNotice(''), 4000);
    } catch (e: any) {
      setError(e?.message || 'Could not create share links');
    } finally {
      setCopyingLinks(false);
    }
  };

  const handleShareGen = async (gen: UserGeneration) => {
    const url = getBestGenUrl(gen);
    if (!url) return;
    setSharingGenId(gen.id);
    try {
      const res = await api.createShareLink([
        { id: gen.id, url, title: gen.title || gen.prompt || `Render #${gen.id.slice(0, 6)}` },
      ]);
      const shareUrl = `${window.location.origin}${res?.sharePath || `/share/${res?.token}`}`;
      let copiedOk = false;
      try {
        await navigator.clipboard.writeText(shareUrl);
        copiedOk = true;
      } catch {
        try {
          const ta = document.createElement('textarea');
          ta.value = shareUrl;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          copiedOk = document.execCommand('copy');
          document.body.removeChild(ta);
        } catch { }
      }
      if (copiedOk) {
        setFolderActionNotice(`✓ DropLink copied: ${shareUrl}`);
      } else {
        window.prompt('Copy this DropLink:', shareUrl);
        setFolderActionNotice(`DropLink created: ${shareUrl}`);
      }
      setTimeout(() => setFolderActionNotice(''), 4000);
    } catch (e: any) {
      setError(e?.message || 'Could not create share link');
    } finally {
      setSharingGenId('');
    }
  };
  const [visibleImageCount, setVisibleImageCount] = useState(120);
  const [brokenImgIds, setBrokenImgIds] = useState<Record<string, boolean>>({});
  const [recoverState, setRecoverState] = useState<Record<string, { status: 'checking' | 'missing'; failedUrl?: string }>>({});
  const recoverAttemptedRef = useRef<Set<string>>(new Set());

  const attemptRecoverGen = useCallback(async (genId: string, force = false) => {
    if (!genId) return;
    if (!force && recoverAttemptedRef.current.has(genId)) return;
    recoverAttemptedRef.current.add(genId);
    setRecoverState((prev) => ({ ...prev, [genId]: { status: 'checking' } }));
    try {
      const res = await api.recoverUserGeneration(genId);
      if (res?.recovered && res.item) {
        onAddGenerations?.([normalizeGen(res.item)]);
        setBrokenImgIds((prev) => {
          if (!prev[genId]) return prev;
          const next = { ...prev };
          delete next[genId];
          return next;
        });
        setRecoverState((prev) => {
          if (!prev[genId]) return prev;
          const next = { ...prev };
          delete next[genId];
          return next;
        });
        setFolderActionNotice('✓ Recovered expired image from backup');
        setTimeout(() => setFolderActionNotice(''), 3500);
        return;
      }
      setRecoverState((prev) => ({ ...prev, [genId]: { status: 'missing', failedUrl: res?.failedUrl || '' } }));
    } catch {
      setRecoverState((prev) => ({ ...prev, [genId]: { status: 'missing' } }));
    }
  }, [onAddGenerations]);
  const [binGenerations, setBinGenerations] = useState<UserGeneration[]>([]);
  const [loadingBin, setLoadingBin] = useState(false);
  const [restoringBinId, setRestoringBinId] = useState('');
  const [confirmPermDeleteId, setConfirmPermDeleteId] = useState('');
  const [permDeletingId, setPermDeletingId] = useState('');
  const [selectedBinIds, setSelectedBinIds] = useState<string[]>([]);
  const [batchBinAction, setBatchBinAction] = useState<'restore' | 'delete' | ''>('');
  const [confirmBatchBinDelete, setConfirmBatchBinDelete] = useState(false);
  const [draggedGenId, setDraggedGenId] = useState<string | null>(null);
  const [customGenOrder, setCustomGenOrder] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('my_sets_gen_order');
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });
  const [showInstructions, setShowInstructions] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [selectedGenIds, setSelectedGenIds] = useState<string[]>([]);
  const [zipping, setZipping] = useState(false);
  const [pendingCloth, setPendingCloth] = useState<{ file: File; preview: string } | null>(null);
  const [pendingModel, setPendingModel] = useState<{ file: File; preview: string } | null>(null);
  const [confirming, setConfirming] = useState<{ kind: 'cloth' | 'model'; file: File; preview: string } | null>(null);
  const [setPromptText, setSetPromptText] = useState('');
  const batchUploadMySetsRef = useRef<HTMLInputElement>(null);
  const [mySetsUploading, setMySetsUploading] = useState(false);
  const [mySetsUploadProgress, setMySetsUploadProgress] = useState<{ current: number; total: number; pct?: number } | null>(null);
  useEffect(() => {
    onUploadProgressChange?.(mySetsUploadProgress);
  }, [mySetsUploadProgress, onUploadProgressChange]);
  const [batchMovingFolder, setBatchMovingFolder] = useState<string>('');
  const [folderActionNotice, setFolderActionNotice] = useState<string>('');
  const [matchedGenIds, setMatchedGenIds] = useState<string[]>([]);
  const [duplicateUploadBanner, setDuplicateUploadBanner] = useState<{
    folderLabel: string;
    names: string[];
    files: File[];
    count: number;
  } | null>(null);
  const gridTopRef = useRef<HTMLDivElement>(null);
  const [editingGenId, setEditingGenId] = useState<string>('');
  const [editTitleText, setEditTitleText] = useState<string>('');
  const [showBatchRenameModal, setShowBatchRenameModal] = useState<boolean>(false);
  const [batchRenameText, setBatchRenameText] = useState<string>('');
  const [isRenaming, setIsRenaming] = useState<boolean>(false);
  const [isDragOverMySets, setIsDragOverMySets] = useState<boolean>(false);

  async function handleBatchMove(targetFolder: 'ready' | 'edited' | 'generated') {
    if (selectedGenIds.length === 0) return;
    const count = selectedGenIds.length;
    setBatchMovingFolder(targetFolder);
    const idsToMove = [...selectedGenIds];

    const label = targetFolder === 'ready' ? 'Ready to Use' : targetFolder === 'edited' ? 'Edited' : 'Generated';
    setFolderActionNotice(`Moving ${count} image${count > 1 ? 's' : ''} to ${label}…`);

    try {
      let failedIds: string[] = [];
      if (onBatchMoveFolder) {
        const res = (await onBatchMoveFolder(idsToMove, targetFolder)) as { failedIds?: string[] } | void;
        if (res && Array.isArray(res.failedIds)) failedIds = res.failedIds;
      } else if (onMoveFolder) {
        const results = await Promise.allSettled(idsToMove.map((id) => onMoveFolder(id, targetFolder)));
        failedIds = idsToMove.filter((_, idx) => results[idx]?.status === 'rejected');
        if (failedIds.length === idsToMove.length) {
          throw new Error('Could not move selected items');
        }
      }
      const movedCount = count - failedIds.length;
      if (movedCount === 0) {
        throw new Error('Could not move selected items');
      }
      setSelectedGenIds(failedIds);
      setFolderActionNotice(
        failedIds.length > 0
          ? `✓ Moved ${movedCount} of ${count} images to ${label} (${failedIds.length} failed)`
          : `✓ Moved ${movedCount} image${movedCount > 1 ? 's' : ''} to ${label}`
      );
      setTimeout(() => setFolderActionNotice(''), 3500);
    } catch (err: any) {
      setError(err?.message || 'Could not move selected items');
      setFolderActionNotice('');
    } finally {
      setBatchMovingFolder('');
    }
  }

  const uploadFilesToMySets = async (fileArr: File[], forceUpload = false) => {
    if (!fileArr || fileArr.length === 0) return;

    const allowedFolders = (['ready', 'edited', 'generated'] as const).filter(isTabAllowed);
    const targetUploadFolder: 'ready' | 'edited' | 'generated' =
      filter === 'ready' || filter === 'edited' || filter === 'generated'
        ? (isTabAllowed(filter) ? filter : (allowedFolders[0] || 'ready'))
        : (isTabAllowed('generated') ? 'generated' : (allowedFolders[0] || 'ready'));
    const folderLabel = (f: string) =>
      f === 'ready' ? 'Ready to Use' : f === 'edited' ? 'Edited' : f === 'all' ? 'All Archive' : 'Generated';

    // Only treat an image as existing if it is genuinely visible (not deleted, has valid URL)
    const visibleExisting = generations.filter(
      (g) =>
        g.type !== 'video' &&
        !(g as any).deletedAt &&
        !g.deleted &&
        !(g as any).isDeleted &&
        Boolean(getBestGenUrl(g))
    );
    const existingByNameInFolder = new Map<string, UserGeneration[]>();
    const existingByNameAny = new Map<string, UserGeneration[]>();
    for (const g of visibleExisting) {
      const key = String(g.title || '').trim().toLowerCase();
      if (!key) continue;
      const anyList = existingByNameAny.get(key) || [];
      anyList.push(g);
      existingByNameAny.set(key, anyList);
      if (getGenFolder(g) === targetUploadFolder) {
        const folderList = existingByNameInFolder.get(key) || [];
        folderList.push(g);
        existingByNameInFolder.set(key, folderList);
      }
    }

    // Deduplicate identical files inside the same batch; skip filename matches only unless user clicked "Upload Anyway"
    const seenBatch = new Set<string>();
    const matchedItems: UserGeneration[] = [];
    const matchedNames: string[] = [];
    const seenMatchedIds = new Set<string>();
    const uniqueFiles = fileArr.filter((f) => {
      const batchKey = `${f.name.toLowerCase()}::${f.size}`;
      const clean = f.name.replace(/\.[^/.]+$/, '').trim().toLowerCase();
      if (seenBatch.has(batchKey)) return false;
      if (!forceUpload) {
        const inSameFolder = existingByNameInFolder.get(clean);
        if (inSameFolder && inSameFolder.length > 0) {
          matchedNames.push(f.name);
          for (const item of inSameFolder) {
            if (!seenMatchedIds.has(item.id)) {
              seenMatchedIds.add(item.id);
              matchedItems.push(item);
            }
          }
          return false;
        }
      }
      seenBatch.add(batchKey);
      return true;
    });

    if (uniqueFiles.length === 0) {
      const firstMatch = matchedItems[0] || null;
      const rawFolder = firstMatch ? getGenFolder(firstMatch) : targetUploadFolder;
      // Never get bounced away if Admin disabled the matching sub-tab — fall back to 'all' (always allowed)
      const destTab: 'ready' | 'edited' | 'generated' | 'all' = isTabAllowed(rawFolder) ? rawFolder : 'all';
      const ids = matchedItems.map((m) => m.id);
      if (ids.length > 0) {
        setBrokenImgIds((prev) => {
          const next = { ...prev };
          let changed = false;
          for (const id of ids) {
            if (next[id]) { delete next[id]; changed = true; }
          }
          return changed ? next : prev;
        });
      }
      setMatchedGenIds(ids);
      setFilter(destTab);
      setVisibleImageCount((c) => Math.max(c, generations.length + 120));
      setDuplicateUploadBanner({
        folderLabel: folderLabel(destTab),
        names: Array.from(new Set(matchedNames)).slice(0, 5),
        files: fileArr,
        count: fileArr.length,
      });
      setFolderActionNotice(
        `Found ${ids.length || fileArr.length} matching image${(ids.length || fileArr.length) > 1 ? 's' : ''} in ${folderLabel(destTab)} — pinned at top.`
      );
      setTimeout(() => setFolderActionNotice(''), 5000);
      setTimeout(() => gridTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
      return;
    }

    setDuplicateUploadBanner(null);
    setMatchedGenIds([]);

    setMySetsUploading(true);
    setMySetsUploadProgress({ current: 0, total: uniqueFiles.length, pct: 2 });

    try {
      let completed = 0;
      const perFilePct = new Float32Array(uniqueFiles.length);
      const reportProgress = () => {
        let sum = 0;
        for (let k = 0; k < perFilePct.length; k++) sum += perFilePct[k];
        const avgPct = Math.max(2, Math.min(100, Math.round(sum / Math.max(1, uniqueFiles.length))));
        setMySetsUploadProgress({ current: completed, total: uniqueFiles.length, pct: avgPct });
      };
      const uploadedByIndex: (UserGeneration | undefined)[] = new Array(uniqueFiles.length);
      let failedCount = 0;
      const processOne = async (file: File, fileIdx: number) => {
        try {
          perFilePct[fileIdx] = 10;
          reportProgress();
          const standardized = await prepareAndStandardizeImage(file);
          perFilePct[fileIdx] = 25;
          reportProgress();
          // Fast path: upload directly to Cloudinary using 45-min cached signature + real XHR byte progress
          const direct = await uploadDirectToCloudinaryWithThumb(standardized.dataUrl, 'uploads/cloth', (p) => {
            perFilePct[fileIdx] = Math.max(perFilePct[fileIdx], 25 + Math.round(p * 0.6));
            reportProgress();
          });
          let finalUrl = direct?.url || '';
          let thumbUrl = direct?.thumbUrl || '';
          if (!finalUrl) {
            const uploaded = await api.upload(standardized.dataUrl, 'cloth', file.name, { skipTempRecord: true, sync: true });
            finalUrl = uploaded.url && !uploaded.url.startsWith('/uploads/') ? uploaded.url : standardized.dataUrl;
            thumbUrl = uploaded.thumb && uploaded.thumb !== uploaded.url ? uploaded.thumb : '';
          }
          perFilePct[fileIdx] = 90;
          reportProgress();
          const cleanName = file.name.replace(/\.[^/.]+$/, '');
          const saved = await api.saveUserGeneration({
            id: crypto.randomUUID(),
            type: 'image',
            url: finalUrl,
            ...(thumbUrl ? { thumbUrl } : {}),
            title: cleanName,
            prompt: `Manual Upload · ${file.name}`,
            resolution: '2k',
            isManualUpload: true,
            folder: targetUploadFolder,
          });
          if (saved) {
            const norm = normalizeGen({
              ...saved,
              folder: saved.folder || targetUploadFolder,
              isManualUpload: true,
              deleted: false,
              isDeleted: false,
            });
            uploadedByIndex[fileIdx] = norm;
            // Show each uploaded image IMMEDIATELY in My Sets as soon as it finishes
            onAddGenerations?.([norm]);
          } else {
            failedCount++;
          }
        } catch (fileErr) {
          failedCount++;
          console.warn('[my-sets-upload] Failed for', file.name, fileErr);
        } finally {
          completed++;
          perFilePct[fileIdx] = 100;
          reportProgress();
        }
      };

      // Continuous 8-worker pool (1 failed file never cancels or hides the rest!)
      let index = 0;
      const workers = Array(Math.min(8, uniqueFiles.length)).fill(0).map(async () => {
        while (index < uniqueFiles.length) {
          const i = index++;
          await processOne(uniqueFiles[i], i);
        }
      });
      await Promise.allSettled(workers);
      const uploadedGens = uploadedByIndex.filter((g): g is UserGeneration => Boolean(g));
      if (uploadedGens.length > 0) {
        const destTab: 'ready' | 'edited' | 'generated' | 'all' = isTabAllowed(targetUploadFolder) ? targetUploadFolder : 'all';
        setFilter(destTab);
        setVisibleImageCount((c) => Math.max(c, generations.length + uploadedGens.length + 120));
        const skippedCount = fileArr.length - uniqueFiles.length;
        setFolderActionNotice(
          `✓ Uploaded ${uploadedGens.length}/${uniqueFiles.length} image${uploadedGens.length > 1 ? 's' : ''} to ${folderLabel(destTab)}${skippedCount > 0 ? ` (${skippedCount} already in ${folderLabel(destTab)})` : ''}${failedCount > 0 ? ` · ${failedCount} failed` : ''}`
        );
      } else {
        refreshGenerations();
        setError(
          failedCount > 0
            ? `Could not upload ${failedCount} image${failedCount > 1 ? 's' : ''} — please check connection and retry.`
            : 'No images were uploaded.'
        );
      }
      setTimeout(() => setFolderActionNotice(''), 5000);
    } catch (err: any) {
      setError(err?.message || 'Failed to upload images to My Sets');
    } finally {
      setMySetsUploading(false);
      setMySetsUploadProgress(null);
    }
  };

  const handleBatchUploadToMySets = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const fileArr = Array.from(files);
    e.target.value = '';
    await uploadFilesToMySets(fileArr);
  };

  async function handleSaveSingleTitle(id: string) {
    const trimmed = editTitleText.trim();
    if (!trimmed) {
      setEditingGenId('');
      return;
    }
    setEditingGenId('');
    try {
      if (onRenameGeneration) {
        await onRenameGeneration(id, trimmed);
      } else {
        await api.updateUserGeneration(id, { title: trimmed });
        refreshGenerations();
      }
      setSelectedGenIds([]);
      setFolderActionNotice('✓ Image title updated');
      setTimeout(() => setFolderActionNotice(''), 3000);
    } catch (err: any) {
      setError(err?.message || 'Failed to rename image');
      setFolderActionNotice('');
    }
  }

  async function handleSaveBatchTitle() {
    const trimmed = batchRenameText.trim();
    if (!trimmed || selectedGenIds.length === 0) return;
    setIsRenaming(true);
    const count = selectedGenIds.length;
    try {
      if (onBatchRenameGenerations) {
        await onBatchRenameGenerations(selectedGenIds, trimmed);
      } else {
        await api.batchRenameUserGenerations(selectedGenIds, trimmed);
        refreshGenerations();
      }
      setShowBatchRenameModal(false);
      setBatchRenameText('');
      setSelectedGenIds([]);
      setFolderActionNotice(`✓ Renamed ${count} selected images to "${trimmed}"`);
      setTimeout(() => setFolderActionNotice(''), 4000);
    } catch (err: any) {
      setError(err?.message || 'Failed to rename selected images');
    } finally {
      setIsRenaming(false);
    }
  }

  async function handleDownloadZip() {
    if (selectedGenIds.length === 0) return;
    setZipping(true);
    try {
      const JSZip = (await import('jszip')).default;
      const zip = new JSZip();
      const folder = zip.folder('shivnaresh-catalog-ready');
      const selectedGens = generations.filter((g) => selectedGenIds.includes(g.id));
      let addedFilesCount = 0;
      let failedFilesCount = 0;

      for (let i = 0; i < selectedGens.length; i++) {
        const g = selectedGens[i];
        try {
          const candidates = getGenUrlCandidates(g);
          if (candidates.length === 0) {
            failedFilesCount++;
            continue;
          }
          const primary = candidates[0];
          const isVideo = primary.endsWith('.mp4') || primary.includes('.mp4');
          if (isVideo) {
            const res = await fetch(getProxiedImageUrl(primary));
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const blob = await res.blob();
            const fileName = `render-${i + 1}-${g.id.slice(0, 6)}.mp4`;
            folder?.file(fileName, blob);
            addedFilesCount++;
          } else {
            // Standardize every catalog image to exact Width 1807px, Height 3000px, trying all fallback URLs
            const fileName = `catalog-1807x3000-${i + 1}-${g.id.slice(0, 6)}.png`;
            let packed = false;
            let lastErr: unknown = null;
            for (const candUrl of candidates) {
              try {
                const blob = await scaleToEcommerceCatalog(candUrl, 1807, 3000, fileName);
                folder?.file(fileName, blob);
                addedFilesCount++;
                packed = true;
                break;
              } catch (e) {
                lastErr = e;
              }
            }
            if (!packed) throw lastErr || new Error('All image URLs failed');
          }
        } catch (itemErr) {
          failedFilesCount++;
          console.warn(`[zip] Skipping render ${g.id}:`, itemErr);
        }
      }

      if (addedFilesCount === 0) {
        throw new Error('No images could be packed into the ZIP archive. Please verify that the selected images are still accessible.');
      }

      const content = await zip.generateAsync({ type: 'blob' });
      const objectUrl = URL.createObjectURL(content);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = `shivnaresh-catalog-1807x3000-${Date.now()}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(objectUrl), 2000);
      if (failedFilesCount > 0) {
        setFolderActionNotice(`✓ Downloaded ZIP (${addedFilesCount} packed, ${failedFilesCount} skipped)`);
        setTimeout(() => setFolderActionNotice(''), 4000);
      }
    } catch (err) {
      setError('Failed to create ZIP: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setZipping(false);
    }
  }
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [deletingSetId, setDeletingSetId] = useState('');
  const [deletingGenId, setDeletingGenId] = useState('');
  const [batchDeleting, setBatchDeleting] = useState(false);

  const loadBinGenerations = useCallback(async () => {
    setLoadingBin(true);
    try {
      const res = await api.userBinGenerations();
      setBinGenerations((res.items || []).map(normalizeGen));
    } catch (err: any) {
      setError(err?.message || 'Could not load Recycle Bin');
    } finally {
      setLoadingBin(false);
    }
  }, [setError]);

  useEffect(() => {
    if (filter === 'bin') {
      void loadBinGenerations();
    }
  }, [filter, loadBinGenerations]);

  async function handleRestoreBinGen(id: string) {
    setRestoringBinId(id);
    try {
      const res = await api.restoreUserGeneration(id);
      setBinGenerations((prev) => prev.filter((g) => g.id !== id));
      if (res?.item) {
        onAddGenerations?.([normalizeGen(res.item)]);
      }
      refreshGenerations();
      setFolderActionNotice('✓ Restored item to My Sets');
      setTimeout(() => setFolderActionNotice(''), 3000);
    } catch (err: any) {
      setError(err?.message || 'Could not restore item');
    } finally {
      setRestoringBinId('');
    }
  }

  async function handlePermanentDeleteBinGen(id: string) {
    setPermDeletingId(id);
    try {
      await api.permanentDeleteUserGeneration(id);
      setBinGenerations((prev) => prev.filter((g) => g.id !== id));
      setSelectedBinIds((prev) => prev.filter((x) => x !== id));
      setConfirmPermDeleteId('');
      setFolderActionNotice('✓ Permanently deleted');
      setTimeout(() => setFolderActionNotice(''), 3000);
    } catch (err: any) {
      setError(err?.message || 'Could not permanently delete item');
    } finally {
      setPermDeletingId('');
    }
  }

  async function handleBatchRestoreBin() {
    if (selectedBinIds.length === 0 || batchBinAction) return;
    setBatchBinAction('restore');
    const idsToRestore = [...selectedBinIds];
    const restoredItems: UserGeneration[] = [];
    const failedIds: string[] = [];
    try {
      for (const id of idsToRestore) {
        try {
          const res = await api.restoreUserGeneration(id);
          if (res?.item) restoredItems.push(normalizeGen(res.item));
        } catch {
          failedIds.push(id);
        }
      }
      const succeededIds = new Set(idsToRestore.filter((id) => !failedIds.includes(id)));
      setBinGenerations((prev) => prev.filter((g) => !succeededIds.has(g.id)));
      setSelectedBinIds(failedIds);
      if (restoredItems.length > 0) {
        onAddGenerations?.(restoredItems);
      }
      if (succeededIds.size > 0) {
        refreshGenerations();
        setFolderActionNotice(`✓ Restored ${succeededIds.size} item${succeededIds.size === 1 ? '' : 's'} to My Sets`);
        setTimeout(() => setFolderActionNotice(''), 3000);
      }
      if (failedIds.length > 0) {
        setError(`Could not restore ${failedIds.length} item(s).`);
      }
    } finally {
      setBatchBinAction('');
    }
  }

  async function handleBatchPermanentDeleteBin() {
    if (selectedBinIds.length === 0 || batchBinAction) return;
    setBatchBinAction('delete');
    const idsToDelete = [...selectedBinIds];
    const CHUNK_SIZE = 50;
    const deletedSet = new Set<string>();
    const failedIds: string[] = [];
    try {
      for (let i = 0; i < idsToDelete.length; i += CHUNK_SIZE) {
        const chunk = idsToDelete.slice(i, i + CHUNK_SIZE);
        try {
          await api.batchPermanentDeleteBinGenerations(chunk);
          chunk.forEach((id) => deletedSet.add(id));
        } catch {
          // Fallback to per-item delete if batch endpoint is unavailable
          for (const id of chunk) {
            try {
              await api.permanentDeleteUserGeneration(id);
              deletedSet.add(id);
            } catch {
              failedIds.push(id);
            }
          }
        }
      }
      setBinGenerations((prev) => prev.filter((g) => !deletedSet.has(g.id)));
      setSelectedBinIds(failedIds);
      setConfirmBatchBinDelete(false);
      if (deletedSet.size > 0) {
        setFolderActionNotice(`✓ Permanently deleted ${deletedSet.size} item${deletedSet.size === 1 ? '' : 's'}`);
        setTimeout(() => setFolderActionNotice(''), 3000);
      }
      if (failedIds.length > 0) {
        setError(`Could not permanently delete ${failedIds.length} item(s).`);
      }
    } finally {
      setBatchBinAction('');
    }
  }

  const clothRef = useRef<HTMLInputElement>(null);
  const modelRef = useRef<HTMLInputElement>(null);

  const imageGenerations = generations.filter((g) => g.type !== 'video' && Boolean(getBestGenUrl(g)));
  const readyGenerations = imageGenerations.filter((g) => getGenFolder(g) === 'ready');
  const editedGenerations = imageGenerations.filter((g) => getGenFolder(g) === 'edited');
  const generatedGenerations = imageGenerations.filter((g) => getGenFolder(g) === 'generated');
  const videoGenerations = generations
    .filter((g) => g.type === 'video' && (Boolean(g.url) || Boolean(g.highResUrl)))
    .slice()
    .sort((a, b) => getLatestItemTimestamp(b as any) - getLatestItemTimestamp(a as any));

  const sortedUploadSets = uploadSets;

  const customOrderMap = new Map<string, number>();
  customGenOrder.forEach((id, idx) => customOrderMap.set(id, idx));

  const matchedIdSet = new Set(matchedGenIds);
  const displayedImages = (
    filter === 'ready'
      ? readyGenerations
      : filter === 'edited'
        ? editedGenerations
        : filter === 'generated'
          ? generatedGenerations
          : imageGenerations
  ).slice().sort((a, b) => {
    const aPin = matchedIdSet.has(a.id) ? 0 : 1;
    const bPin = matchedIdSet.has(b.id) ? 0 : 1;
    if (aPin !== bPin) return aPin - bPin;
    const aOrder = a.sortOrder ?? customOrderMap.get(a.id) ?? -getLatestItemTimestamp(a as any);
    const bOrder = b.sortOrder ?? customOrderMap.get(b.id) ?? -getLatestItemTimestamp(b as any);
    if (aOrder !== bOrder) return aOrder - bOrder;
    return getLatestItemTimestamp(b as any) - getLatestItemTimestamp(a as any);
  });

  const handleReorderGenCard = (fromId: string, toId: string) => {
    if (!fromId || !toId || fromId === toId) return;
    const currentIds = displayedImages.map((g) => g.id);
    const fromIdx = currentIds.indexOf(fromId);
    const toIdx = currentIds.indexOf(toId);
    if (fromIdx === -1 || toIdx === -1) return;
    const nextOrder = [...currentIds];
    const [moved] = nextOrder.splice(fromIdx, 1);
    nextOrder.splice(toIdx, 0, moved);
    const merged = Array.from(new Set([...nextOrder, ...customGenOrder]));
    setCustomGenOrder(merged);
    onReorderGenerations?.(merged);
    try {
      localStorage.setItem('my_sets_gen_order', JSON.stringify(merged));
    } catch { }
    void api.reorderUserGenerations(merged).catch(() => { });
  };

  // Prevent stale IDs from causing accidental Select All state flips on refresh/move/delete
  useEffect(() => {
    const valid = new Set(displayedImages.map((g) => g.id));
    setSelectedGenIds((prev) => {
      const next = prev.filter((id) => valid.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [generations, filter]);

  useEffect(() => {
    const valid = new Set(uploads.map((u) => u.id));
    setSelectedUploadIds((prev) => {
      const next = prev.filter((id) => valid.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [uploads]);

  function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>, kind: 'cloth' | 'model') {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    const reader = new FileReader();
    reader.onload = () => {
      setConfirming({ kind, file, preview: String(reader.result) });
    };
    reader.readAsDataURL(file);
  }

  function confirmImage() {
    if (!confirming) return;
    if (confirming.kind === 'cloth') setPendingCloth({ file: confirming.file, preview: confirming.preview });
    else setPendingModel({ file: confirming.file, preview: confirming.preview });
    setConfirming(null);
  }

  async function saveSet() {
    if (!pendingCloth && !pendingModel) {
      setSaveError('Please upload at least one image (garment or model).');
      return;
    }
    setSaving(true);
    setSaveError('');
    try {
      const clothCompressed = pendingCloth ? await compressImageForUpload(pendingCloth.file) : undefined;
      const modelCompressed = pendingModel ? await compressImageForUpload(pendingModel.file) : undefined;

      await api.createUploadSet({
        clothDataUrl: clothCompressed?.dataUrl,
        clothName: clothCompressed?.name || pendingCloth?.file.name,
        modelDataUrl: modelCompressed?.dataUrl,
        modelName: modelCompressed?.name || pendingModel?.file.name,
        prompt: setPromptText.trim(),
      });

      setPendingCloth(null);
      setPendingModel(null);
      setSetPromptText('');
      setFormOpen(false);
      refreshSets();
      setFilter('sets');
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  }

  const [draggingSetId, setDraggingSetId] = useState<string | null>(null);
  const [dragOverSetId, setDragOverSetId] = useState<string | null>(null);

  async function deleteSet(id: string) {
    if (!confirm('Are you sure you want to delete this saved outfit set?')) return;
    setDeletingSetId(id);
    try {
      onDeleteSet?.(id);
      await api.deleteUploadSet(id);
      refreshSets();
    } catch (e) {
      refreshSets();
      setError(e instanceof Error ? e.message : 'Delete failed');
    } finally {
      setDeletingSetId('');
    }
  }

  async function handleDropSet(targetSetId: string) {
    if (!draggingSetId || draggingSetId === targetSetId) {
      setDraggingSetId(null);
      setDragOverSetId(null);
      return;
    }
    const fromIdx = sortedUploadSets.findIndex((s) => s.id === draggingSetId);
    const toIdx = sortedUploadSets.findIndex((s) => s.id === targetSetId);
    setDraggingSetId(null);
    setDragOverSetId(null);
    if (fromIdx === -1 || toIdx === -1) return;
    const next = [...sortedUploadSets];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    onReorderSets?.(next);
    try {
      await api.reorderUploadSets(next.map((s) => s.id));
    } catch (err: any) {
      console.warn('[MySets] Failed to persist set order:', err?.message);
    }
  }

  async function handleDeleteGen(id: string) {
    if (!confirm('Move this item to the Recycle Bin? (You can restore it anytime or permanently delete it)')) return;
    setDeletingGenId(id);
    try {
      onDeleteGeneration(id);
      await api.deleteUserGeneration(id);
      refreshGenerations();
      if (filter === 'bin' || binGenerations.length > 0) void loadBinGenerations();
    } catch (e) {
      refreshGenerations();
      setError(e instanceof Error ? e.message : 'Could not delete item');
    } finally {
      setDeletingGenId('');
    }
  }

  async function handleBatchDelete() {
    if (selectedGenIds.length === 0) return;
    const count = selectedGenIds.length;
    const confirmed = window.confirm(
      `Are you sure you want to delete ${count} selected image${count > 1 ? 's' : ''}?\n\nThey will be safely moved to the Recycle Bin where you can restore or permanently delete them.`
    );
    if (!confirmed) return;

    setBatchDeleting(true);
    const idsToDelete = [...selectedGenIds];
    // Immediate optimistic removal from screen
    idsToDelete.forEach((id) => onDeleteGeneration(id));
    setSelectedGenIds([]);

    try {
      const BATCH_SIZE = 100;
      for (let i = 0; i < idsToDelete.length; i += BATCH_SIZE) {
        const chunk = idsToDelete.slice(i, i + BATCH_SIZE);
        try {
          await api.batchDeleteUserGenerations(chunk);
        } catch {
          await Promise.allSettled(chunk.map((id) => api.deleteUserGeneration(id)));
        }
      }
      refreshGenerations();
      if (filter === 'bin' || binGenerations.length > 0) void loadBinGenerations();
    } catch (e: any) {
      refreshGenerations();
      setError(e?.message || 'Could not delete selected items');
    } finally {
      setBatchDeleting(false);
    }
  }

  const totalCount = generations.length + uploadSets.length;

  return (
    <div
      onDragOver={(e) => {
        if (draggedGenId) {
          e.preventDefault();
          kickDragAutoScroll(e.clientY);
          return;
        }
        if (!e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
        e.stopPropagation();
        setIsDragOverMySets(true);
      }}
      onDragLeave={(e) => {
        if (draggedGenId) return;
        e.preventDefault();
        e.stopPropagation();
        setIsDragOverMySets(false);
      }}
      onDrop={(e) => {
        if (draggedGenId || !e.dataTransfer?.files?.length) {
          stopDragAutoScroll();
          setIsDragOverMySets(false);
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        setIsDragOverMySets(false);
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          void uploadFilesToMySets(Array.from(e.dataTransfer.files));
        }
      }}
      className={`mx-auto max-w-6xl px-5 py-8 sm:px-8 relative transition-colors ${isDragOverMySets ? 'ring-2 ring-[#e5373f] bg-[#e5373f]/5 rounded-2xl' : ''
        }`}
    >
      {/* Visual Drag & Drop Overlay */}
      {isDragOverMySets && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-black/85 backdrop-blur-sm pointer-events-none">
          <div className="group p-8 rounded-2xl border-2 border-dashed border-[#e5373f] bg-[#0e0e12] text-center space-y-3 shadow-2xl">
            <Upload className="w-12 h-12 mx-auto text-[#e5373f]" />
            <p className="text-lg font-bold text-white uppercase tracking-wider">Drop Any Number of Images to Upload</p>
            <p className="text-xs text-zinc-400">All photos will be saved directly into your All Archive library</p>
          </div>
        </div>
      )}

      {showInstructions && <InstructionPopup onGotIt={() => { setShowInstructions(false); setFormOpen(true); }} />}
      {confirming && (
        <ImageConfirmPopup
          preview={confirming.preview}
          kind={confirming.kind}
          onConfirm={confirmImage}
          onCancel={() => setConfirming(null)}
        />
      )}

      {/* Header & Controls */}
      <div className={`flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b pb-6 ${isLight ? 'border-[#C9A468]/30' : 'border-white/10'}`}>
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight">My Sets & Production Archive</h1>
            <span className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${isLight ? 'bg-[#263B32] border-[#C9A468]/40 text-[#f5f0e7]' : 'bg-[#e5373f]/20 border-[#e5373f]/40 text-[#ff9aa0]'}`}>
              {totalCount} Total Items
            </span>
          </div>
          <p className={`mt-1 text-xs ${isLight ? 'text-[#E2DDD4]' : 'text-white/50'}`}>
            All previous generated images, 1080p fashion videos, and custom saved sets are permanently preserved here.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <input
            ref={batchUploadMySetsRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={handleBatchUploadToMySets}
          />
          <button
            type="button"
            disabled={mySetsUploading}
            onClick={() => batchUploadMySetsRef.current?.click()}
            className="rounded-full bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition shadow-md flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            title="Upload any number of images simultaneously to your My Sets library"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>{mySetsUploading ? 'Uploading…' : '+ Upload to My Sets'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setBrokenImgIds({});
              setRecoverState({});
              recoverAttemptedRef.current.clear();
              refreshSets();
              refreshGenerations();
              if (filter === 'bin') void loadBinGenerations();
            }}
            className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-2 text-xs font-semibold transition-colors ${isLight ? 'border-[#C9A468]/40 bg-[#5E4F45] hover:bg-[#4e4139] text-[#f5f0e7]' : 'border-white/15 hover:bg-white/10 text-white/70'
              }`}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${(loadingSets || loadingGenerations || loadingBin) ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (!formOpen && uploadSets.length === 0) setShowInstructions(true);
              else setFormOpen(!formOpen);
            }}
            className="rounded-full bg-[#e5373f] px-5 py-2 text-xs font-semibold uppercase tracking-wider text-white hover:bg-[#d42d35] transition shadow-md"
          >
            {formOpen ? 'Close form' : '+ New wardrobe set'}
          </button>
        </div>
      </div>

      {/* Real-time Simultaneous Upload Progress Bar (live byte % even on single image) */}
      {mySetsUploadProgress && (() => {
        const pct = mySetsUploadProgress.pct ?? Math.round((mySetsUploadProgress.current / (mySetsUploadProgress.total || 1)) * 100);
        return (
          <div className="mt-4 p-3.5 rounded-2xl bg-white/5 border border-emerald-500/30 space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-emerald-400">Uploading photos to My Sets…</span>
              <span className="font-bold text-white tabular-nums">{pct}%</span>
            </div>
            <div className="w-full bg-white/10 rounded-full h-2 overflow-hidden">
              <div
                className="bg-emerald-500 h-full transition-all duration-150 ease-out"
                style={{ width: `${Math.max(2, Math.min(100, pct))}%` }}
              />
            </div>
            <p className="text-[10px] opacity-70">Uploaded {mySetsUploadProgress.current} of {mySetsUploadProgress.total} photos (safe to switch tabs — upload keeps running!)</p>
          </div>
        );
      })()}

      {/* Filter Tabs */}
      <div className={`mt-6 flex flex-wrap items-center gap-2 border-b pb-4 ${isLight ? 'border-[#C9A468]/30' : 'border-white/10'}`}>
        {([
          { id: 'ready', label: `1. Ready to Use (${readyGenerations.length})` },
          { id: 'generated', label: `2. Generated (${generatedGenerations.length})` },
          { id: 'edited', label: `3. Edited (${editedGenerations.length})` },
          ...(filter === 'all' || !isTabAllowed('ready') || !isTabAllowed('generated') || !isTabAllowed('edited')
            ? ([{ id: 'all', label: `All (${imageGenerations.length})` }] as const)
            : []),
          { id: 'sets', label: `Saved Sets (${uploadSets.length})` },
          { id: 'tempUploads', label: `Temporary Uploads (${uploads.length})` },
          { id: 'bin', label: binGenerations.length > 0 ? `Recycle Bin (${binGenerations.length})` : 'Recycle Bin' },
        ] as const)
          .filter((tab) => isTabAllowed(tab.id))
          .map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setFilter(tab.id);
                setSelectedGenIds([]);
                setSelectedUploadIds([]);
                setMatchedGenIds([]);
                setDuplicateUploadBanner(null);
                setVisibleImageCount(120);
              }}
              className={`rounded-full px-4 py-1.5 text-xs font-bold transition-colors ${filter === tab.id
                ? 'bg-[#e5373f] text-white shadow-md'
                : isLight
                  ? 'bg-[#5E4F45] text-[#f5f0e7]/85 hover:bg-[#4e4139] border border-[#C9A468]/25'
                  : 'bg-white/5 text-white/50 hover:bg-white/10 hover:text-white'
                }`}
            >
              {tab.label}
            </button>
          ))}
        {(loadingSets || loadingGenerations) && (uploadSets.length > 0 || generations.length > 0) && (
          <span className="text-[10px] opacity-70 flex items-center gap-1.5 ml-auto font-medium">
            <RefreshCw className="h-3 w-3 animate-spin text-[#e5373f]" />
            <span>Updating media…</span>
          </span>
        )}
      </div>

      {formOpen && (
        <div className={`mt-6 rounded-2xl border p-6 ${isLight ? 'border-[#C9A468]/40 bg-[#5E4F45] text-[#f5f0e7] shadow-md' : 'border-white/15 bg-white/[0.03]'}`}>
          <h3 className={`text-xs font-semibold uppercase tracking-wider ${isLight ? 'text-[#E7CFA4]' : 'text-white/60'}`}>
            Save pair to permanent archive
          </h3>

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <p className={`text-[11px] font-semibold uppercase tracking-wider mb-1 ${isLight ? 'text-[#E2DDD4]' : 'text-white/40'}`}>1 &middot; Garment Image</p>
              <input ref={clothRef} type="file" accept="image/*,.png,.jpg,.jpeg,.webp" className="hidden" onClick={(e) => { (e.target as HTMLInputElement).value = ''; }} onChange={(e) => handleFileSelected(e, 'cloth')} />
              <button
                type="button"
                onClick={() => clothRef.current?.click()}
                className={`flex aspect-[4/3] w-full flex-col items-center justify-center overflow-hidden rounded-2xl border border-dashed p-4 text-center transition-colors ${isLight ? 'border-[#C9A468]/40 bg-[#4e4139] hover:border-[#C9A468]' : 'border-white/20 bg-black/40 hover:border-white/40'
                  }`}
              >
                {pendingCloth ? (
                  <img src={pendingCloth.preview} alt="Garment" className="h-full w-auto object-contain" />
                ) : (
                  <>
                    <Layers className="h-6 w-6 mb-1 text-current/40" />
                    <span className={`text-xs font-semibold ${isLight ? 'text-[#f5f0e7]' : 'text-white'}`}>Select garment image</span>
                    <span className={`text-[10px] mt-0.5 ${isLight ? 'text-[#E2DDD4]' : 'text-white/35'}`}>Click to preview and confirm</span>
                  </>
                )}
              </button>
            </div>

            <div>
              <p className={`text-[11px] font-semibold uppercase tracking-wider mb-1 ${isLight ? 'text-[#E2DDD4]' : 'text-white/40'}`}>2 &middot; Model Image</p>
              <input ref={modelRef} type="file" accept="image/*,.png,.jpg,.jpeg,.webp" className="hidden" onClick={(e) => { (e.target as HTMLInputElement).value = ''; }} onChange={(e) => handleFileSelected(e, 'model')} />
              <button
                type="button"
                onClick={() => modelRef.current?.click()}
                className={`flex aspect-[4/3] w-full flex-col items-center justify-center overflow-hidden rounded-2xl border border-dashed p-4 text-center transition-colors ${isLight ? 'border-[#C9A468]/40 bg-[#4e4139] hover:border-[#C9A468]' : 'border-white/20 bg-black/40 hover:border-white/40'
                  }`}
              >
                {pendingModel ? (
                  <img src={pendingModel.preview} alt="Model" className="h-full w-auto object-contain" />
                ) : (
                  <>
                    <UserIcon className="h-6 w-6 mb-1 text-current/40" />
                    <span className={`text-xs font-semibold ${isLight ? 'text-[#f5f0e7]' : 'text-white'}`}>Select model image</span>
                    <span className={`text-[10px] mt-0.5 ${isLight ? 'text-[#E2DDD4]' : 'text-white/35'}`}>Click to preview and confirm</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="mt-4">
            <label className={`text-[11px] font-semibold uppercase tracking-wider ${isLight ? 'text-[#E2DDD4]' : 'text-white/40'}`}>Custom Prompt / Instructions</label>
            <input
              type="text"
              value={setPromptText}
              onChange={(e) => setSetPromptText(e.target.value)}
              placeholder="e.g. Athletic runner pose, high stadium contrast lighting"
              className={`mt-1.5 w-full rounded-xl border px-3.5 py-2.5 text-xs focus:outline-none ${isLight ? 'border-[#C9A468]/40 bg-[#4e4139] text-[#f5f0e7] placeholder:text-[#C5BFB4] focus:border-[#C9A468]' : 'border-white/10 bg-black/50 text-white focus:border-white/40'
                }`}
            />
          </div>

          {saveError && <p className="mt-3 text-xs text-red-500 font-semibold">{saveError}</p>}

          <div className="mt-5 flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className={`rounded-full px-4 py-2 text-xs ${isLight ? 'text-[#E2DDD4] hover:text-[#f5f0e7]' : 'text-white/50'}`}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void saveSet()}
              disabled={saving}
              className="rounded-full bg-[#e5373f] px-6 py-2.5 text-xs font-bold uppercase tracking-wider text-white hover:bg-[#d42d35] disabled:opacity-50 shadow-md"
            >
              {saving ? 'Saving Set…' : 'Save Set to Cloud'}
            </button>
          </div>
        </div>
      )}

      {/* Duplicate Filename Banner with Pin + Force Upload */}
      {duplicateUploadBanner && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-xs">
          <div className="min-w-0">
            <p className="font-bold text-emerald-300">
              {duplicateUploadBanner.count} file{duplicateUploadBanner.count > 1 ? 's' : ''} matched existing title{duplicateUploadBanner.count > 1 ? 's' : ''} in {duplicateUploadBanner.folderLabel} — pinned at top.
            </p>
            {duplicateUploadBanner.names.length > 0 && (
              <p className="mt-0.5 text-[11px] opacity-80 truncate">
                {duplicateUploadBanner.names.join(', ')}{duplicateUploadBanner.count > duplicateUploadBanner.names.length ? '…' : ''}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={mySetsUploading}
              onClick={() => {
                const files = duplicateUploadBanner.files;
                setDuplicateUploadBanner(null);
                setMatchedGenIds([]);
                void uploadFilesToMySets(files, true);
              }}
              className="rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
            >
              Upload Anyway
            </button>
            <button
              type="button"
              onClick={() => {
                setDuplicateUploadBanner(null);
                setMatchedGenIds([]);
              }}
              className="rounded-lg border border-white/15 px-2.5 py-1.5 text-[11px] font-semibold hover:bg-white/10 transition cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Main Grid */}
      <div ref={gridTopRef} />
      {(loadingSets || loadingGenerations) && uploadSets.length === 0 && generations.length === 0 ? (
        <div className="py-24 text-center text-sm opacity-50 flex flex-col items-center justify-center gap-3">
          <RefreshCw className="h-6 w-6 animate-spin text-[#e5373f]" />
          <span>Loading archive media…</span>
        </div>
      ) : (
        <div className="mt-8 space-y-10">
          {/* Section A: Generated Videos */}
          {(filter === 'all' || filter === 'videos') && videoGenerations.length > 0 && (
            <div>
              <div className="flex items-center gap-2 mb-4">
                <Film className="h-4 w-4 text-current/70" />
                <h3 className="text-xs font-semibold uppercase tracking-wider">Generated fashion videos ({videoGenerations.length})</h3>
              </div>
              <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {videoGenerations.map((gen) => (
                  <div
                    key={gen.id}
                    className={`flex flex-col justify-between rounded-2xl border p-4 shadow-sm transition-colors ${isLight ? 'border-[#C9A468]/35 bg-[#5E4F45] text-[#f5f0e7]' : 'border-white/10 bg-black/50'
                      }`}
                  >
                    <div>
                      <div className="relative rounded-xl overflow-hidden bg-black/80 aspect-[9/16] max-h-80 mx-auto">
                        <video src={gen.url} controls loop playsInline className="h-full w-full object-cover" />
                      </div>
                      <div className="mt-3 flex items-center justify-between text-[10px] opacity-60">
                        <span className="font-mono">{new Date(gen.createdAt).toLocaleDateString()}</span>
                        <span className={`font-semibold ${isLight ? 'text-[#E7CFA4] font-bold' : 'text-amber-400'}`}>{gen.duration || 5}s &middot; {gen.aspectRatio || '9:16'}</span>
                      </div>
                      {gen.prompt && (
                        <p onCopy={handlePlainTextCopy} className={`mt-2 text-xs line-clamp-2 ${isLight ? 'text-[#E2DDD4]' : 'text-white/60'}`}>
                          "{gen.prompt}"
                        </p>
                      )}
                    </div>

                    <div className="mt-4 flex items-center gap-2 pt-3 border-t border-white/5">
                      <a
                        href={gen.highResUrl || gen.url}
                        download={`shivnaresh-video-${gen.id.slice(0, 6)}.mp4`}
                        className="flex-1 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-center py-2 text-xs font-semibold transition"
                      >
                        Download
                      </a>
                      <button
                        type="button"
                        onClick={() => safeOpenMediaInNewTab(gen.highResUrl || gen.url, `shivnaresh-video-${gen.id.slice(0, 6)}`)}
                        className={`rounded-full border p-2 text-xs transition-colors ${isLight ? 'border-[#C9A468]/40 text-[#f5f0e7] hover:bg-[#4e4139]' : 'border-white/15 text-white hover:bg-white/10'
                          }`}
                        title="Open full video in new tab"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteGen(gen.id)}
                        disabled={deletingGenId === gen.id}
                        className="rounded-full border border-red-500/30 p-2 text-xs text-red-400 hover:bg-red-500/10 transition"
                        title="Delete video"
                      >
                        {deletingGenId === gen.id ? '…' : <Trash2 className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              {displayedImages.length > visibleImageCount && (
                <div className="mt-6 flex items-center justify-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setVisibleImageCount((c) => c + 120)}
                    className={`rounded-full border px-5 py-2 text-xs font-bold transition cursor-pointer ${isLight
                      ? 'border-[#C9A468]/40 bg-[#5E4F45] text-[#f5f0e7] hover:bg-[#4e4139]'
                      : 'border-white/15 bg-white/5 text-white hover:bg-white/10'
                      }`}
                  >
                    Load More ({displayedImages.length - visibleImageCount} hidden)
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibleImageCount(displayedImages.length)}
                    className={`rounded-full border px-5 py-2 text-xs font-bold transition cursor-pointer ${isLight
                      ? 'border-[#C9A468]/40 bg-[#263B32] text-[#f5f0e7] hover:bg-[#1e3028]'
                      : 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                      }`}
                  >
                    Show All ({displayedImages.length})
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Section B: Generated Images (Sub-tabs: Ready to Use, Edited, Generated, All) */}
          {filter !== 'videos' && filter !== 'sets' && filter !== 'tempUploads' && filter !== 'bin' && displayedImages.length > 0 && (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <div className="flex items-center gap-2">
                  <Camera className="h-4 w-4 text-current/70" />
                  <h3 className="text-xs font-semibold uppercase tracking-wider">
                    {filter === 'ready'
                      ? `Ready to Use studio images (${readyGenerations.length})`
                      : filter === 'edited'
                        ? `Edited studio images (${editedGenerations.length})`
                        : filter === 'generated'
                          ? `Raw generated images (${generatedGenerations.length})`
                          : `All studio images (${imageGenerations.length})`}
                  </h3>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => {
                      if (displayedImages.length > 0 && selectedGenIds.length === displayedImages.length) {
                        setSelectedGenIds([]);
                      } else {
                        setSelectedGenIds(displayedImages.map((g) => g.id));
                      }
                    }}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors ${isLight ? 'border-[#C9A468]/40 bg-[#5E4F45] text-[#f5f0e7] hover:bg-[#4e4139]' : 'border-white/10 bg-black/40 hover:bg-white/10'
                      }`}
                  >
                    {displayedImages.length > 0 && selectedGenIds.length === displayedImages.length ? 'Deselect All' : 'Select All'}
                  </button>

                  {selectedGenIds.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleCopySelectedLinks()}
                        disabled={copyingLinks || Boolean(batchMovingFolder) || zipping || batchDeleting || isBatchBranding}
                        className="rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1 text-[11px] font-bold shadow transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        title="Create share links for selected images and copy them separated by newlines"
                      >
                        <Link2 className="h-3.5 w-3.5" />
                        <span>{copyingLinks ? 'Creating Links…' : `Copy Selected Links (${selectedGenIds.length})`}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setShowBatchRenameModal(true);
                          setBatchRenameText('');
                        }}
                        disabled={Boolean(batchMovingFolder) || zipping || batchDeleting || isBatchBranding}
                        className="rounded-lg bg-sky-500 hover:bg-sky-400 text-black px-3 py-1 text-[11px] font-bold shadow transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        title="Set the same name for all selected images at once"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        <span>Rename Selected ({selectedGenIds.length})</span>
                      </button>

                      {onSendToDescription && (
                        <button
                          type="button"
                          onClick={() => {
                            const targets = displayedImages.filter((g) => selectedGenIds.includes(g.id));
                            onSendToDescription(targets);
                          }}
                          disabled={Boolean(batchMovingFolder) || zipping || batchDeleting || isBatchBranding}
                          className="rounded-lg bg-[#e5373f] hover:bg-[#d42d35] text-white px-3 py-1 text-[11px] font-bold shadow transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          title="Send all selected images to AI Description Studio for product listings & titles"
                        >
                          <FileText className="h-3.5 w-3.5" />
                          <span>Send to Description ({selectedGenIds.length})</span>
                        </button>
                      )}

                      {filter !== 'ready' && (
                        <button
                          type="button"
                          onClick={() => void handleBatchMove('ready')}
                          disabled={Boolean(batchMovingFolder) || zipping || batchDeleting || isBatchBranding}
                          className="rounded-lg bg-amber-500 hover:bg-amber-400 text-black px-3 py-1 text-[11px] font-bold shadow transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          title="Send all selected images directly to Ready to Use (stays on this tab)"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          <span>{batchMovingFolder === 'ready' ? 'Moving…' : `⭐ Move to Ready (${selectedGenIds.length})`}</span>
                        </button>
                      )}
                      {filter !== 'edited' && (
                        <button
                          type="button"
                          onClick={() => void handleBatchMove('edited')}
                          disabled={Boolean(batchMovingFolder) || zipping || batchDeleting || isBatchBranding}
                          className="rounded-lg bg-sky-600 hover:bg-sky-500 text-white px-3 py-1 text-[11px] font-bold shadow transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          title="Move all selected images to Edited sub-tab"
                        >
                          <span>{batchMovingFolder === 'edited' ? 'Moving…' : `Move to Edited (${selectedGenIds.length})`}</span>
                        </button>
                      )}
                      {filter !== 'generated' && (
                        <button
                          type="button"
                          onClick={() => void handleBatchMove('generated')}
                          disabled={Boolean(batchMovingFolder) || zipping || batchDeleting || isBatchBranding}
                          className="rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1 text-[11px] font-bold shadow transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          title="Move all selected images to Generated sub-tab"
                        >
                          <span>{batchMovingFolder === 'generated' ? 'Moving…' : `Move to Generated (${selectedGenIds.length})`}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDownloadZip()}
                        disabled={zipping || batchDeleting || isBatchBranding}
                        className="rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1 text-[11px] font-bold shadow transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        {zipping ? 'Compressing ZIP…' : `⬇️ Download Selected (${selectedGenIds.length}) as ZIP`}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleBatchDelete()}
                        disabled={batchDeleting || zipping || isBatchBranding}
                        className="rounded-lg bg-red-600 hover:bg-red-500 text-white px-3 py-1 text-[11px] font-bold shadow transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        title="Move all selected images to Admin Recycle Bin"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>{batchDeleting ? 'Moving to Bin…' : `Delete Selected (${selectedGenIds.length})`}</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
              <div className="grid gap-5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                {displayedImages.slice(0, visibleImageCount).map((gen) => {
                  const isSelected = selectedGenIds.includes(gen.id);
                  const isMatched = matchedIdSet.has(gen.id);
                  const isDropTarget = dragOverGenId === gen.id && draggedGenId !== gen.id;
                  return (
                  <div
                    key={gen.id}
                    draggable
                    onClick={(e) => {
                      if (e.ctrlKey || e.metaKey) {
                        e.preventDefault();
                        e.stopPropagation();
                        setSelectedGenIds((prev) =>
                          prev.includes(gen.id) ? prev.filter((id) => id !== gen.id) : [...prev, gen.id]
                        );
                      }
                    }}
                    onDragStart={(e) => {
                      setDraggedGenId(gen.id);
                      dragOverGenIdRef.current = null;
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragOver={(e) => {
                      if (draggedGenId && draggedGenId !== gen.id) {
                        e.preventDefault();
                        kickDragAutoScroll(e.clientY);
                        if (dragOverGenIdRef.current !== gen.id) {
                          dragOverGenIdRef.current = gen.id;
                          setDragOverGenId(gen.id);
                        }
                      }
                    }}
                    onDragLeave={() => {
                      if (dragOverGenIdRef.current === gen.id) {
                        dragOverGenIdRef.current = null;
                        setDragOverGenId(null);
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      stopDragAutoScroll();
                      if (draggedGenId && draggedGenId !== gen.id) {
                        handleReorderGenCard(draggedGenId, gen.id);
                      }
                      dragOverGenIdRef.current = null;
                      setDragOverGenId(null);
                      setDraggedGenId(null);
                    }}
                    onDragEnd={() => {
                      stopDragAutoScroll();
                      dragOverGenIdRef.current = null;
                      setDragOverGenId(null);
                      setDraggedGenId(null);
                    }}
                    title="Drag to reorder · Ctrl+Click to multi-select"
                    className={`flex flex-col justify-between rounded-2xl border p-4 shadow-sm transition-shadow cursor-grab active:cursor-grabbing ${draggedGenId === gen.id ? 'opacity-45 ring-2 ring-[#C9A468]' : isDropTarget || isMatched ? 'ring-2 ring-emerald-400 border-emerald-400' : isSelected ? 'ring-2 ring-[#e5373f]' : ''
                      } ${isLight ? 'border-[#C9A468]/35 bg-[#5E4F45] text-[#f5f0e7]' : 'edge-light border-[var(--line-1)] bg-[var(--ink-1)]'
                      }`}
                  >
                    <div>
                      <div
                        data-cursor="VIEW"
                        className="relative rounded-xl overflow-hidden bg-black/60 aspect-[4/5] cursor-pointer group"
                      >
                        {(() => {
                          const primary = getBestGenUrl(gen);
                          if (!primary) return null;
                          if (brokenImgIds[gen.id]) {
                            const rec = recoverState[gen.id];
                            const rawFail = rec?.failedUrl || primary;
                            let failHint = '';
                            try {
                              if (/^https?:\/\//i.test(rawFail)) {
                                failHint = new URL(rawFail).hostname;
                              } else if (rawFail.startsWith('/')) {
                                failHint = rawFail.split('/').slice(0, 3).join('/');
                              }
                            } catch { }
                            return (
                              <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 p-4 text-center bg-zinc-900 text-zinc-300 select-none border border-white/10">
                                <span className="text-xs font-semibold text-zinc-100">
                                  {rec?.status === 'checking' ? 'Checking backup…' : 'Image file missing'}
                                </span>
                                {rec?.status !== 'checking' && failHint && (
                                  <span className="text-[10px] font-mono text-zinc-400 break-all">{failHint}</span>
                                )}
                                {rec?.status !== 'checking' && (
                                  <span className="text-[10px] text-zinc-400">
                                    Backup not found — retry or move to bin
                                  </span>
                                )}
                                <button
                                  type="button"
                                  disabled={rec?.status === 'checking'}
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    void attemptRecoverGen(gen.id, true);
                                  }}
                                  className="mt-1 rounded-md border border-white/20 bg-white/10 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-white/20 active:scale-[0.98] transition cursor-pointer disabled:opacity-50"
                                >
                                  {rec?.status === 'checking' ? 'Checking…' : 'Retry'}
                                </button>
                              </div>
                            );
                          }
                          return (
                            <img
                              src={getThumbnailUrl(primary, 480, gen.thumbUrl)}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              className="h-full w-full object-contain bg-black/25"
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setSelectedGenIds((prev) =>
                                  prev.includes(gen.id) ? prev.filter((id) => id !== gen.id) : [...prev, gen.id]
                                );
                              }}
                              onDoubleClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                const items = displayedImages.map((g) => ({
                                  url: getBestGenUrl(g),
                                  title: g.title || g.prompt || `Render #${g.id.slice(0, 6)}`,
                                })).filter((x) => Boolean(x.url));
                                const startIndex = Math.max(0, items.findIndex((x) => x.url === primary));
                                safeOpenMediaInNewTab(primary, gen.title || gen.prompt || 'PixelJadu Render', null, { items, startIndex });
                              }}
                              title="Click to select · Double-click to open full image in new tab"
                              onError={(e) => {
                                const el = e.currentTarget;
                                const curSrc = el.src || '';
                                const fallbacks = [gen.remoteUrl, gen.highResUrl, gen.outputUrl, gen.url, (gen as any).dataUrl]
                                  .filter((u): u is string => typeof u === 'string' && u.length > 0)
                                  .map((u) => resolveImageUrl(u));
                                const tried = (el.dataset.tried || '').split('|').filter(Boolean);
                                if (curSrc && !tried.includes(curSrc)) tried.push(curSrc);
                                const nextAlt = fallbacks.find((u) => u && !tried.includes(u));
                                if (nextAlt) {
                                  tried.push(nextAlt);
                                  el.dataset.tried = tried.join('|');
                                  el.src = nextAlt;
                                  return;
                                }
                                if (!curSrc.includes('/api/proxy-image') && primary.startsWith('http') && !/onrender\.com\/(uploads|generated)\//i.test(primary)) {
                                  const proxied = getProxiedImageUrl(primary);
                                  if (!tried.includes(proxied)) {
                                    tried.push(proxied);
                                    el.dataset.tried = tried.join('|');
                                    el.src = proxied;
                                    return;
                                  }
                                }
                                setBrokenImgIds((prev) => ({ ...prev, [gen.id]: true }));
                                void attemptRecoverGen(gen.id);
                              }}
                            />
                          );
                        })()}
                        {/* MATCHED Badge */}
                        {isMatched && (
                          <span className="absolute bottom-2 left-2 rounded-md bg-emerald-500 text-black px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider shadow-md z-10">
                            MATCHED
                          </span>
                        )}
                        {/* EDITED Badge Sticker */}
                        {Boolean(gen.isEdited || gen.type === 'edit' || (gen.prompt && /\b(edit|edited|option b)\b/i.test(gen.prompt))) && (
                          <span className="absolute top-2 right-2 rounded-md bg-amber-400 text-black px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider shadow-md z-10 border border-amber-300">
                            EDITED
                          </span>
                        )}
                        <label
                          onClick={(e) => e.stopPropagation()}
                          className="absolute top-2 left-2 z-10 flex items-center justify-center h-5 w-5 rounded bg-black/70 border border-white/40 cursor-pointer transition hover:bg-black"
                          title="Select for batch ZIP download or delete"
                        >
                          <input
                            type="checkbox"
                            checked={selectedGenIds.includes(gen.id)}
                            onChange={(e) => {
                              setSelectedGenIds((prev) =>
                                e.target.checked ? [...prev, gen.id] : prev.filter((id) => id !== gen.id)
                              );
                            }}
                            className="h-3 w-3 accent-[#e5373f] cursor-pointer"
                          />
                        </label>
                      </div>
                      {/* Optical hierarchy: label -> name */}
                      <div className="mt-2.5 flex items-center justify-between text-[10px] opacity-70">
                        <span className="font-mono uppercase tracking-[0.12em]">{new Date(gen.createdAt).toLocaleDateString()}</span>
                        {gen.isManualUpload ? (
                          <span className="px-2 py-0.5 rounded text-[9px] font-semibold bg-sky-500/15 text-sky-400 border border-sky-500/30">
                            Uploaded Asset
                          </span>
                        ) : (
                          <span className={`text-[9px] font-semibold uppercase tracking-[0.14em] ${isLight ? 'text-[#E7CFA4]' : 'text-[var(--accent)]'}`}>
                            Studio Render
                          </span>
                        )}
                        {gen.color && (
                          <span className="flex items-center gap-1 font-medium text-emerald-400">
                            <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: gen.color }} />
                            <span>{gen.colorName || gen.color}</span>
                          </span>
                        )}
                      </div>

                      {/* Name / Title with inline rename edit */}
                      <div className="mt-1 flex items-center justify-between gap-1.5 min-h-[26px]">
                        {editingGenId === gen.id ? (
                          <div className="flex items-center gap-1.5 w-full">
                            <input
                              type="text"
                              value={editTitleText}
                              onChange={(e) => setEditTitleText(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void handleSaveSingleTitle(gen.id);
                                if (e.key === 'Escape') setEditingGenId('');
                              }}
                              autoFocus
                              placeholder="Image name..."
                              className="flex-1 text-xs font-semibold px-2 py-0.5 rounded border border-[#e5373f] bg-black text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                            />
                            <button
                              type="button"
                              onClick={() => void handleSaveSingleTitle(gen.id)}
                              className="key-press px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-bold cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingGenId('')}
                              className="key-press px-1.5 py-0.5 rounded bg-zinc-700 hover:bg-zinc-600 text-zinc-300 text-[10px] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                            >
                              ✕
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-between w-full min-w-0 gap-1.5">
                            <span
                              className="text-xs font-bold truncate cursor-pointer hover:text-[var(--accent)] transition"
                              title="Click to rename this image"
                              onClick={() => {
                                setEditingGenId(gen.id);
                                setEditTitleText(gen.title || gen.prompt || `Render #${gen.id.slice(0, 6)}`);
                              }}
                            >
                              {gen.title || gen.prompt || `Render #${gen.id.slice(0, 6)}`}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingGenId(gen.id);
                                setEditTitleText(gen.title || gen.prompt || `Render #${gen.id.slice(0, 6)}`);
                              }}
                              className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/10 shrink-0 transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                              title="Rename this image"
                            >
                              <Edit3 className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                      </div>
                      {gen.prompt && (
                        <p onCopy={handlePlainTextCopy} className={`mt-1.5 text-xs line-clamp-2 ${isLight ? 'text-[#E2DDD4]' : 'text-[var(--text-mid)]'}`}>
                          "{gen.prompt}"
                        </p>
                      )}
                    </div>

                    <div className={`mt-3 pt-3 border-t space-y-2 ${isLight ? 'border-[#C9A468]/25' : 'border-[var(--line-1)]'}`}>
                      {/* Primary Download Action: Full-width premium catalog button (never overflows) */}
                      <button
                        type="button"
                        onClick={() => {
                          const candidates = getGenUrlCandidates(gen).map(resolveImageUrl).filter(Boolean);
                          if (candidates[0]) {
                            void downloadDirectFile(
                              candidates[0],
                              `shivnaresh-studio-1807x3000-${gen.id.slice(0, 6)}.png`,
                              { fallbackUrls: candidates.slice(1) }
                            );
                          }
                        }}
                        className="key-press w-full rounded-xl bg-[#263B32] text-[#f5f0e7] hover:bg-[#1e3028] text-center py-2 px-3 text-xs font-bold tracking-wide transition-colors shadow-md cursor-pointer flex items-center justify-center gap-2 border border-[#C9A468]/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        title="Download high-resolution catalog standard image (1807 × 3000 px)"
                      >
                        <Download className="h-4 w-4 shrink-0" />
                        <span>Download 1807 × 3000 px</span>
                      </button>

                      {/* Studio Tools: HD Logo, Eraser, AI Desc (honors featureControls) */}
                      <div className="grid grid-cols-3 gap-1.5">
                        {onAddLogo && fcFeat.hdLogo !== false && (
                          <button
                            type="button"
                            onClick={() => onAddLogo(gen)}
                            className="w-full rounded-lg bg-emerald-500/15 hover:bg-emerald-500 text-emerald-300 hover:text-white border border-emerald-500/30 py-1.5 px-1 text-[10px] font-bold transition cursor-pointer flex items-center justify-center gap-1 shadow-xs"
                            title="Add official HD Vector PixelJadu branding to this image in Studio"
                          >
                            <Sparkles className="h-3 w-3 shrink-0 text-amber-300" />
                            <span className="whitespace-nowrap">HD Logo</span>
                          </button>
                        )}
                        {onEditLogo && fcFeat.eraser !== false && (
                          <button
                            type="button"
                            onClick={() => onEditLogo(gen)}
                            className="w-full rounded-lg bg-amber-500/15 hover:bg-amber-500 text-amber-300 hover:text-black border border-amber-500/30 py-1.5 px-1 text-[10px] font-bold transition cursor-pointer flex items-center justify-center gap-1 shadow-xs"
                            title="Open in Logo Eraser Studio to erase unwanted AI logos"
                          >
                            <Eraser className="h-3 w-3 shrink-0" />
                            <span className="whitespace-nowrap">Eraser</span>
                          </button>
                        )}
                        {onSendToDescription && fcFeat.aiDesc !== false && (
                          <button
                            type="button"
                            onClick={() => onSendToDescription([gen])}
                            className={`w-full rounded-lg border py-1.5 px-1 text-[10px] font-bold transition cursor-pointer flex items-center justify-center gap-1 shadow-xs ${isLight
                              ? 'bg-[#0f1f3d] hover:bg-amber-500 border-[#264173] text-[#eef4ff] hover:text-black'
                              : 'bg-amber-500/10 hover:bg-amber-500 text-amber-300 hover:text-black border-amber-500/30'
                              }`}
                            title="Send this image directly to AI Description Studio for product titles & description"
                          >
                            <FileText className="h-3 w-3 shrink-0" />
                            <span className="whitespace-nowrap">AI Desc</span>
                          </button>
                        )}
                      </div>

                      {/* Utilities Bar: Crop, View, Share, Delete (honors featureControls) */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                        {onZoomCrop && fcFeat.crop !== false && (
                          <button
                            type="button"
                            onClick={() => {
                              const primary = getBestGenUrl(gen);
                              const targetUrl = resolveImageUrl(primary);
                              if (targetUrl) onZoomCrop(targetUrl, `crop-${gen.id.slice(0, 6)}`);
                            }}
                            className={`w-full rounded-lg border py-1 px-1 text-[10px] font-semibold transition cursor-pointer flex items-center justify-center gap-1 ${isLight
                              ? 'border-gray-200 text-slate-700 hover:bg-gray-100'
                              : 'border-white/10 text-white/70 hover:bg-white/10 hover:text-white'
                              }`}
                            title="Crop & Zoom this image (1807×3000 px)"
                          >
                            <Crop className="h-3 w-3 text-sky-400 shrink-0" />
                            <span className="whitespace-nowrap">Crop</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            const primary = getBestGenUrl(gen);
                            if (!primary) return;
                            const items = displayedImages.map((g) => ({
                              url: getBestGenUrl(g),
                              title: g.title || g.prompt || `Render #${g.id.slice(0, 6)}`,
                            })).filter((x) => Boolean(x.url));
                            const startIndex = Math.max(0, items.findIndex((x) => x.url === primary));
                            safeOpenMediaInNewTab(primary, gen.title || gen.prompt || 'PixelJadu Render', null, { items, startIndex });
                          }}
                          className={`w-full rounded-lg border py-1 px-1 text-[10px] font-semibold transition cursor-pointer flex items-center justify-center gap-1 ${isLight
                            ? 'border-gray-200 text-slate-700 hover:bg-gray-100'
                            : 'border-white/10 text-white/70 hover:bg-white/10 hover:text-white'
                            }`}
                          title="Open full image in new tab"
                        >
                          <ExternalLink className="h-3 w-3 text-sky-400 shrink-0" />
                          <span className="whitespace-nowrap">View</span>
                        </button>
                        {fcFeat.dropLink !== false && (
                          <button
                            type="button"
                            disabled={sharingGenId === gen.id}
                            onClick={() => void handleShareGen(gen)}
                            className={`w-full rounded-lg border py-1 px-1 text-[10px] font-semibold transition cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1 ${isLight
                              ? 'border-gray-200 text-emerald-700 hover:bg-emerald-50'
                              : 'border-emerald-500/25 text-emerald-300 hover:bg-emerald-500/15 hover:text-white'
                              }`}
                            title="Create & copy public Drop Link (pixeljadu.live/<image-name>-xxxxxx)"
                          >
                            <Link2 className="h-3 w-3 shrink-0" />
                            <span className="whitespace-nowrap">{sharingGenId === gen.id ? '…' : 'Share'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleDeleteGen(gen.id)}
                          disabled={deletingGenId === gen.id}
                          className="w-full rounded-lg border border-red-500/20 py-1 px-1 text-[10px] font-semibold text-red-400 hover:bg-red-500/10 hover:border-red-500/40 transition cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1"
                          title="Delete image from My Sets (moves to Recycle Bin)"
                        >
                          <Trash2 className="h-3 w-3 text-red-400 shrink-0" />
                          <span className="whitespace-nowrap">{deletingGenId === gen.id ? '…' : 'Delete'}</span>
                        </button>
                      </div>

                      {/* Sub-tab Mover: Move image between Ready to Use, Edited, and Generated */}
                      {onMoveFolder && (() => {
                        const currentFolder = getGenFolder(gen);
                        const moveTargets: Array<{
                          id: 'ready' | 'edited' | 'generated';
                          label: string;
                          notice: string;
                          title: string;
                          cls: string;
                        }> = [
                          {
                            id: 'ready',
                            label: '⭐ Ready',
                            notice: '✓ Moved image to Ready to Use',
                            title: 'Move this image to Ready to Use (stays on this tab)',
                            cls: 'bg-amber-500/20 text-amber-300 hover:bg-amber-500 hover:text-black',
                          },
                          {
                            id: 'edited',
                            label: 'Edited',
                            notice: '✓ Moved image to Edited',
                            title: 'Move this image to Edited sub-tab',
                            cls: 'bg-blue-500/20 text-blue-300 hover:bg-blue-500 hover:text-white',
                          },
                          {
                            id: 'generated',
                            label: 'Generated',
                            notice: '✓ Moved image to Generated',
                            title: 'Move this image to Generated sub-tab',
                            cls: 'bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500 hover:text-white',
                          },
                        ];
                        return (
                        <div className="flex items-center justify-between gap-1 pt-2 border-t border-white/10 text-[9px]">
                          <span className={`font-semibold uppercase tracking-wider ${isLight ? 'text-[#E2DDD4]' : 'text-white/40'}`}>
                            Move To:
                          </span>
                          <div className="flex items-center gap-1">
                            {moveTargets
                              .filter((t) => t.id !== currentFolder)
                              .map((t) => (
                                <button
                                  key={t.id}
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      await onMoveFolder(gen.id, t.id);
                                      setSelectedGenIds((prev) => prev.filter((id) => id !== gen.id));
                                      setFolderActionNotice(t.notice);
                                      setTimeout(() => setFolderActionNotice(''), 3000);
                                    } catch {
                                      setFolderActionNotice('');
                                    }
                                  }}
                                  className={`px-2 py-0.5 rounded font-bold transition cursor-pointer ${t.cls}`}
                                  title={t.title}
                                >
                                  {t.label}
                                </button>
                              ))}
                          </div>
                        </div>
                        );
                      })()}
                    </div>
                  </div>
                );
                })}
              </div>
              {displayedImages.length > visibleImageCount && (
                <div className="mt-6 flex items-center justify-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setVisibleImageCount((c) => c + 120)}
                    className={`rounded-full border px-5 py-2 text-xs font-bold transition cursor-pointer ${isLight
                      ? 'border-[#C9A468]/40 bg-[#5E4F45] text-[#f5f0e7] hover:bg-[#4e4139]'
                      : 'border-white/15 bg-white/5 text-white hover:bg-white/10'
                      }`}
                  >
                    Load More ({displayedImages.length - visibleImageCount} hidden)
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibleImageCount(displayedImages.length)}
                    className={`rounded-full border px-5 py-2 text-xs font-bold transition cursor-pointer ${isLight
                      ? 'border-[#C9A468]/40 bg-[#263B32] text-[#f5f0e7] hover:bg-[#1e3028]'
                      : 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                      }`}
                  >
                    Show All ({displayedImages.length})
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Section C: Saved Outfits / Sets */}
          {(filter === 'all' || filter === 'sets') && uploadSets.length > 0 && (
            <div>
              <div className="flex items-center gap-2 mb-4">
                <Folder className="h-4 w-4 text-current/70" />
                <h3 className="text-xs font-semibold uppercase tracking-wider">Saved outfit sets ({uploadSets.length})</h3>
              </div>
              <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {sortedUploadSets.map((set) => {
                  const isDragging = draggingSetId === set.id;
                  const isDragOver = dragOverSetId === set.id && draggingSetId !== set.id;
                  return (
                    <div
                      key={set.id}
                      draggable
                      onDragStart={(e) => {
                        setDraggingSetId(set.id);
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', set.id);
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        if (dragOverSetId !== set.id) setDragOverSetId(set.id);
                      }}
                      onDragLeave={(e) => {
                        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                        if (dragOverSetId === set.id) setDragOverSetId(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        void handleDropSet(set.id);
                      }}
                      onDragEnd={() => {
                        setDraggingSetId(null);
                        setDragOverSetId(null);
                      }}
                      title="Drag to reorder set"
                      className={`flex flex-col justify-between rounded-2xl border p-5 shadow-sm cursor-grab active:cursor-grabbing transition-colors ${isLight ? 'border-[#C9A468]/35 bg-[#5E4F45] text-[#f5f0e7]' : 'border-white/10 bg-black/50'} ${isDragging ? 'opacity-40 scale-95' : ''} ${isDragOver ? 'border-[#e5373f] ring-2 ring-[#e5373f]/50' : ''}`}
                    >
                      <div>
                        <div className="flex items-center justify-between mb-3">
                          <span className="rounded-full bg-[#e5373f]/20 border border-[#e5373f]/40 px-3 py-0.5 text-xs font-semibold text-[#ff9aa0]">
                            Set {set.setNumber}
                          </span>
                          <span className="text-[10px] opacity-40 font-mono">
                            {new Date(set.createdAt).toLocaleDateString()}
                          </span>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <div className="overflow-hidden rounded-xl bg-black/40">
                            {normalizeStudioAssetUrl(set.clothUrl) ? (
                              <img
                                src={getThumbnailUrl(normalizeStudioAssetUrl(set.clothUrl), 360)}
                                alt="Garment"
                                loading="lazy"
                                decoding="async"
                                onError={(e) => handleLibraryImgError(e, set.clothUrl)}
                                className="aspect-[3/4] w-full object-cover"
                              />
                            ) : (
                              <div className="flex aspect-[3/4] w-full items-center justify-center text-xl opacity-20">
                                <Layers className="h-5 w-5" />
                              </div>
                            )}
                            <p className="text-center text-[9px] opacity-50 py-1 truncate px-1">{set.clothName || 'Garment'}</p>
                          </div>

                          <div className="overflow-hidden rounded-xl bg-black/40">
                            {normalizeStudioAssetUrl(set.modelUrl) ? (
                              <img
                                src={getThumbnailUrl(normalizeStudioAssetUrl(set.modelUrl), 360)}
                                alt="Model"
                                loading="lazy"
                                decoding="async"
                                onError={(e) => handleLibraryImgError(e, set.modelUrl)}
                                className="aspect-[3/4] w-full object-cover"
                              />
                            ) : (
                              <div className="flex aspect-[3/4] w-full items-center justify-center text-xl opacity-20">
                                <UserIcon className="h-5 w-5" />
                              </div>
                            )}
                            <p className="text-center text-[9px] opacity-50 py-1 truncate px-1">{set.modelName || 'Model'}</p>
                          </div>
                        </div>

                        {set.prompt && (
                          <p onCopy={handlePlainTextCopy} className={`mt-3 rounded-xl p-2 text-[10px] line-clamp-2 ${isLight ? 'bg-[#4e4139] text-[#f5f0e7]' : 'bg-white/5 text-white/60'}`}>
                            "{set.prompt}"
                          </p>
                        )}
                      </div>

                      <div className="mt-5 flex gap-2 border-t border-white/5 pt-3">
                        <button
                          type="button"
                          onClick={() => onUseSet(set)}
                          className="flex-1 rounded-full bg-[#e5373f] hover:bg-[#d42d35] text-white py-2 text-xs font-semibold uppercase tracking-wider transition shadow-sm"
                        >
                          Use in studio
                        </button>
                        <button
                          type="button"
                          onClick={() => safeOpenMediaInNewTab(set.clothUrl || set.modelUrl, set.clothName || 'Outfit Set')}
                          className={`rounded-full border p-2 text-xs transition-colors ${isLight ? 'border-[#C9A468]/40 text-[#f5f0e7] hover:bg-[#4e4139]' : 'border-white/15 text-white hover:bg-white/10'
                            }`}
                          title="Open images in new tab"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteSet(set.id)}
                          disabled={deletingSetId === set.id}
                          className="rounded-full border border-red-500/20 p-2 text-xs text-red-400 hover:bg-red-500/10 transition"
                        >
                          {deletingSetId === set.id ? '…' : <Trash2 className="h-3.5 w-3.5" />}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Empty state for Saved Sets */}
          {filter === 'sets' && uploadSets.length === 0 && (
            <div className={`rounded-2xl border p-12 text-center ${isLight ? 'border-gray-200 bg-white' : 'border-white/10 bg-white/[0.01]'}`}>
              <Folder className="h-8 w-8 mx-auto mb-2 text-current/30" />
              <p className="text-sm font-semibold">No saved outfit sets found.</p>
              <p className="text-xs opacity-50 mt-1 max-w-sm mx-auto mb-4">
                Save your favorite paired combinations of garments and models for quick 1-click loading.
              </p>
              <button
                type="button"
                onClick={() => setFormOpen(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#e5373f] text-white text-xs font-semibold hover:bg-[#d42d35] transition shadow-xs cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                <span>+ Create First Outfit Set</span>
              </button>
            </div>
          )}

          {/* Section D: User Recycle Bin */}
          {filter === 'bin' && (
            <div>
              <div className="flex items-center justify-between gap-2 mb-4 flex-wrap">
                <div className="flex items-center gap-2">
                  <Trash2 className="h-4 w-4 text-red-400" />
                  <h3 className="text-xs font-semibold uppercase tracking-wider">
                    Recycle Bin ({binGenerations.length})
                  </h3>
                </div>
                {binGenerations.length > 0 && (
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      disabled={Boolean(batchBinAction)}
                      onClick={() => {
                        setConfirmBatchBinDelete(false);
                        if (selectedBinIds.length === binGenerations.length) {
                          setSelectedBinIds([]);
                        } else {
                          setSelectedBinIds(binGenerations.map((g) => g.id));
                        }
                      }}
                      className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition cursor-pointer disabled:opacity-50 ${
                        isLight ? 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50' : 'border-white/15 bg-white/5 text-white/85 hover:bg-white/10'
                      }`}
                    >
                      {selectedBinIds.length === binGenerations.length ? 'Deselect All' : 'Select All'}
                    </button>
                    {selectedBinIds.length > 0 && (
                      <>
                        <button
                          type="button"
                          disabled={Boolean(batchBinAction)}
                          onClick={() => void handleBatchRestoreBin()}
                          className="rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
                        >
                          {batchBinAction === 'restore' ? 'Restoring…' : `Restore Selected (${selectedBinIds.length})`}
                        </button>
                        {confirmBatchBinDelete ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={Boolean(batchBinAction)}
                              onClick={() => void handleBatchPermanentDeleteBin()}
                              className="rounded-lg bg-red-600 hover:bg-red-500 text-white px-3 py-1.5 text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
                            >
                              {batchBinAction === 'delete' ? 'Deleting…' : `Confirm Delete (${selectedBinIds.length})`}
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(batchBinAction)}
                              onClick={() => setConfirmBatchBinDelete(false)}
                              className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition cursor-pointer ${
                                isLight ? 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50' : 'border-white/15 text-white/80 hover:bg-white/10'
                              }`}
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={Boolean(batchBinAction)}
                            onClick={() => setConfirmBatchBinDelete(true)}
                            className="rounded-lg border border-red-500/40 bg-red-500/10 text-red-400 hover:bg-red-500/20 px-3 py-1.5 text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
                          >
                            Delete Forever ({selectedBinIds.length})
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
              {loadingBin && binGenerations.length === 0 ? (
                <div className="py-16 text-center text-sm opacity-50 flex flex-col items-center justify-center gap-3">
                  <RefreshCw className="h-5 w-5 animate-spin text-[#e5373f]" />
                  <span>Loading Recycle Bin…</span>
                </div>
              ) : binGenerations.length === 0 ? (
                <div className={`rounded-2xl border p-12 text-center ${isLight ? 'border-gray-200 bg-white' : 'border-white/10 bg-white/[0.01]'}`}>
                  <Trash2 className="h-8 w-8 mx-auto mb-2 text-current/30" />
                  <p className="text-sm font-semibold">Recycle Bin is empty.</p>
                  <p className="text-xs opacity-50 mt-1 max-w-sm mx-auto">
                    Deleted images and videos appear here so you can restore them anytime or delete them permanently.
                  </p>
                </div>
              ) : (
                <div className="grid gap-5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                  {binGenerations.map((gen) => {
                    const primary = getBestGenUrl(gen);
                    return (
                      <div
                        key={gen.id}
                        className={`flex flex-col justify-between rounded-2xl border p-4 shadow-sm ${isLight ? 'border-[#C9A468]/35 bg-[#5E4F45] text-[#f5f0e7]' : 'border-white/10 bg-black/50'}`}
                      >
                        <div>
                          <div className="relative rounded-xl overflow-hidden bg-black/60 aspect-[4/5]">
                            <label
                              onClick={(e) => e.stopPropagation()}
                              className="absolute top-2 left-2 z-10 flex items-center justify-center h-5 w-5 rounded bg-black/70 border border-white/40 cursor-pointer transition hover:bg-black"
                              title="Select for batch restore or permanent delete"
                            >
                              <input
                                type="checkbox"
                                checked={selectedBinIds.includes(gen.id)}
                                onChange={(e) => {
                                  setConfirmBatchBinDelete(false);
                                  setSelectedBinIds((prev) =>
                                    e.target.checked ? [...prev, gen.id] : prev.filter((id) => id !== gen.id)
                                  );
                                }}
                                className="h-3 w-3 accent-[#e5373f] cursor-pointer"
                              />
                            </label>
                            {primary && !brokenImgIds[gen.id] ? (
                              <img
                                src={getThumbnailUrl(primary, 480, gen.thumbUrl)}
                                alt=""
                                loading="lazy"
                                decoding="async"
                                className="h-full w-full object-contain bg-black/25 opacity-80"
                                onError={() => setBrokenImgIds((prev) => ({ ...prev, [gen.id]: true }))}
                              />
                            ) : (
                              <div className="absolute inset-0 flex items-center justify-center p-4 text-center bg-zinc-900/90 text-zinc-400 text-xs">
                                Preview unavailable
                              </div>
                            )}
                          </div>
                          <div className="mt-2.5 flex items-center justify-between text-[10px] opacity-70">
                            <span className="font-mono uppercase">{new Date(gen.createdAt).toLocaleDateString()}</span>
                            <span className="uppercase">{gen.type || 'image'}</span>
                          </div>
                          <p className="mt-1 text-xs font-bold truncate">
                            {gen.title || gen.prompt || `Render #${gen.id.slice(0, 6)}`}
                          </p>
                        </div>

                        <div className="mt-3 pt-3 border-t border-white/10 space-y-2">
                          <button
                            type="button"
                            disabled={restoringBinId === gen.id || permDeletingId === gen.id}
                            onClick={() => void handleRestoreBinGen(gen.id)}
                            className="w-full rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white py-1.5 px-3 text-xs font-bold transition cursor-pointer disabled:opacity-50"
                          >
                            {restoringBinId === gen.id ? 'Restoring…' : 'Restore'}
                          </button>

                          {confirmPermDeleteId === gen.id ? (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={permDeletingId === gen.id}
                                onClick={() => void handlePermanentDeleteBinGen(gen.id)}
                                className="flex-1 rounded-lg bg-red-600 hover:bg-red-500 text-white py-1.5 px-2 text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
                              >
                                {permDeletingId === gen.id ? 'Deleting…' : 'Confirm Delete'}
                              </button>
                              <button
                                type="button"
                                disabled={permDeletingId === gen.id}
                                onClick={() => setConfirmPermDeleteId('')}
                                className="rounded-lg border border-white/15 px-2.5 py-1.5 text-[11px] font-semibold hover:bg-white/10 transition cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={restoringBinId === gen.id}
                              onClick={() => setConfirmPermDeleteId(gen.id)}
                              className="w-full rounded-lg border border-red-500/30 text-red-400 hover:bg-red-500/10 py-1.5 px-3 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
                            >
                              Delete Permanently
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Temporary Uploads Sub-Tab */}
          {filter === 'tempUploads' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Upload className="h-4 w-4 text-current/70" />
                  <h3 className="text-xs font-semibold uppercase tracking-wider">
                    Temporary Uploads ({uploads.length})
                  </h3>
                </div>
                {uploads.length > 0 && (
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={() => {
                        if (selectedUploadIds.length === uploads.length) setSelectedUploadIds([]);
                        else setSelectedUploadIds(uploads.map((u) => u.id));
                      }}
                      className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${isLight ? 'border-[#C9A468]/40 bg-[#5E4F45] text-[#f5f0e7] hover:bg-[#4e4139]' : 'border-white/10 bg-black/40 hover:bg-white/10'}`}
                    >
                      {selectedUploadIds.length === uploads.length ? 'Deselect All' : 'Select All'}
                    </button>
                    {selectedUploadIds.length > 0 && onBatchDeleteUploads && (
                      <>
                        <button
                          type="button"
                          disabled={batchUploadDeleting}
                          onClick={async () => {
                            if (!window.confirm(`Delete ${selectedUploadIds.length} selected upload(s)?`)) return;
                            setBatchUploadDeleting(true);
                            try {
                              await onBatchDeleteUploads([...selectedUploadIds], false);
                              setSelectedUploadIds([]);
                            } finally {
                              setBatchUploadDeleting(false);
                            }
                          }}
                          className="rounded-lg bg-amber-600 hover:bg-amber-500 text-white px-3 py-1 text-[11px] font-bold cursor-pointer disabled:opacity-50"
                        >
                          {batchUploadDeleting ? 'Deleting…' : `Delete (${selectedUploadIds.length})`}
                        </button>
                        <button
                          type="button"
                          disabled={batchUploadDeleting}
                          onClick={async () => {
                            if (!window.confirm(`Permanently delete ${selectedUploadIds.length} selected upload(s)? This removes the files permanently.`)) return;
                            setBatchUploadDeleting(true);
                            try {
                              await onBatchDeleteUploads([...selectedUploadIds], true);
                              setSelectedUploadIds([]);
                            } finally {
                              setBatchUploadDeleting(false);
                            }
                          }}
                          className="rounded-lg bg-red-600 hover:bg-red-500 text-white px-3 py-1 text-[11px] font-bold cursor-pointer disabled:opacity-50"
                        >
                          Complete Delete ({selectedUploadIds.length})
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>

              {uploads.length === 0 ? (
                <div className={`rounded-2xl border p-12 text-center ${isLight ? 'border-gray-200 bg-white' : 'border-white/10 bg-white/[0.01]'}`}>
                  <Upload className="h-8 w-8 mx-auto mb-2 text-current/30" />
                  <p className="text-sm font-semibold">No temporary uploads yet.</p>
                  <p className="text-xs opacity-50 mt-1 max-w-sm mx-auto">
                    Garment and model images you upload in the Studio appear here.
                  </p>
                </div>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                  {uploads.map((item) => {
                    const resolved = resolveImageUrl(item.url);
                    const isSelected = selectedUploadIds.includes(item.id);
                    return (
                      <div
                        key={item.id}
                        onClick={(e) => {
                          if (e.ctrlKey || e.metaKey) {
                            e.preventDefault();
                            setSelectedUploadIds((prev) =>
                              prev.includes(item.id) ? prev.filter((id) => id !== item.id) : [...prev, item.id]
                            );
                          }
                        }}
                        className={`flex flex-col justify-between rounded-2xl border p-3.5 shadow-sm transition-shadow ${isSelected ? 'ring-2 ring-[#e5373f]' : ''} ${isLight ? 'border-[#C9A468]/35 bg-[#5E4F45] text-[#f5f0e7]' : 'border-[var(--line-1)] bg-[var(--ink-1)]'}`}
                        title="Ctrl+Click to multi-select"
                      >
                        <div>
                          <div className="relative rounded-xl overflow-hidden bg-black/60 aspect-[4/5] cursor-pointer">
                            <img
                              src={getThumbnailUrl(resolved, 420)}
                              alt={item.name || 'Uploaded asset'}
                              loading="lazy"
                              className="h-full w-full object-contain bg-black/25"
                              onClick={(e) => {
                                if (e.ctrlKey || e.metaKey) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setSelectedUploadIds((prev) =>
                                    prev.includes(item.id) ? prev.filter((id) => id !== item.id) : [...prev, item.id]
                                  );
                                  return;
                                }
                                safeOpenMediaInNewTab(resolved, item.name || 'Temporary Upload');
                              }}
                            />
                            <label
                              onClick={(e) => e.stopPropagation()}
                              className="absolute top-2 left-2 z-10 flex items-center justify-center h-5 w-5 rounded bg-black/70 border border-white/40 cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={(e) =>
                                  setSelectedUploadIds((prev) =>
                                    e.target.checked ? [...prev, item.id] : prev.filter((id) => id !== item.id)
                                  )
                                }
                                className="h-3 w-3 accent-[#e5373f] cursor-pointer"
                              />
                            </label>
                            {item.kind && (
                              <span className="absolute top-2 right-2 rounded bg-black/75 border border-white/20 px-1.5 py-0.5 text-[9px] font-bold uppercase text-white/90">
                                {item.kind}
                              </span>
                            )}
                          </div>
                          <p className="mt-2 text-xs font-bold truncate" title={item.name}>
                            {item.name || 'Uploaded Image'}
                          </p>
                          {item.at && (
                            <p className="text-[10px] opacity-60 font-mono">
                              {new Date(item.at).toLocaleDateString()}
                            </p>
                          )}
                        </div>

                        <div className="mt-3 pt-2.5 border-t border-white/10 space-y-1.5">
                          <div className="grid grid-cols-2 gap-1.5">
                            {onSendUploadToStudio && (
                              <button
                                type="button"
                                onClick={() => onSendUploadToStudio(item)}
                                className="w-full rounded-lg bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-500/30 py-1.5 px-1.5 text-[10px] font-bold transition cursor-pointer"
                              >
                                Edit / Studio
                              </button>
                            )}
                            {onMoveUploadToReady && (
                              <button
                                type="button"
                                disabled={movingUploadId === item.id}
                                onClick={async () => {
                                  setMovingUploadId(item.id);
                                  try {
                                    await onMoveUploadToReady(item);
                                    setFolderActionNotice('Moved upload to Ready to Use');
                                    setTimeout(() => setFolderActionNotice(''), 3000);
                                  } finally {
                                    setMovingUploadId('');
                                  }
                                }}
                                className="w-full rounded-lg bg-amber-500/20 hover:bg-amber-500 text-amber-300 hover:text-black border border-amber-500/30 py-1.5 px-1.5 text-[10px] font-bold transition cursor-pointer disabled:opacity-50"
                              >
                                {movingUploadId === item.id ? 'Moving…' : 'Move to Ready'}
                              </button>
                            )}
                          </div>
                          {onDeleteUpload && (
                            <div className="grid grid-cols-2 gap-1.5">
                              <button
                                type="button"
                                disabled={deletingUploadId === item.id}
                                onClick={async () => {
                                  if (!window.confirm('Delete this temporary upload?')) return;
                                  setDeletingUploadId(item.id);
                                  try {
                                    await onDeleteUpload(item.id, false);
                                  } finally {
                                    setDeletingUploadId('');
                                  }
                                }}
                                className="w-full rounded-lg border border-amber-500/30 text-amber-300 hover:bg-amber-500/15 py-1 px-1.5 text-[10px] font-semibold cursor-pointer disabled:opacity-50"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                disabled={deletingUploadId === item.id}
                                onClick={async () => {
                                  if (!window.confirm('Permanently delete this upload and its stored file?')) return;
                                  setDeletingUploadId(item.id);
                                  try {
                                    await onDeleteUpload(item.id, true);
                                  } finally {
                                    setDeletingUploadId('');
                                  }
                                }}
                                className="w-full rounded-lg border border-red-500/30 text-red-400 hover:bg-red-500/15 py-1 px-1.5 text-[10px] font-semibold cursor-pointer disabled:opacity-50"
                              >
                                Complete Delete
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Per-tab empty states */}
          {filter !== 'videos' && filter !== 'sets' && filter !== 'tempUploads' && filter !== 'bin' && displayedImages.length === 0 && totalCount > 0 && (
            <div className={`rounded-2xl border p-12 text-center ${isLight ? 'border-gray-200 bg-white' : 'border-white/10 bg-white/[0.01]'}`}>
              <Camera className="h-8 w-8 mx-auto mb-2 text-current/30" />
              <p className="text-sm font-semibold">
                No images in {filter === 'ready' ? 'Ready to Use' : filter === 'edited' ? 'Edited' : filter === 'generated' ? 'Generated' : 'All Archive'} yet.
              </p>
              <p className="text-xs opacity-50 mt-1 max-w-sm mx-auto">
                Move images here from another sub-tab or generate new ones in the studio.
              </p>
            </div>
          )}

          {filter === 'videos' && videoGenerations.length === 0 && totalCount > 0 && (
            <div className={`rounded-2xl border p-12 text-center ${isLight ? 'border-gray-200 bg-white' : 'border-white/10 bg-white/[0.01]'}`}>
              <Film className="h-8 w-8 mx-auto mb-2 text-current/30" />
              <p className="text-sm font-semibold">No generated fashion videos yet.</p>
              <p className="text-xs opacity-50 mt-1 max-w-sm mx-auto">
                Generate a fashion video in the studio to see it here.
              </p>
            </div>
          )}

          {/* Empty state if nothing matches filter */}
          {filter !== 'bin' && filter !== 'sets' && totalCount === 0 && (
            <div className={`rounded-2xl border p-12 text-center ${isLight ? 'border-gray-200 bg-white' : 'border-white/10 bg-white/[0.01]'}`}>
              <Layers className="h-8 w-8 mx-auto mb-2 text-current/30" />
              <p className="text-sm font-semibold">Your wardrobe archive is empty.</p>
              <p className="text-xs opacity-50 mt-1 max-w-sm mx-auto">
                Generate images and fashion videos in the studio or click "+ New wardrobe set"above to store your first combination.
              </p>
            </div>
          )}
        </div>
      )}
      {folderActionNotice && (
        <div className="fixed bottom-6 right-6 z-[140] flex items-center gap-2 rounded-xl bg-emerald-600 text-white px-4 py-2.5 text-xs font-bold shadow-2xl animate-in slide-in-from-bottom duration-200">
          <span>{folderActionNotice}</span>
        </div>
      )}

      {/* Batch Rename Modal */}
      {showBatchRenameModal && (
        <div className="fixed inset-0 z-[150] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in">
          <div
            className={`w-full max-w-md rounded-2xl border p-6 shadow-2xl space-y-4 ${isLight ? 'bg-white border-gray-200 text-gray-900' : 'bg-[#121217] border-white/15 text-white'
              }`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Edit3 className="w-4 h-4 text-sky-400" />
                <h3 className="text-sm font-bold">Rename {selectedGenIds.length} Selected Images</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowBatchRenameModal(false)}
                className="text-zinc-400 hover:text-white p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-zinc-400">
              Enter a single title or name to apply simultaneously to all {selectedGenIds.length} selected images:
            </p>
            <input
              type="text"
              value={batchRenameText}
              onChange={(e) => setBatchRenameText(e.target.value)}
              placeholder="e.g. PixelJadu Pro Tracksuit Navy Blue"
              className={`w-full rounded-xl border px-3.5 py-2.5 text-xs font-medium focus:outline-none focus:border-[#e5373f] ${isLight ? 'border-gray-300 bg-gray-50 text-gray-900' : 'border-white/15 bg-black/50 text-white'
                }`}
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  void handleSaveBatchTitle();
                }
              }}
            />
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowBatchRenameModal(false)}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-zinc-400 hover:text-white transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!batchRenameText.trim() || isRenaming}
                onClick={() => void handleSaveBatchTitle()}
                className="px-5 py-2 rounded-xl text-xs font-bold uppercase tracking-wider bg-[#e5373f] hover:bg-[#d42d35] text-white disabled:opacity-50 transition shadow-md flex items-center gap-1.5 cursor-pointer"
              >
                {isRenaming ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                <span>{isRenaming ? 'Renaming…' : 'Apply Name to All'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Universal client-side image rotator: rotates any image URL, Data URL, or File by degrees (default 90 deg) and returns new dataUrl + File */
async function rotateImage(imageSource: string | File, degrees = 90): Promise<{ dataUrl: string; file: File }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const srcUrl = typeof imageSource === 'string' ? imageSource : URL.createObjectURL(imageSource);

    img.onload = () => {
      if (typeof imageSource !== 'string') URL.revokeObjectURL(srcUrl);
      const normDeg = ((degrees % 360) + 360) % 360;
      const rad = (normDeg * Math.PI) / 180;
      const isSwapped = normDeg === 90 || normDeg === 270;
      const origW = img.naturalWidth || img.width;
      const origH = img.naturalHeight || img.height;
      const w = isSwapped ? origH : origW;
      const h = isSwapped ? origW : origH;

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return reject(new Error('Canvas 2D context not available'));

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.translate(w / 2, h / 2);
      ctx.rotate(rad);
      ctx.drawImage(img, -origW / 2, -origH / 2);

      const dataUrl = canvas.toDataURL('image/jpeg', 0.95);
      canvas.toBlob((blob) => {
        const file = new File([blob || ''], `rotated-${Date.now()}.jpg`, { type: 'image/jpeg' });
        resolve({ dataUrl, file });
      }, 'image/jpeg', 0.95);
    };

    img.onerror = (err) => {
      if (typeof imageSource !== 'string') URL.revokeObjectURL(srcUrl);
      reject(err);
    };

    img.src = srcUrl;
  });
}

/* ----------------------------------------------------------------
   Custom Requests Tab Component (24-48h SLA & Admin Replies)
   ---------------------------------------------------------------- */
function CustomRequestsPanel({
  requests,
  loading,
  onRefresh,
  creditsLocked,
  customRequestsLocked: _customRequestsLocked,
  isLight = false,
  onUnreadCleared,
  initialTab = 'send',
  onUseAsset,
}: {
  requests: CustomRequest[];
  loading: boolean;
  onRefresh: () => void;
  creditsLocked?: boolean;
  customRequestsLocked?: boolean;
  isLight?: boolean;
  onUnreadCleared?: () => void;
  initialTab?: 'send' | 'receive';
  onUseAsset?: (url: string, role?: 'cloth' | 'model') => void;
}) {
  const [panelTab, setPanelTab] = useState<'send' | 'receive'>(initialTab);
  const [deliveries, setDeliveries] = useState<AdminDelivery[]>(() => {
    try {
      const cached = localStorage.getItem('cached_user_deliveries');
      return cached ? JSON.parse(cached) : [];
    } catch {
      return [];
    }
  });
  const [deliveriesLoading, setDeliveriesLoading] = useState(false);
  const [unreadDeliveriesCount, setUnreadDeliveriesCount] = useState(0);

  const [selectedMediaUrls, setSelectedMediaUrls] = useState<Array<{ url: string; name: string }>>([]);
  const [batchDownloading, setBatchDownloading] = useState(false);
  const [zoomScale, setZoomScale] = useState(1);
  const [zoomRotation, setZoomRotation] = useState(0);
  const [uploadProgressState, setUploadProgressState] = useState<{ current: number; total: number } | null>(null);
  const [savingToMySets, setSavingToMySets] = useState(false);
  const [saveToSetsNotice, setSaveToSetsNotice] = useState('');
  const [expandedDeliveryIds, setExpandedDeliveryIds] = useState<Set<string>>(new Set());

  const [brokenImageUrls, setBrokenImageUrls] = useState<Set<string>>(loadCleanedBrokenUrls);

  const markGlobalBrokenUrl = useCallback((url: string) => {
    setBrokenImageUrls((prev) => persistBrokenUrl(prev, url));
  }, []);

  const toggleDeliveryExpand = (id: string) => {
    setExpandedDeliveryIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const loadDeliveries = useCallback(async () => {
    setDeliveriesLoading(true);
    try {
      const res = await api.getUserDeliveries();
      setDeliveries(res.items || []);
      setUnreadDeliveriesCount(res.unreadCount || 0);
      try {
        localStorage.setItem('cached_user_deliveries', JSON.stringify(res.items || []));
      } catch { }
    } catch (e) {
      console.warn('Failed to load user deliveries:', e);
    } finally {
      setDeliveriesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDeliveries();
  }, [loadDeliveries]);

  const handleSelectReceiveTab = useCallback(async () => {
    setPanelTab('receive');
    try {
      await api.markUserDeliveriesRead();
      setUnreadDeliveriesCount(0);
      setDeliveries((prev) => prev.map((d) => ({ ...d, readByUser: true })));
      onUnreadCleared?.();
    } catch (e) {
      console.warn('Error marking deliveries read:', e);
    }
  }, [onUnreadCleared]);

  useEffect(() => {
    if (initialTab) {
      setPanelTab(initialTab);
      if (initialTab === 'receive') {
        void handleSelectReceiveTab();
      }
    }
  }, [initialTab, handleSelectReceiveTab]);

  const handleDeleteRequest = async (id: string) => {
    if (!window.confirm('Delete this custom request? It will be moved to the studio recycle bin.')) return;
    try {
      await api.deleteCustomRequest(id);
      onRefresh();
    } catch (err: any) {
      alert(err.message || 'Failed to delete custom request');
    }
  };

  const handleDeleteDelivery = async (id: string) => {
    if (!window.confirm('Remove this delivery from your dashboard? It will be moved to the studio recycle bin.')) return;
    try {
      await api.deleteUserDelivery(id);
      setDeliveries((prev) => prev.filter((d) => d.id !== id));
      void loadDeliveries();
    } catch (err: any) {
      alert(err.message || 'Failed to remove delivery');
    }
  };

  const [formOpen, setFormOpen] = useState(false);
  const [pendingClothes, setPendingClothes] = useState<Array<{ file: File; preview: string; name: string }>>([]);
  const [pendingModels, setPendingModels] = useState<Array<{ file: File; preview: string; name: string }>>([]);
  const [garmentColor, setGarmentColor] = useState('');
  const [requestType, setRequestType] = useState<'stills' | 'video' | 'both'>('stills');
  const [confirming, setConfirming] = useState<{ kind: 'cloth' | 'model'; file: File; preview: string } | null>(null);
  const [promptText, setPromptText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [showSuccessPopup, setShowSuccessPopup] = useState(false);
  const [lightboxImg, setLightboxImg] = useState<string | null>(null);

  const clothRef = useRef<HTMLInputElement>(null);
  const multiModelRef = useRef<HTMLInputElement>(null);

  function handleClothSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    e.target.value = '';
    files.forEach((file) => {
      const reader = new FileReader();
      reader.onload = () => {
        setPendingClothes((prev) => [
          ...prev,
          { file, preview: String(reader.result), name: file.name },
        ]);
      };
      reader.readAsDataURL(file);
    });
  }

  function handleModelSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    e.target.value = '';
    files.forEach((file) => {
      const reader = new FileReader();
      reader.onload = () => {
        setPendingModels((prev) => [
          ...prev,
          { file, preview: String(reader.result), name: file.name },
        ]);
      };
      reader.readAsDataURL(file);
    });
  }

  function confirmImage() {
    if (!confirming) return;
    if (confirming.kind === 'cloth') {
      setPendingClothes((prev) => [
        ...prev,
        { file: confirming.file, preview: confirming.preview, name: confirming.file.name },
      ]);
    } else {
      setPendingModels((prev) => [
        ...prev,
        { file: confirming.file, preview: confirming.preview, name: confirming.file.name },
      ]);
    }
    setConfirming(null);
  }

  function removeCloth(index: number) {
    setPendingClothes((prev) => prev.filter((_, i) => i !== index));
  }

  function removeModel(index: number) {
    setPendingModels((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleSubmitRequest() {
    if (creditsLocked) {
      setError('Your account credits are locked by an administrator. Custom order creation is disabled.');
      return;
    }
    if (pendingClothes.length === 0 && pendingModels.length === 0 && !promptText.trim()) {
      setError('Please provide at least a garment image, at least one model pose, or design instructions.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const allItems = [
        ...pendingClothes.map((c) => ({ file: c.file, kind: 'cloth' as const })),
        ...pendingModels.map((m) => ({ file: m.file, kind: 'model' as const })),
      ];
      const totalFiles = allItems.length;
      let completedCount = 0;
      setUploadProgressState({ current: 0, total: totalFiles });

      const uploadSingle = async (item: { file: File; kind: 'cloth' | 'model' }) => {
        const compressed = await compressImageForUpload(item.file);
        const upRes = await api.upload(compressed.dataUrl, item.kind, compressed.name);
        completedCount++;
        setUploadProgressState({ current: completedCount, total: totalFiles });
        return upRes.url || compressed.dataUrl;
      };

      // Concurrency pool of 3
      const results: string[] = [];
      let workerIdx = 0;
      const workers = Array(Math.min(3, allItems.length || 1)).fill(0).map(async () => {
        while (workerIdx < allItems.length) {
          const i = workerIdx++;
          results[i] = await uploadSingle(allItems[i]);
        }
      });
      await Promise.all(workers);

      const clothImages = results.slice(0, pendingClothes.length);
      const modelImages = results.slice(pendingClothes.length);

      await api.createCustomRequest({
        cloth: clothImages[0] || undefined,
        clothName: pendingClothes[0]?.name || undefined,
        clothImages: clothImages.length > 0 ? clothImages : undefined,
        model: modelImages[0] || undefined,
        modelName: pendingModels[0]?.name || undefined,
        modelImages: modelImages.length > 0 ? modelImages : undefined,
        color: garmentColor.trim() || undefined,
        requestType,
        prompt: promptText.trim(),
      });

      setPendingClothes([]);
      setPendingModels([]);
      setGarmentColor('');
      setRequestType('stills');
      setPromptText('');
      setFormOpen(false);
      setShowSuccessPopup(true);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Submission failed');
    } finally {
      setSubmitting(false);
      setUploadProgressState(null);
    }
  }

  return (
    <div className="mx-auto max-w-6xl px-5 py-8 sm:px-8">
      {lightboxImg && (
        <div
          className="fixed inset-0 z-[150] flex flex-col items-center justify-center bg-black/95 p-3 sm:p-6 backdrop-blur-md"
          onClick={() => {
            setLightboxImg(null);
            setZoomScale(1);
            setZoomRotation(0);
          }}
        >
          {/* Top Control Bar */}
          <div
            className="flex items-center justify-between w-full max-w-4xl px-4 py-2.5 mb-2 rounded-2xl bg-black/75 border border-white/10 text-white z-10"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2">
              <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-[#e5373f] text-white">
                Studio HD 1807 × 3000
              </span>
              <span className="text-xs opacity-60 font-mono">
                {Math.round(zoomScale * 100)}%
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setZoomScale((s) => Math.min(4, Number((s + 0.25).toFixed(2))))}
                className="p-1.5 rounded-lg border border-white/10 hover:bg-white/10 transition cursor-pointer"
                title="Zoom In"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setZoomScale((s) => Math.max(0.5, Number((s - 0.25).toFixed(2))))}
                className="p-1.5 rounded-lg border border-white/10 hover:bg-white/10 transition cursor-pointer"
                title="Zoom Out"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setZoomRotation((r) => (r + 90) % 360)}
                className="p-1.5 rounded-lg border border-white/10 hover:bg-white/10 transition cursor-pointer"
                title="Rotate 90° Clockwise"
              >
                <RotateCw className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setZoomScale(1);
                  setZoomRotation(0);
                }}
                className="px-2 py-1 text-[11px] rounded-lg border border-white/10 hover:bg-white/10 transition cursor-pointer"
                title="Reset Zoom"
              >
                Reset
              </button>
              <button
                type="button"
                onClick={() => {
                  setLightboxImg(null);
                  setZoomScale(1);
                  setZoomRotation(0);
                }}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 transition cursor-pointer ml-2"
                title="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Central Image Canvas with Sharp Rendering */}
          <div
            className="relative flex-1 flex items-center justify-center overflow-hidden w-full max-w-4xl"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={lightboxImg}
              alt="Preview"
              style={{
                transform: `scale(${zoomScale}) rotate(${zoomRotation}deg)`,
                transformOrigin: 'center center',
                transition: 'transform 0.15s ease-out',
                imageRendering: 'auto',
                maxHeight: '75vh',
                maxWidth: '85vw',
                objectFit: 'contain',
              }}
              className="rounded-2xl shadow-2xl select-none"
            />
          </div>

          {/* Bottom Action Footer */}
          <div
            className="flex items-center justify-center gap-3 w-full max-w-4xl px-4 py-3 mt-2 rounded-2xl bg-black/75 border border-white/10 text-white z-10 flex-wrap"
            onClick={(e) => e.stopPropagation()}
          >
            {onUseAsset && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    onUseAsset(lightboxImg, 'cloth');
                    setLightboxImg(null);
                  }}
                  className="px-4 py-2 rounded-xl bg-[#e5373f] hover:bg-[#d42d35] text-white text-xs font-bold flex items-center gap-1.5 transition shadow cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Use in Try-On / Generate</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onUseAsset(lightboxImg, 'model');
                    setLightboxImg(null);
                  }}
                  className="px-4 py-2 rounded-xl border border-white/20 hover:bg-white/10 text-white text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Use as Model Pose</span>
                </button>
              </>
            )}

            <button
              type="button"
              disabled={savingToMySets}
              onClick={async () => {
                setSavingToMySets(true);
                try {
                  await api.saveUserGeneration({
                    type: 'image',
                    url: lightboxImg,
                    prompt: 'Saved from Delivery',
                    resolution: '2k',
                    isManualUpload: true,
                  });
                  setSaveToSetsNotice('✓ Saved to My Sets!');
                  setTimeout(() => setSaveToSetsNotice(''), 3000);
                } catch (err: any) {
                  alert(err.message || 'Failed to save to My Sets');
                } finally {
                  setSavingToMySets(false);
                }
              }}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 transition shadow cursor-pointer"
            >
              <Bookmark className="w-3.5 h-3.5" />
              <span>{savingToMySets ? 'Saving…' : saveToSetsNotice || 'Save to My Sets'}</span>
            </button>

            <button
              type="button"
              onClick={() => void downloadDirectFile(lightboxImg, 'shivnaresh-1807x3000.png')}
              className="px-4 py-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download Ultra-HD (1807 × 3000)</span>
            </button>
          </div>
        </div>
      )}

      {showSuccessPopup && <RequestSubmittedPopup onClose={() => setShowSuccessPopup(false)} />}
      {confirming && (
        <ImageConfirmPopup
          preview={confirming.preview}
          kind={confirming.kind}
          onConfirm={confirmImage}
          onCancel={() => setConfirming(null)}
        />
      )}

      {/* Header */}
      <div className={`flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b pb-6 ${isLight ? 'border-gray-200' : 'border-white/10'}`}>
        <div>
          <div className="flex items-center gap-2">
            <h1 className={`text-2xl font-bold tracking-tight ${isLight ? 'text-[#f5f0e7]' : 'text-white'}`}>Bespoke Custom Requests & Deliveries</h1>
            <span className="rounded-full bg-[#e5373f]/20 border border-[#e5373f]/40 px-2.5 py-0.5 text-[9px] font-bold text-[#e5373f] uppercase tracking-wider">
              24–48h Delivery Guarantee
            </span>
          </div>
          <p className={`mt-1 text-xs ${isLight ? 'text-[#D5CFC4]' : 'text-white/50'}`}>
            Submit custom garments & poses to studio designers, and receive high-res photos, videos, and production folders.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => {
              onRefresh();
              void loadDeliveries();
            }}
            className={`rounded-full border px-4 py-2 text-xs font-semibold transition cursor-pointer ${isLight ? 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50' : 'border-white/15 text-white/60 hover:text-white'
              }`}
          >
            Refresh
          </button>
          {panelTab === 'send' && (
            <button
              type="button"
              onClick={() => setFormOpen(!formOpen)}
              className="rounded-full bg-[#e5373f] px-5 py-2.5 text-xs font-bold uppercase tracking-wider text-white hover:bg-[#d42d35] transition-colors cursor-pointer"
            >
              {formOpen ? 'Cancel' : '+ New Custom Request'}
            </button>
          )}
        </div>
      </div>

      {/* 2 Working Tabs: Send & Receive */}
      <div className="flex items-center gap-3 mt-6 border-b pb-4 border-white/10">
        <button
          type="button"
          onClick={() => setPanelTab('send')}
          className={`flex items-center gap-2 rounded-full px-5 py-2 text-xs font-bold uppercase tracking-wider transition cursor-pointer ${panelTab === 'send'
            ? isLight
              ? 'bg-gray-900 text-white shadow-sm'
              : 'bg-white text-gray-900 shadow-sm'
            : isLight
              ? 'bg-gray-200 text-gray-700 hover:bg-gray-300'
              : 'bg-white/5 text-white/60 hover:bg-white/10 hover:text-white'
            }`}
        >
          <Send className="w-3.5 h-3.5" />
          <span>Send Request</span>
          <span className="text-[10px] opacity-75">({requests.length})</span>
        </button>

        <button
          type="button"
          onClick={handleSelectReceiveTab}
          className={`relative flex items-center gap-2 rounded-full px-5 py-2 text-xs font-bold uppercase tracking-wider transition cursor-pointer ${panelTab === 'receive'
            ? isLight
              ? 'bg-gray-900 text-white shadow-sm'
              : 'bg-white text-gray-900 shadow-sm'
            : isLight
              ? 'bg-gray-200 text-gray-700 hover:bg-gray-300'
              : 'bg-white/5 text-white/60 hover:bg-white/10 hover:text-white'
            }`}
        >
          <Inbox className="w-3.5 h-3.5" />
          <span>Receive Deliveries</span>
          {unreadDeliveriesCount > 0 ? (
            <span className="rounded-full bg-[#e5373f] px-2 py-0.5 text-[10px] font-bold text-white">
              {unreadDeliveriesCount} New
            </span>
          ) : deliveries.length > 0 ? (
            <span className="text-[10px] opacity-75">({deliveries.length})</span>
          ) : null}
        </button>
      </div>

      {panelTab === 'send' ? (
        <>
          {/* Prominent Photoshoot Quota & Upload Allowance Info Card */}
          <div className={`mt-5 p-4 rounded-2xl border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 ${isLight ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950 shadow-sm' : 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200'
            }`}>
            <div className="flex items-center gap-3">
              <span className="w-10 h-10 rounded-2xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
                <Camera className="w-5 h-5" />
              </span>
              <div>
                <p className="text-xs font-bold uppercase tracking-wider flex items-center gap-2">
                  <span>Photoshoot Quota &amp; Upload Allowance</span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] bg-emerald-500/20 font-mono text-emerald-300">
                    Unlimited Photos Allowed
                  </span>
                </p>
                <p className="text-xs mt-0.5 opacity-80">
                  You can upload any number of garment photos per request. Atelier master tailors stitch and render high-resolution 1807×3000 multi-angle photoshoot sets.
                </p>
              </div>
            </div>
            {!formOpen && (
              <button
                type="button"
                onClick={() => setFormOpen(true)}
                className="px-4 py-2 rounded-xl bg-[#e5373f] hover:bg-[#d42d35] text-white text-xs font-bold tracking-wider uppercase transition shadow cursor-pointer shrink-0"
              >
                + Create Request
              </button>
            )}
          </div>

          {/* Submission Form */}
          {formOpen && (
            <div className={`mt-6 rounded-2xl border p-7 shadow-lg ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-white/15 bg-white/[0.03]'
              }`}>
              <div className="flex items-center justify-between">
                <h3 className={`text-sm font-semibold ${isLight ? 'text-slate-900' : 'text-white'}`}>Submit design request to studio tailors</h3>
                <span className="rounded-full bg-emerald-500/20 border border-emerald-500/40 px-3 py-1 text-[10px] font-semibold text-emerald-800">
                  Ultra Plan: Included with membership
                </span>
              </div>
              <p className={`text-xs mt-1 ${isLight ? 'text-slate-800' : 'text-white/50'}`}>
                Our team will craft your bespoke model renders and return them directly to this dashboard within 24–48 hours.
              </p>

              {/* Request Type Selector */}
              <div className="mt-5">
                <p className={`text-[11px] font-medium uppercase tracking-wider mb-2 ${isLight ? 'text-slate-900' : 'text-white/40'}`}>Delivery Output Type</p>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'stills', label: '2K Stills (up to 5 poses)', sub: 'High-res multi-angle renders' },
                    { id: 'video', label: '1080p Video (5–10s)', sub: 'Cinematic runway motion video' },
                    { id: 'both', label: 'Complete Suite (Stills + Video)', sub: 'Full catalog production pack' },
                  ].map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setRequestType(t.id as 'stills' | 'video' | 'both')}
                      className={`rounded-2xl border p-3 text-left transition-all ${requestType === t.id
                        ? 'border-[#e5373f] bg-[#e5373f]/15 ring-1 ring-[#e5373f]'
                        : isLight
                          ? 'border-gray-300 bg-gray-50/70 hover:bg-gray-100 hover:border-gray-400'
                          : 'border-white/10 bg-black/40 hover:border-white/20'
                        }`}
                    >
                      <p className={`text-xs font-bold ${isLight ? 'text-slate-900' : 'text-white'}`}>{t.label}</p>
                      <p className={`text-[10px] mt-0.5 ${isLight ? 'text-slate-700' : 'text-white/40'}`}>{t.sub}</p>
                    </button>
                  ))}
                </div>
              </div>

              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                {/* Garment Upload & Color */}
                <div className="space-y-3">
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <p className={`text-[11px] font-bold uppercase tracking-wider ${isLight ? 'text-slate-900' : 'text-white/40'}`}>
                        Garment Assets ({pendingClothes.length} Uploaded)
                      </p>
                      <button
                        type="button"
                        onClick={() => clothRef.current?.click()}
                        className="text-[11px] font-bold text-[#e5373f] hover:underline"
                      >
                        + Add Garment {pendingClothes.length + 1}
                      </button>
                    </div>
                    <input
                      ref={clothRef}
                      type="file"
                      multiple
                      accept="image/*,.png,.jpg,.jpeg,.webp"
                      className="hidden"
                      onClick={(e) => { (e.target as HTMLInputElement).value = ''; }}
                      onChange={handleClothSelected}
                    />
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {pendingClothes.map((c, idx) => (
                        <div key={idx} className={`group relative aspect-[3/4] overflow-hidden rounded-xl border ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/20 bg-black/60'
                          }`}>
                          <img src={c.preview} alt={`Garment ${idx + 1}`} className="h-full w-full object-cover" />
                          <span className="absolute top-1 left-1 rounded bg-black/75 px-1.5 py-0.5 text-[9px] font-bold text-white">
                            Garment {idx + 1}
                          </span>
                          <div className="absolute top-1 right-1 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                            <button
                              type="button"
                              onClick={async (e) => {
                                e.stopPropagation();
                                const rot = await rotateImage(c.file, 90);
                                setPendingClothes((prev) =>
                                  prev.map((item, i) => (i === idx ? { ...item, file: rot.file, preview: rot.dataUrl } : item))
                                );
                              }}
                              className="rounded-full bg-black/80 p-1 text-white hover:bg-black transition-colors"
                              title="Rotate 90° clockwise"
                            >
                              <RotateCw className="h-2.5 w-2.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeCloth(idx)}
                              className="rounded-full bg-red-600/90 p-1 text-white hover:bg-red-700 transition-colors"
                              title="Remove garment"
                            >
                              <X className="h-2.5 w-2.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                      <button
                        type="button"
                        onClick={() => clothRef.current?.click()}
                        className={`flex aspect-[3/4] flex-col items-center justify-center rounded-xl border border-dashed p-2 text-center transition-colors ${isLight
                          ? 'border-gray-300 bg-gray-50 hover:bg-gray-100 hover:border-gray-400'
                          : 'border-white/20 bg-black/30 hover:border-white/40 hover:bg-black/50'
                          }`}
                      >
                        <span className={`text-xl mb-1 ${isLight ? 'text-slate-800' : 'text-white/40'}`}>+</span>
                        <span className={`text-[10px] font-semibold ${isLight ? 'text-slate-900' : 'text-white/70'}`}>
                          {pendingClothes.length === 0 ? 'Upload Garments' : `Add Garment ${pendingClothes.length + 1}`}
                        </span>
                        <span className={`text-[9px] ${isLight ? 'text-slate-700' : 'text-white/30'}`}>Select 3-4 or any number</span>
                      </button>
                    </div>
                  </div>

                  {/* Fabric Color Input */}
                  <div className={`rounded-2xl border p-3 ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/10 bg-black/40'}`}>
                    <div className="flex items-center justify-between">
                      <span className={`text-[10px] font-medium uppercase tracking-wider ${isLight ? 'text-slate-900' : 'text-white/60'}`}>
                        Fabric Color / Dye Code
                      </span>
                      {garmentColor && (
                        <button type="button" onClick={() => setGarmentColor('')} className="text-[10px] text-red-500 font-bold hover:underline">
                          Clear
                        </button>
                      )}
                    </div>
                    <div className="mt-2 flex items-center gap-2">
                      <input
                        type="color"
                        value={garmentColor.startsWith('#') && garmentColor.length === 7 ? garmentColor : '#e5373f'}
                        onChange={(e) => setGarmentColor(e.target.value)}
                        className="h-7 w-7 cursor-pointer rounded-lg border-0 bg-transparent p-0"
                      />
                      <input
                        type="text"
                        value={garmentColor}
                        onChange={(e) => setGarmentColor(e.target.value)}
                        placeholder="e.g. #E5373F or Crimson Red, Deep Navy..."
                        className={`flex-1 rounded-lg border px-2.5 py-1 text-xs focus:outline-none ${isLight
                          ? 'border-gray-300 bg-white text-gray-900 placeholder:text-gray-400 focus:border-[#e5373f]'
                          : 'border-white/10 bg-black/50 text-white placeholder:text-white/30'
                          }`}
                      />
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1">
                      {['#E5373F', '#0A192F', '#111111', '#FFFFFF', '#1D4ED8', '#84CC16', '#EAB308'].map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => setGarmentColor(c)}
                          className="h-5 w-5 rounded-full border border-black/20 hover:ring-2 hover:ring-offset-1 hover:ring-slate-400 transition-all"
                          style={{ backgroundColor: c }}
                          title={c}
                        />
                      ))}
                    </div>
                  </div>
                </div>

                {/* Target Photoshoot (1 Photoshoot = 5 Poses) */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <p className={`text-[11px] font-bold uppercase tracking-wider ${isLight ? 'text-slate-900' : 'text-white/40'}`}>
                      Photoshoot Poses ({pendingModels.length} Uploaded · 1 Photoshoot = 5 Poses)
                    </p>
                    <button
                      type="button"
                      onClick={() => multiModelRef.current?.click()}
                      className="text-[11px] font-bold text-[#e5373f] hover:underline"
                    >
                      + Add Pose {pendingModels.length + 1}
                    </button>
                  </div>
                  <input
                    ref={multiModelRef}
                    type="file"
                    multiple
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={handleModelSelected}
                  />

                  <div className="grid grid-cols-3 gap-2">
                    {pendingModels.map((m, idx) => (
                      <div key={idx} className={`group relative aspect-[3/4] overflow-hidden rounded-xl border ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/20 bg-black/60'
                        }`}>
                        <img src={m.preview} alt={`Pose ${idx + 1}`} className="h-full w-full object-cover" />
                        <span className="absolute top-1 left-1 rounded bg-black/75 px-1.5 py-0.5 text-[9px] font-bold text-white">
                          Pose {idx + 1}
                        </span>
                        <div className="absolute top-1 right-1 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                          <button
                            type="button"
                            onClick={async (e) => {
                              e.stopPropagation();
                              const rot = await rotateImage(m.file, 90);
                              setPendingModels((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, file: rot.file, preview: rot.dataUrl } : item))
                              );
                            }}
                            className="rounded-full bg-black/80 p-1 text-white hover:bg-black transition-colors"
                            title="Rotate 90° clockwise"
                          >
                            <RotateCw className="h-2.5 w-2.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeModel(idx)}
                            className="rounded-full bg-red-600/90 p-1 text-white hover:bg-red-700 transition-colors"
                            title="Remove pose"
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        </div>
                      </div>
                    ))}

                    <button
                      type="button"
                      onClick={() => multiModelRef.current?.click()}
                      className={`flex aspect-[3/4] flex-col items-center justify-center rounded-xl border border-dashed p-2 text-center transition-colors ${isLight
                        ? 'border-gray-300 bg-gray-50 hover:bg-gray-100 hover:border-gray-400'
                        : 'border-white/20 bg-black/30 hover:border-white/40 hover:bg-black/50'
                        }`}
                    >
                      <span className={`text-xl mb-1 ${isLight ? 'text-slate-800' : 'text-white/40'}`}>+</span>
                      <span className={`text-[10px] font-semibold ${isLight ? 'text-slate-900' : 'text-white/70'}`}>Add Pose {pendingModels.length + 1}</span>
                      <span className={`text-[9px] ${isLight ? 'text-slate-700' : 'text-white/30'}`}>Upload any angle</span>
                    </button>
                  </div>
                  <p className={`mt-2 text-[10px] ${isLight ? 'text-slate-700' : 'text-white/40'}`}>
                    Upload any number of model images (front, 3/4 angle, profile side, back view, action shots).
                  </p>
                </div>
              </div>

              <div className="mt-5">
                <label className={`text-[11px] font-bold uppercase tracking-wider ${isLight ? 'text-slate-900' : 'text-white/40'}`}>
                  Detailed Tailoring Notes & Instructions
                </label>
                <textarea
                  value={promptText}
                  onChange={(e) => setPromptText(e.target.value)}
                  rows={3}
                  placeholder="e.g. Ensure the athletic logo sits precisely 2 inches below the collar. We need athletic poses with dynamic running motion. Keep jersey color exact."
                  className={`mt-2 w-full rounded-2xl border p-3.5 text-xs focus:outline-none ${isLight
                    ? 'border-gray-300 bg-white text-gray-900 placeholder:text-gray-400 focus:border-[#e5373f]'
                    : 'border-white/10 bg-black/50 text-white placeholder:text-white/25 focus:border-white/40'
                    }`}
                />
              </div>

              {uploadProgressState && (
                <div className="mt-4 p-3 rounded-2xl bg-white/5 border border-white/10 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-emerald-400">Uploading photos simultaneously…</span>
                    <span className="font-bold text-white">
                      {Math.round((uploadProgressState.current / (uploadProgressState.total || 1)) * 100)}%
                    </span>
                  </div>
                  <div className="w-full bg-white/10 rounded-full h-1.5 overflow-hidden">
                    <div
                      className="bg-[#e5373f] h-full transition-all duration-300"
                      style={{ width: `${Math.round((uploadProgressState.current / (uploadProgressState.total || 1)) * 100)}%` }}
                    />
                  </div>
                  <p className="text-[10px] opacity-60">Uploaded {uploadProgressState.current} of {uploadProgressState.total} photos</p>
                </div>
              )}

              {error && <p className="mt-3 text-xs text-red-400">{error}</p>}

              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="rounded-full px-5 py-2 text-xs text-white/50 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleSubmitRequest()}
                  disabled={submitting}
                  className="rounded-full bg-[#e5373f] px-7 py-2.5 text-xs font-bold uppercase tracking-wider text-white hover:bg-[#d42d35] disabled:opacity-50"
                >
                  {submitting ? 'Submitting to Studio…' : 'Submit for 24–48h Delivery'}
                </button>
              </div>
            </div>
          )}

          {/* Requests History List */}
          {loading ? (
            <div className={`py-20 text-center text-sm ${isLight ? 'text-slate-800' : 'text-white/40'}`}>Loading custom orders…</div>
          ) : requests.length === 0 ? (
            <div className={`mt-12 rounded-2xl border p-12 text-center ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-white/10 bg-white/[0.01]'
              }`}>
              <p className={`text-sm ${isLight ? 'text-slate-900 font-medium' : 'text-white/40'}`}>No custom studio orders yet. Click "+ New Custom Request"above.</p>
            </div>
          ) : (
            <div className="mt-8 space-y-6">
              {requests.map((req) => (
                <div
                  key={req.id}
                  className={`rounded-2xl border p-6 shadow-md ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-white/10 bg-white/[0.02]'
                    }`}
                >
                  {/* Status Header */}
                  <div className={`flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 border-b pb-4 ${isLight ? 'border-[#C9A468]/35' : 'border-white/5'
                    }`}>
                    <div className="flex items-center gap-3">
                      <span
                        className={`rounded-full px-3 py-1 text-[10px] font-semibold uppercase tracking-wider ${req.status === 'delivered'
                          ? isLight ? 'bg-emerald-100 text-emerald-950 border border-emerald-300' : 'bg-emerald-950 text-emerald-300 border border-emerald-800/40'
                          : req.status === 'in_progress'
                            ? isLight ? 'bg-blue-100 text-blue-950 border border-blue-300' : 'bg-blue-950 text-blue-300 border border-blue-800/40'
                            : isLight ? 'bg-amber-100 text-amber-950 border border-amber-300' : 'bg-amber-950 text-amber-300 border border-amber-800/40'
                          }`}
                      >
                        {req.status === 'delivered'
                          ? 'Delivered'
                          : req.status === 'in_progress'
                            ? 'In progress'
                            : 'Queued'}
                      </span>
                      <span className={`text-xs ${isLight ? 'text-slate-800' : 'text-white/40'}`}>
                        Ordered {new Date(req.createdAt).toLocaleDateString()}
                      </span>
                      {req.requestType && (
                        <span className={`rounded-full px-2.5 py-0.5 text-[10px] uppercase font-semibold ${isLight ? 'bg-[#2E473C] border border-[#C9A468]/35 text-slate-900' : 'bg-white/5 border border-white/10 text-white/70'
                          }`}>
                          {req.requestType === 'both' ? 'Stills + Video' : req.requestType === 'video' ? 'Video' : '2K Stills'}
                        </span>
                      )}
                      {req.color && (
                        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-mono ${isLight ? 'bg-[#2E473C] border border-[#C9A468]/35 text-slate-900' : 'bg-white/5 border border-white/10 text-white/70'
                          }`}>
                          <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: req.color }} />
                          {req.color}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className={isLight ? 'text-slate-800' : 'text-white/40'}>24–48h SLA:</span>
                      {req.status === 'delivered' ? (
                        <span className="font-semibold text-emerald-600">Delivered Successfully</span>
                      ) : (
                        <LiveCountdownTimer createdAt={req.createdAt} deadlineHours={req.deadlineHours || 48} />
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDeleteRequest(req.id)}
                        className="ml-2 rounded-full border border-red-500/30 bg-red-500/10 px-2.5 py-1 text-[10px] font-semibold text-red-500 hover:bg-red-500 hover:text-white transition flex items-center gap-1 cursor-pointer"
                        title="Delete request (moves to recycle bin)"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>

                  {/* Sent Assets & Instructions */}
                  <div className="mt-5 grid gap-6 md:grid-cols-2">
                    <div>
                      <p className={`text-[10px] font-bold uppercase tracking-wider mb-2 ${isLight ? 'text-slate-900' : 'text-white/40'}`}>What You Sent</p>
                      <div className="flex flex-wrap gap-2.5">
                        {req.clothUrl && (
                          <div
                            className={`overflow-hidden rounded-xl border w-24 cursor-pointer transition ${isLight ? 'border-gray-200 bg-gray-50 hover:border-gray-400' : 'border-white/10 bg-white/5 hover:border-white/30'
                              }`}
                            onClick={() => setLightboxImg(req.clothUrl || null)}
                          >
                            <img src={req.clothUrl} alt="Cloth" className="aspect-[3/4] w-full object-cover" />
                            <p className={`text-[9px] text-center py-0.5 truncate ${isLight ? 'text-slate-800' : 'text-white/40'}`}>{req.clothName || 'Garment'}</p>
                          </div>
                        )}
                        {/* Multi-pose models strip */}
                        {req.modelImages && req.modelImages.length > 0 ? (
                          req.modelImages.map((mUrl, mIdx) => (
                            <div
                              key={mIdx}
                              className={`overflow-hidden rounded-xl border w-20 cursor-pointer transition ${isLight ? 'border-gray-200 bg-gray-50 hover:border-gray-400' : 'border-white/10 bg-white/5 hover:border-white/30'
                                }`}
                              onClick={() => setLightboxImg(mUrl)}
                            >
                              <img src={mUrl} alt={`Pose ${mIdx + 1}`} className="aspect-[3/4] w-full object-cover" />
                              <p className={`text-[9px] text-center py-0.5 ${isLight ? 'text-slate-800' : 'text-white/40'}`}>Pose {mIdx + 1}</p>
                            </div>
                          ))
                        ) : req.modelUrl ? (
                          <div
                            className={`overflow-hidden rounded-xl border w-24 cursor-pointer transition ${isLight ? 'border-gray-200 bg-gray-50 hover:border-gray-400' : 'border-white/10 bg-white/5 hover:border-white/30'
                              }`}
                            onClick={() => setLightboxImg(req.modelUrl || null)}
                          >
                            <img src={req.modelUrl} alt="Model" className="aspect-[3/4] w-full object-cover" />
                            <p className={`text-[9px] text-center py-0.5 truncate ${isLight ? 'text-slate-800' : 'text-white/40'}`}>{req.modelName || 'Model'}</p>
                          </div>
                        ) : null}
                      </div>
                      {req.prompt && (
                        <div onCopy={handlePlainTextCopy} className={`mt-3 rounded-2xl border p-3 text-xs italic ${isLight ? 'border-gray-200 bg-gray-50 text-gray-900' : 'border-white/5 bg-black/40 text-white/70'
                          }`}>
                          "{req.prompt}"
                        </div>
                      )}
                    </div>

                    {/* Admin Delivery & Reply */}
                    <div className={`rounded-2xl border p-5 ${isLight ? 'border-gray-200 bg-gray-50 text-gray-900' : 'border-white/10 bg-black/40'
                      }`}>
                      <p className={`text-[10px] font-bold uppercase tracking-wider mb-2 ${isLight ? 'text-slate-900' : 'text-white/40'}`}>
                        Studio Delivery & Admin Response
                      </p>

                      {req.status === 'delivered' && req.deliveredImageUrl ? (
                        <div className="space-y-3">
                          <div className="overflow-hidden rounded-2xl border border-emerald-500/30">
                            <img
                              src={req.deliveredImageUrl}
                              alt="Delivered render"
                              className="max-h-56 w-full object-contain bg-black/60 cursor-pointer"
                              onClick={() => setLightboxImg(req.deliveredImageUrl || null)}
                            />
                          </div>
                          {req.adminReply && (
                            <p className={`text-xs leading-relaxed rounded-xl p-2.5 ${isLight ? 'bg-white/60 text-slate-900' : 'bg-white/5 text-white/80'
                              }`}>
                              <strong className="text-emerald-500 font-bold">Admin Note:</strong> {req.adminReply}
                            </p>
                          )}
                          <div className="flex flex-wrap gap-2">
                            <a
                              href={req.deliveredImageUrl}
                              download={`shivnaresh-custom-${req.id}.png`}
                              className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-5 py-2 text-xs font-semibold uppercase tracking-wider text-white hover:bg-emerald-500 transition-colors"
                            >
                              Download high-res render
                            </a>
                            <button
                              type="button"
                              onClick={() => safeOpenMediaInNewTab(req.deliveredImageUrl || '', `Bespoke Custom Request #${req.id} Render`)}
                              className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-2 text-xs font-semibold transition-colors cursor-pointer ${isLight ? 'border-[#C9A468]/35 bg-[#C9A468] text-[#1A1408] hover:bg-[#6b997e]' : 'border-white/20 text-white hover:bg-white/10'
                                }`}
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                              <span>Open in new tab</span>
                            </button>
                          </div>
                        </div>
                      ) : req.adminReply ? (
                        <div className="space-y-2">
                          <p className={`text-xs leading-relaxed rounded-xl border p-3 ${isLight ? 'bg-blue-100 border-blue-300 text-blue-950' : 'bg-blue-950/40 border-blue-900/40 text-blue-200'
                            }`}>
                            <strong className={isLight ? 'text-blue-800' : 'text-blue-400'}>Master Tailor Update:</strong> {req.adminReply}
                          </p>
                          <p className={`text-[11px] ${isLight ? 'text-slate-800' : 'text-white/40'}`}>Render generation in progress within SLA countdown.</p>
                        </div>
                      ) : (
                        <div className="py-8 text-center">
                          <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-emerald-500 border-t-transparent mb-2" />
                          <p className={`text-xs ${isLight ? 'text-slate-800' : 'text-white/50'}`}>Master designers are processing this order.</p>
                          <p className="text-[10px] text-white/30 mt-1">Delivery guaranteed within the countdown window.</p>
                        </div>
                      )}

                      {/* Attached File Download (Any file format: ZIP, PDF, Video, Image, etc.) */}
                      {req.deliveredFileName && (
                        <div className="mt-3 rounded-xl border border-blue-500/30 bg-blue-500/10 p-2.5 text-xs flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 truncate">
                            <Paperclip className="h-3.5 w-3.5 text-blue-400" />
                            <span className="font-semibold text-blue-300 truncate">{req.deliveredFileName}</span>
                          </div>
                          {req.deliveredFileUrl && (
                            <a
                              href={req.deliveredFileUrl}
                              download={req.deliveredFileName}
                              target="_blank"
                              rel="noreferrer"
                              className="rounded-lg bg-blue-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-blue-500 transition-colors"
                            >
                              Download attachment
                            </a>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        /* ============= RECEIVE DELIVERIES VIEW ============= */
        <div className="mt-6 space-y-6">
          {/* 24-Hour Review Window Notice & Disclaimer */}
          <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 flex items-start gap-3 text-xs shadow-sm">
            <ShieldCheck className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-bold text-amber-500 text-xs">
                Client Verification &amp; Responsibility Notice (24-Hour Review Window)
              </p>
              <p className="text-[11px] opacity-80 leading-relaxed">
                All files, photos, videos, and zip files sent by Admin must be checked and approved by the user before use or printing. Shiv-Naresh is not responsible for any printing, fabric, or business loss if the user uses the files without checking. Any correction must be reported within 24 hours of delivery.
              </p>
            </div>
          </div>

          {/* Batch Selection Action Bar */}
          {selectedMediaUrls.length > 0 && (
            <div className="rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-3.5 flex items-center justify-between gap-3 text-xs shadow-md animate-in fade-in">
              <div className="flex items-center gap-2">
                <span className="font-bold text-emerald-400">
                  {selectedMediaUrls.length} {selectedMediaUrls.length === 1 ? 'file' : 'files'} selected
                </span>
                <span className="opacity-50">&middot;</span>
                <span className="text-[11px] opacity-75">Click below to bundle into a single ZIP</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={batchDownloading}
                  onClick={async () => {
                    setBatchDownloading(true);
                    try {
                      const JSZip = (await import('jszip')).default;
                      const zip = new JSZip();
                      for (let i = 0; i < selectedMediaUrls.length; i++) {
                        const it = selectedMediaUrls[i];
                        try {
                          const resp = await fetch(it.url);
                          if (resp.ok) {
                            const blob = await resp.blob();
                            zip.file(it.name || `received-photo-${i + 1}.png`, blob);
                          }
                        } catch { }
                      }
                      const zipBlob = await zip.generateAsync({ type: 'blob' });
                      const blobUrl = URL.createObjectURL(zipBlob);
                      const link = document.createElement('a');
                      link.href = blobUrl;
                      link.download = `shivnaresh-deliveries-${Date.now()}.zip`;
                      document.body.appendChild(link);
                      link.click();
                      document.body.removeChild(link);
                      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
                    } catch (err) {
                      console.error('Batch ZIP creation failed:', err);
                    } finally {
                      setBatchDownloading(false);
                    }
                  }}
                  className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center gap-1.5 transition shadow cursor-pointer text-xs"
                >
                  <FileArchive className="w-3.5 h-3.5" />
                  <span>{batchDownloading ? 'Bundling ZIP…' : 'Download All as ZIP'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedMediaUrls([])}
                  className="px-3 py-1.5 rounded-xl border border-white/20 hover:bg-white/10 text-white text-xs transition cursor-pointer"
                >
                  Clear
                </button>
              </div>
            </div>
          )}

          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div>
              <h2 className={`text-base font-bold ${isLight ? 'text-gray-900' : 'text-white'}`}>
                Studio Deliveries & Dispatched Assets
              </h2>
              <p className={`text-xs ${isLight ? 'text-gray-600' : 'text-slate-400'}`}>
                Photos, high-definition videos, folders, ZIP archives, and custom assets sent directly to you by the studio director.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadDeliveries()}
              className={`rounded-full border px-4 py-1.5 text-xs font-semibold transition cursor-pointer ${isLight ? 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50' : 'border-white/15 text-white/60 hover:text-white'
                }`}
            >
              Refresh Deliveries
            </button>
          </div>

          {deliveriesLoading && deliveries.length === 0 ? (
            <div className={`py-20 text-center text-sm ${isLight ? 'text-slate-800' : 'text-white/40'}`}>
              <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-emerald-500 border-t-transparent mb-2" />
              Loading your deliveries...
            </div>
          ) : deliveries.length === 0 ? (
            <div className={`mt-8 rounded-2xl border p-12 text-center ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-white/10 bg-white/[0.01]'
              }`}>
              <Inbox className="w-12 h-12 mx-auto mb-3 opacity-30 text-amber-500" />
              <h3 className={`text-base font-bold ${isLight ? 'text-gray-900' : 'text-white'}`}>No Deliveries Received Yet</h3>
              <p className={`text-xs mt-1 max-w-md mx-auto ${isLight ? 'text-gray-500' : 'text-slate-400'}`}>
                When the studio administrator dispatches custom photos, videos, ZIP archives, or messages to your account, they will appear here with instant download links.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {deliveries.map((delivery) => {
                const isPhoto = delivery.type === 'photo';
                const isVideo = delivery.type === 'video';
                const isZip = delivery.type === 'zip';
                const isFolder = delivery.type === 'folder';
                const isText = delivery.type === 'text';

                return (
                  <div
                    key={delivery.id}
                    className={`rounded-2xl border p-6 shadow-md transition-all ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-white/10 bg-white/[0.02]'
                      }`}
                  >
                    {/* Header */}
                    <div className={`flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 border-b pb-4 ${isLight ? 'border-gray-200' : 'border-white/10'
                      }`}>
                      <div className="flex items-center gap-3">
                        <span className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${isPhoto
                          ? 'bg-[#C9A468]/15 text-[#E7CFA4] border border-[#C9A468]/40'
                          : isVideo
                            ? 'bg-blue-500/10 text-blue-400 border border-blue-500/20'
                            : isZip
                              ? 'bg-amber-500/10 text-amber-400 border border-amber-500/20'
                              : isFolder
                                ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                                : 'bg-slate-500/10 text-slate-400 border border-slate-500/20'
                          }`}>
                          {isPhoto && <Camera className="w-4 h-4" />}
                          {isVideo && <Film className="w-4 h-4" />}
                          {isZip && <FileArchive className="w-4 h-4" />}
                          {isFolder && <Folder className="w-4 h-4" />}
                          {isText && <MessageSquare className="w-4 h-4" />}
                        </span>
                        <div>
                          <div className="flex items-center gap-2">
                            <h3 className={`text-sm font-bold ${isLight ? 'text-gray-900' : 'text-white'}`}>
                              {delivery.title}
                            </h3>
                            {!delivery.readByUser && (
                              <span className="px-2 py-0.5 rounded-full text-[9px] font-bold bg-[#e5373f] text-white">
                                New
                              </span>
                            )}
                          </div>
                          <p className={`text-[10px] ${isLight ? 'text-gray-500' : 'opacity-60'}`}>
                            Sent by PixelJadu Studio &middot;{' '}
                            {new Date(delivery.createdAt).toLocaleDateString('en-IN', {
                              day: 'numeric',
                              month: 'short',
                              year: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 flex-wrap">
                        {delivery.assets && delivery.assets.length > 0 ? (
                          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-[#C9A468]/15 text-[#E7CFA4]">
                            {delivery.assets.length} Production Assets
                          </span>
                        ) : isPhoto ? (
                          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-[#C9A468]/15 text-[#E7CFA4]">
                            {delivery.mediaUrls?.length || (delivery.fileUrl ? 1 : 0)} Photos
                          </span>
                        ) : null}
                        <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider ${isPhoto
                          ? 'bg-[#C9A468]/15 text-[#E7CFA4]'
                          : isVideo
                            ? 'bg-blue-500/20 text-blue-300'
                            : isZip
                              ? 'bg-amber-500/20 text-amber-300'
                              : isFolder
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'bg-slate-500/20 text-slate-300'
                          }`}>
                          {delivery.type}
                        </span>
                        <button
                          type="button"
                          onClick={() => toggleDeliveryExpand(delivery.id)}
                          className={`px-3 py-1 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer border ${expandedDeliveryIds.has(delivery.id)
                            ? 'bg-[#e5373f] text-white border-[#e5373f] shadow-sm'
                            : isLight ? 'bg-gray-100 hover:bg-gray-200 text-gray-800 border-gray-300' : 'bg-white/10 hover:bg-white/20 text-white border-white/15'
                            }`}
                        >
                          <span>{expandedDeliveryIds.has(delivery.id) ? 'Collapse' : 'Inspect Assets'}</span>
                          {expandedDeliveryIds.has(delivery.id) ? (
                            <ChevronUp className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteDelivery(delivery.id)}
                          className="p-1 rounded-lg text-red-400 hover:text-red-300 hover:bg-red-500/10 transition cursor-pointer"
                          title="Delete delivery (moves to recycle bin)"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {/* Collapsed State: Neat Compact Strip */}
                    {!expandedDeliveryIds.has(delivery.id) ? (
                      <div className="mt-3 pt-3 flex items-center justify-between gap-3 flex-wrap">
                        {delivery.assets && delivery.assets.length > 0 ? (
                          <div className="flex items-center gap-2 flex-wrap">
                            {delivery.assets.filter(a => a.type === 'photo' || a.mimeType?.startsWith('image/')).slice(0, 4).map((ast, aIdx) => (
                              <img
                                key={aIdx}
                                src={ast.url}
                                alt={ast.name}
                                className="w-12 h-12 rounded-xl object-cover border border-white/10 bg-black cursor-pointer hover:opacity-80 transition"
                                onClick={() => {
                                  toggleDeliveryExpand(delivery.id);
                                  setLightboxImg(ast.url);
                                }}
                              />
                            ))}
                            <div className="flex items-center gap-1.5 text-xs">
                              {delivery.assets.some(a => a.type === 'video') && (
                                <span className="px-2 py-0.5 rounded-lg bg-blue-500/20 text-blue-300 text-[10px] font-semibold">
                                  {delivery.assets.filter(a => a.type === 'video').length} Video(s)
                                </span>
                              )}
                              {delivery.assets.some(a => a.type === 'zip') && (
                                <span className="px-2 py-0.5 rounded-lg bg-amber-500/20 text-amber-300 text-[10px] font-semibold">
                                  {delivery.assets.filter(a => a.type === 'zip').length} ZIP(s)
                                </span>
                              )}
                              {delivery.assets.some(a => a.type === 'folder') && (
                                <span className="px-2 py-0.5 rounded-lg bg-emerald-500/20 text-emerald-300 text-[10px] font-semibold">
                                  {delivery.assets.filter(a => a.type === 'folder').length} Folder(s)
                                </span>
                              )}
                            </div>
                          </div>
                        ) : isPhoto && delivery.mediaUrls && delivery.mediaUrls.filter((u) => !brokenImageUrls.has(u)).length > 0 ? (
                          <div className="flex items-center gap-2">
                            {delivery.mediaUrls.filter((u) => !brokenImageUrls.has(u)).slice(0, 4).map((url, uIdx) => (
                              <img
                                key={uIdx}
                                src={url}
                                alt="Thumb"
                                onError={(e) => {
                                  markGlobalBrokenUrl(url);
                                  (e.currentTarget as HTMLElement).style.display = 'none';
                                }}
                                className="w-12 h-12 rounded-xl object-cover border border-white/10 bg-black cursor-pointer hover:opacity-80 transition"
                                onClick={() => {
                                  toggleDeliveryExpand(delivery.id);
                                  setLightboxImg(url);
                                }}
                              />
                            ))}
                            {delivery.mediaUrls.filter((u) => !brokenImageUrls.has(u)).length > 4 && (
                              <span className="w-12 h-12 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center text-[10px] font-bold text-white/70">
                                +{delivery.mediaUrls.filter((u) => !brokenImageUrls.has(u)).length - 4}
                              </span>
                            )}
                          </div>
                        ) : delivery.fileUrl && isPhoto && !brokenImageUrls.has(delivery.fileUrl) ? (
                          <img
                            src={delivery.fileUrl}
                            alt="Thumb"
                            onError={(e) => {
                              markGlobalBrokenUrl(delivery.fileUrl || '');
                              (e.currentTarget as HTMLElement).style.display = 'none';
                            }}
                            className="w-12 h-12 rounded-xl object-cover border border-white/10 bg-black cursor-pointer hover:opacity-80 transition"
                            onClick={() => {
                              toggleDeliveryExpand(delivery.id);
                              setLightboxImg(delivery.fileUrl || null);
                            }}
                          />
                        ) : (
                          <p className="text-xs opacity-60 italic">
                            {isZip ? 'ZIP archive package ready for download' : isVideo ? 'Video render file ready' : 'Assets received from studio atelier'}
                          </p>
                        )}

                        <button
                          type="button"
                          onClick={() => toggleDeliveryExpand(delivery.id)}
                          className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ml-auto"
                        >
                          <span>Open &amp; Inspect Assets</span>
                          <ChevronDown className="w-3.5 h-3.5 text-[#e5373f]" />
                        </button>
                      </div>
                    ) : (
                      /* Media / File Content */
                      <div className="mt-4 space-y-4">
                        {/* If multi-asset delivery, show download all button */}
                        {delivery.assets && delivery.assets.length > 1 && (
                          <div className="flex items-center justify-between p-3 rounded-2xl bg-white/5 border border-white/10">
                            <span className="text-xs font-semibold">
                              Attached Collection ({delivery.assets.length} items)
                            </span>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  const JSZip = (await import('jszip')).default;
                                  const zip = new JSZip();
                                  for (let i = 0; i < (delivery.assets?.length || 0); i++) {
                                    const ast = delivery.assets![i];
                                    try {
                                      const resp = await fetch(ast.url);
                                      if (resp.ok) {
                                        const blob = await resp.blob();
                                        zip.file(ast.name || `asset-${i + 1}`, blob);
                                      }
                                    } catch { }
                                  }
                                  const zipBlob = await zip.generateAsync({ type: 'blob' });
                                  const blobUrl = URL.createObjectURL(zipBlob);
                                  const link = document.createElement('a');
                                  link.href = blobUrl;
                                  link.download = `${delivery.title.replace(/[^a-zA-Z0-9_-]/g, '_')}-package.zip`;
                                  document.body.appendChild(link);
                                  link.click();
                                  document.body.removeChild(link);
                                  setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
                                } catch (err) {
                                  console.error('ZIP download failed:', err);
                                }
                              }}
                              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 shadow cursor-pointer transition"
                            >
                              <FileArchive className="w-3.5 h-3.5" />
                              <span>Download All {delivery.assets.length} Assets as ZIP</span>
                            </button>
                          </div>
                        )}

                        {/* 1. Photos Section */}
                        {(() => {
                          const photos = delivery.assets && delivery.assets.length > 0
                            ? delivery.assets.filter(a => a.type === 'photo' || a.mimeType?.startsWith('image/')).map(a => a.url)
                            : (isPhoto ? (delivery.mediaUrls?.length ? delivery.mediaUrls : (delivery.fileUrl ? [delivery.fileUrl] : [])) : []);
                          const validPhotos = photos.filter((u) => !brokenImageUrls.has(u));
                          if (validPhotos.length === 0) return null;

                          return (
                            <div className="space-y-2">
                              <p className="text-[11px] font-bold uppercase tracking-wider text-[#E7CFA4] flex items-center gap-1">
                                <Camera className="w-3.5 h-3.5" />
                                <span>Photos ({validPhotos.length})</span>
                              </p>
                              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                                {validPhotos.map((url, uIdx) => {
                                  const selected = selectedMediaUrls.some((a) => a.url === url);
                                  return (
                                    <div
                                      key={uIdx}
                                      className={`relative group aspect-square rounded-2xl overflow-hidden border transition cursor-pointer ${selected ? 'border-emerald-500 ring-2 ring-emerald-500/50' : 'border-white/10 hover:border-white/30'
                                        } bg-black`}
                                      onClick={() => setLightboxImg(url)}
                                    >
                                      <img
                                        src={url}
                                        alt={`Photo ${uIdx + 1}`}
                                        onError={(e) => {
                                          markGlobalBrokenUrl(url);
                                          (e.currentTarget.closest('.group') as HTMLElement)?.style.setProperty('display', 'none');
                                        }}
                                        className="w-full h-full object-cover transition duration-300 group-hover:scale-105"
                                      />
                                      {/* Selection Checkbox */}
                                      <div
                                        className="absolute top-2 left-2 z-10"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setSelectedMediaUrls((prev) =>
                                            prev.some((a) => a.url === url)
                                              ? prev.filter((a) => a.url !== url)
                                              : [...prev, { url, name: `photo-${delivery.id}-${uIdx + 1}.png` }]
                                          );
                                        }}
                                      >
                                        <input
                                          type="checkbox"
                                          checked={selected}
                                          onChange={() => { }}
                                          className="w-4 h-4 rounded border-gray-400 text-emerald-600 focus:ring-0 cursor-pointer"
                                        />
                                      </div>
                                      <div className="absolute inset-0 bg-black/0 group-hover:bg-black/35 transition flex items-center justify-center">
                                        <span className="text-white text-xs opacity-0 group-hover:opacity-100 font-semibold flex items-center gap-1 bg-black/60 px-2 py-1 rounded-lg">
                                          <ZoomIn className="w-3.5 h-3.5" /> Inspect
                                        </span>
                                      </div>
                                      <div className="absolute bottom-1.5 inset-x-1.5 opacity-0 group-hover:opacity-100 flex items-center justify-between gap-1 transition">
                                        {onUseAsset && (
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              onUseAsset(url, 'cloth');
                                            }}
                                            className="px-2 py-1 rounded-lg bg-[#e5373f] hover:bg-[#d42d35] text-white text-[10px] font-bold shadow cursor-pointer"
                                            title="Use in Try-On Studio"
                                          >
                                            Use in Studio
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          onClick={(e) => { e.stopPropagation(); void downloadDirectFile(url, `photo-${uIdx + 1}.jpg`); }}
                                          className="p-1 rounded-lg bg-black/70 hover:bg-black text-white transition ml-auto"
                                          title="Download"
                                        >
                                          <Download className="w-3 h-3" />
                                        </button>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })()}

                        {/* 2. Videos Section */}
                        {(() => {
                          const videos = delivery.assets && delivery.assets.length > 0
                            ? delivery.assets.filter(a => a.type === 'video' || a.mimeType?.startsWith('video/') || /\.(mp4|mov|webm|mkv)$/i.test(a.name))
                            : (isVideo && delivery.fileUrl ? [{ url: delivery.fileUrl, name: delivery.fileName || 'video.mp4', size: delivery.fileSize || 0 }] : []);
                          if (videos.length === 0) return null;

                          return (
                            <div className="space-y-3">
                              <p className="text-[11px] font-bold uppercase tracking-wider text-blue-400 flex items-center gap-1">
                                <Film className="w-3.5 h-3.5" />
                                <span>Videos ({videos.length})</span>
                              </p>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                {videos.map((vid, vIdx) => (
                                  <div key={vIdx} className="space-y-2 rounded-2xl border border-white/10 p-3 bg-black/40">
                                    <video
                                      src={vid.url}
                                      controls
                                      className="w-full rounded-xl border border-white/10 bg-black max-h-72"
                                    />
                                    <div className="flex items-center justify-between text-xs pt-1">
                                      <span className="font-semibold truncate max-w-[200px]">{vid.name}</span>
                                      <button
                                        type="button"
                                        onClick={() => void downloadDirectFile(vid.url, vid.name || `video-${vIdx + 1}.mp4`)}
                                        className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
                                      >
                                        <Download className="w-3.5 h-3.5" />
                                        <span>Download Video</span>
                                      </button>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          );
                        })()}

                        {/* 3. ZIP Archives Section */}
                        {(() => {
                          const zips = delivery.assets && delivery.assets.length > 0
                            ? delivery.assets.filter(a => a.type === 'zip' || a.mimeType?.includes('zip') || /\.(zip|rar|tar\.gz|7z)$/i.test(a.name))
                            : (isZip && delivery.fileUrl ? [{ url: delivery.fileUrl, name: delivery.fileName || 'Studio-Package.zip', size: delivery.fileSize || 0 }] : []);
                          if (zips.length === 0) return null;

                          return (
                            <div className="space-y-2">
                              <p className="text-[11px] font-bold uppercase tracking-wider text-amber-400 flex items-center gap-1">
                                <FileArchive className="w-3.5 h-3.5" />
                                <span>ZIP Archives ({zips.length})</span>
                              </p>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                {zips.map((zip, zIdx) => (
                                  <div
                                    key={zIdx}
                                    className={`p-3.5 rounded-2xl border flex items-center justify-between gap-3 ${isLight ? 'bg-[#0f1f3d] border-[#264173] text-[#eef4ff]' : 'bg-amber-500/10 border-amber-500/25'
                                      }`}
                                  >
                                    <div className="flex items-center gap-3 truncate">
                                      <div className="w-10 h-10 rounded-xl bg-amber-500/20 text-amber-500 flex items-center justify-center shrink-0">
                                        <FileArchive className="w-5 h-5" />
                                      </div>
                                      <div className="truncate">
                                        <p className="text-xs font-bold text-amber-500 truncate">{zip.name}</p>
                                        {zip.size ? (
                                          <p className="text-[10px] opacity-60">
                                            Size: {(zip.size / (1024 * 1024)).toFixed(2)} MB
                                          </p>
                                        ) : null}
                                      </div>
                                    </div>
                                    <a
                                      href={zip.url}
                                      download={zip.name}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-black text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 transition shadow cursor-pointer shrink-0"
                                    >
                                      <Download className="w-3.5 h-3.5" />
                                      <span>Download ZIP</span>
                                    </a>
                                  </div>
                                ))}
                              </div>
                            </div>
                          );
                        })()}

                        {/* 4. Folders / Other Assets Section */}
                        {(() => {
                          const folders = delivery.assets && delivery.assets.length > 0
                            ? delivery.assets.filter(a => a.type === 'folder' || (!['photo', 'video', 'zip'].includes(a.type) && !/\.(png|jpe?g|webp|mp4|mov|zip|rar)$/i.test(a.name)))
                            : (isFolder ? [{ url: delivery.fileUrl || '', name: delivery.fileName || 'Folder-Assets.zip' }] : []);
                          if (folders.length === 0) return null;

                          return (
                            <div className="space-y-2">
                              <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1">
                                <Folder className="w-3.5 h-3.5" />
                                <span>Folder Assets ({folders.length})</span>
                              </p>
                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                                {folders.map((f, fIdx) => (
                                  <a
                                    key={fIdx}
                                    href={f.url}
                                    download={f.name}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="p-2.5 rounded-xl border border-white/10 bg-black/40 hover:bg-black/60 flex items-center justify-between text-xs truncate text-slate-300 transition"
                                  >
                                    <span className="truncate">{f.name}</span>
                                    <Download className="w-3.5 h-3.5 shrink-0 opacity-60 ml-1" />
                                  </a>
                                ))}
                              </div>
                            </div>
                          );
                        })()}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ----------------------------------------------------------------
   Video Studio Panel (with Aspect Ratios, Purposes & Confirmation Modal)
   ---------------------------------------------------------------- */
const ASPECT_RATIOS = [
  { id: '9:16', label: '9:16 Vertical Reel', icon: '9:16', purpose: 'Instagram Reels, Stories, TikTok & Shorts' },
  { id: '16:9', label: '16:9 Landscape', icon: '16:9', purpose: 'YouTube, Desktop Web & Lookbooks' },
  { id: '1:1', label: '1:1 Square', icon: '1:1', purpose: 'Instagram Grid & Carousel Feeds' },
  { id: '4:5', label: '4:5 Social Portrait', icon: '4:5', purpose: 'Facebook & Instagram Feed Ads' },
] as const;

function VideoStudioPanel({
  user,
  setUser,
  isLight,
  isGlobalBusy,
  setIsGlobalBusy,
  onGenerationSaved,
}: {
  user: User | null;
  setUser: React.Dispatch<React.SetStateAction<User | null>>;
  isLight: boolean;
  isGlobalBusy: boolean;
  setIsGlobalBusy: (busy: boolean) => void;
  onGenerationSaved?: (gen: UserGeneration) => void;
}) {
  const [videoPrompt, setVideoPrompt] = useState('');
  const [videoImages, setVideoImages] = useState<string[]>([]);
  const [primaryImgIdx, setPrimaryImgIdx] = useState<number>(0);
  const [uploadingFiles, setUploadingFiles] = useState<boolean>(false);
  const videoImg = videoImages[primaryImgIdx] || videoImages[0] || null;
  const isSubmittingRef = useRef<boolean>(false);
  const [duration, setDuration] = useState<5 | 10>(5);
  const [aspectRatio, setAspectRatio] = useState<'9:16' | '16:9' | '1:1' | '4:5'>('9:16');
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [job, setJob] = useState<Job | null>(null);
  const [videoResult, setVideoResult] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [progressLabel, setProgressLabel] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [genStartTime, setGenStartTime] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);

  /* Video Edit State */
  const [isVideoEditOpen, setIsVideoEditOpen] = useState(false);
  const [videoEditPrompt, setVideoEditPrompt] = useState('');
  const [videoEditRefImage, setVideoEditRefImage] = useState<string | null>(null);
  const [isEditingVideo, setIsEditingVideo] = useState(false);
  const videoEditFileInput = useRef<HTMLInputElement>(null);

  /* Video credit consumption: strictly fixed 5s = 6 credits; 10s = 12 credits regardless of image count */
  const videoCreditCost = duration === 10 ? 12 : 6;
  const userCredits = user ? user.credits : 10;
  const hasEnoughCredits = userCredits >= videoCreditCost;
  const isLocked = Boolean(user?.creditsLocked);

  /* User video quota */
  const maxVideos = typeof user?.maxVideos === 'number' ? user.maxVideos : 15;
  const videosGenerated = typeof user?.videosGenerated === 'number' ? user.videosGenerated : 0;
  const isLimitReached = maxVideos > 0 && videosGenerated >= maxVideos;

  const isBusy = busy || isGlobalBusy;

  async function handleMultipleVideoFiles(files: FileList | File[] | null | undefined) {
    if (!files) return;
    const fileArr = Array.isArray(files) ? files : Array.from(files);
    if (fileArr.length === 0) return;

    setUploadingFiles(true);
    setError('');
    try {
      const newUrls: string[] = [];
      for (const f of fileArr) {
        try {
          const std = await prepareAndStandardizeImage(f, 'model');
          if (std.dataUrl) {
            newUrls.push(std.dataUrl);
          }
        } catch (imgErr) {
          console.warn('Could not compress video frame:', imgErr);
        }
      }
      if (newUrls.length > 0) {
        setVideoImages((prev) => [...prev, ...newUrls].slice(0, 20));
      }
    } catch {
      setError('Could not process some uploaded images.');
    } finally {
      setUploadingFiles(false);
      if (fileRef.current) {
        fileRef.current.value = '';
      }
    }
  }

  const isVideoPollingRef = useRef(false);

  /* Poll video job */
  useEffect(() => {
    if (!job || job.status === 'completed' || job.status === 'failed') return;

    let isSubscribed = true;
    const timer = setInterval(async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (isVideoPollingRef.current) return;
      isVideoPollingRef.current = true;
      try {
        if (!isSubscribed) return;
        const next = await api.job(job.id);
        if (!isSubscribed) return;
        setJob(next);

        if (next.status === 'processing') {
          setProgress((prev) => Math.min(94, prev + 3));
          setProgressLabel('Synthesizing motion frames…');
        } else if (next.status === 'in_queue') {
          setProgress(25);
          setProgressLabel('In neural video cluster queue…');
        } else if (next.status === 'starting') {
          setProgress(12);
          setProgressLabel('Initializing runway motion generator…');
        }

        if (next.status === 'completed' && next.output?.[0]) {
          clearInterval(timer);
          const vidUrl = next.output[0];
          setVideoResult(vidUrl);
          setProgress(100);
          setProgressLabel('Complete!');
          setBusy(false);
          setIsGlobalBusy(false);
          sendDesktopNotification('Video Render Complete', `Your ${duration}s fashion video is ready.`, videoImg || undefined);
          void api.saveUserGeneration({
            type: 'video',
            url: vidUrl,
            prompt: videoPrompt.trim() || 'AI Fashion Runway Video',
            duration,
            aspectRatio,
          }).then((res) => {
            onGenerationSaved?.(res);
          }).catch(() => { });
        }

        if (next.status === 'failed') {
          clearInterval(timer);
          setError(next.error?.message || 'Video generation failed — please try again.');
          setProgress(0);
          setBusy(false);
          setIsGlobalBusy(false);
        }
      } catch (e) {
        clearInterval(timer);
        setError(e instanceof Error ? e.message : 'Video polling failed');
        setBusy(false);
        setIsGlobalBusy(false);
      } finally {
        isVideoPollingRef.current = false;
      }
    }, 2000);

    return () => {
      isSubscribed = false;
      clearInterval(timer);
    };
  }, [job?.id, job?.status, duration, videoImg, setIsGlobalBusy]);

  /* Elapsed timer */
  useEffect(() => {
    if (!busy || !genStartTime) return;
    const timer = setInterval(() => {
      setElapsedSec(Math.round((Date.now() - genStartTime) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [busy, genStartTime]);

  function handleInitiateClick(isEdit = false) {
    setIsEditingVideo(isEdit);
    const sourceImg = isEdit ? (videoEditRefImage || videoImg) : videoImg;
    if (!sourceImg && !isEdit) {
      setError('Please upload at least one garment or model image first.');
      return;
    }
    if (isLocked) {
      setError('Your account generation credits are locked by an administrator.');
      return;
    }
    if (isLimitReached) {
      setError(`You have reached your allocated monthly video limit (${videosGenerated}/${maxVideos} videos). Please buy credits or upgrade your plan.`);
      return;
    }
    if (!hasEnoughCredits) {
      setError(`Insufficient credits. You need ${videoCreditCost} credits for a ${duration}-second video, but have ${userCredits} credits. Please upgrade your plan.`);
      return;
    }
    if (isBusy || isSubmittingRef.current) {
      setError('Another generation is currently in progress. At one time only one generation is allowed.');
      return;
    }
    if (!user) {
      window.location.href = '/login?next=' + encodeURIComponent(window.location.pathname + window.location.search);
      return;
    }
    setError('');
    setShowConfirmModal(true);
  }

  async function runActualVideoGeneration() {
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    setShowConfirmModal(false);
    setError('');
    setBusy(true);
    setIsGlobalBusy(true);
    if (!isEditingVideo) {
      setVideoResult(null);
    }
    setJob(null);
    setProgress(8);
    const promptToSend = isEditingVideo ? (videoEditPrompt.trim() || videoPrompt) : videoPrompt;
    setProgressLabel(`Submitting ${duration}-second video (${aspectRatio}) to GPU cluster…`);
    setGenStartTime(Date.now());
    setElapsedSec(0);

    const primarySrc = (isEditingVideo && videoEditRefImage) ? videoEditRefImage : (videoImg || undefined);
    const allImages = (isEditingVideo && videoEditRefImage) ? [videoEditRefImage] : (videoImages.length > 0 ? videoImages : (primarySrc ? [primarySrc] : undefined));

    try {
      const res = await api.generateVideo({
        image: primarySrc,
        images: allImages,
        prompt: promptToSend,
        duration,
        aspect_ratio: aspectRatio,
      });

      if (res.credits !== undefined && user) {
        setUser({
          ...user,
          credits: res.credits,
          videosGenerated: res.videosGenerated ?? ((user.videosGenerated || 0) + 1),
        });
      }

      if (res.id) {
        setJob({ id: res.id, status: 'starting' });
      } else if (res.message) {
        setError(res.message);
        setBusy(false);
        setIsGlobalBusy(false);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Video generation failed');
      setBusy(false);
      setIsGlobalBusy(false);
    } finally {
      isSubmittingRef.current = false;
    }
  }

  const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

  return (
    <div className="mx-auto max-w-5xl px-5 py-12 sm:px-8">
      {/* "Are You Sure?"Video Confirmation Modal */}
      {showConfirmModal && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/85 p-4 backdrop-blur-md">
          <div className="w-full max-w-sm rounded-2xl border border-white/20 bg-[#121217] p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="text-sm font-bold text-white">
                {isEditingVideo ? 'Confirm Video Edit Generation' : 'Confirm Video Generation'}
              </h3>
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="text-white/40 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <p className="text-xs text-white/80 leading-relaxed">
                Are you sure you want to proceed with {isEditingVideo ? 'generating this video edit' : 'generating this runway fashion video'}?
              </p>

              <div className="rounded-2xl border border-white/10 bg-black/50 p-3.5 space-y-2 text-xs">
                <div className="flex justify-between text-white/60">
                  <span>Selected Duration:</span>
                  <span className="font-bold text-white uppercase">{duration} Seconds ({videoCreditCost} Credits)</span>
                </div>
                {videoImages.length > 1 && (
                  <div className="flex justify-between text-white/60">
                    <span>Uploaded Angles:</span>
                    <span className="font-bold text-emerald-400">{videoImages.length} Images (Included at no extra charge)</span>
                  </div>
                )}
                <div className="flex justify-between text-white/60">
                  <span>Aspect Ratio:</span>
                  <span className="font-bold text-white uppercase">{aspectRatio} ({ASPECT_RATIOS.find((a) => a.id === aspectRatio)?.label})</span>
                </div>
                <div className="flex justify-between text-white/60">
                  <span>Current Balance:</span>
                  <span className="font-mono text-amber-300">{userCredits} credits</span>
                </div>
                <div className="flex justify-between border-t border-white/5 pt-2 text-white/60">
                  <span>Balance After:</span>
                  <span className="font-mono text-emerald-400 font-bold">
                    {Math.max(0, userCredits - videoCreditCost)} credits
                  </span>
                </div>
              </div>
            </div>

            <div className="mt-6 flex gap-3">
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="flex-1 rounded-full border border-white/20 py-2.5 text-xs font-semibold text-white/60 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void runActualVideoGeneration()}
                className="flex-1 rounded-full bg-[#e5373f] py-2.5 text-xs font-bold uppercase tracking-wider text-white hover:bg-[#d42d35]"
              >
                Yes, {isEditingVideo ? 'Generate Edit' : 'Generate Video'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Banner */}
      <div className={`relative overflow-hidden rounded-2xl border p-8 ${isLight
        ? 'border-red-200 bg-red-50/50 shadow-sm'
        : 'border-[#e5373f]/30 bg-[#e5373f]/10'
        }`}>
        <div className="max-w-2xl">
          <span className="inline-block rounded-full bg-[#e5373f] px-3.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-white">
            Runway motion &middot; 60fps
          </span>
          <h1 className={`mt-4 text-3xl font-semibold tracking-tight sm:text-4xl ${isLight ? 'text-gray-900' : 'text-white'}`}>
            Fashion Video Studio
          </h1>
          <p className={`mt-3 text-xs leading-relaxed sm:text-sm ${isLight ? 'text-gray-600' : 'text-white/70'}`}>
            Generate cinematic motion videos in <strong>5-second</strong> or <strong>10-second</strong> durations with smooth 60fps runway physics.
            Branding and athletic typography (such as PixelJadu) are automatically preserved with high clarity.
          </p>
        </div>
      </div>

      {/* Monthly Video Quota Banner */}
      <div className={`mt-6 rounded-2xl border p-5 transition-all ${isLimitReached
        ? isLight ? 'border-red-300 bg-red-50 text-red-950' : 'border-rose-500/40 bg-rose-950/20 text-rose-200'
        : isLight ? 'border-gray-200 bg-white shadow-sm' : 'border-white/10 bg-white/[0.02]'
        }`}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Film className="h-4 w-4 text-current/70" />
              <h3 className="text-sm font-semibold">Monthly Video Quota</h3>
              <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase ${isLimitReached
                ? 'bg-rose-500 text-white'
                : isLight ? 'bg-gray-100 text-gray-700' : 'bg-white/10 text-white/70'
                }`}>
                {videosGenerated} of {maxVideos > 0 ? maxVideos : 'Unlimited'} Videos Used
              </span>
            </div>
            <p className="mt-1 text-xs opacity-60">
              Each user plan receives a dedicated monthly quota of generated videos alongside credit balances.
            </p>
          </div>

          <div className="sm:text-right">
            <span className="text-xs font-mono font-bold">
              {maxVideos > 0 ? `${Math.max(0, maxVideos - videosGenerated)} Videos Left` : 'Unlimited'}
            </span>
            <div className={`mt-1.5 h-2 w-44 overflow-hidden rounded-full ${isLight ? 'bg-gray-200' : 'bg-white/10'}`}>
              <div
                className={`h-full rounded-full transition-all duration-500 ${isLimitReached ? 'bg-rose-500' : 'bg-[#e5373f]'}`}
                style={{ width: `${Math.min(100, maxVideos > 0 ? (videosGenerated / maxVideos) * 100 : 0)}%` }}
              />
            </div>
          </div>
        </div>

        {isLimitReached && (
          <div className="mt-4 pt-4 border-t border-rose-500/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs font-medium text-rose-400">
              Your monthly video quota has reached its limit. Buy credits or upgrade your plan for more video generations.
            </p>
            <a
              href="/pricing"
              className="inline-flex items-center justify-center rounded-full bg-[#e5373f] hover:bg-[#d42d35] text-white px-5 py-2 text-xs font-semibold uppercase tracking-wider shadow-sm transition"
            >
              Buy credits / upgrade &rarr;
            </a>
          </div>
        )}
      </div>

      {/* Form Interface */}
      <div className="mt-8 grid gap-8 lg:grid-cols-2">
        <div className={`rounded-2xl border p-6 space-y-5 ${isLight ? 'border-gray-200 bg-white shadow-sm' : 'border-white/10 bg-white/[0.02]'}`}>
          {/* Step 1: Base Images (Upload Any Number) */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className={`text-xs font-semibold uppercase tracking-wider ${isLight ? 'text-gray-500' : 'text-white/50'}`}>
                1 &middot; Source Garment / Model Images (Upload Any Number)
              </label>
              {videoImages.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setVideoImages([]);
                    setPrimaryImgIdx(0);
                  }}
                  className="text-[10px] font-semibold text-rose-500 hover:underline cursor-pointer"
                >
                  Clear all ({videoImages.length})
                </button>
              )}
            </div>

            <input
              ref={fileRef}
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onClick={(e) => { (e.target as HTMLInputElement).value = ''; }}
              onChange={(e) => void handleMultipleVideoFiles(e.target.files)}
            />

            {/* Drop / Click Upload Zone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (e.dataTransfer.files) {
                  void handleMultipleVideoFiles(e.dataTransfer.files);
                }
              }}
              onClick={() => fileRef.current?.click()}
              className={`mt-1.5 rounded-2xl border-2 border-dashed p-4 text-center transition-all cursor-pointer ${isLight
                ? 'border-gray-300 bg-gray-50/70 hover:border-gray-400 hover:bg-gray-100/60'
                : 'border-white/20 bg-black/40 hover:border-white/40 hover:bg-black/60'
                }`}
            >
              {uploadingFiles ? (
                <div className="flex flex-col items-center justify-center py-6">
                  <div className="h-6 w-6 animate-spin rounded-full border-2 border-[#e5373f] border-t-transparent mb-2" />
                  <p className={`text-xs font-semibold ${isLight ? 'text-gray-900' : 'text-white'}`}>
                    Optimizing & standardizing images…
                  </p>
                  <p className={`text-[10px] ${isLight ? 'text-gray-500' : 'text-white/40'}`}>
                    Compressing for ultra-fast GPU upload
                  </p>
                </div>
              ) : videoImages.length === 0 ? (
                <div className="py-4">
                  <Film className="h-8 w-8 mx-auto mb-2 opacity-40 text-[#e5373f]" />
                  <span className={`block text-xs font-bold ${isLight ? 'text-gray-900' : 'text-white'}`}>
                    Click or drop any number of images here
                  </span>
                  <span className={`block text-[10px] mt-1 ${isLight ? 'text-gray-500' : 'text-white/40'}`}>
                    Upload single garment/pose, or multiple angles (front, back, close-up details) at once
                  </span>
                  <span className="inline-block mt-2 text-[10px] font-semibold text-emerald-500 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-0.5 rounded-full">
                    Fixed {videoCreditCost} credits — Upload unlimited images with zero extra charge
                  </span>
                </div>
              ) : (
                <div>
                  {/* Large Primary Preview */}
                  <div className="relative mx-auto max-w-xs overflow-hidden rounded-xl border border-white/20 bg-black/40">
                    <img
                      src={videoImg || videoImages[0]}
                      alt="Primary Base Frame"
                      className="h-44 w-full object-contain"
                    />
                    <span className="absolute top-2 left-2 rounded-full bg-emerald-600 px-2.5 py-0.5 text-[10px] font-bold text-white shadow flex items-center gap-1">
                      <Check className="w-3 h-3" /> Start Frame (Pose #{primaryImgIdx + 1})
                    </span>
                  </div>
                  <p className={`mt-2 text-[11px] font-medium ${isLight ? 'text-gray-600' : 'text-white/60'}`}>
                    {videoImages.length} image{videoImages.length > 1 ? 's' : ''} loaded. Click "+ Add More"or select another as Start Frame below.
                  </p>
                </div>
              )}
            </div>

            {/* Thumbnail Gallery Strip */}
            {videoImages.length > 0 && (
              <div className="mt-3 space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className={`font-semibold ${isLight ? 'text-gray-700' : 'text-white/70'}`}>
                    Uploaded Angles ({videoImages.length}):
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      fileRef.current?.click();
                    }}
                    className="text-xs font-semibold text-[#e5373f] hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <Plus size={13} />
                    <span>Add More Images</span>
                  </button>
                </div>

                <div className="grid grid-cols-4 sm:grid-cols-5 gap-2 max-h-44 overflow-y-auto p-1.5 rounded-xl border border-white/10 bg-black/20">
                  {videoImages.map((imgUrl, idx) => {
                    const isPrimary = idx === primaryImgIdx;
                    return (
                      <div
                        key={idx}
                        onClick={() => setPrimaryImgIdx(idx)}
                        className={`group relative rounded-lg border overflow-hidden transition-all cursor-pointer flex flex-col ${isPrimary
                          ? 'border-emerald-500 ring-2 ring-emerald-500/50 shadow-md scale-[1.02]'
                          : isLight
                            ? 'border-gray-200 bg-white hover:border-gray-400'
                            : 'border-white/10 bg-white/5 hover:border-white/30'
                          }`}
                        title={isPrimary ? 'Current Start Frame' : 'Click to set as Start Frame'}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const next = videoImages.filter((_, i) => i !== idx);
                            setVideoImages(next);
                            if (primaryImgIdx >= next.length) {
                              setPrimaryImgIdx(Math.max(0, next.length - 1));
                            }
                          }}
                          className="absolute top-1 right-1 z-10 h-4 w-4 rounded-full bg-red-600/90 text-white flex items-center justify-center text-[9px] font-bold opacity-0 group-hover:opacity-100 transition cursor-pointer"
                          title="Remove image"
                        >
                          ✕
                        </button>
                        <img
                          src={imgUrl}
                          alt={`Angle ${idx + 1}`}
                          className="aspect-[3/4] w-full object-cover"
                        />
                        <div className={`p-1 text-center text-[9px] font-semibold truncate ${isPrimary ? 'bg-emerald-600 text-white font-bold' : (isLight ? 'bg-gray-100 text-gray-700' : 'bg-black/60 text-white/70')
                          }`}>
                          {isPrimary ? 'Start Frame' : `#${idx + 1}`}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Step 2: Instructions & Smart Motion Presets */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className={`text-xs font-semibold uppercase tracking-wider ${isLight ? 'text-gray-500' : 'text-white/50'}`}>
                2 &middot; Runway Motion Instructions (Prompt)
              </label>
              <span className={`text-[10px] ${isLight ? 'text-gray-400' : 'text-white/30'}`}>
                PixelJadu branding auto-preserved
              </span>
            </div>
            <textarea
              value={videoPrompt}
              onChange={(e) => setVideoPrompt(e.target.value)}
              rows={3}
              placeholder="e.g. Model walks briskly down an athletic runway, cinematic tracking shot, dynamic camera orbit, highlighting jersey fabric and logo"
              className={`w-full rounded-2xl border p-3 text-xs focus:outline-none transition-colors ${isLight
                ? 'border-gray-300 bg-gray-50 text-gray-900 placeholder:text-gray-400 focus:bg-white focus:border-gray-400'
                : 'border-white/10 bg-black/50 text-white placeholder:text-white/25 focus:border-white/40'
                }`}
            />

            {/* Smart Motion Preset Pills */}
            <div className="mt-2 flex flex-wrap gap-1.5">
              {[
                { label: 'Dynamic Track Sprint', text: 'Athlete in full dynamic sprint, powerful strides down track, dynamic low tracking camera' },
                { label: 'Fashion Runway Walk', text: 'Model walks briskly down fashion runway, graceful turn at edge, crisp fabric drape' },
                { label: '360° Studio Orbit', text: 'Smooth 360-degree camera orbit revealing front, back, and athletic details seamlessly' },
                { label: 'Logo & Insignia Zoom', text: 'Smooth steady camera glide zooming in on the chest Shiv-Naresh insignia and technical activewear stitching' },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => setVideoPrompt(preset.text)}
                  className={`text-[10px] font-medium rounded-lg px-2 py-1 transition cursor-pointer border ${isLight
                    ? 'border-gray-200 bg-gray-100 text-gray-700 hover:bg-gray-200'
                    : 'border-white/10 bg-white/5 text-white/70 hover:bg-white/10 hover:text-white'
                    }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          {/* Step 3: Aspect Ratio / Size Options with Purposes */}
          <div>
            <label className={`text-[11px] uppercase tracking-wider block mb-1.5 ${isLight ? 'text-gray-500' : 'text-white/40'}`}>
              3 &middot; Aspect Ratio & Format Purpose
            </label>
            <div className="grid grid-cols-2 gap-2">
              {ASPECT_RATIOS.map((item) => {
                const active = aspectRatio === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setAspectRatio(item.id as typeof aspectRatio)}
                    className={`rounded-2xl border p-3 text-left transition-all ${active
                      ? isLight
                        ? 'border-[#e5373f] bg-red-50/60 ring-2 ring-[#e5373f]/20'
                        : 'border-[#e5373f] bg-[#e5373f]/10 ring-2 ring-[#e5373f]/30'
                      : isLight
                        ? 'border-gray-200 bg-gray-50 hover:border-gray-300'
                        : 'border-white/10 bg-black/40 hover:border-white/25'
                      }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-base">{item.icon}</span>
                      <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${active ? 'bg-[#e5373f] text-white' : (isLight ? 'bg-gray-200 text-gray-700' : 'bg-white/10 text-white/60')
                        }`}>
                        {item.id}
                      </span>
                    </div>
                    <p className={`mt-1.5 text-xs font-bold ${isLight ? 'text-gray-900' : 'text-white'}`}>{item.label}</p>
                    <p className={`mt-0.5 text-[10px] leading-tight ${isLight ? 'text-gray-500' : 'text-white/40'}`}>{item.purpose}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Step 4: Duration & Credit Consumption Selector */}
          <div>
            <label className={`text-[11px] uppercase tracking-wider block mb-1.5 ${isLight ? 'text-gray-500' : 'text-white/40'}`}>
              4 &middot; Duration (Credit Consumption)
            </label>
            <div className={`grid grid-cols-2 gap-2 rounded-2xl border p-1 ${isLight ? 'border-gray-200 bg-gray-100' : 'border-white/10 bg-black/50'}`}>
              <button
                type="button"
                onClick={() => setDuration(5)}
                className={`rounded-xl py-2.5 px-3 text-xs font-semibold transition-all text-center ${duration === 5
                  ? isLight ? 'bg-white text-gray-900 shadow-sm font-bold ring-1 ring-gray-300' : 'bg-white text-gray-900 font-bold'
                  : isLight ? 'text-gray-600 hover:text-gray-900' : 'text-white/60 hover:text-white'
                  }`}
              >
                <span className="block text-xs font-bold">5 Seconds</span>
                <span className="inline-block mt-0.5 text-[10px] font-bold text-emerald-500 bg-emerald-500/10 px-2 py-0.5 rounded-full">
                  Standard Clip
                </span>
              </button>
              <button
                type="button"
                onClick={() => setDuration(10)}
                className={`rounded-xl py-2.5 px-3 text-xs font-semibold transition-all text-center ${duration === 10
                  ? isLight ? 'bg-white text-gray-900 shadow-sm font-bold ring-1 ring-gray-300' : 'bg-white text-gray-900 font-bold'
                  : isLight ? 'text-gray-600 hover:text-gray-900' : 'text-white/60 hover:text-white'
                  }`}
              >
                <span className="block text-xs font-bold">10 Seconds</span>
                <span className="inline-block mt-0.5 text-[10px] font-bold text-emerald-500 bg-emerald-500/10 px-2 py-0.5 rounded-full">
                  Extended Runway
                </span>
              </button>
            </div>
            <p className={`mt-1.5 text-[10px] ${isLight ? 'text-gray-500' : 'text-white/40'}`}>
              High-definition motion synthesis: technical activewear and brand typography preservation guaranteed.
            </p>
          </div>

          {/* Credit & Quota Status */}
          <div className={`rounded-xl border p-3 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 text-xs ${isLight ? 'border-gray-200 bg-gray-50 text-gray-700' : 'border-white/10 bg-black/40 text-white/70'
            }`}>
            <div>
              <span>Account balance: <strong className={isLight ? 'text-amber-950 font-semibold' : 'text-amber-500'}>{userCredits} credits</strong></span>
              <span className="block text-[10px] text-emerald-500 font-medium mt-0.5">
                ✓ Fixed price: {videoCreditCost} credits only. Zero extra charge for multiple angles.
              </span>
            </div>
            <span className="rounded-full bg-[#C9A468]/15 px-2.5 py-0.5 text-[10px] font-semibold text-[#E7CFA4] border border-[#C9A468]/40">
              Video quota: {videosGenerated} / {maxVideos > 0 ? maxVideos : 'Unlimited'}
            </span>
          </div>

          {/* Primary Generate Button in Video Section */}
          <button
            type="button"
            onClick={() => handleInitiateClick(false)}
            disabled={isBusy || isLocked || isLimitReached || !hasEnoughCredits}
            className={`w-full rounded-full py-3 text-xs font-semibold uppercase tracking-wider transition-all shadow-sm ${isBusy
              ? isLight ? 'cursor-wait bg-gray-300 text-gray-700' : 'cursor-wait bg-gray-700 text-white opacity-80'
              : isLocked
                ? isLight ? 'cursor-not-allowed bg-rose-100 text-rose-700 border border-rose-300' : 'cursor-not-allowed bg-rose-600/30 text-rose-300 border border-rose-500/30'
                : isLimitReached
                  ? isLight ? 'cursor-not-allowed bg-[#C9A468]/20 text-[#E7CFA4] border border-[#C9A468]/40' : 'cursor-not-allowed bg-[#C9A468] text-[#E7CFA4] border border-[#C9A468]/40'
                  : !hasEnoughCredits
                    ? isLight ? 'cursor-not-allowed bg-amber-100 text-amber-800 border border-amber-400 font-bold' : 'cursor-not-allowed bg-amber-500/20 text-amber-300 border border-amber-500/40'
                    : 'bg-[#e5373f] text-white shadow-[#e5373f]/25 hover:bg-[#d42d35]'
              }`}
          >
            {isBusy
              ? 'Generation in progress…'
              : isLocked
                ? 'Credits locked by administrator'
                : isLimitReached
                  ? `Monthly video quota reached (${videosGenerated}/${maxVideos})`
                  : !hasEnoughCredits
                    ? `Insufficient credits (requires ${videoCreditCost})`
                    : `Generate ${duration}s fashion video (${videoCreditCost} credits fixed)`}
          </button>

          {error && (
            <p className={`rounded-xl border p-3 text-center text-xs ${isLight ? 'border-red-300 bg-red-50 text-red-700' : 'border-red-500/30 bg-red-500/10 text-red-400'
              }`}>
              {error}
            </p>
          )}
        </div>

        {/* Video Preview Canvas */}
        <div className={`flex flex-col items-center justify-center rounded-2xl border p-8 text-center ${isLight ? 'border-gray-200 bg-white shadow-sm' : 'border-white/10 bg-black/50'
          }`}>
          {videoResult ? (
            <div className="space-y-4 w-full max-w-sm">
              <video
                src={videoResult}
                controls
                autoPlay
                loop
                playsInline
                className={`w-full rounded-2xl object-cover shadow-2xl border border-white/20 mx-auto ${aspectRatio === '16:9' ? 'aspect-[16/9]' : aspectRatio === '1:1' ? 'aspect-square' : aspectRatio === '4:5' ? 'aspect-[4/5]' : 'aspect-[9/16]'
                  }`}
              />
              <div className="flex flex-col gap-2">
                <a
                  href={videoResult}
                  download={`shivnaresh-${duration}s-video.mp4`}
                  className="inline-flex items-center justify-center gap-2 rounded-full bg-emerald-600 px-6 py-2.5 text-xs font-semibold uppercase tracking-wider text-white hover:bg-emerald-500 shadow-sm transition-all"
                >
                  Download 1080p MP4
                </a>
                <button
                  type="button"
                  onClick={() => setIsVideoEditOpen(!isVideoEditOpen)}
                  className={`inline-flex items-center justify-center gap-2 rounded-full border px-6 py-2.5 text-xs font-semibold uppercase tracking-wider transition-all shadow-sm ${isVideoEditOpen
                    ? 'bg-[#e5373f] text-white border-[#e5373f]'
                    : isLight
                      ? 'border-[#e5373f] text-[#e5373f] hover:bg-[#e5373f] hover:text-white'
                      : 'border-[#e5373f]/60 text-[#ff9aa0] hover:border-[#e5373f] hover:text-white'
                    }`}
                >
                  {isVideoEditOpen ? 'Close video edit' : 'Edit this video'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setVideoResult(null);
                    setIsVideoEditOpen(false);
                  }}
                  className={`text-[11px] underline ${isLight ? 'text-gray-500 hover:text-gray-900' : 'text-white/40 hover:text-white'}`}
                >
                  Generate another clip
                </button>
              </div>

              {/* POST-VIDEO EDIT PANEL */}
              {isVideoEditOpen && (
                <div className={`mt-4 rounded-2xl border p-4 text-left space-y-3 transition-all ${isLight ? 'border-gray-200 bg-gray-50 text-gray-900' : 'border-white/10 bg-black/60 text-white'
                  }`}>
                  <div className="flex items-center justify-between border-b pb-2 border-current/10">
                    <div className="flex items-center gap-2">
                      <Film className="h-4 w-4 text-current/70" />
                      <div>
                        <h4 className="text-xs font-semibold uppercase tracking-wider">Video edit studio</h4>
                        <p className="text-[10px] opacity-60">
                          Takes generated video as reference ({duration}s · {videoCreditCost} credits)
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsVideoEditOpen(false)}
                      className="text-xs opacity-50 hover:opacity-100 p-1"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider opacity-60 mb-1">
                      Video Modification Instructions (Prompt)
                    </label>
                    <textarea
                      value={videoEditPrompt}
                      onChange={(e) => setVideoEditPrompt(e.target.value)}
                      rows={2}
                      placeholder="e.g. Add subtle camera orbit, enhance stadium lighting on track, highlight brand insignia"
                      className={`w-full rounded-xl border p-2.5 text-xs focus:outline-none transition-colors ${isLight
                        ? 'bg-white border-gray-300 text-gray-900 placeholder:text-gray-400 focus:border-gray-500'
                        : 'bg-black/50 border-white/10 text-white placeholder:text-white/30 focus:border-white/40'
                        }`}
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider opacity-60 mb-1">
                      Optional: Upload Replacement Garment / Overlay Image
                    </label>
                    <input
                      ref={videoEditFileInput}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        const { dataUrl } = await compressImageForUpload(file);
                        setVideoEditRefImage(dataUrl);
                      }}
                    />
                    {videoEditRefImage ? (
                      <div className="flex items-center justify-between rounded-xl border border-white/10 p-2 bg-black/20">
                        <div className="flex items-center gap-2">
                          <img src={videoEditRefImage} alt="Ref" className="h-10 w-8 rounded object-cover" />
                          <span className="text-xs text-emerald-400 font-semibold">Overlay image loaded</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setVideoEditRefImage(null)}
                          className="text-xs text-rose-400 hover:underline"
                        >
                          Remove
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => videoEditFileInput.current?.click()}
                        className={`w-full rounded-xl border border-dashed p-2 text-center text-xs transition ${isLight ? 'border-gray-300 bg-white hover:border-gray-400 text-gray-700' : 'border-white/20 bg-black/20 hover:border-white/40 text-white/70'
                          }`}
                      >
                        + Add Overlay / Reference Image (Optional)
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => handleInitiateClick(true)}
                    disabled={isBusy || isLocked || isLimitReached || !hasEnoughCredits}
                    className="w-full rounded-full bg-[#e5373f] hover:bg-[#d42d35] text-white py-2.5 text-xs font-semibold uppercase tracking-wider transition shadow-sm disabled:opacity-50"
                  >
                    Generate video edit ({duration}s &middot; {videoCreditCost} credits)
                  </button>
                </div>
              )}
            </div>
          ) : busy ? (
            <div className="w-full max-w-sm p-6 text-center">
              <div className="mx-auto h-12 w-12 animate-spin rounded-full border-3 border-rose-500/20 border-t-rose-500 mb-4" />
              <p className={`text-sm font-bold ${isLight ? 'text-gray-900' : 'text-white'}`}>{progressLabel || 'Rendering Video…'}</p>
              <p className={`text-xs mt-1 font-mono ${isLight ? 'text-gray-500' : 'text-white/40'}`}>Elapsed: {fmtTime(elapsedSec)}</p>
              <div className={`mt-4 h-2 w-full overflow-hidden rounded-full ${isLight ? 'bg-gray-100' : 'bg-white/10'}`}>
                <div
                  className="h-full rounded-full transition-all duration-700 ease-out bg-[#e5373f]"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          ) : (
            <div className={`relative w-64 overflow-hidden rounded-2xl border border-white/15 bg-black/80 flex items-center justify-center shadow-2xl ${aspectRatio === '16:9' ? 'aspect-[16/9]' : aspectRatio === '1:1' ? 'aspect-square' : aspectRatio === '4:5' ? 'aspect-[4/5]' : 'aspect-[9/16]'
              }`}>
              {videoImg ? (
                <img src={videoImg} alt="Preview" className="h-full w-full object-cover opacity-60" />
              ) : (
                <div className="text-white/30 text-center p-4">
                  <Film className="h-8 w-8 mx-auto mb-2 text-white/30" />
                  <span className="text-xs">Video Canvas ({aspectRatio})</span>
                </div>
              )}
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]">
                <span className="rounded-full bg-white/20 p-3 text-white text-xs">▶</span>
                <p className="mt-3 text-xs font-bold text-white uppercase tracking-wider">Preview Reel</p>
                <p className="text-[10px] text-amber-300 mt-1 font-semibold">{duration}s &middot; {videoCreditCost} Credits ({aspectRatio})</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ================================================================
   Split Compare Studio (Synchronized Dual 1807×3000 Viewer & Curtain Slider)
   ================================================================ */
function CompareStudio({
  cloth,
  selectedClothes,
  classifiedGarments,
  previousGarments = [],
  userGenerations,
  fivePoseItems,
  isLight,
  onClose,
  onSetCloth,
}: {
  cloth: Pick;
  selectedClothes: Array<{ url: string; preview?: string; name: string }>;
  classifiedGarments: ClassifiedGarment[];
  previousGarments?: Array<{ url: string; name: string }>;
  userGenerations: UserGeneration[];
  fivePoseItems: PoseItem[];
  isLight: boolean;
  onClose: () => void;
  onSetCloth?: (c: Pick) => void;
}) {
  const refCandidates: Array<{ url: string; name: string; label: string }> = [];
  if (cloth?.url) {
    refCandidates.push({ url: cloth.preview || cloth.url, name: cloth.name || 'Active Garment', label: 'Active Reference' });
  }
  selectedClothes.forEach((c, idx) => {
    const u = c.preview || c.url;
    if (u && !refCandidates.some((r) => r.url === u)) {
      refCandidates.push({ url: u, name: c.name || `Garment ${idx + 1}`, label: `Garment ${idx + 1}` });
    }
  });
  classifiedGarments.forEach((g) => {
    const u = g.preview || g.url;
    if (u && !refCandidates.some((r) => r.url === u)) {
      refCandidates.push({ url: u, name: g.name || g.role, label: `${g.role}` });
    }
  });
  if (Array.isArray(previousGarments)) {
    previousGarments.forEach((pg, idx) => {
      if (pg.url && !refCandidates.some((r) => r.url === pg.url)) {
        refCandidates.push({
          url: pg.url,
          name: pg.name || `Garment Library #${idx + 1}`,
          label: pg.name ? pg.name.slice(0, 20) : `Library #${idx + 1}`,
        });
      }
    });
  }

  const renderCandidates: Array<{ url: string; name: string; label: string }> = [];
  fivePoseItems.filter((p) => p.status === 'completed' && p.url).forEach((p, idx) => {
    renderCandidates.push({ url: p.url!, name: p.id || `Studio Render ${idx + 1}`, label: `Pose #${idx + 1}` });
  });
  userGenerations.forEach((g, idx) => {
    const targetUrl = g.outputUrl || g.url || g.highResUrl;
    if (targetUrl && !renderCandidates.some((r) => r.url === targetUrl)) {
      renderCandidates.push({
        url: targetUrl,
        name: g.title || g.prompt || `My Set #${idx + 1}`,
        label: g.isManualUpload ? 'Uploaded Asset' : (g.prompt ? g.prompt.slice(0, 24) : `My Set #${idx + 1}`),
      });
    }
  });

  const [brokenUrls, setBrokenUrls] = useState<Set<string>>(loadCleanedBrokenUrls);

  const markUrlBroken = (url: string) => {
    if (!url) return;
    setBrokenUrls((prev) => persistBrokenUrl(prev, url));
    // Immediately auto-advance if current selection failed
    if (leftUrl === url) {
      const next = refCandidates.find((c) => c.url !== url && !brokenUrls.has(c.url));
      if (next) {
        setLeftUrl(next.url);
        setLeftName(next.name);
      }
    }
    if (rightUrl === url) {
      const next = renderCandidates.find((c) => c.url !== url && !brokenUrls.has(c.url));
      if (next) {
        setRightUrl(next.url);
        setRightName(next.name);
      }
    }
  };

  const visibleRefCandidates = refCandidates.filter((c) => !brokenUrls.has(c.url));
  const visibleRenderCandidates = renderCandidates.filter((c) => !brokenUrls.has(c.url));

  const [leftUrl, setLeftUrl] = useState<string>(() => visibleRefCandidates[0]?.url || (refCandidates[0]?.url || (userGenerations[0]?.url || '')));
  const [leftName, setLeftName] = useState<string>(() => visibleRefCandidates[0]?.name || (refCandidates[0]?.name || 'Reference Garment'));
  const [rightUrl, setRightUrl] = useState<string>(() => visibleRenderCandidates[0]?.url || (renderCandidates[0]?.url || (refCandidates[1]?.url || '')));
  const [rightName, setRightName] = useState<string>(() => visibleRenderCandidates[0]?.name || (renderCandidates[0]?.name || 'Generated Render'));

  useEffect(() => {
    if (leftUrl && brokenUrls.has(leftUrl)) {
      const next = visibleRefCandidates[0];
      if (next) {
        setLeftUrl(next.url);
        setLeftName(next.name);
      }
    }
  }, [leftUrl, brokenUrls, visibleRefCandidates]);

  useEffect(() => {
    if (rightUrl && brokenUrls.has(rightUrl)) {
      const next = visibleRenderCandidates[0];
      if (next) {
        setRightUrl(next.url);
        setRightName(next.name);
      }
    }
  }, [rightUrl, brokenUrls, visibleRenderCandidates]);

  const [compareMode, setCompareMode] = useState<'split' | 'curtain'>('split');
  const [curtainPos, setCurtainPos] = useState<number>(50); // percentage 0-100%

  const [zoom, setZoom] = useState<number>(1.0);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isSynced, setIsSynced] = useState<boolean>(false);

  const [leftPan, setLeftPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [rightPan, setRightPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [leftZoom, setLeftZoom] = useState<number>(1.0);
  const [rightZoom, setRightZoom] = useState<number>(1.0);

  const [leftRotation, setLeftRotation] = useState<number>(0);
  const [rightRotation, setRightRotation] = useState<number>(0);
  const [isExporting, setIsExporting] = useState<boolean>(false);

  const refUploadInputRef = useRef<HTMLInputElement>(null);
  const renderUploadInputRef = useRef<HTMLInputElement>(null);
  const curtainContainerRef = useRef<HTMLDivElement>(null);

  const isDraggingRef = useRef<boolean>(false);
  const dragPaneRef = useRef<'left' | 'right' | 'curtain' | null>(null);
  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number }>({ x: 0, y: 0, panX: 0, panY: 0 });

  const activeLeftZoom = isSynced ? zoom : leftZoom;
  const activeRightZoom = isSynced ? zoom : rightZoom;
  const activeLeftPan = isSynced ? pan : leftPan;
  const activeRightPan = isSynced ? pan : rightPan;

  const setSynchronizedZoom = (val: number) => {
    const bounded = Math.min(5.0, Math.max(1.0, Number(val.toFixed(2))));
    setZoom(bounded);
    setLeftZoom(bounded);
    setRightZoom(bounded);
  };

  const handleMouseDown = (e: React.MouseEvent, pane: 'left' | 'right' | 'curtain') => {
    e.preventDefault();
    isDraggingRef.current = true;
    dragPaneRef.current = pane;
    const basePan = isSynced || pane === 'curtain' ? pan : (pane === 'left' ? leftPan : rightPan);
    dragStartRef.current = { x: e.clientX, y: e.clientY, panX: basePan.x, panY: basePan.y };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isDraggingRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    const nextPan = { x: dragStartRef.current.panX + dx, y: dragStartRef.current.panY + dy };

    if (isSynced || dragPaneRef.current === 'curtain') {
      setPan(nextPan);
      setLeftPan(nextPan);
      setRightPan(nextPan);
    } else if (dragPaneRef.current === 'left') {
      setLeftPan(nextPan);
    } else if (dragPaneRef.current === 'right') {
      setRightPan(nextPan);
    }
  };

  const handleMouseUp = () => {
    isDraggingRef.current = false;
    dragPaneRef.current = null;
  };

  const handleWheel = (e: React.WheelEvent, pane?: 'left' | 'right') => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 0.88;
    if (isSynced || !pane) {
      setZoom((prev) => {
        const next = Math.min(5.0, Math.max(1.0, Number((prev * factor).toFixed(2))));
        setLeftZoom(next);
        setRightZoom(next);
        return next;
      });
    } else if (pane === 'left') {
      setLeftZoom((prev) => Math.min(5.0, Math.max(1.0, Number((prev * factor).toFixed(2)))));
    } else {
      setRightZoom((prev) => Math.min(5.0, Math.max(1.0, Number((prev * factor).toFixed(2)))));
    }
  };

  const handleTouchStart = (e: React.TouchEvent, pane: 'left' | 'right' | 'curtain') => {
    if (e.touches.length === 1) {
      isDraggingRef.current = true;
      dragPaneRef.current = pane;
      const basePan = isSynced || pane === 'curtain' ? pan : (pane === 'left' ? leftPan : rightPan);
      dragStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, panX: basePan.x, panY: basePan.y };
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!isDraggingRef.current || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - dragStartRef.current.x;
    const dy = e.touches[0].clientY - dragStartRef.current.y;
    const nextPan = { x: dragStartRef.current.panX + dx, y: dragStartRef.current.panY + dy };
    if (isSynced || dragPaneRef.current === 'curtain') {
      setPan(nextPan);
      setLeftPan(nextPan);
      setRightPan(nextPan);
    } else if (dragPaneRef.current === 'left') {
      setLeftPan(nextPan);
    } else if (dragPaneRef.current === 'right') {
      setRightPan(nextPan);
    }
  };

  const handleTouchEnd = () => {
    isDraggingRef.current = false;
    dragPaneRef.current = null;
  };

  const handleManualRefUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    try {
      const standardized = await prepareAndStandardizeImage(file);
      setLeftUrl(standardized.dataUrl);
      setLeftName(`Upload: ${file.name}`);
      if (onSetCloth) {
        onSetCloth({ url: standardized.dataUrl, preview: standardized.dataUrl, name: file.name });
      }
    } catch {
      const reader = new FileReader();
      reader.onload = (evt) => {
        if (typeof evt.target?.result === 'string') {
          setLeftUrl(evt.target.result);
          setLeftName(`Upload: ${file.name}`);
        }
      };
      reader.readAsDataURL(file);
    }
  };

  const handleManualRenderUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    try {
      const standardized = await prepareAndStandardizeImage(file);
      setRightUrl(standardized.dataUrl);
      setRightName(`Upload: ${file.name}`);
    } catch {
      const reader = new FileReader();
      reader.onload = (evt) => {
        if (typeof evt.target?.result === 'string') {
          setRightUrl(evt.target.result);
          setRightName(`Upload: ${file.name}`);
        }
      };
      reader.readAsDataURL(file);
    }
  };

  const handleResetZoomPan = () => {
    setZoom(1.0);
    setPan({ x: 0, y: 0 });
    setLeftZoom(1.0);
    setRightZoom(1.0);
    setLeftPan({ x: 0, y: 0 });
    setRightPan({ x: 0, y: 0 });
    setLeftRotation(0);
    setRightRotation(0);
    setCurtainPos(50);
  };

  const handleExportComparison = async () => {
    if (!leftUrl && !rightUrl) return;
    setIsExporting(true);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 3614;
      canvas.height = 3000;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D unavailable');

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 3614, 3000);

      const loadImage = (src: string) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error('Image load failed'));
          img.src = src;
        });

      if (leftUrl) {
        try {
          const imgL = await loadImage(leftUrl);
          ctx.drawImage(imgL, 0, 0, 1807, 3000);
        } catch { }
      }
      if (rightUrl) {
        try {
          const imgR = await loadImage(rightUrl);
          ctx.drawImage(imgR, 1807, 0, 1807, 3000);
        } catch { }
      }

      ctx.strokeStyle = '#e5373f';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(1807, 0);
      ctx.lineTo(1807, 3000);
      ctx.stroke();

      canvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `shivnaresh-split-comparison-${Date.now()}.png`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      }, 'image/png');
    } catch (err: any) {
      alert(err?.message || 'Export comparison failed');
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div
      className="mx-auto max-w-6xl px-4 sm:px-6 py-6 space-y-5"
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      {/* Header Bar */}
      <div className={`p-4 rounded-2xl border transition shadow-sm flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4 ${isLight ? 'bg-white border-gray-200' : 'bg-white/[0.03] border-white/10'
        }`}>
        <div>
          <div className="flex items-center gap-2">
            <span className="p-1.5 rounded-lg bg-[#e5373f]/15 text-[#e5373f]">
              <Columns className="w-4 h-4" />
            </span>
            <h2 className={`text-base font-bold tracking-tight ${isLight ? 'text-gray-900' : 'text-white'}`}>
              Compare Studio &middot; Precision Inspection
            </h2>
            <span className="rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-bold text-emerald-400">
              1807×3000 Ultra-HD
            </span>
          </div>
          <p className={`text-xs mt-0.5 ${isLight ? 'text-gray-500' : 'text-white/60'}`}>
            Dual fabric texture, seam stitching, and leaping athlete logo fidelity inspection with synchronized zoom &amp; pan.
          </p>
        </div>

        {/* Global Toolbar Controls */}
        <div className="flex items-center gap-2 flex-wrap w-full lg:w-auto justify-end">
          {/* Comparison Mode Selector */}
          <div className="flex items-center rounded-xl border p-0.5 border-white/10 bg-white/5">
            <button
              type="button"
              onClick={() => setCompareMode('split')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${compareMode === 'split' ? 'bg-[#e5373f] text-white shadow' : 'text-white/60 hover:text-white'
                }`}
              title="Side-by-Side Dual 1807×3000 Viewports"
            >
              Dual Split View
            </button>
            <button
              type="button"
              onClick={() => setCompareMode('curtain')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${compareMode === 'curtain' ? 'bg-[#e5373f] text-white shadow' : 'text-white/60 hover:text-white'
                }`}
              title="Before / After Sliding Curtain Divider"
            >
              Curtain Slider
            </button>
          </div>

          {/* Sync Lock Toggle */}
          <button
            type="button"
            onClick={() => setIsSynced((s) => !s)}
            className={`px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${isSynced
              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
              : isLight
                ? 'bg-gray-100 border-gray-300 text-gray-700 hover:bg-gray-200'
                : 'bg-white/5 border-white/10 text-white/70 hover:bg-white/10'
              }`}
            title={isSynced ? 'Simultaneous zoom & pan enabled across both viewports' : 'Independent zoom & pan enabled'}
          >
            {isSynced ? <Lock className="w-3.5 h-3.5 text-emerald-400" /> : <Unlock className="w-3.5 h-3.5 text-amber-400" />}
            <span>{isSynced ? 'Synced Zoom' : 'Independent'}</span>
          </button>

          {/* Clean Dead Cache Button */}
          <button
            type="button"
            onClick={async () => {
              try {
                localStorage.removeItem('sn_broken_urls');
                setBrokenUrls(new Set());
                await api.cleanBrokenCache().catch(() => { });
                alert('Dead image cache purged successfully.');
              } catch {
                alert('Cache refreshed.');
              }
            }}
            className={`px-2.5 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1 transition cursor-pointer ${isLight ? 'bg-gray-100 border-gray-300 text-gray-700 hover:bg-gray-200' : 'bg-white/5 border-white/10 text-white/70 hover:bg-white/10'
              }`}
            title="Clean dead image links & purge cache"
          >
            <RefreshCw className="w-3.5 h-3.5 text-blue-400" />
            <span className="hidden sm:inline">Clean Cache</span>
          </button>

          {/* Synchronized Zoom Slider & Controls */}
          <div className={`flex items-center rounded-xl border px-2.5 py-1 gap-2 ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/10 bg-white/5'
            }`}>
            <button
              type="button"
              onClick={() => setSynchronizedZoom(activeLeftZoom - 0.25)}
              className="p-1 rounded text-white/70 hover:text-white transition cursor-pointer"
              title="Zoom Out"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <input
              type="range"
              min="100"
              max="500"
              step="10"
              value={Math.round(activeLeftZoom * 100)}
              onChange={(e) => setSynchronizedZoom(Number(e.target.value) / 100)}
              className="w-20 sm:w-28 accent-[#e5373f] cursor-pointer"
              title="Simultaneous Zoom Slider (100% to 500%)"
            />
            <span className="font-mono text-xs font-bold w-12 text-center text-emerald-400">
              {Math.round(activeLeftZoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setSynchronizedZoom(activeLeftZoom + 0.25)}
              className="p-1 rounded text-white/70 hover:text-white transition cursor-pointer"
              title="Zoom In"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleResetZoomPan}
              className="p-1 rounded text-white/50 hover:text-white transition cursor-pointer ml-0.5"
              title="Reset Zoom & Pan to 100%"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Zoom Presets */}
          <div className="hidden sm:flex items-center gap-1">
            {[1, 1.5, 2, 3].map((val) => (
              <button
                key={val}
                type="button"
                onClick={() => setSynchronizedZoom(val)}
                className={`px-2 py-1 rounded-lg text-[10px] font-bold border transition cursor-pointer ${Math.abs(activeLeftZoom - val) < 0.05
                  ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300'
                  : 'border-white/10 text-white/60 hover:text-white hover:bg-white/5'
                  }`}
              >
                {val * 100}%
              </button>
            ))}
          </div>

          {/* Export Comparison Button */}
          <button
            type="button"
            disabled={isExporting}
            onClick={handleExportComparison}
            className="px-3.5 py-1.5 rounded-xl bg-[#e5373f] hover:bg-[#d42d35] text-white text-xs font-bold flex items-center gap-1.5 transition shadow cursor-pointer disabled:opacity-50"
            title="Download full 3614×3000 side-by-side comparison proof sheet"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{isExporting ? 'Exporting…' : 'Export'}</span>
          </button>

          {/* Close Studio Button */}
          <button
            type="button"
            onClick={onClose}
            className={`p-2 rounded-xl border transition cursor-pointer ${isLight ? 'border-gray-300 bg-gray-100 hover:bg-gray-200 text-gray-700' : 'border-white/10 bg-white/5 hover:bg-white/10 text-white'
              }`}
            title="Return to Studio Canvas"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Candidate Selectors: Visual Thumbnail Strips */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* LEFT SELECTOR: Reference Garments (Visual Thumbnails) */}
        <div className={`p-3.5 rounded-2xl border transition shadow-sm space-y-2 ${isLight ? 'bg-white border-gray-200' : 'bg-white/[0.02] border-white/10'
          }`}>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-[#C9A468]" />
              <span className={`text-xs font-bold uppercase tracking-wider ${isLight ? 'text-gray-900' : 'text-white'}`}>
                1. Reference Garment ({visibleRefCandidates.length})
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                ref={refUploadInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleManualRefUpload}
              />
              <button
                type="button"
                onClick={() => refUploadInputRef.current?.click()}
                className={`px-2.5 py-1 rounded-lg border text-xs flex items-center gap-1 transition cursor-pointer ${isLight ? 'border-gray-300 bg-gray-50 hover:bg-gray-100 text-gray-700' : 'border-white/10 bg-white/5 hover:bg-white/10 text-white'
                  }`}
                title="Upload manual reference photo"
              >
                <Upload className="w-3 h-3 text-[#e5373f]" />
                <span className="text-[10px] font-semibold">+ Upload Photo</span>
              </button>
              <button
                type="button"
                onClick={() => setLeftRotation((r) => (r + 90) % 360)}
                className={`p-1.5 rounded-lg border text-xs transition cursor-pointer ${isLight ? 'border-gray-300 bg-gray-50 hover:bg-gray-100 text-gray-700' : 'border-white/10 bg-white/5 hover:bg-white/10 text-white'
                  }`}
                title="Rotate 90° clockwise"
              >
                <RotateCw className="w-3 h-3" />
              </button>
            </div>
          </div>

          {/* Visual Cards Strip */}
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1">
            {visibleRefCandidates.map((c, idx) => (
              <button
                key={c.url || idx}
                type="button"
                onClick={() => { setLeftUrl(c.url); setLeftName(c.name); }}
                className={`shrink-0 w-16 h-22 sm:w-20 sm:h-28 rounded-xl border overflow-hidden relative group transition-all text-left cursor-pointer ${leftUrl === c.url
                  ? 'border-[#C9A468]/40 ring-2 ring-[#C9A468]/50 shadow-lg scale-105'
                  : isLight ? 'border-gray-200 bg-white hover:border-[#C9A468]/40' : 'border-white/10 bg-black/40 hover:border-white/30'
                  }`}
                title={c.name}
              >
                <img
                  src={c.url}
                  alt={c.name}
                  onError={(e) => {
                    markUrlBroken(c.url);
                    (e.currentTarget.closest('button') as HTMLElement)?.style.setProperty('display', 'none');
                  }}
                  className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                />
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/50 to-transparent p-1 pt-3">
                  <p className="text-[9px] font-bold text-white truncate leading-tight text-center">{c.label}</p>
                </div>
                {leftUrl === c.url && (
                  <span className="absolute top-1 right-1 w-4 h-4 rounded-full bg-[#C9A468] text-white flex items-center justify-center text-[10px] font-bold shadow">
                    ✓
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        {/* RIGHT SELECTOR: AI Renders / My Sets (Visual Thumbnails) */}
        <div className={`p-3.5 rounded-2xl border transition shadow-sm space-y-2 ${isLight ? 'bg-white border-gray-200' : 'bg-white/[0.02] border-white/10'
          }`}>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
              <span className={`text-xs font-bold uppercase tracking-wider ${isLight ? 'text-gray-900' : 'text-white'}`}>
                2. AI Render / My Sets ({visibleRenderCandidates.length})
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                ref={renderUploadInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleManualRenderUpload}
              />
              <button
                type="button"
                onClick={() => renderUploadInputRef.current?.click()}
                className={`px-2.5 py-1 rounded-lg border text-xs flex items-center gap-1 transition cursor-pointer ${isLight ? 'border-gray-300 bg-gray-50 hover:bg-gray-100 text-gray-700' : 'border-white/10 bg-white/5 hover:bg-white/10 text-white'
                  }`}
                title="Upload manual render photo"
              >
                <Upload className="w-3 h-3 text-[#e5373f]" />
                <span className="text-[10px] font-semibold">+ Upload Photo</span>
              </button>
              <button
                type="button"
                onClick={() => setRightRotation((r) => (r + 90) % 360)}
                className={`p-1.5 rounded-lg border text-xs transition cursor-pointer ${isLight ? 'border-gray-300 bg-gray-50 hover:bg-gray-100 text-gray-700' : 'border-white/10 bg-white/5 hover:bg-white/10 text-white'
                  }`}
                title="Rotate 90° clockwise"
              >
                <RotateCw className="w-3 h-3" />
              </button>
            </div>
          </div>

          {/* Visual Cards Strip */}
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1">
            {visibleRenderCandidates.map((c, idx) => (
              <button
                key={c.url || idx}
                type="button"
                onClick={() => { setRightUrl(c.url); setRightName(c.name); }}
                className={`shrink-0 w-16 h-22 sm:w-20 sm:h-28 rounded-xl border overflow-hidden relative group transition-all text-left cursor-pointer ${rightUrl === c.url
                  ? 'border-emerald-500 ring-2 ring-emerald-500/60 shadow-lg scale-105'
                  : isLight ? 'border-gray-200 bg-white hover:border-emerald-400' : 'border-white/10 bg-black/40 hover:border-white/30'
                  }`}
                title={c.name}
              >
                <img
                  src={c.url}
                  alt={c.name}
                  onError={(e) => {
                    markUrlBroken(c.url);
                    (e.currentTarget.closest('button') as HTMLElement)?.style.setProperty('display', 'none');
                  }}
                  className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                />
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/50 to-transparent p-1 pt-3">
                  <p className="text-[9px] font-bold text-white truncate leading-tight text-center">{c.label}</p>
                </div>
                {rightUrl === c.url && (
                  <span className="absolute top-1 right-1 w-4 h-4 rounded-full bg-emerald-600 text-white flex items-center justify-center text-[10px] font-bold shadow">
                    ✓
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Main Comparison Viewport */}
      {compareMode === 'split' ? (
        /* DUAL SPLIT VIEWPORTS (Side by Side 1807×3000) */
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* LEFT VIEWPORT: Reference Garment */}
          <div className={`p-4 rounded-2xl border transition shadow-sm space-y-3 ${isLight ? 'bg-white border-gray-200' : 'bg-white/[0.02] border-white/10'
            }`}>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-bold text-[#E7CFA4]">Reference: {leftName}</span>
              <div className="flex items-center gap-1.5">
                <input
                  type="range"
                  min="100"
                  max="500"
                  step="10"
                  value={Math.round(activeLeftZoom * 100)}
                  onChange={(e) => {
                    const z = Number(e.target.value) / 100;
                    setLeftZoom(z);
                    if (isSynced) setZoom(z);
                  }}
                  className="w-16 sm:w-24 accent-[#C9A468] cursor-pointer"
                  title="Garment Zoom (100% to 500%)"
                />
                <button
                  type="button"
                  onClick={() => {
                    const z = Math.max(1.0, Number((activeLeftZoom - 0.25).toFixed(2)));
                    setLeftZoom(z);
                    if (isSynced) setZoom(z);
                  }}
                  className="p-1 rounded bg-white/10 hover:bg-white/20 text-white text-[10px] font-bold cursor-pointer"
                  title="Zoom Out Reference Garment"
                >
                  <ZoomOut className="w-3 h-3" />
                </button>
                <span className="text-[10px] font-mono font-bold text-[#E7CFA4] w-11 text-center">
                  {Math.round(activeLeftZoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const z = Math.min(5.0, Number((activeLeftZoom + 0.25).toFixed(2)));
                    setLeftZoom(z);
                    if (isSynced) setZoom(z);
                  }}
                  className="p-1 rounded bg-white/10 hover:bg-white/20 text-white text-[10px] font-bold cursor-pointer"
                  title="Zoom In Reference Garment"
                >
                  <ZoomIn className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => { setLeftZoom(1.0); setLeftPan({ x: 0, y: 0 }); }}
                  className="p-1 rounded bg-white/10 hover:bg-white/20 text-white/60 hover:text-white text-[10px] cursor-pointer"
                  title="Reset Reference Zoom & Pan"
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
              </div>
            </div>
            <div
              className="relative w-full aspect-[1807/3000] rounded-2xl overflow-hidden border border-white/10 bg-black/60 flex items-center justify-center select-none cursor-grab active:cursor-grabbing"
              onMouseDown={(e) => handleMouseDown(e, 'left')}
              onTouchStart={(e) => handleTouchStart(e, 'left')}
              onWheel={(e) => handleWheel(e, 'left')}
            >
              {leftUrl ? (
                <img
                  src={leftUrl}
                  alt={leftName}
                  onError={() => markUrlBroken(leftUrl)}
                  draggable={false}
                  style={{
                    transform: `translate(${activeLeftPan.x}px, ${activeLeftPan.y}px) scale(${activeLeftZoom}) rotate(${leftRotation}deg)`,
                    transformOrigin: 'center center',
                    transition: isDraggingRef.current ? 'none' : 'transform 0.08s ease-out',
                    maxWidth: '100%',
                    maxHeight: '100%',
                    objectFit: 'contain',
                  }}
                />
              ) : (
                <div className="text-center p-6 space-y-2 opacity-50">
                  <Camera className="w-8 h-8 mx-auto" />
                  <p className="text-xs">No reference image selected.</p>
                </div>
              )}
              <div className="absolute top-2 left-2 flex items-center gap-1.5 pointer-events-none">
                <span className="rounded-full bg-black/80 px-2.5 py-1 text-[10px] font-bold text-white truncate max-w-[200px]">
                  {leftName}
                </span>
                <span className="rounded-full bg-black/80 px-2 py-0.5 text-[9px] font-mono text-white/80">
                  {Math.round(activeLeftZoom * 100)}%
                </span>
              </div>
              <div className="absolute bottom-2 right-2 rounded-full bg-black/70 px-2 py-0.5 text-[9px] font-mono text-white/60 pointer-events-none">
                1807 × 3000
              </div>
            </div>
          </div>

          {/* RIGHT VIEWPORT: Generated Render */}
          <div className={`p-4 rounded-2xl border transition shadow-sm space-y-3 ${isLight ? 'bg-white border-gray-200' : 'bg-white/[0.02] border-white/10'
            }`}>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-bold text-emerald-400">Model Render: {rightName}</span>
              <div className="flex items-center gap-1.5">
                <input
                  type="range"
                  min="100"
                  max="500"
                  step="10"
                  value={Math.round(activeRightZoom * 100)}
                  onChange={(e) => {
                    const z = Number(e.target.value) / 100;
                    setRightZoom(z);
                    if (isSynced) setZoom(z);
                  }}
                  className="w-16 sm:w-24 accent-emerald-500 cursor-pointer"
                  title="Model Render Zoom (100% to 500%)"
                />
                <button
                  type="button"
                  onClick={() => {
                    const z = Math.max(1.0, Number((activeRightZoom - 0.25).toFixed(2)));
                    setRightZoom(z);
                    if (isSynced) setZoom(z);
                  }}
                  className="p-1 rounded bg-white/10 hover:bg-white/20 text-white text-[10px] font-bold cursor-pointer"
                  title="Zoom Out Model Render"
                >
                  <ZoomOut className="w-3 h-3" />
                </button>
                <span className="text-[10px] font-mono font-bold text-emerald-400 w-11 text-center">
                  {Math.round(activeRightZoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const z = Math.min(5.0, Number((activeRightZoom + 0.25).toFixed(2)));
                    setRightZoom(z);
                    if (isSynced) setZoom(z);
                  }}
                  className="p-1 rounded bg-white/10 hover:bg-white/20 text-white text-[10px] font-bold cursor-pointer"
                  title="Zoom In Model Render"
                >
                  <ZoomIn className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => { setRightZoom(1.0); setRightPan({ x: 0, y: 0 }); }}
                  className="p-1 rounded bg-white/10 hover:bg-white/20 text-white/60 hover:text-white text-[10px] cursor-pointer"
                  title="Reset Model Render Zoom & Pan"
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
              </div>
            </div>
            <div
              className="relative w-full aspect-[1807/3000] rounded-2xl overflow-hidden border border-white/10 bg-black/60 flex items-center justify-center select-none cursor-grab active:cursor-grabbing"
              onMouseDown={(e) => handleMouseDown(e, 'right')}
              onTouchStart={(e) => handleTouchStart(e, 'right')}
              onWheel={(e) => handleWheel(e, 'right')}
            >
              {rightUrl ? (
                <img
                  src={rightUrl}
                  alt={rightName}
                  onError={() => markUrlBroken(rightUrl)}
                  draggable={false}
                  style={{
                    transform: `translate(${activeRightPan.x}px, ${activeRightPan.y}px) scale(${activeRightZoom}) rotate(${rightRotation}deg)`,
                    transformOrigin: 'center center',
                    transition: isDraggingRef.current ? 'none' : 'transform 0.08s ease-out',
                    maxWidth: '100%',
                    maxHeight: '100%',
                    objectFit: 'contain',
                  }}
                />
              ) : (
                <div className="text-center p-6 space-y-2 opacity-50">
                  <Film className="w-8 h-8 mx-auto" />
                  <p className="text-xs">No render image selected.</p>
                </div>
              )}
              <div className="absolute top-2 left-2 flex items-center gap-1.5 pointer-events-none">
                <span className="rounded-full bg-black/80 px-2.5 py-1 text-[10px] font-bold text-white truncate max-w-[200px]">
                  {rightName}
                </span>
                <span className="rounded-full bg-black/80 px-2 py-0.5 text-[9px] font-mono text-white/80">
                  {Math.round(activeRightZoom * 100)}%
                </span>
              </div>
              <div className="absolute bottom-2 right-2 rounded-full bg-black/70 px-2 py-0.5 text-[9px] font-mono text-white/60 pointer-events-none">
                1807 × 3000
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* BEFORE / AFTER SPLIT CURTAIN SLIDER VIEW (Synchronized Overlay) */
        <div className={`p-5 rounded-2xl border transition shadow-sm space-y-3 ${isLight ? 'bg-white border-gray-200' : 'bg-white/[0.02] border-white/10'
          }`}>
          <div className="flex items-center justify-between text-xs font-semibold">
            <span className="text-[#E7CFA4]">&larr; Drag Left for Reference Garment</span>
            <span className="text-white/60 font-mono">Curtain: {Math.round(curtainPos)}% &middot; Zoom: {Math.round(activeLeftZoom * 100)}%</span>
            <span className="text-emerald-400">Drag Right for AI Render &rarr;</span>
          </div>

          <div
            ref={curtainContainerRef}
            className="relative w-full max-w-lg mx-auto aspect-[1807/3000] rounded-2xl overflow-hidden border border-white/20 bg-black/80 flex items-center justify-center select-none cursor-grab active:cursor-grabbing shadow-2xl"
            onMouseDown={(e) => handleMouseDown(e, 'curtain')}
            onTouchStart={(e) => handleTouchStart(e, 'curtain')}
            onWheel={(e) => handleWheel(e)}
          >
            {/* Bottom Layer: AI Render (Right Image) */}
            {rightUrl && (
              <div className="absolute inset-0 flex items-center justify-center overflow-hidden">
                <img
                  src={rightUrl}
                  alt={rightName}
                  draggable={false}
                  style={{
                    transform: `translate(${activeRightPan.x}px, ${activeRightPan.y}px) scale(${activeRightZoom}) rotate(${rightRotation}deg)`,
                    transformOrigin: 'center center',
                    transition: isDraggingRef.current ? 'none' : 'transform 0.08s ease-out',
                    maxWidth: '100%',
                    maxHeight: '100%',
                    objectFit: 'contain',
                  }}
                />
              </div>
            )}

            {/* Top Layer: Reference Garment (Left Image, Clipped) */}
            {leftUrl && (
              <div
                className="absolute inset-0 flex items-center justify-center overflow-hidden"
                style={{
                  clipPath: `polygon(0 0, ${curtainPos}% 0, ${curtainPos}% 100%, 0 100%)`,
                }}
              >
                <img
                  src={leftUrl}
                  alt={leftName}
                  draggable={false}
                  style={{
                    transform: `translate(${activeLeftPan.x}px, ${activeLeftPan.y}px) scale(${activeLeftZoom}) rotate(${leftRotation}deg)`,
                    transformOrigin: 'center center',
                    transition: isDraggingRef.current ? 'none' : 'transform 0.08s ease-out',
                    maxWidth: '100%',
                    maxHeight: '100%',
                    objectFit: 'contain',
                  }}
                />
              </div>
            )}

            {/* Interactive Draggable Curtain Handle */}
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-[#e5373f] shadow-[0_0_12px_rgba(229,55,63,0.9)] cursor-ew-resize z-20 flex items-center justify-center"
              style={{ left: `${curtainPos}%` }}
              onMouseDown={(e) => {
                e.stopPropagation();
                const handleMove = (ev: MouseEvent) => {
                  if (!curtainContainerRef.current) return;
                  const rect = curtainContainerRef.current.getBoundingClientRect();
                  const pct = Math.max(0, Math.min(100, ((ev.clientX - rect.left) / rect.width) * 100));
                  setCurtainPos(pct);
                };
                const handleUp = () => {
                  window.removeEventListener('mousemove', handleMove);
                  window.removeEventListener('mouseup', handleUp);
                };
                window.addEventListener('mousemove', handleMove);
                window.addEventListener('mouseup', handleUp);
              }}
            >
              <div className="w-8 h-8 rounded-full bg-[#e5373f] text-white flex items-center justify-center shadow-2xl border-2 border-white text-xs font-bold cursor-ew-resize select-none">
                &harr;
              </div>
            </div>

            {/* Floating Labels */}
            <div className="absolute top-3 left-3 rounded-full bg-black/85 px-3 py-1 text-[10px] font-bold text-[#E7CFA4] pointer-events-none">
              Reference: {leftName}
            </div>
            <div className="absolute top-3 right-3 rounded-full bg-black/85 px-3 py-1 text-[10px] font-bold text-emerald-300 pointer-events-none">
              Render: {rightName}
            </div>
            <div className="absolute bottom-3 right-3 rounded-full bg-black/80 px-2.5 py-0.5 text-[9px] font-mono text-white/70 pointer-events-none">
              1807 × 3000 Ultra-HD
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ================================================================
   Main Design page
   ================================================================ */
export default function Design(props?: {
  embeddedEraseMode?: boolean;
  initialEraseImageUrl?: string | null;
  initialEraseImageName?: string;
  onExportEditedToBulk?: (dataUrl: string, name: string) => void;
}) {
  const embeddedEraseMode = Boolean(props?.embeddedEraseMode);
  const initialEraseImageUrl = props?.initialEraseImageUrl || null;
  const initialEraseImageName = props?.initialEraseImageName || 'edited-image.png';
  const onExportEditedToBulk = props?.onExportEditedToBulk;
  const [user, setUser] = useState<User | null>(() => {
    try {
      if (!getToken()) return null;
      const cached = localStorage.getItem('cached_current_user');
      if (cached) return JSON.parse(cached);
    } catch { }
    return null;
  });
  const [showPhotoshootQueryBox, setShowPhotoshootQueryBox] = useState(false);
  const [photoshootQueryText, setPhotoshootQueryText] = useState('');
  const [photoshootResponding, setPhotoshootResponding] = useState(false);
  const [showAllGarmentsModal, setShowAllGarmentsModal] = useState(false);
  const [garmentSearchQuery, setGarmentSearchQuery] = useState('');

  const handlePhotoshootResponse = async (action: 'agree' | 'query') => {
    if (action === 'query' && !photoshootQueryText.trim()) {
      alert('Please enter your query or question before sending.');
      return;
    }
    setPhotoshootResponding(true);
    try {
      const res = await api.respondPhotoshootOffer(action, photoshootQueryText);
      if (action === 'agree') {
        setUser((prev) => prev ? {
          ...prev,
          photoshoots: res.photoshoots || prev.photoshoots,
          photoshootOffer: prev.photoshootOffer ? { ...prev.photoshootOffer, status: 'agreed' } : null,
        } : null);
        alert('Photoshoot quota agreed and applied successfully!');
      } else {
        setUser((prev) => prev ? {
          ...prev,
          photoshootOffer: prev.photoshootOffer ? { ...prev.photoshootOffer, status: 'queried', userQuery: photoshootQueryText } : null,
        } : null);
        setShowPhotoshootQueryBox(false);
        setPhotoshootQueryText('');
        alert('Your query has been submitted to the admin team.');
      }
    } catch (err: any) {
      alert(err.message || 'Failed to submit response.');
    } finally {
      setPhotoshootResponding(false);
    }
  };
  const [settings, setSettings] = useState<Studio | null>(null);
  const [categories, setCategories] = useState<ModelCategory[]>(() => {
    try {
      const cached = localStorage.getItem('cached_studio_models');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.filter((g) => Boolean(getBestGenUrl(g)));
        }
      }
    } catch { }
    return [];
  });
  const [modelCategoryFilter, setModelCategoryFilter] = useState<'all' | 'summer' | 'winter' | string>('all');
  const [modelSeasons, setModelSeasons] = useState<string[]>(['Summer', 'Winter']);

  const filteredCategories = useMemo(() => {
    if (modelCategoryFilter === 'all') {
      return categories;
    }
    const target = modelCategoryFilter.toLowerCase();
    return categories
      .map((c) => {
        const catSeason = String((c as any)?.season || '').trim().toLowerCase();
        const catName = c.category.toLowerCase();
        const matchedItems = c.items.filter((item) => {
          const effectiveSeason = String((item as any)?.season || catSeason || '').trim().toLowerCase();
          if (effectiveSeason) return effectiveSeason === target;
          if (target === 'summer') return catName.includes('summer') || catName === 'only shirt' || catName === 'tshirt';
          if (target === 'winter') return catName.includes('winter') || catName === 'tracksuite' || catName === 'jacket' || catName === 'hoodie';
          return catName === target;
        });
        return { ...c, items: matchedItems };
      })
      .filter((c) => c.items.length > 0);
  }, [categories, modelCategoryFilter]);

  const modelCategoryTabs = useMemo(() => {
    const tabs: Array<{ id: string; label: string }> = [{ id: 'all', label: 'All' }];
    const seen = new Set<string>(['all']);
    const pushSeason = (s: string) => {
      const clean = String(s || '').trim();
      const id = clean.toLowerCase();
      if (!clean || seen.has(id)) return;
      seen.add(id);
      tabs.push({ id, label: clean });
    };
    modelSeasons.forEach(pushSeason);
    for (const c of categories) {
      for (const item of c.items as any[]) {
        if (item?.season) pushSeason(item.season);
      }
    }
    return tabs;
  }, [categories, modelSeasons]);
  const [uploads, setUploads] = useState<{ id: string; name: string; url: string; kind?: string; at?: number }[]>([]);
const [uploadSets, setUploadSets] = useState<UploadSet[]>(() => {
  try {
    const cached = localStorage.getItem('cached_upload_sets');
    if (cached) {
      const parsed = JSON.parse(cached);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.filter((s) => Boolean(s?.id) && Boolean(s.clothUrl || s.modelUrl));
      }
    }
  } catch { }
  return [];
});
const [loadingSets, setLoadingSets] = useState(false);
const [userGenerations, setUserGenerations] = useState<UserGeneration[]>(() => {
  try { localStorage.removeItem('cached_user_generations'); } catch { }
  return [];
});
const [loadingGenerations, setLoadingGenerations] = useState(false);
const loadGenSeqRef = useRef(0);

const [brokenImageUrls, setBrokenImageUrls] = useState<Set<string>>(loadCleanedBrokenUrls);

const { theme, toggleTheme } = useTheme();
const isLight = theme === 'light';
const [userCursorMode, setUserCursorMode] = useState<'bird' | 'normal'>(() => {
  try { return localStorage.getItem('pixeljadu_user_cursor_mode') === 'normal' ? 'normal' : 'bird'; } catch { return 'bird'; }
});

const [customRequests, setCustomRequests] = useState<CustomRequest[]>([]);
const [loadingRequests, setLoadingRequests] = useState(false);
const [deliveriesUnreadCount, setDeliveriesUnreadCount] = useState(0);
void deliveriesUnreadCount;

const [descriptionPreselectedImages, setDescriptionPreselectedImages] = useState<
  { id: string; url: string; name: string }[]
>([]);

const handleRenameGeneration = async (id: string, newTitle: string) => {
  const snapshot = userGenerations;
  setUserGenerations((prev) => {
    const next = prev.map((g) => (g.id === id ? { ...g, title: newTitle, updatedAt: Date.now() } : g));
    cacheUserGenerations(next);
    return next;
  });
  try {
    await api.updateUserGeneration(id, { title: newTitle });
  } catch (err: any) {
    setUserGenerations(snapshot);
    cacheUserGenerations(snapshot);
    setError(err?.message || 'Failed to save title');
    console.warn('[handleRenameGeneration] Failed to save title:', err?.message);
    throw err;
  }
};

const handleBatchRenameGenerations = async (ids: string[], newTitle: string) => {
  const idSet = new Set(ids);
  const now = Date.now();
  const snapshot = userGenerations;
  setUserGenerations((prev) => {
    const next = prev.map((g) => (idSet.has(g.id) ? { ...g, title: newTitle, updatedAt: now } : g));
    cacheUserGenerations(next);
    return next;
  });
  try {
    await api.batchRenameUserGenerations(ids, newTitle);
  } catch (err: any) {
    console.warn('[handleBatchRenameGenerations] API fallback:', err?.message);
    const results = await Promise.allSettled(ids.map((id) => api.updateUserGeneration(id, { title: newTitle })));
    const failedIds = new Set(ids.filter((_, idx) => results[idx]?.status === 'rejected'));
    if (failedIds.size > 0) {
      const snapshotMap = new Map(snapshot.map((g) => [g.id, g]));
      setUserGenerations((prev) => {
        const next = prev.map((g) => (failedIds.has(g.id) ? (snapshotMap.get(g.id) ?? g) : g));
        cacheUserGenerations(next);
        return next;
      });
    }
    if (failedIds.size === ids.length) {
      setError(err?.message || 'Failed to rename selected images');
      throw err;
    }
  }
};

const handleSendToDescription = (targets: UserGeneration[]) => {
  const mapped = targets
    .map((gen) => {
      const u = getBestGenUrl(gen);
      if (!u) return null;
      return {
        id: gen.id,
        url: resolveImageUrl(u),
        name: gen.title || `Render #${gen.id.slice(-4)}`,
      };
    })
    .filter(Boolean) as { id: string; url: string; name: string }[];

  if (mapped.length > 0) {
    setDescriptionPreselectedImages(mapped);
    setPageView('description');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
};

/* Page view tabs */
const [pageView, setPageView] = useState<'studio' | 'color-swap' | 'my-sets' | 'description' | 'custom-requests' | 'deliveries' | 'video' | 'compare'>(() => {
  if (embeddedEraseMode) return 'studio';
  try {
    const params = new URLSearchParams(window.location.search);
    const tab = params.get('tab');
    if (tab === 'description') return 'description';
    if (tab === 'color-swap') return 'color-swap';
    if (tab === 'my-sets') return 'my-sets';
    if (tab === 'compare') return 'compare';
  } catch { }
  return 'studio';
});
const [modelLightboxItem, setModelLightboxItem] = useState<{ url: string; name: string } | null>(null);
const [hdLogoWrapX, setHdLogoWrapX] = useState<number>(0);
const [hdLogoWrapY, setHdLogoWrapY] = useState<number>(0);

const [mode, setMode] = useState<ModeId>(() => {
  if (embeddedEraseMode) return 'removelogo';
  try {
    const saved = localStorage.getItem('pixeljadu_studio_mode');
    if (saved && MODES.some((m) => m.id === saved)) return saved as ModeId;
  } catch { }
  return 'tryon';
});
useEffect(() => {
  if (embeddedEraseMode) return;
  try { localStorage.setItem('pixeljadu_studio_mode', mode); } catch { }
}, [mode, embeddedEraseMode]);
const [globalAllowedTabs, setGlobalAllowedTabs] = useState<string[] | null>(null);
const [userNotifications, setUserNotifications] = useState<
  { id: string; type: string; title: string; message: string; photoshootsLeft?: number; videosLeft?: number; createdAt: string }[]
>([]);
const [quality, setQuality] = useState<'1k' | '2k'>('1k');
const [show2kConfirmModal, setShow2kConfirmModal] = useState(false);
const [showHdLogoOverlay, setShowHdLogoOverlay] = useState(false);
const [showPantLogo, setShowPantLogo] = useState(false);
const [showBackLogo, setShowBackLogo] = useState(false);
const [showExtraLogo, setShowExtraLogo] = useState(false);
const [cleanResultBackup, setCleanResultBackup] = useState<string | null>(null);
const [activeRenderOption, setActiveRenderOption] = useState<'a' | 'b' | null>(null);
const [activeLogoTarget, setActiveLogoTarget] = useState<LogoTarget>('chest');
const [hdLogoColor, setHdLogoColor] = useState<string>('#ffffff');
const [isOptionBDirty, setIsOptionBDirty] = useState(false);
const [showAdvancedLogo, setShowAdvancedLogo] = useState(false);
const [logoHexDraft, setLogoHexDraft] = useState('#ffffff');
const [logoHexError, setLogoHexError] = useState(false);
const holdDelayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
const holdIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

const stopHoldRepeat = useCallback(() => {
  if (holdDelayTimerRef.current) {
    clearTimeout(holdDelayTimerRef.current);
    holdDelayTimerRef.current = null;
  }
  if (holdIntervalRef.current) {
    clearInterval(holdIntervalRef.current);
    holdIntervalRef.current = null;
  }
}, []);

useEffect(() => () => stopHoldRepeat(), [stopHoldRepeat]);

const startHoldRepeat = useCallback((action: () => void) => {
  stopHoldRepeat();
  action();
  holdDelayTimerRef.current = setTimeout(() => {
    holdIntervalRef.current = setInterval(action, 70);
  }, 300);
}, [stopHoldRepeat]);

// Independent styles per logo slot
const [chestLogoStyle, setChestLogoStyle] = useState<LogoStyle>(() => {
  try { return (localStorage.getItem('shivnaresh_chest_logo_style') as LogoStyle) || 'classic'; } catch { return 'classic'; }
});
const [pantLogoStyle, setPantLogoStyle] = useState<LogoStyle>(() => {
  try { return (localStorage.getItem('shivnaresh_pant_logo_style') as LogoStyle) || 'modern'; } catch { return 'modern'; }
});
const [backLogoStyle, setBackLogoStyle] = useState<LogoStyle>(() => {
  try { return (localStorage.getItem('shivnaresh_back_logo_style') as LogoStyle) || 'embroidered'; } catch { return 'embroidered'; }
});
const [extraLogoStyle, setExtraLogoStyle] = useState<LogoStyle>(() => {
  try { return (localStorage.getItem('shivnaresh_extra_logo_style') as LogoStyle) || 'modern'; } catch { return 'modern'; }
});

// Independent custom colors per logo slot
const [chestLogoColor, setChestLogoColor] = useState<string>('');
const [pantLogoColor, setPantLogoColor] = useState<string>('');
const [backLogoColor, setBackLogoColor] = useState<string>('');
const [extraLogoColor, setExtraLogoColor] = useState<string>('');

// Realistic fabric integration, curve bend, auto hand cut & manual Cut Logo Brush
const [fabricBlendEnabled, setFabricBlendEnabled] = useState<boolean>(true);
const [autoSkinMaskEnabled, setAutoSkinMaskEnabled] = useState<boolean>(false);
const [surfaceWarpEnabled, setSurfaceWarpEnabled] = useState<boolean>(true);
const [hdLogoPrintFinish, setHdLogoPrintFinish] = useState<LogoPrintFinish>('screenprint');
const [brandTextLayers, setBrandTextLayers] = useState<BrandTextLayer[]>([]);
const [draggingTextId, setDraggingTextId] = useState<string | null>(null);
const [poseOptionsMap, setPoseOptionsMap] = useState<Record<string, GarmentOptions>>({});
const getPoseOptionsKey = (m: Pick | undefined, idx: number) => `${m?.url || m?.name || 'pose'}__${idx}`;

// Cache rasterized text bitmaps by visual-style signature ONLY (never re-rasterizes during drag/move/rotate!)
const textRasterCacheRef = useRef<Record<string, { sig: string; dataUrl: string; aspect: number }>>({});
const textLayerPreviews = useMemo(() => {
  const out: Record<string, { dataUrl: string; aspect: number }> = {};
  const cache = textRasterCacheRef.current;
  for (const layer of brandTextLayers) {
    if (!layer || layer.enabled === false || !layer.text.trim()) continue;
    const sig = JSON.stringify([
      layer.text,
      layer.fontFamily,
      layer.fontWeight,
      layer.italic,
      layer.uppercase,
      layer.align,
      layer.color,
      layer.outlineColor,
      layer.outlineWidth,
      layer.letterSpacing,
      layer.lineHeight,
      layer.stretchX,
      layer.bend,
      layer.wrapX,
      layer.wrapY,
      layer.bulge,
      layer.wave,
    ]);
    const hit = cache[layer.id];
    if (hit && hit.sig === sig) {
      out[layer.id] = { dataUrl: hit.dataUrl, aspect: hit.aspect };
      continue;
    }
    const raster = rasterizeBrandTextLayer(layer);
    if (!raster) continue;
    try {
      const previewCanvas = warpTextCanvasPreview(raster.canvas, layer);
      const dataUrl = previewCanvas.toDataURL('image/png');
      const aspect = previewCanvas.height / Math.max(1, previewCanvas.width);
      if (previewCanvas !== raster.canvas) { previewCanvas.width = 0; previewCanvas.height = 0; }
      raster.canvas.width = 0;
      raster.canvas.height = 0;
      cache[layer.id] = { sig, dataUrl, aspect };
      out[layer.id] = { dataUrl, aspect };
    } catch { }
  }
  return out;
}, [brandTextLayers]);

const handleStartDragText = (e: React.PointerEvent<HTMLDivElement>, layerId: string) => {
  e.preventDefault();
  e.stopPropagation();
  const rect = getImageElementRect();
  if (!rect || rect.width < 10 || rect.height < 10) return;
  const layer = brandTextLayers.find((l) => l.id === layerId);
  if (!layer) return;
  const el = e.currentTarget;
  try { el.setPointerCapture(e.pointerId); } catch { }
  const startX = e.clientX;
  const startY = e.clientY;
  const origX = layer.x;
  const origY = layer.y;
  setDraggingTextId(layerId);

  const onMove = (ev: PointerEvent) => {
    const dxPct = ((ev.clientX - startX) / rect.width) * 100;
    const dyPct = ((ev.clientY - startY) / rect.height) * 100;
    const nx = Math.round(Math.max(2, Math.min(98, origX + dxPct)) * 10) / 10;
    const ny = Math.round(Math.max(2, Math.min(98, origY + dyPct)) * 10) / 10;
    setBrandTextLayers((prev) => prev.map((l) => (l.id === layerId ? { ...l, x: nx, y: ny } : l)));
    setIsOptionBDirty(true);
  };
  const onUp = () => {
    setDraggingTextId(null);
    try { el.releasePointerCapture(e.pointerId); } catch { }
    el.removeEventListener('pointermove', onMove);
    el.removeEventListener('pointerup', onUp);
    el.removeEventListener('pointercancel', onUp);
  };
  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerup', onUp);
  el.addEventListener('pointercancel', onUp);
};
const [hdLogoBend, setHdLogoBend] = useState<number>(0);
const [isLogoCutMode, setIsLogoCutMode] = useState<boolean>(false);
const [logoCutBrushSize, setLogoCutBrushSize] = useState<number>(1.8);
const [logoCutStrokes, setLogoCutStrokes] = useState<LogoCutStroke[]>([]);
const logoCutHistoryRef = useRef<LogoCutStroke[][]>([]);
const [logoCutCursor, setLogoCutCursor] = useState<{ x: number; y: number } | null>(null);

const handleUndoLogoCut = () => {
  const prev = logoCutHistoryRef.current.pop();
  if (prev) setLogoCutStrokes(prev);
};

const handleClearLogoCuts = () => {
  if (logoCutStrokes.length > 0) {
    logoCutHistoryRef.current.push(logoCutStrokes);
    setLogoCutStrokes([]);
  }
};

const handleStartLogoCut = (e: React.MouseEvent | React.TouchEvent) => {
  if (!isLogoCutMode || isEraseMode) return;
  const rect = getImageElementRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return;
  e.preventDefault();
  e.stopPropagation();

  const getPt = (ev: MouseEvent | TouchEvent | React.MouseEvent | React.TouchEvent) => {
    const cx = 'touches' in ev && ev.touches.length > 0 ? ev.touches[0].clientX : (ev as MouseEvent).clientX;
    const cy = 'touches' in ev && ev.touches.length > 0 ? ev.touches[0].clientY : (ev as MouseEvent).clientY;
    const xPct = Math.max(0, Math.min(100, ((cx - rect.left) / rect.width) * 100));
    const yPct = Math.max(0, Math.min(100, ((cy - rect.top) / rect.height) * 100));
    return { xPct, yPct, px: cx - rect.left, py: cy - rect.top };
  };

  logoCutHistoryRef.current.push(logoCutStrokes);
  const first = getPt(e);
  setLogoCutCursor({ x: first.px, y: first.py });
  setLogoCutStrokes((prev) => [...prev, { x: first.xPct, y: first.yPct, r: logoCutBrushSize }]);
  setIsOptionBDirty(true);

  const onMove = (me: MouseEvent | TouchEvent) => {
    const r = getImageElementRect();
    if (!r || r.width <= 0 || r.height <= 0) return;
    const cx = 'touches' in me && me.touches.length > 0 ? me.touches[0].clientX : (me as MouseEvent).clientX;
    const cy = 'touches' in me && me.touches.length > 0 ? me.touches[0].clientY : (me as MouseEvent).clientY;
    const xPct = Math.max(0, Math.min(100, ((cx - r.left) / r.width) * 100));
    const yPct = Math.max(0, Math.min(100, ((cy - r.top) / r.height) * 100));
    setLogoCutCursor({ x: cx - r.left, y: cy - r.top });
    setLogoCutStrokes((prev) => [...prev, { x: xPct, y: yPct, r: logoCutBrushSize }]);
  };

  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    window.removeEventListener('touchmove', onMove);
    window.removeEventListener('touchend', onUp);
  };

  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  window.addEventListener('touchmove', onMove, { passive: false });
  window.addEventListener('touchend', onUp);
};

// Back logo (default 56px across shoulders, x=50%, y=26%)
const [backLogoScale, setBackLogoScale] = useState<number>(() => {
  try { const v = localStorage.getItem('shivnaresh_back_logo_scale'); if (v) { const n = Number(v); if (n >= 6) return n; } } catch { }
  return 56;
});
const [backLogoX, setBackLogoX] = useState<number>(() => {
  try { const v = localStorage.getItem('shivnaresh_back_logo_x'); if (v) return Number(v); } catch { }
  return 50.0;
});
const [backLogoY, setBackLogoY] = useState<number>(() => {
  try { const v = localStorage.getItem('shivnaresh_back_logo_y'); if (v) return Number(v); } catch { }
  return 26.0;
});
const [backLogoAngle, setBackLogoAngle] = useState<number>(0);
const [backLogoPerspective, setBackLogoPerspective] = useState<number>(0);
const [backLogoTiltY, setBackLogoTiltY] = useState<number>(0);

// Extra logo (default 34px sleeve/collar, x=20%, y=26%)
const [extraLogoScale, setExtraLogoScale] = useState<number>(() => {
  try { const v = localStorage.getItem('shivnaresh_extra_logo_scale'); if (v) { const n = Number(v); if (n >= 6) return n; } } catch { }
  return 34;
});
const [extraLogoX, setExtraLogoX] = useState<number>(() => {
  try { const v = localStorage.getItem('shivnaresh_extra_logo_x'); if (v) return Number(v); } catch { }
  return 20.0;
});
const [extraLogoY, setExtraLogoY] = useState<number>(() => {
  try { const v = localStorage.getItem('shivnaresh_extra_logo_y'); if (v) return Number(v); } catch { }
  return 26.0;
});
const [extraLogoAngle, setExtraLogoAngle] = useState<number>(0);
const [extraLogoPerspective, setExtraLogoPerspective] = useState<number>(0);
const [extraLogoTiltY, setExtraLogoTiltY] = useState<number>(0);

const getAutoContrastColor = useCallback((colorStr: string) => {
  if (!colorStr) return '#ffffff';
  const lower = colorStr.toLowerCase();
  if (
    lower.includes('white') ||
    lower.includes('optic') ||
    lower.includes('cream') ||
    lower.includes('ivory') ||
    lower.includes('yellow') ||
    lower.includes('lime') ||
    lower.includes('light grey') ||
    lower.includes('light gray')
  ) {
    return '#111111';
  }
  const hexMatch = colorStr.match(/#([0-9a-f]{6})/i);
  if (hexMatch) {
    const hex = hexMatch[1];
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    return lum > 165 ? '#111111' : '#ffffff';
  }
  return '#ffffff';
}, []);
const [dualtoneTextColor, setDualtoneTextColor] = useState<string>(() => {
  try { return localStorage.getItem('pixeljadu_dualtone_text_color') || '#ffffff'; } catch { return '#ffffff'; }
});
const updateDualtoneTextColor = (hex: string) => {
  setDualtoneTextColor(hex);
  try { localStorage.setItem('pixeljadu_dualtone_text_color', hex); } catch { }
  setIsOptionBDirty(true);
};
const [customLogoUrl, setCustomLogoUrl] = useState<string | null>(() => {
  try { return localStorage.getItem('pixeljadu_custom_hd_logo') || null; } catch { return null; }
});
const [customLogoName, setCustomLogoName] = useState<string>(() => {
  try { return localStorage.getItem('pixeljadu_custom_hd_logo_name') || 'Custom Logo'; } catch { return 'Custom Logo'; }
});
const handleUploadCustomLogo = (e: React.ChangeEvent<HTMLInputElement>) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = typeof reader.result === 'string' ? reader.result : '';
    if (!dataUrl) return;
    setCustomLogoUrl(dataUrl);
    const label = file.name.replace(/\.[^/.]+$/, '').slice(0, 24) || 'Custom Logo';
    setCustomLogoName(label);
    try {
      localStorage.setItem('pixeljadu_custom_hd_logo', dataUrl);
      localStorage.setItem('pixeljadu_custom_hd_logo_name', label);
    } catch { }
    setActiveTargetStyle('custom');
  };
  reader.readAsDataURL(file);
};
// Chest logo: default 48px width, x=43.5% (right on chest pocket area), y=20.5%
const [hdLogoScale, setHdLogoScale] = useState<number>(() => {
  try {
    const v = localStorage.getItem('shivnaresh_chest_logo_scale');
    if (v) {
      const n = Number(v);
      if (n >= 6) return n;
    }
  } catch { }
  return 48;
});
const [hdLogoX, setHdLogoX] = useState<number>(() => {
  try {
    const v = localStorage.getItem('shivnaresh_chest_logo_x');
    if (v) return Number(v);
  } catch { }
  return 43.5;
});
const [hdLogoY, setHdLogoY] = useState<number>(() => {
  try {
    const v = localStorage.getItem('shivnaresh_chest_logo_y');
    if (v) return Number(v);
  } catch { }
  return 20.5;
});
// Pant thigh logo: default 36px width, x=63%, y=61%
const [pantLogoScale, setPantLogoScale] = useState<number>(() => {
  try {
    const v = localStorage.getItem('shivnaresh_pant_logo_scale');
    if (v) {
      const n = Number(v);
      if (n >= 6) return n;
    }
  } catch { }
  return 36;
});
const [pantLogoX, setPantLogoX] = useState<number>(() => {
  try {
    const v = localStorage.getItem('shivnaresh_pant_logo_x');
    if (v) return Number(v);
  } catch { }
  return 63;
});
const [pantLogoY, setPantLogoY] = useState<number>(() => {
  try {
    const v = localStorage.getItem('shivnaresh_pant_logo_y');
    if (v) return Number(v);
  } catch { }
  return 61;
});

// Track last erased area specs for automatic 1:1 scale & position deduction
const lastErasedSpecRef = useRef<{ scale: number; x: number; y: number; target: 'chest' | 'pant' } | null>(null);

// Logo rotation, fabric curvature, and 3D torso perspective states
const [hdLogoAngle, setHdLogoAngle] = useState<number>(() => {
  try {
    const v = localStorage.getItem('shivnaresh_chest_logo_angle');
    if (v) return normalizeAngle180(v, -2);
  } catch { }
  return -2;
});
const [hdLogoCurvature, setHdLogoCurvature] = useState<number>(0);
const [hdLogoCurveDirection, setHdLogoCurveDirection] = useState<'standard' | 'left' | 'right'>('standard');
const [hdLogoPerspective, setHdLogoPerspective] = useState<number>(0);
const [hdLogoTiltY, setHdLogoTiltY] = useState<number>(0);

const [pantLogoAngle, setPantLogoAngle] = useState<number>(() => {
  try {
    const v = localStorage.getItem('shivnaresh_pant_logo_angle');
    if (v) return normalizeAngle180(v, -1);
  } catch { }
  return -1;
});
const [pantLogoPerspective, setPantLogoPerspective] = useState<number>(0);
const [pantLogoTiltY, setPantLogoTiltY] = useState<number>(0);

type LogoSlotSnapshot = {
  scale: number;
  x: number;
  y: number;
  angle: number;
  persp: number;
  tiltY: number;
  turn?: number;
  tilt?: number;
  style: LogoStyle;
  color: string;
  on?: boolean;
};

type LogoAnglePreset = {
  id: string;
  name: string;
  builtIn?: boolean;
  chest: LogoSlotSnapshot;
  pant: LogoSlotSnapshot;
  back: LogoSlotSnapshot;
  extra: LogoSlotSnapshot;
  hdLogoBend: number;
  hdLogoWrapX?: number;
  hdLogoWrapY?: number;
  hdLogoCurvature?: number;
  hdLogoPrintFinish?: LogoPrintFinish;
  brandTextLayers?: BrandTextLayer[];
  fabricBlendEnabled: boolean;
  autoSkinMaskEnabled: boolean;
  surfaceWarpEnabled: boolean;
  hdLogoColor: string;
};

const LOGO_ANGLE_PRESETS_KEY = 'shivnaresh_logo_angle_presets_v1';

const DEFAULT_LOGO_ANGLE_PRESETS: LogoAnglePreset[] = [
  {
    id: 'front',
    name: 'Front',
    builtIn: true,
    chest: { scale: 48, x: 43.5, y: 20.5, angle: -2, persp: 0, tiltY: 0, turn: 0, tilt: 0, style: 'classic', color: '', on: true },
    pant: { scale: 36, x: 63, y: 61, angle: -1, persp: 0, tiltY: 0, turn: 0, tilt: 0, style: 'modern', color: '', on: true },
    back: { scale: 56, x: 50, y: 26, angle: 0, persp: 0, tiltY: 0, turn: 0, tilt: 0, style: 'embroidered', color: '', on: false },
    extra: { scale: 34, x: 20, y: 26, angle: 0, persp: 0, tiltY: 0, turn: 0, tilt: 0, style: 'modern', color: '', on: false },
    hdLogoBend: 0,
    fabricBlendEnabled: true,
    autoSkinMaskEnabled: false,
    surfaceWarpEnabled: true,
    hdLogoColor: '#ffffff',
  },
  {
    id: 'left',
    name: 'Left Angle',
    builtIn: true,
    chest: { scale: 44, x: 41.0, y: 21.0, angle: -4, persp: -0.25, tiltY: 0, turn: -0.25, tilt: 0, style: 'classic', color: '', on: true },
    pant: { scale: 34, x: 60, y: 61, angle: -3, persp: -0.2, tiltY: 0, turn: -0.2, tilt: 0, style: 'modern', color: '', on: true },
    back: { scale: 52, x: 46, y: 26, angle: -2, persp: -0.22, tiltY: 0, turn: -0.22, tilt: 0, style: 'embroidered', color: '', on: false },
    extra: { scale: 32, x: 24, y: 27, angle: -3, persp: -0.22, tiltY: 0, turn: -0.22, tilt: 0, style: 'modern', color: '', on: false },
    hdLogoBend: 2,
    fabricBlendEnabled: true,
    autoSkinMaskEnabled: false,
    surfaceWarpEnabled: true,
    hdLogoColor: '#ffffff',
  },
  {
    id: 'right',
    name: 'Right Angle',
    builtIn: true,
    chest: { scale: 44, x: 56.5, y: 21.0, angle: 4, persp: 0.25, tiltY: 0, turn: 0.25, tilt: 0, style: 'classic', color: '', on: true },
    pant: { scale: 34, x: 40, y: 61, angle: 3, persp: 0.2, tiltY: 0, turn: 0.2, tilt: 0, style: 'modern', color: '', on: true },
    back: { scale: 52, x: 54, y: 26, angle: 2, persp: 0.22, tiltY: 0, turn: 0.22, tilt: 0, style: 'embroidered', color: '', on: false },
    extra: { scale: 32, x: 76, y: 27, angle: 3, persp: 0.22, tiltY: 0, turn: 0.22, tilt: 0, style: 'modern', color: '', on: false },
    hdLogoBend: -2,
    fabricBlendEnabled: true,
    autoSkinMaskEnabled: false,
    surfaceWarpEnabled: true,
    hdLogoColor: '#ffffff',
  },
  {
    id: 'sports',
    name: 'Sports / Action',
    builtIn: true,
    chest: { scale: 46, x: 44.5, y: 21.5, angle: -5, persp: -0.14, tiltY: 0.1, turn: -0.14, tilt: 0.1, style: 'classic', color: '', on: true },
    pant: { scale: 36, x: 62, y: 59, angle: -4, persp: -0.12, tiltY: 0.08, turn: -0.12, tilt: 0.08, style: 'modern', color: '', on: true },
    back: { scale: 54, x: 50, y: 25, angle: -2, persp: -0.12, tiltY: 0.08, turn: -0.12, tilt: 0.08, style: 'embroidered', color: '', on: false },
    extra: { scale: 34, x: 22, y: 27, angle: -4, persp: -0.14, tiltY: 0.08, turn: -0.14, tilt: 0.08, style: 'modern', color: '', on: false },
    hdLogoBend: 4,
    fabricBlendEnabled: true,
    autoSkinMaskEnabled: true,
    surfaceWarpEnabled: true,
    hdLogoColor: '#ffffff',
  },
];

const migrateSlotSnapshot = (slot: Partial<LogoSlotSnapshot> | undefined, fallback: LogoSlotSnapshot): LogoSlotSnapshot => {
  if (!slot || typeof slot !== 'object') return fallback;
  const hasTurn = typeof slot.turn === 'number' && Number.isFinite(slot.turn);
  const hasTilt = typeof slot.tilt === 'number' && Number.isFinite(slot.tilt);
  const legacyPersp = typeof slot.persp === 'number' && Number.isFinite(slot.persp) ? slot.persp : 1;
  const legacyTilt = typeof slot.tiltY === 'number' && Number.isFinite(slot.tiltY) ? slot.tiltY : 1;
  const turn = clampFinite(hasTurn ? slot.turn : Math.abs(legacyPersp - 1) < 0.01 ? 0 : 1 - legacyPersp, -1, 1, fallback.turn ?? 0);
  const tilt = clampFinite(hasTilt ? slot.tilt : Math.abs(legacyTilt - 1) < 0.01 ? 0 : 1 - legacyTilt, -1, 1, fallback.tilt ?? 0);
  return {
    scale: clampFinite(slot.scale, 6, 120, fallback.scale),
    x: clampFinite(slot.x, 0, 100, fallback.x),
    y: clampFinite(slot.y, 0, 100, fallback.y),
    angle: normalizeAngle180(slot.angle, fallback.angle),
    persp: turn,
    tiltY: tilt,
    turn,
    tilt,
    style: (slot.style === 'classic' || slot.style === 'modern' || slot.style === 'embroidered' || slot.style === 'sn' || slot.style === 'sn-chrome' || slot.style === 'dualtone') ? slot.style : fallback.style,
    color: typeof slot.color === 'string' ? slot.color : fallback.color,
    on: typeof slot.on === 'boolean' ? slot.on : fallback.on,
  };
};

const [logoAnglePresets, setLogoAnglePresets] = useState<LogoAnglePreset[]>(() => {
  try {
    const raw = localStorage.getItem(LOGO_ANGLE_PRESETS_KEY);
    if (!raw) return DEFAULT_LOGO_ANGLE_PRESETS;
    const parsed = JSON.parse(raw) as LogoAnglePreset[];
    if (!Array.isArray(parsed)) return DEFAULT_LOGO_ANGLE_PRESETS;
    const baseFallback = DEFAULT_LOGO_ANGLE_PRESETS[0];
    const normalizePreset = (p: Partial<LogoAnglePreset>, def: LogoAnglePreset): LogoAnglePreset => ({
      ...def,
      ...p,
      chest: migrateSlotSnapshot(p.chest, def.chest),
      pant: migrateSlotSnapshot(p.pant, def.pant),
      back: migrateSlotSnapshot(p.back, def.back),
      extra: migrateSlotSnapshot(p.extra, def.extra),
      hdLogoBend: clampFinite(p.hdLogoBend, -30, 30, def.hdLogoBend),
      fabricBlendEnabled: typeof p.fabricBlendEnabled === 'boolean' ? p.fabricBlendEnabled : def.fabricBlendEnabled,
      autoSkinMaskEnabled: typeof p.autoSkinMaskEnabled === 'boolean' ? p.autoSkinMaskEnabled : def.autoSkinMaskEnabled,
      surfaceWarpEnabled: typeof p.surfaceWarpEnabled === 'boolean' ? p.surfaceWarpEnabled : def.surfaceWarpEnabled,
      hdLogoColor: normalizeHexColor(p.hdLogoColor || '') || def.hdLogoColor,
    });
    const byId = new Map(parsed.map((p) => [p.id, p]));
    const mergedBuiltIns = DEFAULT_LOGO_ANGLE_PRESETS.map((def) => {
      const saved = byId.get(def.id);
      return saved ? { ...normalizePreset(saved, def), id: def.id, name: def.name, builtIn: true } : def;
    });
    const customOnly = parsed
      .filter((p) => p && p.id && p.name && !p.builtIn && !DEFAULT_LOGO_ANGLE_PRESETS.some((d) => d.id === p.id))
      .map((p) => normalizePreset(p, baseFallback));
    return [...mergedBuiltIns, ...customOnly];
  } catch {
    return DEFAULT_LOGO_ANGLE_PRESETS;
  }
});
const [activeAnglePresetId, setActiveAnglePresetId] = useState<string>(() => {
  try { return localStorage.getItem('shivnaresh_active_angle_preset_id') || ''; } catch { return ''; }
});
useEffect(() => {
  try {
    if (activeAnglePresetId) localStorage.setItem('shivnaresh_active_angle_preset_id', activeAnglePresetId);
    else localStorage.removeItem('shivnaresh_active_angle_preset_id');
  } catch { }
}, [activeAnglePresetId]);
const [isSavingCustomAngle, setIsSavingCustomAngle] = useState(false);
const [customAngleName, setCustomAngleName] = useState('');
const [savedAngleFlashId, setSavedAngleFlashId] = useState('');

const persistLogoAnglePresets = (next: LogoAnglePreset[]) => {
  setLogoAnglePresets(next);
  try {
    localStorage.setItem(LOGO_ANGLE_PRESETS_KEY, JSON.stringify(next));
  } catch { }
};

const captureCurrentLogoSnapshot = () => ({
  chest: {
    scale: hdLogoScale,
    x: hdLogoX,
    y: hdLogoY,
    angle: normalizeAngle180(hdLogoAngle, -2),
    persp: clampFinite(hdLogoPerspective, -1, 1, 0),
    tiltY: clampFinite(hdLogoTiltY, -1, 1, 0),
    turn: clampFinite(hdLogoPerspective, -1, 1, 0),
    tilt: clampFinite(hdLogoTiltY, -1, 1, 0),
    style: chestLogoStyle,
    color: chestLogoColor,
    on: showHdLogoOverlay,
  },
  pant: {
    scale: pantLogoScale,
    x: pantLogoX,
    y: pantLogoY,
    angle: normalizeAngle180(pantLogoAngle, -1),
    persp: clampFinite(pantLogoPerspective, -1, 1, 0),
    tiltY: clampFinite(pantLogoTiltY, -1, 1, 0),
    turn: clampFinite(pantLogoPerspective, -1, 1, 0),
    tilt: clampFinite(pantLogoTiltY, -1, 1, 0),
    style: pantLogoStyle,
    color: pantLogoColor,
    on: showPantLogo,
  },
  back: {
    scale: backLogoScale,
    x: backLogoX,
    y: backLogoY,
    angle: normalizeAngle180(backLogoAngle, 0),
    persp: clampFinite(backLogoPerspective, -1, 1, 0),
    tiltY: clampFinite(backLogoTiltY, -1, 1, 0),
    turn: clampFinite(backLogoPerspective, -1, 1, 0),
    tilt: clampFinite(backLogoTiltY, -1, 1, 0),
    style: backLogoStyle,
    color: backLogoColor,
    on: showBackLogo,
  },
  extra: {
    scale: extraLogoScale,
    x: extraLogoX,
    y: extraLogoY,
    angle: normalizeAngle180(extraLogoAngle, 0),
    persp: clampFinite(extraLogoPerspective, -1, 1, 0),
    tiltY: clampFinite(extraLogoTiltY, -1, 1, 0),
    turn: clampFinite(extraLogoPerspective, -1, 1, 0),
    tilt: clampFinite(extraLogoTiltY, -1, 1, 0),
    style: extraLogoStyle,
    color: extraLogoColor,
    on: showExtraLogo,
  },
  hdLogoBend,
  hdLogoWrapX,
  hdLogoWrapY,
  hdLogoCurvature,
  hdLogoPrintFinish,
  brandTextLayers: brandTextLayers.map((l) => ({ ...l })),
  fabricBlendEnabled,
  autoSkinMaskEnabled,
  surfaceWarpEnabled,
  hdLogoColor,
});

const applyLogoAnglePreset = (preset: LogoAnglePreset) => {
  const cTurn = clampFinite(preset.chest.turn ?? preset.chest.persp, -1, 1, 0);
  const cTilt = clampFinite(preset.chest.tilt ?? preset.chest.tiltY, -1, 1, 0);
  updateChestScale(preset.chest.scale);
  updateChestX(preset.chest.x);
  updateChestY(preset.chest.y);
  updateChestAngle(preset.chest.angle);
  setHdLogoPerspective(cTurn);
  setHdLogoTiltY(cTilt);
  setChestLogoStyle(preset.chest.style);
  setChestLogoColor(preset.chest.color);
  if (typeof preset.chest.on === 'boolean') setShowHdLogoOverlay(preset.chest.on);

  const pTurn = clampFinite(preset.pant.turn ?? preset.pant.persp, -1, 1, 0);
  const pTilt = clampFinite(preset.pant.tilt ?? preset.pant.tiltY, -1, 1, 0);
  updatePantScale(preset.pant.scale);
  updatePantX(preset.pant.x);
  updatePantY(preset.pant.y);
  updatePantAngle(preset.pant.angle);
  setPantLogoPerspective(pTurn);
  setPantLogoTiltY(pTilt);
  setPantLogoStyle(preset.pant.style);
  setPantLogoColor(preset.pant.color);
  if (typeof preset.pant.on === 'boolean') setShowPantLogo(preset.pant.on);

  const bTurn = clampFinite(preset.back.turn ?? preset.back.persp, -1, 1, 0);
  const bTilt = clampFinite(preset.back.tilt ?? preset.back.tiltY, -1, 1, 0);
  updateBackScale(preset.back.scale);
  updateBackX(preset.back.x);
  updateBackY(preset.back.y);
  updateBackAngle(preset.back.angle);
  setBackLogoPerspective(bTurn);
  setBackLogoTiltY(bTilt);
  setBackLogoStyle(preset.back.style);
  setBackLogoColor(preset.back.color);
  if (typeof preset.back.on === 'boolean') setShowBackLogo(preset.back.on);

  const eTurn = clampFinite(preset.extra.turn ?? preset.extra.persp, -1, 1, 0);
  const eTilt = clampFinite(preset.extra.tilt ?? preset.extra.tiltY, -1, 1, 0);
  updateExtraScale(preset.extra.scale);
  updateExtraX(preset.extra.x);
  updateExtraY(preset.extra.y);
  updateExtraAngle(preset.extra.angle);
  setExtraLogoPerspective(eTurn);
  setExtraLogoTiltY(eTilt);
  setExtraLogoStyle(preset.extra.style);
  setExtraLogoColor(preset.extra.color);
  if (typeof preset.extra.on === 'boolean') setShowExtraLogo(preset.extra.on);

  setHdLogoBend(clampFinite(preset.hdLogoBend, -30, 30, 0));
  if (typeof preset.hdLogoWrapX === 'number') setHdLogoWrapX(clampFinite(preset.hdLogoWrapX, -1, 1, 0));
  if (typeof preset.hdLogoWrapY === 'number') setHdLogoWrapY(clampFinite(preset.hdLogoWrapY, -1, 1, 0));
  if (typeof preset.hdLogoCurvature === 'number') setHdLogoCurvature(clampFinite(preset.hdLogoCurvature, -30, 30, 0));
  if (preset.hdLogoPrintFinish === 'sublimation' || preset.hdLogoPrintFinish === 'screenprint' || preset.hdLogoPrintFinish === 'embroidery') {
    setHdLogoPrintFinish(preset.hdLogoPrintFinish);
  }
  if (Array.isArray(preset.brandTextLayers)) {
    setBrandTextLayers(preset.brandTextLayers.map((l) => ({ ...l })));
  }
  setFabricBlendEnabled(Boolean(preset.fabricBlendEnabled));
  setAutoSkinMaskEnabled(Boolean(preset.autoSkinMaskEnabled));
  setSurfaceWarpEnabled(Boolean(preset.surfaceWarpEnabled));
  if (preset.hdLogoColor) setHdLogoColor(normalizeHexColor(preset.hdLogoColor) || '#ffffff');

  setActiveAnglePresetId(preset.id);
  setActiveRenderOption('b');
  setIsOptionBDirty(true);
  // Safety guarantee: clicking a pose/angle preset must never leave all 4 logo slots invisible
  const anySlotOn = Boolean(preset.chest.on || preset.pant.on || preset.back.on || preset.extra.on);
  if (!anySlotOn && !(Array.isArray(preset.brandTextLayers) && preset.brandTextLayers.some((l) => l && l.enabled !== false && l.text.trim()))) {
    setShowHdLogoOverlay(true);
  }
};

const saveLogoAnglePreset = (targetId: string, newCustomName?: string) => {
  const snap = captureCurrentLogoSnapshot();
  const existing = logoAnglePresets.find((p) => p.id === targetId);
  let next: LogoAnglePreset[];
  let savedId = targetId;
  if (existing) {
    next = logoAnglePresets.map((p) => (p.id === targetId ? { ...p, ...snap } : p));
  } else {
    const cleanName = (newCustomName || '').trim();
    if (!cleanName) return;
    savedId = `custom_${Date.now()}`;
    next = [...logoAnglePresets, { id: savedId, name: cleanName, builtIn: false, ...snap }];
  }
  persistLogoAnglePresets(next);
  // Mirror angle preset to MongoDB so presets never disappear across browsers/devices
  const savedPresetObj = next.find((p) => p.id === savedId);
  if (savedPresetObj) {
    void api.saveBrandPreset({ id: savedId, kind: 'angle', name: savedPresetObj.name, payload: savedPresetObj as unknown as Record<string, unknown> }).catch(() => { });
  }
  setActiveAnglePresetId(savedId);
  setIsSavingCustomAngle(false);
  setCustomAngleName('');
  setSavedAngleFlashId(savedId);
  setTimeout(() => setSavedAngleFlashId((cur) => (cur === savedId ? '' : cur)), 1600);
};

const deleteCustomAnglePreset = (id: string) => {
  const next = logoAnglePresets.filter((p) => p.id !== id || p.builtIn);
  persistLogoAnglePresets(next);
  void api.deleteBrandPreset(id).catch(() => { });
  if (activeAnglePresetId === id) setActiveAnglePresetId('');
};

const resetLogoAnglePreset = (id: string) => {
  const def = DEFAULT_LOGO_ANGLE_PRESETS.find((d) => d.id === id);
  if (!def) return;
  const next = logoAnglePresets.map((p) => (p.id === id ? def : p));
  persistLogoAnglePresets(next);
  if (activeAnglePresetId === id) applyLogoAnglePreset(def);
};

const resetAllLogoAnglePresets = () => {
  const customIds = logoAnglePresets.filter((p) => !p.builtIn).map((p) => p.id);
  customIds.forEach((cid) => { void api.deleteBrandPreset(cid).catch(() => { }); });
  persistLogoAnglePresets(DEFAULT_LOGO_ANGLE_PRESETS);
  setActiveAnglePresetId('');
  setIsSavingCustomAngle(false);
  setCustomAngleName('');
};

const autoSaveTriggerRef = useRef<((img?: string, label?: string) => void) | null>(null);
const logoStorageTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
const persistLogoSetting = (key: string, val: number) => {
  clearTimeout(logoStorageTimersRef.current[key]);
  logoStorageTimersRef.current[key] = setTimeout(() => {
    try { localStorage.setItem(key, String(val)); } catch { }
  }, 300);
};

const updateChestScale = (val: number) => {
  const safe = clampFinite(val, 6, 120, 48);
  setHdLogoScale(safe);
  setIsOptionBDirty(true);
  persistLogoSetting('shivnaresh_chest_logo_scale', safe);
};
const updateChestX = (val: number) => {
  const safe = Math.round(clampFinite(val, 0, 100, 43.5) * 10) / 10;
  setHdLogoX(safe);
  setIsOptionBDirty(true);
  persistLogoSetting('shivnaresh_chest_logo_x', safe);
};
const updateChestY = (val: number) => {
  const safe = Math.round(clampFinite(val, 0, 100, 20.5) * 10) / 10;
  setHdLogoY(safe);
  setIsOptionBDirty(true);
  persistLogoSetting('shivnaresh_chest_logo_y', safe);
};
const updateChestAngle = (val: number) => {
  const safe = normalizeAngle180(val, -2);
  setHdLogoAngle(safe);
  setIsOptionBDirty(true);
  persistLogoSetting('shivnaresh_chest_logo_angle', safe);
};
const updatePantScale = (val: number) => {
  const safe = clampFinite(val, 6, 120, 36);
  setPantLogoScale(safe);
  setIsOptionBDirty(true);
  persistLogoSetting('shivnaresh_pant_logo_scale', safe);
};
const updatePantX = (val: number) => {
  const safe = Math.round(clampFinite(val, 0, 100, 63) * 10) / 10;
  setPantLogoX(safe);
  setIsOptionBDirty(true);
  persistLogoSetting('shivnaresh_pant_logo_x', safe);
};
const updatePantY = (val: number) => {
  const safe = Math.round(clampFinite(val, 0, 100, 61) * 10) / 10;
  setPantLogoY(safe);
  setIsOptionBDirty(true);
  persistLogoSetting('shivnaresh_pant_logo_y', safe);
};
const updatePantAngle = (val: number) => {
  const safe = normalizeAngle180(val, -1);
  setPantLogoAngle(safe);
  setIsOptionBDirty(true);
  persistLogoSetting('shivnaresh_pant_logo_angle', safe);
};

const updateBackScale = (val: number) => {
  const safe = clampFinite(val, 6, 120, 56);
  setBackLogoScale(safe);
  setIsOptionBDirty(true);
  persistLogoSetting('shivnaresh_back_logo_scale', safe);
};
const updateBackX = (val: number) => {
  const safe = Math.round(clampFinite(val, 0, 100, 50) * 10) / 10;
  setBackLogoX(safe);
  setIsOptionBDirty(true);
  persistLogoSetting('shivnaresh_back_logo_x', safe);
};
const updateBackY = (val: number) => {
  const safe = Math.round(clampFinite(val, 0, 100, 26) * 10) / 10;
  setBackLogoY(safe);
  setIsOptionBDirty(true);
  persistLogoSetting('shivnaresh_back_logo_y', safe);
};
const updateBackAngle = (val: number) => {
  const safe = normalizeAngle180(val, 0);
  setBackLogoAngle(safe);
  setIsOptionBDirty(true);
  persistLogoSetting('shivnaresh_back_logo_angle', safe);
};

const updateExtraScale = (val: number) => {
  const safe = clampFinite(val, 6, 120, 34);
  setExtraLogoScale(safe);
  setIsOptionBDirty(true);
  persistLogoSetting('shivnaresh_extra_logo_scale', safe);
};
const updateExtraX = (val: number) => {
  const safe = Math.round(clampFinite(val, 0, 100, 20) * 10) / 10;
  setExtraLogoX(safe);
  setIsOptionBDirty(true);
  persistLogoSetting('shivnaresh_extra_logo_x', safe);
};
const updateExtraY = (val: number) => {
  const safe = Math.round(clampFinite(val, 0, 100, 26) * 10) / 10;
  setExtraLogoY(safe);
  setIsOptionBDirty(true);
  persistLogoSetting('shivnaresh_extra_logo_y', safe);
};
const updateExtraAngle = (val: number) => {
  const safe = normalizeAngle180(val, 0);
  setExtraLogoAngle(safe);
  setIsOptionBDirty(true);
  persistLogoSetting('shivnaresh_extra_logo_angle', safe);
};

// Active target polymorphic accessors for unified inspector controls
const getActiveTargetStyle = (): LogoStyle => {
  if (activeLogoTarget === 'chest') return chestLogoStyle;
  if (activeLogoTarget === 'pant') return pantLogoStyle;
  if (activeLogoTarget === 'back') return backLogoStyle;
  return extraLogoStyle;
};

const setActiveTargetStyle = (s: LogoStyle) => {
  if (activeLogoTarget === 'chest') {
    setChestLogoStyle(s);
    try { localStorage.setItem('shivnaresh_chest_logo_style', s); } catch { }
  } else if (activeLogoTarget === 'pant') {
    setPantLogoStyle(s);
    try { localStorage.setItem('shivnaresh_pant_logo_style', s); } catch { }
  } else if (activeLogoTarget === 'back') {
    setBackLogoStyle(s);
    try { localStorage.setItem('shivnaresh_back_logo_style', s); } catch { }
  } else {
    setExtraLogoStyle(s);
    try { localStorage.setItem('shivnaresh_extra_logo_style', s); } catch { }
  }
  setIsOptionBDirty(true);
};

const getActiveTargetColor = (): string => {
  if (activeLogoTarget === 'chest') return chestLogoColor || hdLogoColor;
  if (activeLogoTarget === 'pant') return pantLogoColor || hdLogoColor;
  if (activeLogoTarget === 'back') return backLogoColor || hdLogoColor;
  return extraLogoColor || hdLogoColor;
};

const setActiveTargetColor = (c: string) => {
  const normalized = normalizeHexColor(c) || '#ffffff';
  setHdLogoColor(normalized);
  if (activeLogoTarget === 'chest') setChestLogoColor(normalized);
  else if (activeLogoTarget === 'pant') setPantLogoColor(normalized);
  else if (activeLogoTarget === 'back') setBackLogoColor(normalized);
  else setExtraLogoColor(normalized);
  setLogoHexDraft(normalized);
  setLogoHexError(false);
  setIsOptionBDirty(true);
};

useEffect(() => {
  const cur =
    activeLogoTarget === 'chest'
      ? chestLogoColor || hdLogoColor
      : activeLogoTarget === 'pant'
        ? pantLogoColor || hdLogoColor
        : activeLogoTarget === 'back'
          ? backLogoColor || hdLogoColor
          : extraLogoColor || hdLogoColor;
  setLogoHexDraft(normalizeHexColor(cur) || '#ffffff');
  setLogoHexError(false);
}, [activeLogoTarget, chestLogoColor, pantLogoColor, backLogoColor, extraLogoColor, hdLogoColor]);

const resetActiveSlot = () => {
  const def = DEFAULT_SLOT_CONFIG[activeLogoTarget];
  updateActiveX(def.x);
  updateActiveY(def.y);
  updateActiveScale(def.scale);
  updateActiveAngle(def.angle);
  updateActivePerspective(0);
  updateActiveTiltY(0);
  setActiveTargetStyle(def.style);
  setHdLogoBend(0);
  setIsOptionBDirty(true);
};

const getActiveScale = () => {
  if (activeLogoTarget === 'chest') return hdLogoScale;
  if (activeLogoTarget === 'pant') return pantLogoScale;
  if (activeLogoTarget === 'back') return backLogoScale;
  return extraLogoScale;
};

const updateActiveScale = (val: number) => {
  if (activeLogoTarget === 'chest') updateChestScale(val);
  else if (activeLogoTarget === 'pant') updatePantScale(val);
  else if (activeLogoTarget === 'back') updateBackScale(val);
  else updateExtraScale(val);
};

const getActiveX = () => {
  if (activeLogoTarget === 'chest') return hdLogoX;
  if (activeLogoTarget === 'pant') return pantLogoX;
  if (activeLogoTarget === 'back') return backLogoX;
  return extraLogoX;
};

const updateActiveX = (val: number) => {
  if (activeLogoTarget === 'chest') updateChestX(val);
  else if (activeLogoTarget === 'pant') updatePantX(val);
  else if (activeLogoTarget === 'back') updateBackX(val);
  else updateExtraX(val);
};

const getActiveY = () => {
  if (activeLogoTarget === 'chest') return hdLogoY;
  if (activeLogoTarget === 'pant') return pantLogoY;
  if (activeLogoTarget === 'back') return backLogoY;
  return extraLogoY;
};

const updateActiveY = (val: number) => {
  if (activeLogoTarget === 'chest') updateChestY(val);
  else if (activeLogoTarget === 'pant') updatePantY(val);
  else if (activeLogoTarget === 'back') updateBackY(val);
  else updateExtraY(val);
};

const getActiveAngle = () => {
  if (activeLogoTarget === 'chest') return hdLogoAngle;
  if (activeLogoTarget === 'pant') return pantLogoAngle;
  if (activeLogoTarget === 'back') return backLogoAngle;
  return extraLogoAngle;
};

const updateActiveAngle = (val: number) => {
  if (activeLogoTarget === 'chest') updateChestAngle(val);
  else if (activeLogoTarget === 'pant') updatePantAngle(val);
  else if (activeLogoTarget === 'back') updateBackAngle(val);
  else updateExtraAngle(val);
};

const getActivePerspective = (): number => {
  if (activeLogoTarget === 'chest') return hdLogoPerspective;
  if (activeLogoTarget === 'pant') return pantLogoPerspective;
  if (activeLogoTarget === 'back') return backLogoPerspective;
  return extraLogoPerspective;
};

const updateActivePerspective = (val: number) => {
  const clamped = Math.round(clampFinite(val, -1, 1, 0) * 100) / 100;
  if (activeLogoTarget === 'chest') setHdLogoPerspective(clamped);
  else if (activeLogoTarget === 'pant') setPantLogoPerspective(clamped);
  else if (activeLogoTarget === 'back') setBackLogoPerspective(clamped);
  else setExtraLogoPerspective(clamped);
  setIsOptionBDirty(true);
};

const getActiveTiltY = (): number => {
  if (activeLogoTarget === 'chest') return hdLogoTiltY;
  if (activeLogoTarget === 'pant') return pantLogoTiltY;
  if (activeLogoTarget === 'back') return backLogoTiltY;
  return extraLogoTiltY;
};

const updateActiveTiltY = (val: number) => {
  const clamped = Math.round(clampFinite(val, -1, 1, 0) * 100) / 100;
  if (activeLogoTarget === 'chest') setHdLogoTiltY(clamped);
  else if (activeLogoTarget === 'pant') setPantLogoTiltY(clamped);
  else if (activeLogoTarget === 'back') setBackLogoTiltY(clamped);
  else setExtraLogoTiltY(clamped);
  setIsOptionBDirty(true);
};

const isTargetEnabled = (t: LogoTarget): boolean => {
  if (t === 'chest') return showHdLogoOverlay;
  if (t === 'pant') return showPantLogo;
  if (t === 'back') return showBackLogo;
  return showExtraLogo;
};

const toggleTarget = (t: LogoTarget, forceState?: boolean) => {
  if (t === 'chest') setShowHdLogoOverlay((prev) => forceState ?? !prev);
  else if (t === 'pant') setShowPantLogo((prev) => forceState ?? !prev);
  else if (t === 'back') setShowBackLogo((prev) => forceState ?? !prev);
  else setShowExtraLogo((prev) => forceState ?? !prev);
  setIsOptionBDirty(true);
};

const isAnyLogoActive = showHdLogoOverlay || showPantLogo || showBackLogo || showExtraLogo;
const hasActiveBrandText = brandTextLayers.some((l) => Boolean(l && l.enabled !== false && l.text && l.text.trim().length > 0));

const applyPoseContour = (preset: 'front' | 'angled-left' | 'angled-right') => {
  setIsOptionBDirty(true);
  // Keep wordmark curvature strictly flat (0) on pose shifts so left/right/up/down never bends the logo
  setHdLogoCurvature(0);
  setHdLogoCurveDirection('standard');
  if (preset === 'front') {
    setHdLogoAngle(0);
    setHdLogoPerspective(0);
    setHdLogoTiltY(0);
    setPantLogoAngle(0);
    setPantLogoPerspective(0);
    setPantLogoTiltY(0);
    setBackLogoPerspective(0);
    setBackLogoTiltY(0);
    setExtraLogoPerspective(0);
    setExtraLogoTiltY(0);
  } else if (preset === 'angled-left') {
    setHdLogoAngle(-4);
    setHdLogoPerspective(-0.18);
    setPantLogoAngle(-2);
    setPantLogoPerspective(-0.15);
    setBackLogoPerspective(-0.14);
    setExtraLogoPerspective(-0.18);
  } else if (preset === 'angled-right') {
    setHdLogoAngle(4);
    setHdLogoPerspective(0.18);
    setPantLogoAngle(2);
    setPantLogoPerspective(0.15);
    setBackLogoPerspective(0.14);
    setExtraLogoPerspective(0.18);
  }
};

const [draggingLogo, setDraggingLogo] = useState<LogoTarget | null>(null);
const previewContainerRef = useRef<HTMLDivElement>(null);
const imageWrapperRef = useRef<HTMLDivElement>(null);

const getImageElementRect = () => {
  const img = document.getElementById('rendered-main-img') as HTMLImageElement | null;
  if (img && img.naturalWidth && img.naturalHeight) {
    const rect = img.getBoundingClientRect();
    if (rect.width > 10 && rect.height > 10) {
      const scale = Math.min(rect.width / img.naturalWidth, rect.height / img.naturalHeight);
      const renderW = img.naturalWidth * scale;
      const renderH = img.naturalHeight * scale;
      const left = rect.left + (rect.width - renderW) / 2;
      const top = rect.top + (rect.height - renderH) / 2;
      return { left, top, width: renderW, height: renderH };
    }
  }
  const wrapper = imageWrapperRef.current;
  if (wrapper) {
    const wRect = wrapper.getBoundingClientRect();
    if (wRect.width > 10 && wRect.height > 10) return wRect;
  }
  return previewContainerRef.current?.getBoundingClientRect() || null;
};

const handleStartDragLogo = (e: React.MouseEvent | React.TouchEvent, target: LogoTarget) => {
  e.preventDefault();
  e.stopPropagation();
  setDraggingLogo(target);
  setActiveLogoTarget(target);
  setIsOptionBDirty(true);

  const handleMove = (moveEvt: MouseEvent | TouchEvent) => {
    const rect = getImageElementRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;

    const clientX = 'touches' in moveEvt ? moveEvt.touches[0].clientX : moveEvt.clientX;
    const clientY = 'touches' in moveEvt ? moveEvt.touches[0].clientY : moveEvt.clientY;

    const rawX = ((clientX - rect.left) / rect.width) * 100;
    const rawY = ((clientY - rect.top) / rect.height) * 100;

    const clampedX = Math.max(3, Math.min(97, Math.round(rawX * 10) / 10));
    const clampedY = Math.max(3, Math.min(97, Math.round(rawY * 10) / 10));

    if (target === 'chest') {
      updateChestX(clampedX);
      updateChestY(clampedY);
    } else if (target === 'pant') {
      updatePantX(clampedX);
      updatePantY(clampedY);
    } else if (target === 'back') {
      updateBackX(clampedX);
      updateBackY(clampedY);
    } else {
      updateExtraX(clampedX);
      updateExtraY(clampedY);
    }
  };

  const handleEnd = () => {
    setDraggingLogo(null);
    window.removeEventListener('mousemove', handleMove);
    window.removeEventListener('mouseup', handleEnd);
    window.removeEventListener('touchmove', handleMove);
    window.removeEventListener('touchend', handleEnd);
    autoSaveTriggerRef.current?.();
  };

  window.addEventListener('mousemove', handleMove);
  window.addEventListener('mouseup', handleEnd);
  window.addEventListener('touchmove', handleMove, { passive: false });
  window.addEventListener('touchend', handleEnd);
};

/* Area-Selective AI Logo Eraser State & Handlers (Canva-Style Brush & Multi-Area Selection) */
type RubPoint = { x: number; y: number };
type RubStroke = RubPoint[];
type EraseBoxItem = { id: string; x: number; y: number; width: number; height: number };

const [isEraseMode, setIsEraseMode] = useState(false);
const [eraseTool, setEraseTool] = useState<'brush' | 'area'>('brush');
const [brushScalePercent, setBrushScalePercent] = useState<number>(10);
const brushRadius = Math.max(2, Math.min(45, Math.round((brushScalePercent / 100) * 35)));
const [eraseBoxes, setEraseBoxes] = useState<EraseBoxItem[]>([]);
const [activeDrawingBox, setActiveDrawingBox] = useState<EraseBoxItem | null>(null);
const [eraseBox, setEraseBox] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
const [rubStrokes, setRubStrokes] = useState<RubStroke[]>([]);
const rubStrokesRef = useRef<RubStroke[]>([]);
const currentStrokeRef = useRef<RubPoint[]>([]);
const [isRubbing, setIsRubbing] = useState(false);
const [cursorPos, setCursorPos] = useState<{ x: number; y: number } | null>(null);
const rubCanvasRef = useRef<HTMLCanvasElement>(null);
const [eraseUndoStack, setEraseUndoStack] = useState<string[]>([]);
const [eraseRedoStack, setEraseRedoStack] = useState<string[]>([]);
const [isErasing, setIsErasing] = useState(false);
const [isSeamProtect, setIsSeamProtect] = useState(true);
const [renderedImgAspect, setRenderedImgAspect] = useState<number | null>(null);
const [eraseCanvasZoom, setEraseCanvasZoom] = useState<number>(1.0);

const handleSwitchEraseTool = (tool: 'brush' | 'area') => {
  setEraseTool(tool);
  handleClearStrokes();
};

const handleRemoveEraseBox = (id: string) => {
  setEraseBoxes((prev) => {
    const next = prev.filter((b) => b.id !== id);
    setEraseBox(next.length > 0 ? next[next.length - 1] : null);
    return next;
  });
};

const computeRubBoundingBox = (strokes: RubStroke[], radius: number, rectW: number, rectH: number) => {
  if (!strokes || strokes.length === 0) return null;
  let minX = 100, maxX = 0, minY = 100, maxY = 0, total = 0;
  for (const s of strokes) {
    for (const pt of s) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
      total++;
    }
  }
  if (total === 0) return null;

  const padX = ((radius + 2) / (rectW || 380)) * 100;
  const padY = ((radius + 2) / (rectH || 500)) * 100;

  const boxX = Math.max(0, minX - padX);
  const boxY = Math.max(0, minY - padY);
  const boxW = Math.min(100 - boxX, Math.max(1, (maxX - minX) + padX * 2));
  const boxH = Math.min(100 - boxY, Math.max(1, (maxY - minY) + padY * 2));

  return {
    x: Math.round(boxX * 10) / 10,
    y: Math.round(boxY * 10) / 10,
    width: Math.round(boxW * 10) / 10,
    height: Math.round(boxH * 10) / 10,
  };
};

const redrawRubCanvas = (strokes: RubStroke[], activeRadius = brushRadius) => {
  const canvas = rubCanvasRef.current;
  if (!canvas) return;
  const curRect = getImageElementRect();
  if (curRect && curRect.width > 0 && curRect.height > 0) {
    const activeZoom = isEraseMode && eraseCanvasZoom > 1.0 ? eraseCanvasZoom : 1;
    const targetW = Math.round(curRect.width / activeZoom);
    const targetH = Math.round(curRect.height / activeZoom);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!strokes || strokes.length === 0) return;

  ctx.strokeStyle = 'rgba(239, 68, 68, 0.45)';
  ctx.fillStyle = 'rgba(239, 68, 68, 0.45)';
  ctx.lineWidth = activeRadius * 2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const s of strokes) {
    if (s.length === 0) continue;
    const p0x = (s[0].x / 100) * canvas.width;
    const p0y = (s[0].y / 100) * canvas.height;
    ctx.beginPath();
    ctx.arc(p0x, p0y, activeRadius, 0, Math.PI * 2);
    ctx.fill();
    if (s.length > 1) {
      ctx.beginPath();
      ctx.moveTo(p0x, p0y);
      for (let i = 1; i < s.length; i++) {
        ctx.lineTo((s[i].x / 100) * canvas.width, (s[i].y / 100) * canvas.height);
      }
      ctx.stroke();
    }
  }
};

const handleClearStrokes = () => {
  setRubStrokes([]);
  rubStrokesRef.current = [];
  currentStrokeRef.current = [];
  setEraseBoxes([]);
  setActiveDrawingBox(null);
  setEraseBox(null);
  setIsRubbing(false);
  const canvas = rubCanvasRef.current;
  if (canvas) {
    const ctx = canvas.getContext('2d');
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
  }
};

const handleStartEraseSelect = (e: React.MouseEvent | React.TouchEvent) => {
  if (!isEraseMode) return;
  if ((e.target as HTMLElement).closest('button') || (e.target as HTMLElement).closest('input')) return;
  e.preventDefault();
  e.stopPropagation();

  const rect = getImageElementRect();
  if (!rect || rect.width === 0 || rect.height === 0) return;

  const startClientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
  const startClientY = 'touches' in e ? e.touches[0].clientY : e.clientY;

  const startX = Math.max(0, Math.min(100, ((startClientX - rect.left) / rect.width) * 100));
  const startY = Math.max(0, Math.min(100, ((startClientY - rect.top) / rect.height) * 100));

  if (eraseTool === 'area') {
    // Area Selection Mode (Multi-Box Area Selection)
    setActiveDrawingBox({ id: 'drawing', x: startX, y: startY, width: 0, height: 0 });

    const handleMove = (moveEvt: MouseEvent | TouchEvent) => {
      const curRect = getImageElementRect();
      if (!curRect || curRect.width === 0 || curRect.height === 0) return;
      const clientX = 'touches' in moveEvt ? moveEvt.touches[0].clientX : moveEvt.clientX;
      const clientY = 'touches' in moveEvt ? moveEvt.touches[0].clientY : moveEvt.clientY;

      const currX = Math.max(0, Math.min(100, ((clientX - curRect.left) / curRect.width) * 100));
      const currY = Math.max(0, Math.min(100, ((clientY - curRect.top) / curRect.height) * 100));

      const boxX = Math.min(startX, currX);
      const boxY = Math.min(startY, currY);
      const boxW = Math.abs(currX - startX);
      const boxH = Math.abs(currY - startY);

      setActiveDrawingBox({
        id: 'drawing',
        x: Math.round(boxX * 10) / 10,
        y: Math.round(boxY * 10) / 10,
        width: Math.round(boxW * 10) / 10,
        height: Math.round(boxH * 10) / 10,
      });
    };

    const handleEnd = () => {
      setActiveDrawingBox((drawing) => {
        if (drawing && drawing.width >= 0.5 && drawing.height >= 0.5) {
          const finalBox: EraseBoxItem = {
            id: 'box_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
            x: drawing.x,
            y: drawing.y,
            width: drawing.width,
            height: drawing.height,
          };
          setEraseBoxes((prev) => [...prev, finalBox]);
          setEraseBox(finalBox);
          const curRect = getImageElementRect();
          const dispW = (curRect && curRect.width > 20) ? curRect.width : 380;
          const autoScale = Math.max(14, Math.min(80, Math.round((dispW * finalBox.width) / 100)));
          const centerX = Math.round((finalBox.x + finalBox.width / 2) * 10) / 10;
          const centerY = Math.round((finalBox.y + finalBox.height / 2) * 10) / 10;
          const target = centerY > 50 ? 'pant' : 'chest';
          lastErasedSpecRef.current = { scale: autoScale, x: centerX, y: centerY, target };
        }
        return null;
      });
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleEnd);
      window.removeEventListener('touchmove', handleMove);
      window.removeEventListener('touchend', handleEnd);
    };

    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleEnd);
    window.addEventListener('touchmove', handleMove, { passive: false });
    window.addEventListener('touchend', handleEnd);
    return;
  }

  // Brush (Rubbing) Mode
  const activeZoom = eraseCanvasZoom > 1.0 ? eraseCanvasZoom : 1;
  const newStroke: RubPoint[] = [{ x: startX, y: startY }];
  currentStrokeRef.current = newStroke;
  setIsRubbing(true);
  setCursorPos({ x: (startClientX - rect.left) / activeZoom, y: (startClientY - rect.top) / activeZoom });
  redrawRubCanvas([...rubStrokesRef.current, newStroke], brushRadius);

  const handleMove = (moveEvt: MouseEvent | TouchEvent) => {
    const curRect = getImageElementRect();
    if (!curRect || curRect.width === 0 || curRect.height === 0) return;
    const clientX = 'touches' in moveEvt ? moveEvt.touches[0].clientX : moveEvt.clientX;
    const clientY = 'touches' in moveEvt ? moveEvt.touches[0].clientY : moveEvt.clientY;

    const currX = Math.max(0, Math.min(100, ((clientX - curRect.left) / curRect.width) * 100));
    const currY = Math.max(0, Math.min(100, ((clientY - curRect.top) / curRect.height) * 100));

    newStroke.push({ x: currX, y: currY });
    setCursorPos({ x: (clientX - curRect.left) / activeZoom, y: (clientY - curRect.top) / activeZoom });
    redrawRubCanvas([...rubStrokesRef.current, newStroke], brushRadius);
  };

  const handleEnd = () => {
    setIsRubbing(false);
    if (newStroke.length > 0) {
      const next = [...rubStrokesRef.current, newStroke];
      rubStrokesRef.current = next;
      setRubStrokes(next);
      const curRect = getImageElementRect();
      const unzoomedW = curRect ? curRect.width / activeZoom : 380;
      const unzoomedH = curRect ? curRect.height / activeZoom : 500;
      const bbox = computeRubBoundingBox(next, brushRadius, unzoomedW, unzoomedH);
      setEraseBox(bbox);
      if (bbox) {
        const autoScale = Math.max(14, Math.min(80, Math.round((unzoomedW * bbox.width) / 100)));
        const centerX = Math.round((bbox.x + bbox.width / 2) * 10) / 10;
        const centerY = Math.round((bbox.y + bbox.height / 2) * 10) / 10;
        const target = centerY > 50 ? 'pant' : 'chest';
        lastErasedSpecRef.current = { scale: autoScale, x: centerX, y: centerY, target };
      }
    }
    currentStrokeRef.current = [];
    window.removeEventListener('mousemove', handleMove);
    window.removeEventListener('mouseup', handleEnd);
    window.removeEventListener('touchmove', handleMove);
    window.removeEventListener('touchend', handleEnd);
  };

  window.addEventListener('mousemove', handleMove);
  window.addEventListener('mouseup', handleEnd);
  window.addEventListener('touchmove', handleMove, { passive: false });
  window.addEventListener('touchend', handleEnd);
};

const eraseUploadInputRef = useRef<HTMLInputElement>(null);
const [eraseSearchQuery, setEraseSearchQuery] = useState('');
const [showAllMySetsInEraser, setShowAllMySetsInEraser] = useState(false);

const handleLoadImageForEraser = (imageUrl: string) => {
  setMode('removelogo');
  setResult(imageUrl);
  setCleanResultBackup(imageUrl);
  setRenderedImgAspect(null);
  setIsEraseMode(true);
  setEraseBox(null);
  setEraseBoxes([]);
  setRubStrokes([]);
  rubStrokesRef.current = [];
  currentStrokeRef.current = [];
  setEraseUndoStack([]);
  setEraseRedoStack([]);
  setEraseCanvasZoom(1.0);
  setLogoCutStrokes([]);
  setIsLogoCutMode(false);
  setActiveRenderOption('a');
  setShowHdLogoOverlay(false);
  setShowPantLogo(false);
  setShowBackLogo(false);
  setShowExtraLogo(false);
  setIsOptionBDirty(false);
};

useEffect(() => {
  if (embeddedEraseMode && initialEraseImageUrl) {
    handleLoadImageForEraser(initialEraseImageUrl);
  }
}, [embeddedEraseMode, initialEraseImageUrl]);

const handleFileUploadForEraser = async (file: File) => {
  try {
    const dataUrl = await fileToDataUrl(file);
    handleLoadImageForEraser(dataUrl);
  } catch (e: any) {
    alert('Could not load image: ' + (e?.message || e));
  }
};
const [showTierLockModal, setShowTierLockModal] = useState(false);
const [showProfileModal, setShowProfileModal] = useState(false);

/* Try-on inputs */
const [cloth, setCloth] = useState<Pick>(null);
const [selectedClothes, setSelectedClothes] = useState<Array<{ url: string; preview?: string; name: string }>>([]);
/* Smart garment classification */
const [classifiedGarments, setClassifiedGarments] = useState<ClassifiedGarment[]>([]);
const [tryOnTarget, setTryOnTarget] = useState<TryOnTarget | null>(null);

const handleSetTryOnTarget = (target: TryOnTarget) => {
  setTryOnTarget(target);
  try {
    localStorage.setItem('shivnaresh_tryon_target', target);
  } catch { }
  if (target === 'upper') {
    setActiveLogoTarget('chest');
  } else if (target === 'lower') {
    setActiveLogoTarget('pant');
  }
};

function removeSelectedCloth(index: number) {
  setSelectedClothes((prev) => {
    const next = prev.filter((_, i) => i !== index);
    if (cloth && cloth.url === prev[index]?.url) {
      setCloth(next[0] || null);
    }
    return next;
  });
}

function addClassifiedGarment(garment: { url: string; preview?: string; name: string }, explicitRole?: GarmentRole) {
  const role = explicitRole || classifyGarmentByHeuristic(garment.name);
  setClassifiedGarments((prev) => {
    const exists = prev.some((g) => g.url === garment.url);
    if (exists) return prev;
    if (prev.length >= 5) {
      alert('You can upload a maximum of 5 garment reference views.');
      return prev;
    }
    const next = [...prev, { ...garment, role }];
    // Do not auto-select tryOnTarget - mandatory for user to choose Upper, Lower, or Both
    return next;
  });
}

function updateGarmentRole(url: string, newRole: GarmentRole) {
  setClassifiedGarments((prev) => prev.map((g) => g.url === url ? { ...g, role: newRole } : g));
}

function updateGarmentCustomLabel(url: string, customLabel: string) {
  setClassifiedGarments((prev) => prev.map((g) => g.url === url ? { ...g, customLabel } : g));
}

function swapTopAndBottomGarments() {
  setClassifiedGarments((prev) => {
    if (prev.length < 2) return prev;
    const next = [...prev];
    const temp = next[0];
    next[0] = next[1];
    next[1] = temp;
    return next.map((g, idx) => ({
      ...g,
      role: idx === 0 ? 'top-front' : idx === 1 ? 'bottom' : g.role,
    }));
  });
}

function removeClassifiedGarment(url: string) {
  setClassifiedGarments((prev) => prev.filter((g) => g.url !== url));
  // Also remove from selectedClothes and active cloth
  const idx = selectedClothes.findIndex((c) => c.url === url);
  if (idx !== -1) removeSelectedCloth(idx);
  setCloth((c) => (c?.url === url ? null : c));
}
const [model, setModel] = useState<Pick>(null);
const [selectedModels, setSelectedModels] = useState<Array<{ url: string; preview?: string; name: string }>>([]);

function removeSelectedModel(index: number) {
  setSelectedModels((prev) => {
    const next = prev.filter((_, i) => i !== index);
    if (model && model.url === prev[index]?.url) {
      setModel(next[0] || null);
    }
    return next;
  });
}

function toggleModelSelection(item: { url: string; name: string }) {
  const pickItem = { url: item.url, preview: item.url, name: item.name };
  setSelectedModels((prev) => {
    const isSelected = prev.some((p) => p && p.url === item.url);
    if (isSelected) {
      const next = prev.filter((p) => p.url !== item.url);
      if (model?.url === item.url) {
        setModel(next[next.length - 1] || null);
      }
      return next;
    } else {
      if (prev.length >= 10) {
        alert('You can select a maximum of 10 model poses.');
        return prev;
      }
      let base = [...prev];
      if (base.length === 0 && model && model.url !== item.url) {
        base = [{ url: model.url, preview: model.preview || model.url, name: model.name }];
      }
      const next = [...base, pickItem];
      setModel(pickItem);
      return next;
    }
  });
}

const handleModelSelect = toggleModelSelection;
const [prompt, setPrompt] = useState('');
const [aiEnhancing, setAiEnhancing] = useState(false);
const [garmentColor, setGarmentColor] = useState('');
const [isAutoLogoColor, setIsAutoLogoColor] = useState(true);

useEffect(() => {
  if (isAutoLogoColor && garmentColor) {
    setHdLogoColor(getAutoContrastColor(garmentColor));
  }
}, [garmentColor, isAutoLogoColor, getAutoContrastColor]);

/* Model Swap inputs (Slot 1: Kis Model ko change karna hai; Slot 2: Kis Model ke sath change karna hai) */
interface SwapDraft {
  id: string;
  source: Pick | null;
  target: Pick | null;
  prompt?: string;
}
const [swapDrafts, setSwapDrafts] = useState<SwapDraft[]>([
  { id: 'draft-1', source: null, target: null, prompt: '' },
]);
const [activeSwapDraftIndex, setActiveSwapDraftIndex] = useState<number>(0);
const [swapSource, setSwapSource] = useState<Pick>(null);
const [swapTarget, setSwapTarget] = useState<Pick>(null);
const [swapPrompt, setSwapPrompt] = useState('');
const [swapTab, setSwapTab] = useState<'library' | 'uploads'>('library');
const [cancellingJob, setCancellingJob] = useState(false);
const swapSourceInput = useRef<HTMLInputElement>(null);
const swapTargetInput = useRef<HTMLInputElement>(null);

function addSwapDraft() {
  if (swapDrafts.length >= 5) return;
  const newIdx = swapDrafts.length;
  setSwapDrafts((prev) => [...prev, { id: `draft-${newIdx + 1}`, source: null, target: null, prompt: '' }]);
  setActiveSwapDraftIndex(newIdx);
  setSwapSource(null);
  setSwapTarget(null);
}

function removeSwapDraft(idx: number) {
  setSwapDrafts((prev) => {
    if (prev.length <= 1) {
      setSwapSource(null);
      setSwapTarget(null);
      return [{ id: 'draft-1', source: null, target: null, prompt: '' }];
    }
    const next = prev.filter((_, i) => i !== idx);
    const newActive = Math.min(activeSwapDraftIndex, next.length - 1);
    setActiveSwapDraftIndex(newActive);
    setSwapSource(next[newActive]?.source || null);
    setSwapTarget(next[newActive]?.target || null);
    return next;
  });
}

function selectSwapSource(item: Pick | null) {
  setSwapSource(item);
  setSwapDrafts((prev) =>
    prev.map((d, i) => (i === activeSwapDraftIndex ? { ...d, source: item } : d))
  );
}

function selectSwapTarget(item: Pick | null) {
  setSwapTarget(item);
  setSwapDrafts((prev) =>
    prev.map((d, i) => (i === activeSwapDraftIndex ? { ...d, target: item } : d))
  );
}

function switchSwapDraft(idx: number) {
  setActiveSwapDraftIndex(idx);
  const d = swapDrafts[idx];
  if (d) {
    setSwapSource(d.source);
    setSwapTarget(d.target);
    if (typeof d.prompt === 'string') setSwapPrompt(d.prompt);
  }
}

async function handleCancelGeneration() {
  if (!job?.id) return;
  setCancellingJob(true);
  try {
    const res = await api.cancelJob(job.id);
    if (res.refunded && typeof res.refundedCredits === 'number') {
      setUser((prev) => (prev ? { ...prev, credits: prev.credits + res.refundedCredits } : null));
    }
    void api.unlockUser().catch(() => { });
    activePoseIndexRef.current = -1;
    batchPayloadRef.current = null;
    setJob(null);
    setBusy(false);
    generatingRef.current = false;
    setProgress(0);
    setProgressLabel('');
    setError(res.message || 'Generation cancelled and credits refunded.');
  } catch (err) {
    setError(err instanceof Error ? err.message : 'Could not cancel generation');
  } finally {
    setCancellingJob(false);
  }
}

async function handleDeleteOrCancelPose(idx: number, poseId: string) {
  const targetPose = fivePoseItems[idx];
  if (!targetPose) return;

  // 1. If currently generating on GPU: cancel immediately & refund
  if (targetPose.status === 'generating') {
    if (job?.id) {
      await handleCancelGeneration();
    }
    return;
  }

  // 2. If queued / pending: mark cancelled in ref so backend NEVER receives it
  if (targetPose.status === 'pending') {
    if (batchPayloadRef.current) {
      batchPayloadRef.current.items = batchPayloadRef.current.items.map((item) =>
        item.id === poseId ? { ...item, cancelled: true } : item
      );
    }
  }

  // 3. Remove visually from sequence
  setFivePoseItems((prev) => prev.filter((_, pIdx) => pIdx !== idx));
  if (selectedPoseIndex === idx) {
    setSelectedPoseIndex(Math.max(0, idx - 1));
  }
}

function handleCancelRemainingQueue() {
  if (batchPayloadRef.current) {
    batchPayloadRef.current.items = batchPayloadRef.current.items.map((item) => {
      const match = fivePoseItems.find((p) => p.id === item.id);
      if (match && match.status === 'pending') {
        return { ...item, cancelled: true };
      }
      return item;
    });
  }
  setFivePoseItems((prev) => prev.filter((p) => p.status !== 'pending'));
  setProgressLabel('Pending queue cancelled. Remaining poses skipped.');
}

/* Photo guidelines interactive tour state */
const [showPhotoTour, setShowPhotoTour] = useState(false);
const [tourStep, setTourStep] = useState(0);
const [alwaysShowTour, setAlwaysShowTour] = useState(() => {
  return localStorage.getItem('shivnaresh_always_photo_tour') === 'true';
});
// Whenever the user opens the website, tour shows on their first cloth upload of the session
const [tourShownThisSession, setTourShownThisSession] = useState(false);

useEffect(() => {
  try {
    localStorage.removeItem('shivnaresh_photo_tour_completed');
  } catch {
    // ignore
  }
}, []);

const handleInitiateClothUpload = useCallback(() => {
  const isAlways = localStorage.getItem('shivnaresh_always_photo_tour') === 'true';
  if (!tourShownThisSession || isAlways) {
    setTourStep(0);
    setShowPhotoTour(true);
  } else {
    clothInput.current?.click();
  }
}, [tourShownThisSession]);

const handleTourProceedToUpload = useCallback(() => {
  setTourShownThisSession(true);
  setShowPhotoTour(false);
  setTimeout(() => {
    clothInput.current?.click();
  }, 60);
}, []);

const handleTourDismiss = useCallback(() => {
  setTourShownThisSession(true);
  setShowPhotoTour(false);
}, []);

/* Zoom & Macro Crop Download state (Exact 1807×3000 Export) */
const [showZoomCropModal, setShowZoomCropModal] = useState(false);
const [zoomCropImage, setZoomCropImage] = useState<string | null>(null);
const [zoomCropTitle, setZoomCropTitle] = useState('photoshoot-crop');
const [zoomCropOnUse, setZoomCropOnUse] = useState<((url: string) => void) | null>(null);

function openZoomCropForGarment(g: ClassifiedGarment | { url: string; preview?: string; name: string }) {
  setZoomCropImage(g.preview ?? g.url);
  setZoomCropTitle(g.name || 'garment-crop');
  setZoomCropOnUse(() => (croppedUrl: string) => {
    setClassifiedGarments((prev) =>
      prev.map((item) => (item.url === g.url ? { ...item, url: croppedUrl, preview: croppedUrl } : item))
    );
    setSelectedClothes((prev) =>
      prev.map((item) => (item.url === g.url ? { ...item, url: croppedUrl, preview: croppedUrl } : item))
    );
    setCloth((prev) => (prev && prev.url === g.url ? { ...prev, url: croppedUrl, preview: croppedUrl } : prev));
  });
  setShowZoomCropModal(true);
}

function openZoomCropForModel(item: { url: string; preview?: string; name: string }, idx?: number) {
  setZoomCropImage(item.preview ?? item.url);
  setZoomCropTitle(item.name || 'model-crop');
  setZoomCropOnUse(() => (croppedUrl: string) => {
    setSelectedModels((prev) =>
      prev.map((m, i) => (typeof idx === 'number' ? i === idx : m.url === item.url) ? { ...m, url: croppedUrl, preview: croppedUrl } : m)
    );
    setModel((prev) => (prev && prev.url === item.url ? { ...prev, url: croppedUrl, preview: croppedUrl } : prev));
  });
  setShowZoomCropModal(true);
}

/* Edit Render Panel (underneath generated image in result canvas) */
const [isEditOpen, setIsEditOpen] = useState(false);
const [editPrompt, setEditPrompt] = useState('');
const [editRefImage, setEditRefImage] = useState<Pick>(null);
const [isEditingRender, setIsEditingRender] = useState(false);
const isEditingRenderRef = useRef(false);
useEffect(() => {
  isEditingRenderRef.current = isEditingRender;
}, [isEditingRender]);
const editRefInput = useRef<HTMLInputElement>(null);

const [tab, setTab] = useState<'library' | 'uploads' | 'sets'>('library');
const [job, setJob] = useState<Job | null>(null);
const [resultsByMode, setResultsByMode] = useState<Record<string, string | null>>({});
const result = resultsByMode[mode] ?? null;
/* Per-model locked logo anchor memory (loaded once from MongoDB — 0 polling, 0% idle CPU) */
const [modelAnchors, setModelAnchors] = useState<Record<string, LogoAnglePreset>>({});
const [modelAnchorFlash, setModelAnchorFlash] = useState('');
const lastAutoAppliedAnchorRef = useRef('');

const getModelAnchorKey = (m: Pick): string => {
  if (!m) return '';
  const raw = (m.name || '').trim() || (m.url || '').split('?')[0].split('/').pop() || '';
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64);
};
const activeModelAnchorKey = getModelAnchorKey(model);
const hasSavedModelAnchor = Boolean(activeModelAnchorKey && modelAnchors[activeModelAnchorKey]);

useEffect(() => {
  if (embeddedEraseMode) return;
  let cancelled = false;
  api
    .getBrandPresets('angle')
    .then((res) => {
      if (cancelled || !Array.isArray(res?.items)) return;
      const anchors: Record<string, LogoAnglePreset> = {};
      const remotePresets: LogoAnglePreset[] = [];
      for (const it of res.items) {
        if (!it.payload || typeof it.payload !== 'object') continue;
        if (it.id.startsWith('model_anchor_')) {
          const key = it.id.slice('model_anchor_'.length);
          anchors[key] = { ...(it.payload as unknown as LogoAnglePreset), id: it.id, name: it.name };
        } else {
          remotePresets.push({ ...(it.payload as unknown as LogoAnglePreset), id: it.id, name: it.name });
        }
      }
      setModelAnchors(anchors);
      if (remotePresets.length > 0) {
        setLogoAnglePresets((prev) => {
          const byId = new Map(prev.map((p) => [p.id, p]));
          for (const rp of remotePresets) byId.set(rp.id, rp);
          const merged = Array.from(byId.values());
          try { localStorage.setItem(LOGO_ANGLE_PRESETS_KEY, JSON.stringify(merged)); } catch { }
          return merged;
        });
      }
    })
    .catch(() => { });
  return () => {
    cancelled = true;
  };
}, []);

// Auto-apply saved model anchor ONCE when model or edited image changes (never fights manual drags)
useEffect(() => {
  if (!activeModelAnchorKey) return;
  const savedAnchor = modelAnchors[activeModelAnchorKey];
  if (!savedAnchor) return;
  const applySig = `${activeModelAnchorKey}::${cleanResultBackup || result || ''}`;
  if (lastAutoAppliedAnchorRef.current === applySig) return;
  lastAutoAppliedAnchorRef.current = applySig;
  applyLogoAnglePreset(savedAnchor);
}, [activeModelAnchorKey, modelAnchors, cleanResultBackup, result]);

const saveAnchorForActiveModel = () => {
  if (!activeModelAnchorKey || !model) return;
  const presetId = `model_anchor_${activeModelAnchorKey}`;
  const snap = captureCurrentLogoSnapshot();
  const record: LogoAnglePreset = {
    id: presetId,
    name: `Model: ${(model.name || activeModelAnchorKey).slice(0, 50)}`,
    builtIn: false,
    ...snap,
  };
  setModelAnchors((prev) => ({ ...prev, [activeModelAnchorKey]: record }));
  lastAutoAppliedAnchorRef.current = `${activeModelAnchorKey}::${cleanResultBackup || result || ''}`;
  setModelAnchorFlash(activeModelAnchorKey);
  setTimeout(() => setModelAnchorFlash((cur) => (cur === activeModelAnchorKey ? '' : cur)), 1800);
  void api
    .saveBrandPreset({
      id: presetId,
      kind: 'angle',
      name: record.name,
      payload: record as unknown as Record<string, unknown>,
    })
    .catch(() => { });
};
const setResult = (next: string | null | ((prev: string | null) => string | null)) => {
  setResultsByMode((prev) => {
    const cur = prev[mode] ?? null;
    const val = typeof next === 'function' ? next(cur) : next;
    return { ...prev, [mode]: val };
  });
};
const [error, setError] = useState('');
const [busy, setBusy] = useState(false);
const [videoBusy, setVideoBusy] = useState(false);
const isGlobalBusy = busy || videoBusy;

/* Auto-detect high-contrast logo color from background fabric luminance */
const autoDetectContrastColor = useCallback((imgUrl?: string | null) => {
  const targetUrl = imgUrl || cleanResultBackup || result || userGenerations[0]?.url;
  if (!targetUrl) return;
  try {
    const proxied = targetUrl.startsWith('data:') ? targetUrl : getProxiedImageUrl(resolveImageUrl(targetUrl));
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = Math.min(img.naturalWidth || 500, 500);
        canvas.height = Math.min(img.naturalHeight || 500, 500);
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const slotX =
          activeLogoTarget === 'chest'
            ? hdLogoX
            : activeLogoTarget === 'pant'
              ? pantLogoX
              : activeLogoTarget === 'back'
                ? backLogoX
                : extraLogoX;
        const slotY =
          activeLogoTarget === 'chest'
            ? hdLogoY
            : activeLogoTarget === 'pant'
              ? pantLogoY
              : activeLogoTarget === 'back'
                ? backLogoY
                : extraLogoY;
        const px = Math.floor((canvas.width * clampFinite(slotX, 0, 100, 50)) / 100);
        const py = Math.floor((canvas.height * clampFinite(slotY, 0, 100, 30)) / 100);
        const sx = Math.max(0, Math.min(canvas.width - 12, px - 6));
        const sy = Math.max(0, Math.min(canvas.height - 12, py - 6));
        const pData = ctx.getImageData(sx, sy, Math.min(12, canvas.width), Math.min(12, canvas.height)).data;
        let rTot = 0, gTot = 0, bTot = 0, count = 0;
        for (let i = 0; i < pData.length; i += 4) {
          if (pData[i + 3] < 20) continue;
          rTot += pData[i];
          gTot += pData[i + 1];
          bTot += pData[i + 2];
          count++;
        }
        if (count > 0) {
          const lum = 0.2126 * (rTot / count) + 0.7152 * (gTot / count) + 0.0722 * (bTot / count);
          const detected = lum > 135 ? '#111111' : '#ffffff';
          setHdLogoColor(detected);
          if (activeLogoTarget === 'chest') setChestLogoColor(detected);
          else if (activeLogoTarget === 'pant') setPantLogoColor(detected);
          else if (activeLogoTarget === 'back') setBackLogoColor(detected);
          else setExtraLogoColor(detected);
          setLogoHexDraft(detected);
          setLogoHexError(false);
          setIsOptionBDirty(true);
        }
      } catch {
        // Cross-origin fallback
      }
    };
    img.onerror = () => { };
    img.src = proxied;
  } catch { }
}, [result, cleanResultBackup, userGenerations, activeLogoTarget, hdLogoX, hdLogoY, pantLogoX, pantLogoY, backLogoX, backLogoY, extraLogoX, extraLogoY]);

/* Batch Engine State (5-Pose Multi-Angle or Multi-Model / Multi-Garment) */
const [fivePoseItems, setFivePoseItems] = useState<PoseItem[]>([]);
const [selectedPoseIndex, setSelectedPoseIndex] = useState<number>(0);
const activePoseIndexRef = useRef<number>(-1);
const isPollingRef = useRef<boolean>(false);
const batchPayloadRef = useRef<{
  isFivePose: boolean;
  total: number;
  payload: Record<string, unknown>;
  basePrompt: string;
  items: Array<{
    id: string;
    name: string;
    angle: string;
    icon: string;
    model?: Pick;
    cloth?: Pick;
    sourceModel?: Pick;
    targetModel?: Pick;
    promptSuffix?: string;
    garmentOptions?: GarmentOptions;
    cancelled?: boolean;
  }>;
} | null>(null);

const [uploading, setUploading] = useState(false);
const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number; kind: 'cloth' | 'model'; pct?: number } | null>(null);
const [mySetsGlobalUpload, setMySetsGlobalUpload] = useState<{ current: number; total: number; pct?: number } | null>(null);
const [visitedMySets, setVisitedMySets] = useState<boolean>(pageView === 'my-sets');
useEffect(() => {
  if (pageView === 'my-sets' && !visitedMySets) setVisitedMySets(true);
}, [pageView, visitedMySets]);

/* Generation confirmation modal */
const [showConfirmModal, setShowConfirmModal] = useState(false);

/* Progress tracking */
const [progress, setProgress] = useState(0);
const [progressLabel, setProgressLabel] = useState('');
const [genStartTime, setGenStartTime] = useState(0);
const [elapsedSec, setElapsedSec] = useState(0);

const generatingRef = useRef(false);
const clothInput = useRef<HTMLInputElement>(null);
const modelInput = useRef<HTMLInputElement>(null);

const activeMode = MODES.find((m) => m.id === mode)!;
const creditCost = quality === '2k' ? 3 : 1;
const effectiveModels = selectedModels.length > 0 ? selectedModels : (model ? [model] : []);
// Smart garment role selectors — computed from classifiedGarments
const explicitBottom = classifiedGarments.find((g) => g.role === 'bottom' || g.role === 'bottoms' || g.role === 'left-bottom' || g.role === 'right-bottom');
const bottomGarment: Pick | null = (() => {
  if (explicitBottom) return { url: explicitBottom.url, preview: explicitBottom.preview, name: explicitBottom.name };
  // In Full Outfit mode, if 2+ garments are present, 2nd garment is automatically Bottom
  if (tryOnTarget === 'both' && classifiedGarments.length >= 2) {
    const g = classifiedGarments[1];
    return { url: g.url, preview: g.preview, name: g.name };
  }
  return null;
})();
const bottomBackGarment: Pick | null = (() => {
  const g = classifiedGarments.find((g) => (g.role as string) === 'bottom_back' || (g.role as string) === 'bottom-back' || /bottom.*back|back.*bottom|back.*pant|pant.*back|back.*pocket/i.test(`${g.role || ''} ${g.name || ''}`)) ?? explicitBottom;
  return g ? { url: g.url, preview: g.preview, name: g.name } : null;
})();
const topFrontGarment: Pick | null = (() => {
  const g = classifiedGarments.find((g) => g.role === 'top-front' || g.role === 'tops-front') ?? classifiedGarments[0];
  return g ? { url: g.url, preview: g.preview, name: g.name } : null;
})();
const topBackGarment: Pick | null = (() => {
  const g = classifiedGarments.find((g) => g.role === 'top-back' || g.role === 'tops-back') ?? classifiedGarments.find((g) => g.role === 'top-front' || g.role === 'tops-front') ?? classifiedGarments[0];
  return g ? { url: g.url, preview: g.preview, name: g.name } : null;
})();
const hasClassifiedGarments = classifiedGarments.length > 0;
const multiBatchCount = (mode === 'tryon' && effectiveModels.length > 1)
  ? effectiveModels.length
  : 1;

const validSwapDrafts = swapDrafts.filter((d) => Boolean(d.source?.url && d.target?.url));

const totalRequiredCredits = mode === 'swap'
  ? (validSwapDrafts.length > 1 ? validSwapDrafts.length * creditCost : creditCost)
  : (multiBatchCount > 1 ? (multiBatchCount * creditCost) : creditCost);

async function handleRetrySinglePose(idx: number) {
  const targetPose = fivePoseItems[idx];
  if (!targetPose || busy) return;
  try {
    setBusy(true);
    generatingRef.current = true;
    setError('');
    setProgress(5);
    setProgressLabel(`Retrying ${targetPose.name}…`);
    setFivePoseItems((prev) =>
      prev.map((p, i) => (i === idx ? { ...p, status: 'generating' } : p))
    );
    setSelectedPoseIndex(idx);
    activePoseIndexRef.current = idx;

    const isBack = /back|rear|behind|reverse|peche|dorsal/i.test(
      `${targetPose.model?.name || ''} ${targetPose.model?.url || ''} ${targetPose.promptSuffix || ''}`
    );

    const effectiveCloth = tryOnTarget === 'lower'
      ? (isBack && bottomBackGarment ? bottomBackGarment : (bottomGarment || cloth))
      : (isBack && topBackGarment ? topBackGarment : (topFrontGarment || cloth));

    const payload: Record<string, unknown> = {
      mode: tryOnTarget === 'both' ? (bottomGarment?.url ? 'outfit' : 'tryon') : 'tryon',
      resolution: quality,
      poseAngle: isBack ? 'back' : 'front',
      tryOnTarget,
      category: tryOnTarget === 'lower' ? 'bottoms' : tryOnTarget === 'both' ? 'one-pieces' : 'tops',
      ...(targetPose.model?.url ? { model: targetPose.model.url } : {}),
      ...(tryOnTarget === 'both' ? (
        bottomGarment?.url ? {
          mode: 'outfit',
          topCloth: (isBack && topBackGarment?.url) ? topBackGarment.url : (topFrontGarment?.url || cloth?.url),
          bottomCloth: bottomGarment.url,
        } : {
          mode: 'tryon',
          cloth: (isBack && topBackGarment?.url) ? topBackGarment.url : (topFrontGarment?.url || cloth?.url),
          source: (isBack && topBackGarment?.url) ? topBackGarment.url : (topFrontGarment?.url || cloth?.url),
          category: 'one-pieces',
        }
      ) : tryOnTarget === 'lower' ? {
        mode: 'tryon',
        category: 'bottoms',
        tryOnTarget: 'lower',
        cloth: (isBack && bottomBackGarment?.url) ? bottomBackGarment.url : (bottomGarment?.url || effectiveCloth?.url),
        source: (isBack && bottomBackGarment?.url) ? bottomBackGarment.url : (bottomGarment?.url || effectiveCloth?.url),
      } : {
        ...(effectiveCloth?.url ? { cloth: effectiveCloth.url, source: effectiveCloth.url } : {}),
      }),
    };

    if (hasClassifiedGarments && classifiedGarments.length > 0) {
      payload.garmentViews = classifiedGarments.map((g, vIdx) => ({
        url: g.url,
        role: g.role,
        label: (g.role === 'custom' && g.customLabel?.trim())
          ? g.customLabel.trim()
          : (GARMENT_ROLE_LABELS[g.role] || `View ${vIdx + 1}`),
      }));
    }

    payload.prompt = `${prompt.trim()} ${targetPose.promptSuffix || ''}`.trim();

    await api.unlockUser().catch(() => { });
    const res = await api.generate(payload);
    if (typeof res.credits === 'number') {
      setUser((prev) => (prev ? { ...prev, credits: res.credits! } : null));
    }
    setJob({ id: res.id, status: 'starting' });
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : 'Retry failed';
    setError(`Retry for ${targetPose.name} failed: ${errMsg}`);
    setFivePoseItems((prev) =>
      prev.map((p, i) => (i === idx ? { ...p, status: 'failed' } : p))
    );
    setBusy(false);
    generatingRef.current = false;
    activePoseIndexRef.current = -1;
  }
}

const previousGarmentsList = (() => {
  const map = new Map<string, { id?: string; url: string; name: string; at: number }>();
  uploads.forEach((u) => {
    const isModel = u.kind === 'model' || u.id?.startsWith('model-') || u.url?.includes('model-');
    const cleanUrl = normalizeStudioAssetUrl(u.url);
    if (!isModel && cleanUrl && !brokenImageUrls.has(cleanUrl)) {
      map.set(cleanUrl, { id: u.id, url: cleanUrl, name: u.name || 'Garment', at: u.at || 0 });
    }
  });
  uploadSets.forEach((s) => {
    const cleanUrl = normalizeStudioAssetUrl(s.clothUrl);
    if (cleanUrl && !map.has(cleanUrl) && !brokenImageUrls.has(cleanUrl)) {
      map.set(cleanUrl, { url: cleanUrl, name: s.clothName || 'Saved Garment', at: s.createdAt || 0 });
    }
  });
  // Sort descending by timestamp: newest / most recently uploaded image is ALWAYS FIRST!
  return Array.from(map.values()).sort((a, b) => (b.at || 0) - (a.at || 0));
})();

const previousModelsList = (() => {
  const map = new Map<string, { id?: string; url: string; name: string; at: number }>();
  uploads.forEach((u) => {
    const isModel = u.kind === 'model' || u.id?.startsWith('model-') || u.url?.includes('model-');
    const cleanUrl = normalizeStudioAssetUrl(u.url);
    if (isModel && cleanUrl && !brokenImageUrls.has(cleanUrl)) {
      const rawName = u.name || '';
      const cleanName = rawName.replace(/\.[^/.]+$/, '').trim().toLowerCase();
      // Deduplicate identical model poses (e.g. repeated uploads of 01_three-quarter_hand-at-hip)
      const key = cleanName && !/^custom model|model|upload$/i.test(cleanName) ? cleanName : cleanUrl;
      const existing = map.get(key);
      if (!existing || (u.at || 0) > (existing.at || 0)) {
        map.set(key, { id: u.id, url: cleanUrl, name: u.name || 'Custom Model', at: u.at || 0 });
      }
    }
  });
  uploadSets.forEach((s) => {
    const cleanUrl = normalizeStudioAssetUrl(s.modelUrl);
    if (cleanUrl && !brokenImageUrls.has(cleanUrl)) {
      const rawName = s.modelName || '';
      const cleanName = rawName.replace(/\.[^/.]+$/, '').trim().toLowerCase();
      const key = cleanName && !/^custom model|model|upload$/i.test(cleanName) ? cleanName : cleanUrl;
      const existing = map.get(key);
      if (!existing || (s.createdAt || 0) > (existing.at || 0)) {
        map.set(key, { url: cleanUrl, name: s.modelName || 'Studio Model', at: s.createdAt || 0 });
      }
    }
  });
  // Sort descending by timestamp: newest / most recently uploaded model is ALWAYS FIRST!
  return Array.from(map.values()).sort((a, b) => (b.at || 0) - (a.at || 0));
})();

useEffect(() => {
  if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission();
  }
  // Preload guideline images so first-time upload tour opens instantly with 0 latency
  PHOTO_GUIDE_STEPS.forEach((s) => {
    const img1 = new Image();
    img1.src = s.doImage;
    const img2 = new Image();
    img2.src = s.dontImage;
  });
}, []);

const loadUploads = useCallback(async () => {
  try {
    const res = await api.uploads();
    setUploads(res.items);
  } catch {
    /* non-fatal */
  }
}, []);

const handleDeleteUpload = useCallback(async (id: string | undefined, url: string) => {
  setUploads((prev) => prev.filter((u) => (id ? u.id !== id : u.url !== url)));
  if (!id) return;
  try {
    await api.deleteUpload(id);
  } catch (err: any) {
    void loadUploads();
    setError(err?.message || 'Failed to delete upload');
  }
}, [loadUploads]);

const loadUploadSets = useCallback(async () => {
  setLoadingSets(true);
  try {
    const res = await api.uploadSets();
    const items = res.items || [];
    setUploadSets(items);
    try {
      const light = items.slice(0, 30).map((s) => ({
        ...s,
        clothUrl: s.clothUrl && s.clothUrl.length > 150000 ? '' : s.clothUrl,
        modelUrl: s.modelUrl && s.modelUrl.length > 150000 ? '' : s.modelUrl,
      }));
      localStorage.setItem('cached_upload_sets', JSON.stringify(light));
    } catch { }
  } catch {
    /* non-fatal */
  } finally {
    setLoadingSets(false);
  }
}, []);

const loadCustomRequests = useCallback(async () => {
  setLoadingRequests(true);
  try {
    setCustomRequests((await api.customRequests()).items);
  } catch {
    /* non-fatal */
  } finally {
    setLoadingRequests(false);
  }
}, []);

const [userDeliveriesCount, setUserDeliveriesCount] = useState<number>(0);
void userDeliveriesCount;

const loadDeliveriesUnread = useCallback(async () => {
  try {
    const res = await api.getUserDeliveries();
    setDeliveriesUnreadCount(res.unreadCount || 0);
    setUserDeliveriesCount((res.items || []).length);
  } catch {
    /* non-fatal */
  }
}, []);

const loadUserGenerations = useCallback(async () => {
  const seq = ++loadGenSeqRef.current;
  setLoadingGenerations(true);
  try {
    const res = await api.userGenerations();
    if (seq !== loadGenSeqRef.current) return;
    const items = (res.items || []).map(normalizeGen).filter((g) => Boolean(g.id) && Boolean(getBestGenUrl(g)));
    const now = Date.now();
    setUserGenerations((prev) => {
      const prevMap = new Map(prev.map((p) => [p.id, p]));
      const mergedItems = items.map((it) => {
        const local = prevMap.get(it.id);
        if (!local) return it;
        const localMutAt = Math.max(local.folderMovedAt || 0, local.updatedAt || 0);
        const serverMutAt = Math.max(it.folderMovedAt || 0, it.updatedAt || 0, it.createdAt || 0);
        // Preserve recent local folder/metadata edits if an in-flight GET resolved with stale state
        if (localMutAt > serverMutAt && now - localMutAt < 60000) {
          return {
            ...it,
            folder: local.folder ?? it.folder,
            folderMovedAt: local.folderMovedAt ?? it.folderMovedAt,
            updatedAt: local.updatedAt ?? it.updatedAt,
            title: local.title ?? it.title,
            isEdited: local.isEdited ?? it.isEdited,
          };
        }
        return it;
      });
      const itemIds = new Set(mergedItems.map((it) => it.id));
      const recentOptimistic = prev.filter(
        (p) => !itemIds.has(p.id) && !p.deleted && !p.isDeleted && now - (p.createdAt || 0) < 60000 && Boolean(getBestGenUrl(p))
      );
      const next = [...recentOptimistic, ...mergedItems];
      cacheUserGenerations(next);
      return next;
    });
  } catch {
    /* non-fatal */
  } finally {
    if (seq === loadGenSeqRef.current) {
      setLoadingGenerations(false);
    }
  }
}, []);

const allStudioTabs = useMemo(() => {
  const mySetsCount = userGenerations.length + uploadSets.length;
  return [
    { id: 'studio', label: 'Studio Canvas' },
    { id: 'color-swap', label: 'Color Swap' },
    { id: 'my-sets', label: 'My Sets' + (mySetsCount ? ` (${mySetsCount})` : '') },
    { id: 'description', label: 'AI Description' },
  ];
}, [userGenerations.length, uploadSets.length]);

const visibleStudioTabs = useMemo(() => {
  // Admins always have access to all studio tabs
  if (user?.role === 'admin' || user?.isAdmin) {
    return allStudioTabs;
  }
  const effectiveTabs =
    user?.allowedTabs && Array.isArray(user.allowedTabs) && user.allowedTabs.length > 0
      ? user.allowedTabs
      : globalAllowedTabs;
  if (effectiveTabs && Array.isArray(effectiveTabs) && effectiveTabs.length > 0) {
    return allStudioTabs.filter((tab) => effectiveTabs.includes(tab.id));
  }
  return allStudioTabs;
}, [allStudioTabs, user?.allowedTabs, globalAllowedTabs, user?.role, user?.isAdmin]);

useEffect(() => {
  if (embeddedEraseMode) return;
  api.getTabVisibility().then((res) => {
    if (Array.isArray(res?.allowedTabs) && res.allowedTabs.length > 0) {
      setGlobalAllowedTabs(res.allowedTabs);
    }
  }).catch(() => { });
}, []);

const playedNotifSoundsRef = useRef<Set<string>>((() => {
  try {
    const raw = localStorage.getItem('sn_played_notif_sounds');
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set<string>(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set<string>();
  }
})());

const playNotificationChime = useCallback(() => {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [587.33, 880]; // D5 -> A5 crisp chime
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.32);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.34);
    });
    setTimeout(() => {
      void ctx.close().catch(() => { });
    }, 900);
  } catch {
    /* AudioContext may be blocked before user gesture */
  }
}, []);

useEffect(() => {
  if (!user) return;
  let active = true;
  const fetchNotifs = () => {
    if (typeof document !== 'undefined' && (document.hidden || document.visibilityState !== 'visible')) return;
    api.getNotifications().then((res) => {
      if (!active || !Array.isArray(res?.notifications)) return;
      const fresh = res.notifications.filter((n) => n?.id && !playedNotifSoundsRef.current.has(n.id));
      if (fresh.length > 0) {
        fresh.forEach((n) => playedNotifSoundsRef.current.add(n.id));
        try {
          const arr = Array.from(playedNotifSoundsRef.current).slice(-200);
          localStorage.setItem('sn_played_notif_sounds', JSON.stringify(arr));
        } catch { }
        playNotificationChime();
      }
      setUserNotifications(res.notifications);
    }).catch(() => { });
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') fetchNotifs();
  };
  if (embeddedEraseMode) return;
  fetchNotifs();
  const timer = setInterval(fetchNotifs, 45000);
  document.addEventListener('visibilitychange', onVisibilityChange);
  return () => {
    active = false;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}, [user, playNotificationChime, embeddedEraseMode]);

useEffect(() => {
  if (pageView !== 'compare' && visibleStudioTabs.length > 0 && !visibleStudioTabs.some((t) => t.id === pageView)) {
    setPageView(visibleStudioTabs[0].id as any);
  }
}, [visibleStudioTabs, pageView]);

useEffect(() => {
  let cancelled = false;
  (async () => {
    // 0. Pre-fetch archive media immediately in background if session token exists (skip in embedded Bulk Erase mode)
    const prefetchedArchive = !embeddedEraseMode && Boolean(getToken());
    if (prefetchedArchive) {
      void Promise.allSettled([
        loadUploadSets(),
        loadUserGenerations(),
        loadUploads(),
        loadCustomRequests(),
        loadDeliveriesUnread(),
      ]);
    }

    // 1. Immediately fetch models & studio settings in parallel (skip heavy models fetch in embedded Erase mode)
    void Promise.allSettled([
      api.studio().catch(() => null),
      embeddedEraseMode ? Promise.resolve({ categories: [] }) : api.models().catch(() => ({ categories: [] })),
    ]).then(([sRes, mRes]) => {
      if (cancelled) return;
      const s = sRes.status === 'fulfilled' ? sRes.value : null;
      const m = mRes.status === 'fulfilled' ? mRes.value : null;
      if (s) {
        setSettings(s);
        setPrompt((prev) => prev || s.defaultPrompt || '');
        if (s.defaultMode && !embeddedEraseMode) {
          let hasSavedMode = false;
          try {
            const saved = localStorage.getItem('pixeljadu_studio_mode');
            hasSavedMode = Boolean(saved && MODES.some((m) => m.id === saved));
          } catch { }
          if (!hasSavedMode) setMode(s.defaultMode as ModeId);
        }
        if (s.defaultModel && m?.categories) {
          const found = m.categories.flatMap((c) => c.items).find((i) => i.id === s.defaultModel);
          if (found) setModel({ url: found.url, name: found.name });
        }
      }
      if ((m as any)?.seasons && Array.isArray((m as any).seasons) && (m as any).seasons.length > 0) {
        setModelSeasons((m as any).seasons);
      }
      if (m?.categories && m.categories.length > 0) {
        setCategories(m.categories);
        try {
          localStorage.setItem('cached_studio_models', JSON.stringify(m.categories));
        } catch { }
      }
    });

    // 2. Resilient session check with automatic retry for server waking up
    let me: User | null = null;
    let backendReached = false;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (cancelled) return;
      try {
        const res = await api.me();
        backendReached = true;
        me = res.user;
        break;
      } catch (e: any) {
        if (e instanceof ApiError && e.status === 401) {
          backendReached = true;
          me = null;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 500 : 1200));
      }
    }

    if (cancelled) return;

    if (!backendReached) {
      setError('Studio connecting… Please refresh if it does not load automatically.');
      return;
    }
    if (!me) {
      setError('');
      setUser(null);
      try { localStorage.removeItem('cached_current_user'); } catch { }
      setQuality('1k');
      return;
    }

    setError('');
    setUser(me);
    try {
      localStorage.setItem('cached_current_user', JSON.stringify(me));
    } catch { }
    void api.unlockUser().catch(() => { });

    // Always default to 1K Standard across all plans (including Ultra)
    setQuality('1k');

    // Secondary panels loaded concurrently (skip if already prefetched or in embedded Erase mode)
    if (!prefetchedArchive && !embeddedEraseMode) {
      void Promise.allSettled([
        loadUploads(),
        loadUploadSets(),
        loadCustomRequests(),
        loadDeliveriesUnread(),
        loadUserGenerations(),
      ]);
    }
  })();

  return () => {
    cancelled = true;
  };
}, [loadUploadSets, loadCustomRequests, loadDeliveriesUnread, loadUserGenerations, loadUploads]);

/* Deliveries tab removed — skip background unread polling to keep CPU idle */

/* Poll job */
useEffect(() => {
  if (!job || job.status === 'completed' || job.status === 'failed') return;

  let isSubscribed = true;

  const timer = setInterval(async () => {
    if (typeof document !== 'undefined' && document.hidden) return;
    if (isPollingRef.current) return;
    isPollingRef.current = true;

    try {
      if (!isSubscribed) return;
      const next = await api.job(job.id);
      if (!isSubscribed) return;

      const isBatchRunning = activePoseIndexRef.current >= 0 && Boolean(batchPayloadRef.current);

      const stage = PROGRESS_STAGES[next.status] || { label: next.status, percent: 30 };
      setProgressLabel(stage.label);

      if (next.status === 'processing') {
        setProgress((prev) => Math.min(92, prev + 2.5));
      } else {
        setProgress(stage.percent);
      }

      if (next.status === 'completed' && next.output?.[0]) {
        clearInterval(timer);
        const imgUrl = next.output[0];

        if (isBatchRunning && batchPayloadRef.current) {
          const currentIdx = activePoseIndexRef.current;
          const batchCtx = batchPayloadRef.current;
          const currentItem = batchCtx.items[currentIdx];

          // Mark current item completed
          setFivePoseItems((prev) =>
            prev.map((p, idx) => (idx === currentIdx ? { ...p, status: 'completed', url: imgUrl, jobId: next.id } : p))
          );
          setResult(imgUrl);
          setCleanResultBackup(imgUrl);
          setActiveRenderOption('b');
          setShowHdLogoOverlay(true);
          setShowPantLogo(true);
          setIsEraseMode(false);
          autoDetectContrastColor(imgUrl);
          setSelectedPoseIndex(currentIdx);
          const saveBatchGen = async () => {
            const payload = {
              id: next.id,
              jobId: next.id,
              type: 'image' as const,
              url: imgUrl,
              prompt: prompt.trim() || `${currentItem?.name || 'Studio Render'} (${currentIdx + 1}/${batchCtx.total})`,
              resolution: quality,
            };
            try {
              const res = await api.saveUserGeneration(payload);
              if (res) {
                setUserGenerations((prev) => [res, ...prev.filter((g) => g.id !== res.id && g.url !== imgUrl)]);
                void loadUserGenerations();
              }
            } catch {
              try {
                const res = await api.saveUserGeneration(payload);
                if (res) {
                  setUserGenerations((prev) => [res, ...prev.filter((g) => g.id !== res.id && g.url !== imgUrl)]);
                  void loadUserGenerations();
                }
              } catch (saveErr) {
                console.warn('[generations] Auto-save failed after retry:', saveErr);
              }
            }
          };
          void saveBatchGen();

          // Find next uncancelled pending item in batch sequence
          let nextItemIdx = -1;
          for (let i = currentIdx + 1; i < batchCtx.items.length; i++) {
            const candidate = batchCtx.items[i];
            if (!candidate.cancelled) {
              nextItemIdx = i;
              break;
            }
          }

          if (nextItemIdx !== -1) {
            // Advance to next uncancelled item in sequence
            activePoseIndexRef.current = nextItemIdx;
            const nextItem = batchCtx.items[nextItemIdx];
            setFivePoseItems((prev) =>
              prev.map((p, idx) => (idx === nextItemIdx ? { ...p, status: 'generating' } : p))
            );
            setProgress(Math.round(((currentIdx + 1) / batchCtx.total) * 100));
            setProgressLabel(`Completed ${currentIdx + 1}/${batchCtx.total}! Cooling down 2s before ${nextItem.name}…`);

            // Delay between consecutive batch requests to eliminate 409 concurrency lock collision
            await new Promise((resolve) => setTimeout(resolve, 2000));

            // Check if cancelled during the delay
            if (!isSubscribed || !batchPayloadRef.current || batchPayloadRef.current.items[nextItemIdx]?.cancelled) {
              activePoseIndexRef.current = -1;
              batchPayloadRef.current = null;
              setBusy(false);
              generatingRef.current = false;
              setJob(null);
              return;
            }

            const nextIsBack = /back|rear|behind|reverse|peche|dorsal/i.test(`${nextItem.model?.name || ''} ${nextItem.model?.url || ''} ${nextItem.promptSuffix || ''}`);

            const nextPayload: Record<string, unknown> = {
              ...batchCtx.payload,
              poseAngle: nextIsBack ? 'back' : 'front',
              ...(nextItem.model?.url ? { model: nextItem.model.url } : {}),
              ...(tryOnTarget === 'both' ? (
                bottomGarment?.url ? {
                  mode: 'outfit',
                  topCloth: (nextIsBack && topBackGarment?.url) ? topBackGarment.url : (topFrontGarment?.url || cloth?.url),
                  bottomCloth: bottomGarment.url,
                } : {
                  mode: 'tryon',
                  cloth: (nextIsBack && topBackGarment?.url) ? topBackGarment.url : (topFrontGarment?.url || cloth?.url),
                  source: (nextIsBack && topBackGarment?.url) ? topBackGarment.url : (topFrontGarment?.url || cloth?.url),
                  category: 'one-pieces',
                }
              ) : tryOnTarget === 'lower' ? {
                mode: 'tryon',
                category: 'bottoms',
                tryOnTarget: 'lower',
                cloth: (nextIsBack && bottomBackGarment?.url) ? bottomBackGarment.url : (bottomGarment?.url || nextItem.cloth?.url || (batchCtx.payload as any)?.cloth),
                source: (nextIsBack && bottomBackGarment?.url) ? bottomBackGarment.url : (bottomGarment?.url || nextItem.cloth?.url || (batchCtx.payload as any)?.cloth),
              } : {
                ...(nextItem.cloth?.url ? { cloth: nextItem.cloth.url, source: nextItem.cloth.url } : {}),
              }),
              ...(nextItem.sourceModel?.url ? { sourceModel: nextItem.sourceModel.url, source: nextItem.sourceModel.url } : {}),
              ...(nextItem.targetModel?.url ? { targetModel: nextItem.targetModel.url, model: nextItem.targetModel.url } : {}),
            };
            const nextPoseOptPrompt = composeGarmentOptionsPrompt(nextItem.garmentOptions, tryOnTarget || 'both');
            if (nextItem.garmentOptions) {
              nextPayload.garmentOptions = nextItem.garmentOptions;
            }
            nextPayload.prompt = [batchCtx.basePrompt, nextPoseOptPrompt, nextItem.promptSuffix || ''].filter(Boolean).join('. ').trim();

            // Resilient launch with auto-unlock and up to 3 retries
            let nextRes: { id: string; credits?: number } | null = null;
            let lastErr: unknown = null;
            for (let attempt = 0; attempt < 3; attempt++) {
              try {
                await api.unlockUser().catch(() => { });
                const genRes = await api.generate(nextPayload);
                if (genRes && genRes.id) {
                  nextRes = genRes;
                  break;
                }
              } catch (err: unknown) {
                lastErr = err;
                console.warn(`[Batch] Attempt ${attempt + 1} for ${nextItem.name} failed:`, err);
                if (attempt < 2) {
                  await new Promise((r) => setTimeout(r, 2000));
                }
              }
            }

            if (nextRes && nextRes.id) {
              if (typeof nextRes.credits === 'number') {
                setUser((prev) => (prev ? { ...prev, credits: nextRes.credits! } : null));
              }
              setJob({ id: nextRes.id, status: 'starting' });
            } else {
              const errMsg = lastErr instanceof Error ? lastErr.message : 'Error starting next render in sequence';
              setError(`Pose ${nextItem.name} failed: ${errMsg}`);
              void api.reportClientError({ title: 'Batch Render Sequence Error', message: errMsg, details: lastErr });
              setFivePoseItems((prev) =>
                prev.map((p, idx) => (idx === nextItemIdx ? { ...p, status: 'failed' } : p))
              );

              // Check for subsequent uncancelled item in batch sequence
              let subIdx = -1;
              for (let i = nextItemIdx + 1; i < batchCtx.items.length; i++) {
                if (!batchCtx.items[i].cancelled) {
                  subIdx = i;
                  break;
                }
              }
              if (subIdx !== -1) {
                activePoseIndexRef.current = subIdx;
                setJob({ id: job.id, status: 'processing' });
              } else {
                activePoseIndexRef.current = -1;
                batchPayloadRef.current = null;
                setBusy(false);
                generatingRef.current = false;
                setJob(null);
              }
            }
          } else {
            // All active/uncancelled items finished
            const totalDone = batchCtx.items.filter((it) => !it.cancelled).length;
            activePoseIndexRef.current = -1;
            batchPayloadRef.current = null;
            setProgress(100);
            setProgressLabel(`Batch Finished! Generated ${totalDone} active poses (cancelled poses skipped).`);
            setBusy(false);
            generatingRef.current = false;
            setJob(next);
            sendDesktopNotification(
              `Batch Finished`,
              `All active fashion renders are ready in your studio.`,
              imgUrl
            );
          }
        } else {
          // Standard single generation or retry of single pose
          setJob(next);
          setResult(imgUrl);
          setCleanResultBackup(imgUrl);
          setActiveRenderOption('b');
          setShowHdLogoOverlay(true);
          setShowPantLogo(true);
          setIsEraseMode(false);
          autoDetectContrastColor(imgUrl);
          const activeSingleModel = model || effectiveModels[0];
          const currentPoseIdx = activePoseIndexRef.current >= 0 ? activePoseIndexRef.current : 0;
          activePoseIndexRef.current = -1;
          setFivePoseItems((prev) =>
            prev.length > 0
              ? prev.map((p, idx) => (idx === currentPoseIdx ? { ...p, status: 'completed', url: imgUrl, jobId: next.id } : p))
              : [{
                id: 'pose-1',
                name: activeSingleModel?.name || 'Model Pose 1',
                angle: tryOnTarget === 'both' ? 'Full Outfit' : tryOnTarget === 'lower' ? 'Lower (Pants)' : 'Upper Only',
                icon: '',
                promptSuffix: '',
                model: activeSingleModel,
                status: 'completed',
                url: imgUrl,
                jobId: next.id,
              }]
          );
          setProgress(100);
          setProgressLabel('Complete!');
          setBusy(false);
          generatingRef.current = false;
          const wasEdit = isEditingRenderRef.current || isEditingRender;
          setIsEditingRender(false);
          isEditingRenderRef.current = false;
          sendDesktopNotification('Render Complete', wasEdit ? 'Your edited sportswear render is ready.' : 'Your virtual try-on render is ready.', imgUrl);
          const saveSingleGen = async () => {
            const targetFolder: 'edited' | 'generated' = wasEdit ? 'edited' : 'generated';
            const payload = {
              id: next.id,
              jobId: next.id,
              type: 'image' as const,
              isEdited: wasEdit,
              isNewSnapshot: wasEdit,
              folder: targetFolder,
              url: imgUrl,
              prompt: wasEdit ? (editPrompt.trim() || 'Studio Sportswear Edit') : (prompt.trim() || (mode === 'swap' ? 'Model Swap' : 'Virtual Try-On')),
              resolution: quality,
            };
            try {
              const res = await api.saveUserGeneration(payload);
              if (res) {
                const confirmed = normalizeGen({ ...res, folder: res.folder || targetFolder, isEdited: wasEdit || res.isEdited });
                setUserGenerations((prev) => {
                  const nextList = [confirmed, ...prev.filter((g) => g.id !== confirmed.id && (wasEdit || g.url !== imgUrl))];
                  cacheUserGenerations(nextList);
                  return nextList;
                });
                void loadUserGenerations();
              }
            } catch {
              try {
                const res = await api.saveUserGeneration(payload);
                if (res) {
                  const confirmed = normalizeGen({ ...res, folder: res.folder || targetFolder, isEdited: wasEdit || res.isEdited });
                  setUserGenerations((prev) => {
                    const nextList = [confirmed, ...prev.filter((g) => g.id !== confirmed.id && (wasEdit || g.url !== imgUrl))];
                    cacheUserGenerations(nextList);
                    return nextList;
                  });
                  void loadUserGenerations();
                }
              } catch (saveErr) {
                console.warn('[generations] Auto-save failed after retry:', saveErr);
              }
            }
          };
          void saveSingleGen();
        }
      }

      if (next.status === 'failed') {
        clearInterval(timer);
        if (activePoseIndexRef.current >= 0) {
          const currentIdx = activePoseIndexRef.current;
          setFivePoseItems((prev) =>
            prev.map((p, idx) => (idx === currentIdx ? { ...p, status: 'failed' } : p))
          );
          activePoseIndexRef.current = -1;
          batchPayloadRef.current = null;
        }
        const msg = next.error?.message || 'Generation failed — please try again.';
        setError(msg);
        setProgress(0);
        setProgressLabel('Failed');
        setBusy(false);
        generatingRef.current = false;
        setIsEditingRender(false);
      }
    } catch (e) {
      clearInterval(timer);
      setError(e instanceof Error ? e.message : 'Polling failed');
      setBusy(false);
      generatingRef.current = false;
      activePoseIndexRef.current = -1;
      batchPayloadRef.current = null;
      setIsEditingRender(false);
    } finally {
      isPollingRef.current = false;
    }
  }, 1500);

  return () => {
    isSubscribed = false;
    clearInterval(timer);
  };
}, [job?.id, job?.status]);

/* Elapsed timer */
useEffect(() => {
  if (!busy || !genStartTime) return;
  const timer = setInterval(() => {
    setElapsedSec(Math.round((Date.now() - genStartTime) / 1000));
  }, 1000);
  return () => clearInterval(timer);
}, [busy, genStartTime]);

async function handleMultipleFiles(files: FileList | null | File[] | undefined, kind: 'cloth' | 'model') {
  if (!files) return;
  const fileArr = Array.isArray(files) ? files : Array.from(files);
  if (fileArr.length === 0) return;

  try {
    setError('');
    setUploading(true);
    setUploadProgress({ current: 0, total: fileArr.length, kind, pct: 2 });

    let completed = 0;
    const perFilePct = new Float32Array(fileArr.length);
    const reportUploadPct = () => {
      let sum = 0;
      for (let k = 0; k < perFilePct.length; k++) sum += perFilePct[k];
      setUploadProgress({
        current: completed,
        total: fileArr.length,
        kind,
        pct: Math.max(2, Math.min(100, Math.round(sum / Math.max(1, fileArr.length)))),
      });
    };
    const orderedPicks: Array<{ url: string; preview: string; name: string } | null> = Array(fileArr.length).fill(null);

    const processOne = async (file: File, i: number) => {
      try {
        perFilePct[i] = 10;
        reportUploadPct();
        // Fast standardized compression: preserves natural portrait aspect ratio for models
        const standardized = await prepareAndStandardizeImage(file, kind);
        perFilePct[i] = 25;
        reportUploadPct();
        // Fast direct-to-Cloudinary path using cached signature + live XHR byte progress
        const direct = await uploadDirectToCloudinaryWithThumb(standardized.dataUrl, `uploads/${kind}`, (p) => {
          perFilePct[i] = Math.max(perFilePct[i], 25 + Math.round(p * 0.7));
          reportUploadPct();
        });
        let finalUrl = direct?.url || '';
        let previewUrl = standardized.dataUrl || direct?.thumbUrl || finalUrl;
        if (!finalUrl) {
          const uploaded = await api.upload(standardized.dataUrl, kind, standardized.name);
          finalUrl = uploaded.url;
          previewUrl = standardized.dataUrl || uploaded.preview || uploaded.url;
        }
        completed++;
        perFilePct[i] = 100;
        reportUploadPct();
        orderedPicks[i] = {
          url: finalUrl,
          preview: previewUrl,
          name: file.name,
        };
      } catch (err) {
        console.warn(`[upload] Error uploading ${file.name}:`, err);
      }
    };

    let workerIdx = 0;
    const workers = Array(Math.min(8, fileArr.length)).fill(0).map(async () => {
      while (workerIdx < fileArr.length) {
        const idx = workerIdx++;
        await processOne(fileArr[idx], idx);
      }
    });
    await Promise.all(workers);

    const successfulPicks = orderedPicks.filter(Boolean) as Array<{ url: string; preview: string; name: string }>;
    if (successfulPicks.length === 0) {
      throw new Error('Could not upload selected images. Please check file formats and try again.');
    }

    // Prepend all successful uploads immediately to uploads state
    const newUploadItems = successfulPicks.map((p) => ({
      id: p.url,
      name: p.name,
      url: p.url,
      kind,
      at: Date.now(),
    }));
    setUploads((prev) => [
      ...newUploadItems,
      ...prev.filter((item) => !successfulPicks.some((p) => p.url === item.url)),
    ]);

    if (kind === 'cloth') {
      successfulPicks.forEach((pick, i) => {
        const heuristicRole = classifyGarmentByHeuristic(pick.name);
        let assignedRole = heuristicRole;
        if (heuristicRole === 'top-front' && successfulPicks.length > 1) {
          const batchAngleRoles: GarmentRole[] = ['top-front', 'top-back', 'logo', 'left-sleeve', 'right-sleeve', 'bottom'];
          assignedRole = batchAngleRoles[i] || 'top-front';
        }
        addClassifiedGarment(pick, assignedRole);
      });

      setSelectedClothes((prev) => {
        const existingUrls = new Set(prev.map((p) => p?.url));
        const additions = successfulPicks.filter((p) => !existingUrls.has(p.url));
        return [...prev, ...additions];
      });

      if (successfulPicks[0]) {
        setCloth(successfulPicks[0]);
      }
    } else {
      // Models: Deterministically set all uploaded models in the exact order selected!
      setSelectedModels((prev) => {
        if (successfulPicks.length >= 2) {
          // User uploaded a multi-pose collection (e.g. 5 poses): preserve all 5 in exact order!
          return successfulPicks.slice(0, 10);
        }
        const existingUrls = new Set(prev.map((p) => p?.url));
        const additions = successfulPicks.filter((p) => !existingUrls.has(p.url));
        return [...prev, ...additions].slice(0, 10);
      });

      // Set the very first model (e.g. 01_three-quarter_hand-at-hip) as the active model
      if (successfulPicks[0]) {
        setModel(successfulPicks[0]);
      }
      setTab('uploads');
    }

    await loadUploads();
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Upload failed';
    setError(msg);
    void api.reportClientError({ title: 'Design Image Upload Error', message: msg, details: e });
  } finally {
    setUploading(false);
    setUploadProgress(null);
  }
}



/* Helper: composite 100% vector-sharp Shiv-Naresh brand logo stamp onto canvas */
async function stampHdLogoOntoImage(
  baseImgUrl: string,
  options?: {
    color?: string;
    scale?: number;
    x?: number;
    y?: number;
    customLogo?: string | null;
    includePantLogo?: boolean;
    pantX?: number;
    pantY?: number;
    pantScale?: number;
    includeBackLogo?: boolean;
    backX?: number;
    backY?: number;
    backScale?: number;
    includeExtraLogo?: boolean;
    extraX?: number;
    extraY?: number;
    extraScale?: number;
    targetWidth?: number;
    targetHeight?: number;
  }
): Promise<string> {
  const color = options?.color || hdLogoColor || '#ffffff';
  const scale = options?.scale ?? hdLogoScale;
  const x = options?.x ?? hdLogoX;
  const y = options?.y ?? hdLogoY;
  const activeCustom = options?.customLogo !== undefined ? options.customLogo : customLogoUrl;
  const stampChest = showHdLogoOverlay;
  const stampPant = options?.includePantLogo !== undefined ? options.includePantLogo : showPantLogo;
  const pX = options?.pantX ?? pantLogoX;
  const pY = options?.pantY ?? pantLogoY;
  const pScale = options?.pantScale ?? pantLogoScale;
  const stampBack = options?.includeBackLogo !== undefined ? options.includeBackLogo : showBackLogo;
  const bX = options?.backX ?? backLogoX;
  const bY = options?.backY ?? backLogoY;
  const bScale = options?.backScale ?? backLogoScale;
  const stampExtra = options?.includeExtraLogo !== undefined ? options.includeExtraLogo : showExtraLogo;
  const eX = options?.extraX ?? extraLogoX;
  const eY = options?.extraY ?? extraLogoY;
  const eScale = options?.extraScale ?? extraLogoScale;

  let baseImg: HTMLImageElement;
  try {
    baseImg = await loadSafeCanvasImage(baseImgUrl);
  } catch (loadErr) {
    console.warn('[stampHdLogoOntoImage] Failed to safely load base image:', loadErr);
    return baseImgUrl;
  }

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return baseImgUrl;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  if (options?.targetWidth && options?.targetHeight) {
    canvas.width = options.targetWidth;
    canvas.height = options.targetHeight;
    const srcW = baseImg.naturalWidth || 1024;
    const srcH = baseImg.naturalHeight || 1024;
    const sRatio = Math.max(canvas.width / srcW, canvas.height / srcH);
    const renderW = Math.round(srcW * sRatio);
    const renderH = Math.round(srcH * sRatio);
    const offX = Math.round((canvas.width - renderW) / 2);
    const offY = Math.round((canvas.height - renderH) / 2);
    ctx.drawImage(baseImg, offX, offY, renderW, renderH);
  } else {
    const rawW = baseImg.naturalWidth || 1024;
    const rawH = baseImg.naturalHeight || 1024;
    const scaleFactor = Math.max(1, Math.min(4, Math.ceil(1800 / rawW)));
    canvas.width = rawW * scaleFactor;
    canvas.height = rawH * scaleFactor;
    ctx.drawImage(baseImg, 0, 0, canvas.width, canvas.height);
  }

  // Normalized reference width so logo size is 100% IDENTICAL across laptop, desktop, mobile, and modal exports
  const dispW = 480;

  const buildLogoImg = async (style: LogoStyle, colorStr: string, customLogoUrl?: string | null, textColorStr?: string) => {
    const logoImg = new Image();
    logoImg.crossOrigin = 'anonymous';
    const logoAspect = style === 'modern' ? 160 / 320 : style === 'embroidered' ? 409 / 939 : (style === 'sn' || style === 'sn-chrome') ? 156 / 236 : style === 'dualtone' ? 212 / 489 : 210 / 360;
    let blobUrl = '';

    if (customLogoUrl) {
      try {
        // Load custom logo via safe CORS/proxy DataURL so it never taints the export canvas
        const safeCustom = await loadSafeCanvasImage(customLogoUrl);
        return { img: safeCustom, aspect: logoAspect, cleanup: () => {} };
      } catch {
        logoImg.src = customLogoUrl;
      }
    } else if (style === 'dualtone') {
      const symColor = colorStr || '#111111';
      const txtColor = textColorStr || dualtoneTextColor || '#ffffff';
      try {
        const loadPart = (src: string) =>
          new Promise<HTMLImageElement>((res, rej) => {
            const im = new Image();
            im.crossOrigin = 'anonymous';
            im.onload = () => res(im);
            im.onerror = rej;
            im.src = src;
          });
        const [symImg, txtImg] = await Promise.all([
          loadPart('/logos/dualtone-symbol.png'),
          loadPart('/logos/dualtone-text.png'),
        ]);
        const tCanvas = document.createElement('canvas');
        tCanvas.width = 489;
        tCanvas.height = 212;
        const tCtx = tCanvas.getContext('2d');
        const tintLayer = (srcImg: HTMLImageElement, fillHex: string) => {
          const lc = document.createElement('canvas');
          lc.width = 489;
          lc.height = 212;
          const lctx = lc.getContext('2d');
          if (!lctx) return lc;
          lctx.drawImage(srcImg, 0, 0, 489, 212);
          lctx.globalCompositeOperation = 'source-in';
          lctx.fillStyle = fillHex;
          lctx.fillRect(0, 0, 489, 212);
          lctx.globalCompositeOperation = 'multiply';
          lctx.drawImage(srcImg, 0, 0, 489, 212);
          return lc;
        };
        if (tCtx) {
          tCtx.drawImage(tintLayer(symImg, symColor), 0, 0);
          tCtx.drawImage(tintLayer(txtImg, txtColor), 0, 0);
          logoImg.src = tCanvas.toDataURL('image/png');
        } else {
          logoImg.src = '/logos/dualtone-symbol.png';
        }
      } catch {
        logoImg.src = '/logos/dualtone-symbol.png';
      }
    } else {
      const cleanColor = (colorStr || (style === 'embroidered' ? '#e52b38' : '#ffffff')).replace(/[<>"'&]/g, '');
      let svgMarkup = '';

      if (style === 'modern') {
        const pathsXml = MODERN_SLASH_PATHS.map((d) => `<path d="${d}" />`).join('\n');
        svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 160" width="1280" height="640">
            <g fill="${cleanColor}">
              ${pathsXml}
            </g>
          </svg>`;
      } else if (style === 'sn-chrome') {
        const leftTone = colorStr && colorStr.toLowerCase() !== '#ffffff' ? colorStr : '#e6eaf0';
        const rightTone = textColorStr && textColorStr.toLowerCase() !== '#ffffff' ? textColorStr : (dualtoneTextColor && dualtoneTextColor.toLowerCase() !== '#ffffff' ? dualtoneTextColor : '#536fa3');
        svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 236 156" width="1180" height="780">${buildSnChromeSvgInner('exp', leftTone, rightTone)}</svg>`;
      } else if (style === 'sn') {
        const pathsXml = SN_MONOGRAM_PATHS.map((d) => `<path d="${d}" />`).join('\n');
        svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 236 156" width="944" height="624">
            <g fill="${cleanColor}">
              ${pathsXml}
            </g>
          </svg>`;
      } else if (style === 'embroidered') {
        const isRed = cleanColor.toLowerCase() === '#e52b38' || cleanColor.toLowerCase() === '#e5373f' || cleanColor.toLowerCase() === '#ff0000';
        const isWhite = cleanColor.toLowerCase() === '#ffffff' || cleanColor.toLowerCase() === '#fff';
        const logoSrc = isRed ? '/logos/shivnaresh-embroidery-red.png' : '/logos/shivnaresh-embroidery-white.png';

        if (isRed || isWhite) {
          logoImg.src = logoSrc;
        } else {
          try {
            const baseMaster = new Image();
            baseMaster.crossOrigin = 'anonymous';
            baseMaster.src = '/logos/shivnaresh-embroidery-white.png';
            await new Promise<void>((res, rej) => {
              baseMaster.onload = () => res();
              baseMaster.onerror = rej;
            });
            const tCanvas = document.createElement('canvas');
            tCanvas.width = 939;
            tCanvas.height = 409;
            const tCtx = tCanvas.getContext('2d');
            if (tCtx) {
              tCtx.drawImage(baseMaster, 0, 0);
              tCtx.globalCompositeOperation = 'source-in';
              tCtx.fillStyle = cleanColor;
              tCtx.fillRect(0, 0, 939, 409);
              tCtx.globalCompositeOperation = 'multiply';
              tCtx.drawImage(baseMaster, 0, 0);
              logoImg.src = tCanvas.toDataURL('image/png');
            } else {
              logoImg.src = logoSrc;
            }
          } catch {
            logoImg.src = logoSrc;
          }
        }
      } else {
        const yStart = hdLogoCurveDirection === 'left' ? 188 : hdLogoCurveDirection === 'right' ? 180 : 185;
        const yMid = 185 - Math.max(0, hdLogoCurvature);
        const yEnd = hdLogoCurveDirection === 'left' ? 180 : hdLogoCurveDirection === 'right' ? 188 : 185;
        const emblemRot = hdLogoCurveDirection === 'left' ? -2.5 : hdLogoCurveDirection === 'right' ? +1.5 : -0.8;
        svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 210" width="1440" height="840">
            <defs>
              <path id="sn-curve-arc" d="M 28,${yStart} Q 180,${yMid} 332,${yEnd}" fill="none" />
            </defs>
            <g transform="translate(14, 15) rotate(${emblemRot}, 180, 60)">
              <path fill="${cleanColor}" d="M 70 2 L 66 3 L 60 6 L 55 10 L 50 15 L 47 19 L 45 22 L 42 28 L 41 31 L 41 38 L 43 41 L 46 43 L 49 43 L 51 42 L 52 39 L 54 37 L 58 37 L 60 39 L 60 42 L 59 44 L 56 47 L 56 50 L 59 53 L 61 53 L 63 52 L 65 51 L 67 49 L 73 46 L 76 45 L 79 46 L 81 47 L 83 49 L 83 50 L 86 53 L 87 55 L 87 64 L 86 67 L 85 70 L 82 75 L 74 83 L 71 85 L 67 87 L 61 90 L 54 93 L 49 95 L 33 100 L 19 103 L 12 105 L 9 106 L 6 107 L 4 108 L 4 113 L 35 113 L 39 112 L 46 110 L 56 107 L 62 105 L 71 102 L 79 99 L 97 92 L 106 87 L 111 86 L 122 80 L 142 71 L 151 67 L 158 64 L 170 59 L 175 57 L 180 55 L 196 49 L 200 48 L 211 48 L 214 49 L 220 52 L 223 54 L 230 60 L 238 65 L 243 68 L 250 72 L 256 75 L 266 80 L 269 81 L 272 82 L 277 82 L 281 83 L 285 84 L 290 86 L 298 90 L 318 102 L 320 103 L 322 104 L 329 104 L 329 99 L 327 95 L 322 91 L 314 87 L 307 82 L 300 76 L 293 71 L 290 70 L 283 64 L 276 60 L 274 60 L 271 58 L 267 55 L 262 51 L 261 50 L 257 46 L 253 41 L 251 38 L 249 35 L 248 33 L 246 28 L 245 25 L 246 19 L 287 19 L 297 18 L 298 17 L 305 17 L 307 14 L 308 12 L 308 9 L 306 9 L 302 11 L 294 12 L 257 12 L 246 10 L 241 8 L 225 5 L 217 4 L 201 4 L 192 5 L 179 7 L 166 10 L 158 11 L 140 11 L 130 10 L 122 9 L 102 6 L 89 3 L 79 2 Z" />
            </g>
            <text font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" font-size="35" font-weight="900" letter-spacing="4" fill="${cleanColor}">
              <textPath href="#sn-curve-arc" startOffset="50%" text-anchor="middle">SHIV-NARESH</textPath>
            </text>
          </svg>`;
      }

      if (svgMarkup) {
        logoImg.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
      }
    }

    try {
      await new Promise<void>((resolve, reject) => {
        if (logoImg.complete && logoImg.naturalWidth > 0) {
          resolve();
          return;
        }
        logoImg.onload = () => resolve();
        logoImg.onerror = () => reject(new Error('Failed to load logo image'));
      });
    } catch {
      if (!customLogoUrl) {
        const lower = (colorStr || '').toLowerCase();
        const isDark = lower === '#000000' || lower === '#000' || lower === '#111111' || lower === '#111';
        logoImg.src = isDark ? '/brand-logo-2k-black.png' : '/brand-logo-2k-white.png';
        await new Promise<void>((resolve, reject) => {
          logoImg.onload = () => resolve();
          logoImg.onerror = () => reject(new Error('Failed to load raster logo'));
        });
      }
    }

    return {
      img: logoImg,
      aspect: logoAspect,
      cleanup: () => {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
      },
    };
  };

  const stampSlot = (
    img: HTMLImageElement,
    aspect: number,
    posX: number,
    posY: number,
    scalePx: number,
    angleDeg: number,
    turnVal: number,
    tiltVal: number = 0
  ) => {
    const ratio = Math.max(0.005, Math.min(0.60, clampFinite(scalePx, 6, 120, 48) / dispW));
    const logoW = Math.round(canvas.width * ratio);
    const logoH = Math.round(logoW * aspect);
    const centerX = (canvas.width * clampFinite(posX, 0, 100, 50)) / 100;
    const centerY = (canvas.height * clampFinite(posY, 0, 100, 50)) / 100;
    const angleRad = (normalizeAngle180(angleDeg, 0) * Math.PI) / 180;

    renderRealisticLogoSlot({
      ctx,
      logoImg: img,
      centerX,
      centerY,
      logoW,
      logoH,
      angleRad,
      persp: 1,
      tiltY: 1,
      turn: clampFinite(turnVal, -1, 1, 0),
      tilt: clampFinite(tiltVal, -1, 1, 0),
      wrapX: clampFinite(hdLogoWrapX, -1, 1, 0),
      wrapY: clampFinite(hdLogoWrapY, -1, 1, 0),
      bend: clampFinite(hdLogoBend, -30, 30, 0),
      fabricBlend: fabricBlendEnabled,
      autoSkinMask: autoSkinMaskEnabled,
      surfaceWarp: surfaceWarpEnabled,
      printFinish: hdLogoPrintFinish,
      cutStrokes: logoCutStrokes,
      canvasW: canvas.width,
      canvasH: canvas.height,
    });
  };

  const cleanups: (() => void)[] = [];

  // 1. Stamp Chest Logo (if enabled)
  if (stampChest) {
    const targetColor = chestLogoColor || color;
    const { img, aspect, cleanup } = await buildLogoImg(chestLogoStyle, targetColor, chestLogoStyle === 'custom' ? activeCustom : null, dualtoneTextColor);
    cleanups.push(cleanup);
    stampSlot(img, aspect, x, y, scale, hdLogoAngle, hdLogoPerspective, hdLogoTiltY);
  }

  // 2. Stamp Pant Thigh Logo (if enabled)
  if (stampPant) {
    const targetColor = pantLogoColor || color;
    const { img, aspect, cleanup } = await buildLogoImg(pantLogoStyle, targetColor, pantLogoStyle === 'custom' ? activeCustom : null, dualtoneTextColor);
    cleanups.push(cleanup);
    stampSlot(img, aspect, pX, pY, pScale, pantLogoAngle, pantLogoPerspective, pantLogoTiltY);
  }

  // 3. Stamp Back Logo (if enabled)
  if (stampBack) {
    const targetColor = backLogoColor || color;
    const { img, aspect, cleanup } = await buildLogoImg(backLogoStyle, targetColor, backLogoStyle === 'custom' ? activeCustom : null, dualtoneTextColor);
    cleanups.push(cleanup);
    stampSlot(img, aspect, bX, bY, bScale, backLogoAngle, backLogoPerspective, backLogoTiltY);
  }

  // 4. Stamp Extra Logo (if enabled)
  if (stampExtra) {
    const targetColor = extraLogoColor || color;
    const { img, aspect, cleanup } = await buildLogoImg(extraLogoStyle, targetColor, extraLogoStyle === 'custom' ? activeCustom : null, dualtoneTextColor);
    cleanups.push(cleanup);
    stampSlot(img, aspect, eX, eY, eScale, extraLogoAngle, extraLogoPerspective, extraLogoTiltY);
  }

  cleanups.forEach((c) => c());

  // 5. Render dynamic single/multi-line Brand Text Layers through the exact same fabric physics engine
  if (brandTextLayers.length > 0) {
    try {
      await renderBrandTextLayers({
        ctx,
        layers: brandTextLayers,
        canvasW: canvas.width,
        canvasH: canvas.height,
        cutStrokes: logoCutStrokes,
      });
    } catch (textErr) {
      console.warn('[stampHdLogoOntoImage] Brand text render warning:', textErr);
    }
  }

  try {
    // Always export lossless PNG so logo edges, embroidery stitches & text stay 100% razor-sharp
    return canvas.toDataURL('image/png');
  } catch (exportErr) {
    console.warn('[stampHdLogoOntoImage] Canvas export failed, returning base url:', exportErr);
    return baseImgUrl;
  }
}

const [isBatchBranding, setIsBatchBranding] = useState(false);
const [batchBrandProgress, setBatchBrandProgress] = useState<{ current: number; total: number } | null>(null);

async function handleBatchAddLogo(targetGens: UserGeneration[]) {
  if (!targetGens || targetGens.length === 0) return;
  const ok = window.confirm(
    `Apply crisp HD Vector PixelJadu branding to ${targetGens.length} image${targetGens.length > 1 ? 's' : ''} in high resolution (1807×3000)?\n\nBranded images will be permanently saved to My Sets with the EDITED badge.`
  );
  if (!ok) return;

  setIsBatchBranding(true);
  setBatchBrandProgress({ current: 0, total: targetGens.length });

  let completed = 0;
  try {
    for (const gen of targetGens) {
      const rawUrl = getBestGenUrl(gen);
      if (!rawUrl) continue;
      try {
        const stampedDataUrl = await stampHdLogoOntoImage(rawUrl, {
          targetWidth: 1807,
          targetHeight: 3000,
        });

        const newGenId = `sn-hd-${gen.id.slice(0, 8)}-${Date.now()}`;
        const savePayload = {
          id: newGenId,
          jobId: gen.jobId || gen.id,
          type: 'image' as const,
          isEdited: true,
          isNewSnapshot: true,
          folder: 'edited' as const,
          url: stampedDataUrl,
          prompt: `${gen.prompt || 'Studio Sportswear'} [Option B HD Vector Brand]`,
          resolution: '1807x3000',
        };

        await api.saveUserGeneration(savePayload);
        completed++;
        setBatchBrandProgress({ current: completed, total: targetGens.length });
      } catch (itemErr) {
        console.warn(`[Batch Brand] Error for gen ${gen.id}:`, itemErr);
      }
    }

    await loadUserGenerations();
    if (completed === 0) {
      setError('Could not apply HD Vector Branding to the selected images.');
    }
  } catch (err: any) {
    setError('Batch branding error: ' + (err?.message || err));
  } finally {
    setIsBatchBranding(false);
    setBatchBrandProgress(null);
  }
}

/* Helper: inpaint and seamlessly erase unwanted AI logo / artifact while preserving natural background fabric and crease lines */
async function inpaintEraseArea(
  baseImgUrl: string,
  boxes: EraseBoxItem[] | { x: number; y: number; width: number; height: number },
  mode: 'erase_logo' | 'repair_seam' = 'erase_logo',
  strokes?: RubStroke[],
  brushRadiusPx?: number,
  preserveFabricAndSeams = true
): Promise<{ url: string; detected?: { x: number; y: number; scale: number } }> {
  const img = await loadSafeCanvasImage(baseImgUrl);

  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || 1024;
  canvas.height = img.naturalHeight || 1024;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Could not get 2d canvas context');

  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  const boxList: Array<{ x: number; y: number; width: number; height: number }> =
    Array.isArray(boxes) ? (boxes.length > 0 ? boxes : []) : [boxes];

  if (boxList.length === 0) {
    return { url: canvas.toDataURL('image/png') };
  }

  const w = canvas.width;
  const h = canvas.height;
  const dispRect = getImageElementRect();
  const activeZoom = isEraseMode && eraseCanvasZoom > 1.0 ? eraseCanvasZoom : 1;
  const dispW = (dispRect && dispRect.width > 20) ? dispRect.width / activeZoom : 380;
  let detectedSpec: { x: number; y: number; scale: number } | undefined;

  // Process each target erase box on the canvas
  for (const box of boxList) {
    const bx = Math.max(0, Math.min(w - 2, Math.round((box.x / 100) * w)));
    const by = Math.max(0, Math.min(h - 2, Math.round((box.y / 100) * h)));
    const bw = Math.max(4, Math.min(w - bx, Math.round((box.width / 100) * w)));
    const bh = Math.max(4, Math.min(h - by, Math.round((box.height / 100) * h)));

    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData.data;

    const getPixel = (px: number, py: number): [number, number, number, number] => {
      const cx = Math.max(0, Math.min(w - 1, px));
      const cy = Math.max(0, Math.min(h - 1, py));
      const idx = (cy * w + cx) * 4;
      return [data[idx], data[idx + 1], data[idx + 2], data[idx + 3]];
    };

    // 1. Multi-tier perimeter sampling ring around the target box to determine authentic garment fabric mode
    const ringW = Math.max(4, Math.min(18, Math.round(Math.min(bw, bh) * 0.25)));
    const perimeterSamples: { x: number; y: number; r: number; g: number; b: number }[] = [];

    for (let dy = 1; dy <= ringW; dy++) {
      const pyTop = by - dy;
      const pyBot = by + bh - 1 + dy;
      for (let c = 0; c < bw; c++) {
        const px = bx + c;
        if (pyTop >= 0) {
          const [pr, pg, pb] = getPixel(px, pyTop);
          perimeterSamples.push({ x: px, y: pyTop, r: pr, g: pg, b: pb });
        }
        if (pyBot < h) {
          const [pr, pg, pb] = getPixel(px, pyBot);
          perimeterSamples.push({ x: px, y: pyBot, r: pr, g: pg, b: pb });
        }
      }
    }
    for (let dx = 1; dx <= ringW; dx++) {
      const pxLeft = bx - dx;
      const pxRight = bx + bw - 1 + dx;
      for (let r = 0; r < bh; r++) {
        const py = by + r;
        if (pxLeft >= 0) {
          const [pr, pg, pb] = getPixel(pxLeft, py);
          perimeterSamples.push({ x: pxLeft, y: py, r: pr, g: pg, b: pb });
        }
        if (pxRight < w) {
          const [pr, pg, pb] = getPixel(pxRight, py);
          perimeterSamples.push({ x: pxRight, y: py, r: pr, g: pg, b: pb });
        }
      }
    }

    if (perimeterSamples.length === 0) continue;

    // 2. Statistical Fabric Mode Estimation (Median & Robust Cutoff to ignore dark zippers / background)
    const allR = perimeterSamples.map(p => p.r).sort((a, b) => a - b);
    const allG = perimeterSamples.map(p => p.g).sort((a, b) => a - b);
    const allB = perimeterSamples.map(p => p.b).sort((a, b) => a - b);
    const medFabricR = allR[Math.floor(allR.length / 2)];
    const medFabricG = allG[Math.floor(allG.length / 2)];
    const medFabricB = allB[Math.floor(allB.length / 2)];
    const medFabricLum = 0.299 * medFabricR + 0.587 * medFabricG + 0.114 * medFabricB;

    // Robust deviation
    const clusterDists = perimeterSamples.map(p => Math.hypot(p.r - medFabricR, p.g - medFabricG, p.b - medFabricB)).sort((a, b) => a - b);
    const medDev = clusterDists[Math.floor(clusterDists.length / 2)] || 3.0;
    // Cutoff that rejects background, zippers, and hard exterior elements
    const outlierThreshold = Math.max(14.0, medDev * 2.8);

    // Helper to check if a pixel is clean fabric (within garment cluster)
    const isCleanFabricPixel = (px: number, py: number): boolean => {
      if (px < 0 || px >= w || py < 0 || py >= h) return false;
      const [pr, pg, pb] = getPixel(px, py);
      return Math.hypot(pr - medFabricR, pg - medFabricG, pb - medFabricB) <= outlierThreshold * 1.5;
    };

    if (mode === 'repair_seam') {
      // REPAIR SEAM / CREASE MODE: Reconnect and restore crease line through a blurred gap
      // Identifies the seam orientation across the box and connects the profile
      const topBorder: number[] = [];
      const botBorder: number[] = [];
      const leftBorder: number[] = [];
      const rightBorder: number[] = [];
      const getLum = (px: number, py: number) => {
        const [r, g, b] = getPixel(px, py);
        return 0.299 * r + 0.587 * g + 0.114 * b;
      };
      for (let c = 0; c < bw; c++) {
        topBorder.push(getLum(bx + c, by - 1));
        botBorder.push(getLum(bx + c, by + bh));
      }
      for (let r = 0; r < bh; r++) {
        leftBorder.push(getLum(bx - 1, by + r));
        rightBorder.push(getLum(bx + bw, by + r));
      }

      let maxVert = 0;
      for (let c = 0; c < bw; c++) maxVert = Math.max(maxVert, Math.abs(topBorder[c] - medFabricLum), Math.abs(botBorder[c] - medFabricLum));
      let maxHoriz = 0;
      for (let r = 0; r < bh; r++) maxHoriz = Math.max(maxHoriz, Math.abs(leftBorder[r] - medFabricLum), Math.abs(rightBorder[r] - medFabricLum));

      const isHoriz = maxHoriz > maxVert;
      for (let r = 0; r < bh; r++) {
        const v = bh > 1 ? r / (bh - 1) : 0.5;
        for (let c = 0; c < bw; c++) {
          const u = bw > 1 ? c / (bw - 1) : 0.5;
          const pIdx = ((by + r) * w + (bx + c)) * 4;
          let offset = 0;
          if (isHoriz) {
            offset = (1 - u) * (leftBorder[r] - medFabricLum) + u * (rightBorder[r] - medFabricLum);
          } else {
            offset = (1 - v) * (topBorder[c] - medFabricLum) + v * (botBorder[c] - medFabricLum);
          }
          if (Math.abs(offset) > 2) {
            const edgeDist = Math.min(c, bw - 1 - c, r, bh - 1 - r);
            const falloff = Math.min(1.0, edgeDist / 3.0);
            data[pIdx] = Math.max(0, Math.min(255, Math.round(data[pIdx] + offset * 0.95 * falloff)));
            data[pIdx + 1] = Math.max(0, Math.min(255, Math.round(data[pIdx + 1] + offset * 0.95 * falloff)));
            data[pIdx + 2] = Math.max(0, Math.min(255, Math.round(data[pIdx + 2] + offset * 0.95 * falloff)));
          }
        }
      }
    } else {
      // 3. Rub strokes mask if user used brush
      const hasRubStrokes = Boolean(strokes && strokes.length > 0);
      const rubMask = new Uint8Array(bw * bh);
      if (hasRubStrokes && strokes) {
        const strokeCanvas = document.createElement('canvas');
        strokeCanvas.width = bw;
        strokeCanvas.height = bh;
        const sctx = strokeCanvas.getContext('2d');
        if (sctx) {
          sctx.fillStyle = '#000000';
          sctx.fillRect(0, 0, bw, bh);
          sctx.fillStyle = '#ffffff';
          sctx.strokeStyle = '#ffffff';
          const canvasRadius = Math.max(4, Math.round(((brushRadiusPx || 20) / dispW) * w));
          sctx.lineWidth = canvasRadius * 2;
          sctx.lineCap = 'round';
          sctx.lineJoin = 'round';

          for (const strk of strokes) {
            if (strk.length === 0) continue;
            const c0x = (strk[0].x / 100) * w - bx;
            const c0y = (strk[0].y / 100) * h - by;
            sctx.beginPath();
            sctx.arc(c0x, c0y, canvasRadius, 0, Math.PI * 2);
            sctx.fill();
            if (strk.length > 1) {
              sctx.beginPath();
              sctx.moveTo(c0x, c0y);
              for (let i = 1; i < strk.length; i++) {
                sctx.lineTo((strk[i].x / 100) * w - bx, (strk[i].y / 100) * h - by);
              }
              sctx.stroke();
            }
          }
          const sdata = sctx.getImageData(0, 0, bw, bh).data;
          for (let i = 0; i < bw * bh; i++) {
            rubMask[i] = sdata[i * 4] > 30 ? 1 : 0;
          }
        }
      }

      // 4. Identify contrasting logo ink pixels vs background garment fabric
      // Sports logos (Shiv-Naresh, Puma, Nike, embroidered text) are printed/stitched with contrasting ink
      const inkThreshold = Math.max(10.0, Math.min(22.0, medDev * 2.2));
      const lumThreshold = Math.max(9.0, Math.min(20.0, medDev * 1.8));
      const coreInkMap = new Uint8Array(bw * bh);
      let minInkX = bw, maxInkX = 0, minInkY = bh, maxInkY = 0, inkPixelCount = 0;

      for (let r = 0; r < bh; r++) {
        for (let c = 0; c < bw; c++) {
          const idx = r * bw + c;
          const pixelIdx = ((by + r) * w + (bx + c)) * 4;
          const origR = data[pixelIdx];
          const origG = data[pixelIdx + 1];
          const origB = data[pixelIdx + 2];
          const origLum = 0.299 * origR + 0.587 * origG + 0.114 * origB;

          const colorDiff = Math.hypot(origR - medFabricR, origG - medFabricG, origB - medFabricB);
          const lumDiff = Math.abs(origLum - medFabricLum);

          const isContrastingInk = colorDiff > inkThreshold || lumDiff > lumThreshold;
          // In Brush mode, erase EVERY pixel the user brushed so residue/shadows/dark-on-dark logos never get stuck!
          // In Area mode, keep smart contrasting-ink detection so surrounding fabric stays crisp.
          const isTarget = hasRubStrokes ? rubMask[idx] === 1 : isContrastingInk;

          if (isTarget) {
            coreInkMap[idx] = 1;
            minInkX = Math.min(minInkX, c);
            maxInkX = Math.max(maxInkX, c);
            minInkY = Math.min(minInkY, r);
            maxInkY = Math.max(maxInkY, r);
            inkPixelCount++;
          }
        }
      }

      // Fallback: If very subtle logo with low contrast was selected, or if user brushed an area
      if (inkPixelCount < 6) {
        if (hasRubStrokes) {
          for (let i = 0; i < bw * bh; i++) {
            if (rubMask[i] === 1) {
              coreInkMap[i] = 1;
              inkPixelCount++;
            }
          }
        } else {
          // Adaptive threshold for tone-on-tone embroidery: lower threshold by 35%
          const adaptiveInk = inkThreshold * 0.65;
          for (let r = 0; r < bh; r++) {
            for (let c = 0; c < bw; c++) {
              const idx = r * bw + c;
              const pixelIdx = ((by + r) * w + (bx + c)) * 4;
              const d = Math.hypot(data[pixelIdx] - medFabricR, data[pixelIdx + 1] - medFabricG, data[pixelIdx + 2] - medFabricB);
              if (d > adaptiveInk) {
                coreInkMap[idx] = 1;
                minInkX = Math.min(minInkX, c);
                maxInkX = Math.max(maxInkX, c);
                minInkY = Math.min(minInkY, r);
                maxInkY = Math.max(maxInkY, r);
                inkPixelCount++;
              }
            }
          }
        }
      }

      // 5. Compute Euclidean distance from each pixel to core ink for dilation & feathering
      // Dilate core ink by 2.8px (area) / 1.5px (brush) to eradicate anti-aliased edge rings
      const dilateRadius = hasRubStrokes ? 1.5 : 2.8;
      const dilatedInkMap = new Uint8Array(bw * bh);
      const distToCoreInk = new Float32Array(bw * bh);
      const searchDist = 8;

      for (let r = 0; r < bh; r++) {
        for (let c = 0; c < bw; c++) {
          const idx = r * bw + c;
          if (coreInkMap[idx] === 1) {
            distToCoreInk[idx] = 0;
            dilatedInkMap[idx] = 1;
            continue;
          }
          let minDsq = 999;
          const r0 = Math.max(0, r - searchDist);
          const r1 = Math.min(bh - 1, r + searchDist);
          const c0 = Math.max(0, c - searchDist);
          const c1 = Math.min(bw - 1, c + searchDist);
          for (let nr = r0; nr <= r1; nr++) {
            for (let nc = c0; nc <= c1; nc++) {
              if (coreInkMap[nr * bw + nc] === 1) {
                const dsq = (r - nr) * (r - nr) + (c - nc) * (c - nc);
                if (dsq < minDsq) minDsq = dsq;
              }
            }
          }
          const dist = Math.sqrt(minDsq);
          distToCoreInk[idx] = dist;
          if (dist <= dilateRadius) {
            dilatedInkMap[idx] = 1;
          }
        }
      }

      // 6. Directional 8-Ray Exemplar Infilling with Seam/Crease Coherence
      // Steps outward along 8 rays to find the immediate clean non-ink garment fabric pixels.
      // Pairwise collinear coherence preserves diagonal seams and vertical trouser creases with zero blur.
      const rayDirs: [number, number][] = [
        [1, 0],   // 0: East
        [1, 1],   // 1: SE
        [0, 1],   // 2: South
        [-1, 1],  // 3: SW
        [-1, 0],  // 4: West
        [-1, -1], // 5: NW
        [0, -1],  // 6: North
        [1, -1],  // 7: NE
      ];

      // Opposing collinear pairs:
      // Pair 0: Horizontal (E - W: 0 & 4)
      // Pair 1: Vertical (S - N: 2 & 6)
      // Pair 2: Main Diagonal (SE - NW: 1 & 5)
      // Pair 3: Anti Diagonal (SW - NE: 3 & 7)
      const rayPairs: [number, number][] = [
        [0, 4],
        [2, 6],
        [1, 5],
        [3, 7],
      ];

      const maxRaySteps = Math.max(24, Math.min(140, Math.round(Math.max(bw, bh) * 0.85)));

      for (let r = 0; r < bh; r++) {
        for (let c = 0; c < bw; c++) {
          const idx = r * bw + c;
          const dist = distToCoreInk[idx];
          if (dist > 3.8) {
            // 100% untouched pristine camera pixel!
            continue;
          }

          const pixelIdx = ((by + r) * w + (bx + c)) * 4;
          const origR = data[pixelIdx];
          const origG = data[pixelIdx + 1];
          const origB = data[pixelIdx + 2];

          // Sample clean pixels along 8 rays
          const raySamples: Array<{ r: number; g: number; b: number; dist: number } | null> = [
            null, null, null, null, null, null, null, null
          ];

          for (let k = 0; k < 8; k++) {
            const [dx, dy] = rayDirs[k];
            const stepLength = (dx !== 0 && dy !== 0) ? 1.414 : 1.0;

            for (let s = 1; s <= maxRaySteps; s++) {
              const targetC = c + s * dx;
              const targetR = r + s * dy;
              const globalX = bx + targetC;
              const globalY = by + targetR;

              if (globalX < 0 || globalX >= w || globalY < 0 || globalY >= h) break;

              // Inside the box: check if outside dilated ink
              // Outside the box: check if within clean garment fabric cluster
              const insideBox = targetC >= 0 && targetC < bw && targetR >= 0 && targetR < bh;
              const isInk = insideBox ? (dilatedInkMap[targetR * bw + targetC] === 1) : false;

              if (!isInk && isCleanFabricPixel(globalX, globalY)) {
                const [sr, sg, sb] = getPixel(globalX, globalY);
                raySamples[k] = { r: sr, g: sg, b: sb, dist: s * stepLength };
                break;
              }
            }
          }

          // Directional Pair Evaluation: collinear edge/seam coherence
          let sumWeight = 0;
          let infillR = 0;
          let infillG = 0;
          let infillB = 0;
          let nearestCleanSample: { r: number; g: number; b: number; x: number; y: number } | null = null;
          let minSampleDist = 999;

          for (let p = 0; p < 4; p++) {
            const [k1, k2] = rayPairs[p];
            const s1 = raySamples[k1];
            const s2 = raySamples[k2];

            if (s1 && s1.dist < minSampleDist) {
              minSampleDist = s1.dist;
              nearestCleanSample = { r: s1.r, g: s1.g, b: s1.b, x: bx + c + Math.round(s1.dist * rayDirs[k1][0]), y: by + r + Math.round(s1.dist * rayDirs[k1][1]) };
            }
            if (s2 && s2.dist < minSampleDist) {
              minSampleDist = s2.dist;
              nearestCleanSample = { r: s2.r, g: s2.g, b: s2.b, x: bx + c + Math.round(s2.dist * rayDirs[k2][0]), y: by + r + Math.round(s2.dist * rayDirs[k2][1]) };
            }

            if (s1 && s2) {
              // Both opposing rays found clean fabric!
              // Measure color difference along this direction:
              const diffC = Math.hypot(s1.r - s2.r, s1.g - s2.g, s1.b - s2.b);
              // If a seam or crease runs along this pair, diffC is near 0.
              // Collinear pair weight gives preference to continuous seams and closer samples
              const pairDist = s1.dist + s2.dist;
              const pairWeight = 1.0 / ((1.0 + (diffC * diffC) * (preserveFabricAndSeams ? 0.12 : 0.04)) * Math.pow(pairDist, 1.25));

              const w1 = 1.0 / Math.max(1.0, s1.dist);
              const w2 = 1.0 / Math.max(1.0, s2.dist);
              const pR = (s1.r * w1 + s2.r * w2) / (w1 + w2);
              const pG = (s1.g * w1 + s2.g * w2) / (w1 + w2);
              const pB = (s1.b * w1 + s2.b * w2) / (w1 + w2);

              infillR += pR * pairWeight;
              infillG += pG * pairWeight;
              infillB += pB * pairWeight;
              sumWeight += pairWeight;
            } else if (s1 || s2) {
              // One ray found clean fabric
              const s = (s1 || s2)!;
              const singleWeight = 1.0 / (Math.pow(s.dist, 1.5) * 12.0);
              infillR += s.r * singleWeight;
              infillG += s.g * singleWeight;
              infillB += s.b * singleWeight;
              sumWeight += singleWeight;
            }
          }

          if (sumWeight > 0) {
            infillR /= sumWeight;
            infillG /= sumWeight;
            infillB /= sumWeight;
          } else {
            infillR = medFabricR;
            infillG = medFabricG;
            infillB = medFabricB;
          }

          // Authentic micro-weave grain from the nearest clean neighbor
          let grainR = 0, grainG = 0, grainB = 0;
          if (nearestCleanSample) {
            const nx = Math.max(1, Math.min(w - 2, nearestCleanSample.x));
            const ny = Math.max(1, Math.min(h - 2, nearestCleanSample.y));
            let avgR = 0, avgG = 0, avgB = 0, cnt = 0;
            for (let dy = -1; dy <= 1; dy++) {
              for (let dx = -1; dx <= 1; dx++) {
                const [nr, ng, nb] = getPixel(nx + dx, ny + dy);
                avgR += nr; avgG += ng; avgB += nb;
                cnt++;
              }
            }
            const [cr, cg, cb] = getPixel(nx, ny);
            grainR = (cr - avgR / cnt) * 0.85;
            grainG = (cg - avgG / cnt) * 0.85;
            grainB = (cb - avgB / cnt) * 0.85;
          }

          const finalR = Math.max(0, Math.min(255, Math.round(infillR + grainR)));
          const finalG = Math.max(0, Math.min(255, Math.round(infillG + grainG)));
          const finalB = Math.max(0, Math.min(255, Math.round(infillB + grainB)));

          let weight = 0;
          if (dist <= 1.8) {
            // Core ink and anti-aliased edge: 100% replacement
            weight = 1.0;
          } else if (dist <= 3.8) {
            // Smooth Hermite C^1 blend into surrounding clean fabric
            const t = (3.8 - dist) / 2.0;
            weight = t * t * (3 - 2 * t);
          } else {
            weight = 0.0;
          }

          if (weight > 0) {
            data[pixelIdx] = Math.round((1 - weight) * origR + weight * finalR);
            data[pixelIdx + 1] = Math.round((1 - weight) * origG + weight * finalG);
            data[pixelIdx + 2] = Math.round((1 - weight) * origB + weight * finalB);
            data[pixelIdx + 3] = 255;
          }
        }
      }

      // Record auto-detected vector logo placement spec if logo was present
      if (inkPixelCount >= 8 && maxInkX >= minInkX && maxInkY >= minInkY) {
        const inkCanvasW = maxInkX - minInkX + 1;
        const inkCanvasMidX = bx + minInkX + inkCanvasW / 2;
        const inkCanvasMidY = by + minInkY + (maxInkY - minInkY + 1) / 2;
        const detectedScale = Math.max(14, Math.min(75, Math.round((inkCanvasW / w) * dispW * 1.15)));
        const detectedX = Math.round(((inkCanvasMidX / w) * 100) * 10) / 10;
        const detectedY = Math.round(((inkCanvasMidY / h) * 100) * 10) / 10;
        detectedSpec = { x: detectedX, y: detectedY, scale: detectedScale };
      }
    }

    ctx.putImageData(imgData, 0, 0);
  }

  const outUrl = canvas.toDataURL('image/png');
  return { url: outUrl, detected: detectedSpec };
}

const handleExecuteErase = async (snapVector = false, isSeamRepair = false) => {
  const curRect = getImageElementRect();
  const activeZoom = isEraseMode && eraseCanvasZoom > 1.0 ? eraseCanvasZoom : 1;
  const unzoomedW = curRect ? curRect.width / activeZoom : 380;
  const unzoomedH = curRect ? curRect.height / activeZoom : 500;
  const boxesToUse: EraseBoxItem[] =
    eraseTool === 'area'
      ? (eraseBoxes.length > 0 ? eraseBoxes : (eraseBox ? [{ id: 'single', ...eraseBox }] : []))
      : (eraseBox
        ? [{ id: 'single', ...eraseBox }]
        : (computeRubBoundingBox(rubStrokes, brushRadius, unzoomedW, unzoomedH)
          ? [{ id: 'rub', ...computeRubBoundingBox(rubStrokes, brushRadius, unzoomedW, unzoomedH)! }]
          : []));

  if ((boxesToUse.length === 0 && rubStrokes.length === 0) || !result) return;
  try {
    setIsErasing(true);
    const currentImg = result;
    const strokesToPass = eraseTool === 'brush' && rubStrokes.length > 0 ? rubStrokes : undefined;
    const { url: inpainted, detected } = await inpaintEraseArea(
      currentImg,
      boxesToUse,
      isSeamRepair ? 'repair_seam' : 'erase_logo',
      strokesToPass,
      brushRadius,
      isSeamProtect
    );

    // Save to undo stack (max 10) and reset redo stack
    setEraseUndoStack((prev) => [currentImg, ...prev.slice(0, 9)]);
    setEraseRedoStack([]);

    setResult(inpainted);
    setCleanResultBackup(inpainted);
    setFivePoseItems((prev) =>
      prev.map((p, i) => (i === selectedPoseIndex ? { ...p, url: inpainted } : p))
    );

    const dispRect = getImageElementRect();
    const dispW = (dispRect && dispRect.width > 20) ? dispRect.width / activeZoom : 380;
    const primaryBox = boxesToUse[boxesToUse.length - 1];
    const autoScale = detected?.scale || (primaryBox ? Math.max(14, Math.min(80, Math.round((dispW * primaryBox.width) / 100))) : 24);
    const centerX = detected?.x ?? (primaryBox ? Math.round((primaryBox.x + primaryBox.width / 2) * 10) / 10 : 50);
    const centerY = detected?.y ?? (primaryBox ? Math.round((primaryBox.y + primaryBox.height / 2) * 10) / 10 : 50);
    const isPant = centerY > 50 || activeLogoTarget === 'pant';
    const target = isPant ? 'pant' : 'chest';

    lastErasedSpecRef.current = { scale: autoScale, x: centerX, y: centerY, target };

    if (snapVector) {
      if (isPant) {
        updatePantX(centerX);
        updatePantY(centerY);
        updatePantScale(autoScale);
        setShowPantLogo(true);
        setActiveLogoTarget('pant');
      } else {
        updateChestX(centerX);
        updateChestY(centerY);
        updateChestScale(autoScale);
        setShowHdLogoOverlay(true);
        setActiveLogoTarget('chest');
      }
      setActiveRenderOption('b');
      setIsOptionBDirty(true);
    } else if (!isSeamRepair) {
      // User clicked "Erase Logo"-> Turn off vector overlay on that spot so it doesn't block the erased area
      if (centerY > 50) {
        setShowPantLogo(false);
      } else {
        setShowHdLogoOverlay(false);
      }
      if (centerY <= 55) {
        setShowHdLogoOverlay(false);
      }
      setActiveRenderOption('a');
      setIsOptionBDirty(false);
    }

    handleClearStrokes();
    if (snapVector) {
      setIsEraseMode(false);
      setEraseCanvasZoom(1.0);
    }
    autoSaveTriggerRef.current?.(inpainted, snapVector ? 'Option B (HD Vector Brand Applied)' : 'Edited & Erased');
  } catch (err: any) {
    alert('Erase failed: ' + (err?.message || err));
  } finally {
    setIsErasing(false);
  }
};

const handleUndoErase = () => {
  if (eraseUndoStack.length === 0 || !result) return;
  const [previous, ...restUndo] = eraseUndoStack;
  setEraseUndoStack(restUndo);
  setEraseRedoStack((prev) => [result, ...prev.slice(0, 9)]);
  setResult(previous);
  setCleanResultBackup(previous);
  setFivePoseItems((prev) =>
    prev.map((p, i) => (i === selectedPoseIndex ? { ...p, url: previous } : p))
  );
  handleClearStrokes();
  setIsEraseMode(true);
  autoSaveTriggerRef.current?.(previous, 'Step Back (Undone Erase)');
};

const handleRedoErase = () => {
  if (eraseRedoStack.length === 0 || !result) return;
  const [next, ...restRedo] = eraseRedoStack;
  setEraseRedoStack(restRedo);
  setEraseUndoStack((prev) => [result, ...prev.slice(0, 9)]);
  setResult(next);
  setCleanResultBackup(next);
  setFivePoseItems((prev) =>
    prev.map((p, i) => (i === selectedPoseIndex ? { ...p, url: next } : p))
  );
  handleClearStrokes();
  setIsEraseMode(true);
  autoSaveTriggerRef.current?.(next, 'Redo Erase');
};

const [autoSaveStatus, setAutoSaveStatus] = useState<string>('');
const autoSaveTimerRef = useRef<any>(null);
const lastSavedUrlRef = useRef<string>('');
const currentEditGenIdRef = useRef<string>('');

const triggerAutoSaveToMySets = useCallback((_overrideImg?: string, _customLabel?: string) => {
  // User chooses when to save edited / HD logo images to My Sets via "Save to My Sets"button
  setIsOptionBDirty(true);
}, []);

useEffect(() => {
  autoSaveTriggerRef.current = triggerAutoSaveToMySets;
}, [triggerAutoSaveToMySets]);

const handleSaveToMySets = async (
  targetFolder: 'ready' | 'edited' | 'generated' = 'edited',
  opts?: { replaceOriginal?: boolean }
) => {
  if (!result) return;
  if (autoSaveTimerRef.current) {
    clearTimeout(autoSaveTimerRef.current);
  }
  try {
    setBusy(true);
    setAutoSaveStatus(opts?.replaceOriginal ? 'Replacing original…' : targetFolder === 'ready' ? 'Saving to Ready…' : 'Saving…');
    let finalImg = result;
    let promptLabel = 'Studio Sportswear';
    const wasEdited = Boolean(eraseUndoStack.length > 0 || isOptionBDirty || activeRenderOption === 'b');

    if (isAnyLogoActive || hasActiveBrandText) {
      const baseToUse = cleanResultBackup || result;
      let stampedOk = false;
      try {
        const stamped = await stampHdLogoOntoImage(baseToUse);
        if (stamped && stamped.startsWith('data:image/') && stamped !== baseToUse) {
          finalImg = stamped;
          stampedOk = true;
        }
      } catch (stampErr) {
        console.warn('[handleSaveToMySets] Logo stamping fallback:', stampErr);
      }
      if (!stampedOk) {
        setAutoSaveStatus('');
        alert('Could not burn logo/text onto the image (image CORS or canvas error). Please retry.');
        return;
      }
      setResult(finalImg);
      setCleanResultBackup(baseToUse);
      setFivePoseItems((prev) =>
        prev.map((p, i) => (i === selectedPoseIndex ? { ...p, url: finalImg } : p))
      );
      setIsOptionBDirty(false);
      promptLabel = `Option B (HD Vector Brand Applied) · ${prompt.trim() || 'Studio Sportswear'}`;
    } else {
      const baseToUse = result;
      setCleanResultBackup(baseToUse);
      promptLabel = `Edited & Erased · ${prompt.trim() || 'Clean Fabric Studio'}`;
    }

    lastSavedUrlRef.current = finalImg;

    const replacingId = opts?.replaceOriginal ? currentEditGenIdRef.current : '';
    const isReplacing = Boolean(replacingId);
    const newGenId = isReplacing ? replacingId : crypto.randomUUID();
    currentEditGenIdRef.current = newGenId;

    const savePayload = {
      id: newGenId,
      type: 'image' as const,
      url: finalImg,
      isEdited: wasEdited,
      folder: targetFolder,
      isNewSnapshot: !isReplacing,
      prompt: promptLabel,
      resolution: quality || '2k',
    };

    const optimisticGen: UserGeneration = {
      id: newGenId,
      type: 'image',
      url: finalImg,
      highResUrl: finalImg,
      isEdited: wasEdited,
      folder: targetFolder,
      prompt: promptLabel,
      resolution: quality || '2k',
      createdAt: Date.now(),
      status: 'completed',
    };
    setUserGenerations((prev) => [optimisticGen, ...prev.filter((g) => g.id !== newGenId)]);

    let savedGen: UserGeneration | null = null;
    try {
      savedGen = await api.saveUserGeneration(savePayload);
    } catch (saveErr) {
      // Single check if server actually persisted before retrying once
      try {
        const fresh = await api.userGenerations();
        savedGen = fresh.items?.find((g) => g.id === newGenId) || null;
      } catch { }
      if (!savedGen) {
        savedGen = await api.saveUserGeneration(savePayload);
      }
    }

    if (savedGen) {
      const confirmedGen = normalizeGen({
        ...savedGen,
        folder: savedGen.folder || targetFolder,
        updatedAt: savedGen.updatedAt || Date.now(),
      });
      setUserGenerations((prev) => {
        const next = [confirmedGen, ...prev.filter((g) => g.id !== confirmedGen.id && g.id !== newGenId)];
        cacheUserGenerations(next);
        return next;
      });
    }
    setAutoSaveStatus(isReplacing ? 'Original replaced!' : targetFolder === 'ready' ? 'Saved to Ready to Use!' : 'Saved to My Sets!');
    setTimeout(() => setAutoSaveStatus(''), 3500);
  } catch (e: any) {
    setAutoSaveStatus('');
    alert('Could not save to My Sets: ' + (e?.message || e));
  } finally {
    setBusy(false);
  }
};

// Ctrl+S shortcut in Studio saves current render/edit to Ready to Use
useEffect(() => {
  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      if (pageView === 'studio' && result && !busy) {
        e.preventDefault();
        void handleSaveToMySets('ready');
      }
    }
  };
  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
});



/* ------------------------------------------------
   Unified Execution Function (runs after user clicks Yes in confirmation)
   ------------------------------------------------ */
async function runActualGeneration() {
  if (!user) {
    window.location.href = '/login?next=' + encodeURIComponent(window.location.pathname + window.location.search);
    return;
  }
  if (user?.creditsLocked) {
    setError('Your account generation credits are locked by an administrator.');
    return;
  }
  if (generatingRef.current || isGlobalBusy) return;
  setShowConfirmModal(false);

  if ((user?.credits ?? 0) < totalRequiredCredits) {
    setError(`Insufficient credits. You need ${totalRequiredCredits} credits for ${multiBatchCount} model renders, but currently have ${user?.credits ?? 0} credits.`);
    return;
  }

  generatingRef.current = true;
  setBusy(true);
  setError('');
  if (!isEditingRender) setResult(null);
  setJob(null);
  setGenStartTime(Date.now());
  setElapsedSec(0);

  try {
    // Proactively clear any lingering lock from a previously completed or interrupted render
    await api.unlockUser().catch(() => { });

    let effectivePrompt = mode === 'swap' ? swapPrompt.trim() : prompt.trim();
    if (garmentColor.trim() && mode !== 'swap') {
      const colorNote = `Exact fabric color: ${garmentColor.trim()}. Preserve true athletic garment dye and athlete kit tones with accurate color matching.`;
      effectivePrompt = effectivePrompt ? `${effectivePrompt} · ${colorNote}` : colorNote;
    }
    const payload: Record<string, unknown> = {
      mode,
      prompt: effectivePrompt,
      resolution: quality,
      color: garmentColor.trim(),
      tryOnTarget,
    };

    if (isEditingRender) {
      payload.mode = 'edit';
      payload.source = result;
      payload.prompt = editPrompt.trim() || 'Enhance style and athletic garment fit';
      if (editRefImage?.url) payload.cloth = editRefImage.url;
    } else if (mode === 'swap') {
      payload.mode = 'swap';
      payload.sourceModel = swapSource?.url;
      payload.targetModel = swapTarget?.url;
      payload.source = swapSource?.url;
      payload.model = swapTarget?.url;
    } else {
      // Multi-view garment references
      if (hasClassifiedGarments) {
        const garmentViews = classifiedGarments.map((g, idx) => ({
          url: g.url,
          role: g.role,
          label: (g.role === 'custom' && g.customLabel?.trim())
            ? g.customLabel.trim()
            : (GARMENT_ROLE_LABELS[g.role] || `View ${idx + 1}`),
        }));
        payload.garmentViews = garmentViews;

        const activeModelItem = model || effectiveModels[0];
        const activeClothItem = topFrontGarment || cloth || classifiedGarments[0];

        if (tryOnTarget === 'upper') {
          payload.mode = 'tryon';
          payload.cloth = activeClothItem?.url;
          if (activeModelItem?.url) payload.model = activeModelItem.url;
          payload.source = payload.cloth;
          payload.category = 'tops';
        } else if (tryOnTarget === 'lower') {
          payload.mode = 'tryon';
          payload.cloth = bottomGarment?.url || activeClothItem?.url;
          if (activeModelItem?.url) payload.model = activeModelItem.url;
          payload.source = payload.cloth;
          payload.category = 'bottoms';
        } else {
          // Both = full outfit chaining when both top and bottom exist
          if (bottomGarment?.url && activeClothItem?.url) {
            payload.mode = 'outfit';
            payload.topCloth = activeClothItem.url;
            payload.bottomCloth = bottomGarment.url;
            if (activeModelItem?.url) payload.model = activeModelItem.url;
          } else {
            // Single garment fallback (try on top without breaking)
            payload.mode = 'tryon';
            payload.cloth = activeClothItem?.url;
            if (activeModelItem?.url) payload.model = activeModelItem.url;
            payload.source = payload.cloth;
            payload.category = 'tops';
          }
        }
      } else {
        const activeModelItem = model || effectiveModels[0];
        const activeClothItem = cloth || topFrontGarment || classifiedGarments[0];
        payload.mode = 'tryon';
        if (activeClothItem?.url) payload.cloth = activeClothItem.url;
        if (activeModelItem?.url) payload.model = activeModelItem.url;
        payload.source = activeClothItem?.url;
        payload.category = 'tops';
      }
    }

    /* Batch Execution (multi-model/pose batch or multi-swap batch) */
    const isSwapBatch = mode === 'swap' && validSwapDrafts.length > 1;
    const isMultiModelBatch = (effectiveModels.length > 1 || selectedModels.length > 1) && mode === 'tryon';

    if ((isMultiModelBatch || isSwapBatch) && !isEditingRender) {
      let batchItems: Array<{
        id: string;
        name: string;
        angle: string;
        icon: string;
        model?: Pick;
        cloth?: Pick;
        sourceModel?: Pick;
        targetModel?: Pick;
        promptSuffix?: string;
        garmentOptions?: GarmentOptions;
      }> = [];

      if (isSwapBatch) {
        batchItems = validSwapDrafts.map((d, i) => ({
          id: `swap-${i + 1}`,
          name: `Swap ${i + 1}`,
          angle: `Swap Pair ${i + 1} of ${validSwapDrafts.length}`,
          icon: `#${i + 1}`,
          sourceModel: d.source,
          targetModel: d.target,
          promptSuffix: d.prompt || '',
        }));
      } else {
        // Multi-model/pose batch: generate images equal to the number of uploaded/selected models (up to 10)
        const targetModels = effectiveModels.slice(0, 10);
        batchItems = targetModels.map((m, i) => {
          const isBack = /back|rear|behind|reverse|peche|dorsal/i.test(`${m?.name || ''} ${m?.url || ''}`);
          const angleLabel = isBack ? `Back Pose ${i + 1} of ${targetModels.length}` : `Front Pose ${i + 1} of ${targetModels.length}`;
          const effectiveCloth = tryOnTarget === 'lower'
            ? (isBack && bottomBackGarment ? bottomBackGarment : (bottomGarment || cloth))
            : (isBack && topBackGarment ? topBackGarment : (topFrontGarment || cloth));
          return {
            id: `pose-${i + 1}`,
            name: m?.name || `Pose ${i + 1}`,
            angle: tryOnTarget === 'both' ? `Full Outfit on ${angleLabel}` : angleLabel,
            icon: isBack ? '🔄' : '📸',
            model: m,
            cloth: effectiveCloth,
            promptSuffix: isBack ? 'Back angle view' : 'Front angle view',
            garmentOptions: poseOptionsMap[getPoseOptionsKey(m, i)],
          };
        });
      }

      const initialPoses: PoseItem[] = batchItems.map((spec, i) => ({
        id: spec.id,
        name: spec.name,
        angle: spec.angle,
        icon: spec.icon,
        promptSuffix: spec.promptSuffix || '',
        model: spec.model || spec.targetModel,
        status: i === 0 ? 'generating' : 'pending',
      }));

      setFivePoseItems(initialPoses);
      setSelectedPoseIndex(0);
      activePoseIndexRef.current = 0;
      batchPayloadRef.current = {
        isFivePose: false,
        total: batchItems.length,
        payload,
        basePrompt: mode === 'swap' ? swapPrompt.trim() : prompt.trim(),
        items: batchItems,
      };

      const firstItem = batchItems[0];
      setProgress(5);
      setProgressLabel(
        isSwapBatch
          ? `Starting Swap 1 of ${validSwapDrafts.length}…`
          : `Starting Pose 1 of ${batchItems.length} (${firstItem.name})…`
      );

      const firstIsBack = /(?:^|[\s_/-])(back|rear|reverse|peche|dorsal)(?:[\s_/-]|$)/i.test(
        `${firstItem.model?.name || ''} ${firstItem.model?.url || ''}`
      );

      const firstPayload: Record<string, unknown> = {
        ...payload,
        poseAngle: firstIsBack ? 'back' : 'front',
        ...(firstItem.model?.url ? { model: firstItem.model.url } : {}),
        ...(tryOnTarget === 'both' ? (
          bottomGarment?.url ? {
            mode: 'outfit',
            topCloth: (firstIsBack && topBackGarment?.url) ? topBackGarment.url : (topFrontGarment?.url || cloth?.url),
            bottomCloth: bottomGarment.url,
          } : {
            mode: 'tryon',
            cloth: (firstIsBack && topBackGarment?.url) ? topBackGarment.url : (topFrontGarment?.url || cloth?.url),
            source: (firstIsBack && topBackGarment?.url) ? topBackGarment.url : (topFrontGarment?.url || cloth?.url),
            category: 'one-pieces',
          }
        ) : tryOnTarget === 'lower' ? {
          mode: 'tryon',
          category: 'bottoms',
          tryOnTarget: 'lower',
          cloth: (firstIsBack && bottomBackGarment?.url) ? bottomBackGarment.url : (bottomGarment?.url || firstItem.cloth?.url || (payload as any)?.cloth),
          source: (firstIsBack && bottomBackGarment?.url) ? bottomBackGarment.url : (bottomGarment?.url || firstItem.cloth?.url || (payload as any)?.cloth),
        } : {
          ...(firstItem.cloth?.url ? { cloth: firstItem.cloth.url, source: firstItem.cloth.url } : {}),
        }),
        ...(firstItem.sourceModel?.url ? { sourceModel: firstItem.sourceModel.url, source: firstItem.sourceModel.url } : {}),
        ...(firstItem.targetModel?.url ? { targetModel: firstItem.targetModel.url, model: firstItem.targetModel.url } : {}),
      };
      const firstPoseOptPrompt = composeGarmentOptionsPrompt(firstItem.garmentOptions, tryOnTarget || 'both');
      if (firstItem.garmentOptions) {
        firstPayload.garmentOptions = firstItem.garmentOptions;
      }
      firstPayload.prompt = [effectivePrompt, firstPoseOptPrompt, firstItem.promptSuffix || ''].filter(Boolean).join('. ').trim();

      const res1 = await api.generate(firstPayload);
      if (res1.credits !== undefined && user) {
        setUser({ ...user, credits: res1.credits });
      }
      setJob({ id: res1.id, status: 'starting' });
    } else {
      const singleModel = model || effectiveModels[0];
      const singleInitialPose: PoseItem = {
        id: 'pose-1',
        name: singleModel?.name || 'Model Pose 1',
        angle: tryOnTarget === 'both' ? 'Full Outfit' : tryOnTarget === 'lower' ? 'Lower (Pants)' : 'Upper Only',
        icon: '👕',
        promptSuffix: '',
        model: singleModel,
        status: 'generating',
      };
      setFivePoseItems([singleInitialPose]);
      setSelectedPoseIndex(0);
      activePoseIndexRef.current = -1;
      batchPayloadRef.current = null;
      setProgress(5);
      setProgressLabel(isEditingRender ? 'Applying AI edits to render…' : 'Initiating GPU render…');

      const singleCloth = topFrontGarment || cloth || classifiedGarments[0];
      const singlePayload: Record<string, unknown> = {
        ...payload,
        ...(singleModel?.url ? { model: singleModel.url } : {}),
        ...(singleCloth?.url && !payload.cloth ? { cloth: singleCloth.url, source: singleCloth.url } : {}),
      };
      const singleIsBack = /(?:^|[\s_/-])(back|rear|reverse|peche|dorsal)(?:[\s_/-]|$)/i.test(
        `${singleModel?.name || ''} ${singleModel?.url || ''}`
      );
      singlePayload.poseAngle = singleIsBack ? 'back' : 'front';
      const singlePoseOpts = mode === 'tryon' ? poseOptionsMap[getPoseOptionsKey(singleModel, 0)] : undefined;
      if (singlePoseOpts) {
        singlePayload.garmentOptions = singlePoseOpts;
      }
      const singleOptPrompt = composeGarmentOptionsPrompt(singlePoseOpts, tryOnTarget || 'both');
      singlePayload.prompt = [effectivePrompt, singleOptPrompt].filter(Boolean).join('. ').trim();

      if (mode === 'swap') {
        const activeDraft = validSwapDrafts[0] || swapDrafts[activeSwapDraftIndex] || { source: swapSource, target: swapTarget };
        if (activeDraft.source?.url) {
          singlePayload.sourceModel = activeDraft.source.url;
          singlePayload.source = activeDraft.source.url;
        }
        if (activeDraft.target?.url) {
          singlePayload.targetModel = activeDraft.target.url;
          singlePayload.model = activeDraft.target.url;
        }
      }

      const res = await api.generate(singlePayload);
      if (res.credits !== undefined && user) {
        setUser({ ...user, credits: res.credits });
      }
      setJob({ id: res.id, status: 'starting' });
    }
  } catch (e) {
    let msg = e instanceof Error ? e.message : 'Generation failed';
    if (msg.toLowerCase().includes('rendering is off') || msg.toLowerCase().includes('no render key')) {
      msg = 'The render service key was rejected. Please contact support or try again later.';
    } else if (msg.toLowerCase().includes('failed to fetch')) {
      msg = 'Connection to the studio server was momentarily interrupted. Please click Generate again.';
    } else if (msg.toLowerCase().includes('in progress') || msg.toLowerCase().includes('concurrency')) {
      void api.unlockUser().catch(() => { });
      msg = 'Studio was momentarily busy. Ready now — please click Generate again.';
    }
    setError(msg);
    void api.reportClientError({ title: 'Studio Generation Error', message: msg, details: e });
    setBusy(false);
    setProgress(0);
    setProgressLabel('');
    generatingRef.current = false;
    activePoseIndexRef.current = -1;
    batchPayloadRef.current = null;
    setIsEditingRender(false);
  }
}

function handleUseSet(set: UploadSet) {
  if (set.clothUrl) setCloth({ url: set.clothUrl, name: set.clothName || 'Set Garment' });
  if (set.modelUrl) setModel({ url: set.modelUrl, name: set.modelName || 'Set Model' });
  if (set.prompt) setPrompt(set.prompt);
  setPageView('studio');
}

const ready = Boolean(settings?.ready);
const isSwapMode = mode === 'swap';
const swapMissing: string[] = [];
if (isSwapMode) {
  const curDraft = swapDrafts[activeSwapDraftIndex] || swapDrafts[0];
  const hasAnyComplete = validSwapDrafts.length > 0;
  if (!hasAnyComplete) {
    if (!curDraft?.source && !swapSource) swapMissing.push('source model (Kis Model ko change karna hai)');
    if (!curDraft?.target && !swapTarget) swapMissing.push('target model (Kis Model ke sath change karna hai)');
  }
}
const tryonMissing: string[] = [];
if (mode === 'tryon') {
  const hasGarment = hasClassifiedGarments || Boolean(cloth?.url);
  const hasModel = effectiveModels.length > 0 || Boolean(model?.url);
  const needsBottom = tryOnTarget === 'lower' && !bottomGarment && !cloth;
  if (!tryOnTarget) tryonMissing.push('Try-On Target (Select Upper, Lower, or Both)');
  if (!activeRenderOption) tryonMissing.push('Branding Option (Select Option A or Option B)');
  if (!hasGarment) tryonMissing.push('garment');
  if (!hasModel) tryonMissing.push('model');
  if (needsBottom) tryonMissing.push('bottom garment (pants/lower)');
}
const missing = isSwapMode ? swapMissing : tryonMissing;
const isUltraUser = Boolean(user?.features?.hd2k === true);
const isLocked = Boolean(user?.creditsLocked);
const canRun = ready && !isGlobalBusy && missing.length === 0 && !uploading && !isLocked;

const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

return (
  <div className={`min-h-screen overflow-x-clip selection:bg-[#e5373f] selection:text-white font-sans antialiased transition-colors ${isLight ? 'bg-[#756357] text-[#f5f0e7]' : 'bg-[#08080a] text-white'
    }`}>
    {/* 2K Resolution Tier Lock Modal */}
    {showTierLockModal && (
      <div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/85 p-4 backdrop-blur-md">
        <div className="w-full max-w-md rounded-2xl border border-amber-500/40 bg-[#121217] p-6 shadow-2xl">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
              <Lock className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-white">2K Ultra HD locked</h3>
              <p className="text-xs text-amber-300/80">Starter accounts are limited to 1K Standard resolution</p>
            </div>
          </div>

          <div className="mt-4 rounded-xl border border-white/10 bg-black/50 p-4 text-xs leading-relaxed text-white/70 space-y-2">
            <p>
              New and Free Starter accounts can generate in <strong className="text-white">1K Standard Quality</strong>.
            </p>
            <p>
              <strong className="text-amber-300">2K Ultra HD & 4K Studio Renders</strong> are available on On-Demand, Pro, and Ultra membership tiers with dedicated neural GPU allocations.
            </p>
          </div>

          <div className="mt-6 flex gap-3">
            <button
              type="button"
              onClick={() => setShowTierLockModal(false)}
              className="flex-1 rounded-full border border-white/20 py-2 text-xs font-semibold text-white/60 hover:text-white"
            >
              Keep 1K resolution
            </button>
            <a
              href="/pricing"
              className="flex-1 text-center rounded-full bg-amber-500 py-2 text-xs font-semibold uppercase tracking-wider text-black hover:bg-amber-400 transition-colors"
            >
              View plans & upgrade &rarr;
            </a>
          </div>
        </div>
      </div>
    )}

    {/* 2K Ultra HD Confirmation Modal */}
    {show2kConfirmModal && (
      <div className="fixed inset-0 z-[140] flex items-center justify-center bg-black/85 p-4 backdrop-blur-md animate-in fade-in duration-150">
        <div className={`w-full max-w-md rounded-2xl border p-6 shadow-2xl transition-colors ${isLight ? 'border-gray-200 bg-white text-gray-900' : 'border-purple-500/30 bg-[#121217] text-white'
          }`}>
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-purple-500/15 text-purple-400 border border-purple-500/30">
              <Sparkles className="h-6 w-6" />
            </div>
            <div>
              <h3 className={`text-base font-bold ${isLight ? 'text-gray-900' : 'text-white'}`}>
                Change to 2K Ultra HD?
              </h3>
              <p className={`text-xs ${isLight ? 'text-gray-600' : 'text-purple-300/80'}`}>
                Ultra Plan High-Resolution Render Mode
              </p>
            </div>
          </div>

          <div className={`mt-4 rounded-xl border p-4 text-xs leading-relaxed space-y-2.5 ${isLight ? 'border-gray-200 bg-gray-50 text-gray-700' : 'border-white/10 bg-black/50 text-white/70'
            }`}>
            <p>
              Are you sure you want to change render quality from <strong className={isLight ? 'text-gray-900' : 'text-white'}>1K Standard</strong> to <strong className="text-purple-400">2K Ultra HD</strong>?
            </p>
            <div className={`rounded-lg p-2.5 flex items-start gap-2 text-xs border ${isLight ? 'bg-[#0f1f3d] border-[#264173] text-[#eef4ff]' : 'bg-amber-500/10 border-amber-500/20 text-amber-300'
              }`}>
              <span className="font-bold">⚡ Notice:</span>
              <span>2K Ultra HD consumes <strong className="underline">3 credits</strong> per generation photoshoot instead of 1 credit.</span>
            </div>
          </div>

          <div className="mt-6 flex gap-3">
            <button
              type="button"
              onClick={() => setShow2kConfirmModal(false)}
              className={`flex-1 rounded-full border py-2.5 text-xs font-semibold transition-colors ${isLight
                  ? 'border-gray-300 bg-white text-gray-700 hover:bg-gray-100 hover:text-gray-900'
                  : 'border-white/20 bg-transparent text-white/70 hover:bg-white/10 hover:text-white'
                }`}
            >
              Cancel (Keep 1K)
            </button>
            <button
              type="button"
              onClick={() => {
                setQuality('2k');
                setShow2kConfirmModal(false);
              }}
              className="flex-1 rounded-full bg-gradient-to-r from-purple-600 to-indigo-600 py-2.5 text-xs font-bold uppercase tracking-wider text-white shadow-lg shadow-purple-500/25 hover:from-purple-500 hover:to-indigo-500 transition-all"
            >
              Yes, Change to 2K
            </button>
          </div>
        </div>
      </div>
    )}

    {/* Garment Photography Guidelines Tour Modal */}
    <GarmentPhotoTourModal
      isOpen={showPhotoTour}
      onClose={handleTourDismiss}
      onStartUpload={handleTourProceedToUpload}
      step={tourStep}
      setStep={setTourStep}
      alwaysShow={alwaysShowTour}
      setAlwaysShow={setAlwaysShowTour}
      isLight={isLight}
    />

    {/* Zoom & Macro Crop Download Modal (Exact 1807×3000 Output) */}
    <ZoomCropDownloadModal
      isOpen={showZoomCropModal}
      onClose={() => {
        setShowZoomCropModal(false);
        setZoomCropOnUse(null);
      }}
      imageUrl={zoomCropImage}
      imageTitle={zoomCropTitle}
      isLight={isLight}
      onUseCrop={zoomCropOnUse || undefined}
      onUseInEdit={(croppedDataUrl) => {
        setPageView('studio');
        handleLoadImageForEraser(croppedDataUrl);
      }}
      onSaveCrop={async (croppedDataUrl, targetFolder) => {
        const newCropId = crypto.randomUUID();
        const optimisticCrop: UserGeneration = {
          id: newCropId,
          type: 'image',
          url: croppedDataUrl,
          highResUrl: croppedDataUrl,
          isEdited: true,
          folder: targetFolder,
          title: `Cropped Studio Image (${targetFolder === 'ready' ? 'Ready to Use' : 'Edited'})`,
          prompt: `Cropped & Zoomed Macro Asset · ${targetFolder === 'ready' ? 'Ready to Use' : 'Edited'}`,
          resolution: '2k',
          createdAt: Date.now(),
          status: 'completed',
        };
        setAutoSaveStatus(targetFolder === 'ready' ? 'Saving crop to Ready…' : 'Saving crop to Edited…');
        setUserGenerations((prev) => [optimisticCrop, ...prev.filter((g) => g.id !== newCropId)]);
        try {
          const saved = await api.saveUserGeneration({
            id: newCropId,
            type: 'image',
            url: croppedDataUrl,
            isEdited: true,
            isNewSnapshot: true,
            folder: targetFolder,
            title: optimisticCrop.title,
            prompt: optimisticCrop.prompt,
            resolution: '2k',
          });
          if (saved) {
            const confirmed = normalizeGen({
              ...saved,
              folder: saved.folder || targetFolder,
              updatedAt: saved.updatedAt || Date.now(),
            });
            setUserGenerations((prev) => {
              const next = [confirmed, ...prev.filter((g) => g.id !== confirmed.id && g.id !== newCropId)];
              cacheUserGenerations(next);
              return next;
            });
          }
          setAutoSaveStatus(targetFolder === 'ready' ? 'Crop saved to Ready!' : 'Crop saved to Edited!');
          setTimeout(() => setAutoSaveStatus(''), 3500);
        } catch (err: any) {
          setUserGenerations((prev) => prev.filter((g) => g.id !== newCropId));
          setAutoSaveStatus('');
          console.error('[saveCrop] Failed:', err);
          alert(`Failed to save cropped image: ${err?.message || err}`);
        }
      }}
    />

    {/* "Are You Sure?" Generation Confirmation Modal */}
    {showConfirmModal && (
      <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/85 p-4 backdrop-blur-md">
        <div className="w-full max-w-sm rounded-2xl border border-white/20 bg-[#121217] p-6 shadow-2xl">
          <div className="flex items-center justify-between border-b border-white/10 pb-3">
            <h3 className="text-sm font-semibold text-white">
              {isEditingRender
                ? 'Confirm image edit'
                : mode === 'swap'
                  ? `Confirm model swap (${validSwapDrafts.length > 1 ? `${validSwapDrafts.length} drafts` : '1 draft'})`
                  : multiBatchCount > 1
                    ? `Confirm ${multiBatchCount} model renders`
                    : 'Confirm virtual try-on'}
            </h3>
            <button
              type="button"
              onClick={() => {
                setShowConfirmModal(false);
                setIsEditingRender(false);
              }}
              className="text-white/40 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-4 space-y-3">
            <p className="text-xs text-white/80 leading-relaxed">
              {isEditingRender
                ? 'Are you sure you want to apply this AI edit to your generated image?'
                : multiBatchCount > 1
                  ? `Are you sure you want to generate ${multiBatchCount} images for all selected models (${totalRequiredCredits} credits)?`
                  : mode === 'swap'
                    ? `Are you sure you want to proceed with ${validSwapDrafts.length > 1 ? `${validSwapDrafts.length} Model Swaps (${totalRequiredCredits} credits)` : 'this Model Swap'}?`
                    : 'Are you sure you want to proceed with this render?'}
            </p>

            <div className="rounded-xl border border-white/10 bg-black/50 p-3.5 space-y-2 text-xs">
              {isEditingRender ? (
                <>
                  <div className="flex justify-between text-white/60">
                    <span>Task:</span>
                    <span className="font-semibold text-white">Image Edit</span>
                  </div>
                  <div className="flex justify-between text-white/60">
                    <span>Base Reference:</span>
                    <span className="font-semibold text-emerald-400">Current Studio Render</span>
                  </div>
                  <div className="flex justify-between text-white/60">
                    <span>Selected Quality:</span>
                    <span className="font-semibold text-white uppercase">{quality} ({creditCost} Credit{creditCost > 1 ? 's' : ''})</span>
                  </div>
                </>
              ) : mode === 'swap' && validSwapDrafts.length > 1 ? (
                <>
                  <div className="flex justify-between text-white/60">
                    <span>Batch:</span>
                    <span className="font-semibold text-white">Multi-Swap Batch Generation</span>
                  </div>
                  <div className="flex justify-between text-white/60">
                    <span>Total Swaps:</span>
                    <span className="font-semibold text-amber-400">{validSwapDrafts.length} Configured Drafts ({totalRequiredCredits} Credits Total)</span>
                  </div>
                </>
              ) : multiBatchCount > 1 ? (
                <>
                  <div className="flex justify-between text-white/60">
                    <span>Batch:</span>
                    <span className="font-semibold text-white">Multi-Model Studio Generation</span>
                  </div>
                  <div className="flex justify-between text-white/60">
                    <span>Total Models:</span>
                    <span className="font-semibold text-amber-400">{multiBatchCount} Models ({totalRequiredCredits} Credits Total)</span>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex justify-between text-white/60">
                    <span>Mode:</span>
                    <span className="font-semibold text-white">{mode === 'swap' ? 'Model Swap' : activeMode.label}</span>
                  </div>
                  <div className="flex justify-between text-white/60">
                    <span>Selected Quality:</span>
                    <span className="font-semibold text-white uppercase">{quality === '1k' ? '1K Standard (1 Credit)' : '2K Ultra HD (3 Credits)'}</span>
                  </div>
                </>
              )}
              <div className="flex justify-between text-white/60">
                <span>Engine Pipeline:</span>
                <span className="font-semibold text-emerald-400">PixelJadu Studio</span>
              </div>
            </div>
          </div>

          <div className="mt-6 flex gap-3">
            <button
              type="button"
              onClick={() => {
                setShowConfirmModal(false);
                setIsEditingRender(false);
              }}
              className="flex-1 rounded-full border border-white/20 py-2.5 text-xs font-semibold text-white/60 hover:text-white"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void runActualGeneration()}
              className="flex-1 rounded-full bg-[#e5373f] py-2.5 text-xs font-semibold uppercase tracking-wider text-white hover:bg-[#d42d35]"
            >
              Yes, {isEditingRender ? 'Generate Edit' : 'Generate'}
            </button>
          </div>
        </div>
      </div>
    )}

    {/* User Profile Modal */}
    {showProfileModal && user && (
      <UserProfileModal
        user={user}
        onClose={() => setShowProfileModal(false)}
        onUserUpdated={(u) => setUser(u)}
        isLight={isLight}
      />
    )}

    {/* Main Studio Header (hidden when embedded inside Bulk Studio Erase/Replace tab) */}
    {!embeddedEraseMode && (
    <header className={`sticky top-0 z-40 border-b transition-colors ${isLight ? 'border-[#C9A468]/30 bg-[#5E4F45]' : 'border-white/10 bg-[#08080a]/95'
      }`}>
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-2 sm:px-6">
        <div className="flex shrink-0 items-center gap-2.5">
          <a href="/" className={`flex shrink-0 items-center gap-2 text-xs font-semibold tracking-[0.18em] whitespace-nowrap ${isLight ? 'text-[#f5f0e7]' : 'text-white'}`}>
            <img src="/pixeljadu-logo.png" alt="PixelJadu" className="h-6 w-auto object-contain rounded-sm" />
            PixelJadu
          </a>
          <span className={`hidden xl:inline-block rounded-full px-2 py-0.5 text-[9px] font-semibold uppercase tracking-widest ${isLight ? 'bg-[#263B32] text-[#E7CFA4] border border-[#C9A468]/30' : 'bg-white/5 text-white/50'
            }`}>
            STUDIO
          </span>
        </div>

        <div className="flex min-w-0 items-center gap-1.5 text-[11px] overflow-x-auto no-scrollbar lg:flex-nowrap justify-end">
          {/* Mobile & Desktop PWA Install Button (Android + iOS) */}
          <InstallAppButton compact />
          {/* User Cursor Mode Toggle (Bird / Normal) */}
          <button
            type="button"
            onClick={() => {
              try {
                const isNorm = localStorage.getItem('pixeljadu_user_cursor_mode') === 'normal';
                localStorage.setItem('pixeljadu_user_cursor_mode', isNorm ? 'bird' : 'normal');
                window.dispatchEvent(new Event('pixeljadu-cursor-toggle'));
                setUserCursorMode(isNorm ? 'bird' : 'normal');
              } catch { }
            }}
            className={`shrink-0 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${isLight ? 'border-[#C9A468]/40 bg-[#4e4139] text-white hover:bg-[#3f342d]' : 'border-white/15 bg-white/5 text-white/85 hover:bg-white/15'}`}
            title="Switch between Bird Cursor and Normal Cursor"
          >
            {userCursorMode === 'normal' ? 'Cursor' : 'Bird'}
          </button>

          {/* Theme Toggle */}
          <div className="shrink-0">
            <ThemeToggle theme={theme} toggleTheme={toggleTheme} />
          </div>

          {/* Photoshoot Quota Counter Pill */}
          {user && (() => {
            const totalQuota = user.photoshoots || user.maxModels || 20;
            const doneCount = typeof user.photoshootsDone === 'number' ? user.photoshootsDone : Math.floor((user.modelsGenerated || 0) / 5);
            const leftCount = Math.max(0, totalQuota - doneCount);
            return (
              <span
                className={`hidden md:inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full border px-2.5 h-7 text-[11px] font-semibold ${isLight ? 'border-[#C9A468]/35 bg-[#4e4139] text-[#f5f0e7]' : 'border-white/10 bg-white/5 text-slate-200'
                  }`}
                title={`Photoshoots: ${doneCount}/${totalQuota} used (${leftCount} left)`}
              >
                <Camera className="w-3 h-3 text-[#e5373f]" />
                <span>
                  {doneCount}/{totalQuota} ({leftCount})
                </span>
              </span>
            );
          })()}

          {/* Top Right Credit Status Pill — Visible Across ALL Tabs */}
          <a
            href="/pricing"
            className="flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-500 hover:border-amber-400 hover:bg-amber-500/20 transition-colors shadow-sm"
            title={user?.tier === 'ultra' ? 'Ultra Active Plan' : 'Click to view pricing & upgrade credits'}
          >
            <span>{user ? `${user.credits} cr` : '...'}</span>
            {user?.tier && (
              <span className={`text-[9px] font-bold uppercase px-1.5 py-0.2 rounded-full ${user.tier === 'ultra' || user.tier === 'enterprise'
                ? 'bg-amber-400/25 text-amber-200'
                : user.tier === 'pro'
                  ? 'bg-sky-500/25 text-sky-300'
                  : 'bg-[#B1A38E] text-[#1A1408] font-bold border border-[#1A1408]/15'
                }`}>
                {user.tier}
              </span>
            )}
            {user?.tier !== 'ultra' && (
              <span className="text-[9px] font-semibold uppercase text-[#facc15] bg-black/40 px-1.5 py-0.5 rounded-full">
                + Upgrade
              </span>
            )}
          </a>

          {/* User Profile Button */}
          {user && (
            <button
              type="button"
              onClick={() => setShowProfileModal(true)}
              className={`flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full border px-2 py-1 text-[11px] font-semibold transition-colors ${isLight
                ? 'border-[#C9A468]/35 bg-[#4e4139] text-[#f5f0e7] hover:bg-[#3f342d] hover:border-[#C9A468] shadow-sm'
                : 'border-white/15 bg-white/5 text-white hover:bg-white/10 hover:border-white/30'
                }`}
              title={`${user.name || 'Profile'} — View & Edit Profile`}
            >
              {user.avatar ? (
                <img src={user.avatar} alt="Profile" className="h-5 w-5 rounded-full object-cover ring-1 ring-[#e5373f]" />
              ) : (
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#e5373f] text-[10px] font-bold text-white">
                  {user.name ? user.name[0].toUpperCase() : <UserIcon className="h-3 w-3 text-white" />}
                </span>
              )}
              <span className="hidden xl:inline-block max-w-[92px] truncate pr-0.5">{user.name || 'Profile'}</span>
            </button>
          )}

          {user ? (
            <button
              type="button"
              onClick={() => {
                setToken('');
                try { localStorage.removeItem('cached_current_user'); } catch { }
                window.location.replace('/login');
              }}
              className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider transition-colors duration-200 shadow-sm ${isLight
                ? 'border-red-300/40 bg-red-950/40 text-red-200 hover:border-red-400 hover:bg-red-900/60 hover:text-white'
                : 'border-red-500/30 bg-red-500/10 text-red-400 hover:border-red-500/60 hover:bg-red-500/20 hover:text-red-300'
                }`}
              title="Sign out of your account"
            >
              <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <polyline points="16 17 21 12 16 7" />
                <line x1="21" y1="12" x2="9" y2="12" />
              </svg>
              <span>Sign out</span>
            </button>
          ) : (
            <a
              href="/login?next=%2Fdesign"
              className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full bg-[#C9A468] px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-[#1A1408] shadow-sm transition hover:brightness-105"
            >
              Sign in
            </a>
          )}
        </div>
      </div>

      {/* Studio Sub-Navigation Tabs */}
      <div className={`border-t border-b transition-colors ${isLight ? 'border-[#C9A468]/30 bg-[#263B32]' : 'border-white/[0.08] bg-black/40'}`}>
        <div className="mx-auto flex max-w-7xl px-4 sm:px-6 py-1.5 gap-1.5 overflow-x-auto no-scrollbar">
          {visibleStudioTabs.map((v) => (
            <button
              key={v.id}
              type="button"
              onClick={() => {
                setPageView(v.id as typeof pageView);
                if (v.id === 'custom-requests') {
                  void loadCustomRequests();
                  void loadDeliveriesUnread();
                  api.me().then((res) => { if (res.user) setUser(res.user); }).catch(() => { });
                } else if (v.id === 'deliveries') {
                  void loadCustomRequests();
                  void loadDeliveriesUnread();
                  void api.markUserDeliveriesRead().catch(() => { });
                  setDeliveriesUnreadCount(0);
                  api.me().then((res) => { if (res.user) setUser(res.user); }).catch(() => { });
                }
              }}
              className={`rounded-lg border px-3.5 py-2 text-xs font-medium tracking-normal transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${pageView === v.id
                ? isLight
                  ? 'border-[#C9A468] bg-[#1E3028] text-[#f5f0e7] shadow-sm'
                  : 'border-[#C9A468] bg-white/10 text-white shadow-sm'
                : isLight
                  ? 'border-[#C9A468]/20 bg-transparent text-[#D5CFC4] hover:border-[#C9A468]/50 hover:bg-[#1E3028]/60 hover:text-[#f5f0e7]'
                  : 'border-white/10 bg-transparent text-white/60 hover:border-white/25 hover:bg-white/5 hover:text-white'
                }`}
            >
              <span>{v.label}</span>
            </button>
          ))}
          <a
            href={(import.meta.env.VITE_EDITING_SITE_URL as string) || '/bulk-studio'}
            target="_blank"
            rel="noopener noreferrer"
            className={`ml-auto rounded-lg border px-3.5 py-2 text-xs font-semibold tracking-normal transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${isLight
              ? 'border-[#C9A468]/60 bg-[#1E3028] text-[#f5f0e7] hover:bg-[#17261f]'
              : 'border-[#C9A468]/50 bg-[#C9A468]/15 text-[#f5f0e7] hover:bg-[#C9A468]/25'
              }`}
            title="Open separate Bulk Editing Studio (ZIP upload & bulk background replace) in a new tab"
          >
            <span>Bulk Studio ↗</span>
          </a>
        </div>
      </div>
    </header>
    )}

    {/* Warning banner if credits locked by admin */}
    {user?.creditsLocked && (
      <div className="border-b border-rose-500/40 bg-rose-500/15 py-3">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-5 text-xs text-rose-300 sm:px-8 font-medium">
          <Lock className="h-4 w-4" />
          <span>
            <strong>Account Credits Locked by Admin:</strong> Your ability to generate new renders or submit custom orders has been restricted. Please contact support.
          </span>
        </div>
      </div>
    )}

    {/* Warning banner if API key missing */}
    {settings && !settings.ready && (
      <div className="border-b border-[#ff6b6b]/30 bg-[#ff6b6b]/10">
        <div className="mx-auto max-w-6xl px-5 py-2.5 text-xs text-[#ff9aa0] sm:px-8">
          Rendering engine is initializing. If generation is not ready, please contact support.
        </div>
      </div>
    )}

    {/* Quota Update Centered Popup Notification */}
    {userNotifications.length > 0 && (
      <div className="fixed inset-0 z-[170] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
        <div className="w-full max-w-md rounded-3xl border border-emerald-500/40 bg-[#101216] p-6 text-white shadow-2xl space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-emerald-500/20 text-emerald-400">
                <Bell className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-emerald-400">
                  {userNotifications[0].title}
                </h3>
                <p className="text-[11px] text-white/50">Studio Quota Notification</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                const ids = userNotifications.map((x) => x.id);
                setUserNotifications([]);
                void api.markNotificationsSeen(ids);
              }}
              className="text-white/50 hover:text-white text-xl leading-none cursor-pointer px-1"
              title="Close"
            >
              ×
            </button>
          </div>

          <div className="space-y-2.5 max-h-60 overflow-y-auto">
            {userNotifications.map((n) => (
              <div key={n.id} className="rounded-2xl border border-white/10 bg-white/5 p-3.5 space-y-2">
                <p className="text-xs leading-relaxed text-white/90">{n.message}</p>
                {(typeof n.photoshootsLeft === 'number' || typeof n.videosLeft === 'number') && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {typeof n.photoshootsLeft === 'number' && (
                      <span className="rounded-full bg-emerald-500/20 border border-emerald-500/40 px-3 py-1 text-[11px] font-bold text-emerald-300">
                        📸 {n.photoshootsLeft} Photoshoots Left
                      </span>
                    )}
                    {typeof n.videosLeft === 'number' && (
                      <span className="rounded-full bg-sky-500/20 border border-sky-500/40 px-3 py-1 text-[11px] font-bold text-sky-300">
                        🎬 {n.videosLeft} Videos Left
                      </span>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              const ids = userNotifications.map((x) => x.id);
              setUserNotifications([]);
              void api.markNotificationsSeen(ids);
            }}
            className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-500 py-2.5 text-xs font-bold text-white transition cursor-pointer shadow-lg"
          >
            Got It
          </button>
        </div>
      </div>
    )}

    {/* Photoshoot Quota Offer Notification */}
    {user?.photoshootOffer && user.photoshootOffer.status === 'pending' && (
      <div className="border-b border-amber-500/40 bg-amber-500/15 py-3.5">
        <div className="mx-auto max-w-6xl px-5 sm:px-8 space-y-2">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2.5">
              <Camera className="w-5 h-5 text-amber-400 shrink-0" />
              <div>
                <p className="font-bold text-amber-400 text-sm">
                  Photoshoot Quota Offer from Studio Director
                </p>
                <p className="opacity-90 text-[11px] mt-0.5">
                  The studio administrator has proposed updating your photoshoot quota from <strong>{user.photoshootOffer.oldQuota}</strong> to <strong>{user.photoshootOffer.newQuota} photoshoots</strong>.
                  {user.photoshootOffer.note && <span className="block mt-0.5 italic opacity-80">Note: "{user.photoshootOffer.note}"</span>}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={photoshootResponding}
                onClick={() => handlePhotoshootResponse('agree')}
                className="px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold transition shadow cursor-pointer text-xs"
              >
                Agree &amp; Apply
              </button>
              <button
                type="button"
                disabled={photoshootResponding}
                onClick={() => setShowPhotoshootQueryBox(!showPhotoshootQueryBox)}
                className="px-3 py-1.5 rounded-xl border border-white/20 hover:bg-white/10 text-white font-semibold transition cursor-pointer text-xs"
              >
                {showPhotoshootQueryBox ? 'Cancel' : 'Ask Query'}
              </button>
            </div>
          </div>

          {showPhotoshootQueryBox && (
            <div className="rounded-2xl border border-white/10 bg-black/60 p-3.5 space-y-2 mt-2">
              <label className="text-xs font-semibold text-slate-300">
                Have a question or request regarding this photoshoot quota increment?
              </label>
              <textarea
                value={photoshootQueryText}
                onChange={(e) => setPhotoshootQueryText(e.target.value)}
                placeholder="Type your question or proposal for the admin..."
                rows={2}
                className="w-full rounded-xl border border-white/10 bg-black/40 p-2.5 text-xs text-white placeholder:text-white/40 focus:outline-none"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={photoshootResponding}
                  onClick={() => handlePhotoshootResponse('query')}
                  className="px-4 py-1.5 rounded-xl bg-[#e5373f] hover:bg-[#d42d35] text-white text-xs font-bold transition cursor-pointer"
                >
                  Submit Query to Admin
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    )}

    {/* ============= COLOR SWAP & PALETTE STUDIO ============= */}
    {pageView === 'color-swap' && (
      <Suspense fallback={<div className="p-8 text-center text-sm opacity-60">Loading studio…</div>}>
        <ColorSwapStudio
          userGenerations={userGenerations}
          isLight={isLight}
          onSaveToMySets={async (dataUrl, folder, title) => {
            try {
              const saved = await api.saveUserGeneration({
                url: dataUrl,
                highResUrl: dataUrl,
                folder,
                isEdited: true,
                isNewSnapshot: true,
                title: title || `Color Variant (${folder})`,
              });
              if (saved) {
                const confirmed = normalizeGen({ ...saved, folder: saved.folder || folder, isEdited: true });
                setUserGenerations((prev) => {
                  const nextList = [confirmed, ...prev.filter((g) => g.id !== confirmed.id)];
                  cacheUserGenerations(nextList);
                  return nextList;
                });
              }
              loadUserGenerations();
            } catch (err: any) {
              setError('Failed to save color variant: ' + (err?.message || err));
            }
          }}
          onRefreshGenerations={loadUserGenerations}
          setError={(msg) => setError(msg || '')}
        />
      </Suspense>
    )}

    {/* ============= MY SETS VIEW (kept mounted once visited so tab switches never cancel/hide active uploads) ============= */}
    {visitedMySets && (
      <div className={pageView === 'my-sets' ? '' : 'hidden'}>
        <MySetsPanel
        uploadSets={uploadSets}
        loadingSets={loadingSets}
        generations={userGenerations}
        loadingGenerations={loadingGenerations}
        uploads={uploads}
        featureControls={(user as any)?.featureControls || (settings as any)?.featureControls}
        onDeleteUpload={async (id, permanent = false) => {
          setUploads((prev) => prev.filter((u) => u.id !== id));
          try {
            if (typeof (api as any).deleteUserUpload === 'function') {
              await (api as any).deleteUserUpload(id, permanent);
            } else {
              await api.deleteUpload(id);
            }
          } catch (e: any) {
            void loadUploads();
            setError(e?.message || 'Could not delete upload');
          }
        }}
        onBatchDeleteUploads={async (ids, permanent = false) => {
          const idSet = new Set(ids);
          setUploads((prev) => prev.filter((u) => !idSet.has(u.id)));
          try {
            const BATCH_SIZE = 15;
            for (let i = 0; i < ids.length; i += BATCH_SIZE) {
              const chunk = ids.slice(i, i + BATCH_SIZE);
              if (typeof (api as any).batchDeleteUserUploads === 'function') {
                await (api as any).batchDeleteUserUploads(chunk, permanent);
              } else {
                await Promise.allSettled(chunk.map((id) => api.deleteUpload(id)));
              }
            }
          } catch (e: any) {
            void loadUploads();
            setError(e?.message || 'Could not delete selected uploads');
          }
        }}
        onSendUploadToStudio={(item) => {
          const resolved = resolveImageUrl(item.url);
          if (!resolved) return;
          setMode('removelogo');
          setResultsByMode((p) => ({ ...p, removelogo: resolved }));
          setCleanResultBackup(resolved);
          setActiveRenderOption('b');
          setShowHdLogoOverlay(true);
          setIsEraseMode(false);
          setEraseBox(null);
          setEraseBoxes([]);
          setRubStrokes([]);
          setEraseUndoStack([]);
          setEraseRedoStack([]);
          setEraseCanvasZoom(1.0);
          setLogoCutStrokes([]);
          autoDetectContrastColor(resolved);
          setPageView('studio');
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        onMoveUploadToReady={async (item) => {
          const resolved = resolveImageUrl(item.url);
          if (!resolved) return;
          const newId = crypto.randomUUID();
          const saved = await api.saveUserGeneration({
            id: newId,
            type: 'image',
            url: resolved,
            folder: 'ready',
            isManualUpload: true,
            isNewSnapshot: true,
            title: item.name || 'Uploaded Image',
            prompt: item.name || 'Uploaded Asset',
          });
          if (saved) {
            setUserGenerations((prev) => [normalizeGen({ ...saved, folder: 'ready' }), ...prev.filter((g) => g.id !== saved.id)]);
          }
          void loadUserGenerations();
        }}
        setError={setError}
        onUseSet={handleUseSet}
        onDeleteSet={(id) => setUploadSets((prev) => prev.filter((s) => s.id !== id))}
        onReorderSets={(ordered) => setUploadSets(ordered)}
        refreshSets={loadUploadSets}
        refreshGenerations={loadUserGenerations}
        onAddGenerations={(newItems) => {
          setUserGenerations((prev) => {
            const newIds = new Set(newItems.map((n) => n.id));
            const next = [...newItems, ...prev.filter((p) => !newIds.has(p.id))];
            cacheUserGenerations(next);
            return next;
          });
        }}
        onDeleteGeneration={(id) => setUserGenerations((prev) => {
          const next = prev.filter((g) => g.id !== id);
          cacheUserGenerations(next);
          return next;
        })}
        onMoveFolder={async (id, folder) => {
          const now = Date.now();
          const snapshot = userGenerations;
          setUserGenerations((prev) => {
            const next = prev.map((g) => (g.id === id ? { ...g, folder, folderMovedAt: now, updatedAt: now } : g));
            cacheUserGenerations(next);
            return next;
          });
          try {
            const res = await api.updateUserGeneration(id, { folder, folderMovedAt: now, updatedAt: now } as any);
            if (res?.item) {
              const confirmed = normalizeGen({
                ...res.item,
                folder: res.item.folder || folder,
                folderMovedAt: res.item.folderMovedAt || now,
                updatedAt: res.item.updatedAt || now,
              });
              setUserGenerations((prev) => {
                const next = prev.map((g) => (g.id === id ? { ...g, ...confirmed } : g));
                cacheUserGenerations(next);
                return next;
              });
            }
          } catch (err: any) {
            if (snapshot) {
              setUserGenerations(snapshot);
              cacheUserGenerations(snapshot);
            }
            console.warn('[moveGenFolder] Failed:', err?.message);
            setError(err?.message || 'Failed to move image folder');
            throw err;
          }
        }}
        onBatchMoveFolder={async (ids, folder) => {
          const baseNow = Date.now();
          const idTimes = new Map<string, number>();
          ids.forEach((id, idx) => {
            idTimes.set(id, baseNow + (ids.length - idx) * 10);
          });
          const snapshot = userGenerations;
          setUserGenerations((prev) => {
            const next = prev.map((g) => (idTimes.has(g.id) ? { ...g, folder, folderMovedAt: idTimes.get(g.id), updatedAt: baseNow } : g));
            cacheUserGenerations(next);
            return next;
          });
          try {
            await api.batchUpdateGenerationsFolder(ids, folder);
            return { failedIds: [] };
          } catch (err: any) {
            console.warn('[batchMoveFolder] API fallback:', err?.message);
            const results = await Promise.allSettled(
              ids.map((id) => api.updateUserGeneration(id, { folder, folderMovedAt: idTimes.get(id) || baseNow, updatedAt: baseNow } as any))
            );
            const failedIds = ids.filter((_, idx) => results[idx]?.status === 'rejected');
            if (failedIds.length > 0 && snapshot) {
              const failedSet = new Set(failedIds);
              const snapshotMap = new Map(snapshot.map((g) => [g.id, g]));
              setUserGenerations((prev) => {
                const next = prev.map((g) => (failedSet.has(g.id) ? (snapshotMap.get(g.id) ?? g) : g));
                cacheUserGenerations(next);
                return next;
              });
            }
            if (failedIds.length === ids.length) {
              setError(err?.message || 'Could not move selected items');
              throw err;
            }
            return { failedIds };
          }
        }}
        onZoomCrop={(url, title) => {
          setZoomCropImage(url);
          setZoomCropTitle(title);
          setShowZoomCropModal(true);
        }}
        onAddLogo={(gen) => {
          const targetUrl = getBestGenUrl(gen);
          if (!targetUrl) return;
          setResult(targetUrl);
          setCleanResultBackup(targetUrl);
          setActiveRenderOption('b');
          setShowHdLogoOverlay(true);
          setShowPantLogo(true);
          setIsEraseMode(false);
          setEraseBox(null);
          setEraseBoxes([]);
          setRubStrokes([]);
          setEraseUndoStack([]);
          setEraseRedoStack([]);
          setEraseCanvasZoom(1.0);
          setLogoCutStrokes([]);
          setHdLogoScale((prev) => (prev && prev >= 6 ? prev : 48));
          setPantLogoScale((prev) => (prev && prev >= 6 ? prev : 36));
          autoDetectContrastColor(targetUrl);
          currentEditGenIdRef.current = gen.id;
          setIsOptionBDirty(true);
          setPageView('studio');
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        onEditLogo={(gen) => {
          const targetUrl = getBestGenUrl(gen);
          if (!targetUrl) return;
          setMode('removelogo');
          setResultsByMode((p) => ({ ...p, removelogo: targetUrl }));
          setCleanResultBackup(targetUrl);
          setIsEraseMode(true);
          setEraseBox(null);
          setEraseBoxes([]);
          setRubStrokes([]);
          setEraseUndoStack([]);
          setEraseRedoStack([]);
          setEraseCanvasZoom(1.0);
          setLogoCutStrokes([]);
          setActiveRenderOption('a');
          setShowHdLogoOverlay(false);
          setShowPantLogo(false);
          setIsOptionBDirty(false);
          currentEditGenIdRef.current = gen.id;
          setPageView('studio');
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        onBatchAddLogo={handleBatchAddLogo}
        onUploadProgressChange={setMySetsGlobalUpload}
        onRenameGeneration={handleRenameGeneration}
        onBatchRenameGenerations={handleBatchRenameGenerations}
        onReorderGenerations={(orderedIds) => {
          const orderMap = new Map<string, number>();
          orderedIds.forEach((id, idx) => orderMap.set(id, idx));
          setUserGenerations((prev) => {
            const next = prev.map((g) => (orderMap.has(g.id) ? { ...g, sortOrder: orderMap.get(g.id)! } : g));
            cacheUserGenerations(next);
            return next;
          });
        }}
        onSendToDescription={handleSendToDescription}
        isBatchBranding={isBatchBranding}
        batchBrandProgress={batchBrandProgress}
        isLight={isLight}
      />
      </div>
    )}

    {/* ============= CUSTOM REQUESTS & DELIVERIES VIEW ============= */}
    {(pageView === 'custom-requests' || pageView === 'deliveries') && (
      <CustomRequestsPanel
        requests={customRequests}
        loading={loadingRequests}
        initialTab={pageView === 'deliveries' ? 'receive' : 'send'}
        onRefresh={() => {
          void loadCustomRequests();
          void loadDeliveriesUnread();
          api.me().then((res) => { if (res.user) setUser(res.user); }).catch(() => { });
        }}
        creditsLocked={isLocked}
        customRequestsLocked={
          !(user?.tier === 'ultra' || user?.features?.customRequests === true)
        }
        isLight={isLight}
        onUnreadCleared={() => setDeliveriesUnreadCount(0)}
        onUseAsset={(url, role) => {
          if (role === 'model') {
            setModel({ url, name: 'Received Model Asset' });
          } else {
            setCloth({ url, name: 'Received Garment Asset' });
          }
          setPageView('studio');
        }}
      />
    )}

    {/* ============= AI DESCRIPTION STUDIO VIEW ============= */}
    {pageView === 'description' && (
      <Suspense fallback={<div className="p-8 text-center text-sm opacity-60">Loading studio…</div>}>
        <DescriptionStudio
          user={user}
          isLight={isLight}
          userGenerations={userGenerations}
          preselectedImages={descriptionPreselectedImages}
          onClearPreselected={() => setDescriptionPreselectedImages([])}
        />
      </Suspense>
    )}

    {/* ============= VIDEO VIEW ============= */}
    {pageView === 'video' && (
      <VideoStudioPanel
        user={user}
        setUser={setUser}
        isLight={isLight}
        isGlobalBusy={isGlobalBusy}
        setIsGlobalBusy={setVideoBusy}
        onGenerationSaved={(gen) => setUserGenerations((prev) => [gen, ...prev.filter((g) => g.id !== gen.id)])}
      />
    )}

    {/* ============= SPLIT COMPARE VIEW ============= */}
    {pageView === 'compare' && (
      <CompareStudio
        cloth={cloth}
        selectedClothes={selectedClothes}
        classifiedGarments={classifiedGarments}
        previousGarments={previousGarmentsList}
        userGenerations={userGenerations}
        fivePoseItems={fivePoseItems}
        isLight={isLight}
        onClose={() => setPageView('studio')}
        onSetCloth={setCloth}
      />
    )}

    {/* ============= STUDIO VIEW ============= */}
    {pageView === 'studio' && (
      <div className="mx-auto grid grid-cols-1 max-w-6xl gap-6 sm:gap-8 px-3.5 py-6 sm:px-8 sm:py-8 lg:grid-cols-[minmax(0,1fr)_400px]">
        {/* Main Controls Form */}
        <section className="space-y-6 min-w-0">
          <div>
            <h1 className={`text-2xl font-bold tracking-tight ${isLight ? 'text-slate-900' : 'text-white'}`}>
              {embeddedEraseMode ? 'Erase & Replace Logo Studio' : 'Virtual Try-On Studio'}
            </h1>
            <p className={`mt-1 text-xs ${isLight ? 'text-slate-800' : 'text-white/50'}`}>
              {embeddedEraseMode
                ? 'Erase unwanted logos, apply HD vector logos & text, and save lossless PNGs directly to Bulk My Sets.'
                : 'Fit your garments onto studio models or swap outfits seamlessly.'}
            </p>
          </div>

          {/* Mode Selector (hidden when embedded inside Bulk Studio Erase / Replace tab) */}
          {!embeddedEraseMode && (
          <div className="flex flex-wrap gap-2">
            {MODES.map((m) => {
              const active = mode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setMode(m.id)}
                  className={`rounded-full px-4 py-2 text-xs font-semibold uppercase tracking-[0.12em] transition-all ${active
                    ? isLight
                      ? 'bg-[#78a48b] text-slate-900 font-bold shadow-md ring-1 ring-[#6b997e]'
                      : 'bg-white text-gray-900 shadow-md ring-1 ring-white'
                    : isLight
                      ? 'border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 hover:border-gray-300'
                      : 'border border-white/10 bg-white/[0.03] text-white/60 hover:border-white/30 hover:text-white'
                    }`}
                >
                  {m.label}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setPageView('compare')}
              className={`rounded-full px-4 py-2 text-xs font-semibold uppercase tracking-[0.12em] transition-all flex items-center gap-1.5 cursor-pointer ${isLight
                ? 'border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 hover:border-gray-300'
                : 'border border-white/10 bg-white/[0.03] text-white/60 hover:border-white/30 hover:text-white'
                }`}
              title="Open Split Compare Studio (Dual synchronized comparison)"
            >
              <Columns className="w-3.5 h-3.5" />
              <span>Split Compare</span>
            </button>
          </div>
          )}

          {/* Resolution / Quality & 5-Pose Mode Pickers (hidden when embedded inside Bulk Studio Erase / Replace tab) */}
          {!embeddedEraseMode && (
          <div className={`rounded-2xl border p-4 flex flex-wrap items-center justify-between gap-4 ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-white/10 bg-white/[0.02]'
            }`}>
            <div>
              <span className={`text-[10px] font-bold uppercase tracking-wider block mb-1 ${isLight ? 'text-slate-900' : 'text-white/40'}`}>
                Render Quality
              </span>
              <div className={`inline-flex rounded-full border p-1 ${isLight ? 'border-gray-200 bg-gray-100' : 'border-white/15 bg-black/40'}`}>
                <button
                  type="button"
                  onClick={() => setQuality('1k')}
                  className={`rounded-full px-3.5 py-1 text-xs font-semibold transition-colors ${quality === '1k'
                    ? isLight ? 'bg-white text-slate-900 font-bold shadow-sm' : 'bg-white text-gray-900'
                    : isLight ? 'text-slate-800 hover:text-slate-950 font-medium' : 'text-white/60 hover:text-white'
                    }`}
                >
                  1K Standard
                </button>
                {isUltraUser && (
                  <button
                    type="button"
                    onClick={() => {
                      if (quality === '1k') {
                        setShow2kConfirmModal(true);
                      }
                    }}
                    className={`rounded-full px-3.5 py-1 text-xs font-semibold transition-colors flex items-center gap-1.5 ${quality === '2k'
                      ? isLight ? 'bg-white text-slate-900 font-bold shadow-sm' : 'bg-white text-gray-900'
                      : isLight ? 'text-slate-800 hover:text-slate-950 font-medium' : 'text-white/60 hover:text-white'
                      }`}
                    title="Switch to 2K Ultra HD (3 Credits per generation)"
                  >
                    <span>2K Ultra HD</span>
                    <span className={`rounded-full px-1.5 py-0.2 text-[9px] font-bold border ${isLight ? 'bg-purple-100 text-purple-900 border-purple-300' : 'bg-purple-500/20 text-purple-400 border-purple-500/30'
                      }`}>
                      Ultra
                    </span>
                  </button>
                )}
              </div>
            </div>
          </div>
          )}

          {/* Official PixelJadu HD Vector Branding Engine Setup Card */}
          <div id="branding-engine-selector" className={`rounded-2xl border p-4 ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-emerald-500/20 bg-emerald-950/10'}`}>
            <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-emerald-500 flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>PixelJadu HD Logo Studio</span>
                </span>
                <span className={`rounded-full px-2 py-0.5 text-[9px] font-bold border ${activeRenderOption
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                    : 'border-amber-500/40 bg-amber-500/20 text-amber-300 font-black'
                  }`}>
                  {activeRenderOption === 'a' ? 'Option A Active' : activeRenderOption === 'b' ? 'Option B Active' : 'Select Option A or B'}
                </span>
              </div>
            </div>

            {/* 2 Mode Selector Cards: Option A vs Option B */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-3">
              <button
                type="button"
                onClick={() => {
                  setActiveRenderOption('a');
                  setShowHdLogoOverlay(false);
                  setShowPantLogo(false);
                  setShowBackLogo(false);
                  setShowExtraLogo(false);
                }}
                className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${activeRenderOption === 'a'
                    ? isLight
                      ? 'border-gray-900 bg-gray-50 ring-1 ring-gray-900 shadow-xs'
                      : 'border-emerald-500 bg-emerald-950/40 ring-1 ring-emerald-500/60 shadow-xs'
                    : isLight
                      ? 'border-gray-200 bg-white hover:bg-gray-50 text-gray-700'
                      : 'border-white/10 bg-white/[0.02] hover:bg-white/[0.05] text-white/70'
                  }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-bold flex items-center gap-1.5">
                    <Layers className="h-3.5 w-3.5 opacity-80" />
                    <span>Option A: Original Logo</span>
                  </span>
                  {activeRenderOption === 'a' && (
                    <span className="text-[9px] font-bold text-emerald-400 flex items-center gap-0.5"><Check className="h-3 w-3" /> Active</span>
                  )}
                </div>
                <p className={`text-[10px] leading-tight ${isLight ? 'text-gray-500' : 'text-white/50'}`}>
                  Keep authentic logo from reference photos. Natural fabric drape.
                </p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setActiveRenderOption('b');
                  setShowHdLogoOverlay(true);
                  setShowPantLogo(true);
                  setIsEraseMode(false);
                }}
                className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${activeRenderOption === 'b'
                    ? isLight
                      ? 'border-gray-900 bg-gray-50 ring-1 ring-gray-900 shadow-xs'
                      : 'border-emerald-500 bg-emerald-950/40 ring-1 ring-emerald-500/60 shadow-xs'
                    : isLight
                      ? 'border-gray-200 bg-white hover:bg-gray-50 text-gray-700'
                      : 'border-white/10 bg-white/[0.02] hover:bg-white/[0.05] text-white/70'
                  }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-bold flex items-center gap-1.5">
                    <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Option B: HD Vector Replace</span>
                  </span>
                  {activeRenderOption === 'b' && (
                    <span className="text-[9px] font-bold text-emerald-400 flex items-center gap-0.5"><Check className="h-3 w-3" /> Active</span>
                  )}
                </div>
                <p className={`text-[10px] leading-tight ${isLight ? 'text-gray-500' : 'text-white/50'}`}>
                  Crisp HD vector branding for chest, lower, back, or extra slots.
                </p>
              </button>
            </div>

            {(isAnyLogoActive || activeRenderOption === 'b') && (
              <div className="space-y-3.5 pt-1">
                {/* BASIC CONTROLS (Default Open) */}
                {/* Placement Presets */}
                <div>
                  <span className={`text-[10px] font-bold uppercase tracking-wider block mb-1.5 ${isLight ? 'text-slate-600' : 'text-white/40'}`}>
                    Placement Presets
                  </span>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {[
                      {
                        label: 'Both (Chest + Lower)',
                        active: showHdLogoOverlay && showPantLogo && !showBackLogo && !showExtraLogo,
                        onClick: () => {
                          setShowHdLogoOverlay(true);
                          setShowPantLogo(true);
                          setShowBackLogo(false);
                          setShowExtraLogo(false);
                          setActiveLogoTarget('chest');
                          updateChestX(43.5); updateChestY(20.5); updateChestScale(48);
                          updatePantX(63); updatePantY(61); updatePantScale(36);
                        },
                      },
                      {
                        label: 'Only Chest',
                        active: showHdLogoOverlay && !showPantLogo && !showBackLogo && !showExtraLogo,
                        onClick: () => {
                          setShowHdLogoOverlay(true);
                          setShowPantLogo(false);
                          setShowBackLogo(false);
                          setShowExtraLogo(false);
                          setActiveLogoTarget('chest');
                        },
                      },
                      {
                        label: 'Only Lower',
                        active: !showHdLogoOverlay && showPantLogo && !showBackLogo && !showExtraLogo,
                        onClick: () => {
                          setShowHdLogoOverlay(false);
                          setShowPantLogo(true);
                          setShowBackLogo(false);
                          setShowExtraLogo(false);
                          setActiveLogoTarget('pant');
                        },
                      },
                      {
                        label: 'Only Back',
                        active: !showHdLogoOverlay && !showPantLogo && showBackLogo && !showExtraLogo,
                        onClick: () => {
                          setShowHdLogoOverlay(false);
                          setShowPantLogo(false);
                          setShowBackLogo(true);
                          setShowExtraLogo(false);
                          setActiveLogoTarget('back');
                        },
                      },
                      {
                        label: 'Chest & Back',
                        active: showHdLogoOverlay && !showPantLogo && showBackLogo && !showExtraLogo,
                        onClick: () => {
                          setShowHdLogoOverlay(true);
                          setShowPantLogo(false);
                          setShowBackLogo(true);
                          setShowExtraLogo(false);
                          setActiveLogoTarget('chest');
                        },
                      },
                      {
                        label: 'Full Kit',
                        active: showHdLogoOverlay && showPantLogo && showBackLogo,
                        onClick: () => {
                          setShowHdLogoOverlay(true);
                          setShowPantLogo(true);
                          setShowBackLogo(true);
                          setShowExtraLogo(false);
                          setActiveLogoTarget('chest');
                        },
                      },
                      {
                        label: showExtraLogo ? 'Extra: ON' : 'Extra Logo',
                        active: showExtraLogo,
                        onClick: () => {
                          toggleTarget('extra');
                          setActiveLogoTarget('extra');
                        },
                      },
                      {
                        label: 'All Off',
                        active: !isAnyLogoActive,
                        onClick: () => {
                          setShowHdLogoOverlay(false);
                          setShowPantLogo(false);
                          setShowBackLogo(false);
                          setShowExtraLogo(false);
                        },
                      },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={preset.onClick}
                        className={`px-2.5 py-1 rounded-lg text-[10px] font-semibold transition-colors cursor-pointer ${preset.active
                            ? isLight ? 'bg-gray-900 text-white font-bold' : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/50 font-bold'
                            : isLight ? 'bg-gray-100 text-gray-700 hover:bg-gray-200' : 'bg-white/5 text-white/70 hover:bg-white/10'
                          }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Slot Selector Tabs: Chest | Lower | Back | Extra */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-[10px] font-bold uppercase tracking-wider ${isLight ? 'text-slate-800' : 'text-white/60'}`}>
                      Logo Slot
                    </span>
                    <button
                      type="button"
                      onClick={resetActiveSlot}
                      className={`inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-md border cursor-pointer transition ${isLight ? 'border-gray-300 text-gray-700 hover:bg-gray-100' : 'border-white/15 text-white/70 hover:bg-white/10 hover:text-white'}`}
                      title={`Reset ${activeLogoTarget} slot position, size, rotation, and tilt`}
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Reset Slot</span>
                    </button>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                    {([
                      { id: 'chest' as LogoTarget, label: 'Chest', enabled: showHdLogoOverlay, style: chestLogoStyle },
                      { id: 'pant' as LogoTarget, label: 'Lower', enabled: showPantLogo, style: pantLogoStyle },
                      { id: 'back' as LogoTarget, label: 'Back', enabled: showBackLogo, style: backLogoStyle },
                      { id: 'extra' as LogoTarget, label: 'Extra', enabled: showExtraLogo, style: extraLogoStyle },
                    ]).map((slot) => (
                      <button
                        key={slot.id}
                        type="button"
                        onClick={() => setActiveLogoTarget(slot.id)}
                        className={`p-2 rounded-xl border text-left transition-all cursor-pointer ${activeLogoTarget === slot.id
                            ? 'border-emerald-500 bg-emerald-500/10 ring-1 ring-emerald-500 font-bold'
                            : isLight ? 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50' : 'border-white/10 bg-white/5 text-white/70 hover:bg-white/10'
                          }`}
                      >
                        <div className="flex items-center justify-between text-[11px]">
                          <span>{slot.label}</span>
                          <span className={`text-[9px] font-bold px-1.5 py-0.2 rounded-full ${slot.enabled ? 'bg-emerald-500/20 text-emerald-400' : 'bg-white/5 opacity-50'}`}>
                            {slot.enabled ? 'ON' : 'OFF'}
                          </span>
                        </div>
                        <p className="text-[9px] opacity-60 font-mono mt-0.5 capitalize">{slot.style}</p>
                      </button>
                    ))}
                  </div>
                </div>

                {/* 1. Logo Style for Active Slot */}
                <div>
                  <div className="flex items-center justify-between mb-1.5 flex-wrap gap-2">
                    <span className={`text-[10px] font-bold uppercase tracking-wider ${isLight ? 'text-slate-800' : 'text-white/60'}`}>
                      Style ({activeLogoTarget.toUpperCase()})
                    </span>
                    <button
                      type="button"
                      onClick={() => toggleTarget(activeLogoTarget)}
                      className="text-[10px] font-semibold text-emerald-400 hover:underline cursor-pointer"
                    >
                      {isTargetEnabled(activeLogoTarget) ? 'Turn this slot OFF' : 'Turn this slot ON'}
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {([
                      { id: 'classic' as LogoStyle, label: 'Classic', title: 'Classic cheetah + curved wordmark' },
                      { id: 'modern' as LogoStyle, label: 'Speed-Slash', title: 'Modern speed-slash icon' },
                      { id: 'embroidered' as LogoStyle, label: 'Embroidered', title: '3D stitched embroidered emblem' },
                      { id: 'dualtone' as LogoStyle, label: 'Dual-Tone', title: 'Textured cheetah + separate text color' },
                      { id: 'sn-chrome' as LogoStyle, label: 'SN 3D Shine', title: 'Glossy metallic 3D SN badge (keeps shine on any color)' },
                      { id: 'sn' as LogoStyle, label: 'Monogram', title: 'Compact flat monogram emblem' },
                      ...(customLogoUrl ? [{ id: 'custom' as LogoStyle, label: customLogoName || 'Custom', title: 'Uploaded transparent HD logo' }] : []),
                    ]).map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => setActiveTargetStyle(st.id)}
                        className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all cursor-pointer ${getActiveTargetStyle() === st.id
                            ? 'bg-emerald-500 text-white shadow-xs'
                            : isLight ? 'bg-gray-100 text-gray-700 hover:bg-gray-200' : 'bg-white/5 text-white/70 hover:bg-white/10'
                          }`}
                        title={st.title}
                      >
                        {st.label}
                      </button>
                    ))}
                    <label
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border border-dashed cursor-pointer transition-all ${isLight ? 'border-emerald-600/50 text-emerald-700 hover:bg-emerald-50' : 'border-emerald-400/50 text-emerald-300 hover:bg-emerald-500/15'}`}
                      title="Upload any transparent PNG/WebP/SVG HD logo"
                    >
                      + Upload HD Logo
                      <input type="file" accept="image/png,image/webp,image/svg+xml" onChange={handleUploadCustomLogo} className="hidden" />
                    </label>
                    {customLogoUrl && (
                      <button
                        type="button"
                        onClick={() => {
                          setCustomLogoUrl(null);
                          try {
                            localStorage.removeItem('pixeljadu_custom_hd_logo');
                            localStorage.removeItem('pixeljadu_custom_hd_logo_name');
                          } catch { }
                          if (getActiveTargetStyle() === 'custom') setActiveTargetStyle('classic');
                        }}
                        className="px-2 py-1 rounded-lg text-[10px] font-semibold text-red-400 hover:bg-red-500/15 cursor-pointer"
                        title="Remove uploaded custom logo"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>

                {/* 2. Color + Validated Hex + Auto Match Fabric */}
                <div>
                  <div className="flex items-center justify-between mb-1.5 flex-wrap gap-2">
                    <div className="flex items-center gap-2">
                      <span className={`text-[10px] font-bold uppercase tracking-wider ${isLight ? 'text-slate-800' : 'text-white/60'}`}>
                        Color ({activeLogoTarget.toUpperCase()})
                      </span>
                      <button
                        type="button"
                        onClick={() => autoDetectContrastColor()}
                        className="px-2 py-0.5 rounded-full text-[9px] font-bold bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 flex items-center gap-1 cursor-pointer"
                        title="Detect contrasting color from underlying garment fabric"
                      >
                        <Sparkles className="h-2.5 w-2.5" />
                        <span>Auto Match Fabric</span>
                      </button>
                    </div>
                    <span className="text-[10px] font-mono text-emerald-400 font-bold">{getActiveTargetColor()}</span>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {BRAND_COLOR_PRESETS.map((p) => (
                        <button
                          key={p.hex}
                          type="button"
                          onClick={() => setActiveTargetColor(p.hex)}
                          title={`${p.name} (${p.hex})`}
                          className={`w-5 h-5 rounded-full border transition-all cursor-pointer ${getActiveTargetColor().toLowerCase() === p.hex.toLowerCase()
                              ? 'ring-2 ring-emerald-500 scale-110 border-white'
                              : 'border-white/30 opacity-80 hover:opacity-100 hover:scale-105'
                            }`}
                          style={{ backgroundColor: p.hex }}
                        />
                      ))}
                    </div>

                    <div className={`flex items-center gap-1.5 border rounded-full px-2.5 py-0.5 ${logoHexError ? 'border-red-500 bg-red-500/10' : isLight ? 'border-gray-300 bg-gray-50' : 'border-emerald-500/30 bg-black/40'}`}>
                      <input
                        type="color"
                        value={normalizeHexColor(getActiveTargetColor()) || '#ffffff'}
                        onChange={(e) => setActiveTargetColor(e.target.value)}
                        className="w-4 h-4 rounded-full cursor-pointer border-0 bg-transparent p-0"
                        title="Pick custom color"
                      />
                      <input
                        type="text"
                        value={logoHexDraft}
                        onChange={(e) => {
                          const v = e.target.value;
                          setLogoHexDraft(v);
                          const valid = normalizeHexColor(v);
                          if (valid) {
                            setLogoHexError(false);
                            setHdLogoColor(valid);
                            if (activeLogoTarget === 'chest') setChestLogoColor(valid);
                            else if (activeLogoTarget === 'pant') setPantLogoColor(valid);
                            else if (activeLogoTarget === 'back') setBackLogoColor(valid);
                            else setExtraLogoColor(valid);
                            setIsOptionBDirty(true);
                          } else {
                            setLogoHexError(true);
                          }
                        }}
                        onBlur={() => {
                          const valid = normalizeHexColor(logoHexDraft);
                          if (valid) {
                            setActiveTargetColor(valid);
                          } else {
                            setLogoHexDraft(normalizeHexColor(getActiveTargetColor()) || '#ffffff');
                            setLogoHexError(false);
                          }
                        }}
                        placeholder="#ffffff"
                        aria-invalid={logoHexError}
                        className={`w-16 bg-transparent text-[10px] font-mono outline-none ${isLight ? 'text-gray-800' : 'text-white'}`}
                        maxLength={7}
                      />
                    </div>
                    {logoHexError && (
                      <span className="text-[9px] text-red-400 font-semibold">Use #fff or #ffffff</span>
                    )}
                  </div>

                  {(getActiveTargetStyle() === 'dualtone' || getActiveTargetStyle() === 'sn-chrome') && (
                    <div className="mt-2.5 pt-2.5 border-t border-white/10 space-y-2">
                      {getActiveTargetStyle() === 'sn-chrome' && (
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[9px] font-bold uppercase tracking-wider opacity-65">3D Shine Presets:</span>
                          {SN_CHROME_PRESETS.map((pr) => (
                            <button
                              key={pr.label}
                              type="button"
                              onClick={() => {
                                setActiveTargetColor(pr.left);
                                updateDualtoneTextColor(pr.right);
                              }}
                              className="inline-flex items-center gap-1 rounded-full border border-white/20 bg-black/30 hover:bg-white/15 px-2 py-0.5 text-[9px] font-semibold cursor-pointer"
                            >
                              <span className="w-2.5 h-2.5 rounded-full border border-white/40" style={{ background: `linear-gradient(135deg, ${pr.left}, ${pr.right})` }} />
                              {pr.label}
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="flex items-center justify-between mb-1.5 flex-wrap gap-2">
                        <span className={`text-[10px] font-bold uppercase tracking-wider ${isLight ? 'text-slate-800' : 'text-white/70'}`}>
                          {getActiveTargetStyle() === 'sn-chrome' ? 'Second Tone / Shine (N)' : 'Text Color (SHIV-NARESH)'}
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              const sym = getActiveTargetColor();
                              setActiveTargetColor(dualtoneTextColor);
                              updateDualtoneTextColor(sym);
                            }}
                            className="px-2 py-0.5 rounded-full text-[9px] font-bold bg-white/10 hover:bg-white/20 text-white/85 cursor-pointer"
                            title="Swap colors"
                          >
                            {getActiveTargetStyle() === 'sn-chrome' ? 'Swap S / N' : 'Swap Symbol / Text'}
                          </button>
                          <span className="text-[10px] font-mono text-emerald-400 font-bold">{dualtoneTextColor}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        {BRAND_COLOR_PRESETS.map((p) => (
                          <button
                            key={`txt-${p.hex}`}
                            type="button"
                            onClick={() => updateDualtoneTextColor(p.hex)}
                            title={`Text: ${p.name} (${p.hex})`}
                            className={`w-5 h-5 rounded-full border transition-all cursor-pointer ${dualtoneTextColor.toLowerCase() === p.hex.toLowerCase()
                                ? 'ring-2 ring-emerald-500 scale-110 border-white'
                                : 'border-white/30 opacity-80 hover:opacity-100 hover:scale-105'
                              }`}
                            style={{ backgroundColor: p.hex }}
                          />
                        ))}
                        <input
                          type="color"
                          value={normalizeHexColor(dualtoneTextColor) || '#ffffff'}
                          onChange={(e) => updateDualtoneTextColor(e.target.value)}
                          className="w-5 h-5 rounded-full cursor-pointer border-0 bg-transparent p-0"
                          title="Pick custom text color"
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* 3. Position Presets + Nudge + Size + Rotation (Basic) */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <span className={`text-[10px] font-bold uppercase tracking-wider ${isLight ? 'text-slate-800' : 'text-white/60'}`}>
                      {activeLogoTarget.toUpperCase()} Position Presets
                    </span>
                    <span className="text-[9px] font-mono opacity-60">
                      X {getActiveX().toFixed(1)}% · Y {getActiveY().toFixed(1)}%
                    </span>
                  </div>

                  {activeLogoTarget === 'chest' && (
                    <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
                      <button type="button" onClick={() => { updateChestX(43.5); updateChestY(20.5); }} className="px-2 py-0.5 rounded border border-white/20 hover:bg-white/10 cursor-pointer">Left Chest</button>
                      <button type="button" onClick={() => { updateChestX(50.0); updateChestY(20.5); }} className="px-2 py-0.5 rounded border border-white/20 hover:bg-white/10 cursor-pointer">Center Chest</button>
                      <button type="button" onClick={() => { updateChestX(58.5); updateChestY(20.5); }} className="px-2 py-0.5 rounded border border-white/20 hover:bg-white/10 cursor-pointer">Right Chest</button>
                      <button type="button" onClick={() => updateChestY(17.0)} className="px-2 py-0.5 rounded border border-white/20 hover:bg-white/10 cursor-pointer">Collar High</button>
                    </div>
                  )}

                  {activeLogoTarget === 'pant' && (
                    <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
                      <button type="button" onClick={() => { updatePantX(63.0); updatePantY(61.0); }} className="px-2 py-0.5 rounded border border-white/20 hover:bg-white/10 cursor-pointer">Left Thigh</button>
                      <button type="button" onClick={() => { updatePantX(37.0); updatePantY(61.0); }} className="px-2 py-0.5 rounded border border-white/20 hover:bg-white/10 cursor-pointer">Right Thigh</button>
                      <button type="button" onClick={() => updatePantY(55.0)} className="px-2 py-0.5 rounded border border-white/20 hover:bg-white/10 cursor-pointer">High Thigh</button>
                      <button type="button" onClick={() => updatePantY(68.0)} className="px-2 py-0.5 rounded border border-white/20 hover:bg-white/10 cursor-pointer">Lower Thigh</button>
                    </div>
                  )}

                  {activeLogoTarget === 'back' && (
                    <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
                      <button type="button" onClick={() => { updateBackX(50.0); updateBackY(18.0); updateBackScale(60); }} className="px-2 py-0.5 rounded border border-white/20 hover:bg-white/10 cursor-pointer">Shoulders</button>
                      <button type="button" onClick={() => { updateBackX(50.0); updateBackY(26.0); updateBackScale(52); }} className="px-2 py-0.5 rounded border border-white/20 hover:bg-white/10 cursor-pointer">Center Back</button>
                      <button type="button" onClick={() => { updateBackX(50.0); updateBackY(38.0); updateBackScale(42); }} className="px-2 py-0.5 rounded border border-white/20 hover:bg-white/10 cursor-pointer">Lower Back</button>
                    </div>
                  )}

                  {activeLogoTarget === 'extra' && (
                    <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
                      <button type="button" onClick={() => { updateExtraX(18.0); updateExtraY(28.0); updateExtraScale(32); }} className="px-2 py-0.5 rounded border border-white/20 hover:bg-white/10 cursor-pointer">Left Sleeve</button>
                      <button type="button" onClick={() => { updateExtraX(82.0); updateExtraY(28.0); updateExtraScale(32); }} className="px-2 py-0.5 rounded border border-white/20 hover:bg-white/10 cursor-pointer">Right Sleeve</button>
                      <button type="button" onClick={() => { updateExtraX(50.0); updateExtraY(14.0); updateExtraScale(24); }} className="px-2 py-0.5 rounded border border-white/20 hover:bg-white/10 cursor-pointer">Collar / Neck</button>
                      <button type="button" onClick={() => { updateExtraX(35.0); updateExtraY(52.0); updateExtraScale(28); }} className="px-2 py-0.5 rounded border border-white/20 hover:bg-white/10 cursor-pointer">Pocket / Hip</button>
                    </div>
                  )}

                  {/* Precision 1% Nudge (Hold-to-Repeat) + Size Slider (Consistent px) */}
                  <div className={`p-2.5 rounded-xl border space-y-2.5 ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/10 bg-black/30'}`}>
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className={`text-[9px] font-bold uppercase tracking-wider ${isLight ? 'text-gray-500' : 'text-white/40'}`}>
                          Nudge 1%
                        </span>
                        <button
                          type="button"
                          onPointerDown={() => startHoldRepeat(() => updateActiveY(getActiveY() - 1))}
                          onPointerUp={stopHoldRepeat}
                          onPointerLeave={stopHoldRepeat}
                          onPointerCancel={stopHoldRepeat}
                          className={`w-6 h-6 rounded-md border flex items-center justify-center cursor-pointer ${isLight ? 'bg-white border-gray-300 text-gray-800 hover:bg-gray-100' : 'bg-white/10 border-white/20 text-white hover:bg-white/20'}`}
                          title="Move up 1% (hold to repeat)"
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onPointerDown={() => startHoldRepeat(() => updateActiveY(getActiveY() + 1))}
                          onPointerUp={stopHoldRepeat}
                          onPointerLeave={stopHoldRepeat}
                          onPointerCancel={stopHoldRepeat}
                          className={`w-6 h-6 rounded-md border flex items-center justify-center cursor-pointer ${isLight ? 'bg-white border-gray-300 text-gray-800 hover:bg-gray-100' : 'bg-white/10 border-white/20 text-white hover:bg-white/20'}`}
                          title="Move down 1% (hold to repeat)"
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onPointerDown={() => startHoldRepeat(() => updateActiveX(getActiveX() - 1))}
                          onPointerUp={stopHoldRepeat}
                          onPointerLeave={stopHoldRepeat}
                          onPointerCancel={stopHoldRepeat}
                          className={`w-6 h-6 rounded-md border flex items-center justify-center cursor-pointer ${isLight ? 'bg-white border-gray-300 text-gray-800 hover:bg-gray-100' : 'bg-white/10 border-white/20 text-white hover:bg-white/20'}`}
                          title="Move left 1% (hold to repeat)"
                        >
                          <ArrowLeft className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onPointerDown={() => startHoldRepeat(() => updateActiveX(getActiveX() + 1))}
                          onPointerUp={stopHoldRepeat}
                          onPointerLeave={stopHoldRepeat}
                          onPointerCancel={stopHoldRepeat}
                          className={`w-6 h-6 rounded-md border flex items-center justify-center cursor-pointer ${isLight ? 'bg-white border-gray-300 text-gray-800 hover:bg-gray-100' : 'bg-white/10 border-white/20 text-white hover:bg-white/20'}`}
                          title="Move right 1% (hold to repeat)"
                        >
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <span className={`text-[9px] font-bold uppercase tracking-wider ${isLight ? 'text-gray-500' : 'text-white/40'}`}>
                          Size (px)
                        </span>
                        <button
                          type="button"
                          onPointerDown={() => startHoldRepeat(() => updateActiveScale(getActiveScale() - 2))}
                          onPointerUp={stopHoldRepeat}
                          onPointerLeave={stopHoldRepeat}
                          onPointerCancel={stopHoldRepeat}
                          className={`w-6 h-6 rounded-md border flex items-center justify-center cursor-pointer ${isLight ? 'bg-white border-gray-300 text-gray-800 hover:bg-gray-100' : 'bg-white/10 border-white/20 text-white hover:bg-white/20'}`}
                          title="Decrease size (-2px, hold to repeat)"
                        >
                          <Minus className="h-3 w-3" />
                        </button>
                        <span className="text-[10px] font-mono font-bold text-emerald-400 min-w-10 text-center">
                          {`${Math.round(getActiveScale())}px`}
                        </span>
                        <button
                          type="button"
                          onPointerDown={() => startHoldRepeat(() => updateActiveScale(getActiveScale() + 2))}
                          onPointerUp={stopHoldRepeat}
                          onPointerLeave={stopHoldRepeat}
                          onPointerCancel={stopHoldRepeat}
                          className={`w-6 h-6 rounded-md border flex items-center justify-center cursor-pointer ${isLight ? 'bg-white border-gray-300 text-gray-800 hover:bg-gray-100' : 'bg-white/10 border-white/20 text-white hover:bg-white/20'}`}
                          title="Increase size (+2px, hold to repeat)"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => updateActiveScale(DEFAULT_SLOT_CONFIG[activeLogoTarget].scale)}
                          className="text-[9px] underline opacity-65 hover:opacity-100 cursor-pointer ml-1"
                          title="Reset size"
                        >
                          Reset
                        </button>
                      </div>
                    </div>

                    <input
                      type="range"
                      min="6"
                      max="120"
                      step="1"
                      value={Math.round(clampFinite(getActiveScale(), 6, 120, 48))}
                      onChange={(e) => updateActiveScale(Number(e.target.value))}
                      className="w-full accent-emerald-500 h-1.5 rounded-lg cursor-pointer"
                    />

                    {/* Single Normalized -180°..+180° Rotation Slider */}
                    <div className="pt-2 border-t border-white/10">
                      <div className="flex items-center justify-between text-[10px] mb-1">
                        <span className={`font-bold uppercase tracking-wider flex items-center gap-1 ${isLight ? 'text-slate-800' : 'text-white/70'}`}>
                          <RotateCw className="h-3 w-3" />
                          <span>Rotation</span>
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-emerald-400 font-bold">
                            {`${Math.round(normalizeAngle180(getActiveAngle(), 0))}°`}
                          </span>
                          <button
                            type="button"
                            onClick={() => updateActiveAngle(0)}
                            className="text-[9px] underline opacity-65 hover:opacity-100 cursor-pointer"
                            title="Reset rotation to 0°"
                          >
                            Reset
                          </button>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onPointerDown={() => startHoldRepeat(() => updateActiveAngle(getActiveAngle() - 1))}
                          onPointerUp={stopHoldRepeat}
                          onPointerLeave={stopHoldRepeat}
                          onPointerCancel={stopHoldRepeat}
                          className={`w-6 h-6 rounded-md border flex items-center justify-center cursor-pointer ${isLight ? 'bg-white border-gray-300 text-gray-800 hover:bg-gray-100' : 'bg-white/10 border-white/20 text-white hover:bg-white/20'}`}
                          title="Rotate counter-clockwise 1°"
                        >
                          <RotateCcw className="h-3 w-3" />
                        </button>
                        <input
                          type="range"
                          min="-180"
                          max="180"
                          step="1"
                          value={Math.round(normalizeAngle180(getActiveAngle(), 0))}
                          onChange={(e) => updateActiveAngle(Number(e.target.value))}
                          className="flex-1 accent-emerald-500 h-1.5 rounded-lg cursor-pointer"
                        />
                        <button
                          type="button"
                          onPointerDown={() => startHoldRepeat(() => updateActiveAngle(getActiveAngle() + 1))}
                          onPointerUp={stopHoldRepeat}
                          onPointerLeave={stopHoldRepeat}
                          onPointerCancel={stopHoldRepeat}
                          className={`w-6 h-6 rounded-md border flex items-center justify-center cursor-pointer ${isLight ? 'bg-white border-gray-300 text-gray-800 hover:bg-gray-100' : 'bg-white/10 border-white/20 text-white hover:bg-white/20'}`}
                          title="Rotate clockwise 1°"
                        >
                          <RotateCw className="h-3 w-3" />
                        </button>
                      </div>
                      <div className="flex items-center gap-1 mt-1.5 flex-wrap text-[9px]">
                        {[-90, 0, 90, 180].map((deg) => (
                          <button
                            key={deg}
                            type="button"
                            onClick={() => updateActiveAngle(deg)}
                            className={`px-2 py-0.5 rounded border cursor-pointer ${Math.round(normalizeAngle180(getActiveAngle(), 0)) === deg
                                ? 'border-emerald-500 bg-emerald-500/20 text-emerald-400 font-bold'
                                : 'border-white/20 hover:bg-white/10'
                              }`}
                          >
                            {`${deg}°`}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                {/* ADVANCED CONTROLS (Collapsed by Default) */}
                <div className={`rounded-xl border overflow-hidden ${isLight ? 'border-gray-200 bg-gray-50/70' : 'border-white/10 bg-black/25'}`}>
                  <button
                    type="button"
                    onClick={() => setShowAdvancedLogo((v) => !v)}
                    className={`w-full px-3 py-2 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider cursor-pointer transition ${isLight ? 'text-slate-700 hover:bg-gray-100' : 'text-white/75 hover:bg-white/5'}`}
                  >
                    <span className="flex items-center gap-1.5">
                      <Sliders className="h-3.5 w-3.5 text-emerald-400" />
                      <span>Advanced Controls (3D Turn/Tilt, Blend, Cut, Angle Memory)</span>
                    </span>
                    {showAdvancedLogo ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  </button>

                  {showAdvancedLogo && (
                    <div className="p-3 pt-2 border-t border-white/10 space-y-3">
                      {/* Turn left/right (neutral 0% in center) */}
                      <div>
                        <div className="flex items-center justify-between text-[10px] mb-1">
                          <span className={`font-bold uppercase tracking-wider ${isLight ? 'text-slate-800' : 'text-white/70'}`}>
                            Turn left/right
                          </span>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-emerald-400 font-bold">
                              {`${getActivePerspective() > 0 ? '+' : ''}${Math.round(getActivePerspective() * 100)}%`}
                            </span>
                            <button
                              type="button"
                              onClick={() => updateActivePerspective(0)}
                              className="text-[9px] underline opacity-65 hover:opacity-100 cursor-pointer"
                            >
                              Reset
                            </button>
                          </div>
                        </div>
                        <input
                          type="range"
                          min="-1"
                          max="1"
                          step="0.02"
                          value={clampFinite(getActivePerspective(), -1, 1, 0)}
                          onChange={(e) => updateActivePerspective(Number(e.target.value))}
                          className="w-full accent-emerald-500 h-1.5 rounded-lg cursor-pointer"
                        />
                        <div className="flex items-center justify-between text-[9px] opacity-50 mt-0.5">
                          <span>Left (-100%)</span>
                          <span>Center (0%)</span>
                          <span>Right (+100%)</span>
                        </div>
                      </div>

                      {/* Tilt up/down (neutral 0% in center) */}
                      <div className="pt-2 border-t border-white/10">
                        <div className="flex items-center justify-between text-[10px] mb-1">
                          <span className={`font-bold uppercase tracking-wider ${isLight ? 'text-slate-800' : 'text-white/70'}`}>
                            Tilt up/down
                          </span>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-emerald-400 font-bold">
                              {`${getActiveTiltY() > 0 ? '+' : ''}${Math.round(getActiveTiltY() * 100)}%`}
                            </span>
                            <button
                              type="button"
                              onClick={() => updateActiveTiltY(0)}
                              className="text-[9px] underline opacity-65 hover:opacity-100 cursor-pointer"
                            >
                              Reset
                            </button>
                          </div>
                        </div>
                        <input
                          type="range"
                          min="-1"
                          max="1"
                          step="0.02"
                          value={clampFinite(getActiveTiltY(), -1, 1, 0)}
                          onChange={(e) => updateActiveTiltY(Number(e.target.value))}
                          className="w-full accent-emerald-500 h-1.5 rounded-lg cursor-pointer"
                        />
                        <div className="flex items-center justify-between text-[9px] opacity-50 mt-0.5">
                          <span>Down (-100%)</span>
                          <span>Center (0%)</span>
                          <span>Up (+100%)</span>
                        </div>
                      </div>

                      {/* Wrap X / Wrap Y (Option A cylindrical curvature, neutral 0% in center) */}
                      <div className="pt-2 border-t border-white/10 grid grid-cols-2 gap-3">
                        <div>
                          <div className="flex items-center justify-between text-[10px] mb-1">
                            <span className={`font-bold uppercase tracking-wider ${isLight ? 'text-slate-800' : 'text-white/70'}`}>
                              Wrap X
                            </span>
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-emerald-400 font-bold">
                                {`${hdLogoWrapX > 0 ? '+' : ''}${Math.round(hdLogoWrapX * 100)}%`}
                              </span>
                              <button
                                type="button"
                                onClick={() => { setHdLogoWrapX(0); setIsOptionBDirty(true); }}
                                className="text-[9px] underline opacity-65 hover:opacity-100 cursor-pointer"
                              >
                                Reset
                              </button>
                            </div>
                          </div>
                          <input
                            type="range"
                            min="-1"
                            max="1"
                            step="0.02"
                            value={clampFinite(hdLogoWrapX, -1, 1, 0)}
                            onChange={(e) => { setHdLogoWrapX(Number(e.target.value)); setIsOptionBDirty(true); }}
                            className="w-full accent-emerald-500 h-1.5 rounded-lg cursor-pointer"
                          />
                        </div>
                        <div>
                          <div className="flex items-center justify-between text-[10px] mb-1">
                            <span className={`font-bold uppercase tracking-wider ${isLight ? 'text-slate-800' : 'text-white/70'}`}>
                              Wrap Y
                            </span>
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-emerald-400 font-bold">
                                {`${hdLogoWrapY > 0 ? '+' : ''}${Math.round(hdLogoWrapY * 100)}%`}
                              </span>
                              <button
                                type="button"
                                onClick={() => { setHdLogoWrapY(0); setIsOptionBDirty(true); }}
                                className="text-[9px] underline opacity-65 hover:opacity-100 cursor-pointer"
                              >
                                Reset
                              </button>
                            </div>
                          </div>
                          <input
                            type="range"
                            min="-1"
                            max="1"
                            step="0.02"
                            value={clampFinite(hdLogoWrapY, -1, 1, 0)}
                            onChange={(e) => { setHdLogoWrapY(Number(e.target.value)); setIsOptionBDirty(true); }}
                            className="w-full accent-emerald-500 h-1.5 rounded-lg cursor-pointer"
                          />
                        </div>
                      </div>

                      {/* Fabric Blend, Surface Warp, Auto Hand Cut */}
                      <div className="pt-2 border-t border-white/10 space-y-2">
                        <span className={`text-[10px] font-bold uppercase tracking-wider block ${isLight ? 'text-slate-800' : 'text-white/70'}`}>
                          Fabric Integration &amp; Occlusion Cut
                        </span>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => { setFabricBlendEnabled((v) => !v); setIsOptionBDirty(true); }}
                            className={`px-2.5 py-1 rounded-lg text-[10px] font-semibold border transition cursor-pointer ${fabricBlendEnabled
                              ? 'bg-emerald-600 text-white border-emerald-500'
                              : isLight ? 'bg-white text-gray-700 border-gray-300' : 'bg-white/5 text-white/60 border-white/15'
                            }`}
                          >
                            Fabric Blend: {fabricBlendEnabled ? 'ON' : 'OFF'}
                          </button>
                          <button
                            type="button"
                            onClick={() => { setSurfaceWarpEnabled((v) => !v); setIsOptionBDirty(true); }}
                            className={`px-2.5 py-1 rounded-lg text-[10px] font-semibold border transition cursor-pointer ${surfaceWarpEnabled
                              ? 'bg-emerald-600 text-white border-emerald-500'
                              : isLight ? 'bg-white text-gray-700 border-gray-300' : 'bg-white/5 text-white/60 border-white/15'
                            }`}
                          >
                            Surface Warp: {surfaceWarpEnabled ? 'ON' : 'OFF'}
                          </button>
                          <button
                            type="button"
                            onClick={() => { setAutoSkinMaskEnabled((v) => !v); setIsOptionBDirty(true); }}
                            className={`px-2.5 py-1 rounded-lg text-[10px] font-semibold border transition cursor-pointer ${autoSkinMaskEnabled
                              ? 'bg-amber-600 text-white border-amber-500'
                              : isLight ? 'bg-white text-gray-700 border-gray-300' : 'bg-white/5 text-white/60 border-white/15'
                            }`}
                          >
                            Auto Hand Cut: {autoSkinMaskEnabled ? 'ON' : 'OFF'}
                          </button>
                        </div>

                        {/* Logo Curve / Sleeve Bend */}
                        <div>
                          <div className="flex items-center justify-between text-[10px] mb-1">
                            <span className={`font-semibold uppercase tracking-wider ${isLight ? 'text-slate-700' : 'text-white/60'}`}>
                              Logo Curve / Sleeve Bend
                            </span>
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-emerald-400 font-bold">{hdLogoBend > 0 ? `+${hdLogoBend}` : hdLogoBend}</span>
                              <button type="button" onClick={() => setHdLogoBend(0)} className="text-[9px] underline opacity-65 hover:opacity-100 cursor-pointer">
                                Reset
                              </button>
                            </div>
                          </div>
                          <input
                            type="range"
                            min="-30"
                            max="30"
                            step="1"
                            value={clampFinite(hdLogoBend, -30, 30, 0)}
                            onChange={(e) => { setHdLogoBend(Number(e.target.value)); setIsOptionBDirty(true); }}
                            className="w-full accent-emerald-500 h-1.5 rounded-lg cursor-pointer"
                          />
                        </div>

                        {/* Cut Logo Brush */}
                        <div className={`p-2 rounded-xl border flex flex-col gap-2 ${isLight ? 'border-gray-200 bg-white' : 'border-white/10 bg-black/30'}`}>
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <button
                              type="button"
                              onClick={() => setIsLogoCutMode((v) => !v)}
                              className={`px-3 py-1 rounded-lg text-[10px] font-bold transition cursor-pointer inline-flex items-center gap-1.5 ${isLogoCutMode
                                ? 'bg-[#e5373f] text-white shadow'
                                : isLight ? 'bg-gray-100 text-gray-800 hover:bg-gray-200' : 'bg-white/10 text-white hover:bg-white/15'
                              }`}
                            >
                              <Scissors className="h-3 w-3" />
                              <span>{isLogoCutMode ? 'Finish Cut Brush' : 'Cut Logo Brush'}</span>
                            </button>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={handleUndoLogoCut}
                                disabled={logoCutStrokes.length === 0}
                                className="px-2 py-1 rounded border border-white/15 text-[10px] font-semibold disabled:opacity-35 hover:bg-white/10 cursor-pointer"
                              >
                                Undo Cut
                              </button>
                              <button
                                type="button"
                                onClick={handleClearLogoCuts}
                                disabled={logoCutStrokes.length === 0}
                                className="px-2 py-1 rounded border border-white/15 text-[10px] font-semibold disabled:opacity-35 hover:bg-white/10 cursor-pointer"
                              >
                                Clear Cuts ({logoCutStrokes.length})
                              </button>
                            </div>
                          </div>
                          {isLogoCutMode && (
                            <div className="flex items-center gap-2 text-[10px]">
                              <span className="opacity-70 shrink-0">Brush Size:</span>
                              <input
                                type="range"
                                min="0.6"
                                max="6.0"
                                step="0.2"
                                value={logoCutBrushSize}
                                onChange={(e) => setLogoCutBrushSize(Number(e.target.value))}
                                className="flex-1 accent-[#e5373f] h-1.5 cursor-pointer"
                              />
                              <span className="font-mono text-[10px] w-10 text-right">{logoCutBrushSize.toFixed(1)}%</span>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Shared Fabric Finish & Dynamic Multi-Line Text Composer */}
                      <BrandComposer
                        layers={brandTextLayers}
                        onChange={(next) => {
                          setBrandTextLayers(next);
                          if (next.some((l) => l && l.enabled !== false && l.text.trim())) {
                            setActiveRenderOption('b');
                          }
                          setIsOptionBDirty(true);
                        }}
                        printFinish={hdLogoPrintFinish}
                        onPrintFinishChange={(finish) => {
                          setHdLogoPrintFinish(finish);
                          setIsOptionBDirty(true);
                        }}
                        activeImageUrl={resolveImageUrl(cleanResultBackup || result) || null}
                        onUseExtractedLogo={(dataUrl, name) => {
                          setCustomLogoUrl(dataUrl);
                          setCustomLogoName(name);
                          try {
                            localStorage.setItem('pixeljadu_custom_hd_logo', dataUrl);
                            localStorage.setItem('pixeljadu_custom_hd_logo_name', name);
                          } catch { }
                          setChestLogoStyle('custom');
                          setShowHdLogoOverlay(true);
                          setActiveLogoTarget('chest');
                          setActiveRenderOption('b');
                          setIsOptionBDirty(true);
                        }}
                        isLight={isLight}
                      />

                      {/* Angle Memory (honors featureControls) */}
                      {((user as any)?.featureControls?.features?.angleMemory ?? settings?.featureControls?.features?.angleMemory) !== false && (
                        <div className={`p-2 rounded-xl border space-y-1.5 ${isLight ? 'border-gray-200 bg-white' : 'border-white/10 bg-black/30'}`}>
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className={`text-[10px] font-bold uppercase tracking-wider ${isLight ? 'text-slate-700' : 'text-white/60'}`}>
                              Angle Memory (All 4 Slots)
                            </span>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {activeModelAnchorKey && (
                                <button
                                  type="button"
                                  onClick={saveAnchorForActiveModel}
                                  title="Lock current logo position, size, angle & wrap for this model (auto-applies next time)"
                                  className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold transition cursor-pointer ${
                                    modelAnchorFlash === activeModelAnchorKey
                                      ? 'border-emerald-500 bg-emerald-500/20 text-emerald-400'
                                      : hasSavedModelAnchor
                                        ? 'border-[#C9A468] bg-[#C9A468]/20 text-[#f5f0e7]'
                                        : isLight
                                          ? 'border-gray-300 bg-white text-gray-800 hover:bg-gray-100'
                                          : 'border-white/20 bg-white/5 text-white/85 hover:bg-white/10'
                                  }`}
                                >
                                  {modelAnchorFlash === activeModelAnchorKey
                                    ? 'Model Locked'
                                    : hasSavedModelAnchor
                                      ? 'Update Model'
                                      : 'Lock for Model'}
                                </button>
                              )}
                              {activeAnglePresetId && (
                                <button
                                  type="button"
                                  onClick={() => saveLogoAnglePreset(activeAnglePresetId)}
                                  className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold transition cursor-pointer ${
                                    savedAngleFlashId === activeAnglePresetId
                                      ? 'border-emerald-500 bg-emerald-500/20 text-emerald-400'
                                      : isLight
                                        ? 'border-gray-300 bg-white text-gray-800 hover:bg-gray-100'
                                        : 'border-white/20 bg-white/5 text-white/85 hover:bg-white/10'
                                  }`}
                                >
                                  {savedAngleFlashId === activeAnglePresetId ? 'Saved' : 'Save Position'}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setIsSavingCustomAngle((v) => !v)}
                                className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold transition cursor-pointer ${
                                  isSavingCustomAngle
                                    ? 'border-emerald-500 bg-emerald-500/15 text-emerald-400'
                                    : isLight
                                      ? 'border-gray-300 bg-white text-gray-700 hover:bg-gray-100'
                                      : 'border-white/20 bg-white/5 text-white/75 hover:bg-white/10'
                                }`}
                              >
                                {isSavingCustomAngle ? 'Close' : '+ Custom'}
                              </button>
                              <button
                                type="button"
                                onClick={resetAllLogoAnglePresets}
                                title="Reset all Angle Memory presets to defaults and remove custom presets"
                                className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold transition cursor-pointer ${
                                  isLight
                                    ? 'border-red-200 bg-red-50 text-red-600 hover:bg-red-100'
                                    : 'border-red-500/30 bg-red-500/10 text-red-300 hover:bg-red-500/20'
                                }`}
                              >
                                Reset All
                              </button>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 flex-wrap">
                            {logoAnglePresets.map((preset) => {
                              const isActive = activeAnglePresetId === preset.id;
                              return (
                                <div
                                  key={preset.id}
                                  className={`inline-flex items-center rounded-lg border text-[10px] font-semibold transition ${
                                    isActive
                                      ? 'border-emerald-500 bg-emerald-500/15 text-emerald-400'
                                      : isLight
                                        ? 'border-gray-300 bg-white text-gray-700 hover:bg-gray-100'
                                        : 'border-white/15 bg-white/5 text-white/80 hover:bg-white/10'
                                  }`}
                                >
                                  <button
                                    type="button"
                                    onClick={() => applyLogoAnglePreset(preset)}
                                    className="px-2 py-1 cursor-pointer"
                                  >
                                    {preset.name}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (preset.builtIn) resetLogoAnglePreset(preset.id);
                                      else deleteCustomAnglePreset(preset.id);
                                    }}
                                    title={preset.builtIn ? `Reset ${preset.name} to default` : `Delete ${preset.name}`}
                                    className="pr-1.5 pl-0.5 py-1 text-[10px] opacity-55 hover:opacity-100 hover:text-red-400 cursor-pointer"
                                    aria-label={preset.builtIn ? `Reset ${preset.name}` : `Delete ${preset.name}`}
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                </div>
                              );
                            })}
                          </div>

                          {isSavingCustomAngle && (
                            <div className="pt-1.5 border-t border-white/10 space-y-1.5">
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={customAngleName}
                                  onChange={(e) => setCustomAngleName(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' && customAngleName.trim()) {
                                      saveLogoAnglePreset('', customAngleName);
                                    }
                                  }}
                                  placeholder="New angle name (e.g. 3/4 Walk)"
                                  className={`flex-1 rounded-md border px-2 py-1 text-[10px] outline-none ${
                                    isLight
                                      ? 'border-gray-300 bg-white text-gray-800'
                                      : 'border-white/15 bg-black/40 text-white placeholder:text-white/35'
                                  }`}
                                  maxLength={32}
                                />
                                <button
                                  type="button"
                                  disabled={!customAngleName.trim()}
                                  onClick={() => saveLogoAnglePreset('', customAngleName)}
                                  className="px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-bold cursor-pointer disabled:opacity-40"
                                >
                                  Save Custom Angle
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Live Vector Swatch Preview */}
                <div className={`flex items-center justify-between rounded-xl p-2.5 border ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/5 bg-black/40'}`}>
                  <div className="flex items-center gap-3">
                    <div className="w-16 h-8 bg-neutral-900 border border-white/10 rounded-lg flex items-center justify-center p-1 overflow-hidden">
                      <ShivNareshSvgLogo color={getActiveTargetColor()} textColor={dualtoneTextColor} logoStyle={getActiveTargetStyle()} customLogoUrl={customLogoUrl} className="max-h-full max-w-full" />
                    </div>
                    <div className="text-[10px]">
                      <p className="font-bold text-white/90">
                        {activeLogoTarget.toUpperCase()} · {getActiveTargetStyle().toUpperCase()} ({getActiveTargetColor()})
                      </p>
                      <p className="text-white/50">
                        Active: {[showHdLogoOverlay && 'Chest', showPantLogo && 'Lower', showBackLogo && 'Back', showExtraLogo && 'Extra'].filter(Boolean).join(' + ') || 'None'}
                      </p>
                    </div>
                  </div>
                  <span className="text-[10px] opacity-60 font-mono">
                    {`${Math.round(getActiveScale())}px`}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* MAIN CONTROLS: REMOVE/REPLACE LOGO, MODEL SWAP, OR TRY-ON */}
          {mode === 'removelogo' ? (
            <div className="space-y-4">
              {/* 1. Image Selection / Upload */}
              <div className={`rounded-2xl border p-5 ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-white/10 bg-white/[0.02]'}`}>
                <div className="flex items-center justify-between mb-3">
                  <span className={`text-[11px] font-bold uppercase tracking-wider ${isLight ? 'text-slate-900' : 'text-white'}`}>
                    1 · Choose Image to Clean or Brand
                  </span>
                  {result && (
                    <button
                      type="button"
                      onClick={() => {
                        setResult(null);
                        setCleanResultBackup(null);
                        setEraseBox(null);
                        setEraseBoxes([]);
                      }}
                      className={`text-[11px] font-semibold cursor-pointer ${isLight ? 'text-rose-600 hover:text-rose-800' : 'text-rose-400 hover:text-rose-300'}`}
                    >
                      Clear Image
                    </button>
                  )}
                </div>

                <input
                  ref={eraseUploadInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleFileUploadForEraser(f);
                  }}
                />

                <button
                  type="button"
                  onClick={() => eraseUploadInputRef.current?.click()}
                  className={`flex w-full items-center gap-4 rounded-xl border border-dashed p-4 text-left transition cursor-pointer ${isLight
                      ? 'border-gray-300 bg-gray-50/70 hover:bg-gray-100 hover:border-gray-400'
                      : 'border-white/15 bg-white/[0.01] hover:border-white/35 hover:bg-white/[0.03]'
                    }`}
                >
                  <div className="grid h-16 w-14 place-items-center rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-400 shrink-0">
                    <Eraser className="w-6 h-6" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className={`text-xs font-bold ${isLight ? 'text-slate-900' : 'text-white'}`}>
                      Upload Garment or Model Render
                    </p>
                    <p className={`text-[10px] mt-0.5 ${isLight ? 'text-slate-600' : 'text-white/40'}`}>
                      PNG, JPG, WebP from your device &middot; Cleanly inpaint logos with zero quality loss
                    </p>
                  </div>
                </button>

                {/* Past Renders Picker from My Sets */}
                {userGenerations.length > 0 && (
                  <div className="mt-4 pt-4 border-t border-white/10">
                    <div className="flex items-center justify-between mb-2">
                      <span className={`text-[10px] font-bold uppercase tracking-wider ${isLight ? 'text-slate-700' : 'text-white/60'}`}>
                        Or pick directly from My Sets ({userGenerations.length} available):
                      </span>
                      <div className="flex items-center gap-2">
                        {userGenerations.length > 18 && (
                          <button
                            type="button"
                            onClick={() => setShowAllMySetsInEraser(!showAllMySetsInEraser)}
                            className="text-[10px] font-bold text-amber-400 hover:text-amber-300 transition cursor-pointer"
                          >
                            {showAllMySetsInEraser ? 'Show Recent' : `Show All (${userGenerations.length})`}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setPageView('my-sets')}
                          className="text-[10px] font-bold text-[#e5373f] hover:underline flex items-center gap-0.5 cursor-pointer"
                          title="Go to full My Sets production gallery"
                        >
                          <span>Open My Sets</span>
                          <span>&rarr;</span>
                        </button>
                      </div>
                    </div>

                    {userGenerations.length > 6 && (
                      <div className="mb-2.5">
                        <input
                          type="text"
                          value={eraseSearchQuery}
                          onChange={(e) => setEraseSearchQuery(e.target.value)}
                          placeholder="🔍 Filter My Sets by prompt or date…"
                          className={`w-full rounded-lg border px-2.5 py-1 text-xs focus:outline-none transition ${isLight
                              ? 'bg-white border-gray-300 text-gray-900 placeholder:text-gray-400 focus:border-amber-500'
                              : 'bg-black/40 border-white/10 text-white placeholder:text-white/30 focus:border-amber-400/50'
                            }`}
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-4 sm:grid-cols-6 gap-2 max-h-56 overflow-y-auto pr-1">
                      {(showAllMySetsInEraser ? userGenerations : userGenerations.slice(0, 18))
                        .filter((gen) => {
                          if (!eraseSearchQuery.trim()) return true;
                          const q = eraseSearchQuery.toLowerCase();
                          return (gen.prompt && gen.prompt.toLowerCase().includes(q)) || (gen.id && gen.id.includes(q));
                        })
                        .map((gen) => {
                          const targetUrl = gen.outputUrl || gen.url || gen.highResUrl;
                          if (!targetUrl) return null;
                          const isSelected = result === targetUrl;
                          return (
                            <button
                              key={gen.id}
                              type="button"
                              onClick={() => handleLoadImageForEraser(targetUrl)}
                              className={`group relative aspect-[3/4] rounded-lg overflow-hidden border transition-all cursor-pointer ${isSelected
                                  ? 'border-amber-400 ring-2 ring-amber-400 shadow-md'
                                  : isLight ? 'border-gray-200 hover:border-gray-400' : 'border-white/10 hover:border-white/40'
                                }`}
                              title={gen.prompt || 'Load into Logo Eraser'}
                            >
                              <img
                                src={resolveImageUrl(targetUrl)}
                                alt=""
                                className="w-full h-full object-cover"
                                onError={(e) => {
                                  (e.currentTarget as HTMLElement).style.display = 'none';
                                }}
                              />
                              {isSelected && (
                                <div className="absolute inset-0 bg-amber-500/20 flex items-center justify-center">
                                  <span className="text-[10px] font-bold bg-amber-500 text-black px-1.5 py-0.5 rounded shadow">Active</span>
                                </div>
                              )}
                            </button>
                          );
                        })}
                    </div>
                  </div>
                )}
              </div>

              {/* 2. Eraser Instructions & Quick Actions */}
              <div className={`rounded-2xl border p-5 ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-white/10 bg-white/[0.02]'}`}>
                <span className={`text-[11px] font-bold uppercase tracking-wider block mb-2 ${isLight ? 'text-slate-900' : 'text-white'}`}>
                  2 · How to Select & Erase Logos on Canvas
                </span>
                <div className={`text-xs space-y-1.5 leading-relaxed ${isLight ? 'text-slate-700' : 'text-white/70'}`}>
                  <p className="flex items-start gap-2">
                    <span className="text-amber-400 font-bold">①</span>
                    <span>Choose <strong>Brush (Rub)</strong> or <strong>Area (Canva)</strong> mode from the bottom toolbar.</span>
                  </p>
                  <p className="flex items-start gap-2">
                    <span className="text-amber-400 font-bold">②</span>
                    <span>Rub directly or drag a bounding box tightly over the unwanted logo or text.</span>
                  </p>
                  <p className="flex items-start gap-2">
                    <span className="text-amber-400 font-bold">③</span>
                    <span>Click <strong>"Erase Logo"</strong> to blend seamlessly with surrounding fabric weave.</span>
                  </p>
                  <p className="flex items-start gap-2">
                    <span className="text-emerald-400 font-bold">④</span>
                    <span>Or click <strong>"Erase & Snap HD Vector"</strong> to place crisp vector branding at auto-detected scale.</span>
                  </p>
                </div>

                {(eraseBoxes.length > 0 || eraseBox || rubStrokes.length > 0) && (
                  <div className="mt-4 pt-3 border-t border-white/10 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={isErasing}
                      onClick={() => handleExecuteErase(false)}
                      className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-black text-xs font-bold transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Eraser className="w-3.5 h-3.5" />
                      <span>{isErasing ? 'Erasing…' : eraseBoxes.length > 1 ? `Erase All (${eraseBoxes.length} Areas)` : eraseTool === 'brush' ? 'Erase Rubbed Logo' : 'Erase Logo Area'}</span>
                    </button>
                    {(() => {
                      const curRect = getImageElementRect();
                      const primaryBox = eraseBoxes[eraseBoxes.length - 1] || eraseBox;
                      const autoScalePx = Math.max(14, Math.min(80, Math.round(((curRect?.width || 380) * (primaryBox?.width || 12)) / 100)));
                      return (
                        <button
                          type="button"
                          disabled={isErasing}
                          onClick={() => handleExecuteErase(true)}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          title={`Erase and snap HD vector brand with auto-detected scale (${autoScalePx}px)`}
                        >
                          <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                          <span>Erase & Snap HD Vector ({autoScalePx}px)</span>
                        </button>
                      );
                    })()}
                    <button
                      type="button"
                      onClick={handleClearStrokes}
                      className="px-2.5 py-1.5 rounded-lg border border-white/20 text-white/70 hover:text-white text-xs transition cursor-pointer"
                    >
                      Clear Rub
                    </button>
                  </div>
                )}

                {eraseUndoStack.length > 0 && (
                  <div className="mt-3 flex flex-col gap-2">
                    <button
                      type="button"
                      onClick={handleUndoErase}
                      className="inline-flex items-center gap-1.5 text-xs text-sky-400 hover:text-sky-300 font-semibold cursor-pointer"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                      <span>Undo Last Erase ({eraseUndoStack.length} in history)</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSaveToMySets()}
                      className="w-full py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer shadow-sm disabled:opacity-50"
                      title="Permanently save current erased image to My Sets"
                    >
                      <Bookmark className="w-3.5 h-3.5" />
                      <span>{busy ? 'Saving…' : '💾 Save to My Sets'}</span>
                    </button>
                    {autoSaveStatus && (
                      <p className="text-[11px] font-semibold text-emerald-400 text-center py-1 bg-emerald-950/40 rounded-lg border border-emerald-500/30">
                        ✓ {autoSaveStatus}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* 3. HD Vector Brand Overlay Settings */}
              <div className={`rounded-2xl border p-5 ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-white/10 bg-white/[0.02]'}`}>
                <div className="flex items-center justify-between mb-3">
                  <span className={`text-[11px] font-bold uppercase tracking-wider ${isLight ? 'text-slate-900' : 'text-white'}`}>
                    3 · HD Vector Logo Branding
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const nextVal = !showHdLogoOverlay;
                      setShowHdLogoOverlay(nextVal);
                      if (nextVal) {
                        setActiveRenderOption('b');
                        setIsEraseMode(false);
                        setHdLogoScale((prev) => (prev && prev >= 6 ? prev : 48));
                      }
                    }}
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border transition cursor-pointer ${showHdLogoOverlay
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                        : 'bg-white/10 text-white/40 border-white/10'
                      }`}
                  >
                    {showHdLogoOverlay ? 'Enabled' : 'Disabled'}
                  </button>
                </div>

                {showHdLogoOverlay && (
                  <div className="space-y-3 pt-2">
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setActiveLogoTarget('chest')}
                        className={`flex-1 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${activeLogoTarget === 'chest'
                            ? 'bg-emerald-600 text-white border-emerald-500 shadow-sm'
                            : 'border-white/10 text-white/60 hover:text-white'
                          }`}
                      >
                        Chest Logo ({hdLogoScale}px)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveLogoTarget('pant');
                          setShowPantLogo(true);
                        }}
                        className={`flex-1 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${activeLogoTarget === 'pant'
                            ? 'bg-emerald-600 text-white border-emerald-500 shadow-sm'
                            : 'border-white/10 text-white/60 hover:text-white'
                          }`}
                      >
                        Pant Logo ({pantLogoScale}px)
                      </button>
                    </div>

                    <div>
                      <div className="flex justify-between items-center text-[11px] opacity-70 mb-1">
                        <span>Logo Size</span>
                        <div className="flex items-center gap-2">
                          {lastErasedSpecRef.current && (
                            <button
                              type="button"
                              onClick={() => {
                                if (lastErasedSpecRef.current) {
                                  if (activeLogoTarget === 'chest') updateChestScale(lastErasedSpecRef.current.scale);
                                  else updatePantScale(lastErasedSpecRef.current.scale);
                                }
                              }}
                              className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-[10px] font-bold hover:bg-emerald-500 hover:text-black transition cursor-pointer"
                              title="Auto-deduce exact size from erased logo box"
                            >
                              🎯 Auto-Fit ({lastErasedSpecRef.current.scale}px)
                            </button>
                          )}
                          <span className="font-mono font-bold text-white">{activeLogoTarget === 'chest' ? hdLogoScale : pantLogoScale}px</span>
                        </div>
                      </div>
                      <input
                        type="range"
                        min="6"
                        max="70"
                        value={activeLogoTarget === 'chest' ? hdLogoScale : pantLogoScale}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          if (activeLogoTarget === 'chest') updateChestScale(val);
                          else updatePantScale(val);
                        }}
                        className="w-full accent-emerald-500 cursor-pointer"
                      />
                    </div>

                    <div>
                      <span className="text-[11px] opacity-70 block mb-1.5">Logo Color</span>
                      <div className="flex items-center gap-2">
                        {['#ffffff', '#111111', '#ffd700', '#0047ab', '#e5373f'].map((c) => (
                          <button
                            key={c}
                            type="button"
                            onClick={() => setActiveTargetColor(c)}
                            style={{ backgroundColor: c }}
                            className={`w-6 h-6 rounded-full border-2 transition cursor-pointer ${getActiveTargetColor().toLowerCase() === c.toLowerCase()
                                ? 'border-emerald-400 scale-110 shadow-md'
                                : 'border-white/20 hover:scale-105'
                              }`}
                            title={c}
                          />
                        ))}
                        <input
                          type="color"
                          value={getActiveTargetColor()}
                          onChange={(e) => setActiveTargetColor(e.target.value)}
                          className="w-6 h-6 rounded-full border-0 p-0 cursor-pointer bg-transparent"
                          title="Custom Color"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : mode === 'swap' ? (
            <>
              {/* Multi-Swap Drafts Bar (up to 5 simultaneous swaps) */}
              <div className={`rounded-2xl border p-4 ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-white/10 bg-white/[0.02]'}`}>
                <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
                  <div className="flex items-center gap-2">
                    <span className={`text-[11px] font-bold uppercase tracking-wider ${isLight ? 'text-slate-900' : 'text-white'}`}>
                      Model Swap Drafts (Up to 5 Simultaneous Swaps)
                    </span>
                    <span className={`rounded-full px-2 py-0.5 text-[9px] font-bold border ${validSwapDrafts.length > 0
                      ? isLight ? 'bg-emerald-100 text-emerald-900 border-emerald-300' : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                      : isLight ? 'bg-gray-100 text-gray-600 border-gray-300' : 'bg-white/10 text-white/50 border-white/10'
                      }`}>
                      {validSwapDrafts.length}/{swapDrafts.length} Ready ({totalRequiredCredits} Credit{totalRequiredCredits > 1 ? 's' : ''})
                    </span>
                  </div>
                  {swapDrafts.length < 5 && (
                    <button
                      type="button"
                      onClick={addSwapDraft}
                      className="rounded-full border border-dashed border-[#e5373f] bg-[#e5373f]/10 px-3 py-1 text-[11px] font-bold text-[#e5373f] hover:bg-[#e5373f] hover:text-white transition"
                    >
                      + Add Draft ({swapDrafts.length + 1}/5)
                    </button>
                  )}
                </div>

                {/* Draft Selection Tabs */}
                <div className="flex items-center gap-2 flex-wrap">
                  {swapDrafts.map((draft, idx) => {
                    const isActive = activeSwapDraftIndex === idx;
                    const isComplete = Boolean(draft.source?.url && draft.target?.url);
                    return (
                      <div
                        key={draft.id}
                        className={`inline-flex items-center rounded-xl border p-1 transition-all ${isActive
                          ? 'border-[#e5373f] bg-[#e5373f]/15 ring-1 ring-[#e5373f]'
                          : isComplete
                            ? isLight ? 'border-emerald-300 bg-emerald-50' : 'border-emerald-500/30 bg-emerald-950/20'
                            : isLight ? 'border-gray-200 bg-gray-50' : 'border-white/10 bg-black/30'
                          }`}
                      >
                        <button
                          type="button"
                          onClick={() => switchSwapDraft(idx)}
                          className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold"
                        >
                          <span className={isActive ? 'text-[#e5373f] font-bold' : isLight ? 'text-gray-800' : 'text-white'}>
                            Draft {idx + 1}
                          </span>
                          {isComplete && <span className="text-[10px] text-emerald-500 font-bold">✓</span>}
                        </button>
                        {swapDrafts.length > 1 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeSwapDraft(idx);
                            }}
                            className="p-1 rounded-full text-red-400 hover:text-red-500 hover:bg-red-500/20"
                            title="Delete this draft"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
                <p className={`mt-2.5 text-[10px] ${isLight ? 'text-slate-600' : 'text-white/40'}`}>
                  Configure up to 5 model swaps. When you press Generate, all ready drafts render together (1 credit each for 1K).
                </p>
              </div>

              {/* SLOT 1: Kis Model ko change karna hai (Source Model / Original Outfit) */}
              <div className={`rounded-2xl border p-5 ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-white/10 bg-white/[0.02]'}`}>
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className={`text-[11px] font-bold uppercase tracking-[0.18em] ${isLight ? 'text-slate-900' : 'text-white'}`}>
                      1 &middot; Kis Model ko change karna hai (Draft {activeSwapDraftIndex + 1})
                    </h2>
                    <p className={`text-[10px] mt-0.5 ${isLight ? 'text-slate-800' : 'text-white/40'}`}>
                      Upload the photo/model whose body or outfit you want to keep while replacing the model/face
                    </p>
                  </div>
                  {(swapDrafts[activeSwapDraftIndex]?.source || swapSource) && (
                    <button
                      type="button"
                      onClick={() => selectSwapSource(null)}
                      className={`text-[11px] uppercase tracking-[0.14em] font-semibold ${isLight ? 'text-rose-700 hover:text-rose-900' : 'text-rose-400 hover:text-rose-300'}`}
                    >
                      Remove
                    </button>
                  )}
                </div>
                <input
                  ref={swapSourceInput}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const { dataUrl } = await compressImageForUpload(file);
                    selectSwapSource({ url: dataUrl, name: file.name });
                  }}
                />
                <button
                  type="button"
                  onClick={() => swapSourceInput.current?.click()}
                  className={`mt-4 flex w-full items-center gap-4 rounded-xl border border-dashed p-4 text-left transition ${isLight
                    ? 'border-gray-300 bg-gray-50/70 hover:bg-gray-100 hover:border-gray-400'
                    : 'border-white/15 hover:border-white/35'
                    }`}
                >
                  {(swapDrafts[activeSwapDraftIndex]?.source || swapSource) ? (
                    <img
                      src={(swapDrafts[activeSwapDraftIndex]?.source || swapSource)?.preview ?? (swapDrafts[activeSwapDraftIndex]?.source || swapSource)?.url}
                      alt="Source Model"
                      className="h-20 w-16 rounded-lg object-cover border-2 border-[#e5373f]"
                    />
                  ) : (
                    <span className={`grid h-20 w-16 place-items-center rounded-lg text-2xl ${isLight ? 'bg-gray-100 text-gray-500' : 'bg-white/5 text-white/30'}`}>+</span>
                  )}
                  <span className="text-sm">
                    <span className={`block font-semibold ${isLight ? 'text-slate-900' : 'text-white'}`}>
                      {(swapDrafts[activeSwapDraftIndex]?.source || swapSource)
                        ? (swapDrafts[activeSwapDraftIndex]?.source || swapSource)?.name
                        : `Choose Source Model for Draft ${activeSwapDraftIndex + 1}`}
                    </span>
                    <span className={`mt-1 block text-[11px] ${isLight ? 'text-slate-800' : 'text-white/40'}`}>
                      PNG, JPEG or WEBP &middot; Click to browse or replace photo
                    </span>
                  </span>
                </button>
              </div>

              {/* SLOT 2: Kis Model ke sath change karna hai (Target Model / Persona) */}
              <div className={`rounded-2xl border p-5 ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-white/10 bg-white/[0.02]'}`}>
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className={`text-[11px] font-bold uppercase tracking-[0.18em] ${isLight ? 'text-slate-900' : 'text-white'}`}>
                      2 &middot; Kis Model ke sath change karna hai (Draft {activeSwapDraftIndex + 1})
                    </h2>
                    <p className={`text-[10px] mt-0.5 ${isLight ? 'text-slate-800' : 'text-white/40'}`}>
                      Choose from library or upload the new model / face persona to swap in
                    </p>
                  </div>
                  <div className="flex items-center gap-3 text-[11px] uppercase tracking-[0.14em]">
                    <button
                      type="button"
                      onClick={() => setSwapTab('library')}
                      className={swapTab === 'library' ? (isLight ? 'text-slate-900 font-bold underline' : 'text-white font-bold') : (isLight ? 'text-slate-700 hover:text-slate-900' : 'text-white/40 hover:text-white')}
                    >
                      Library
                    </button>
                    <button
                      type="button"
                      onClick={() => setSwapTab('uploads')}
                      className={swapTab === 'uploads' ? (isLight ? 'text-slate-900 font-bold underline' : 'text-white font-bold') : (isLight ? 'text-slate-700 hover:text-slate-900' : 'text-white/40 hover:text-white')}
                    >
                      Uploads
                    </button>
                    <button
                      type="button"
                      onClick={() => swapTargetInput.current?.click()}
                      className="text-[#e5373f] hover:underline font-semibold"
                    >
                      + Upload Target
                    </button>
                  </div>
                </div>
                <input
                  ref={swapTargetInput}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const { dataUrl } = await compressImageForUpload(file);
                    selectSwapTarget({ url: dataUrl, name: file.name });
                  }}
                />

                {(swapDrafts[activeSwapDraftIndex]?.target || swapTarget) && (
                  <div className={`mt-4 flex items-center justify-between rounded-xl border p-2.5 ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/15 bg-white/[0.04]'}`}>
                    <div className="flex items-center gap-3">
                      <img
                        src={(swapDrafts[activeSwapDraftIndex]?.target || swapTarget)?.preview ?? (swapDrafts[activeSwapDraftIndex]?.target || swapTarget)?.url}
                        alt="Target Model"
                        className="h-14 w-11 rounded-md object-cover border-2 border-[#e5373f]"
                      />
                      <div className="text-xs">
                        <p className={`font-semibold ${isLight ? 'text-gray-900' : 'text-white'}`}>
                          Target Model Persona (Draft {activeSwapDraftIndex + 1})
                        </p>
                        <p className={isLight ? 'text-gray-500' : 'text-white/40'}>
                          {(swapDrafts[activeSwapDraftIndex]?.target || swapTarget)?.name}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => selectSwapTarget(null)}
                      className={`text-xs px-2.5 py-1 rounded-lg ${isLight ? 'text-rose-600 hover:bg-rose-50' : 'text-rose-400 hover:bg-rose-950/40'}`}
                    >
                      Remove
                    </button>
                  </div>
                )}

                <div className="mt-4 max-h-[360px] overflow-y-auto pr-1">
                  {swapTab === 'library' && (
                    <>
                      <SeasonDockFilter
                        tabs={modelCategoryTabs}
                        selectedId={modelCategoryFilter}
                        onSelect={setModelCategoryFilter}
                        isLight={isLight}
                        variant="swap"
                      />

                      {filteredCategories.length === 0 ? (
                        <div className={`text-center py-6 px-4 rounded-xl border border-dashed text-xs ${isLight ? 'border-gray-200 text-gray-500' : 'border-white/10 text-white/40'
                          }`}>
                          No models found under "{modelCategoryFilter}". Select "All" or upload models in the Admin panel.
                        </div>
                      ) : (
                        filteredCategories.map((group) => (
                          <div key={group.category} className="mb-4">
                            <p className={`mb-2 text-[10px] uppercase tracking-[0.18em] ${isLight ? 'text-gray-400' : 'text-white/35'}`}>{group.category}</p>
                            <div className="grid grid-cols-6 gap-2">
                              {group.items.map((item) => (
                                <button
                                  key={item.id}
                                  type="button"
                                  onClick={() => selectSwapTarget({ url: item.url, name: item.name })}
                                  className={`overflow-hidden rounded-md border transition ${(swapDrafts[activeSwapDraftIndex]?.target?.url || swapTarget?.url) === item.url
                                    ? 'border-[#e5373f] ring-1 ring-[#e5373f]'
                                    : (isLight ? 'border-gray-200 hover:border-gray-400' : 'border-transparent hover:border-white/30')
                                    }`}
                                >
                                  <img
                                    src={item.url}
                                    alt={item.name}
                                    loading="lazy"
                                    onError={(e) => {
                                      const el = e.currentTarget;
                                      if (item.id && !el.src.includes(`/models/${encodeURIComponent(item.id)}`)) {
                                        el.src = `/models/${encodeURIComponent(item.id)}`;
                                      } else {
                                        const parent = el.closest('button, div');
                                        if (parent) (parent as HTMLElement).style.display = 'none';
                                      }
                                    }}
                                    className="aspect-[3/4] w-full object-cover"
                                  />
                                </button>
                              ))}
                            </div>
                          </div>
                        ))
                      )}
                    </>
                  )}

                  {swapTab === 'uploads' &&
                    ((previousModelsList.length > 0 || uploads.length > 0) ? (
                      <div className="grid grid-cols-6 gap-2">
                        {(previousModelsList.length > 0 ? previousModelsList : uploads).map((item, idx) => (
                          <button
                            key={item.url || idx}
                            type="button"
                            onClick={() => selectSwapTarget({ url: item.url, name: item.name })}
                            className={`overflow-hidden rounded-md border transition ${(swapDrafts[activeSwapDraftIndex]?.target?.url || swapTarget?.url) === item.url
                              ? 'border-[#e5373f] ring-2 ring-[#e5373f]'
                              : (isLight ? 'border-gray-200 hover:border-gray-400' : 'border-transparent hover:border-white/30')
                              }`}
                          >
                            <img
                              src={normalizeStudioAssetUrl(item.url)}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              onError={(e) => handleLibraryImgError(e, item.url)}
                              className="aspect-[3/4] w-full object-cover"
                            />
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className={`py-6 text-center text-xs ${isLight ? 'text-gray-400' : 'text-white/35'}`}>No custom models uploaded yet.</p>
                    ))}
                </div>
              </div>

              {/* SLOT 3: Instructions */}
              <div className={`rounded-2xl border p-5 ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-white/10 bg-white/[0.02]'}`}>
                <div className="flex items-center justify-between">
                  <h2 className={`text-[11px] font-bold uppercase tracking-[0.2em] ${isLight ? 'text-slate-900' : 'text-white/60'}`}>
                    3 &middot; Swap Instructions (Optional)
                  </h2>
                </div>
                <textarea
                  value={swapPrompt}
                  onChange={(e) => {
                    setSwapPrompt(e.target.value);
                    setSwapDrafts((prev) =>
                      prev.map((d, i) => (i === activeSwapDraftIndex ? { ...d, prompt: e.target.value } : d))
                    );
                  }}
                  rows={3}
                  placeholder="e.g. Preserve garment texture and athletic posture, blend lighting naturally, high fidelity face swap"
                  className={`mt-3 w-full resize-y rounded-xl border p-3 text-xs focus:outline-none transition-colors ${isLight
                    ? 'bg-white border-gray-300 text-gray-900 placeholder:text-gray-400 focus:border-[#e5373f]'
                    : 'bg-black/40 border-white/10 text-white placeholder:text-white/25 focus:border-white/40'
                    }`}
                />
              </div>
            </>
          ) : (
            <>
              {/* Smart Garment Upload Block */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                    void handleMultipleFiles(e.dataTransfer.files, 'cloth');
                  }
                }}
                className={`rounded-2xl border p-5 ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-white/10 bg-white/[0.02]'}`}
              >
                <div className="flex items-center justify-between">
                  <h2 className={`text-[11px] font-bold uppercase tracking-[0.2em] ${isLight ? 'text-slate-900' : 'text-white/60'}`}>
                    1 · Garments
                  </h2>
                  {(classifiedGarments.length > 0 || cloth) && (
                    <button
                      type="button"
                      onClick={() => {
                        setCloth(null);
                        setSelectedClothes([]);
                        setClassifiedGarments([]);
                      }}
                      className={`text-[11px] uppercase tracking-[0.14em] font-semibold ${isLight ? 'text-rose-700 hover:text-rose-900' : 'text-white/40 hover:text-white'}`}
                    >
                      Clear All
                    </button>
                  )}
                </div>

                {/* Try-On Target Selector */}
                <div id="tryon-target-selector" className="mt-4 mb-3">
                  <div className="flex items-center justify-between mb-1.5">
                    <p className={`text-[10px] font-bold uppercase tracking-wider ${isLight ? 'text-slate-600' : 'text-white/40'}`}>
                      Try-On Outfit Target
                    </p>
                    <span className={`text-[9px] font-bold px-2 py-0.5 rounded-full border transition-all ${tryOnTarget === 'both'
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                        : tryOnTarget === 'lower'
                          ? 'border-sky-500/30 bg-sky-500/10 text-sky-400'
                          : tryOnTarget === 'upper'
                            ? 'border-purple-500/30 bg-purple-500/10 text-purple-400'
                            : 'border-amber-500/40 bg-amber-500/20 text-amber-300 font-bold animate-pulse'
                      }`}>
                      {tryOnTarget === 'both' ? '🥋 Full Outfit Selected' : tryOnTarget === 'lower' ? '👖 Lower (Pants) Selected' : tryOnTarget === 'upper' ? '👕 Upper Only Selected' : '⚠️ Mandatory: Select Outfit Target'}
                    </span>
                  </div>
                  <div className={`inline-flex rounded-xl border p-1 w-full ${isLight ? 'border-gray-200 bg-gray-100' : 'border-white/10 bg-black/40'}`}>
                    {([
                      { id: 'both', label: '🥋 Full Outfit', hint: 'Top + Bottom (Jacket + Pants together)' },
                      { id: 'upper', label: '👕 Upper Only', hint: 'Jacket, shirt, hoodie' },
                      { id: 'lower', label: '👖 Lower Only', hint: 'Pants, shorts' },
                    ] as { id: TryOnTarget; label: string; hint: string }[]).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleSetTryOnTarget(opt.id)}
                        title={opt.hint}
                        className={`flex-1 rounded-lg py-2 px-1 text-[10px] font-semibold transition-all text-center cursor-pointer ${tryOnTarget === opt.id
                          ? isLight ? 'bg-white text-slate-900 shadow-sm font-bold ring-1 ring-gray-200' : 'bg-white text-gray-900 font-bold shadow-sm'
                          : isLight ? 'text-gray-600 hover:text-gray-900' : 'text-white/50 hover:text-white'
                          }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  {tryOnTarget === 'upper' && bottomGarment && (
                    <div className="mt-2 rounded-lg p-2 bg-amber-500/15 border border-amber-500/30 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-[10px] text-amber-300 font-medium">
                        <span>⚠️</span>
                        <span>Pants uploaded, but Target is "Upper Only".</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleSetTryOnTarget('both')}
                        className="px-2 py-0.5 rounded text-[9px] font-bold bg-amber-500 text-black hover:bg-amber-400 shrink-0 cursor-pointer"
                      >
                        Switch to Full Outfit
                      </button>
                    </div>
                  )}
                  {tryOnTarget === 'both' && (
                    <p className={`mt-1.5 text-[10px] leading-relaxed ${isLight ? 'text-blue-700' : 'text-blue-300'}`}>
                      ✨ Full outfit: upload top + bottom garments. 1 credit per final image (backend chains 2 API calls automatically).
                    </p>
                  )}
                </div>

                <input
                  ref={clothInput}
                  type="file"
                  multiple
                  accept="image/*,.png,.jpg,.jpeg,.webp"
                  className="hidden"
                  onClick={(e) => { (e.target as HTMLInputElement).value = ''; }}
                  onChange={(e) => void handleMultipleFiles(e.target.files, 'cloth')}
                />

                {/* Classified Garments Grid */}
                {(classifiedGarments.length > 0 || cloth) ? (
                  <div className="mt-3 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className={`text-[11px] font-semibold ${isLight ? 'text-slate-700' : 'text-white/60'}`}>
                        {Math.max(classifiedGarments.length, cloth ? 1 : 0)} Garment{Math.max(classifiedGarments.length, cloth ? 1 : 0) > 1 ? 's' : ''} Uploaded · Auto-Classified
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setShowPhotoTour(true);
                            setTourStep(0);
                          }}
                          className="flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 px-2.5 py-0.5 text-[10px] font-bold text-amber-500 transition cursor-pointer"
                          title="Review garment photography guidelines"
                        >
                          📸 Photo Guidelines Tour
                        </button>
                        <button
                          type="button"
                          onClick={handleInitiateClothUpload}
                          disabled={uploading}
                          className="text-[11px] font-bold text-[#e5373f] hover:underline cursor-pointer"
                        >
                          + Add More
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {(classifiedGarments.length > 0 ? classifiedGarments : (cloth ? [{ url: cloth.url, preview: cloth.preview || cloth.url, name: cloth.name, role: 'top-front' as GarmentRole }] : [])).map((garment) => {
                        return (
                          <div key={garment.url} className={`group relative rounded-xl border overflow-hidden ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/15 bg-black/40'
                            }`}>
                            <div className="aspect-[3/4] relative bg-black/40 rounded-t-xl overflow-hidden">
                              <img src={resolveImageUrl(garment.preview ?? garment.url)} alt={garment.name} className="h-full w-full object-contain p-1" />
                              <div className="absolute top-1 right-1 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openZoomCropForGarment(garment);
                                  }}
                                  className="rounded-full bg-black/80 p-1 text-white hover:bg-black transition-colors"
                                  title="Zoom & Crop without blur (use this frame for generation)"
                                >
                                  <ZoomIn className="h-2.5 w-2.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={async (e) => {
                                    e.stopPropagation();
                                    const rot = await rotateImage(garment.preview ?? garment.url, 90);
                                    setClassifiedGarments((prev) =>
                                      prev.map((g) => (g.url === garment.url ? { ...g, url: rot.dataUrl, preview: rot.dataUrl } : g))
                                    );
                                    setSelectedClothes((prev) =>
                                      prev.map((c) => (c.url === garment.url ? { ...c, url: rot.dataUrl, preview: rot.dataUrl } : c))
                                    );
                                    setCloth((prev) => (prev && prev.url === garment.url ? { ...prev, url: rot.dataUrl, preview: rot.dataUrl } : prev));
                                  }}
                                  className="rounded-full bg-black/80 p-1 text-white hover:bg-black transition-colors"
                                  title="Rotate 90° clockwise"
                                >
                                  <RotateCw className="h-2.5 w-2.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => removeClassifiedGarment(garment.url)}
                                  className="rounded-full bg-red-600/90 p-1 text-white hover:bg-red-700 transition-colors"
                                  title="Remove"
                                >
                                  <X className="h-2.5 w-2.5" />
                                </button>
                              </div>
                            </div>
                            {/* Role badge + dropdown */}
                            <div className="p-1.5">
                              <p className="text-[9px] text-center truncate text-white/70 mb-1">{garment.name}</p>
                              <select
                                value={garment.role}
                                onChange={(e) => updateGarmentRole(garment.url, e.target.value as GarmentRole)}
                                className={`w-full rounded-lg border text-[9px] font-bold py-0.5 px-1 cursor-pointer ${isLight ? 'border-gray-200 bg-white text-gray-800' : 'border-white/10 bg-black/60 text-white'
                                  }`}
                                title="Specify garment view angle"
                              >
                                <option value="top-front">👕 Top Front</option>
                                <option value="top-back">🔄 Top Back</option>
                                <option value="bottom">👖 Bottom</option>
                                <option value="collar">👔 Collar / Neck</option>
                                <option value="logo">🔍 Logo / Brand Close-Up</option>
                                <option value="detail">✨ Fabric / Tag / Detail</option>
                                <option value="left-sleeve">👈 Left Sleeve</option>
                                <option value="right-sleeve">👉 Right Sleeve</option>
                                <option value="left-bottom">🩳 Left Bottom</option>
                                <option value="right-bottom">🩳 Right Bottom</option>
                                <option value="custom">✏️ Custom View…</option>
                              </select>
                              {garment.role === 'custom' && (
                                <input
                                  type="text"
                                  value={garment.customLabel || ''}
                                  onChange={(e) => updateGarmentCustomLabel(garment.url, e.target.value)}
                                  placeholder="e.g. Collar, Pocket"
                                  className={`mt-1 w-full rounded border px-1.5 py-0.5 text-[9px] ${isLight ? 'border-gray-200 bg-white text-gray-800' : 'border-white/15 bg-black/60 text-white'
                                    }`}
                                />
                              )}
                            </div>
                          </div>
                        );
                      })}

                      <button
                        type="button"
                        onClick={handleInitiateClothUpload}
                        disabled={uploading}
                        className={`flex aspect-[3/4] flex-col items-center justify-center rounded-xl border border-dashed p-2 text-center transition-colors ${isLight ? 'border-gray-300 bg-gray-50/70 hover:bg-gray-100 hover:border-gray-400' : 'border-white/20 bg-black/30 hover:border-white/40 hover:bg-black/50'
                          }`}
                      >
                        <span className={`text-xl mb-1 ${isLight ? 'text-slate-800' : 'text-white/40'}`}>+</span>
                        <span className={`text-[10px] font-semibold ${isLight ? 'text-slate-900' : 'text-white/70'}`}>Add More</span>
                        <span className={`text-[9px] ${isLight ? 'text-slate-600' : 'text-white/30'}`}>Any order/angle</span>
                      </button>
                    </div>

                    {/* Full Outfit Visual Pairing & Quick Swap */}
                    {tryOnTarget === 'both' && (
                      <div className={`rounded-2xl border p-3.5 space-y-3 ${isLight ? 'border-emerald-300 bg-emerald-50/70 text-slate-900' : 'border-emerald-500/30 bg-emerald-500/10 text-white'
                        }`}>
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold uppercase tracking-wider flex items-center gap-1.5">
                            ✨ Full Outfit Pair (1 Credit per Finished Model)
                          </span>
                          {classifiedGarments.length >= 2 && (
                            <button
                              type="button"
                              onClick={() => swapTopAndBottomGarments()}
                              className="rounded-full bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 py-1 text-[10px] font-bold transition flex items-center gap-1 shadow-sm"
                              title="Swap which image is Top vs Bottom"
                            >
                              ⇄ Swap Top & Bottom
                            </button>
                          )}
                        </div>

                        <div className="grid grid-cols-2 gap-2.5">
                          {/* Top Garment Card */}
                          <div className={`rounded-xl border p-2 flex items-center gap-2.5 ${isLight ? 'border-gray-200 bg-white' : 'border-white/10 bg-black/40'}`}>
                            {topFrontGarment ? (
                              <>
                                <img src={resolveImageUrl(topFrontGarment.preview ?? topFrontGarment.url)} alt="" className="h-12 w-10 rounded-lg object-cover shrink-0" />
                                <div className="min-w-0 flex-1">
                                  <span className="block text-[9px] font-bold uppercase text-emerald-600">👕 Top Garment</span>
                                  <p className="text-[10px] font-semibold truncate">{topFrontGarment.name}</p>
                                </div>
                              </>
                            ) : (
                              <div className="text-[10px] text-amber-500 font-medium p-1">⚠ Upload Top (Jacket/Shirt)</div>
                            )}
                          </div>

                          {/* Bottom Garment Card */}
                          <div className={`rounded-xl border p-2 flex items-center gap-2.5 ${isLight ? 'border-gray-200 bg-white' : 'border-white/10 bg-black/40'}`}>
                            {bottomGarment ? (
                              <>
                                <img src={resolveImageUrl(bottomGarment.preview ?? bottomGarment.url)} alt="" className="h-12 w-10 rounded-lg object-cover shrink-0" />
                                <div className="min-w-0 flex-1">
                                  <span className="block text-[9px] font-bold uppercase text-blue-600">👖 Bottom Garment</span>
                                  <p className="text-[10px] font-semibold truncate">{bottomGarment.name}</p>
                                </div>
                              </>
                            ) : (
                              <div className="text-[10px] text-amber-500 font-medium p-1">⚠ Upload Bottom (Pants)</div>
                            )}
                          </div>
                        </div>

                        <p className={`text-[10px] leading-relaxed ${isLight ? 'text-slate-600' : 'text-white/60'}`}>
                          Both garments will be combined onto every selected model automatically.
                          <br />
                          💡 <em>Tip for pants: Lay pants out full-length (showing both legs down to ankles) for full trousers rather than shorts.</em>
                        </p>
                      </div>
                    )}
                    {tryOnTarget === 'upper' && topBackGarment && topBackGarment.url !== topFrontGarment?.url && (
                      <p className={`text-[10px] ${isLight ? 'text-indigo-700' : 'text-indigo-300'}`}>
                        🔄 Back photo detected — will auto-use for back-angle poses in 5-Pose Sequence mode.
                      </p>
                    )}
                  </div>
                ) : (
                  <div
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      void handleMultipleFiles(e.dataTransfer.files, 'cloth');
                    }}
                  >
                    <div className="flex items-center justify-between mt-3 mb-1">
                      <span className={`text-[10px] font-bold uppercase tracking-wider ${isLight ? 'text-slate-600' : 'text-white/50'}`}>
                        Garment Photos
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setShowPhotoTour(true);
                          setTourStep(0);
                        }}
                        className="flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 px-2.5 py-0.5 text-[10px] font-bold text-amber-500 transition cursor-pointer"
                        title="Review garment photography guidelines"
                      >
                        📸 Photo Guidelines Tour
                      </button>
                    </div>

                    {/* Photoshoot Quota & Upload Allowance Info Card */}
                    {user && (() => {
                      const totalQuota = user.photoshoots || user.maxModels || 20;
                      const doneCount = typeof user.photoshootsDone === 'number' ? user.photoshootsDone : Math.floor((user.modelsGenerated || 0) / 5);
                      const leftCount = Math.max(0, totalQuota - doneCount);
                      return (
                        <div className={`mb-3 rounded-2xl border p-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5 text-xs ${isLight ? 'border-emerald-300 bg-emerald-50 text-emerald-950 shadow-sm' : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-200'
                          }`}>
                          <div className="flex items-center gap-2.5">
                            <span className="p-2 rounded-xl bg-emerald-500/20 text-emerald-400 shrink-0">
                              <Camera className="w-4 h-4" />
                            </span>
                            <div>
                              <p className="font-bold text-xs leading-tight flex items-center gap-2">
                                <span>📸 Photoshoot Quota: {leftCount} Left</span>
                                <span className="text-[10px] font-mono opacity-75">({doneCount} / {totalQuota} Finished)</span>
                              </p>
                              <p className="text-[11px] opacity-80 mt-0.5">
                                <strong>Unlimited Reference Uploads:</strong> You can upload any number of garment photos. Quota is only used when studio renders are generated.
                              </p>
                            </div>
                          </div>
                          <span className="text-[10px] uppercase tracking-wider font-bold px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 shrink-0">
                            {user.tier ? `${user.tier.toUpperCase()} QUOTA` : 'ACTIVE'}
                          </span>
                        </div>
                      );
                    })()}

                    <button
                      type="button"
                      onClick={handleInitiateClothUpload}
                      disabled={uploading}
                      className={`flex w-full items-center gap-4 rounded-xl border border-dashed p-4 text-left transition disabled:opacity-50 cursor-pointer ${isLight ? 'border-gray-300 bg-gray-50/70 hover:bg-gray-100 hover:border-gray-400' : 'border-white/15 hover:border-white/35'
                        }`}
                    >
                      {uploading && uploadProgress?.kind === 'cloth' ? (
                        <div className="flex items-center gap-3 w-full py-1">
                          <div className="h-6 w-6 animate-spin rounded-full border-2 border-[#e5373f] border-t-transparent" />
                          <div className="w-full max-w-[260px] mx-auto space-y-1">
                            <span className={`block font-semibold text-xs ${isLight ? 'text-slate-900' : 'text-white'}`}>
                              Uploading {uploadProgress.current} of {uploadProgress.total} garments ({uploadProgress.pct ?? Math.round((uploadProgress.current / (uploadProgress.total || 1)) * 100)}%)
                            </span>
                            <div className="w-full h-2 rounded-full bg-black/20 overflow-hidden">
                              <div
                                className="h-full bg-emerald-500 transition-all duration-150 ease-out"
                                style={{ width: `${Math.max(2, Math.min(100, uploadProgress.pct ?? Math.round((uploadProgress.current / (uploadProgress.total || 1)) * 100)))}%` }}
                              />
                            </div>
                            <span className={`block text-[10px] ${isLight ? 'text-slate-600' : 'text-white/50'}`}>
                              Auto-classifying each garment · Safe to switch tabs
                            </span>
                          </div>
                        </div>
                      ) : (
                        <>
                          <span className={`grid h-20 w-16 place-items-center rounded-lg text-2xl ${isLight ? 'bg-gray-100 text-gray-500' : 'bg-white/5 text-white/30'}`}>+</span>
                          <span className="text-sm">
                            <span className={`block font-semibold ${isLight ? 'text-slate-900' : 'text-white'}`}>
                              Upload garment photos (any number, any order)
                            </span>
                            <span className={`mt-1 block text-[11px] ${isLight ? 'text-slate-800' : 'text-white/40'}`}>
                              Front, back, top, bottom — upload all photos, system auto-classifies · PNG, JPEG, WEBP
                            </span>
                          </span>
                        </>
                      )}
                    </button>
                  </div>
                )}

                {/* Saved Outfit Sets Archive */}
                {uploadSets.length > 0 && (
                  <div className="mt-4 pt-3 border-t border-white/10">
                    <div className="flex items-center justify-between mb-2.5">
                      <span className={`text-[11px] font-bold uppercase tracking-wider flex items-center gap-1.5 ${isLight ? 'text-slate-700' : 'text-white/70'}`}>
                        <span>📁 Saved Sets Archive ({uploadSets.length})</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setPageView('my-sets')}
                        className="text-[10px] font-bold text-[#e5373f] hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <span>Manage Sets</span>
                        <span>&rarr;</span>
                      </button>
                    </div>
                    <div className="flex gap-2.5 overflow-x-auto pb-2 no-scrollbar">
                      {uploadSets.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => handleUseSet(s)}
                          className={`card-lift-glow shrink-0 w-32 rounded-xl border p-2 text-left cursor-pointer group ${isLight
                            ? 'border-gray-200 bg-white hover:border-[#e5373f] hover:shadow-sm'
                            : 'border-white/15 bg-black/40 hover:border-[#e5373f]'
                            }`}
                          title={`Load Set #${s.setNumber}: ${s.clothName || 'Garment'} + ${s.modelName || 'Model'}`}
                        >
                          <div className="flex items-center justify-between text-[9px] font-bold text-[#e5373f] mb-1">
                            <span>Set #{s.setNumber}</span>
                            <span className="text-[8px] opacity-60 font-normal">1-Click</span>
                          </div>
                          <div className="grid grid-cols-2 gap-1 rounded-lg overflow-hidden bg-black/40">
                            {s.clothUrl ? (
                              <img src={s.clothUrl} alt="" className="aspect-[3/4] w-full object-cover" />
                            ) : (
                              <div className="aspect-[3/4] bg-white/5 flex items-center justify-center text-[10px]">👕</div>
                            )}
                            {s.modelUrl ? (
                              <img src={s.modelUrl} alt="" className="aspect-[3/4] w-full object-cover" />
                            ) : (
                              <div className="aspect-[3/4] bg-white/5 flex items-center justify-center text-[10px]">👤</div>
                            )}
                          </div>
                          <p className="text-[9px] truncate opacity-70 mt-1 font-medium">{s.clothName || 'Garment'}</p>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Quick Pick from Previous Clothes */}
                {previousGarmentsList.length > 0 && (
                  <div className="mt-4 pt-3 border-t border-white/10">
                    <div className="flex items-center justify-between mb-2.5">
                      <span className={`text-[11px] font-bold uppercase tracking-wider ${isLight ? 'text-slate-700' : 'text-white/70'}`}>
                        ⚡ Previous Garments Library ({previousGarmentsList.length})
                      </span>
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              localStorage.removeItem('sn_broken_urls');
                              setBrokenImageUrls(new Set());
                              await api.cleanUserCache().catch(() => { });
                              void loadUploads();
                              alert('Dead image cache refreshed.');
                            } catch {
                              alert('Cache refreshed.');
                            }
                          }}
                          className={`text-[10px] flex items-center gap-1 transition cursor-pointer ${isLight ? 'text-gray-500 hover:text-gray-900' : 'text-white/50 hover:text-white'
                            }`}
                          title="Purge dead/broken cached images"
                        >
                          <RefreshCw className="w-2.5 h-2.5" />
                          <span>Clean Cache</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowAllGarmentsModal(true)}
                          className="text-[10px] font-bold text-[#e5373f] hover:underline flex items-center gap-1 cursor-pointer"
                        >
                          <span>Browse Full Library ({previousGarmentsList.length})</span>
                          <span>&rarr;</span>
                        </button>
                      </div>
                    </div>
                    <div className="flex gap-2.5 overflow-x-auto pb-2 no-scrollbar">
                      {previousGarmentsList.map((item, idx) => {
                        const isSelected = classifiedGarments.some((g) => g.url === item.url) || cloth?.url === item.url;
                        return (
                          <div key={item.url || idx} className="relative shrink-0 group">
                            <button
                              type="button"
                              onClick={() => {
                                const pick = { url: item.url, preview: item.url, name: item.name };
                                addClassifiedGarment(pick);
                                setCloth(pick);
                              }}
                              className={`card-lift-glow w-20 h-28 sm:w-24 sm:h-32 rounded-2xl border overflow-hidden relative text-left cursor-pointer ${isSelected
                                ? 'border-[#e5373f] ring-2 ring-[#e5373f]/60 shadow-lg scale-105'
                                : isLight ? 'border-gray-200 bg-white hover:border-[#e5373f]' : 'border-white/15 bg-black/40 hover:border-[#e5373f]'
                                }`}
                              title={`Select ${item.name}`}
                            >
                              <img
                                src={normalizeStudioAssetUrl(item.url)}
                                alt={item.name}
                                loading="lazy"
                                decoding="async"
                                onError={(e) => handleLibraryImgError(e, item.url)}
                                className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                              />
                              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/40 to-transparent p-1.5 pt-4">
                                <p className="text-[10px] font-bold text-white truncate text-center leading-tight">{item.name}</p>
                              </div>
                              <span className={`absolute top-1.5 right-1.5 w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-bold transition-opacity ${isSelected ? 'bg-emerald-600 text-white opacity-100 shadow' : 'bg-black/60 text-white opacity-0 group-hover:opacity-100'
                                }`}>
                                {isSelected ? '✓' : '+'}
                              </span>
                            </button>
                            {item.id && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleDeleteUpload(item.id, item.url);
                                }}
                                className="absolute top-1.5 left-1.5 w-5 h-5 rounded-full bg-black/75 text-white/80 hover:bg-red-600 hover:text-white flex items-center justify-center text-[10px] font-bold opacity-0 group-hover:opacity-100 transition-opacity shadow cursor-pointer z-10"
                                title="Delete uploaded garment"
                              >
                                ×
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Full Garments Library Modal */}
                {showAllGarmentsModal && (
                  <div
                    className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-4"
                    onClick={() => setShowAllGarmentsModal(false)}
                  >
                    <div
                      className={`w-full max-w-4xl h-[85vh] max-h-[85vh] rounded-3xl border p-6 flex flex-col shadow-2xl ${isLight ? 'bg-white border-gray-200 text-gray-900' : 'bg-[#121316] border-white/10 text-white'
                        }`}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className={`shrink-0 flex items-center justify-between pb-4 border-b ${isLight ? 'border-gray-200' : 'border-white/10'}`}>
                        <div className="flex items-center gap-2.5">
                          <span className="p-2 rounded-xl bg-[#e5373f]/15 text-[#e5373f]">
                            <Layers className="w-5 h-5" />
                          </span>
                          <div>
                            <h3 className="text-base font-bold">Garments Library ({previousGarmentsList.length} Items)</h3>
                            <p className="text-xs opacity-60">Browse and select any studio garment for your photoshoot render</p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowAllGarmentsModal(false)}
                          className={`p-2 rounded-xl transition cursor-pointer ${isLight ? 'hover:bg-gray-100 text-gray-600 hover:text-gray-900' : 'hover:bg-white/10 text-white/70 hover:text-white'}`}
                        >
                          <X className="w-5 h-5" />
                        </button>
                      </div>

                      <div className="shrink-0 py-3">
                        <input
                          type="text"
                          value={garmentSearchQuery}
                          onChange={(e) => setGarmentSearchQuery(e.target.value)}
                          placeholder="Search garment by name or keyword..."
                          className={`w-full rounded-xl border px-3.5 py-2 text-xs focus:outline-none ${isLight ? 'bg-gray-100 border-gray-300 text-gray-900 focus:bg-white' : 'bg-black/40 border-white/10 text-white focus:border-white/30'
                            }`}
                        />
                      </div>

                      <div className="flex-1 min-h-0 overflow-y-auto pr-1 py-2">
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                          {previousGarmentsList
                            .filter((g) => !garmentSearchQuery.trim() || g.name.toLowerCase().includes(garmentSearchQuery.toLowerCase()))
                            .map((item, idx) => {
                              const isSelected = classifiedGarments.some((g) => g.url === item.url) || cloth?.url === item.url;
                              return (
                                <button
                                  key={item.url || idx}
                                  type="button"
                                  onClick={() => {
                                    const pick = { url: item.url, preview: item.url, name: item.name };
                                    addClassifiedGarment(pick);
                                    setCloth(pick);
                                    setShowAllGarmentsModal(false);
                                  }}
                                  className={`block relative w-full aspect-[3/4] rounded-2xl border overflow-hidden group transition text-left cursor-pointer ${isSelected
                                    ? 'border-[#e5373f] ring-2 ring-[#e5373f]/60 shadow-lg scale-[1.02]'
                                    : isLight ? 'border-gray-200 bg-gray-100 hover:border-[#e5373f]' : 'border-white/15 bg-black/40 hover:border-[#e5373f]'
                                    }`}
                                >
                                  <img
                                    src={normalizeStudioAssetUrl(item.url)}
                                    alt={item.name}
                                    loading="lazy"
                                    decoding="async"
                                    onError={(e) => handleLibraryImgError(e, item.url)}
                                    className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                                  />
                                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/40 to-transparent p-2 pt-4">
                                    <p className="text-[11px] font-bold text-white truncate text-center">{item.name}</p>
                                  </div>
                                  {isSelected && (
                                    <span className="absolute top-2 right-2 w-5 h-5 rounded-full bg-emerald-600 text-white flex items-center justify-center text-xs font-bold shadow">
                                      ✓
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Precision Garment Color Matching */}
              <div className={`rounded-2xl border p-4 ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-white/10 bg-white/[0.02]'}`}>
                <div className="flex items-center justify-between">
                  <h2 className={`text-xs font-medium tracking-normal ${isLight ? 'text-slate-900' : 'text-white/70'}`}>
                    Fabric Color / Dye Code
                  </h2>
                  {garmentColor && (
                    <button
                      type="button"
                      onClick={() => setGarmentColor('')}
                      className="text-[10px] font-bold text-red-400 hover:underline"
                    >
                      Reset
                    </button>
                  )}
                </div>
                <p className={`mt-0.5 text-[10px] ${isLight ? 'text-slate-800' : 'text-white/40'}`}>
                  Match exact kit shade to prevent color distortion or bleeding during generation.
                </p>
                <div className="mt-3 flex items-center gap-2">
                  <input
                    type="color"
                    value={garmentColor.startsWith('#') && garmentColor.length === 7 ? garmentColor : '#e5373f'}
                    onChange={(e) => setGarmentColor(e.target.value)}
                    className="h-8 w-8 cursor-pointer rounded-lg border-0 bg-transparent p-0"
                    title="Pick exact fabric color"
                  />
                  <input
                    type="text"
                    value={garmentColor}
                    onChange={(e) => setGarmentColor(e.target.value)}
                    placeholder="e.g. #E5373F or Crimson Red, Navy Blue..."
                    className={`flex-1 rounded-xl border px-3 py-1.5 text-xs focus:outline-none ${isLight
                      ? 'border-gray-300 bg-white text-gray-900 placeholder:text-gray-400 focus:border-[#e5373f]'
                      : 'border-white/10 bg-black/40 text-white placeholder:text-white/30'
                      }`}
                  />
                </div>
                {/* Athletic Quick Swatches */}
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  {[
                    { name: 'Crimson Red', hex: '#E5373F' },
                    { name: 'Deep Navy', hex: '#0A192F' },
                    { name: 'Jet Black', hex: '#111111' },
                    { name: 'Optic White', hex: '#FFFFFF' },
                    { name: 'Royal Blue', hex: '#1D4ED8' },
                    { name: 'Neon Lime', hex: '#84CC16' },
                    { name: 'Gold', hex: '#EAB308' },
                    { name: 'Orange', hex: '#EA580C' },
                  ].map((sw) => (
                    <button
                      key={sw.name}
                      type="button"
                      onClick={() => setGarmentColor(`${sw.name} (${sw.hex})`)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] transition-all ${garmentColor.includes(sw.hex)
                        ? 'border-[#e5373f] bg-[#e5373f]/20 font-bold'
                        : isLight
                          ? 'border-gray-300 bg-white text-gray-900 hover:border-gray-400'
                          : 'border-white/10 bg-black/30 text-white/70 hover:border-white/30'
                        }`}
                    >
                      <span className="h-2.5 w-2.5 rounded-full border border-black/20" style={{ backgroundColor: sw.hex }} />
                      <span>{sw.name}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Model Selection Block */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                    void handleMultipleFiles(e.dataTransfer.files, 'model');
                  }
                }}
                className={`rounded-2xl border p-5 ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-white/10 bg-white/[0.02]'}`}
              >
                <div className="flex items-center justify-between">
                  <h2 className={`text-[11px] font-bold uppercase tracking-[0.2em] ${isLight ? 'text-slate-900' : 'text-white/60'}`}>2 &middot; Model</h2>
                  <div className="flex items-center gap-3 text-[11px] uppercase tracking-[0.14em]">
                    {(model || selectedModels.length > 0) && (
                      <button
                        type="button"
                        onClick={() => {
                          setModel(null);
                          setSelectedModels([]);
                        }}
                        className={`font-semibold hover:underline ${isLight ? 'text-rose-700 hover:text-rose-900' : 'text-white/40 hover:text-white'}`}
                      >
                        Clear All
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setTab('library')}
                      className={tab === 'library' ? (isLight ? 'text-slate-900 font-bold underline' : 'text-white font-bold') : (isLight ? 'text-slate-700 hover:text-slate-900' : 'text-white/40 hover:text-white')}
                    >
                      Library
                    </button>
                    <button
                      type="button"
                      onClick={() => setTab('uploads')}
                      className={tab === 'uploads' ? (isLight ? 'text-slate-900 font-bold underline' : 'text-white font-bold') : (isLight ? 'text-slate-700 hover:text-slate-900' : 'text-white/40 hover:text-white')}
                    >
                      Uploads
                    </button>
                    <button
                      type="button"
                      onClick={() => setTab('sets')}
                      className={tab === 'sets' ? (isLight ? 'text-slate-900 font-bold underline' : 'text-white font-bold') : (isLight ? 'text-slate-700 hover:text-slate-900' : 'text-white/40 hover:text-white')}
                    >
                      Saved Sets ({uploadSets.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => modelInput.current?.click()}
                      disabled={uploading}
                      className="text-[#e5373f] hover:underline disabled:opacity-30 font-semibold"
                    >
                      + Upload Models
                    </button>
                  </div>
                </div>
                <input
                  ref={modelInput}
                  type="file"
                  multiple
                  accept="image/*,.png,.jpg,.jpeg,.webp"
                  className="hidden"
                  onClick={(e) => { (e.target as HTMLInputElement).value = ''; }}
                  onChange={(e) => void handleMultipleFiles(e.target.files, 'model')}
                />

                {uploading && uploadProgress?.kind === 'model' && (
                  <div className="mt-3 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-400 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold">Uploading {uploadProgress.current} of {uploadProgress.total} model images…</span>
                      <span className="font-bold tabular-nums">{uploadProgress.pct ?? Math.round((uploadProgress.current / (uploadProgress.total || 1)) * 100)}%</span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-black/25 overflow-hidden">
                      <div
                        className="h-full bg-amber-400 transition-all duration-150 ease-out"
                        style={{ width: `${Math.max(2, Math.min(100, uploadProgress.pct ?? Math.round((uploadProgress.current / (uploadProgress.total || 1)) * 100)))}%` }}
                      />
                    </div>
                  </div>
                )}

                {/* Multi-Model Selector Grid (when multiple models uploaded or selected) */}
                {selectedModels.length > 1 ? (
                  <div className="mt-4 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className={`text-[11px] font-semibold ${isLight ? 'text-slate-800' : 'text-white/70'}`}>
                        {selectedModels.length} Models Selected &middot; Click to set Active Try-On
                      </span>
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedModels([]);
                            setModel(null);
                          }}
                          className={`text-[11px] font-medium hover:underline ${isLight ? 'text-slate-500 hover:text-slate-700' : 'text-white/50 hover:text-white'}`}
                        >
                          Clear All
                        </button>
                        <button
                          type="button"
                          onClick={() => modelInput.current?.click()}
                          disabled={uploading}
                          className="text-[11px] font-bold text-[#e5373f] hover:underline"
                        >
                          + Add More Models
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      {selectedModels.map((item, idx) => {
                        const isCurrent = model?.url === item.url;
                        return (
                          <div
                            key={idx}
                            onClick={() => setModel(item)}
                            className={`group relative aspect-[3/4] overflow-hidden rounded-xl border transition-all cursor-pointer ${isCurrent
                              ? 'border-[#e5373f] ring-2 ring-[#e5373f] shadow-md scale-[1.02]'
                              : isLight
                                ? 'border-gray-200 bg-gray-50 hover:border-gray-400'
                                : 'border-white/15 bg-black/40 hover:border-white/30'
                              }`}
                          >
                            <img src={resolveImageUrl(item.preview ?? item.url)} alt={item.name} className="h-full w-full object-contain p-1" />
                            <span className={`absolute top-1.5 left-1.5 rounded px-1.5 py-0.5 text-[9px] font-bold ${isCurrent ? 'bg-[#e5373f] text-white shadow' : 'bg-black/75 text-white/90'
                              }`}>
                              {isCurrent ? 'Active Try-On' : `Model ${idx + 1}`}
                            </span>
                            <div className="absolute top-1.5 right-1.5 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openZoomCropForModel(item, idx);
                                }}
                                className="rounded-full bg-black/80 p-1 text-white hover:bg-black transition-colors"
                                title="Zoom & Crop without blur (use this frame for generation)"
                              >
                                <ZoomIn className="h-2.5 w-2.5" />
                              </button>
                              <button
                                type="button"
                                onClick={async (e) => {
                                  e.stopPropagation();
                                  const rot = await rotateImage(item.preview ?? item.url, 90);
                                  setSelectedModels((prev) =>
                                    prev.map((m, i) => (i === idx ? { ...m, url: rot.dataUrl, preview: rot.dataUrl } : m))
                                  );
                                  setModel((prev) => (prev && prev.url === item.url ? { ...prev, url: rot.dataUrl, preview: rot.dataUrl } : prev));
                                }}
                                className="rounded-full bg-black/80 p-1 text-white hover:bg-black transition-colors"
                                title="Rotate 90° clockwise"
                              >
                                <RotateCw className="h-2.5 w-2.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  removeSelectedModel(idx);
                                }}
                                className="rounded-full bg-red-600/90 p-1 text-white hover:bg-red-700 transition-colors"
                                title="Remove model"
                              >
                                <X className="h-2.5 w-2.5" />
                              </button>
                            </div>
                            <p className="absolute bottom-0 inset-x-0 bg-black/80 px-1.5 py-1 text-[9px] text-white truncate text-center font-medium">
                              {item.name}
                            </p>
                          </div>
                        );
                      })}

                      <button
                        type="button"
                        onClick={() => modelInput.current?.click()}
                        disabled={uploading}
                        className={`flex aspect-[3/4] flex-col items-center justify-center rounded-xl border border-dashed p-2 text-center transition-colors ${isLight
                          ? 'border-gray-300 bg-gray-50/70 hover:bg-gray-100 hover:border-gray-400'
                          : 'border-white/20 bg-black/30 hover:border-white/40 hover:bg-black/50'
                          }`}
                      >
                        <span className={`text-xl mb-1 ${isLight ? 'text-slate-800' : 'text-white/40'}`}>+</span>
                        <span className={`text-[10px] font-semibold ${isLight ? 'text-slate-900' : 'text-white/70'}`}>+ Add More</span>
                        <span className={`text-[9px] ${isLight ? 'text-slate-700' : 'text-white/30'}`}>Models</span>
                      </button>
                    </div>
                  </div>
                ) : model ? (
                  <div className={`mt-4 flex items-center justify-between rounded-xl border p-2.5 ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/15 bg-white/[0.04]'}`}>
                    <div className="flex items-center gap-3">
                      <img src={resolveImageUrl(model.preview ?? model.url)} alt="" className="h-14 w-11 rounded-md object-contain bg-black/40 p-0.5" />
                      <div className="text-xs">
                        <p className={`font-semibold ${isLight ? 'text-slate-900' : 'text-white'}`}>Selected Model</p>
                        <p className={isLight ? 'text-slate-800' : 'text-white/40'}>{model.name}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openZoomCropForModel(model)}
                        className="p-1.5 rounded-lg hover:bg-black/10 dark:hover:bg-white/10 text-slate-700 dark:text-white/80 transition-colors"
                        title="Zoom & Crop without blur (use this frame for generation)"
                      >
                        <ZoomIn className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const rot = await rotateImage(model.preview ?? model.url, 90);
                          setModel((prev) => (prev ? { ...prev, url: rot.dataUrl, preview: rot.dataUrl } : null));
                          setSelectedModels((prev) =>
                            prev.map((m) => (m.url === model.url ? { ...m, url: rot.dataUrl, preview: rot.dataUrl } : m))
                          );
                        }}
                        className="p-1.5 rounded-lg hover:bg-black/10 dark:hover:bg-white/10 text-slate-700 dark:text-white/80 transition-colors"
                        title="Rotate 90° clockwise"
                      >
                        <RotateCw className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setModel(null);
                          setSelectedModels([]);
                        }}
                        className="p-1.5 rounded-lg hover:bg-red-500/20 text-red-500 transition-colors"
                        title="Deselect model"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ) : null}


                {/* Athlete Sports Equipment & Prop Preservation Notice */}
                {effectiveModels.length > 0 && (
                  <div className={`mt-3 rounded-xl border p-2.5 text-[11px] leading-relaxed flex items-start gap-2 ${isLight ? 'border-[#264173] bg-[#0f1f3d] text-[#eef4ff]' : 'border-amber-500/20 bg-amber-500/10 text-amber-200'
                    }`}>
                    <span className="text-sm shrink-0">🏀</span>
                    <div>
                      <span className="font-bold">Athletic Prop & Pose Guide:</span>
                      <p className="mt-0.5 text-[10px] opacity-90">
                        Props held at the <strong>knee, hip, side, or floor</strong> (like the sitting athlete) are 100% preserved. If a ball is held <strong>directly covering the chest/stomach</strong>, virtual try-on replaces that area with the new jacket. To swap models while keeping a chest-held ball 100% intact, use <strong>Model Swap</strong> mode.
                      </p>
                    </div>
                  </div>
                )}

                <div className="mt-4 max-h-[380px] overflow-y-auto pr-1">
                  {tab === 'library' && (
                    <>
                      <div className="mb-3.5 flex flex-wrap items-center gap-1.5 border-b pb-2.5 border-white/10">
                        <span className={`text-[10px] font-bold uppercase tracking-wider mr-1 ${isLight ? 'text-gray-500' : 'text-white/40'}`}>
                          Season:
                        </span>
                        {modelCategoryTabs.map((ct) => {
                          const isSelected = modelCategoryFilter === ct.id;
                          return (
                            <button
                              key={ct.id}
                              type="button"
                              onClick={() => setModelCategoryFilter(ct.id)}
                              className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${isSelected
                                  ? 'bg-[#e5373f] text-white shadow-sm'
                                  : isLight
                                    ? 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                                    : 'bg-white/5 text-white/70 hover:bg-white/10 hover:text-white'
                                }`}
                            >
                              {ct.label}
                            </button>
                          );
                        })}
                      </div>

                      {filteredCategories.length === 0 ? (
                        <div className={`text-center py-6 px-4 rounded-xl border border-dashed text-xs ${isLight ? 'border-gray-200 text-gray-500' : 'border-white/10 text-white/40'
                          }`}>
                          No models found under "{modelCategoryFilter}". Select "All" or upload models in the Admin panel.
                        </div>
                      ) : (
                        filteredCategories.map((group) => (
                          <div key={group.category} className="mb-4">
                            <p className={`mb-2 text-[10px] uppercase tracking-[0.18em] ${isLight ? 'text-gray-400' : 'text-white/35'}`}>{group.category}</p>
                            <div className="grid grid-cols-6 gap-2">
                              {group.items.map((item) => {
                                const isSelected =
                                  selectedModels.some((p) => p && p.url === item.url) ||
                                  model?.url === item.url;
                                return (
                                  <div key={item.id} className="relative group">
                                    <button
                                      type="button"
                                      onClick={() => toggleModelSelection({ url: item.url, name: item.name })}
                                      onDoubleClick={() => setModelLightboxItem({ url: item.url, name: item.name, id: item.id } as any)}
                                      title="Single click to select · Double click to view large"
                                      className={`card-lift-glow w-full relative overflow-hidden rounded-md border cursor-pointer ${isSelected
                                        ? 'border-[#e5373f] ring-2 ring-[#e5373f]'
                                        : isLight
                                          ? 'border-gray-200 hover:border-gray-400'
                                          : 'border-transparent hover:border-white/30'
                                        }`}
                                    >
                                      <img
                                        src={getThumbnailUrl(item.url, 400)}
                                        alt={item.name}
                                        loading="lazy"
                                        decoding="async"
                                        onError={(e) => {
                                          const el = e.currentTarget;
                                          const fallbackPath = item.id
                                            ? `/models/${item.id.split('/').map(encodeURIComponent).join('/')}`
                                            : '';
                                          if (fallbackPath && !el.src.includes(fallbackPath)) {
                                            el.src = fallbackPath;
                                          } else {
                                            const parent = el.closest('button, div');
                                            if (parent) (parent as HTMLElement).style.display = 'none';
                                          }
                                        }}
                                        className="aspect-[3/4] w-full object-cover"
                                      />
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        ))
                      )}
                    </>
                  )}

                  {tab === 'uploads' &&
                    ((previousModelsList.length > 0 || uploads.length > 0) ? (
                      <div className="grid grid-cols-6 gap-2">
                        {(previousModelsList.length > 0 ? previousModelsList : uploads).map((item, idx) => {
                          const isSelected =
                            selectedModels.some((p) => p && p.url === item.url) ||
                            model?.url === item.url;
                          return (
                            <div key={item.url || idx} className="relative group">
                              <button
                                type="button"
                                onClick={() => toggleModelSelection({ url: item.url, name: item.name })}
                                className={`card-lift-glow w-full relative overflow-hidden rounded-md border ${isSelected
                                  ? 'border-[#e5373f] ring-2 ring-[#e5373f]'
                                  : isLight
                                    ? 'border-gray-200 hover:border-gray-400'
                                    : 'border-transparent hover:border-white/30'
                                  }`}
                              >
                                <img
                                  src={normalizeStudioAssetUrl(item.url)}
                                  alt=""
                                  loading="lazy"
                                  decoding="async"
                                  onError={(e) => handleLibraryImgError(e, item.url)}
                                  className="aspect-[3/4] w-full object-cover"
                                />
                                {isSelected && (
                                  <span className="absolute top-1 right-1 rounded-full bg-[#e5373f] text-white w-4 h-4 flex items-center justify-center text-[10px] font-bold shadow">
                                    ✓
                                  </span>
                                )}
                              </button>
                              {item.id && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleDeleteUpload(item.id, item.url);
                                  }}
                                  className="absolute top-1 left-1 w-4 h-4 rounded-full bg-black/75 text-white/80 hover:bg-red-600 hover:text-white flex items-center justify-center text-[9px] font-bold opacity-0 group-hover:opacity-100 transition-opacity shadow cursor-pointer z-10"
                                  title="Delete uploaded model"
                                >
                                  ×
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className={`py-6 text-center text-xs ${isLight ? 'text-gray-400' : 'text-white/35'}`}>No custom models uploaded yet.</p>
                    ))}

                  {tab === 'sets' &&
                    (uploadSets.length > 0 ? (
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                        {uploadSets.map((s) => {
                          const isSelected =
                            selectedModels.some((p) => p && p.url === s.modelUrl) ||
                            model?.url === s.modelUrl;
                          return (
                            <div
                              key={s.id}
                              className={`rounded-xl border p-2.5 transition-all text-left ${isSelected
                                ? 'border-[#e5373f] ring-2 ring-[#e5373f]/60 bg-[#e5373f]/5'
                                : isLight
                                  ? 'border-gray-200 bg-white hover:border-[#e5373f]'
                                  : 'border-white/10 bg-black/40 hover:border-[#e5373f]'
                                }`}
                            >
                              <div className="flex items-center justify-between text-[9px] font-bold text-[#e5373f] mb-1.5">
                                <span>Set #{s.setNumber}</span>
                                <button
                                  type="button"
                                  onClick={() => handleUseSet(s)}
                                  className="px-2 py-0.5 rounded bg-[#e5373f] text-white hover:bg-[#d42d35] text-[9px] font-bold shadow-xs cursor-pointer"
                                  title="Load both garment and model into studio"
                                >
                                  Load Set
                                </button>
                              </div>
                              <div className="grid grid-cols-2 gap-1.5 rounded-lg overflow-hidden bg-black/40 mb-1.5">
                                {s.clothUrl ? (
                                  <div className="relative">
                                    <img src={s.clothUrl} alt="Garment" className="aspect-[3/4] w-full object-cover" />
                                    <span className="absolute bottom-0 inset-x-0 bg-black/70 text-[8px] text-white text-center py-0.5 truncate px-0.5">Cloth</span>
                                  </div>
                                ) : (
                                  <div className="aspect-[3/4] flex items-center justify-center text-[10px] text-white/40">No Cloth</div>
                                )}
                                {s.modelUrl ? (
                                  <div
                                    onClick={() => {
                                      handleModelSelect({ url: s.modelUrl, name: s.modelName || 'Set Model' });
                                    }}
                                    className="relative cursor-pointer hover:opacity-90 transition-opacity"
                                    title="Click to select this model"
                                  >
                                    <img src={s.modelUrl} alt="Model" className="aspect-[3/4] w-full object-cover" />
                                    <span className="absolute bottom-0 inset-x-0 bg-[#e5373f]/80 text-[8px] text-white text-center py-0.5 font-bold">Pick Model</span>
                                  </div>
                                ) : (
                                  <div className="aspect-[3/4] flex items-center justify-center text-[10px] text-white/40">No Model</div>
                                )}
                              </div>
                              <p className="text-[10px] font-semibold truncate">{s.clothName || 'Garment'} + {s.modelName || 'Model'}</p>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className={`py-8 text-center rounded-xl border border-dashed ${isLight ? 'border-gray-200 text-gray-500' : 'border-white/10 text-white/40'}`}>
                        <Folder className="h-6 w-6 mx-auto mb-1 opacity-40" />
                        <p className="text-xs font-semibold">No saved outfit sets found.</p>
                        <p className="text-[10px] opacity-70 mt-0.5">Go to "My Sets" tab at top or save an outfit to quickly access sets here.</p>
                      </div>
                    ))}
                </div>
              </div>

              {/* Instructions Block */}
              <div className={`rounded-2xl border p-5 ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-white/10 bg-white/[0.02]'}`}>
                <div className="flex items-center justify-between gap-2">
                  <h2 className={`text-[11px] font-bold uppercase tracking-[0.2em] ${isLight ? 'text-slate-900' : 'text-white/60'}`}>3 &middot; Instructions</h2>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={aiEnhancing}
                      onClick={async () => {
                        if (!user) {
                          window.location.href = '/login?next=' + encodeURIComponent(window.location.pathname + window.location.search);
                          return;
                        }
                        setAiEnhancing(true);
                        try {
                          const imgs = [
                            topFrontGarment?.url,
                            cloth?.url,
                            bottomGarment?.url,
                            model?.url,
                          ].filter((u): u is string => Boolean(u));
                          const res = await api.aiAssist({
                            action: 'enhance-prompt',
                            prompt: prompt.trim() || `Enhance this sportswear try-on render (${tryOnTarget || 'upper'}, ${quality}).`,
                            images: imgs,
                            context: { tryOnTarget, garmentColor, quality },
                          });
                          if (res?.text) setPrompt(res.text);
                        } catch (err: any) {
                          setError(err?.message || 'AI Prompt Enhance failed.');
                        } finally {
                          setAiEnhancing(false);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-[#C9A468]/50 bg-[#C9A468]/15 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#C9A468] hover:bg-[#C9A468]/25 transition disabled:opacity-50 cursor-pointer"
                      title="Use Gemini AI Vision to write a studio-grade Try-On prompt"
                    >
                      <Sparkles className="h-3 w-3" />
                      <span>{aiEnhancing ? 'Enhancing…' : 'AI Enhance'}</span>
                    </button>
                    {settings?.defaultPrompt && (
                      <button
                        type="button"
                        onClick={() => setPrompt(settings.defaultPrompt)}
                        className={`text-[11px] uppercase tracking-[0.14em] font-semibold ${isLight ? 'text-slate-700 hover:text-slate-950' : 'text-white/40 hover:text-white'}`}
                      >
                        Use default
                      </button>
                    )}
                  </div>
                </div>
                <textarea
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  rows={3}
                  placeholder={settings?.defaultPrompt || 'e.g. tuck in the shirt, open jacket, athletic stadium lighting'}
                  className={`mt-3 w-full resize-y rounded-xl border p-3 text-xs focus:outline-none transition-colors ${isLight
                    ? 'bg-white border-gray-300 text-gray-900 placeholder:text-gray-400 focus:border-[#e5373f]'
                    : 'bg-black/40 border-white/10 text-white placeholder:text-white/25 focus:border-white/40'
                    }`}
                />
                {/* Quick Neckline / Collar & Hood Styling Helper Pills */}
                <div className="mt-2 flex items-center gap-1.5 flex-wrap text-[10px]">
                  <span className={`text-[9px] uppercase font-bold shrink-0 ${isLight ? 'text-gray-500' : 'text-white/40'}`}>
                    Collar & Neck Style:
                  </span>
                  <button
                    type="button"
                    onClick={() => setPrompt('')}
                    className={`px-2 py-0.5 rounded-full border transition cursor-pointer ${!prompt.trim()
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50 font-bold'
                        : isLight ? 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50' : 'border-white/10 bg-white/5 text-white/70 hover:bg-white/10'
                      }`}
                    title="Follow model neckline naturally with zero prompt overrides"
                  >
                    🎯 Match Model (Auto)
                  </button>
                  <button
                    type="button"
                    onClick={() => setPrompt((p) => p.includes('folded down') ? p : `${p.trim()} · Matte stand collar zipped, folded down neatly around neck`.replace(/^ · /, ''))}
                    className={`px-2 py-0.5 rounded-full border transition cursor-pointer ${prompt.includes('folded down')
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50 font-bold'
                        : isLight ? 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50' : 'border-white/10 bg-white/5 text-white/70 hover:bg-white/10'
                      }`}
                    title="Folded collar around throat matching reference jacket"
                  >
                    🧥 Folded Collar
                  </button>
                  <button
                    type="button"
                    onClick={() => setPrompt((p) => p.includes('zipped to throat') ? p : `${p.trim()} · Full zipper zipped to throat, upright stand collar`.replace(/^ · /, ''))}
                    className={`px-2 py-0.5 rounded-full border transition cursor-pointer ${prompt.includes('zipped to throat')
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50 font-bold'
                        : isLight ? 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50' : 'border-white/10 bg-white/5 text-white/70 hover:bg-white/10'
                      }`}
                    title="Upright stand collar zipped completely closed"
                  >
                    ⚡ Zipped Upright
                  </button>
                  <button
                    type="button"
                    onClick={() => setPrompt((p) => p.includes('100% hoodless') ? p : `${p.trim()} · 100% hoodless stand collar, zero hood or draped cap behind neck`.replace(/^ · /, ''))}
                    className={`px-2 py-0.5 rounded-full border transition cursor-pointer ${prompt.includes('100% hoodless')
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50 font-bold'
                        : isLight ? 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50' : 'border-white/10 bg-white/5 text-white/70 hover:bg-white/10'
                      }`}
                    title="Enforce 100% hoodless stand collar with zero hoodie, cap, or folded cloth behind neck"
                  >
                    🚫 100% Hoodless (No Cap/Hood)
                  </button>
                </div>
              </div>
            </>
          )}

          {/* Mandatory Garment Styling Options — shown after user selects model(s) */}
          {mode === 'tryon' && effectiveModels.length > 0 && (
            <div className="mb-3">
              <GarmentOptionsPanel
                poses={effectiveModels.slice(0, 10).map((m, idx) => ({
                  key: getPoseOptionsKey(m, idx),
                  label: m?.name || `Pose ${idx + 1}`,
                  url: m?.url,
                }))}
                poseOptionsMap={poseOptionsMap}
                onChangePoseOptionsMap={setPoseOptionsMap}
                tryOnTarget={tryOnTarget || 'both'}
                isLight={isLight}
              />
            </div>
          )}

          {/* Generate Trigger Button — Opens Confirmation Modal */}
          <div className="flex items-center gap-4">
            {/* Pre-Flight Confirmation Pill */}
            {canRun && mode === 'tryon' && (
              <div className={`mb-2.5 px-3 py-1 rounded-full border text-[10px] flex items-center justify-center gap-2 flex-wrap ${isLight ? 'border-gray-300 bg-gray-50 text-gray-800' : 'border-white/10 bg-white/[0.04] text-white/70'
                }`}>
                <span>Target: <strong className={tryOnTarget === 'both' ? 'text-emerald-400 font-bold' : tryOnTarget === 'lower' ? 'text-sky-400 font-bold' : tryOnTarget === 'upper' ? 'text-purple-400 font-bold' : 'text-amber-400 font-bold'}>{tryOnTarget === 'both' ? '🥋 Full Outfit' : tryOnTarget === 'lower' ? '👖 Lower (Pants)' : tryOnTarget === 'upper' ? '👕 Upper Only' : '⚠️ None'}</strong></span>
                <span>·</span>
                <span>Branding: <strong>{activeRenderOption === 'b' ? (showHdLogoOverlay && showPantLogo ? 'Option B: Dual (Chest + Pant)' : showHdLogoOverlay ? 'Option B: Chest' : showPantLogo ? 'Option B: Pant' : 'Option B') : activeRenderOption === 'a' ? 'Option A: Garment Original' : '⚠️ None'}</strong></span>
              </div>
            )}

            {mode !== 'removelogo' && (
              <button
                type="button"
                onClick={() => {
                  if (isLocked) {
                    setError('Your account generation credits have been locked by an administrator.');
                    return;
                  }
                  if (isGlobalBusy) {
                    setError('Another generation is currently in progress. At one time only one generation is allowed.');
                    return;
                  }
                  if (mode === 'tryon') {
                    if (!tryOnTarget) {
                      setError('⚠️ Please select Try-On Target: Upper Only, Lower (Pants), or Full Outfit.');
                      const el = document.getElementById('tryon-target-selector');
                      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      return;
                    }
                    if (!activeRenderOption) {
                      setError('⚠️ Please select Branding Option: Option A (Garment Original) or Option B (Vector Replace).');
                      const el = document.getElementById('branding-engine-selector');
                      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      return;
                    }
                    if (effectiveModels.length > 0) {
                      const missing = effectiveModels.slice(0, 10).filter((m, idx) => !isGarmentOptionsComplete(poseOptionsMap[getPoseOptionsKey(m, idx)], tryOnTarget || 'both'));
                      if (missing.length > 0) {
                        setError(`⚠️ Mandatory Garment Style Options missing for ${missing.length} pose${missing.length > 1 ? 's' : ''}. Please pick each option or click Skip.`);
                        const el = document.getElementById('garment-options-panel');
                        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        return;
                      }
                    }
                  }
                  if (!user) {
                    window.location.href = '/login?next=' + encodeURIComponent(window.location.pathname + window.location.search);
                    return;
                  }
                  if (canRun) setShowConfirmModal(true);
                }}
                disabled={!canRun || isGlobalBusy}
                className={`rounded-full px-8 py-3.5 text-xs font-semibold uppercase tracking-wider transition-all ${isLocked
                  ? isLight ? 'cursor-not-allowed bg-rose-100 text-rose-700 border border-rose-300' : 'cursor-not-allowed bg-rose-600/20 text-rose-300 border border-rose-500/40'
                  : isGlobalBusy
                    ? isLight ? 'cursor-not-allowed bg-amber-100 text-amber-800 border border-amber-300' : 'cursor-not-allowed bg-amber-500/20 text-amber-300 border border-amber-500/40'
                    : canRun
                      ? isLight
                        ? 'bg-gray-900 text-white shadow-sm hover:bg-black'
                        : 'bg-white text-gray-900 shadow-sm hover:bg-gray-100'
                      : isLight
                        ? 'cursor-not-allowed bg-gray-200 text-gray-400'
                        : 'cursor-not-allowed bg-white/20 text-white/40'
                  }`}
              >
                {isLocked
                  ? 'Credits locked by administrator'
                  : isGlobalBusy
                    ? 'Generation in Progress (Please wait)…'
                    : mode === 'swap'
                      ? `Generate ${validSwapDrafts.length > 1 ? `${validSwapDrafts.length} Swaps` : 'Swap'} (${quality.toUpperCase()} · ${totalRequiredCredits} Credit${totalRequiredCredits > 1 ? 's' : ''})`
                      : !tryOnTarget
                        ? '⚠️ Select Outfit Target (Upper, Lower, Both)'
                        : !activeRenderOption
                          ? '⚠️ Select Branding Engine Option (A or B)'
                          : `Generate ${tryOnTarget === 'both' ? 'Full Outfit' : tryOnTarget === 'lower' ? 'Lower (Pants)' : 'Upper Only'} (${quality.toUpperCase()} · ${totalRequiredCredits} Credit${totalRequiredCredits > 1 ? 's' : ''}${multiBatchCount > 1 ? ` for ${multiBatchCount} Models` : ''})`}
              </button>
            )}
            {mode !== 'removelogo' && (
              <>
                {isLocked ? (
                  <p className="max-w-xs text-xs leading-relaxed text-rose-500">
                    Credits locked. Contact administrator to re-enable generations.
                  </p>
                ) : error ? (
                  <p className={`max-w-xs text-xs leading-relaxed ${isLight ? 'text-red-600' : 'text-[#ff9aa0]'}`}>{error}</p>
                ) : missing.length ? (
                  <p className={`text-xs ${isLight ? 'text-amber-800 font-medium' : 'text-[#ffb3b7]'}`}>
                    Add {missing.join(' and ')} to start.
                  </p>
                ) : !ready ? (
                  <p className={`text-xs ${isLight ? 'text-amber-800' : 'text-[#ffb3b7]'}`}>No render API key configured. <a href="/admin" className="underline font-bold">Set it up &rarr;</a></p>
                ) : null}
              </>
            )}
          </div>
        </section>

        {/* Result Aside Canvas */}
        <aside className={`space-y-5 min-w-0 ${mode === 'removelogo' ? 'lg:sticky lg:top-20 lg:self-start' : ''}`}>
          <div className={`overflow-hidden rounded-3xl border ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-white/10 bg-white/[0.02]'}`}>
            <div className={`flex items-center justify-between border-b px-4 py-3 ${isLight ? 'border-gray-200 bg-gray-50 text-gray-900' : 'border-white/10'}`}>
              <span className={`text-[11px] font-bold uppercase tracking-[0.2em] ${isLight ? 'text-slate-900' : 'text-white/60'}`}>Result Canvas</span>
              <div className="flex items-center gap-3">
                {busy && <span className={`text-[10px] ${isLight ? 'text-slate-700' : 'text-white/40'}`}>{fmtTime(elapsedSec)}</span>}
                {job && <span className={`text-[10px] uppercase tracking-[0.16em] ${isLight ? 'text-slate-900 font-bold' : 'text-white/40'}`}>{job.status.replace('_', ' ')}</span>}
              </div>
            </div>

            {busy && (
              <div className={`border-b px-4 py-3 ${isLight ? 'border-gray-200' : 'border-white/10'}`}>
                <div className={`flex items-center justify-between text-[11px] ${isLight ? 'text-slate-900 font-bold' : 'text-white/60'}`}>
                  <span>{progressLabel}</span>
                  <span className="font-mono">{Math.round(progress)}%</span>
                </div>
                <div className={`mt-2 h-1.5 overflow-hidden rounded-full ${isLight ? 'bg-[#78a48b]' : 'bg-white/10'}`}>
                  <div
                    className="h-full rounded-full transition-all duration-700 ease-out"
                    style={{
                      width: `${progress}%`,
                      background: progress >= 100 ? '#22c55e' : '#e5373f',
                    }}
                  />
                </div>
                <div className="mt-2.5 flex items-center justify-between gap-2">
                  <span className={`text-[10px] ${isLight ? 'text-slate-600' : 'text-white/40'}`}>
                    Elapsed: {fmtTime(elapsedSec)} &middot; GPU Active
                  </span>
                  {elapsedSec <= 8 ? (
                    <button
                      type="button"
                      onClick={() => void handleCancelGeneration()}
                      disabled={cancellingJob}
                      className="rounded-full border border-red-500/70 bg-red-500/20 px-3 py-1 text-[10px] font-bold text-red-400 hover:bg-red-500 hover:text-white transition animate-pulse disabled:opacity-50"
                      title="Cancel generation under the first 8s window and refund credits"
                    >
                      {cancellingJob ? 'Cancelling & Refunding…' : `✕ Cancel Generation (${Math.max(1, 8 - elapsedSec)}s)`}
                    </button>
                  ) : (
                    <span className="text-[10px] text-white/40 italic">
                      🔒 Rendering Locked
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* Batch Renders Strip (5-Pose, Multi-Model, or Multi-Swap) — hidden inside Erase sub-tab */}
            {fivePoseItems.length > 0 && mode !== 'removelogo' && !isEraseMode && (
              <div className={`border-b p-3 ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/10 bg-black/30'}`}>
                <div className="flex items-center justify-between mb-2">
                  <span className={`text-[10px] font-bold uppercase tracking-wider ${isLight ? 'text-slate-900' : 'text-white/60'}`}>
                    {mode === 'swap'
                      ? `${fivePoseItems.length} Model Swaps (${fivePoseItems.filter((p) => p.status === 'completed' && Boolean(p.url)).length}/${fivePoseItems.length} Completed${fivePoseItems.some((p) => p.status === 'failed') ? ` · ${fivePoseItems.filter((p) => p.status === 'failed').length} Failed` : ''})`
                      : `${fivePoseItems.length} Model Renders (${fivePoseItems.filter((p) => p.status === 'completed' && Boolean(p.url)).length}/${fivePoseItems.length} Completed${fivePoseItems.some((p) => p.status === 'failed') ? ` · ${fivePoseItems.filter((p) => p.status === 'failed').length} Failed` : ''})`}
                  </span>
                  <div className="flex items-center gap-2">
                    {fivePoseItems.some((p) => p.status === 'pending') && (
                      <button
                        type="button"
                        onClick={handleCancelRemainingQueue}
                        className="rounded-full border border-red-500/70 bg-red-500/20 px-2.5 py-0.5 text-[9px] font-bold text-red-400 hover:bg-red-500 hover:text-white transition cursor-pointer"
                        title="Cancel all upcoming pending poses in queue"
                      >
                        ⏹ Stop Remaining Queue
                      </button>
                    )}
                    <span className={`text-[10px] font-bold ${isLight ? 'text-amber-950 font-black' : 'text-amber-500'}`}>{creditCost} Credit / Render</span>
                  </div>
                </div>
                <div className={`grid gap-1.5 ${fivePoseItems.length <= 4 ? 'grid-cols-4' : 'grid-cols-5'}`}>
                  {fivePoseItems.map((pose, idx) => {
                    const isSelected = selectedPoseIndex === idx;
                    const thumbUrl = resolveImageUrl(pose.url || pose.model?.preview || pose.model?.url);
                    return (
                      <div key={pose.id} className="relative group">
                        <button
                          type="button"
                          onClick={() => {
                            currentEditGenIdRef.current = '';
                            setSelectedPoseIndex(idx);
                            if (pose.url) {
                              setResult(pose.url);
                              setCleanResultBackup(pose.url);
                              setActiveRenderOption('b');
                              setShowHdLogoOverlay(true);
                              setShowPantLogo(true);
                              setIsEraseMode(false);
                              autoDetectContrastColor(pose.url);
                            }
                          }}
                          className={`w-full rounded-xl p-1.5 flex flex-col items-center justify-center text-center transition-all border ${isSelected
                            ? 'border-[#e5373f] bg-[#e5373f]/15 ring-2 ring-[#e5373f]'
                            : isLight
                              ? 'border-gray-300 bg-white hover:bg-gray-50'
                              : 'border-white/10 bg-black/40 hover:border-white/20'
                            }`}
                        >
                          {thumbUrl ? (
                            <div className="relative h-11 w-11 mb-1 rounded-md overflow-hidden shadow-sm border border-white/20 bg-black/40">
                              <img src={thumbUrl} alt={pose.name} className="h-full w-full object-cover" />
                              {pose.status === 'completed' && Boolean(pose.url) && (
                                <span className="absolute bottom-0 right-0 bg-emerald-600 text-white text-[7px] font-bold px-1 rounded-tl">
                                  ✓
                                </span>
                              )}
                              {pose.status === 'failed' && (
                                <span className="absolute bottom-0 right-0 bg-red-600 text-white text-[7px] font-bold px-1 rounded-tl">
                                  ✕
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-sm">{pose.icon}</span>
                          )}
                          <span className={`text-[9px] font-bold truncate max-w-full mt-0.5 ${isLight ? 'text-slate-900' : 'text-white'}`}>{pose.name}</span>
                          <div className="flex items-center gap-1 justify-center my-0.5">
                            <span className={`text-[7.5px] font-bold px-1.5 py-0.2 rounded ${/back|rear|behind|reverse|peche|dorsal/i.test(`${pose.name} ${pose.angle}`) ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30' : 'bg-blue-500/20 text-blue-300 border border-blue-500/30'}`}>
                              {/back|rear|behind|reverse|peche|dorsal/i.test(`${pose.name} ${pose.angle}`) ? '🔄 Back View' : '👕 Front View'}
                            </span>
                          </div>
                          <span className={`text-[8px] truncate ${isLight ? 'text-slate-700' : 'text-white/40'}`}>{pose.angle}</span>
                          <div className="mt-1 flex flex-col items-center gap-1">
                            {pose.status === 'completed' && Boolean(pose.url) && <span className="text-[9px] text-emerald-500 font-bold">👁️ View</span>}
                            {pose.status === 'generating' && <span className={`text-[9px] font-medium ${isLight ? 'text-amber-950 font-bold' : 'text-amber-400'}`}>Rendering…</span>}
                            {pose.status === 'pending' && <span className={`text-[9px] ${isLight ? 'text-slate-600' : 'text-white/40'}`}>Queue</span>}
                            {pose.status === 'failed' && (
                              <div className="flex flex-col items-center gap-0.5">
                                <span className="text-[9px] text-rose-500 font-bold">Failed</span>
                                {!busy && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleRetrySinglePose(idx);
                                    }}
                                    className="px-1.5 py-0.2 rounded text-[7.5px] font-bold bg-amber-500/20 text-amber-400 hover:bg-amber-500 hover:text-black border border-amber-500/40 transition cursor-pointer"
                                    title="Retry rendering this model"
                                  >
                                    🔄 Retry
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteOrCancelPose(idx, pose.id);
                          }}
                          className="absolute -top-1.5 -right-1.5 h-4 w-4 rounded-full bg-red-600 hover:bg-red-500 text-white flex items-center justify-center text-[9px] font-bold shadow-md z-10 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                          title="Cancel or delete this pose"
                        >
                          ✕
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Target Models for Generation Strip (shows photos of selected models above canvas) */}
            {fivePoseItems.length === 0 && effectiveModels.length > 0 && (
              <div className={`border-b p-3 ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/10 bg-black/30'}`}>
                <div className="flex items-center justify-between mb-2">
                  <span className={`text-[10px] font-bold uppercase tracking-wider flex items-center gap-1.5 ${isLight ? 'text-slate-900' : 'text-white/70'}`}>
                    <span>👤 Target Model{effectiveModels.length > 1 ? `s for Generation (${effectiveModels.length})` : ' for Generation'}</span>
                  </span>
                  <span className={`text-[9px] font-semibold px-2 py-0.5 rounded-full border ${isLight ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'}`}>
                    {effectiveModels.length > 1 ? `Multi-Model Batch · ${effectiveModels.length} Photos` : 'Active Model Selected'}
                  </span>
                </div>
                <div className={`grid gap-1.5 ${effectiveModels.length <= 4 ? 'grid-cols-4' : 'grid-cols-5'}`}>
                  {effectiveModels.slice(0, 10).map((m, idx) => {
                    const isChosen = (model?.url === m.url) || (idx === 0 && !model);
                    const isBack = /back|rear|behind|reverse|peche|dorsal/i.test(m.name || '');
                    return (
                      <div key={m.url || idx} className="relative group">
                        <button
                          type="button"
                          onClick={() => setModel(m)}
                          className={`w-full rounded-xl p-1.5 flex flex-col items-center justify-center text-center transition-all border cursor-pointer ${isChosen
                              ? 'border-[#e5373f] bg-[#e5373f]/15 ring-2 ring-[#e5373f]'
                              : isLight
                                ? 'border-gray-300 bg-white hover:bg-gray-100'
                                : 'border-white/10 bg-black/40 hover:border-white/20'
                            }`}
                          title={`Select ${m.name || `Model ${idx + 1}`} as active`}
                        >
                          <div className="relative h-11 w-11 mb-1 rounded-md overflow-hidden shadow-sm border border-white/20 bg-black/40">
                            <img src={resolveImageUrl(m.preview || m.url)} alt={m.name} className="h-full w-full object-cover" />
                            {isChosen && (
                              <span className="absolute top-0.5 right-0.5 bg-[#e5373f] text-white text-[8px] font-bold px-1 rounded">
                                ✓
                              </span>
                            )}
                          </div>
                          <span className={`text-[9px] font-bold truncate max-w-full mt-0.5 ${isLight ? 'text-slate-900' : 'text-white'}`}>
                            {m.name || `Model ${idx + 1}`}
                          </span>
                          <div className="flex items-center gap-1 justify-center my-0.5">
                            <span className={`text-[7.5px] font-bold px-1.5 py-0.2 rounded ${isBack
                                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                                : 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                              }`}>
                              {isBack ? '🔄 Back View' : '👕 Front View'}
                            </span>
                          </div>
                          <span className={`text-[8px] ${isChosen ? (isLight ? 'text-emerald-700 font-bold' : 'text-emerald-400 font-bold') : (isLight ? 'text-slate-500' : 'text-white/40')}`}>
                            {isChosen ? 'Active' : 'Click to Set'}
                          </span>
                        </button>
                        {effectiveModels.length > 1 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeSelectedModel(idx);
                            }}
                            className="absolute -top-1.5 -right-1.5 h-4 w-4 rounded-full bg-red-600 hover:bg-red-500 text-white flex items-center justify-center text-[9px] font-bold shadow-md z-10 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                            title="Remove this model"
                          >
                            ✕
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Before & After: Show Selected Model (Target Pose) directly above Generated Output — hidden inside Erase sub-tab */}
            {mode !== 'removelogo' && !isEraseMode && (() => {
              const activeSelectedModel =
                fivePoseItems[selectedPoseIndex]?.model?.url ||
                effectiveModels[selectedPoseIndex]?.url ||
                model?.url ||
                effectiveModels[0]?.url ||
                (mode === 'swap' ? (validSwapDrafts[0]?.target?.url || swapTarget?.url) : null);
              return activeSelectedModel ? (
                <div className={`space-y-1.5 p-3 border-b ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/10 bg-black/20'}`}>
                  <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider opacity-70">
                    <span className="flex items-center gap-1.5 font-bold">
                      <span>🎯 Selected Model (Target Pose)</span>
                    </span>
                    <span className="text-[9px] font-normal truncate max-w-[200px]">
                      {fivePoseItems[selectedPoseIndex]?.name || effectiveModels[selectedPoseIndex]?.name || model?.name || 'Model Reference'}
                    </span>
                  </div>
                  <div className="relative rounded-xl overflow-hidden border border-white/10 bg-black/40 max-h-[220px] flex items-center justify-center">
                    <img src={resolveImageUrl(activeSelectedModel)} alt="Target Pose" className="max-h-[220px] w-full object-contain" />
                  </div>
                </div>
              ) : null;
            })()}

            {result && (
              <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-emerald-500 px-4 pt-3 pb-1">
                <span>✨ Generated AI Studio Render</span>
                <span className={`text-[9px] font-normal ${isLight ? 'text-slate-600' : 'text-white/40'}`}>
                  {fivePoseItems[selectedPoseIndex]?.name ? `Pose: ${fivePoseItems[selectedPoseIndex]?.name}` : 'Ready for Brand / HD Download'}
                </span>
              </div>
            )}

            {/* Main Result Canvas Preview Area */}
            <div
              ref={previewContainerRef}
              className={`relative aspect-[3/4] w-full ${isEraseMode && eraseCanvasZoom > 1.0 ? 'overflow-auto' : 'overflow-hidden'} bg-black/40 flex items-center justify-center select-none`}
            >
              {result ? (
                <div
                  ref={imageWrapperRef}
                  onMouseDown={isEraseMode ? handleStartEraseSelect : (isLogoCutMode && activeRenderOption === 'b' ? handleStartLogoCut : undefined)}
                  onTouchStart={isEraseMode ? handleStartEraseSelect : (isLogoCutMode && activeRenderOption === 'b' ? handleStartLogoCut : undefined)}
                  onMouseMove={(e) => {
                    const rect = getImageElementRect();
                    if (!rect) return;
                    const activeZoom = isEraseMode && eraseCanvasZoom > 1.0 ? eraseCanvasZoom : 1;
                    if (isEraseMode) {
                      setCursorPos({ x: (e.clientX - rect.left) / activeZoom, y: (e.clientY - rect.top) / activeZoom });
                    } else if (isLogoCutMode && activeRenderOption === 'b') {
                      setLogoCutCursor({ x: e.clientX - rect.left, y: e.clientY - rect.top });
                    }
                  }}
                  onMouseLeave={() => {
                    if (!isRubbing) setCursorPos(null);
                    setLogoCutCursor(null);
                  }}
                  style={{
                    ...(renderedImgAspect ? { aspectRatio: `${renderedImgAspect}` } : {}),
                    ...(isEraseMode && eraseCanvasZoom > 1.0
                      ? {
                        transform: `scale(${eraseCanvasZoom})`,
                        transformOrigin: 'center center',
                        transition: 'transform 0.15s ease-out',
                      }
                      : {}),
                  }}
                  className={`relative shrink-0 max-h-full max-w-full flex items-center justify-center select-none ${isEraseMode ? (eraseTool === 'brush' ? 'cursor-none' : 'cursor-crosshair') : isLogoCutMode && activeRenderOption === 'b' ? 'cursor-crosshair' : ''
                    }`}
                >
                  <img
                    id="rendered-main-img"
                    src={resolveImageUrl(activeRenderOption === 'b' ? result : (cleanResultBackup || result))}
                    alt="Rendered result"
                    onLoad={(e) => {
                      const target = e.currentTarget;
                      if (target.naturalWidth && target.naturalHeight) {
                        setRenderedImgAspect(target.naturalWidth / target.naturalHeight);
                      }
                    }}
                    className="w-full h-full object-contain block select-none pointer-events-none"
                  />

                  {/* Live Draggable Brand Text Layer Preview (exact raster bitmap at widthPct% — 1:1 with New Tab export!) */}
                  {activeRenderOption === 'b' &&
                    !isEraseMode &&
                    brandTextLayers
                      .filter((l) => l && l.enabled !== false && l.text.trim() && textLayerPreviews[l.id])
                      .map((layer) => {
                        const prev = textLayerPreviews[layer.id];
                        return (
                          <div
                            key={layer.id}
                            onPointerDown={(e) => handleStartDragText(e, layer.id)}
                            className={`group absolute select-none touch-none ${draggingTextId === layer.id ? 'cursor-grabbing ring-2 ring-[#2563EB]' : 'cursor-grab hover:ring-1 hover:ring-white/70'}`}
                            style={{
                              left: `${layer.x}%`,
                              top: `${layer.y}%`,
                              width: `${Math.max(2, Math.min(92, layer.widthPct || 26))}%`,
                              zIndex: draggingTextId === layer.id ? 40 : 32,
                              transform: formatLogoPreviewTransform(layer.angle || 0, layer.turn || 0, layer.tilt || 0),
                            }}
                            title="Drag to move text anywhere on garment"
                          >
                            <img
                              src={prev.dataUrl}
                              alt={layer.text}
                              draggable={false}
                              className="w-full h-auto block pointer-events-none select-none"
                            />
                            <div className="absolute -top-5 left-1/2 -translate-x-1/2 opacity-0 group-hover:opacity-100 bg-[#2563EB] text-white text-[8px] font-bold px-1.5 py-0.5 rounded pointer-events-none whitespace-nowrap shadow">
                              Text · {Math.round(layer.widthPct || 26)}%
                            </div>
                          </div>
                        );
                      })}

                  {/* Realtime Rubbing Overlay Canvas (in Brush mode) */}
                  {isEraseMode && eraseTool === 'brush' && (
                    <canvas
                      ref={rubCanvasRef}
                      className="absolute inset-0 w-full h-full pointer-events-none z-30"
                    />
                  )}

                  {/* Circular Cursor Brush Follower (in Brush mode) */}
                  {isEraseMode && eraseTool === 'brush' && cursorPos && !isErasing && (
                    <div
                      style={{
                        left: `${cursorPos.x}px`,
                        top: `${cursorPos.y}px`,
                        width: `${brushRadius * 2}px`,
                        height: `${brushRadius * 2}px`,
                        transform: 'translate(-50%, -50%)',
                      }}
                      className="pointer-events-none absolute z-30 rounded-full border border-red-400/90 shadow-[0_0_0_1px_rgba(0,0,0,0.6)] bg-red-400/10"
                    />
                  )}

                  {/* Canva-style Multi-Area Bounding Boxes & Active Box (in Area mode) */}
                  {isEraseMode && eraseTool === 'area' && (
                    <>
                      {eraseBoxes.map((b, bIdx) => (
                        <div
                          key={b.id}
                          style={{
                            position: 'absolute',
                            left: `${b.x}%`,
                            top: `${b.y}%`,
                            width: `${b.width}%`,
                            height: `${b.height}%`,
                            zIndex: 30,
                          }}
                          className="border-2 border-amber-400 bg-amber-400/10 shadow-[0_0_0_1px_rgba(0,0,0,0.7)] group pointer-events-none select-none"
                        >
                          <div className="absolute -top-5 left-0 flex items-center gap-1 bg-black/90 text-amber-300 border border-amber-400/50 text-[9px] font-mono px-1.5 py-0.5 rounded shadow-md pointer-events-auto">
                            <span>Area {bIdx + 1}</span>
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                handleRemoveEraseBox(b.id);
                              }}
                              className="hover:text-red-400 text-amber-200 ml-1 font-bold px-0.5 cursor-pointer"
                              title="Delete this selected area"
                            >
                              ✕
                            </button>
                          </div>
                        </div>
                      ))}

                      {activeDrawingBox && activeDrawingBox.width > 0 && activeDrawingBox.height > 0 && (
                        <div
                          style={{
                            position: 'absolute',
                            left: `${activeDrawingBox.x}%`,
                            top: `${activeDrawingBox.y}%`,
                            width: `${activeDrawingBox.width}%`,
                            height: `${activeDrawingBox.height}%`,
                            zIndex: 31,
                          }}
                          className="border-2 border-dashed border-amber-300 bg-amber-400/15 pointer-events-none select-none"
                        >
                          <div className="absolute -top-5 left-1/2 -translate-x-1/2 bg-black/90 text-amber-300 border border-amber-400/40 text-[8px] font-mono px-1 py-0 rounded pointer-events-none whitespace-nowrap shadow-sm">
                            {Math.round(activeDrawingBox.width)}% × {Math.round(activeDrawingBox.height)}%
                          </div>
                        </div>
                      )}
                    </>
                  )}

                  {/* Cut Logo Brush Cursor Ring + SVG Cut Mask */}
                  {isLogoCutMode && activeRenderOption === 'b' && logoCutCursor && !isEraseMode && (() => {
                    const rect = getImageElementRect();
                    const pxRadius = rect ? (logoCutBrushSize / 100) * rect.width : 12;
                    return (
                      <div
                        style={{
                          left: `${logoCutCursor.x}px`,
                          top: `${logoCutCursor.y}px`,
                          width: `${pxRadius * 2}px`,
                          height: `${pxRadius * 2}px`,
                          transform: 'translate(-50%, -50%)',
                        }}
                        className="pointer-events-none absolute z-30 rounded-full border border-white bg-white/10 shadow-[0_0_0_1px_rgba(0,0,0,0.85)]"
                      />
                    );
                  })()}

                  {activeRenderOption === 'b' && !isEraseMode && logoCutStrokes.length > 0 && (
                    <svg className="absolute inset-0 w-full h-full pointer-events-none" width="0" height="0" aria-hidden="true">
                      <defs>
                        <mask id="logo-cut-mask" maskUnits="objectBoundingBox" maskContentUnits="objectBoundingBox">
                          <rect x="0" y="0" width="1" height="1" fill="white" />
                          {logoCutStrokes.map((s, idx) => {
                            const rx = s.r / 100;
                            const ry = rx * (renderedImgAspect || 0.75);
                            return <ellipse key={idx} cx={s.x / 100} cy={s.y / 100} rx={rx} ry={ry} fill="black" />;
                          })}
                        </mask>
                      </defs>
                    </svg>
                  )}

                  <div
                    className={`absolute inset-0 ${isLogoCutMode ? 'pointer-events-none' : ''}`}
                    style={{
                      zIndex: 20,
                      ...(activeRenderOption === 'b' && !isEraseMode && logoCutStrokes.length > 0
                        ? { mask: 'url(#logo-cut-mask)', WebkitMask: 'url(#logo-cut-mask)' }
                        : {}),
                    }}
                  >
                  {/* Live HD Logo Overlays (Chest, Pant, Back, Extra) for Option B Preview with Direct Mouse & Touch Drag */}
                  {activeRenderOption === 'b' && showHdLogoOverlay && !isEraseMode && (
                    <div
                      onMouseDown={(e) => handleStartDragLogo(e, 'chest')}
                      onTouchStart={(e) => handleStartDragLogo(e, 'chest')}
                      style={{
                        position: 'absolute',
                        left: `${hdLogoX}%`,
                        top: `${hdLogoY}%`,
                        transform: formatLogoPreviewTransform(hdLogoAngle, hdLogoPerspective, hdLogoTiltY),
                        width: `${(Math.max(6, hdLogoScale) / 480) * 100}%`,
                        opacity: 0.96,
                        cursor: draggingLogo === 'chest' ? 'grabbing' : 'grab',
                        touchAction: 'none',
                        zIndex: activeLogoTarget === 'chest' ? 25 : 20,
                      }}
                      className={`group rounded p-0 transition-shadow select-none ${!isLogoCutMode && logoCutStrokes.length === 0 && activeLogoTarget === 'chest'
                          ? 'ring-1 ring-white/80 shadow-md'
                          : isLogoCutMode ? 'pointer-events-none' : 'hover:ring-1 hover:ring-white/50'
                        }`}
                      title="Click and drag to position Chest Logo"
                    >
                      <ShivNareshSvgLogo
                        color={chestLogoColor || hdLogoColor}
                        textColor={dualtoneTextColor}
                        logoStyle={chestLogoStyle}
                        customLogoUrl={customLogoUrl}
                        curvatureDepth={hdLogoCurvature}
                        curveDirection={hdLogoCurveDirection}
                      />
                      {!isLogoCutMode && logoCutStrokes.length === 0 && (
                        <div className={`absolute -top-5 left-1/2 -translate-x-1/2 transition-opacity bg-black/85 border border-white/20 text-white text-[8px] font-semibold px-1.5 py-0.5 rounded pointer-events-none whitespace-nowrap shadow-md ${draggingLogo === 'chest' ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
                          Chest · {chestLogoStyle}
                        </div>
                      )}
                    </div>
                  )}

                  {activeRenderOption === 'b' && showPantLogo && !isEraseMode && (
                    <div
                      onMouseDown={(e) => handleStartDragLogo(e, 'pant')}
                      onTouchStart={(e) => handleStartDragLogo(e, 'pant')}
                      style={{
                        position: 'absolute',
                        left: `${pantLogoX}%`,
                        top: `${pantLogoY}%`,
                        transform: formatLogoPreviewTransform(pantLogoAngle, pantLogoPerspective, pantLogoTiltY),
                        width: `${(Math.max(6, pantLogoScale) / 480) * 100}%`,
                        opacity: 0.96,
                        cursor: draggingLogo === 'pant' ? 'grabbing' : 'grab',
                        touchAction: 'none',
                        zIndex: activeLogoTarget === 'pant' ? 25 : 20,
                      }}
                      className={`group rounded p-0 transition-shadow select-none ${!isLogoCutMode && logoCutStrokes.length === 0 && activeLogoTarget === 'pant'
                          ? 'ring-1 ring-white/80 shadow-md'
                          : isLogoCutMode ? 'pointer-events-none' : 'hover:ring-1 hover:ring-white/50'
                        }`}
                      title="Click and drag to position Lower / Pant Logo"
                    >
                      <ShivNareshSvgLogo
                        color={pantLogoColor || hdLogoColor}
                        textColor={dualtoneTextColor}
                        logoStyle={pantLogoStyle}
                        customLogoUrl={customLogoUrl}
                        curvatureDepth={10}
                        curveDirection="standard"
                      />
                      {!isLogoCutMode && logoCutStrokes.length === 0 && (
                        <div className={`absolute -top-5 left-1/2 -translate-x-1/2 transition-opacity bg-black/85 border border-white/20 text-white text-[8px] font-semibold px-1.5 py-0.5 rounded pointer-events-none whitespace-nowrap shadow-md ${draggingLogo === 'pant' ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
                          Lower · {pantLogoStyle}
                        </div>
                      )}
                    </div>
                  )}

                  {activeRenderOption === 'b' && showBackLogo && !isEraseMode && (
                    <div
                      onMouseDown={(e) => handleStartDragLogo(e, 'back')}
                      onTouchStart={(e) => handleStartDragLogo(e, 'back')}
                      style={{
                        position: 'absolute',
                        left: `${backLogoX}%`,
                        top: `${backLogoY}%`,
                        transform: formatLogoPreviewTransform(backLogoAngle, backLogoPerspective, backLogoTiltY),
                        width: `${(Math.max(6, backLogoScale) / 480) * 100}%`,
                        opacity: 0.96,
                        cursor: draggingLogo === 'back' ? 'grabbing' : 'grab',
                        touchAction: 'none',
                        zIndex: activeLogoTarget === 'back' ? 25 : 20,
                      }}
                      className={`group rounded p-0 transition-shadow select-none ${!isLogoCutMode && logoCutStrokes.length === 0 && activeLogoTarget === 'back'
                          ? 'ring-1 ring-white/80 shadow-md'
                          : isLogoCutMode ? 'pointer-events-none' : 'hover:ring-1 hover:ring-white/50'
                        }`}
                      title="Click and drag to position Back Logo"
                    >
                      <ShivNareshSvgLogo
                        color={backLogoColor || hdLogoColor}
                        textColor={dualtoneTextColor}
                        logoStyle={backLogoStyle}
                        customLogoUrl={customLogoUrl}
                        curvatureDepth={12}
                        curveDirection="standard"
                      />
                      {!isLogoCutMode && logoCutStrokes.length === 0 && (
                        <div className={`absolute -top-5 left-1/2 -translate-x-1/2 transition-opacity bg-black/85 border border-white/20 text-white text-[8px] font-semibold px-1.5 py-0.5 rounded pointer-events-none whitespace-nowrap shadow-md ${draggingLogo === 'back' ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
                          Back · {backLogoStyle}
                        </div>
                      )}
                    </div>
                  )}

                  {activeRenderOption === 'b' && showExtraLogo && !isEraseMode && (
                    <div
                      onMouseDown={(e) => handleStartDragLogo(e, 'extra')}
                      onTouchStart={(e) => handleStartDragLogo(e, 'extra')}
                      style={{
                        position: 'absolute',
                        left: `${extraLogoX}%`,
                        top: `${extraLogoY}%`,
                        transform: formatLogoPreviewTransform(extraLogoAngle, extraLogoPerspective, extraLogoTiltY),
                        width: `${(Math.max(6, extraLogoScale) / 480) * 100}%`,
                        opacity: 0.96,
                        cursor: draggingLogo === 'extra' ? 'grabbing' : 'grab',
                        touchAction: 'none',
                        zIndex: activeLogoTarget === 'extra' ? 25 : 20,
                      }}
                      className={`group rounded p-0 transition-shadow select-none ${!isLogoCutMode && logoCutStrokes.length === 0 && activeLogoTarget === 'extra'
                          ? 'ring-1 ring-white/80 shadow-md'
                          : isLogoCutMode ? 'pointer-events-none' : 'hover:ring-1 hover:ring-white/50'
                        }`}
                      title="Click and drag to position Extra Logo"
                    >
                      <ShivNareshSvgLogo
                        color={extraLogoColor || hdLogoColor}
                        textColor={dualtoneTextColor}
                        logoStyle={extraLogoStyle}
                        customLogoUrl={customLogoUrl}
                        curvatureDepth={8}
                        curveDirection="standard"
                      />
                      {!isLogoCutMode && logoCutStrokes.length === 0 && (
                        <div className={`absolute -top-5 left-1/2 -translate-x-1/2 transition-opacity bg-black/85 border border-white/20 text-white text-[8px] font-semibold px-1.5 py-0.5 rounded pointer-events-none whitespace-nowrap shadow-md ${draggingLogo === 'extra' ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
                          Extra · {extraLogoStyle}
                        </div>
                      )}
                    </div>
                  )}
                  </div>
                </div>
              ) : busy ? (
                <div className="flex flex-col items-center justify-center text-center p-6 text-white/40">
                  <div className="w-8 h-8 rounded-full border-2 border-emerald-500 border-t-transparent animate-spin mb-3" />
                  <p className="text-xs font-semibold text-emerald-400">Rendering sportswear model…</p>
                  <p className="text-[10px] mt-1 opacity-60">Applying fabric, fidelity, and styling</p>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center text-center p-6 text-white/30">
                  {mode === 'removelogo' ? (
                    <div
                      onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
                      onDrop={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const f = Array.from(e.dataTransfer.files || []).find((file) => file.type.startsWith('image/'));
                        if (f) void handleFileUploadForEraser(f);
                      }}
                      className="flex flex-col items-center justify-center max-w-sm p-6 rounded-2xl border-2 border-dashed border-amber-400/40 bg-amber-500/5 hover:border-amber-400/70 transition"
                    >
                      <Eraser className="h-10 w-10 mb-2 text-amber-400 opacity-90" />
                      <p className="text-sm font-bold text-white mb-1">Erase or Replace AI Logo</p>
                      <p className="text-xs text-white/60 mb-4">
                        Drag &amp; drop an image here, upload from your PC, or click Edit / Logo in My Sets.
                      </p>
                      <button
                        type="button"
                        onClick={() => eraseUploadInputRef.current?.click()}
                        className="rounded-full bg-amber-500 hover:bg-amber-400 text-black px-4 py-2 text-xs font-bold transition shadow-lg cursor-pointer flex items-center gap-1.5"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        <span>Upload Image to Clean</span>
                      </button>
                    </div>
                  ) : (
                    <>
                      <Sparkles className="h-10 w-10 mb-2 opacity-50" />
                      <p className="text-xs font-semibold">Your generated high-res model render will appear here</p>
                      <p className="text-[10px] mt-1 opacity-60">Upload clothing & model reference to start</p>
                      <button
                        type="button"
                        onClick={() => setMode('removelogo')}
                        className="mt-3 inline-flex items-center gap-1 text-[11px] font-semibold text-amber-400 hover:text-amber-300 underline underline-offset-2 cursor-pointer"
                      >
                        <Eraser className="w-3 h-3" />
                        <span>Have an existing image? Open Logo Eraser Studio &rarr;</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Dedicated Bottom Erase Studio Control Bar (Docked under image preview) */}
            {isEraseMode && result && (
              <div
                className={`p-3 sm:p-4 border-t border-b flex flex-col gap-3 transition-all ${isLight
                    ? 'bg-[#0f1f3d] border-[#264173] text-[#eef4ff] shadow-inner'
                    : 'bg-zinc-900 border-amber-400/50 text-white shadow-xl'
                  }`}
              >
                {/* Row 1: Mode Switcher (Brush vs Area), Brush Scale % Slider, Crease Protect */}
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  {/* Canva Mode Selector: Brush (Rub) vs Area */}
                  <div className={`flex items-center gap-1 p-1 rounded-xl border shrink-0 ${isLight ? 'bg-slate-200 border-slate-300' : 'bg-black/70 border-white/25'}`}>
                    <button
                      type="button"
                      onClick={() => handleSwitchEraseTool('brush')}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${eraseTool === 'brush'
                          ? 'bg-amber-400 text-slate-950 shadow-sm'
                          : isLight ? 'text-slate-800 hover:bg-white' : 'text-white hover:bg-white/15'
                        }`}
                      title="Brush Mode: Rub freehand over any irregular logo, text, or defect"
                    >
                      <Paintbrush className="w-3.5 h-3.5" />
                      <span>Brush (Rub)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSwitchEraseTool('area')}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${eraseTool === 'area'
                          ? 'bg-amber-400 text-slate-950 shadow-sm'
                          : isLight ? 'bg-white text-slate-900 border border-slate-300 hover:bg-slate-100' : 'text-white hover:bg-white/15'
                        }`}
                      title="Canva Area Mode: Drag a bounding box tightly around any logo or text block"
                    >
                      {/* Official Canva Area Sparkles / Magic Wand SVG */}
                      <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 24 24">
                        <path
                          fillRule="evenodd"
                          clipRule="evenodd"
                          d="M8.128 2.118c.406 1.982 1.284 2.963 3.317 3.37a.254.254 0 1 1 0 .508c-1.983.406-2.91 1.328-3.316 3.361a.25.25 0 0 1-.242.197.25.25 0 0 1-.246-.21c-.406-1.982-1.28-2.942-3.313-3.348a.254.254 0 0 1 0-.509c1.983-.406 2.91-1.334 3.317-3.367a.25.25 0 0 1 .242-.191.25.25 0 0 1 .24.189Zm-2.63 7.55C4.64 9.41 4.14 8.998 3.97 8.14a.187.187 0 0 0-.374 0c-.257.857-.67 1.356-1.528 1.528a.187.187 0 0 0 0 .373c.858.258 1.357.671 1.528 1.528a.187.187 0 1 0 .374 0c.257-.857.67-1.356 1.528-1.528a.187.187 0 1 0 0-.373Zm4.783 5.39 6.144-6.666 1.896 1.635-6.607 6.426a1 1 0 0 1-1.433-1.395Zm9.112-6.087L17.442 7.29l.81-.88a1.322 1.322 0 1 1 1.893 1.844l-.823.8.07-.082Zm-8.31 9.264a2.495 2.495 0 0 0 1.677-.707l8.431-8.2a2.822 2.822 0 1 0-4.042-3.935l-7.97 8.648a2.49 2.49 0 0 0-.66 1.814c-.727-.141-1.395-.029-1.976.323-.908.549-1.365 1.547-1.515 2.376-.04.22-.131.336-.2.38a1.798 1.798 0 0 0-.827 1.485 1.5 1.5 0 0 0 .923 1.401c2.127.918 3.926.573 5.062-.522a3.66 3.66 0 0 0 1.098-3.063Zm-1.636-.247c.316.722.125 1.67-.499 2.271-.57.55-1.657.935-3.368.196-.035-.015-.047-.03-.051-.038a.108.108 0 0 1-.014-.058.25.25 0 0 1 .122-.201c.541-.357.794-.92.881-1.402.106-.585.402-1.093.78-1.322.305-.184.893-.319 1.942.34.118.074.18.152.207.214Z"
                        />
                      </svg>
                      <span>Area (Canva)</span>
                    </button>
                  </div>

                  {/* Scale in % Slider (Brush Mode) or Area Drag Guidance (Area Mode) */}
                  {eraseTool === 'brush' ? (
                    <div className="flex items-center gap-2 flex-1 min-w-[240px] max-w-md">
                      <span className={`text-[11px] font-bold uppercase tracking-wider whitespace-nowrap ${isLight ? 'text-amber-950' : 'text-amber-300'}`}>
                        Scale:
                      </span>
                      <input
                        type="range"
                        min={2}
                        max={100}
                        step={1}
                        value={brushScalePercent}
                        onChange={(e) => setBrushScalePercent(Number(e.target.value))}
                        className="flex-1 accent-amber-500 cursor-pointer h-1.5 bg-slate-400/50 rounded-lg"
                        title={`Eraser brush scale: ${brushScalePercent}% (${brushRadius * 2}px)`}
                      />
                      <span className={`text-xs font-mono font-bold border px-2 py-0.5 rounded-md min-w-[46px] text-center ${isLight ? 'bg-amber-200 text-slate-950 border-amber-500' : 'bg-amber-500 text-black border-amber-300'}`}>
                        {brushScalePercent}%
                      </span>
                      <div className="hidden sm:flex items-center gap-1">
                        {[5, 10, 20, 40].map((pct) => (
                          <button
                            key={pct}
                            type="button"
                            onClick={() => setBrushScalePercent(pct)}
                            className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold transition cursor-pointer border ${brushScalePercent === pct
                                ? 'bg-amber-400 text-slate-950 border-amber-500 shadow-xs'
                                : isLight
                                  ? 'bg-white text-slate-900 border-slate-300 hover:bg-amber-100'
                                  : 'bg-zinc-800 text-white border-white/25 hover:bg-zinc-700'
                              }`}
                          >
                            {pct}%
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className={`flex items-center gap-2 text-xs flex-1 ${isLight ? 'text-slate-900' : 'text-amber-200'}`}>
                      <span className={`font-bold ${isLight ? 'text-amber-950' : 'text-amber-300'}`}>Canva Area Mode:</span>
                      <span>
                        {eraseBoxes.length > 0 ? (
                          <span>
                            Selected <strong className="font-mono">{eraseBoxes.length} area{eraseBoxes.length > 1 ? 's' : ''}</strong> — ready to erase (drag across other logos to add more areas)
                          </span>
                        ) : (
                          'Drag a rectangle tightly around any logo or text. You can select multiple areas.'
                        )}
                      </span>
                    </div>
                  )}

                  {/* Crease Protect toggle */}
                  <button
                    type="button"
                    onClick={() => setIsSeamProtect((prev) => !prev)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer border shrink-0 shadow-xs ${isSeamProtect
                        ? 'bg-emerald-600 border-emerald-700 text-white hover:bg-emerald-700'
                        : isLight
                          ? 'bg-white border-slate-400 text-slate-900 hover:bg-slate-100'
                          : 'bg-zinc-800 border-white/30 text-white hover:bg-zinc-700'
                      }`}
                    title="When ON, preserves trouser pleats, creases, piping, and seams 100% and selectively removes only contrasting logo ink"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>Crease Protect: {isSeamProtect ? 'ON' : 'OFF'}</span>
                  </button>

                  {/* Canvas Zoom Controls (Erase Studio) */}
                  <div className={`flex items-center gap-1 rounded-lg p-0.5 border text-xs shrink-0 ${isLight ? 'bg-slate-200 border-slate-300' : 'bg-zinc-800 border-white/25'}`}>
                    <span className={`text-[10px] font-mono font-bold px-1 flex items-center gap-1 ${isLight ? 'text-slate-900' : 'text-white'}`}>
                      <ZoomIn className={`w-3 h-3 ${isLight ? 'text-amber-700' : 'text-amber-300'}`} />
                      <span>Zoom:</span>
                    </span>
                    {[1.0, 1.5, 2.0, 2.5].map((z) => (
                      <button
                        key={z}
                        type="button"
                        onClick={() => setEraseCanvasZoom(z)}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold transition cursor-pointer ${eraseCanvasZoom === z
                            ? 'bg-amber-400 text-slate-950'
                            : isLight ? 'text-slate-900 hover:bg-white' : 'text-white hover:bg-white/15'
                          }`}
                      >
                        {z}×
                      </button>
                    ))}
                    {eraseCanvasZoom > 1.0 && (
                      <button
                        type="button"
                        onClick={() => setEraseCanvasZoom(1.0)}
                        className={`px-1.5 py-0.5 rounded text-[9px] font-bold transition cursor-pointer ${isLight ? 'text-amber-900 hover:bg-white' : 'text-amber-300 hover:text-white'}`}
                        title="Reset zoom to 1×"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>

                {/* Row 2: Action Buttons */}
                <div className={`flex items-center justify-between gap-2 flex-wrap pt-2 border-t ${isLight ? 'border-amber-300' : 'border-white/20'}`}>
                  <div className="flex items-center gap-2 flex-wrap">
                    {/* Erase Logo Button */}
                    <button
                      type="button"
                      disabled={isErasing || (eraseTool === 'brush' ? rubStrokes.length === 0 : (eraseBoxes.length === 0 && !eraseBox))}
                      onClick={() => handleExecuteErase(false)}
                      className="px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 border border-amber-600 text-xs font-bold transition flex items-center gap-1.5 cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed shadow-sm"
                      title="Seamlessly blend and remove selected logo area(s) with surrounding fabric texture"
                    >
                      <Eraser className="w-3.5 h-3.5" />
                      <span>
                        {isErasing
                          ? 'Erasing…'
                          : eraseTool === 'brush'
                            ? 'Erase Rubbed Logo'
                            : eraseBoxes.length > 1
                              ? `Erase All (${eraseBoxes.length} Areas)`
                              : 'Erase Logo Area'}
                      </span>
                    </button>

                    {/* Erase & Snap HD Vector */}
                    {(() => {
                      const curRect = getImageElementRect();
                      const primaryBox = eraseBoxes[eraseBoxes.length - 1] || eraseBox;
                      const autoScalePx = Math.max(14, Math.min(80, Math.round(((curRect?.width || 380) * (primaryBox?.width || 12)) / 100)));
                      return (
                        <button
                          type="button"
                          disabled={isErasing || (eraseTool === 'brush' ? rubStrokes.length === 0 : (eraseBoxes.length === 0 && !eraseBox))}
                          onClick={() => handleExecuteErase(true)}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-xs"
                          title={`Erase unwanted AI logo and snap crisp HD vector logo at exact auto-detected size (${autoScalePx}px)`}
                        >
                          <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                          <span>Erase & Snap HD Vector ({autoScalePx}px)</span>
                        </button>
                      );
                    })()}

                    {/* Restore Seam */}
                    <button
                      type="button"
                      disabled={isErasing || (eraseTool === 'brush' ? rubStrokes.length === 0 : (eraseBoxes.length === 0 && !eraseBox))}
                      onClick={() => handleExecuteErase(false, true)}
                      className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shadow-xs"
                      title="Reconnect and repair a blurred vertical trouser crease line across the selected area"
                    >
                      <Scissors className="w-3.5 h-3.5 text-indigo-300" />
                      <span>🧵 Restore Seam</span>
                    </button>

                    {/* Clear Rub / Cancel Area */}
                    {(eraseBoxes.length > 0 || eraseBox || rubStrokes.length > 0) && (
                      <button
                        type="button"
                        onClick={handleClearStrokes}
                        className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition flex items-center gap-1 cursor-pointer ${isLight
                            ? 'border-gray-300 text-slate-700 hover:bg-black/5'
                            : 'border-white/20 text-white/70 hover:text-white hover:bg-white/10'
                          }`}
                        title="Clear the current selection"
                      >
                        <X className="w-3 h-3" />
                        <span>
                          {eraseTool === 'brush'
                            ? 'Clear Rub'
                            : eraseBoxes.length > 1
                              ? `Clear All (${eraseBoxes.length})`
                              : 'Cancel Area'}
                        </span>
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    {/* Undo Step Back */}
                    <button
                      type="button"
                      disabled={eraseUndoStack.length === 0}
                      onClick={handleUndoErase}
                      className={`px-2.5 py-1.5 rounded-lg border text-xs font-bold transition flex items-center gap-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${isLight
                          ? 'bg-sky-600 hover:bg-sky-700 text-white border-sky-700'
                          : 'bg-sky-500 hover:bg-sky-400 text-slate-950 border-sky-300'
                        }`}
                      title={eraseUndoStack.length > 0 ? `Step back to previous state before last erase (${eraseUndoStack.length} in history)` : 'Undo (no erase history)'}
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Undo {eraseUndoStack.length > 0 ? `(${eraseUndoStack.length})` : ''}</span>
                    </button>

                    {/* Redo */}
                    <button
                      type="button"
                      disabled={eraseRedoStack.length === 0}
                      onClick={handleRedoErase}
                      className={`px-2.5 py-1.5 rounded-lg border text-xs font-bold transition flex items-center gap-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${isLight
                          ? 'bg-sky-600 hover:bg-sky-700 text-white border-sky-700'
                          : 'bg-sky-500 hover:bg-sky-400 text-slate-950 border-sky-300'
                        }`}
                      title={eraseRedoStack.length > 0 ? `Redo previously undone erase (${eraseRedoStack.length} in history)` : 'Redo (no redo steps)'}
                    >
                      <RotateCw className="w-3.5 h-3.5" />
                      <span>Redo {eraseRedoStack.length > 0 ? `(${eraseRedoStack.length})` : ''}</span>
                    </button>

                    {/* Save to My Sets */}
                    {eraseUndoStack.length > 0 && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSaveToMySets()}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition shadow-md cursor-pointer disabled:opacity-50 flex items-center gap-1"
                        title="Save this erased image to My Sets archive"
                      >
                        <Bookmark className="w-3.5 h-3.5" />
                        <span>{busy ? 'Saving…' : 'Save to My Sets'}</span>
                      </button>
                    )}

                    {/* Done / Exit Erase Mode */}
                    <button
                      type="button"
                      onClick={() => {
                        setIsEraseMode(false);
                        setEraseCanvasZoom(1.0);
                        handleClearStrokes();
                      }}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1 border shadow-xs ${isLight
                          ? 'bg-slate-900 hover:bg-slate-800 text-white border-slate-900'
                          : 'bg-white hover:bg-zinc-200 text-slate-950 border-white'
                        }`}
                      title="Done / Exit Erase Mode"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Done</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Action Buttons bar & Option A / Option B Selector */}
            {result && (
              <div className="flex flex-wrap items-center justify-between gap-2 p-3 border-t border-white/10">
                <div className="flex items-center gap-2 flex-wrap">
                  {/* Option A / Option B Dual Pill */}
                  <div className="inline-flex rounded-full border border-emerald-500/40 p-0.5 bg-black/40">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveRenderOption('a');
                        setShowHdLogoOverlay(false);
                        setShowPantLogo(false);
                      }}
                      className={`px-3 py-1 rounded-full text-xs font-bold transition-all cursor-pointer ${activeRenderOption === 'a'
                          ? 'bg-blue-600 text-white shadow-xs'
                          : 'text-white/60 hover:text-white'
                        }`}
                      title="Pure raw AI generation without vector logo overlay"
                    >
                      🅰️ Option A (Clean AI)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveRenderOption('b');
                        setShowHdLogoOverlay(true);
                        setShowPantLogo(true);
                        setIsEraseMode(false);
                        setHdLogoScale((prev) => (prev && prev >= 6 ? prev : 48));
                        setPantLogoScale((prev) => (prev && prev >= 6 ? prev : 36));
                      }}
                      className={`px-3 py-1 rounded-full text-xs font-bold transition-all cursor-pointer ${activeRenderOption === 'b'
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'text-white/60 hover:text-white'
                        }`}
                      title="Crisp official vector PixelJadu logos applied at exact coordinates"
                    >
                      🅱️ Option B (HD Vector Brand)
                    </button>
                  </div>

                  {result && (
                    <button
                      type="button"
                      onClick={async () => {
                        const baseToUse = cleanResultBackup || result;
                        if (!baseToUse) return;
                        const win = window.open('', '_blank');
                        if (win) {
                          try {
                            win.document.write('<!DOCTYPE html><html><head><title>Loading PixelJadu Preview…</title><style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0f17;color:#94a3b8;font-family:sans-serif;font-size:14px;}</style></head><body>Preparing live edited preview…</body></html>');
                          } catch { }
                        }
                        let viewTarget = baseToUse;
                        const hasActiveBrandText = brandTextLayers.some((l) => l && l.enabled !== false && l.text.trim());
                        if (activeRenderOption === 'b' && (isAnyLogoActive || hasActiveBrandText)) {
                          try {
                            viewTarget = (await stampHdLogoOntoImage(baseToUse)) || baseToUse;
                          } catch { viewTarget = baseToUse; }
                        } else if (result) {
                          viewTarget = result;
                        }
                        safeOpenMediaInNewTab(viewTarget, `PixelJadu Live Preview (${activeRenderOption === 'b' ? 'HD Vector' : 'Clean'})`, win);
                      }}
                      className={`rounded-full border px-3 py-1 text-xs transition-colors font-semibold cursor-pointer inline-flex items-center gap-1 ${isLight
                        ? 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50'
                        : 'border-white/20 text-white/80 hover:text-white hover:border-white/50'
                        }`}
                      title="Open the current live edited preview in a new tab"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>View in new tab</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={async () => {
                      const baseToUse = cleanResultBackup || result;
                      let targetUrl = activeRenderOption === 'b' ? result : baseToUse;
                      if (!targetUrl) return;
                      const hasActiveBrandText = brandTextLayers.some((l) => l && l.enabled !== false && l.text.trim());
                      if (activeRenderOption === 'b' && (isAnyLogoActive || hasActiveBrandText)) {
                        try {
                          targetUrl = await stampHdLogoOntoImage(baseToUse || result);
                        } catch { }
                      }
                      setZoomCropImage(resolveImageUrl(targetUrl));
                      setZoomCropTitle(fivePoseItems[selectedPoseIndex]?.name || 'render-zoom');
                      setShowZoomCropModal(true);
                    }}
                    className={`rounded-full border px-3 py-1 text-xs font-semibold transition cursor-pointer flex items-center gap-1 ${isLight
                      ? 'border-gray-300 text-gray-800 hover:bg-gray-50'
                      : 'border-white/20 text-white/80 hover:text-white hover:border-white/50'
                      }`}
                    title="Open full interactive Zoom & Macro Crop Studio"
                  >
                    <ZoomIn className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Zoom Studio</span>
                  </button>

                  {/* Erase Logo Button */}
                  <button
                    type="button"
                    onClick={() => {
                      setIsEraseMode((prev) => !prev);
                      setEraseBox(null);
                      setEraseBoxes([]);
                    }}
                    className={`rounded-full border px-3 py-1 text-xs font-semibold transition cursor-pointer flex items-center gap-1.5 ${isEraseMode
                        ? 'border-amber-400 bg-amber-500/20 text-amber-300 shadow-xs'
                        : isLight
                          ? 'border-gray-300 text-gray-800 hover:bg-gray-50'
                          : 'border-white/20 text-white/80 hover:text-white hover:border-white/50'
                      }`}
                    title="Select any unwanted AI logo or defect on the garment to erase it cleanly"
                  >
                    <Eraser className="w-3.5 h-3.5 text-amber-400" />
                    <span>{isEraseMode ? 'Exit Erase' : 'Erase Logo'}</span>
                  </button>

                  {/* Undo Erase Button */}
                  {eraseUndoStack.length > 0 && (
                    <button
                      type="button"
                      onClick={handleUndoErase}
                      className={`rounded-full border px-2.5 py-1 text-xs font-semibold transition cursor-pointer flex items-center gap-1 ${isLight
                          ? 'border-gray-300 text-gray-800 hover:bg-gray-50'
                          : 'border-white/20 text-sky-400 hover:text-sky-300 hover:border-sky-400/50'
                        }`}
                      title="Undo last logo erasure"
                    >
                      <Undo2 className="w-3 h-3" />
                      <span>Undo Erase</span>
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  {result && (
                    <>
                      {currentEditGenIdRef.current && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleSaveToMySets('edited', { replaceOriginal: true })}
                          className="px-3.5 py-1.5 rounded-full text-xs font-bold bg-sky-600 hover:bg-sky-500 text-white shadow-md cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                          title="Overwrite the original image in My Sets with your current edits"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>Replace Original</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSaveToMySets('ready')}
                        className="px-3.5 py-1.5 rounded-full text-xs font-bold bg-amber-500 hover:bg-amber-400 text-black shadow-md cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                        title="Save current edited image as a new Ready to Use asset (Ctrl+S)"
                      >
                        <Bookmark className="w-3.5 h-3.5" />
                        <span>Save as New (Ready to Use)</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSaveToMySets('edited')}
                        className="px-3.5 py-1.5 rounded-full text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white shadow-md cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                        title="Save as new Edited image in My Sets"
                      >
                        <Bookmark className="w-3.5 h-3.5" />
                        <span>{busy ? 'Saving…' : 'Save to Edited'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const baseToUse = cleanResultBackup || result;
                          if (baseToUse) {
                            setZoomCropImage(baseToUse);
                            setZoomCropTitle('render-crop');
                            setShowZoomCropModal(true);
                          }
                        }}
                        className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition cursor-pointer flex items-center gap-1.5 ${isLight
                            ? 'border-gray-300 text-gray-700 hover:bg-gray-100'
                            : 'border-white/20 text-white/80 hover:bg-white/10 hover:text-white'
                          }`}
                        title="Crop any section of this render and save to Ready to Use or Edited"
                      >
                        <Crop className="w-3.5 h-3.5 text-sky-400" />
                        <span>Crop View</span>
                      </button>
                      {autoSaveStatus && (
                        <span className="flex items-center gap-1 px-3 py-1 rounded-full bg-emerald-950/80 text-emerald-400 border border-emerald-500/40 text-xs font-bold shadow-xs">
                          <Check className="w-3 h-3" /> {autoSaveStatus}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          const baseToUse = cleanResultBackup || result;
                          if (!baseToUse) return;
                          const win = window.open('', '_blank');
                          if (win) {
                            try {
                              win.document.write('<!DOCTYPE html><html><head><title>Loading PixelJadu Preview…</title><style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0f17;color:#94a3b8;font-family:sans-serif;font-size:14px;}</style></head><body>Preparing high-resolution render preview…</body></html>');
                            } catch { }
                          }
                          let viewTarget = baseToUse;
                          if (isAnyLogoActive || hasActiveBrandText) {
                            try {
                              viewTarget = await stampHdLogoOntoImage(baseToUse) || baseToUse;
                            } catch { viewTarget = baseToUse; }
                          }
                          safeOpenMediaInNewTab(viewTarget, `PixelJadu Render (${activeRenderOption === 'b' ? 'HD Vector' : 'Clean'})`, win);
                        }}
                        className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition cursor-pointer flex items-center gap-1.5 ${isLight
                            ? 'border-gray-300 text-gray-700 hover:bg-gray-100'
                            : 'border-white/20 text-white/80 hover:bg-white/10 hover:text-white'
                          }`}
                        title="Open this render preview full-screen in a new tab"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Open in new tab</span>
                      </button>
                    </>
                  )}

                  {onExportEditedToBulk && result && (
                    <button
                      type="button"
                      onClick={async () => {
                        const baseToUse = cleanResultBackup || result;
                        const finalUrl = (isAnyLogoActive || hasActiveBrandText)
                          ? await stampHdLogoOntoImage(baseToUse)
                          : baseToUse;
                        onExportEditedToBulk(finalUrl, initialEraseImageName);
                      }}
                      className="rounded-full bg-[#C9A468] hover:brightness-105 text-[#14110B] px-3.5 py-1.5 text-xs font-bold transition shadow-sm cursor-pointer flex items-center gap-1"
                      title="Save this edited lossless PNG directly into Bulk Studio → My Sets (Edited)"
                    >
                      <span>Save to Bulk My Sets</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={!result}
                    onClick={async () => {
                      if (!result) return;
                      const baseToUse = cleanResultBackup || result;
                      const downloadTarget = (isAnyLogoActive || hasActiveBrandText)
                        ? await stampHdLogoOntoImage(baseToUse)
                        : baseToUse;
                      await downloadDirectFile(
                        downloadTarget,
                        `shivnaresh-${activeRenderOption === 'b' ? 'option-b-branded' : 'option-a-clean'}-${Date.now()}.png`
                      );
                    }}
                    className="rounded-full bg-[#e5373f] hover:bg-[#d42d35] text-white px-3.5 py-1.5 text-xs font-bold transition shadow-sm cursor-pointer flex items-center gap-1 disabled:opacity-50"
                    title={activeRenderOption === 'b' ? 'Direct high-res 1807×3000 download with crisp HD vector branding stamped at exact coordinates' : 'Direct high-res 1807×3000 download of clean AI render'}
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{activeRenderOption === 'b' ? '⬇️ Download 1807×3000 (HD Vector)' : '⬇️ Download 1807×3000 (Clean AI)'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setIsEditOpen((prev) => !prev)}
                    className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-all ${isEditOpen
                      ? 'bg-[#e5373f] text-white border-[#e5373f]'
                      : isLight
                        ? 'border-[#e5373f] text-[#e5373f] hover:bg-[#e5373f] hover:text-white'
                        : 'border-[#e5373f]/60 text-[#ff9aa0] hover:border-[#e5373f] hover:text-white'
                      }`}
                  >
                    {isEditOpen ? 'Close edit' : 'Edit render'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setResult(null);
                      setFivePoseItems([]);
                    }}
                    className={`rounded-full border px-2.5 py-1.5 text-xs transition-colors font-medium ${isLight
                      ? 'border-gray-200 text-gray-500 hover:text-red-600 hover:border-red-300'
                      : 'border-white/10 text-white/40 hover:text-red-400 hover:border-red-500/30'
                      }`}
                    title="Clear this preview from canvas"
                  >
                    Clear
                  </button>
                </div>
              </div>
            )}

            {/* HD Logo Stamp Controls Strip */}
            {result && (activeRenderOption === 'b' || isAnyLogoActive || hasActiveBrandText) && (
              <div className={`border-t px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs ${isLight ? 'bg-emerald-50/80 border-emerald-200 text-emerald-950' : 'bg-emerald-950/30 border-emerald-500/20 text-emerald-200'}`}>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-bold text-[11px] text-emerald-600 uppercase tracking-wider">✨ Branding:</span>

                  {/* 4 Slot Selector Buttons */}
                  <div className="inline-flex rounded-full border border-emerald-500/30 p-0.5 bg-black/30">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveLogoTarget('chest');
                        if (!showHdLogoOverlay) setShowHdLogoOverlay(true);
                      }}
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-all cursor-pointer ${activeLogoTarget === 'chest' ? 'bg-emerald-500 text-white shadow-xs' : 'text-current opacity-70 hover:opacity-100'
                        }`}
                    >
                      👕 Chest {showHdLogoOverlay ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveLogoTarget('pant');
                        if (!showPantLogo) setShowPantLogo(true);
                      }}
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-all cursor-pointer ${activeLogoTarget === 'pant' ? 'bg-emerald-500 text-white shadow-xs' : 'text-current opacity-70 hover:opacity-100'
                        }`}
                    >
                      👖 Lower {showPantLogo ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveLogoTarget('back');
                        if (!showBackLogo) setShowBackLogo(true);
                      }}
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-all cursor-pointer ${activeLogoTarget === 'back' ? 'bg-emerald-500 text-white shadow-xs' : 'text-current opacity-70 hover:opacity-100'
                        }`}
                    >
                      🎒 Back {showBackLogo ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveLogoTarget('extra');
                        if (!showExtraLogo) setShowExtraLogo(true);
                      }}
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-all cursor-pointer ${activeLogoTarget === 'extra' ? 'bg-emerald-500 text-white shadow-xs' : 'text-current opacity-70 hover:opacity-100'
                        }`}
                    >
                      ➕ Extra {showExtraLogo ? 'ON' : 'OFF'}
                    </button>
                  </div>

                  {/* Logo Style Selector for Active Target */}
                  <div className="inline-flex rounded-full border border-emerald-500/30 p-0.5 bg-black/30">
                    <button
                      type="button"
                      onClick={() => setActiveTargetStyle('classic')}
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-all cursor-pointer ${getActiveTargetStyle() === 'classic' ? 'bg-emerald-500 text-white shadow-xs' : 'text-current opacity-70 hover:opacity-100'
                        }`}
                      title="Classic Cheetah + Curved Text"
                    >
                      Classic
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTargetStyle('modern')}
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-all cursor-pointer ${getActiveTargetStyle() === 'modern' ? 'bg-emerald-500 text-white shadow-xs' : 'text-current opacity-70 hover:opacity-100'
                        }`}
                      title="Modern Speed-Slash Icon (Negative Space Claw Cuts)"
                    >
                      ⚡ Speed
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTargetStyle('embroidered')}
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-all cursor-pointer ${getActiveTargetStyle() === 'embroidered' ? 'bg-emerald-500 text-white shadow-xs' : 'text-current opacity-70 hover:opacity-100'
                        }`}
                      title="Authentic Needle & Thread Embroidered (3D Stitch Weave)"
                    >
                      🧵 Thread
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTargetStyle('sn-chrome')}
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-all cursor-pointer ${getActiveTargetStyle() === 'sn-chrome' ? 'bg-emerald-500 text-white shadow-xs' : 'text-current opacity-70 hover:opacity-100'
                        }`}
                      title="Glossy 3D Metallic SN Badge (preserves shine on any color)"
                    >
                      SN 3D Shine
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTargetStyle('sn')}
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-all cursor-pointer ${getActiveTargetStyle() === 'sn' ? 'bg-emerald-500 text-white shadow-xs' : 'text-current opacity-70 hover:opacity-100'
                        }`}
                      title="SN Monogram Logo"
                    >
                      SN
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTargetStyle('dualtone')}
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-all cursor-pointer ${getActiveTargetStyle() === 'dualtone' ? 'bg-emerald-500 text-white shadow-xs' : 'text-current opacity-70 hover:opacity-100'
                        }`}
                      title="Dual-Tone Textured Cheetah + Separate Text Color"
                    >
                      Dual-Tone
                    </button>
                    {customLogoUrl && (
                      <button
                        type="button"
                        onClick={() => setActiveTargetStyle('custom')}
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-all cursor-pointer ${getActiveTargetStyle() === 'custom' ? 'bg-emerald-500 text-white shadow-xs' : 'text-current opacity-70 hover:opacity-100'
                          }`}
                        title="Uploaded Transparent HD Logo"
                      >
                        {customLogoName}
                      </button>
                    )}
                    <label
                      className="px-2 py-0.5 rounded-full text-[10px] font-bold border border-dashed border-emerald-400/50 text-emerald-300 hover:bg-emerald-500/15 cursor-pointer"
                      title="Upload Transparent HD Logo"
                    >
                      + Upload
                      <input type="file" accept="image/png,image/webp,image/svg+xml" onChange={handleUploadCustomLogo} className="hidden" />
                    </label>
                  </div>

                  {/* Auto Match Color */}
                  <button
                    type="button"
                    onClick={() => {
                      setIsAutoLogoColor(true);
                      autoDetectContrastColor();
                    }}
                    className="px-2 py-0.5 rounded-full text-[9px] font-bold bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 flex items-center gap-1 cursor-pointer"
                    title="Auto-detect high contrast color from fabric for current logo"
                  >
                    <span>🤖 Auto Contrast</span>
                  </button>

                  {/* Quick Sports Swatches */}
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {BRAND_COLOR_PRESETS.map((p) => (
                      <button
                        key={p.hex}
                        type="button"
                        onClick={() => {
                          setIsAutoLogoColor(false);
                          setActiveTargetColor(p.hex);
                        }}
                        title={`${p.name} (${p.hex})`}
                        className={`w-4 h-4 rounded-full border transition-all cursor-pointer ${getActiveTargetColor().toLowerCase() === p.hex.toLowerCase()
                          ? 'ring-2 ring-emerald-500 scale-110 border-white'
                          : 'border-white/30 opacity-80 hover:opacity-100 hover:scale-105'
                          }`}
                        style={{ backgroundColor: p.hex }}
                      />
                    ))}
                    {/* Color Wheel + Hex input */}
                    <div className="flex items-center gap-1 bg-black/40 border border-emerald-500/30 rounded-full px-2 py-0.5 ml-0.5">
                      <input
                        type="color"
                        value={getActiveTargetColor().startsWith('#') && getActiveTargetColor().length === 7 ? getActiveTargetColor() : '#ffffff'}
                        onChange={(e) => {
                          setIsAutoLogoColor(false);
                          setActiveTargetColor(e.target.value);
                        }}
                        className="w-3.5 h-3.5 rounded-full cursor-pointer border-0 bg-transparent p-0"
                        title="Pick custom color or use eyedropper"
                      />
                      <input
                        type="text"
                        value={getActiveTargetColor()}
                        onChange={(e) => {
                          setIsAutoLogoColor(false);
                          setActiveTargetColor(e.target.value);
                        }}
                        placeholder="#ffffff"
                        className="w-14 bg-transparent text-[10px] font-mono text-white outline-none"
                        maxLength={7}
                      />
                    </div>
                  </div>

                  {/* 3D Model Pose Presets */}
                  <div className="flex items-center gap-1 bg-black/30 border border-emerald-500/30 rounded-full px-2 py-0.5">
                    <span className="text-[9px] font-bold text-emerald-400 uppercase">Pose:</span>
                    <button
                      type="button"
                      onClick={() => applyPoseContour('front')}
                      className={`px-1.5 py-0.2 rounded text-[9px] font-semibold transition cursor-pointer ${hdLogoCurveDirection === 'standard' && Math.abs(hdLogoAngle) <= 3
                          ? 'bg-emerald-500 text-white font-bold'
                          : 'opacity-70 hover:opacity-100 hover:text-white'
                        }`}
                      title="Front facing stance"
                    >
                      🧍 Front
                    </button>
                    <button
                      type="button"
                      onClick={() => applyPoseContour('angled-left')}
                      className={`px-1.5 py-0.2 rounded text-[9px] font-semibold transition cursor-pointer ${hdLogoCurveDirection === 'left'
                          ? 'bg-emerald-500 text-white font-bold'
                          : 'opacity-70 hover:opacity-100 hover:text-white'
                        }`}
                      title="3/4 Turn Left stance"
                    >
                      🏃 3/4 Left
                    </button>
                    <button
                      type="button"
                      onClick={() => applyPoseContour('angled-right')}
                      className={`px-1.5 py-0.2 rounded text-[9px] font-semibold transition cursor-pointer ${hdLogoCurveDirection === 'right'
                          ? 'bg-emerald-500 text-white font-bold'
                          : 'opacity-70 hover:opacity-100 hover:text-white'
                        }`}
                      title="3/4 Turn Right stance"
                    >
                      🚶 3/4 Right
                    </button>
                  </div>

                  <div className="flex items-center gap-1 ml-1">
                    <span className="text-[10px] opacity-75">Preset:</span>
                    <button
                      type="button"
                      onClick={() => {
                        setShowHdLogoOverlay(true);
                        setShowPantLogo(true);
                        setActiveLogoTarget('chest');
                      }}
                      className="px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/20 hover:bg-emerald-500/30 cursor-pointer"
                    >
                      🥋 Both
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowBackLogo(true);
                        setActiveLogoTarget('back');
                      }}
                      className="px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/20 hover:bg-emerald-500/30 cursor-pointer"
                    >
                      🎒 Back
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowExtraLogo(true);
                        setActiveLogoTarget('extra');
                      }}
                      className="px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/20 hover:bg-emerald-500/30 cursor-pointer"
                    >
                      ➕ Extra
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-[11px]">
                  <span className="text-[10px] font-bold text-emerald-400 uppercase">
                    {`${activeLogoTarget.toUpperCase()}:`}
                  </span>
                  <label className="flex items-center gap-1.5">
                    <span className="text-[10px] opacity-75 font-medium">Size</span>
                    <input
                      type="range"
                      min={6}
                      max={70}
                      step={1}
                      value={getActiveScale()}
                      onChange={(e) => updateActiveScale(Number(e.target.value))}
                      className="w-14 accent-emerald-500 cursor-pointer"
                    />
                    <input
                      type="number"
                      min={6}
                      max={70}
                      step={1}
                      value={getActiveScale()}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (!isNaN(val)) updateActiveScale(val);
                      }}
                      className="w-12 px-1 py-0.5 text-center text-[10px] font-mono rounded bg-black/50 border border-emerald-500/40 text-white focus:outline-none focus:border-emerald-400"
                      title="Exact Size number"
                    />
                  </label>
                  <label className="flex items-center gap-1.5">
                    <span className="text-[10px] opacity-75 font-medium">X %</span>
                    <input
                      type="range"
                      min={2}
                      max={98}
                      step={0.5}
                      value={getActiveX()}
                      onChange={(e) => updateActiveX(Number(e.target.value))}
                      className="w-14 accent-emerald-500 cursor-pointer"
                    />
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step={0.5}
                      value={getActiveX()}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (!isNaN(val)) updateActiveX(val);
                      }}
                      className="w-13 px-1 py-0.5 text-center text-[10px] font-mono rounded bg-black/50 border border-emerald-500/40 text-white focus:outline-none focus:border-emerald-400"
                      title="Exact X horizontal position in %"
                    />
                  </label>
                  <label className="flex items-center gap-1.5">
                    <span className="text-[10px] opacity-75 font-medium">Y %</span>
                    <input
                      type="range"
                      min={2}
                      max={98}
                      step={0.5}
                      value={getActiveY()}
                      onChange={(e) => updateActiveY(Number(e.target.value))}
                      className="w-14 accent-emerald-500 cursor-pointer"
                    />
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step={0.5}
                      value={getActiveY()}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (!isNaN(val)) updateActiveY(val);
                      }}
                      className="w-13 px-1 py-0.5 text-center text-[10px] font-mono rounded bg-black/50 border border-emerald-500/40 text-white focus:outline-none focus:border-emerald-400"
                      title="Exact Y vertical position in %"
                    />
                  </label>
                  <label className="flex items-center gap-1.5">
                    <span className="text-[10px] opacity-75 font-medium">Tilt °</span>
                    <input
                      type="range"
                      min={-25}
                      max={25}
                      step={0.5}
                      value={getActiveAngle()}
                      onChange={(e) => updateActiveAngle(Number(e.target.value))}
                      className="w-14 accent-emerald-500 cursor-pointer"
                      title="Tilt & slant to match athletic muscle angle"
                    />
                    <input
                      type="number"
                      min={-25}
                      max={25}
                      step={0.5}
                      value={getActiveAngle()}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (!isNaN(val)) updateActiveAngle(val);
                      }}
                      className="w-12 px-1 py-0.5 text-center text-[10px] font-mono rounded bg-black/50 border border-emerald-500/40 text-white focus:outline-none focus:border-emerald-400"
                      title="Exact Tilt degrees"
                    />
                  </label>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSaveToMySets()}
                    className="px-2.5 py-1 rounded text-[10px] font-bold bg-emerald-600 hover:bg-emerald-500 text-white shadow-xs cursor-pointer flex items-center gap-1 ml-1 disabled:opacity-50"
                    title="Permanently burn all active vector-sharp official logos into the image file and save to My Sets"
                  >
                    <Bookmark className="w-3 h-3" />
                    <span>{busy ? 'Saving…' : '💾 Save to My Sets'}</span>
                  </button>
                  {cleanResultBackup && (
                    <button
                      type="button"
                      onClick={() => {
                        setResult(cleanResultBackup);
                        setFivePoseItems((prev) =>
                          prev.map((p, i) => (i === selectedPoseIndex ? { ...p, url: cleanResultBackup } : p))
                        );
                        setCleanResultBackup(null);
                      }}
                      className="px-2 py-1 rounded text-[10px] font-semibold border border-white/20 hover:bg-white/10 text-white cursor-pointer ml-1"
                      title="Revert back to clean original render without burned logos"
                    >
                      ↩️ Revert to Clean AI
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* EDIT PANEL (Placed underneath generated image in Result Canvas) */}
            {result && isEditOpen && (
              <div className={`border-t p-4 transition-all ${isLight ? 'border-gray-200 bg-gray-50 text-gray-900' : 'border-white/10 bg-black/40 text-white'
                }`}>
                <div className="flex items-center justify-between border-b pb-2 mb-3 border-current/10">
                  <div className="flex items-center gap-2">
                    <Sliders className="h-4 w-4 text-current/70" />
                    <div>
                      <h4 className="text-xs font-semibold uppercase tracking-wider">Edit Studio</h4>
                      <p className={`text-[10px] ${isLight ? 'text-gray-500' : 'text-white/50'}`}>
                        Takes current render as reference &middot; ({quality.toUpperCase()} · {creditCost} Credit{creditCost > 1 ? 's' : ''})
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsEditOpen(false)}
                    className="text-xs opacity-50 hover:opacity-100 p-1"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="space-y-3 text-xs">
                  {/* Base reference badge */}
                  <div className="flex items-center gap-2.5 rounded-xl border border-emerald-500/30 p-2 bg-emerald-500/10">
                    <img src={result} alt="Base" className="h-12 w-10 rounded-md object-cover border border-emerald-500/40" />
                    <div className="min-w-0 flex-1">
                      <span className="text-[10px] font-semibold text-emerald-500 uppercase tracking-wider block">Current render locked as base</span>
                      <p className={`text-[10px] truncate ${isLight ? 'text-gray-600' : 'text-white/60'}`}>Modifications will apply on this base image</p>
                    </div>
                  </div>

                  {/* Optional Reference Upload */}
                  <div>
                    <label className={`block text-[10px] font-semibold uppercase tracking-wider mb-1 ${isLight ? 'text-gray-600' : 'text-white/60'}`}>
                      Optional: Upload Reference Garment / Detail
                    </label>
                    <input
                      ref={editRefInput}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        const { dataUrl } = await compressImageForUpload(f);
                        setEditRefImage({ url: dataUrl, name: f.name });
                      }}
                    />
                    {editRefImage ? (
                      <div className={`flex items-center justify-between rounded-xl border p-2 ${isLight ? 'border-gray-200 bg-gray-50 text-gray-900' : 'border-white/10 bg-black/30'}`}>
                        <div className="flex items-center gap-2 min-w-0">
                          <img src={resolveImageUrl(editRefImage.url)} alt="Ref" className="h-10 w-8 rounded object-cover" />
                          <span className="text-xs truncate">{editRefImage.name}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setEditRefImage(null)}
                          className="text-xs text-rose-500 font-semibold hover:underline"
                        >
                          Remove
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => editRefInput.current?.click()}
                        className={`w-full rounded-xl border border-dashed p-2 text-center text-xs transition ${isLight ? 'border-gray-300 bg-white hover:bg-gray-50 text-gray-800 font-medium' : 'border-white/20 bg-black/20 hover:border-white/40 text-white/70'
                          }`}
                      >
                        + Add Reference Image (Optional)
                      </button>
                    )}
                  </div>

                  {/* Edit Prompt Instructions */}
                  <div>
                    <label className={`block text-[10px] font-bold uppercase tracking-wider mb-1 ${isLight ? 'text-slate-900' : 'text-white/60'}`}>
                      What changes would you like to make? (Instructions)
                    </label>
                    <textarea
                      value={editPrompt}
                      onChange={(e) => setEditPrompt(e.target.value)}
                      rows={2}
                      placeholder="e.g. Change jersey color to navy blue with red accents, adjust sleeve length, athletic studio lighting"
                      className={`w-full rounded-xl border p-2.5 text-xs focus:outline-none transition-colors ${isLight
                        ? 'bg-white border-gray-300 text-gray-900 placeholder:text-gray-400 focus:border-[#e5373f]'
                        : 'bg-black/50 border-white/10 text-white placeholder:text-white/30 focus:border-white/40'
                        }`}
                    />
                  </div>

                  {/* Trigger Edit Button */}
                  <button
                    type="button"
                    onClick={() => {
                      if (isLocked) {
                        setError('Your account generation credits are locked by an administrator.');
                        return;
                      }
                      if (isGlobalBusy) {
                        setError('Another generation is currently in progress. Please wait.');
                        return;
                      }
                      if (!user) {
                        window.location.href = '/login?next=' + encodeURIComponent(window.location.pathname + window.location.search);
                        return;
                      }
                      setIsEditingRender(true);
                      setShowConfirmModal(true);
                    }}
                    disabled={isGlobalBusy || isLocked}
                    className="w-full rounded-full bg-[#e5373f] py-2.5 text-xs font-bold uppercase tracking-wider text-white hover:bg-[#d42d35] disabled:opacity-50 transition-colors shadow-md"
                  >
                    Generate Edit ({quality.toUpperCase()} &middot; {creditCost} Credit{creditCost > 1 ? 's' : ''}) &rarr;
                  </button>
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>
    )}

    {/* Try-On Model Lightbox (same tab overlay, closes back to exact scroll position) */}
    {modelLightboxItem && (
      <div
        role="dialog"
        aria-modal="true"
        onClick={() => setModelLightboxItem(null)}
        className="fixed inset-0 z-[100] flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm cursor-zoom-out"
      >
        <div
          className="relative max-h-[92vh] max-w-[92vw] flex flex-col items-center gap-3"
          onClick={() => setModelLightboxItem(null)}
        >
          <img
            src={resolveImageUrl(modelLightboxItem.url)}
            alt={modelLightboxItem.name}
            onError={(e) => {
              const el = e.currentTarget;
              const mid = (modelLightboxItem as any).id;
              const fallbackPath = mid ? `/models/${String(mid).split('/').map(encodeURIComponent).join('/')}` : '';
              if (fallbackPath && !el.src.includes(fallbackPath)) {
                el.src = fallbackPath;
              }
            }}
            className="max-h-[82vh] max-w-[90vw] rounded-xl object-contain shadow-2xl border border-white/15"
          />
          <div className="flex items-center gap-3" onClick={(e) => e.stopPropagation()}>
            <span className="text-xs font-semibold text-white/90">{modelLightboxItem.name}</span>
            <button
              type="button"
              onClick={() => {
                toggleModelSelection(modelLightboxItem);
                setModelLightboxItem(null);
              }}
              className={`rounded-full px-4 py-1.5 text-xs font-bold transition cursor-pointer ${selectedModels.some((p) => p && p.url === modelLightboxItem.url) || model?.url === modelLightboxItem.url
                ? 'bg-zinc-700 text-white hover:bg-zinc-600'
                : 'bg-[#e5373f] text-white hover:bg-[#d42d35]'
                }`}
            >
              {selectedModels.some((p) => p && p.url === modelLightboxItem.url) || model?.url === modelLightboxItem.url
                ? 'Deselect Model'
                : 'Select Model'}
            </button>
            <button
              type="button"
              onClick={() => setModelLightboxItem(null)}
              className="rounded-full bg-white/15 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/25 cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    )}

    {/* Global floating upload progress pill (visible across all tabs so uploads never look lost) */}
    {((uploadProgress && pageView !== 'studio') || (mySetsGlobalUpload && pageView !== 'my-sets')) && (() => {
      const active = uploadProgress && pageView !== 'studio'
        ? { label: `Uploading ${uploadProgress.kind === 'model' ? 'models' : 'garments'}`, cur: uploadProgress.current, tot: uploadProgress.total, pct: uploadProgress.pct ?? Math.round((uploadProgress.current / (uploadProgress.total || 1)) * 100) }
        : { label: 'Uploading to My Sets', cur: mySetsGlobalUpload!.current, tot: mySetsGlobalUpload!.total, pct: mySetsGlobalUpload!.pct ?? Math.round((mySetsGlobalUpload!.current / (mySetsGlobalUpload!.total || 1)) * 100) };
      return (
        <div className="fixed bottom-4 right-4 z-[120] w-64 rounded-2xl border border-emerald-500/40 bg-[#0b1210]/95 backdrop-blur-md p-3 shadow-2xl text-white space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-bold text-emerald-400 truncate">{active.label}…</span>
            <span className="font-mono font-bold tabular-nums">{active.pct}%</span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-white/15 overflow-hidden">
            <div className="h-full bg-emerald-500 transition-all duration-150 ease-out" style={{ width: `${Math.max(2, Math.min(100, active.pct))}%` }} />
          </div>
          <p className="text-[10px] text-white/60">{active.cur} of {active.tot} done · continues in background</p>
        </div>
      );
    })()}
  </div>
);
}
