import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCylindricalWrapInverse,
  buildLuminanceIntegral,
  buildTurnTiltQuad,
  computeHomography3x3,
  computeSurfaceWarpAt,
  estimateBorderFabricColor,
  isSkinTonePixel,
  mapCanvasPointToLogoUv,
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

test('computeHomography3x3 maps arbitrary 4-corner quad accurately and rejects degenerate quads', () => {
  const unit = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];
  const quad = [
    { x: 120, y: 80 },
    { x: 310, y: 60 },
    { x: 340, y: 240 },
    { x: 95, y: 260 },
  ];
  const invH = computeHomography3x3(quad, unit);
  assert.ok(invH, 'expected valid inverse homography');

  for (let i = 0; i < 4; i++) {
    const uv = mapCanvasPointToLogoUv(quad[i].x, quad[i].y, invH, 0, 0, 0);
    assert.ok(uv, `corner ${i} should map inside unit square`);
    assert.ok(Math.abs(uv.u - unit[i].x) < 1e-6, `corner ${i} u mismatch: ${uv.u}`);
    assert.ok(Math.abs(uv.v - unit[i].y) < 1e-6, `corner ${i} v mismatch: ${uv.v}`);
  }

  // Collinear points -> degenerate -> null
  const collinear = [
    { x: 0, y: 0 },
    { x: 10, y: 10 },
    { x: 20, y: 20 },
    { x: 30, y: 30 },
  ];
  assert.equal(computeHomography3x3(collinear, unit), null);
});

test('buildTurnTiltQuad applies simultaneous 3D turn and tilt perspective foreshortening', () => {
  const neutral = buildTurnTiltQuad(0, 0);
  assert.deepEqual(neutral, [
    { x: -0.5, y: -0.5 },
    { x: 0.5, y: -0.5 },
    { x: 0.5, y: 0.5 },
    { x: -0.5, y: 0.5 },
  ]);

  const [tl, tr, br, bl] = buildTurnTiltQuad(0.5, 0.4);
  const leftEdgeH = bl.y - tl.y;
  const rightEdgeH = br.y - tr.y;
  const topEdgeW = tr.x - tl.x;
  const bottomEdgeW = br.x - bl.x;
  // Positive turn brings right edge closer -> taller than left edge
  assert.ok(rightEdgeH > leftEdgeH, `expected rightEdgeH (${rightEdgeH}) > leftEdgeH (${leftEdgeH})`);
  // Positive tilt brings bottom edge closer -> wider than top edge
  assert.ok(bottomEdgeW > topEdgeW, `expected bottomEdgeW (${bottomEdgeW}) > topEdgeW (${topEdgeW})`);
});

test('applyCylindricalWrapInverse bends both X and Y axes simultaneously and rejects out-of-bounds', () => {
  assert.deepEqual(applyCylindricalWrapInverse(0.5, 0.5, 0, 0, 0), { u: 0.5, v: 0.5 });
  assert.equal(applyCylindricalWrapInverse(1.2, 0.5, 0.6, 0.4, 0), null);

  // Near edge, cylindrical wrap compresses arc -> inverse pulls UV slightly further from center than planar
  const wrapped = applyCylindricalWrapInverse(0.85, 0.85, 0.7, 0.5, 0);
  assert.ok(wrapped, 'expected wrapped point inside UV bounds');
  assert.ok(wrapped.u < 0.85 && wrapped.v < 0.85, `expected inverse compression toward center, got ${JSON.stringify(wrapped)}`);

  // Center stays centered on X and Y with zero bend
  const center = applyCylindricalWrapInverse(0.5, 0.5, 0.7, 0.5, 0);
  assert.ok(center);
  assert.ok(Math.abs(center.u - 0.5) < 1e-6);
  assert.ok(Math.abs(center.v - 0.5) < 1e-6);

  // Bend shifts vertical UV relative to center
  const bentCenter = applyCylindricalWrapInverse(0.5, 0.5, 0, 0, 15);
  assert.ok(bentCenter && bentCenter.v !== 0.5);
});

test('renderRealisticLogoSlot renders 4-corner quadCorners with simultaneous wrapX/wrapY/turn/tilt', () => {
  const w = 40;
  const h = 40;
  const srcW = 20;
  const srcH = 20;
  const srcLogo = new Uint8ClampedArray(srcW * srcH * 4);
  for (let i = 0; i < srcW * srcH; i++) {
    srcLogo[i * 4] = 240;
    srcLogo[i * 4 + 1] = 240;
    srcLogo[i * 4 + 2] = 240;
    srcLogo[i * 4 + 3] = 255;
  }
  const garment = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    garment[i * 4] = 30;
    garment[i * 4 + 1] = 30;
    garment[i * 4 + 2] = 30;
    garment[i * 4 + 3] = 255;
  }

  let putData = null;
  const origDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        drawImage() {},
        getImageData: () => ({ data: new Uint8ClampedArray(srcLogo) }),
      }),
    }),
  };

  try {
    const ctx = {
      save() {},
      restore() {},
      drawImage() {},
      getImageData: () => ({ data: new Uint8ClampedArray(garment) }),
      putImageData: (img) => {
        putData = img.data;
      },
    };
    renderRealisticLogoSlot({
      ctx,
      logoImg: { width: srcW, height: srcH },
      centerX: 20,
      centerY: 20,
      logoW: 20,
      logoH: 20,
      angleRad: 0,
      persp: 1,
      turn: 0.3,
      tilt: -0.25,
      wrapX: 0.5,
      wrapY: -0.4,
      quadCorners: [
        { x: 0.2, y: 0.2 },
        { x: 0.8, y: 0.25 },
        { x: 0.78, y: 0.82 },
        { x: 0.18, y: 0.76 },
      ],
      fabricBlend: true,
      surfaceWarp: true,
      canvasW: w,
      canvasH: h,
    });
    assert.ok(putData, 'expected putImageData to be called');
    // At least one pixel inside the quad must be brightened by the composited logo
    let brightened = 0;
    for (let i = 0; i < putData.length; i += 4) {
      if (putData[i] > 100) brightened++;
    }
    assert.ok(brightened > 50, `expected warped quad logo pixels, got brightened=${brightened}`);
  } finally {
    globalThis.document = origDoc;
  }
});
