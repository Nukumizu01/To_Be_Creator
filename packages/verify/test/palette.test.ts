import assert from "node:assert/strict";
import { test } from "node:test";

import { dominantColors, dominantColorsFromBins, newPaletteBins, accumulatePalette } from "../src/palette";

function image(spec: Array<[number, number, number, number]>): Uint8Array {
  const total = spec.reduce((sum, [, , , count]) => sum + count, 0);
  const buffer = new Uint8Array(total * 3);
  let cursor = 0;
  for (const [r, g, b, count] of spec) {
    for (let i = 0; i < count; i += 1) {
      buffer[cursor * 3] = r;
      buffer[cursor * 3 + 1] = g;
      buffer[cursor * 3 + 2] = b;
      cursor += 1;
    }
  }
  return buffer;
}

test("主色：双色各占一半 → 2 个主色", () => {
  const colors = dominantColors([image([[250, 20, 20, 500], [20, 20, 250, 500]])]);
  assert.equal(colors.length, 2);
  assert.ok((colors[0]?.share ?? 0) > 0.4);
});

test("主色：四色平分 → 4 个主色（规则 8 会命中）", () => {
  const colors = dominantColors([
    image([
      [250, 20, 20, 250],
      [20, 250, 20, 250],
      [20, 20, 250, 250],
      [250, 250, 20, 250],
    ]),
  ]);
  assert.equal(colors.length, 4);
});

test("主色：主导色吞掉同色系的噪声桶", () => {
  const bins = newPaletteBins();
  accumulatePalette(image([[200, 200, 200, 900], [204, 198, 202, 100]]), bins);
  const colors = dominantColorsFromBins(bins);
  assert.equal(colors.length, 1);
  assert.ok((colors[0]?.share ?? 0) > 0.95);
});
