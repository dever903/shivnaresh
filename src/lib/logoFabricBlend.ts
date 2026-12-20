export interface LogoCutStroke {
  x: number; // 0..100 % of main image width
  y: number; // 0..100 % of main image height
  r: number; // brush radius in % of main image width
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
  bend?: number; // -30..30
  fabricBlend?: boolean; // default true
  surfaceWarp?: boolean; // default true when fabricBlend is true
  autoSkinMask?: boolean; // default false
  cutStrokes?: LogoCutStroke[];
  canvasW: number;
  canvasH: number;
}

const clampByte = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

const clampUnit = (v: number) => (Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);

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

/** Draw logo with optional curve bend, manual cut-mask strokes, auto skin-cut, and fabric fold blend */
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
  const mapped = turnTiltToScale(clampedTurn, clampedTilt);
  const effPersp = hasTurn ? mapped.scaleX : Number.isFinite(persp) ? persp : 1.0;
  const effTiltY = hasTilt ? mapped.scaleY : Number.isFinite(tiltY) ? tiltY : 1.0;
  const absPersp = Math.max(0.15, Math.abs(effPersp));
  const absTilt = Math.max(0.15, Math.abs(effTiltY));
  const skewFactor = Math.max(Math.abs(clampedTurn), Math.abs(clampedTilt)) * 0.22;
  const effW = logoW * absPersp * (1 + skewFactor);
  const effH = logoH * absTilt * (1 + skewFactor);
  const bendAmp = Math.abs(bend) * 0.012 * effH;
  const cos = Math.abs(Math.cos(angleRad));
  const sin = Math.abs(Math.sin(angleRad));
  const pad = Math.ceil(bendAmp) + 8;
  const boxW = Math.min(canvasW, Math.ceil(effW * cos + effH * sin) + pad * 2);
  const boxH = Math.min(canvasH, Math.ceil(effW * sin + effH * cos) + pad * 2);
  const boxX = Math.max(0, Math.min(canvasW - boxW, Math.floor(centerX - boxW / 2)));
  const boxY = Math.max(0, Math.min(canvasH - boxH, Math.floor(centerY - boxH / 2)));

  if (boxW < 4 || boxH < 4) return;

  // 1. Render logo into offscreen canvas in main-canvas coordinates
  const logoCanvas = document.createElement('canvas');
  logoCanvas.width = boxW;
  logoCanvas.height = boxH;
  const lCtx = logoCanvas.getContext('2d');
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

  const srcW = (logoImg as HTMLImageElement).naturalWidth || logoImg.width || 360;
  const srcH = (logoImg as HTMLImageElement).naturalHeight || logoImg.height || 210;
  if (Math.abs(clampedTilt) > 0.02 || Math.abs(clampedTurn) > 0.02) {
    // True 3D perspective trapezoid projection for both vertical tilt and horizontal turn
    const slices = Math.min(48, Math.max(20, Math.round(Math.max(logoW, logoH) / 5)));
    if (Math.abs(clampedTilt) >= Math.abs(clampedTurn)) {
      const sh = srcH / slices;
      const dh = logoH / slices;
      for (let i = 0; i < slices; i++) {
        const v = (i + 0.5) / slices; // 0 (top) .. 1 (bottom)
        const depth = (v - 0.5) * 2; // -1..1
        const rowScaleX = Math.max(0.55, 1 + clampedTilt * depth * 0.24);
        const rowW = logoW * rowScaleX;
        const bendDy = Math.abs(bend) > 0.5 ? bend * 0.004 * logoH * (depth * depth - 0.25) : 0;
        lCtx.drawImage(logoImg, 0, i * sh, srcW, sh + 0.5, -rowW / 2, -logoH / 2 + i * dh + bendDy, rowW, dh + 0.6);
      }
    } else {
      const sw = srcW / slices;
      const dw = logoW / slices;
      for (let i = 0; i < slices; i++) {
        const u = (i + 0.5) / slices; // 0 (left) .. 1 (right)
        const depth = (u - 0.5) * 2; // -1..1
        const colScaleY = Math.max(0.55, 1 + clampedTurn * depth * 0.24);
        const colH = logoH * colScaleY;
        const bendDy = Math.abs(bend) > 0.5 ? bend * 0.008 * logoH * (4 * (u - 0.5) * (u - 0.5) - 0.5) : 0;
        lCtx.drawImage(logoImg, i * sw, 0, sw + 0.5, srcH, -logoW / 2 + i * dw, -colH / 2 + bendDy, dw + 0.6, colH);
      }
    }
  } else if (Math.abs(bend) > 0.5) {
    const slices = Math.min(48, Math.max(16, Math.round(logoW / 6)));
    const sw = srcW / slices;
    const dw = logoW / slices;
    for (let i = 0; i < slices; i++) {
      const u = (i + 0.5) / slices; // 0..1
      const dy = bend * 0.008 * logoH * (4 * (u - 0.5) * (u - 0.5) - 0.5);
      lCtx.drawImage(
        logoImg,
        i * sw,
        0,
        sw + 0.5,
        srcH,
        -logoW / 2 + i * dw,
        -logoH / 2 + dy,
        dw + 0.6,
        logoH
      );
    }
  } else {
    lCtx.drawImage(logoImg, -logoW / 2, -logoH / 2, logoW, logoH);
  }
  lCtx.restore();

  // 2. Apply manual Cut Logo Brush strokes (soft-feathered destination-out)
  if (cutStrokes.length > 0) {
    lCtx.save();
    lCtx.globalCompositeOperation = 'destination-out';
    for (const s of cutStrokes) {
      const sx = (s.x / 100) * canvasW - boxX;
      const sy = (s.y / 100) * canvasH - boxY;
      const sr = Math.max(3, (s.r / 100) * canvasW);
      if (sx + sr < 0 || sy + sr < 0 || sx - sr > boxW || sy - sr > boxH) continue;
      const grad = lCtx.createRadialGradient(sx, sy, sr * 0.35, sx, sy, sr);
      grad.addColorStop(0, 'rgba(0,0,0,1)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      lCtx.fillStyle = grad;
      lCtx.beginPath();
      lCtx.arc(sx, sy, sr, 0, Math.PI * 2);
      lCtx.fill();
    }
    lCtx.restore();
  }

  // 3. Read underlying garment pixels for Auto Skin Mask + Fabric Fold Blend
  let garmentImgData: ImageData | null = null;
  try {
    garmentImgData = ctx.getImageData(boxX, boxY, boxW, boxH);
  } catch {
    garmentImgData = null;
  }

  if (!garmentImgData || (!fabricBlend && !autoSkinMask)) {
    ctx.save();
    ctx.globalAlpha = 0.96;
    ctx.drawImage(logoCanvas, boxX, boxY);
    ctx.restore();
    return;
  }

  const logoImgData = lCtx.getImageData(0, 0, boxW, boxH);
  const gData = garmentImgData.data;
  const lData = logoImgData.data;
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

  // 4. Composite pixel-by-pixel with 2-scale drape/crease warp + luminance shading + grain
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

      if (sat) {
        const warp = computeSurfaceWarpAt(sat, boxW, boxH, x, y, rFine, rCoarse, warpGain, maxDisp);
        crease = warp.crease;
        const fx = Math.max(0, Math.min(boxW - 1, x + warp.dx));
        const fy = Math.max(0, Math.min(boxH - 1, y + warp.dy));
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const x1 = Math.min(boxW - 1, x0 + 1);
        const y1 = Math.min(boxH - 1, y0 + 1);
        const tx = fx - x0;
        const ty = fy - y0;
        const w00 = (1 - tx) * (1 - ty);
        const w10 = tx * (1 - ty);
        const w01 = (1 - tx) * ty;
        const w11 = tx * ty;
        const i00 = (y0 * boxW + x0) * 4;
        const i10 = (y0 * boxW + x1) * 4;
        const i01 = (y1 * boxW + x0) * 4;
        const i11 = (y1 * boxW + x1) * 4;

        const rawA = lData[i00 + 3] * w00 + lData[i10 + 3] * w10 + lData[i01 + 3] * w01 + lData[i11 + 3] * w11;
        alpha = (rawA / 255) * 0.96;
        if (skinAlpha) alpha *= skinAlpha[idx];
        if (alpha <= 0.01) continue;

        lr = lData[i00] * w00 + lData[i10] * w10 + lData[i01] * w01 + lData[i11] * w11;
        lg = lData[i00 + 1] * w00 + lData[i10 + 1] * w10 + lData[i01 + 1] * w01 + lData[i11 + 1] * w11;
        lb = lData[i00 + 2] * w00 + lData[i10 + 2] * w10 + lData[i01 + 2] * w01 + lData[i11 + 2] * w11;
      } else {
        let sx = x;
        let sy = y;
        if (fabricBlend && x > 0 && x < boxW - 1 && y > 0 && y < boxH - 1) {
          const gx = lum[idx + 1] - lum[idx - 1];
          const gy = lum[idx + boxW] - lum[idx - boxW];
          sx = Math.max(0, Math.min(boxW - 1, Math.round(x + gx * dispScale * 4)));
          sy = Math.max(0, Math.min(boxH - 1, Math.round(y + gy * dispScale * 4)));
        }
        const sIdx = (sy * boxW + sx) * 4;
        alpha = (lData[sIdx + 3] / 255) * 0.96;
        if (skinAlpha) alpha *= skinAlpha[idx];
        if (alpha <= 0.01) continue;

        lr = lData[sIdx];
        lg = lData[sIdx + 1];
        lb = lData[sIdx + 2];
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
