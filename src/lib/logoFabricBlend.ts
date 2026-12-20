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
  fabricBlend?: boolean; // default true
  surfaceWarp?: boolean; // default true when fabricBlend is true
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

/** Project normalized logo corners (-0.5..0.5) through simultaneous 3D yaw (turn) and pitch (tilt). */
export function buildTurnTiltQuad(turn = 0, tilt = 0): LogoQuadCorners {
  const yaw = clampUnit(turn) * 1.1;
  const pitch = clampUnit(tilt) * 1.1;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);
  const camD = 2.4;

  const base: LogoQuadCorners = [
    { x: -0.5, y: -0.5 },
    { x: 0.5, y: -0.5 },
    { x: 0.5, y: 0.5 },
    { x: -0.5, y: 0.5 },
  ];
  return base.map(({ x, y }) => {
    const x1 = x * cosY;
    const z1 = x * sinY;
    const y2 = y * cosP - z1 * sinP;
    const z2 = y * sinP + z1 * cosP;
    const p = camD / Math.max(0.4, camD - z2);
    return { x: x1 * p, y: y2 * p };
  }) as LogoQuadCorners;
}

/** Inverse-map planar UV (0..1) through simultaneous cylindrical X/Y wrap and arc bend. */
export function applyCylindricalWrapInverse(
  u: number,
  v: number,
  wrapX = 0,
  wrapY = 0,
  bend = 0
): { u: number; v: number } | null {
  const wx = clampUnit(wrapX);
  const wy = clampUnit(wrapY);
  let nx = (u - 0.5) * 2;
  let ny = (v - 0.5) * 2;

  if (Math.abs(bend) > 0.5) {
    ny -= bend * 0.016 * (nx * nx - 0.5);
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
  bend = 0
): { u: number; v: number } | null {
  const d = invHomography[6] * x + invHomography[7] * y + invHomography[8];
  if (Math.abs(d) < 1e-6) return null;
  const u = (invHomography[0] * x + invHomography[1] * y + invHomography[2]) / d;
  const v = (invHomography[3] * x + invHomography[4] * y + invHomography[5]) / d;
  if (u < -0.25 || u > 1.25 || v < -0.25 || v > 1.25) return null;
  return applyCylindricalWrapInverse(u, v, wrapX, wrapY, bend);
}

/** Map centered turn/tilt (-1..1, neutral 0) to foreshortened canvas scale factors */
export function turnTiltToScale(turn = 0, tilt = 0): { scaleX: number; scaleY: number } {
  const t = clampUnit(turn);
  const v = clampUnit(tilt);
  return {
    scaleX: Math.max(0.25, Math.cos(t * 1.15)),
    scaleY: Math.max(0.25, Math.cos(v * 1.15)),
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
  const s1 = 2;
  const s2 = Math.max(3, Math.round(rCoarse * 0.5));
  const gx1 = sampleBoxMean(sat, w, h, x + s1, y, rFine) - sampleBoxMean(sat, w, h, x - s1, y, rFine);
  const gy1 = sampleBoxMean(sat, w, h, x, y + s1, rFine) - sampleBoxMean(sat, w, h, x, y - s1, rFine);
  const gx2 = sampleBoxMean(sat, w, h, x + s2, y, rCoarse) - sampleBoxMean(sat, w, h, x - s2, y, rCoarse);
  const gy2 = sampleBoxMean(sat, w, h, x, y + s2, rCoarse) - sampleBoxMean(sat, w, h, x, y - s2, rCoarse);

  const gx = gx1 * 0.6 + gx2 * 0.4;
  const gy = gy1 * 0.6 + gy2 * 0.4;
  const dx = Math.max(-maxDisp, Math.min(maxDisp, gx * warpGain));
  const dy = Math.max(-maxDisp, Math.min(maxDisp, gy * warpGain));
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
  fabricBlend = true,
  surfaceWarp = fabricBlend,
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
  const hasQuad = Array.isArray(quadCorners) && quadCorners.length === 4;
  const hasWrap = Math.abs(clampedWrapX) > 0.01 || Math.abs(clampedWrapY) > 0.01;
  const hasTurnTilt = Math.abs(clampedTurn) > 0.01 || Math.abs(clampedTilt) > 0.01;
  const hasBend = Math.abs(bend) > 0.5;
  const useMeshWarp = hasQuad || hasWrap || hasTurnTilt || hasBend;

  const mapped = turnTiltToScale(clampedTurn, clampedTilt);
  const effPersp = hasTurn ? mapped.scaleX : Number.isFinite(persp) ? persp : 1.0;
  const effTiltY = hasTilt ? mapped.scaleY : Number.isFinite(tiltY) ? tiltY : 1.0;
  const absPersp = Math.max(0.15, Math.abs(effPersp));
  const absTilt = Math.max(0.15, Math.abs(effTiltY));
  const effW = logoW * absPersp;
  const effH = logoH * absTilt;
  const bendAmp = Math.abs(bend) * 0.012 * effH;
  const pad = Math.ceil(bendAmp) + 8;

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
    const sScale = Math.min(1, 1024 / Math.max(1, rawW, rawH));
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
            const uv = mapCanvasPointToLogoUv(boxX + x, boxY + y, invH, clampedWrapX, clampedWrapY, bend);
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

  // 3. Single O(W*H) pass: homography + cylindrical wrap + 2-scale drape/crease warp + shading + grain
  const useSurfaceWarp = fabricBlend && surfaceWarp;
  const dispScale = fabricBlend ? Math.min(2.4, Math.max(0.8, logoW / 160)) : 0;
  const sat = useSurfaceWarp ? buildLuminanceIntegral(lum, boxW, boxH) : null;
  const rFine = 2;
  const rCoarse = Math.max(5, Math.min(12, Math.round(Math.min(boxW, boxH) * 0.08)));
  const warpGain = dispScale * 18;
  const maxDisp = Math.min(6, Math.max(4, dispScale * 2.5));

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
        const uv = mapCanvasPointToLogoUv(boxX + x + dx, boxY + y + dy, invH, clampedWrapX, clampedWrapY, bend);
        if (!uv) continue;
        const [sr, sg, sb, rawA] = sampleBilinearRgba(srcData, srcW, srcH, uv.u * (srcW - 1), uv.v * (srcH - 1));
        alpha = (rawA / 255) * 0.96;
        if (activeStrokes.length > 0) alpha *= evalCutAlpha(x, y);
        if (skinAlpha) alpha *= skinAlpha[idx];
        if (alpha <= 0.01) continue;
        lr = sr;
        lg = sg;
        lb = sb;
      } else if (lData) {
        if (sat) {
          const [sr, sg, sb, rawA] = sampleBilinearRgba(lData, boxW, boxH, x + dx, y + dy);
          alpha = (rawA / 255) * 0.96;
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
        const delta = localLum - meanLum + crease * 0.35;
        const logoLum = (0.2126 * lr + 0.7152 * lg + 0.0722 * lb) / 255;
        if (logoLum < 0.25) {
          // Dark/black logo: lift bright fabric folds subtly so creases stay visible
          const lift = Math.max(0, delta) * 75;
          const shade = delta < 0 ? 1 + delta * 0.35 : 1;
          lr = clampByte(lr * shade + lift);
          lg = clampByte(lg * shade + lift);
          lb = clampByte(lb * shade + lift);
        } else {
          // Light/colored logo: multiply shadows gently on dark folds + subtle highlight lift
          const shade = Math.max(0.62, Math.min(1.12, 1 + delta * 0.55));
          lr = clampByte(lr * shade);
          lg = clampByte(lg * shade);
          lb = clampByte(lb * shade);
        }
        // Subtle 7% garment grain/weave blend
        lr = clampByte(lr * 0.93 + gData[p] * 0.07);
        lg = clampByte(lg * 0.93 + gData[p + 1] * 0.07);
        lb = clampByte(lb * 0.93 + gData[p + 2] * 0.07);
      }

      const inv = 1 - alpha;
      gData[p] = clampByte(lr * alpha + gData[p] * inv);
      gData[p + 1] = clampByte(lg * alpha + gData[p + 1] * inv);
      gData[p + 2] = clampByte(lb * alpha + gData[p + 2] * inv);
    }
  }

  ctx.putImageData(garmentImgData, boxX, boxY);
}
