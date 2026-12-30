export interface LogoCutStroke {
  x: number; // 0..100 % of main image width
  y: number; // 0..100 % of main image height
  r: number; // brush radius in % of main image width
}

export interface LogoQuadPoint {
  x: number;
  y: number;
}

export type LogoQuadCorners = [LogoQuadPoint, LogoQuadPoint, LogoQuadPoint, LogoQuadPoint];

export type LogoPrintFinish = 'sublimation' | 'screenprint' | 'embroidery';

export interface BrandTextLayer {
  id: string;
  name?: string;
  text: string; // single or multi-line (\n)
  fontFamily: string;
  fontWeight?: number; // 400..900
  italic?: boolean;
  uppercase?: boolean;
  align?: 'left' | 'center' | 'right';
  color: string;
  outlineColor?: string;
  outlineWidth?: number; // 0..12
  letterSpacing?: number; // px relative to base font
  lineHeight?: number; // multiplier 0.9..2.0
  stretchX?: number; // horizontal width multiplier 0.4..2.5 (default 1)
  x: number; // 0..100 % of image width
  y: number; // 0..100 % of image height
  widthPct: number; // normalized % of image width (4..90)
  angle: number; // -180..180 deg
  turn?: number; // -1..1
  tilt?: number; // -1..1
  wrapX?: number; // -1..1
  wrapY?: number; // -1..1
  bend?: number; // -30..30
  bulge?: number; // -1..1 (middle curve / chest bulge or pinch)
  wave?: number; // -1..1 (S-wave drape across left-mid-right)
  printFinish?: LogoPrintFinish;
  fabricBlend?: boolean;
  autoSkinMask?: boolean;
  enabled?: boolean;
}

export interface RenderLogoSlotParams {
  ctx: CanvasRenderingContext2D;
  logoImg: HTMLImageElement | HTMLCanvasElement;
  centerX: number;
  centerY: number;
  logoW: number;
  logoH: number;
  angleRad: number;
  persp: number;
  tiltY?: number;
  /** Centered 3D horizontal turn (-1..1, neutral 0). When provided, overrides persp with perspective foreshortening. */
  turn?: number;
  /** Centered 3D vertical tilt (-1..1, neutral 0). When provided, overrides tiltY with perspective foreshortening. */
  tilt?: number;
  /** Cylindrical horizontal wrap around torso/sleeve (-1..1, neutral 0). */
  wrapX?: number;
  /** Cylindrical vertical wrap around chest/shoulder (-1..1, neutral 0). */
  wrapY?: number;
  /** Optional 4-corner perspective quad in normalized canvas coordinates (0..1: TL, TR, BR, BL). */
  quadCorners?: LogoQuadCorners;
  bend?: number; // -30..30
  bulge?: number; // -1..1 (middle bulge/pinch)
  wave?: number; // -1..1 (S-wave drape)
  fabricBlend?: boolean; // default true
  surfaceWarp?: boolean; // default true when fabricBlend is true
  /** Real print finish shader: sublimation | screenprint | embroidery (default screenprint). */
  printFinish?: LogoPrintFinish;
  autoSkinMask?: boolean; // default false
  cutStrokes?: LogoCutStroke[];
  canvasW: number;
  canvasH: number;
}

const UNIT_QUAD: LogoQuadCorners = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

const clampByte = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

const clampUnit = (v: number) => (Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);

/** Solve 3x3 projective homography mapping 4 source points to 4 destination points (TL, TR, BR, BL). */
export function computeHomography3x3(src: LogoQuadCorners, dst: LogoQuadCorners): number[] | null {
  // Build 8x9 augmented matrix for A * h = b with h[8] = 1
  const m: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const sx = src[i].x;
    const sy = src[i].y;
    const dx = dst[i].x;
    const dy = dst[i].y;
    m.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy, dx]);
    m.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy, dy]);
  }

  for (let col = 0; col < 8; col++) {
    let pivot = col;
    let maxAbs = Math.abs(m[col][col]);
    for (let row = col + 1; row < 8; row++) {
      const a = Math.abs(m[row][col]);
      if (a > maxAbs) {
        maxAbs = a;
        pivot = row;
      }
    }
    if (maxAbs < 1e-10) return null;
    if (pivot !== col) {
      const tmp = m[col];
      m[col] = m[pivot];
      m[pivot] = tmp;
    }
    const diag = m[col][col];
    for (let j = col; j <= 8; j++) m[col][j] /= diag;
    for (let row = 0; row < 8; row++) {
      if (row === col) continue;
      const factor = m[row][col];
      if (factor === 0) continue;
      for (let j = col; j <= 8; j++) m[row][j] -= factor * m[col][j];
    }
  }

  return [m[0][8], m[1][8], m[2][8], m[3][8], m[4][8], m[5][8], m[6][8], m[7][8], 1];
}

/** Project normalized logo corners (-0.5..0.5) through clean independent perspective turn (yaw) and tilt (pitch).
 * Avoids cross-axis diagonal shear so combining left/right + up/down never twists the logo into a diamond. */
export function buildTurnTiltQuad(turn = 0, tilt = 0): LogoQuadCorners {
  const yaw = clampUnit(turn) * 0.78;   // max ~45° — natural garment angle, never crushes to a sliver
  const pitch = clampUnit(tilt) * 0.78; // max ~45°
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);
  const camD = 3.2;

  const base: LogoQuadCorners = [
    { x: -0.5, y: -0.5 },
    { x: 0.5, y: -0.5 },
    { x: 0.5, y: 0.5 },
    { x: -0.5, y: 0.5 },
  ];
  return base.map(({ x, y }) => {
    const x1 = x * cosY;
    const y1 = y * cosP;
    const z = -x * sinY + y * sinP;
    const p = camD / Math.max(0.8, camD - z);
    return { x: x1 * p, y: y1 * p };
  }) as LogoQuadCorners;
}

/** Inverse-map planar UV (0..1) through simultaneous cylindrical X/Y wrap, arc bend, middle bulge, and S-wave. */
export function applyCylindricalWrapInverse(
  u: number,
  v: number,
  wrapX = 0,
  wrapY = 0,
  bend = 0,
  bulge = 0,
  wave = 0
): { u: number; v: number } | null {
  const wx = clampUnit(wrapX);
  const wy = clampUnit(wrapY);
  const bg = clampUnit(bulge);
  const wv = clampUnit(wave);
  let nx = (u - 0.5) * 2;
  let ny = (v - 0.5) * 2;

  if (Math.abs(bend) > 0.5) {
    ny -= bend * 0.016 * (nx * nx - 0.5);
  }
  if (Math.abs(wv) > 0.01) {
    ny -= wv * 0.28 * Math.sin(nx * Math.PI);
  }
  if (Math.abs(bg) > 0.01) {
    const r2 = Math.min(1, (nx * nx + ny * ny) * 0.55);
    const k = 1 / Math.max(0.45, 1 + bg * 0.42 * (1 - r2));
    nx *= k;
    ny *= k;
  }

  let sx = nx;
  let sy = ny;
  if (Math.abs(wx) > 0.01) {
    if (Math.abs(sx) > 1.001) return null;
    const alpha = Math.abs(wx) * 1.15;
    const sinA = Math.sin(alpha);
    const clampedX = Math.max(-1, Math.min(1, sx * sinA));
    sx = Math.asin(clampedX) / alpha;
    // Subtle perpendicular curvature toward cylinder edges
    const bulgeX = 1 - sx * sx;
    sy = sy / (1 + wx * 0.16 * bulgeX);
  }
  if (Math.abs(wy) > 0.01) {
    if (Math.abs(sy) > 1.001) return null;
    const beta = Math.abs(wy) * 1.15;
    const sinB = Math.sin(beta);
    const clampedY = Math.max(-1, Math.min(1, sy * sinB));
    sy = Math.asin(clampedY) / beta;
    const bulgeY = 1 - sy * sy;
    sx = sx / (1 + wy * 0.16 * bulgeY);
  }

  const outU = sx * 0.5 + 0.5;
  const outV = sy * 0.5 + 0.5;
  const eps = 1e-6;
  if (outU < -eps || outU > 1 + eps || outV < -eps || outV > 1 + eps) return null;
  return {
    u: Math.max(0, Math.min(1, outU)),
    v: Math.max(0, Math.min(1, outV)),
  };
}

/** Inverse-map canvas pixel (x, y) through 3x3 homography, cylindrical X/Y wrap, and arc bend to logo UV. */
export function mapCanvasPointToLogoUv(
  x: number,
  y: number,
  invHomography: number[],
  wrapX = 0,
  wrapY = 0,
  bend = 0,
  bulge = 0,
  wave = 0
): { u: number; v: number } | null {
  const d = invHomography[6] * x + invHomography[7] * y + invHomography[8];
  if (Math.abs(d) < 1e-6) return null;
  const u = (invHomography[0] * x + invHomography[1] * y + invHomography[2]) / d;
  const v = (invHomography[3] * x + invHomography[4] * y + invHomography[5]) / d;
  if (u < -0.25 || u > 1.25 || v < -0.25 || v > 1.25) return null;
  return applyCylindricalWrapInverse(u, v, wrapX, wrapY, bend, bulge, wave);
}

/** Map centered turn/tilt (-1..1, neutral 0) to foreshortened canvas scale factors */
export function turnTiltToScale(turn = 0, tilt = 0): { scaleX: number; scaleY: number } {
  const t = clampUnit(turn);
  const v = clampUnit(tilt);
  return {
    scaleX: Math.max(0.45, Math.cos(t * 0.78)),
    scaleY: Math.max(0.45, Math.cos(v * 0.78)),
  };
}

/** Build 2D prefix-sum table (stride w+1) over normalized luminance for O(1) box means */
export function buildLuminanceIntegral(lum: Float32Array, w: number, h: number): Float64Array {
  const sw = w + 1;
  const sat = new Float64Array(sw * (h + 1));
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const sRow = y * sw;
    const nRow = (y + 1) * sw;
    for (let x = 0; x < w; x++) {
      sat[nRow + x + 1] = lum[row + x] + sat[sRow + x + 1] + sat[nRow + x] - sat[sRow + x];
    }
  }
  return sat;
}

function sampleBoxMean(sat: Float64Array, w: number, h: number, x: number, y: number, r: number): number {
  const cx = x < 0 ? 0 : x >= w ? w - 1 : x;
  const cy = y < 0 ? 0 : y >= h ? h - 1 : y;
  const x0 = Math.max(0, cx - r);
  const y0 = Math.max(0, cy - r);
  const x1 = Math.min(w - 1, cx + r);
  const y1 = Math.min(h - 1, cy + r);
  const sw = w + 1;
  const sum =
    sat[(y1 + 1) * sw + (x1 + 1)] -
    sat[y0 * sw + (x1 + 1)] -
    sat[(y1 + 1) * sw + x0] +
    sat[y0 * sw + x0];
  return sum / ((x1 - x0 + 1) * (y1 - y0 + 1));
}

/** Compute 2-scale smoothed drape/wrinkle displacement (px) and local crease relief */
export function computeSurfaceWarpAt(
  sat: Float64Array,
  w: number,
  h: number,
  x: number,
  y: number,
  rFine: number,
  rCoarse: number,
  warpGain: number,
  maxDisp: number
): { dx: number; dy: number; crease: number } {
  const s1 = Math.max(2, Math.round(rFine * 1.2));
  const s2 = Math.max(4, Math.round(rCoarse * 0.45));
  const gx1 = sampleBoxMean(sat, w, h, x + s1, y, rFine) - sampleBoxMean(sat, w, h, x - s1, y, rFine);
  const gy1 = sampleBoxMean(sat, w, h, x, y + s1, rFine) - sampleBoxMean(sat, w, h, x, y - s1, rFine);
  const gx2 = sampleBoxMean(sat, w, h, x + s2, y, rCoarse) - sampleBoxMean(sat, w, h, x - s2, y, rCoarse);
  const gy2 = sampleBoxMean(sat, w, h, x, y + s2, rCoarse) - sampleBoxMean(sat, w, h, x, y - s2, rCoarse);

  const gx = gx1 * 0.25 + gx2 * 0.75;
  const gy = gy1 * 0.25 + gy2 * 0.75;
  // Stripe-safe gate: suppress warp across sharp high-contrast seam/stripe/logo edges so letterforms stay crisp
  const gradMag = Math.hypot(gx1, gy1);
  const stripeAtten = gradMag > 0.12 ? Math.max(0.0, 1 - (gradMag - 0.12) * 5.5) : 1;
  const dx = Math.max(-maxDisp, Math.min(maxDisp, gx * warpGain * stripeAtten));
  const dy = Math.max(-maxDisp, Math.min(maxDisp, gy * warpGain * stripeAtten));
  const crease = sampleBoxMean(sat, w, h, x, y, rFine) - sampleBoxMean(sat, w, h, x, y, rCoarse);
  return { dx, dy, crease };
}

/** Sample border pixels around the logo box to estimate surrounding garment RGB */
export function estimateBorderFabricColor(data: Uint8ClampedArray, w: number, h: number): [number, number, number] {
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;
  const stepX = Math.max(1, Math.floor(w / 24));
  const stepY = Math.max(1, Math.floor(h / 24));

  for (let x = 0; x < w; x += stepX) {
    for (const y of [0, Math.max(0, h - 1)]) {
      const idx = (y * w + x) * 4;
      if (data[idx + 3] > 20) {
        rSum += data[idx];
        gSum += data[idx + 1];
        bSum += data[idx + 2];
        count++;
      }
    }
  }
  for (let y = 0; y < h; y += stepY) {
    for (const x of [0, Math.max(0, w - 1)]) {
      const idx = (y * w + x) * 4;
      if (data[idx + 3] > 20) {
        rSum += data[idx];
        gSum += data[idx + 1];
        bSum += data[idx + 2];
        count++;
      }
    }
  }
  if (count === 0) return [128, 128, 128];
  return [Math.round(rSum / count), Math.round(gSum / count), Math.round(bSum / count)];
}

/** Build soft mask (1 = garment/keep, 0 = studio backdrop/clip) when logo spills off a uniform studio background edge. */
function buildGarmentClipMask(
  ctx: CanvasRenderingContext2D,
  gData: Uint8ClampedArray,
  boxY: number,
  boxW: number,
  boxH: number,
  canvasW: number,
  canvasH: number
): Float32Array | null {
  // Sample outer left & right canvas margins SEPARATELY along the logo's Y band
  const yStart = Math.max(0, boxY);
  const yEnd = Math.min(canvasH - 1, boxY + boxH - 1);
  const bandH = Math.max(1, yEnd - yStart + 1);
  const yStep = Math.max(1, Math.floor(bandH / 24));

  const sampleMargin = (sx: number): { r: number; g: number; b: number; mad: number; sat: number } | null => {
    try {
      const col = ctx.getImageData(sx, yStart, 1, bandH).data;
      const pts: Array<[number, number, number]> = [];
      for (let ry = 0; ry < col.length / 4; ry += yStep) {
        const p = ry * 4;
        if (col[p + 3] > 200) pts.push([col[p], col[p + 1], col[p + 2]]);
      }
      if (pts.length < 4) return null;
      const rs = pts.map((s) => s[0]).sort((a, b) => a - b);
      const gs = pts.map((s) => s[1]).sort((a, b) => a - b);
      const bs = pts.map((s) => s[2]).sort((a, b) => a - b);
      const mid = Math.floor(pts.length / 2);
      const r = rs[mid];
      const g = gs[mid];
      const b = bs[mid];
      let madSum = 0;
      for (let i = 0; i < pts.length; i++) {
        madSum += Math.hypot(pts[i][0] - r, pts[i][1] - g, pts[i][2] - b);
      }
      const mad = madSum / pts.length;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      return { r, g, b, mad, sat };
    } catch {
      return null;
    }
  };

  // Pick only genuinely uniform, low-chroma studio backdrop margins (never mix cloth + backdrop)
  const left = sampleMargin(2);
  const right = canvasW > 6 ? sampleMargin(canvasW - 3) : null;
  const candidates = [left, right].filter(
    (m): m is { r: number; g: number; b: number; mad: number; sat: number } =>
      m !== null && m.mad <= 16 && m.sat <= 28
  );
  if (candidates.length === 0) return null;
  // Choose the most uniform margin (lowest MAD)
  candidates.sort((a, b) => a.mad - b.mad);
  const bg = candidates[0];
  const bgR = bg.r;
  const bgG = bg.g;
  const bgB = bg.b;
  const bgRG = bgR - bgG;
  const bgGB = bgG - bgB;

  // Vignette-safe RGB + chroma distance (tightened so grey/white garments on matching backdrops never flood-fill)
  const rgbThresh = 38;
  const chromaThresh = 8;
  const stepThresh = 10;
  const n = boxW * boxH;
  const bgFlag = new Uint8Array(n); // 1 = connected studio background
  const queue = new Int32Array(n);
  let qHead = 0;
  let qTail = 0;
  let borderTotal = 0;
  let borderBg = 0;

  const isBg = (idx: number): boolean => {
    const p = idx * 4;
    const r = gData[p];
    const g = gData[p + 1];
    const b = gData[p + 2];
    if (Math.hypot(r - bgR, g - bgG, b - bgB) > rgbThresh) return false;
    return (
      Math.abs((r - g) - bgRG) <= chromaThresh &&
      Math.abs((g - b) - bgGB) <= chromaThresh
    );
  };

  const canStep = (fromIdx: number, toIdx: number): boolean => {
    if (!isBg(toIdx)) return false;
    const p1 = fromIdx * 4;
    const p2 = toIdx * 4;
    return (
      Math.hypot(gData[p1] - gData[p2], gData[p1 + 1] - gData[p2 + 1], gData[p1 + 2] - gData[p2 + 2]) <= stepThresh
    );
  };

  const trySeed = (x: number, y: number) => {
    borderTotal++;
    const idx = y * boxW + x;
    if (isBg(idx)) {
      borderBg++;
      if (!bgFlag[idx]) {
        bgFlag[idx] = 1;
        queue[qTail++] = idx;
      }
    }
  };

  for (let x = 0; x < boxW; x++) {
    trySeed(x, 0);
    if (boxH > 1) trySeed(x, boxH - 1);
  }
  for (let y = 1; y < boxH - 1; y++) {
    trySeed(0, y);
    if (boxW > 1) trySeed(boxW - 1, y);
  }

  // Skip if logo is fully inside garment (<2% bg edge) or surrounded by matching-color backdrop (>70% bg edge)
  const bgRatio = borderBg / Math.max(1, borderTotal);
  if (bgRatio < 0.02 || bgRatio > 0.70) return null;

  // Skip when the garment interior itself matches the studio backdrop (e.g. grey hoodie on grey wall),
  // otherwise flood-fill wipes out both logo and text across the whole chest on export.
  const cx0 = Math.floor(boxW * 0.25);
  const cx1 = Math.max(cx0 + 1, Math.ceil(boxW * 0.75));
  const cy0 = Math.floor(boxH * 0.25);
  const cy1 = Math.max(cy0 + 1, Math.ceil(boxH * 0.75));
  const cStepX = Math.max(1, Math.floor((cx1 - cx0) / 16));
  const cStepY = Math.max(1, Math.floor((cy1 - cy0) / 16));
  let centerTotal = 0;
  let centerBg = 0;
  for (let y = cy0; y < cy1; y += cStepY) {
    for (let x = cx0; x < cx1; x += cStepX) {
      centerTotal++;
      if (isBg(y * boxW + x)) centerBg++;
    }
  }
  if (centerTotal > 0 && centerBg / centerTotal >= 0.50) return null;

  // 4-connected BFS flood fill from backdrop border pixels, stopping at sharp garment edge
  while (qHead < qTail) {
    const idx = queue[qHead++];
    const x = idx % boxW;
    const y = (idx - x) / boxW;
    if (x > 0) {
      const ni = idx - 1;
      if (!bgFlag[ni] && canStep(idx, ni)) { bgFlag[ni] = 1; queue[qTail++] = ni; }
    }
    if (x < boxW - 1) {
      const ni = idx + 1;
      if (!bgFlag[ni] && canStep(idx, ni)) { bgFlag[ni] = 1; queue[qTail++] = ni; }
    }
    if (y > 0) {
      const ni = idx - boxW;
      if (!bgFlag[ni] && canStep(idx, ni)) { bgFlag[ni] = 1; queue[qTail++] = ni; }
    }
    if (y < boxH - 1) {
      const ni = idx + boxW;
      if (!bgFlag[ni] && canStep(idx, ni)) { bgFlag[ni] = 1; queue[qTail++] = ni; }
    }
  }

  // Abort clipping if flood-fill leaked into the garment interior or wiped most of the logo box
  let totalBg = 0;
  for (let i = 0; i < n; i++) if (bgFlag[i]) totalBg++;
  let centerErased = 0;
  let centerCheckTotal = 0;
  for (let y = cy0; y < cy1; y += cStepY) {
    for (let x = cx0; x < cx1; x += cStepX) {
      centerCheckTotal++;
      if (bgFlag[y * boxW + x]) centerErased++;
    }
  }
  if (totalBg / Math.max(1, n) > 0.65 || (centerCheckTotal > 0 && centerErased / centerCheckTotal >= 0.50)) {
    return null;
  }

  // Clean 1px edge trim so zero white halo/sliver leaks onto anti-aliased backdrop pixels
  const mask = new Float32Array(n);
  for (let y = 0; y < boxH; y++) {
    for (let x = 0; x < boxW; x++) {
      const idx = y * boxW + x;
      if (bgFlag[idx]) {
        mask[idx] = 0;
        continue;
      }
      let bgNeighbors = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= boxH) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= boxW) continue;
          if (bgFlag[ny * boxW + nx]) bgNeighbors++;
        }
      }
      mask[idx] = bgNeighbors >= 3 ? 0 : bgNeighbors > 0 ? 0.25 : 1;
    }
  }
  return mask;
}

/** Detect foreground skin/hand pixels while guarding against beige/tan garments */
export function isSkinTonePixel(
  r: number,
  g: number,
  b: number,
  fabricRgb: [number, number, number]
): boolean {
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  const looksLikeSkin =
    r > 95 &&
    g > 40 &&
    b > 20 &&
    maxC - minC > 15 &&
    Math.abs(r - g) > 15 &&
    r > g &&
    r > b;
  if (!looksLikeSkin) return false;

  const [fr, fg, fb] = fabricRgb;
  const fabricDist = Math.hypot(r - fr, g - fg, b - fb);
  // If surrounding garment itself has very similar RGB (e.g. beige/tan tee), skip cut
  return fabricDist > 34;
}

function sampleBilinearRgba(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  fx: number,
  fy: number
): [number, number, number, number] {
  const cx = fx < 0 ? 0 : fx > w - 1 ? w - 1 : fx;
  const cy = fy < 0 ? 0 : fy > h - 1 ? h - 1 : fy;
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = x0 + 1 < w ? x0 + 1 : x0;
  const y1 = y0 + 1 < h ? y0 + 1 : y0;
  const tx = cx - x0;
  const ty = cy - y0;
  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;
  const i00 = (y0 * w + x0) * 4;
  const i10 = (y0 * w + x1) * 4;
  const i01 = (y1 * w + x0) * 4;
  const i11 = (y1 * w + x1) * 4;
  return [
    data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11,
    data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11,
    data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11,
    data[i00 + 3] * w00 + data[i10 + 3] * w10 + data[i01 + 3] * w01 + data[i11 + 3] * w11,
  ];
}

/** Draw logo with 4-corner perspective homography, simultaneous turn/tilt + cylindrical wrap, cut mask, auto skin-cut, and fabric blend */
export function renderRealisticLogoSlot({
  ctx,
  logoImg,
  centerX,
  centerY,
  logoW,
  logoH,
  angleRad,
  persp,
  tiltY = 1.0,
  turn,
  tilt,
  wrapX = 0,
  wrapY = 0,
  quadCorners,
  bend = 0,
  bulge = 0,
  wave = 0,
  fabricBlend = true,
  surfaceWarp = fabricBlend,
  printFinish = 'screenprint',
  autoSkinMask = false,
  cutStrokes = [],
  canvasW,
  canvasH,
}: RenderLogoSlotParams): void {
  const hasTurn = typeof turn === 'number' && Number.isFinite(turn);
  const hasTilt = typeof tilt === 'number' && Number.isFinite(tilt);
  const clampedTurn = hasTurn ? clampUnit(turn) : 0;
  const clampedTilt = hasTilt ? clampUnit(tilt) : 0;
  const clampedWrapX = clampUnit(wrapX);
  const clampedWrapY = clampUnit(wrapY);
  const clampedBulge = clampUnit(bulge);
  const clampedWave = clampUnit(wave);
  const hasQuad = Array.isArray(quadCorners) && quadCorners.length === 4;
  const hasWrap = Math.abs(clampedWrapX) > 0.01 || Math.abs(clampedWrapY) > 0.01;
  const hasTurnTilt = Math.abs(clampedTurn) > 0.01 || Math.abs(clampedTilt) > 0.01;
  const hasBend = Math.abs(bend) > 0.5 || Math.abs(clampedBulge) > 0.01 || Math.abs(clampedWave) > 0.01;
  const useMeshWarp = hasQuad || hasWrap || hasTurnTilt || hasBend;

  const mapped = turnTiltToScale(clampedTurn, clampedTilt);
  const effPersp = hasTurn ? mapped.scaleX : Number.isFinite(persp) ? persp : 1.0;
  const effTiltY = hasTilt ? mapped.scaleY : Number.isFinite(tiltY) ? tiltY : 1.0;
  const absPersp = Math.max(0.15, Math.abs(effPersp));
  const absTilt = Math.max(0.15, Math.abs(effTiltY));
  const effW = logoW * absPersp;
  const effH = logoH * absTilt;
  const bendAmp = (Math.abs(bend) * 0.012 + Math.abs(clampedWave) * 0.16 + Math.abs(clampedBulge) * 0.18) * effH;
  const pad = Math.ceil(bendAmp) + (fabricBlend ? 18 : 8);

  // Build destination quad in main-canvas pixel coords when using mesh warp
  let dstQuad: LogoQuadCorners | null = null;
  let invH: number[] | null = null;
  if (useMeshWarp) {
    if (hasQuad) {
      dstQuad = quadCorners.map((p) => ({ x: p.x * canvasW, y: p.y * canvasH })) as LogoQuadCorners;
    } else {
      const cosA = Math.cos(angleRad);
      const sinA = Math.sin(angleRad);
      const qW = hasTurn ? logoW : logoW * effPersp;
      const qH = hasTilt ? logoH : logoH * effTiltY;
      dstQuad = buildTurnTiltQuad(clampedTurn, clampedTilt).map(({ x, y }) => {
        const lx = x * qW;
        const ly = y * qH;
        return {
          x: centerX + lx * cosA - ly * sinA,
          y: centerY + lx * sinA + ly * cosA,
        };
      }) as LogoQuadCorners;
    }
    invH = computeHomography3x3(dstQuad, UNIT_QUAD);
  }

  let boxX: number;
  let boxY: number;
  let boxW: number;
  let boxH: number;
  if (dstQuad && invH) {
    const xs = dstQuad.map((p) => p.x);
    const ys = dstQuad.map((p) => p.y);
    const minX = Math.max(0, Math.floor(Math.min(...xs) - pad));
    const minY = Math.max(0, Math.floor(Math.min(...ys) - pad));
    const maxX = Math.min(canvasW, Math.ceil(Math.max(...xs) + pad));
    const maxY = Math.min(canvasH, Math.ceil(Math.max(...ys) + pad));
    boxX = minX;
    boxY = minY;
    boxW = maxX - minX;
    boxH = maxY - minY;
  } else {
    const cos = Math.abs(Math.cos(angleRad));
    const sin = Math.abs(Math.sin(angleRad));
    boxW = Math.min(canvasW, Math.ceil(effW * cos + effH * sin) + pad * 2);
    boxH = Math.min(canvasH, Math.ceil(effW * sin + effH * cos) + pad * 2);
    boxX = Math.max(0, Math.min(canvasW - boxW, Math.floor(centerX - boxW / 2)));
    boxY = Math.max(0, Math.min(canvasH - boxH, Math.floor(centerY - boxH / 2)));
  }

  if (boxW < 4 || boxH < 4) return;

  // Prefilter manual cut strokes overlapping the bounding box
  const activeStrokes =
    cutStrokes.length > 0
      ? cutStrokes
          .map((s) => ({
            sx: (s.x / 100) * canvasW - boxX,
            sy: (s.y / 100) * canvasH - boxY,
            sr: Math.max(3, (s.r / 100) * canvasW),
          }))
          .filter((s) => s.sx + s.sr >= 0 && s.sy + s.sr >= 0 && s.sx - s.sr <= boxW && s.sy - s.sr <= boxH)
      : [];

  // 1. Prepare source logo pixels (either flat offscreen canvas for mesh warp, or pre-transformed bbox canvas)
  let srcData: Uint8ClampedArray | null = null;
  let srcW = 0;
  let srcH = 0;
  let logoCanvas: HTMLCanvasElement | null = null;
  let lCtx: CanvasRenderingContext2D | null = null;

  if (invH) {
    const rawW = (logoImg as HTMLImageElement).naturalWidth || logoImg.width || Math.round(logoW) || 360;
    const rawH = (logoImg as HTMLImageElement).naturalHeight || logoImg.height || Math.round(logoH) || 210;
    const sScale = Math.min(1, 2048 / Math.max(1, rawW, rawH));
    srcW = Math.max(1, Math.round(rawW * sScale));
    srcH = Math.max(1, Math.round(rawH * sScale));
    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = srcW;
    srcCanvas.height = srcH;
    const sCtx = srcCanvas.getContext('2d');
    if (sCtx) {
      sCtx.imageSmoothingEnabled = true;
      sCtx.imageSmoothingQuality = 'high';
      sCtx.drawImage(logoImg, 0, 0, srcW, srcH);
      try {
        srcData = sCtx.getImageData(0, 0, srcW, srcH).data;
      } catch {
        srcData = null;
      }
    }
    if (!srcData) {
      ctx.save();
      ctx.translate(centerX, centerY);
      ctx.rotate(angleRad);
      ctx.scale(effPersp, effTiltY);
      ctx.globalAlpha = 0.96;
      ctx.drawImage(logoImg, -logoW / 2, -logoH / 2, logoW, logoH);
      ctx.restore();
      return;
    }
  } else {
    logoCanvas = document.createElement('canvas');
    logoCanvas.width = boxW;
    logoCanvas.height = boxH;
    lCtx = logoCanvas.getContext('2d');
    if (!lCtx) {
      ctx.save();
      ctx.translate(centerX, centerY);
      ctx.rotate(angleRad);
      ctx.scale(effPersp, effTiltY);
      ctx.globalAlpha = 0.96;
      ctx.drawImage(logoImg, -logoW / 2, -logoH / 2, logoW, logoH);
      ctx.restore();
      return;
    }
    lCtx.imageSmoothingEnabled = true;
    lCtx.imageSmoothingQuality = 'high';
    lCtx.save();
    lCtx.translate(centerX - boxX, centerY - boxY);
    lCtx.rotate(angleRad);
    lCtx.scale(effPersp, effTiltY);
    lCtx.drawImage(logoImg, -logoW / 2, -logoH / 2, logoW, logoH);
    lCtx.restore();

    // Apply manual Cut Logo Brush strokes (soft-feathered destination-out)
    if (activeStrokes.length > 0) {
      lCtx.save();
      lCtx.globalCompositeOperation = 'destination-out';
      for (const s of activeStrokes) {
        const grad = lCtx.createRadialGradient(s.sx, s.sy, s.sr * 0.35, s.sx, s.sy, s.sr);
        grad.addColorStop(0, 'rgba(0,0,0,1)');
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        lCtx.fillStyle = grad;
        lCtx.beginPath();
        lCtx.arc(s.sx, s.sy, s.sr, 0, Math.PI * 2);
        lCtx.fill();
      }
      lCtx.restore();
    }
  }

  // Compute radial feather attenuation for mesh-warp path
  const evalCutAlpha = (x: number, y: number): number => {
    let a = 1;
    for (let k = 0; k < activeStrokes.length; k++) {
      const s = activeStrokes[k];
      const dist = Math.hypot(x - s.sx, y - s.sy);
      if (dist >= s.sr) continue;
      const inner = s.sr * 0.35;
      if (dist <= inner) return 0;
      a *= (dist - inner) / (s.sr - inner);
    }
    return a;
  };

  // 2. Read underlying garment pixels for Auto Skin Mask + Fabric Fold Blend
  let garmentImgData: ImageData | null = null;
  try {
    garmentImgData = ctx.getImageData(boxX, boxY, boxW, boxH);
  } catch {
    garmentImgData = null;
  }

  if (!garmentImgData || (!fabricBlend && !autoSkinMask)) {
    if (invH && srcData) {
      const outCanvas = document.createElement('canvas');
      outCanvas.width = boxW;
      outCanvas.height = boxH;
      const oCtx = outCanvas.getContext('2d');
      if (oCtx) {
        const outImg = oCtx.createImageData(boxW, boxH);
        const oData = outImg.data;
        for (let y = 0; y < boxH; y++) {
          for (let x = 0; x < boxW; x++) {
            const uv = mapCanvasPointToLogoUv(boxX + x, boxY + y, invH, clampedWrapX, clampedWrapY, bend, clampedBulge, clampedWave);
            if (!uv) continue;
            const [lr, lg, lb, rawA] = sampleBilinearRgba(srcData, srcW, srcH, uv.u * (srcW - 1), uv.v * (srcH - 1));
            const cutA = activeStrokes.length > 0 ? evalCutAlpha(x, y) : 1;
            const a = rawA * cutA;
            if (a <= 1) continue;
            const p = (y * boxW + x) * 4;
            oData[p] = clampByte(lr);
            oData[p + 1] = clampByte(lg);
            oData[p + 2] = clampByte(lb);
            oData[p + 3] = clampByte(a);
          }
        }
        oCtx.putImageData(outImg, 0, 0);
        ctx.save();
        ctx.globalAlpha = 0.96;
        ctx.drawImage(outCanvas, boxX, boxY);
        ctx.restore();
        return;
      }
    }
    if (logoCanvas) {
      ctx.save();
      ctx.globalAlpha = 0.96;
      ctx.drawImage(logoCanvas, boxX, boxY);
      ctx.restore();
      return;
    }
    ctx.save();
    ctx.translate(centerX, centerY);
    ctx.rotate(angleRad);
    ctx.scale(effPersp, effTiltY);
    ctx.globalAlpha = 0.96;
    ctx.drawImage(logoImg, -logoW / 2, -logoH / 2, logoW, logoH);
    ctx.restore();
    return;
  }

  const lData = !invH && lCtx ? lCtx.getImageData(0, 0, boxW, boxH).data : null;
  const gData = garmentImgData.data;
  const fabricRgb = autoSkinMask ? estimateBorderFabricColor(gData, boxW, boxH) : ([128, 128, 128] as [number, number, number]);

  // Precompute garment luminance map (0..1) and mean luminance for fold warp & shading
  const garmentClipMask = fabricBlend
    ? buildGarmentClipMask(ctx, gData, boxY, boxW, boxH, canvasW, canvasH)
    : null;
  const lum = new Float32Array(boxW * boxH);
  let lumSum = 0;
  for (let i = 0; i < boxW * boxH; i++) {
    const p = i * 4;
    const lv = (0.2126 * gData[p] + 0.7152 * gData[p + 1] + 0.0722 * gData[p + 2]) / 255;
    lum[i] = lv;
    lumSum += lv;
  }
  const meanLum = Math.max(0.15, Math.min(0.85, lumSum / Math.max(1, boxW * boxH)));

  // Optional skin mask buffer with 1-pass feathering
  let skinAlpha: Float32Array | null = null;
  if (autoSkinMask) {
    const rawSkin = new Float32Array(boxW * boxH);
    for (let i = 0; i < boxW * boxH; i++) {
      const p = i * 4;
      rawSkin[i] = isSkinTonePixel(gData[p], gData[p + 1], gData[p + 2], fabricRgb) ? 1 : 0;
    }
    skinAlpha = new Float32Array(boxW * boxH);
    for (let y = 0; y < boxH; y++) {
      for (let x = 0; x < boxW; x++) {
        let sum = 0;
        let cnt = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= boxH) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= boxW) continue;
            sum += rawSkin[ny * boxW + nx];
            cnt++;
          }
        }
        skinAlpha[y * boxW + x] = 1 - sum / cnt;
      }
    }
  }

  // 3. Single O(W*H) pass: homography + cylindrical wrap + 2-scale drape/crease warp + illumination-ratio shading + grain
  const useSurfaceWarp = fabricBlend && surfaceWarp;
  const refDim = Math.max(logoW, logoH);
  const dispScale = fabricBlend ? Math.min(1.6, Math.max(0.6, refDim / 200)) : 0;
  const sat = useSurfaceWarp ? buildLuminanceIntegral(lum, boxW, boxH) : null;
  const rFine = Math.max(3, Math.min(5, Math.round(refDim * 0.02)));
  const rCoarse = Math.max(12, Math.min(28, Math.round(Math.min(boxW, boxH) * 0.18)));
  const warpGain = dispScale * 10;
  const maxDisp = Math.min(3.5, Math.max(1.2, refDim * 0.012));
  const useEmbroideryShadow = fabricBlend && printFinish === 'embroidery';
  const embShOff = useEmbroideryShadow ? Math.max(1, Math.min(2, Math.round(refDim / 200))) : 0;
  // Store warped alpha map when rendering embroidery so raised contact shadow follows turn/tilt/wrap/bend/cuts 1:1
  const embAlphaBuf = useEmbroideryShadow ? new Float32Array(boxW * boxH) : null;
  const fgRgbBuf = useEmbroideryShadow ? new Uint8ClampedArray(boxW * boxH * 3) : null;

  for (let y = 0; y < boxH; y++) {
    for (let x = 0; x < boxW; x++) {
      const idx = y * boxW + x;
      let lr: number;
      let lg: number;
      let lb: number;
      let alpha: number;
      let crease = 0;
      let dx = 0;
      let dy = 0;

      if (sat) {
        const warp = computeSurfaceWarpAt(sat, boxW, boxH, x, y, rFine, rCoarse, warpGain, maxDisp);
        dx = warp.dx;
        dy = warp.dy;
        crease = warp.crease;
      } else if (fabricBlend && x > 0 && x < boxW - 1 && y > 0 && y < boxH - 1) {
        dx = (lum[idx + 1] - lum[idx - 1]) * dispScale * 4;
        dy = (lum[idx + boxW] - lum[idx - boxW]) * dispScale * 4;
      }

      if (invH && srcData) {
        const uv = mapCanvasPointToLogoUv(boxX + x + dx, boxY + y + dy, invH, clampedWrapX, clampedWrapY, bend, clampedBulge, clampedWave);
        if (!uv) continue;
        const [sr, sg, sb, rawA] = sampleBilinearRgba(srcData, srcW, srcH, uv.u * (srcW - 1), uv.v * (srcH - 1));
        alpha = (rawA / 255) * 0.96;
        if (activeStrokes.length > 0) alpha *= evalCutAlpha(x, y);
        if (garmentClipMask) alpha *= garmentClipMask[idx];
        if (skinAlpha) alpha *= skinAlpha[idx];
        if (alpha <= 0.01) continue;
        lr = sr;
        lg = sg;
        lb = sb;
      } else if (lData) {
        if (sat) {
          const [sr, sg, sb, rawA] = sampleBilinearRgba(lData, boxW, boxH, x + dx, y + dy);
          alpha = (rawA / 255) * 0.96;
          if (garmentClipMask) alpha *= garmentClipMask[idx];
          if (skinAlpha) alpha *= skinAlpha[idx];
          if (alpha <= 0.01) continue;
          lr = sr;
          lg = sg;
          lb = sb;
        } else {
          const sx = Math.max(0, Math.min(boxW - 1, Math.round(x + dx)));
          const sy = Math.max(0, Math.min(boxH - 1, Math.round(y + dy)));
          const sIdx = (sy * boxW + sx) * 4;
          alpha = (lData[sIdx + 3] / 255) * 0.96;
          if (garmentClipMask) alpha *= garmentClipMask[idx];
          if (skinAlpha) alpha *= skinAlpha[idx];
          if (alpha <= 0.01) continue;
          lr = lData[sIdx];
          lg = lData[sIdx + 1];
          lb = lData[sIdx + 2];
        }
      } else {
        continue;
      }

      const p = idx * 4;
      if (fabricBlend) {
        const localLum = lum[idx];
        // Luminance-only illumination ratio: preserves exact brand hex hue while following deep fold shadows
        const illumRatio = Math.max(0.35, Math.min(1.25, localLum / meanLum));
        const softDelta = Math.max(-0.42, Math.min(0.28, (illumRatio - 1) + crease * 0.85));
        const logoLum = (0.2126 * lr + 0.7152 * lg + 0.0722 * lb) / 255;

        const strength =
          printFinish === 'sublimation' ? 0.90 : printFinish === 'embroidery' ? 0.76 : 0.68;
        const minShade =
          printFinish === 'sublimation' ? 0.46 : printFinish === 'embroidery' ? 0.52 : 0.52;

        if (logoLum < 0.18) {
          // Rich black stays truly black — only subtle crease sheen on bright highlights
          const highlightLift = Math.max(0, softDelta) * (printFinish === 'sublimation' ? 42 : 26);
          lr = clampByte(lr + highlightLift);
          lg = clampByte(lg + highlightLift);
          lb = clampByte(lb + highlightLift);
        } else {
          // Pull pure digital white slightly toward ambient garment lighting so it stops glowing like a sticker
          const whiteMatte = logoLum > 0.85 ? (printFinish === 'screenprint' ? 0.91 : 0.88) : 1.0;
          const shade = Math.max(minShade, Math.min(1.08, (1 + softDelta * strength) * whiteMatte));
          lr = clampByte(lr * shade);
          lg = clampByte(lg * shade);
          lb = clampByte(lb * shade);
        }

        if (printFinish === 'embroidery') {
          // Attenuate stitch ridges on small chest logos so they never produce harsh diagonal zebra moire
          const embFade = Math.min(1, Math.max(0.22, refDim / 180));
          const ridge = Math.sin((x + y * 0.55) * 1.45);
          const stitchDelta = (logoLum > 0.5 ? ridge * 10 - 4 : ridge * 9 + 3) * embFade;
          lr = clampByte(lr + stitchDelta);
          lg = clampByte(lg + stitchDelta);
          lb = clampByte(lb + stitchDelta);
        } else if (printFinish === 'sublimation') {
          // Let delicate garment luminance weave show through dyed ink
          const weave = (localLum - meanLum) * 38;
          lr = clampByte(lr + weave);
          lg = clampByte(lg + weave);
          lb = clampByte(lb + weave);
          alpha *= 0.90;
        } else {
          // Subtle screenprint fabric-weave modulation so ink sits inside garment grain instead of floating
          const grain = (localLum - meanLum) * 16;
          lr = clampByte(lr + grain);
          lg = clampByte(lg + grain);
          lb = clampByte(lb + grain);
          alpha *= 0.96;
        }
      }

      if (embAlphaBuf && fgRgbBuf) {
        embAlphaBuf[idx] = alpha;
        const c3 = idx * 3;
        fgRgbBuf[c3] = lr;
        fgRgbBuf[c3 + 1] = lg;
        fgRgbBuf[c3 + 2] = lb;
      } else {
        const inv = 1 - alpha;
        gData[p] = clampByte(lr * alpha + gData[p] * inv);
        gData[p + 1] = clampByte(lg * alpha + gData[p + 1] * inv);
        gData[p + 2] = clampByte(lb * alpha + gData[p + 2] * inv);
      }
    }
  }

  // Two-step embroidery composite: warp-accurate dark contact shadow -> raised micro-beveled stitched foreground
  if (embAlphaBuf && fgRgbBuf) {
    // 1. Cast subtle contact shadow shifted down-right onto garment (attenuated in deep folds)
    for (let y = 0; y < boxH; y++) {
      for (let x = 0; x < boxW; x++) {
        const sx = x - embShOff;
        const sy = y - embShOff;
        if (sx < 0 || sy < 0) continue;
        const sa = embAlphaBuf[sy * boxW + sx];
        if (sa <= 0.02) continue;
        const idx = y * boxW + x;
        const shadowScale = 0.4 + 0.6 * Math.min(1, lum[idx] / meanLum);
        const p = idx * 4;
        const darken = 1 - sa * 0.22 * shadowScale;
        gData[p] = clampByte(gData[p] * darken);
        gData[p + 1] = clampByte(gData[p + 1] * darken);
        gData[p + 2] = clampByte(gData[p + 2] * darken);
      }
    }
    // 2. Blend stitched foreground with subtle light-aware top-left highlight & bottom-right edge bevel
    for (let y = 0; y < boxH; y++) {
      for (let x = 0; x < boxW; x++) {
        const idx = y * boxW + x;
        const a = embAlphaBuf[idx];
        if (a <= 0.01) continue;
        const tlA = x > 0 && y > 0 ? embAlphaBuf[(y - 1) * boxW + (x - 1)] : 0;
        const brA = x < boxW - 1 && y < boxH - 1 ? embAlphaBuf[(y + 1) * boxW + (x + 1)] : 0;
        const bevel = (brA - tlA) * 14 * Math.min(1.1, lum[idx] / meanLum);
        const c3 = idx * 3;
        const p = idx * 4;
        const lr = clampByte(fgRgbBuf[c3] + bevel);
        const lg = clampByte(fgRgbBuf[c3 + 1] + bevel);
        const lb = clampByte(fgRgbBuf[c3 + 2] + bevel);
        const inv = 1 - a;
        gData[p] = clampByte(lr * a + gData[p] * inv);
        gData[p + 1] = clampByte(lg * a + gData[p + 1] * inv);
        gData[p + 2] = clampByte(lb * a + gData[p + 2] * inv);
      }
    }
  }

  ctx.putImageData(garmentImgData, boxX, boxY);
}

/** Rasterize a single or multi-line BrandTextLayer to an offscreen crisp high-DPI canvas */
export function rasterizeBrandTextLayer(layer: BrandTextLayer): { canvas: HTMLCanvasElement; aspect: number } | null {
  const rawText = String(layer.text || '');
  const text = layer.uppercase ? rawText.toUpperCase() : rawText;
  const lines = text.split(/\r?\n/);
  if (lines.every((l) => !l.trim())) return null;

  const baseSize = 220;
  const weight = Math.max(400, Math.min(900, Math.round(layer.fontWeight || 800)));
  const fontStyle = layer.italic ? 'italic ' : '';
  const family = (layer.fontFamily || 'Oswald, Impact, sans-serif').replace(/['"]/g, '');
  const fontSpec = `${fontStyle}${weight} ${baseSize}px "${family}", sans-serif`;
  const letterSpacing = Number.isFinite(layer.letterSpacing) ? Number(layer.letterSpacing) : 2;
  const lineHeightMul = Math.max(0.9, Math.min(2.0, Number(layer.lineHeight) || 1.15));
  const stretchX = Math.max(0.4, Math.min(2.5, Number(layer.stretchX) || 1));
  const outlineW = Math.max(0, Math.min(24, Number(layer.outlineWidth || 0) * 2));
  const align = layer.align || 'center';

  const measureCanvas = document.createElement('canvas');
  const mCtx = measureCanvas.getContext('2d');
  if (!mCtx) return null;
  mCtx.font = fontSpec;

  const measureLine = (line: string): number => {
    if (!letterSpacing) return mCtx.measureText(line).width;
    let total = 0;
    for (let i = 0; i < line.length; i++) {
      total += mCtx.measureText(line[i]).width + (i < line.length - 1 ? letterSpacing : 0);
    }
    return total;
  };

  const lineWidths = lines.map((l) => measureLine(l));
  const maxLineW = Math.max(40, ...lineWidths);
  const lineH = baseSize * lineHeightMul;
  const padX = Math.ceil(outlineW + 28);
  const padY = Math.ceil(outlineW + 28);
  const baseCw = Math.ceil(maxLineW + padX * 2);
  const cw = Math.ceil(baseCw * stretchX);
  const ch = Math.ceil(lineH * lines.length + padY * 2);

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.save();
  ctx.scale(stretchX, 1);
  ctx.font = fontSpec;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  lines.forEach((line, idx) => {
    const lw = lineWidths[idx];
    let startX = padX;
    if (align === 'center') startX = (baseCw - lw) / 2;
    else if (align === 'right') startX = baseCw - padX - lw;
    const y = padY + lineH * idx + lineH / 2;

    const drawChars = (isStroke: boolean) => {
      if (!letterSpacing) {
        if (isStroke) ctx.strokeText(line, startX, y);
        else ctx.fillText(line, startX, y);
        return;
      }
      let cx = startX;
      for (let i = 0; i < line.length; i++) {
        const chStr = line[i];
        if (isStroke) ctx.strokeText(chStr, cx, y);
        else ctx.fillText(chStr, cx, y);
        cx += ctx.measureText(chStr).width + letterSpacing;
      }
    };

    if (outlineW > 0 && layer.outlineColor) {
      ctx.strokeStyle = layer.outlineColor;
      ctx.lineWidth = outlineW;
      drawChars(true);
    }
    ctx.fillStyle = layer.color || '#ffffff';
    drawChars(false);
  });
  ctx.restore();

  return { canvas, aspect: ch / cw };
}

/** Lightweight 1:1 preview warp matching renderBrandTextLayers (arc, wrapX/Y, middle bulge, S-wave). */
export function warpTextCanvasPreview(
  srcCanvas: HTMLCanvasElement,
  layer: Pick<BrandTextLayer, 'wrapX' | 'wrapY' | 'bend' | 'bulge' | 'wave'>
): HTMLCanvasElement {
  const wx = clampUnit(layer.wrapX ?? 0);
  const wy = clampUnit(layer.wrapY ?? 0);
  const bend = Number(layer.bend) || 0;
  const bg = clampUnit(layer.bulge ?? 0);
  const wv = clampUnit(layer.wave ?? 0);
  if (Math.abs(wx) <= 0.01 && Math.abs(wy) <= 0.01 && Math.abs(bend) <= 0.5 && Math.abs(bg) <= 0.01 && Math.abs(wv) <= 0.01) {
    return srcCanvas;
  }
  const maxW = 280; // Crisp on-screen preview with 2.25x fewer pixels per slider drag frame (export stays full-res)
  const s = Math.min(1, maxW / Math.max(1, srcCanvas.width));
  const sw = Math.max(8, Math.round(srcCanvas.width * s));
  const sh = Math.max(8, Math.round(srcCanvas.height * s));
  const padY = Math.ceil((Math.abs(bend) * 0.012 + Math.abs(wv) * 0.16 + Math.abs(bg) * 0.18) * sh) + 8;
  const padX = Math.ceil(Math.abs(bg) * 0.14 * sw) + 6;
  const tmp = document.createElement('canvas');
  tmp.width = sw;
  tmp.height = sh;
  const tCtx = tmp.getContext('2d');
  if (!tCtx) return srcCanvas;
  tCtx.drawImage(srcCanvas, 0, 0, sw, sh);
  const srcData = tCtx.getImageData(0, 0, sw, sh).data;

  const dw = sw + padX * 2;
  const dh = sh + padY * 2;
  const out = document.createElement('canvas');
  out.width = dw;
  out.height = dh;
  const oCtx = out.getContext('2d');
  if (!oCtx) return srcCanvas;
  const outImg = oCtx.createImageData(dw, dh);
  const oData = outImg.data;
  for (let y = 0; y < dh; y++) {
    const v = (y - padY) / Math.max(1, sh - 1);
    for (let x = 0; x < dw; x++) {
      const u = (x - padX) / Math.max(1, sw - 1);
      const uv = applyCylindricalWrapInverse(u, v, wx, wy, bend, bg, wv);
      if (!uv) continue;
      const [r, g, b, a] = sampleBilinearRgba(srcData, sw, sh, uv.u * (sw - 1), uv.v * (sh - 1));
      if (a <= 1) continue;
      const p = (y * dw + x) * 4;
      oData[p] = clampByte(r);
      oData[p + 1] = clampByte(g);
      oData[p + 2] = clampByte(b);
      oData[p + 3] = clampByte(a);
    }
  }
  oCtx.putImageData(outImg, 0, 0);
  tmp.width = 0;
  tmp.height = 0;
  return out;
}

/** Render all enabled BrandTextLayers onto a target canvas using the exact same fabric physics engine */
export async function renderBrandTextLayers({
  ctx,
  layers,
  canvasW,
  canvasH,
  cutStrokes = [],
}: {
  ctx: CanvasRenderingContext2D;
  layers: BrandTextLayer[];
  canvasW: number;
  canvasH: number;
  cutStrokes?: LogoCutStroke[];
}): Promise<void> {
  const active = layers.filter((l) => l && l.enabled !== false && l.text && l.text.trim());
  if (active.length === 0) return;

  // Ensure Google/custom webfonts are loaded before rasterizing (prevents silent Arial fallback on export)
  if (typeof document !== 'undefined' && document.fonts?.load) {
    await Promise.allSettled(
      active.map((l) =>
        document.fonts.load(`${l.italic ? 'italic ' : ''}${l.fontWeight || 800} 64px "${l.fontFamily || 'Oswald'}"`)
      )
    );
  }

  for (const layer of active) {
    const raster = rasterizeBrandTextLayer(layer);
    if (!raster) continue;
    const widthPct = Math.max(2, Math.min(92, Number(layer.widthPct) || 26));
    const logoW = Math.round((canvasW * widthPct) / 100);
    const logoH = Math.round(logoW * raster.aspect);
    const centerX = (canvasW * Math.max(0, Math.min(100, Number(layer.x) || 50))) / 100;
    const centerY = (canvasH * Math.max(0, Math.min(100, Number(layer.y) || 40))) / 100;
    const angleRad = ((Number(layer.angle) || 0) * Math.PI) / 180;

    renderRealisticLogoSlot({
      ctx,
      logoImg: raster.canvas,
      centerX,
      centerY,
      logoW,
      logoH,
      angleRad,
      persp: 1,
      tiltY: 1,
      turn: clampUnit(layer.turn ?? 0),
      tilt: clampUnit(layer.tilt ?? 0),
      wrapX: clampUnit(layer.wrapX ?? 0),
      wrapY: clampUnit(layer.wrapY ?? 0),
      bend: Number(layer.bend) || 0,
      bulge: clampUnit(layer.bulge ?? 0),
      wave: clampUnit(layer.wave ?? 0),
      fabricBlend: layer.fabricBlend !== false,
      surfaceWarp: layer.fabricBlend !== false,
      printFinish: layer.printFinish || 'screenprint',
      autoSkinMask: Boolean(layer.autoSkinMask),
      cutStrokes,
      canvasW,
      canvasH,
    });
  }
}
