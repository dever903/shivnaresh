/**
 * Exact @pilio/gemini-watermark-remover engine running 100% locally in the user's own browser.
 * Runs up to 2 adaptive passes automatically when a residual watermark remains so Bulk Studio
 * cleans stubborn corner marks in ONE click without altering clean images.
 */

function loadBlobAsImage(blob: Blob): Promise<HTMLImageElement> {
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

let gwrModulePromise: Promise<typeof import('../vendor/gwr/sdk/image-data.js')> | null = null;

function loadGwrModule() {
  if (!gwrModulePromise) {
    gwrModulePromise = import('../vendor/gwr/sdk/image-data.js');
  }
  return gwrModulePromise;
}

export async function removeGeminiWatermarkInBrowser(
  sourceBlob: Blob
): Promise<{ blob: Blob; width: number; height: number; engine: 'gwr-browser'; applied: boolean; passes: number; skipReason: string | null }> {
  const [img, gwr] = await Promise.all([loadBlobAsImage(sourceBlob), loadGwrModule()]);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas context unavailable');
  ctx.drawImage(img, 0, 0, w, h);

  let current = ctx.getImageData(0, 0, w, h);
  let applied = false;
  let passes = 0;
  let skipReason: string | null = null;

  // Run pass 1; if applied, run a light verification pass 2 to catch any residual corner sparkle layer
  for (let pass = 0; pass < 2; pass++) {
    const result = gwr.removeWatermarkFromImageDataSync(current, {
      ...(pass > 0 ? { maxPasses: 2 } : {}),
    });
    if (result?.meta?.applied) {
      current = result.imageData || current;
      applied = true;
      passes++;
      skipReason = null;
    } else {
      if (pass === 0 && typeof result?.meta?.skipReason === 'string') {
        skipReason = result.meta.skipReason;
      }
      break;
    }
  }

  ctx.putImageData(current, 0, 0);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed'))), 'image/png');
  });
  canvas.width = 0;
  canvas.height = 0;

  return { blob, width: w, height: h, engine: 'gwr-browser', applied, passes, skipReason };
}
