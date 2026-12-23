/**
 * Dedicated Web Worker for client-side @xenova/transformers background segmentation.
 * Keeps ONNX WASM inference completely off the main thread so the UI never freezes.
 * Uses zero-copy ArrayBuffer transfers in (RGBA) and out (1-channel alpha mask).
 */

export type BgAiQuality = 'fast' | 'pro';

type InferRequest = {
  type: 'infer';
  id: number;
  quality: BgAiQuality;
  width: number;
  height: number;
  rgbaBuffer: ArrayBuffer;
};

type WorkerScope = {
  onmessage: ((ev: MessageEvent<InferRequest>) => void) | null;
  postMessage: (msg: unknown, transfer?: Transferable[]) => void;
};

const workerScope = self as unknown as WorkerScope;
const modelCache = new Map<BgAiQuality, Promise<{ model: any; processor: any }>>();
// shortcut: single worker serialized for ONNX WASM numThreads=1 safety; add a worker pool only if multi-core throughput is needed
let inferQueue: Promise<void> = Promise.resolve();

function getModel(quality: BgAiQuality, id: number) {
  let pending = modelCache.get(quality);
  if (!pending) {
    pending = (async () => {
      const modelId = quality === 'pro' ? 'briaai/RMBG-1.4' : 'Xenova/modnet';
      workerScope.postMessage({
        type: 'status',
        id,
        message:
          quality === 'pro'
            ? 'Loading Studio Pro cutout model (briaai/RMBG-1.4, cached once on PC)…'
            : 'Loading Fast AI cutout model (cached once on PC)…',
      });
      const { AutoModel, AutoProcessor, env } = await import('@xenova/transformers');
      env.allowLocalModels = false;
      env.useBrowserCache = typeof self !== 'undefined' && 'caches' in self;
      if (env.backends?.onnx?.wasm) {
        env.backends.onnx.wasm.numThreads = 1;
        env.backends.onnx.wasm.simd = true;
      }
      const [model, processor] = await Promise.all([
        AutoModel.from_pretrained(modelId, { quantized: true }),
        AutoProcessor.from_pretrained(modelId),
      ]);
      return { model, processor };
    })().catch((err) => {
      modelCache.delete(quality);
      throw err;
    });
    modelCache.set(quality, pending);
  }
  return pending;
}

async function runInfer(req: InferRequest): Promise<void> {
  const { id, quality, width, height, rgbaBuffer } = req;
  const [{ model, processor }, { RawImage }] = await Promise.all([
    getModel(quality, id),
    import('@xenova/transformers'),
  ]);

  workerScope.postMessage({
    type: 'status',
    id,
    message: quality === 'pro' ? 'Running Studio Pro cutout…' : 'Running Fast AI cutout…',
  });

  const rawImg = new RawImage(new Uint8ClampedArray(rgbaBuffer), width, height, 4);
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

  workerScope.postMessage(
    { type: 'result', id, width: mW, height: mH, alphaBuffer: alphaBuf.buffer },
    [alphaBuf.buffer]
  );
}

workerScope.onmessage = (ev: MessageEvent<InferRequest>) => {
  const req = ev.data;
  if (!req || req.type !== 'infer') return;
  inferQueue = inferQueue
    .catch(() => {})
    .then(() => runInfer(req))
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err || 'AI worker inference failed');
      workerScope.postMessage({ type: 'error', id: req.id, message });
    });
};
