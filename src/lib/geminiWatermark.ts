/**
 * Exact @pilio/gemini-watermark-remover engine running 100% locally in the user's own browser.
 * Same embedded alpha maps, adaptive detector, and multi-pass removal as `E:\clean_zip.ps1` (`gwr remove`),
 * with zero server CPU/RAM usage and zero dependency on whether a local Node backend is running.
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
): Promise<{ blob: Blob; width: number; height: number; engine: 'gwr-browser'; applied: boolean; skipReason: string | null }> {
  const [img, gwr] = await Promise.all([loadBlobAsImage(sourceBlob), loadGwrModule()]);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas context unavailable');
  ctx.drawImage(img, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const result = gwr.removeWatermarkFromImageDataSync(imgData);
  const outImageData = result?.imageData || imgData;
  ctx.putImageData(outImageData, 0, 0);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed'))), 'image/png');
  });

  const applied = Boolean(result?.meta?.applied);
  const skipReason = typeof result?.meta?.skipReason === 'string' ? result.meta.skipReason : null;
  return { blob, width: w, height: h, engine: 'gwr-browser', applied, skipReason };
}
