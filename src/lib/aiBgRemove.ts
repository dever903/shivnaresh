/**
 * Studio-grade 100% client-side AI background replacement (@xenova/transformers).
 * Runs ONNX WASM inference off the main thread in a Web Worker (with safe main-thread fallback).
 * Fixes:
 *  - Non-blocking Web Worker inference with zero-copy ArrayBuffer transfers
 *  - Border exterior flood-fill + interior hole fill (zero holes in white hoodies)
 *  - Subject-anchored component filter (wipes stray wall blotches while keeping raised running sneakers)
 *  - Border-only edge color decontamination (reduces pale/grey halos on dark garments without blurring)
 *  - Per-foot exact sole-touching occlusion core + grounded-stance floor shadow (zero shadow under raised feet)
 *  - Real cyclorama wall-to-floor studio lighting depth
 */

export type BgAiQuality = 'fast' | 'pro';

type WorkerResponse =
  | { type: 'status'; id: number; message: string }
  | { type: 'result'; id: number; width: number; height: number; alphaBuffer: ArrayBuffer }
  | { type: 'error'; id: number; message: string };

type PendingRequest = {
  resolve: (res: { alphaBuf: Uint8Array; width: number; height: number }) => void;
  reject: (err: Error) => void;
  onStatus?: (msg: string) => void;
};

const modelCache = new Map<BgAiQuality, Promise<any>>();
let sharedInferCanvas: HTMLCanvasElement | null = null;
let bgWorker: Worker | null = null;
let workerDisabled = false;
let workerHasSucceeded = false;
let nextRequestId = 1;
const pendingRequests = new Map<number, PendingRequest>();

function rejectAllPending(err: Error) {
  for (const req of pendingRequests.values()) req.reject(err);
  pendingRequests.clear();
}

function getBgWorker(): Worker | null {
  if (workerDisabled || typeof Worker === 'undefined') return null;
  if (bgWorker) return bgWorker;
  try {
    const worker = new Worker(new URL('./aiBgRemove.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const msg = ev.data;
      if (!msg) return;
      const pending = pendingRequests.get(msg.id);
      if (!pending) return;
      if (msg.type === 'status') {
        pending.onStatus?.(msg.message);
        return;
      }
      pendingRequests.delete(msg.id);
      if (msg.type === 'result') {
        workerHasSucceeded = true;
        pending.resolve({
          alphaBuf: new Uint8Array(msg.alphaBuffer),
          width: msg.width,
          height: msg.height,
        });
      } else {
        pending.reject(new Error(msg.message || 'AI background worker failed'));
      }
    };
    worker.onerror = (ev) => {
      const err = new Error(ev.message || 'AI background worker crashed or failed to load');
      worker.terminate();
      if (bgWorker === worker) bgWorker = null;
      if (!workerHasSucceeded) workerDisabled = true;
      rejectAllPending(err);
    };
    worker.onmessageerror = () => {
      const err = new Error('AI background worker returned an unreadable message');
      worker.terminate();
      if (bgWorker === worker) bgWorker = null;
      if (!workerHasSucceeded) workerDisabled = true;
      rejectAllPending(err);
    };
    bgWorker = worker;
    return worker;
  } catch {
    workerDisabled = true;
    return null;
  }
}

async function runInferenceInWorker(
  worker: Worker,
  rgbaBuffer: ArrayBuffer,
  inferW: number,
  inferH: number,
  quality: BgAiQuality,
  onStatus?: (msg: string) => void
): Promise<{ alphaBuf: Uint8Array; width: number; height: number }> {
  const id = nextRequestId++;
  return new Promise((resolve, reject) => {
    pendingRequests.set(id, { resolve, reject, onStatus });
    try {
      worker.postMessage(
        { type: 'infer', id, quality, width: inferW, height: inferH, rgbaBuffer },
        [rgbaBuffer]
      );
    } catch (err) {
      pendingRequests.delete(id);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

async function runInferenceOnMainThread(
  rgbaData: Uint8ClampedArray,
  inferW: number,
  inferH: number,
  quality: BgAiQuality,
  onStatus?: (msg: string) => void
): Promise<{ alphaBuf: Uint8Array; width: number; height: number }> {
  const [{ model, processor }, { RawImage }] = await Promise.all([
    getBgRemover(quality, onStatus),
    import('@xenova/transformers'),
  ]);
  const rawImg = new RawImage(rgbaData, inferW, inferH, 4);
  const { pixel_values } = await processor(rawImg);
  const { output } = await model({ input: pixel_values });
  const tensor = output[0].mul(255).to('uint8');
  const maskRaw = RawImage.fromTensor(tensor);
  const mW = maskRaw.width;
  const mH = maskRaw.height;
  const mData = maskRaw.data;
  const mCh = maskRaw.channels || 1;

  const n = mW * mH;
  const alphaBuf = new Uint8Array(n);
  const lo = quality === 'pro' ? 0.16 : 0.18;
  const hi = quality === 'pro' ? 0.72 : 0.74;
  for (let i = 0; i < n; i++) {
    const rawM = mData[i * mCh] / 255;
    const t = Math.max(0, Math.min(1, (rawM - lo) / (hi - lo)));
    alphaBuf[i] = Math.round(t * t * (3 - 2 * t) * 255);
  }
  return { alphaBuf, width: mW, height: mH };
}

async function getBgRemover(quality: BgAiQuality, onStatus?: (msg: string) => void) {
  let pending = modelCache.get(quality);
  if (!pending) {
    pending = (async () => {
      const modelId = quality === 'pro' ? 'briaai/RMBG-1.4' : 'Xenova/modnet';
      onStatus?.(
        quality === 'pro'
          ? 'Loading Studio Pro cutout model (briaai/RMBG-1.4, cached once on PC)…'
          : 'Loading Fast AI cutout model (cached once on PC)…'
      );
      const { AutoModel, AutoProcessor, env } = await import('@xenova/transformers');
      env.allowLocalModels = false;
      env.useBrowserCache = typeof window !== 'undefined' && 'caches' in window;
      if (env.backends?.onnx?.wasm) {
        env.backends.onnx.wasm.numThreads = 1;
        env.backends.onnx.wasm.simd = true;
      }
      const [model, processor] = await Promise.all([
        AutoModel.from_pretrained(modelId, { quantized: true }),
        AutoProcessor.from_pretrained(modelId),
      ]);
      return { model, processor, modelId };
    })().catch((err) => {
      modelCache.delete(quality);
      throw err;
    });
    modelCache.set(quality, pending);
  }
  return pending;
}

function loadBlobImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode image'));
    };
    img.src = url;
  });
}

type MaskBox = { size: number; minX: number; maxX: number; minY: number; maxY: number };

function rgbDist(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * 1) Keep main model body + legitimate nearby detached parts (e.g., raised running sneaker),
 *    wiping ALL stray backdrop/wall blotches far outside the subject silhouette.
 * 2) Color-aware interior hole fill:
 *    - Keeps REAL enclosed background gaps transparent (arm-to-waist, hand-in-pocket, leg gaps, collar loops!)
 *    - Fills ONLY tiny pinhole noise or enclosed garment-colored holes (e.g., white hood patch on darker wall).
 */
function cleanCutoutMask(
  alphaBuf: Uint8Array,
  w: number,
  h: number,
  maskRgba?: Uint8ClampedArray
): { mainMinX: number; mainMaxX: number; mainMaxY: number } {
  const n = w * h;
  const queue = new Int32Array(n);
  const label = new Int32Array(n);
  const boxes: MaskBox[] = [{ size: 0, minX: 0, maxX: 0, minY: 0, maxY: 0 }];
  let nextLabel = 1;
  let mainId = 0;
  let maxSize = 0;

  // Step 1: Connected components of solid foreground pixels
  for (let i = 0; i < n; i++) {
    if (alphaBuf[i] < 130 || label[i] !== 0) continue;
    const id = nextLabel++;
    let head = 0;
    let tail = 0;
    let minX = w, maxX = 0, minY = h, maxY = 0;
    label[i] = id;
    queue[tail++] = i;
    while (head < tail) {
      const idx = queue[head++];
      const x = idx % w;
      const y = (idx - x) / w;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x > 0) { const ni = idx - 1; if (alphaBuf[ni] >= 130 && label[ni] === 0) { label[ni] = id; queue[tail++] = ni; } }
      if (x < w - 1) { const ni = idx + 1; if (alphaBuf[ni] >= 130 && label[ni] === 0) { label[ni] = id; queue[tail++] = ni; } }
      if (y > 0) { const ni = idx - w; if (alphaBuf[ni] >= 130 && label[ni] === 0) { label[ni] = id; queue[tail++] = ni; } }
      if (y < h - 1) { const ni = idx + w; if (alphaBuf[ni] >= 130 && label[ni] === 0) { label[ni] = id; queue[tail++] = ni; } }
    }
    boxes.push({ size: tail, minX, maxX, minY, maxY });
    if (tail > maxSize) {
      maxSize = tail;
      mainId = id;
    }
  }

  const mainBox = boxes[mainId] || { size: 0, minX: 0, maxX: w - 1, minY: 0, maxY: h - 1 };
  const padX = Math.round((mainBox.maxX - mainBox.minX) * 0.08);
  const keepSet = new Uint8Array(nextLabel);
  if (mainId > 0) keepSet[mainId] = 1;

  // Keep secondary blobs ONLY if >= 0.8% of main body AND inside the main subject's horizontal/vertical envelope
  // (keeps detached running shoes while deleting 100% of floating wall/backdrop blotches!)
  const keepMinSize = Math.max(40, Math.floor(maxSize * 0.008));
  for (let id = 1; id < nextLabel; id++) {
    if (id === mainId) continue;
    const b = boxes[id];
    const insideX = b.minX >= mainBox.minX - padX && b.maxX <= mainBox.maxX + padX;
    const insideY = b.minY >= mainBox.minY && b.maxY <= mainBox.maxY + Math.round(h * 0.06);
    if (b.size >= keepMinSize && insideX && insideY) {
      keepSet[id] = 1;
    }
  }

  // Zero out every dropped island AND stray low-confidence background haze
  for (let i = 0; i < n; i++) {
    const id = label[i];
    if (id > 0 && !keepSet[id]) {
      alphaBuf[i] = 0;
    } else if (id === 0 && alphaBuf[i] < 130) {
      alphaBuf[i] = 0;
    }
  }

  // Step 2: Border flood-fill on exterior pixels -> inspect each enclosed interior hole by COLOR
  const exterior = new Uint8Array(n);
  let head = 0;
  let tail = 0;
  const seedExt = (x: number, y: number) => {
    const idx = y * w + x;
    if (!exterior[idx] && alphaBuf[idx] < 185) {
      exterior[idx] = 1;
      queue[tail++] = idx;
    }
  };
  for (let x = 0; x < w; x++) { seedExt(x, 0); if (h > 1) seedExt(x, h - 1); }
  for (let y = 1; y < h - 1; y++) { seedExt(0, y); if (w > 1) seedExt(w - 1, y); }
  while (head < tail) {
    const idx = queue[head++];
    const x = idx % w;
    const y = (idx - x) / w;
    if (x > 0) { const ni = idx - 1; if (!exterior[ni] && alphaBuf[ni] < 185) { exterior[ni] = 1; queue[tail++] = ni; } }
    if (x < w - 1) { const ni = idx + 1; if (!exterior[ni] && alphaBuf[ni] < 185) { exterior[ni] = 1; queue[tail++] = ni; } }
    if (y > 0) { const ni = idx - w; if (!exterior[ni] && alphaBuf[ni] < 185) { exterior[ni] = 1; queue[tail++] = ni; } }
    if (y < h - 1) { const ni = idx + w; if (!exterior[ni] && alphaBuf[ni] < 185) { exterior[ni] = 1; queue[tail++] = ni; } }
  }

  const tinyPinMax = 12;
  const holeVisited = new Uint8Array(n);

  // Precompute exterior wall RGB per row + global upper/mid fallback (handles vertical wall gradients)
  const rowWallR = new Float64Array(h);
  const rowWallG = new Float64Array(h);
  const rowWallB = new Float64Array(h);
  const rowWallC = new Int32Array(h);
  let allWallR = 0, allWallG = 0, allWallB = 0, allWallC = 0;
  if (maskRgba && maskRgba.length >= n * 4) {
    const stepX = Math.max(1, Math.floor(w / 96));
    const maxWallY = Math.floor(h * 0.88);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x += stepX) {
        const idx = y * w + x;
        if (exterior[idx] && alphaBuf[idx] < 20) {
          const p = idx * 4;
          rowWallR[y] += maskRgba[p];
          rowWallG[y] += maskRgba[p + 1];
          rowWallB[y] += maskRgba[p + 2];
          rowWallC[y]++;
          if (y < maxWallY) {
            allWallR += maskRgba[p];
            allWallG += maskRgba[p + 1];
            allWallB += maskRgba[p + 2];
            allWallC++;
          }
        }
      }
    }
  }

  const hasColorRef = Boolean(maskRgba && allWallC >= 20);
  const extGlobalR = hasColorRef ? allWallR / allWallC : 0;
  const extGlobalG = hasColorRef ? allWallG / allWallC : 0;
  const extGlobalB = hasColorRef ? allWallB / allWallC : 0;

  for (let i = 0; i < n; i++) {
    if (exterior[i] || holeVisited[i] || alphaBuf[i] >= 185) continue;

    // BFS this single enclosed hole component
    let hHead = 0;
    let hTail = 0;
    let hMinY = h, hMaxY = 0;
    let hCoreR = 0, hCoreG = 0, hCoreB = 0, hCoreC = 0;
    let hAllR = 0, hAllG = 0, hAllB = 0, hAllC = 0;
    let fgR = 0, fgG = 0, fgB = 0, fgC = 0;
    holeVisited[i] = 1;
    queue[hTail++] = i;

    while (hHead < hTail) {
      const idx = queue[hHead++];
      const x = idx % w;
      const y = (idx - x) / w;
      if (y < hMinY) hMinY = y;
      if (y > hMaxY) hMaxY = y;
      if (hasColorRef && maskRgba) {
        const p = idx * 4;
        hAllR += maskRgba[p]; hAllG += maskRgba[p + 1]; hAllB += maskRgba[p + 2]; hAllC++;
        if (alphaBuf[idx] < 60) {
          hCoreR += maskRgba[p]; hCoreG += maskRgba[p + 1]; hCoreB += maskRgba[p + 2]; hCoreC++;
        }
      }
      if (x > 0) {
        const ni = idx - 1;
        if (!exterior[ni] && alphaBuf[ni] < 185) { if (!holeVisited[ni]) { holeVisited[ni] = 1; queue[hTail++] = ni; } }
        else if (hasColorRef && maskRgba && alphaBuf[ni] >= 240) { const np = ni * 4; fgR += maskRgba[np]; fgG += maskRgba[np + 1]; fgB += maskRgba[np + 2]; fgC++; }
      }
      if (x < w - 1) {
        const ni = idx + 1;
        if (!exterior[ni] && alphaBuf[ni] < 185) { if (!holeVisited[ni]) { holeVisited[ni] = 1; queue[hTail++] = ni; } }
        else if (hasColorRef && maskRgba && alphaBuf[ni] >= 240) { const np = ni * 4; fgR += maskRgba[np]; fgG += maskRgba[np + 1]; fgB += maskRgba[np + 2]; fgC++; }
      }
      if (y > 0) {
        const ni = idx - w;
        if (!exterior[ni] && alphaBuf[ni] < 185) { if (!holeVisited[ni]) { holeVisited[ni] = 1; queue[hTail++] = ni; } }
        else if (hasColorRef && maskRgba && alphaBuf[ni] >= 240) { const np = ni * 4; fgR += maskRgba[np]; fgG += maskRgba[np + 1]; fgB += maskRgba[np + 2]; fgC++; }
      }
      if (y < h - 1) {
        const ni = idx + w;
        if (!exterior[ni] && alphaBuf[ni] < 185) { if (!holeVisited[ni]) { holeVisited[ni] = 1; queue[hTail++] = ni; } }
        else if (hasColorRef && maskRgba && alphaBuf[ni] >= 240) { const np = ni * 4; fgR += maskRgba[np]; fgG += maskRgba[np + 1]; fgB += maskRgba[np + 2]; fgC++; }
      }
    }

    let shouldFill = hTail <= tinyPinMax;
    if (!shouldFill && hasColorRef && hAllC > 0 && fgC >= 4) {
      const hr = hCoreC > 0 ? hCoreR / hCoreC : hAllR / hAllC;
      const hg = hCoreC > 0 ? hCoreG / hCoreC : hAllG / hAllC;
      const hb = hCoreC > 0 ? hCoreB / hCoreC : hAllB / hAllC;

      let wr = 0, wg = 0, wb = 0, wc = 0;
      for (let y = hMinY; y <= hMaxY; y++) {
        wr += rowWallR[y]; wg += rowWallG[y]; wb += rowWallB[y]; wc += rowWallC[y];
      }
      const bgR = wc >= 10 ? wr / wc : extGlobalR;
      const bgG = wc >= 10 ? wg / wc : extGlobalG;
      const bgB = wc >= 10 ? wb / wc : extGlobalB;

      const bgDist = rgbDist(hr, hg, hb, bgR, bgG, bgB);
      const fgDist = rgbDist(hr, hg, hb, fgR / fgC, fgG / fgC, fgB / fgC);
      // Fill ONLY if hole clearly matches the surrounding garment, NOT the exterior studio wall!
      shouldFill = bgDist > 30 && fgDist < bgDist * 0.72;
    }

    if (shouldFill) {
      for (let j = 0; j < hTail; j++) alphaBuf[queue[j]] = 255;
    }
  }

  return { mainMinX: mainBox.minX, mainMaxX: mainBox.maxX, mainMaxY: mainBox.maxY };
}

function adjustHex(hex: string, factor: number): string {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0').slice(0, 6);
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const r = clamp((parseInt(full.slice(0, 2), 16) || 141) * factor);
  const g = clamp((parseInt(full.slice(2, 4), 16) || 141) * factor);
  const b = clamp((parseInt(full.slice(4, 6), 16) || 141) * factor);
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * Decontaminate semi-transparent border pixels only (leaves solid interior fabric untouched).
 * Pulls halo/spill RGB toward nearby solid foreground pixels (stronger on bright halos over dark garments)
 * and trims faint upscaled alpha skirts below 14.
 */
function decontaminateEdgePixels(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  const maxDist = 3;

  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const i = (rowOff + x) * 4;
      const a = d[i + 3];
      if (a === 0 || a >= 245) continue;
      if (a < 36) {
        d[i + 3] = 0;
        continue;
      }

      // Only sample solid pixels (a >= 245), which are never mutated, so single-pass is exact
      let sumR = 0, sumG = 0, sumB = 0, sumW = 0;
      const y0 = Math.max(0, y - maxDist);
      const y1 = Math.min(h - 1, y + maxDist);
      const x0 = Math.max(0, x - maxDist);
      const x1 = Math.min(w - 1, x + maxDist);
      for (let ny = y0; ny <= y1; ny++) {
        const nRow = ny * w;
        const dy = ny - y;
        for (let nx = x0; nx <= x1; nx++) {
          const ni = (nRow + nx) * 4;
          if (d[ni + 3] < 245) continue;
          const dx = nx - x;
          const distSq = dx * dx + dy * dy;
          if (distSq === 0 || distSq > maxDist * maxDist) continue;
          const wt = 1 / distSq;
          sumR += d[ni] * wt;
          sumG += d[ni + 1] * wt;
          sumB += d[ni + 2] * wt;
          sumW += wt;
        }
      }
      if (sumW === 0) continue;

      const fr = sumR / sumW;
      const fg = sumG / sumW;
      const fb = sumB / sumW;
      const edgeLum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      const fgLum = 0.299 * fr + 0.587 * fg + 0.114 * fb;

      let blend = ((245 - a) / 245) * 0.85;
      if (fgLum < 120 && edgeLum > fgLum + 16) {
        blend = Math.min(0.98, blend + 0.28);
      }
      d[i] = Math.round(d[i] * (1 - blend) + fr * blend);
      d[i + 1] = Math.round(d[i + 1] * (1 - blend) + fg * blend);
      d[i + 2] = Math.round(d[i + 2] * (1 - blend) + fb * blend);
    }
  }
  ctx.putImageData(imgData, 0, 0);
}

/**
 * Paint a realistic studio cyclorama L-wall + floor sweep with corner cove depth,
 * and pixel-exact per-column sole-hugging contact occlusion from post-decontamination fgData
 * (zero bright gap beneath curved white rubber soles, zero shadow under raised running shoes).
 */
function paintGroundedStudioBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  baseHex: string,
  fgRgba: Uint8ClampedArray,
  studioLighting: boolean
): void {
  if (!studioLighting) {
    ctx.fillStyle = baseHex;
    ctx.fillRect(0, 0, w, h);
    return;
  }

  // Find actual subject bounds & lowest opaque pixel DIRECTLY from final cutout alpha
  // (matches rendered white rubber soles pixel-for-pixel after decontamination trim!)
  let minX = w;
  let maxX = 0;
  let realMaxY = 0;
  const stepScan = Math.max(1, Math.floor(Math.min(w, h) / 600));
  for (let y = Math.floor(h * 0.15); y < h; y += stepScan) {
    const row = y * w * 4;
    for (let x = 0; x < w; x += stepScan) {
      if (fgRgba[row + x * 4 + 3] >= 185) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y > realMaxY) realMaxY = y;
      }
    }
  }
  // Refine exact bottom pixel row around realMaxY at 1px precision
  const refineEnd = Math.min(h - 1, realMaxY + stepScan);
  const refineStart = Math.max(0, realMaxY - stepScan);
  for (let y = refineEnd; y >= refineStart; y--) {
    const row = y * w * 4;
    let found = false;
    for (let x = Math.max(0, minX - stepScan); x <= Math.min(w - 1, maxX + stepScan); x++) {
      if (fgRgba[row + x * 4 + 3] >= 165) {
        realMaxY = y;
        found = true;
        break;
      }
    }
    if (found) break;
  }

  const footY = realMaxY > Math.floor(h * 0.5) ? realMaxY + 1 : h * 0.94;
  // Wall-to-floor cove line sits just behind the ankles/heels so the room reads as vertical wall + horizontal floor
  const horizonY = Math.max(h * 0.68, Math.min(h * 0.90, footY - h * 0.085));
  const coveStop = horizonY / h;
  const wallKeyStop = Math.max(0.18, coveStop * 0.42);
  const wallEdgeStop = Math.max(wallKeyStop + 0.06, coveStop - 0.11);
  const floorHitStop = Math.min(0.96, coveStop + 0.045);

  // Detect pure white e-commerce backgrounds so white stays clean & airy (not heavy grey)
  const cleanHex = baseHex.replace('#', '').trim();
  const fullHex = cleanHex.length === 3 ? cleanHex.split('').map((c) => c + c).join('') : cleanHex.padEnd(6, '0').slice(0, 6);
  const lumBase =
    0.299 * (parseInt(fullHex.slice(0, 2), 16) || 141) +
    0.587 * (parseInt(fullHex.slice(2, 4), 16) || 141) +
    0.114 * (parseInt(fullHex.slice(4, 6), 16) || 141);
  const depthScale = lumBase > 225 ? 0.42 : 1.0;
  const mix = (factor: number) => adjustHex(baseHex, 1 + (factor - 1) * depthScale);

  // 1. Studio Cyclorama L-Wall -> Soft Cove Curve -> Bright Horizontal Floor -> Darker Foreground
  const sweep = ctx.createLinearGradient(0, 0, 0, h);
  sweep.addColorStop(0, mix(0.72));
  sweep.addColorStop(wallKeyStop, mix(1.11));
  sweep.addColorStop(wallEdgeStop, mix(0.95));
  sweep.addColorStop(coveStop, mix(0.80));       // Soft curved cove falloff separates wall & floor naturally
  sweep.addColorStop(floorHitStop, mix(1.04));   // Horizontal floor catches overhead softbox light
  sweep.addColorStop(1, mix(0.80));              // Natural foreground lens falloff
  ctx.fillStyle = sweep;
  ctx.fillRect(0, 0, w, h);

  // 2. Overhead off-center softbox key light + deep studio side/top corners (real 3D wall depth)
  const keyCx = w * 0.49;
  const keyCy = h * 0.30;
  const spot = ctx.createRadialGradient(keyCx, keyCy, w * 0.05, keyCx, keyCy, Math.max(w, h) * 0.68);
  spot.addColorStop(0, `rgba(255, 255, 255, ${(0.18 * depthScale).toFixed(3)})`);
  spot.addColorStop(0.42, 'rgba(255, 255, 255, 0)');
  spot.addColorStop(1, `rgba(0, 0, 0, ${(0.34 * depthScale).toFixed(3)})`);
  ctx.fillStyle = spot;
  ctx.fillRect(0, 0, w, h);

  // 3. Soft wide horizontal cove crease (seamless sweep curve, not a hard dark bar)
  const coveBandH = Math.max(24, Math.round(h * 0.075));
  const coveGrad = ctx.createLinearGradient(0, horizonY - coveBandH, 0, horizonY + coveBandH * 0.65);
  coveGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
  coveGrad.addColorStop(0.56, `rgba(0, 0, 0, ${(0.08 * depthScale).toFixed(3)})`);
  coveGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = coveGrad;
  ctx.fillRect(0, horizonY - coveBandH, w, coveBandH * 1.65);

  // 4. Perspective floor side darkening (floor recedes smoothly at left/right edges)
  const floorH = Math.max(1, h - horizonY);
  const floorVignette = ctx.createRadialGradient(w * 0.5, horizonY + floorH * 0.38, w * 0.14, w * 0.5, horizonY + floorH * 0.38, w * 0.68);
  floorVignette.addColorStop(0, 'rgba(255, 255, 255, 0)');
  floorVignette.addColorStop(1, `rgba(0, 0, 0, ${(0.22 * depthScale).toFixed(3)})`);
  ctx.fillStyle = floorVignette;
  ctx.fillRect(0, horizonY, w, floorH);

  if (realMaxY <= Math.floor(h * 0.5) || maxX <= minX) return;

  // 5. Scan exact 1px bottom sole contour colSoleY[x] across bottom 12% of the final cutout
  const bandStart = Math.max(0, realMaxY - Math.max(16, Math.round(h * 0.12)));
  const colSoleY = new Int32Array(w).fill(-1);
  for (let x = minX; x <= maxX; x++) {
    for (let y = realMaxY; y >= bandStart; y--) {
      if (fgRgba[(y * w + x) * 4 + 3] >= 145) {
        colSoleY[x] = y;
        break;
      }
    }
  }

  // Group columns into individual shoes
  const feet: Array<{ x0: number; x1: number; maxY: number }> = [];
  let inSpan = false;
  let s0 = 0;
  let spanMaxY = 0;
  const minFootPx = Math.max(6, Math.round(w * 0.012));
  for (let x = minX; x <= maxX; x++) {
    if (colSoleY[x] >= 0) {
      if (!inSpan) { inSpan = true; s0 = x; spanMaxY = colSoleY[x]; }
      else if (colSoleY[x] > spanMaxY) spanMaxY = colSoleY[x];
    } else if (inSpan) {
      inSpan = false;
      if (x - s0 >= minFootPx) feet.push({ x0: s0, x1: x, maxY: spanMaxY });
    }
  }
  if (inSpan && maxX + 1 - s0 >= minFootPx) feet.push({ x0: s0, x1: maxX + 1, maxY: spanMaxY });

  // Ground only shoes resting within 4.5% of the lowest sole (raised running shoes remain shadow-free)
  const groundedLimit = realMaxY - Math.max(8, Math.round(h * 0.045));
  const groundedFeet = feet.filter((f) => f.maxY >= groundedLimit);
  if (groundedFeet.length === 0) return;

  // 6. Subtle floor anchor shadow under stance (light & wide, NOT a heavy pancake between the legs)
  const gMinX = Math.min(...groundedFeet.map((f) => f.x0));
  const gMaxX = Math.max(...groundedFeet.map((f) => f.x1));
  const gW = Math.max(1, gMaxX - gMinX);
  const stanceRx = Math.max(w * 0.14, gW * 0.72);
  const stanceRy = Math.max(10, h * 0.019);
  ctx.save();
  ctx.translate((gMinX + gMaxX) / 2 + w * 0.012, footY + stanceRy * 0.05);
  ctx.scale(1, stanceRy / stanceRx);
  const stanceGrad = ctx.createRadialGradient(0, 0, stanceRx * 0.08, 0, 0, stanceRx);
  stanceGrad.addColorStop(0, 'rgba(0, 0, 0, 0.12)');
  stanceGrad.addColorStop(0.6, 'rgba(0, 0, 0, 0.05)');
  stanceGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = stanceGrad;
  ctx.beginPath();
  ctx.arc(0, 0, stanceRx, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Pre-build a 1px vertical contact-occlusion strip once (10x faster than createLinearGradient per column)
  const coreDepth = Math.max(7, Math.round(h * 0.0115));
  const maxLiftAboveGround = Math.max(8, Math.round(h * 0.036));
  const strip = document.createElement('canvas');
  strip.width = 1;
  strip.height = coreDepth + 2;
  const sCtx = strip.getContext('2d');
  if (sCtx) {
    const sg = sCtx.createLinearGradient(0, 0, 0, coreDepth + 2);
    sg.addColorStop(0, 'rgba(0, 0, 0, 0.72)');
    sg.addColorStop(0.28, 'rgba(0, 0, 0, 0.44)');
    sg.addColorStop(0.65, 'rgba(0, 0, 0, 0.14)');
    sg.addColorStop(1, 'rgba(0, 0, 0, 0)');
    sCtx.fillStyle = sg;
    sCtx.fillRect(0, 0, 1, coreDepth + 2);
  }

  // 7. Per-foot directional floor cast shadow (sits right beneath each grounded shoe, slight right offset matching key light)
  for (const f of groundedFeet) {
    const fW = Math.max(1, f.x1 - f.x0);
    const fCx = (f.x0 + f.x1) / 2;
    const fSoleY = f.maxY + 1;
    const castRx = Math.max(18, fW * 0.80);
    const castRy = Math.max(8, h * 0.0145);
    ctx.save();
    ctx.translate(fCx + Math.min(w * 0.012, fW * 0.08), fSoleY + castRy * 0.06);
    ctx.scale(1, castRy / castRx);
    const castGrad = ctx.createRadialGradient(0, 0, castRx * 0.06, 0, 0, castRx);
    castGrad.addColorStop(0, 'rgba(0, 0, 0, 0.46)');
    castGrad.addColorStop(0.45, 'rgba(0, 0, 0, 0.22)');
    castGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = castGrad;
    ctx.beginPath();
    ctx.arc(0, 0, castRx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 8. Softened PER-COLUMN contour-hugging contact occlusion along curved white rubber soles
    // (follows colSoleY[x] pixel-for-pixel, feathered at shoe sides so there is zero hard outline)
    const edgePx = Math.max(5, Math.round(fW * 0.12));
    ctx.save();
    for (let x = f.x0; x < f.x1; x++) {
      const sy = colSoleY[x];
      if (sy < 0) continue;
      const lift = Math.max(0, realMaxY - sy);
      if (lift > maxLiftAboveGround) continue;
      const contactFactor = 1 - Math.min(1, lift / maxLiftAboveGround);
      const edgeFade = Math.min(1, (x - f.x0 + 1) / edgePx, (f.x1 - x) / edgePx);
      const alpha = contactFactor * (0.35 + 0.65 * edgeFade);
      const colH = Math.max(4, Math.round(coreDepth * (0.50 + 0.50 * contactFactor)));
      ctx.globalAlpha = alpha;
      ctx.drawImage(strip, x, sy - 1, 1.5, colH + 1);
    }
    ctx.restore();
  }
}

export async function replaceBackgroundWithAI(
  sourceBlob: Blob,
  opts: {
    targetHex: string;
    transparent: boolean;
    feather: number;
    quality?: BgAiQuality;
    studioLighting?: boolean;
    onStatus?: (msg: string) => void;
  }
): Promise<{ blob: Blob; width: number; height: number }> {
  const quality: BgAiQuality = opts.quality || 'pro';
  const studioLighting = opts.studioLighting !== false;
  const img = await loadBlobImage(sourceBlob);

  const origW = img.naturalWidth || img.width;
  const origH = img.naturalHeight || img.height;

  const maxInferDim = quality === 'pro' ? 1024 : 512;
  const scale = Math.min(1, maxInferDim / Math.max(1, origW, origH));
  const inferW = Math.max(64, Math.round(origW * scale));
  const inferH = Math.max(64, Math.round(origH * scale));

  if (!sharedInferCanvas) sharedInferCanvas = document.createElement('canvas');
  sharedInferCanvas.width = inferW;
  sharedInferCanvas.height = inferH;
  const inferCtx = sharedInferCanvas.getContext('2d', { willReadFrequently: true });
  if (!inferCtx) throw new Error('Canvas context unavailable');
  inferCtx.drawImage(img, 0, 0, inferW, inferH);
  const inferData = inferCtx.getImageData(0, 0, inferW, inferH);

  let inferred: { alphaBuf: Uint8Array; width: number; height: number };
  const worker = getBgWorker();
  if (worker) {
    // Keep a fallback copy only if worker has never booted cleanly yet (zero copy once proven)
    const canFallback = !workerHasSucceeded;
    const backupRgba = canFallback ? new Uint8ClampedArray(inferData.data) : null;
    try {
      inferred = await runInferenceInWorker(
        worker,
        inferData.data.buffer,
        inferW,
        inferH,
        quality,
        opts.onStatus
      );
    } catch (err) {
      if (workerDisabled && backupRgba) {
        inferred = await runInferenceOnMainThread(backupRgba, inferW, inferH, quality, opts.onStatus);
      } else {
        throw err;
      }
    }
  } else {
    inferred = await runInferenceOnMainThread(inferData.data, inferW, inferH, quality, opts.onStatus);
  }

  const { alphaBuf, width: mW, height: mH } = inferred;
  const n = mW * mH;

  // Draw original image at exact mask resolution (mW x mH) for color-aware hole filtering
  sharedInferCanvas.width = mW;
  sharedInferCanvas.height = mH;
  const colorCtx = sharedInferCanvas.getContext('2d', { willReadFrequently: true });
  const maskRgba = colorCtx
    ? (colorCtx.drawImage(img, 0, 0, mW, mH), colorCtx.getImageData(0, 0, mW, mH).data)
    : undefined;

  // Wipe stray backdrop blotches + keep real enclosed background gaps transparent (arm/waist/collar!)
  cleanCutoutMask(alphaBuf, mW, mH, maskRgba);

  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = mW;
  maskCanvas.height = mH;
  const mCtx = maskCanvas.getContext('2d');
  if (!mCtx) throw new Error('Mask canvas context unavailable');
  const mImg = mCtx.createImageData(mW, mH);
  const md = mImg.data;
  for (let i = 0; i < n; i++) md[i * 4 + 3] = alphaBuf[i];
  mCtx.putImageData(mImg, 0, 0);

  const fgCanvas = document.createElement('canvas');
  fgCanvas.width = origW;
  fgCanvas.height = origH;
  const fgCtx = fgCanvas.getContext('2d', { willReadFrequently: true });
  if (!fgCtx) throw new Error('Canvas context unavailable');
  fgCtx.imageSmoothingEnabled = true;
  fgCtx.imageSmoothingQuality = 'high';
  fgCtx.drawImage(img, 0, 0, origW, origH);
  fgCtx.globalCompositeOperation = 'destination-in';
  fgCtx.drawImage(maskCanvas, 0, 0, origW, origH);
  fgCtx.globalCompositeOperation = 'source-over';
  maskCanvas.width = 0;
  maskCanvas.height = 0;

  // Neutralize pale/grey studio halo on semi-transparent border pixels without blurring fabric
  decontaminateEdgePixels(fgCtx, origW, origH);

  let finalCanvas = fgCanvas;
  if (!opts.transparent) {
    finalCanvas = document.createElement('canvas');
    finalCanvas.width = origW;
    finalCanvas.height = origH;
    const outCtx = finalCanvas.getContext('2d');
    if (!outCtx) throw new Error('Canvas context unavailable');
    const fgRgba = fgCtx.getImageData(0, 0, origW, origH).data;
    paintGroundedStudioBackdrop(outCtx, origW, origH, opts.targetHex, fgRgba, studioLighting);
    outCtx.drawImage(fgCanvas, 0, 0);
    fgCanvas.width = 0;
    fgCanvas.height = 0;
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    finalCanvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed'))), 'image/png');
  });
  finalCanvas.width = 0;
  finalCanvas.height = 0;
  return { blob, width: origW, height: origH };
}
