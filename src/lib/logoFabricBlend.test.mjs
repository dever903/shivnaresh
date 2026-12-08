import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateBorderFabricColor, isSkinTonePixel } from './logoFabricBlend.ts';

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
