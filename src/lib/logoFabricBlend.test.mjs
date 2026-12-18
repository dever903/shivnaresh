import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLuminanceIntegral,
  computeSurfaceWarpAt,
  estimateBorderFabricColor,
  isSkinTonePixel,
  renderRealisticLogoSlot,
} from './logoFabricBlend.ts';

test('estimateBorderFabricColor computes mean border RGB', () => {
  const w = 10;
  const h = 10;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = 20;
    data[i * 4 + 1] = 60;
    data[i * 4 + 2] = 140;
    data[i * 4 + 3] = 255;
  }
  assert.deepEqual(estimateBorderFabricColor(data, w, h), [20, 60, 140]);
});

test('isSkinTonePixel detects skin over contrasting fabric and skips beige garments', () => {
  // Skin pixel over navy blue jersey -> true
  assert.equal(isSkinTonePixel(210, 150, 120, [20, 45, 110]), true);
  // Same skin pixel over beige/tan jersey -> false (guard avoids cutting garment)
  assert.equal(isSkinTonePixel(210, 150, 120, [205, 148, 118]), false);
  // Dark fabric pixel -> false
  assert.equal(isSkinTonePixel(25, 35, 60, [20, 45, 110]), false);
});

test('computeSurfaceWarpAt produces zero warp on flat luminance and clamped 2-scale fold displacement on creases', () => {
  const w = 32;
  const h = 32;
  const flat = new Float32Array(w * h).fill(0.5);
  const flatSat = buildLuminanceIntegral(flat, w, h);
  assert.deepEqual(computeSurfaceWarpAt(flatSat, w, h, 16, 16, 2, 6, 18, 5), { dx: 0, dy: 0, crease: 0 });

  // Vertical fold ridge centered at x = 16: smooth ramp + sharp local ridge
  const folded = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const slope = x / (w - 1);
      const ridge = Math.exp(-((x - 16) ** 2) / 4) * 0.45;
      folded[y * w + x] = Math.min(1, slope * 0.5 + ridge);
    }
  }
  const foldSat = buildLuminanceIntegral(folded, w, h);
  const atLeftSlope = computeSurfaceWarpAt(foldSat, w, h, 13, 16, 2, 6, 18, 5);
  assert.ok(atLeftSlope.dx > 1.5 && atLeftSlope.dx <= 5, `expected positive clamped dx, got ${atLeftSlope.dx}`);
  assert.equal(atLeftSlope.dy, 0);

  const atRidge = computeSurfaceWarpAt(foldSat, w, h, 16, 16, 2, 6, 18, 5);
  assert.ok(atRidge.crease > 0.05, `expected positive crease on ridge, got ${atRidge.crease}`);
});

test('renderRealisticLogoSlot applies surfaceWarp when fabricBlend is true and falls back cleanly when tainted', () => {
  const w = 40;
  const h = 40;
  const makeBuffer = (fn) => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const [r, g, b, a] = fn(x, y);
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = a;
      }
    }
    return data;
  };

  // Garment with diagonal fold; logo is a crisp vertical white bar at x = 20
  const garmentData = makeBuffer((x, y) => {
    const v = Math.round(80 + 120 * Math.sin((x + y) * 0.2));
    return [v, v, v, 255];
  });
  const logoData = makeBuffer((x) => (x >= 18 && x <= 22 ? [255, 255, 255, 255] : [0, 0, 0, 0]));

  let putData = null;
  const origDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        save() {},
        translate() {},
        rotate() {},
        scale() {},
        drawImage() {},
        restore() {},
        getImageData: () => ({ data: new Uint8ClampedArray(logoData) }),
      }),
    }),
  };

  try {
    const runWith = (surfaceWarp, taint = false) => {
      putData = null;
      const gCopy = new Uint8ClampedArray(garmentData);
      let drawnFallback = false;
      const ctx = {
        save() {},
        restore() {},
        drawImage() {
          drawnFallback = true;
        },
        getImageData: () => {
          if (taint) throw new Error('tainted');
          return { data: gCopy };
        },
        putImageData: (img) => {
          putData = img.data;
        },
      };
      renderRealisticLogoSlot({
        ctx,
        logoImg: { width: 20, height: 20 },
        centerX: 20,
        centerY: 20,
        logoW: 20,
        logoH: 20,
        angleRad: 0,
        persp: 1,
        fabricBlend: true,
        surfaceWarp,
        canvasW: w,
        canvasH: h,
      });
      return { putData, drawnFallback };
    };

    const withWarp = runWith(undefined); // defaults to true when fabricBlend is true
    const withoutWarp = runWith(false);
    assert.ok(withWarp.putData && withoutWarp.putData);

    // Warped output must differ from unwarped output along the fold
    let diffPixels = 0;
    for (let i = 0; i < withWarp.putData.length; i += 4) {
      if (withWarp.putData[i] !== withoutWarp.putData[i]) diffPixels++;
    }
    assert.ok(diffPixels > 10, `expected surfaceWarp to shift logo pixels, diffPixels=${diffPixels}`);

    // Tainted canvas fallback draws directly without throwing
    const tainted = runWith(true, true);
    assert.equal(tainted.drawnFallback, true);
    assert.equal(tainted.putData, null);
  } finally {
    globalThis.document = origDoc;
  }
});
