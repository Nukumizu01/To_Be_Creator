import assert from "node:assert/strict";
import { test } from "node:test";

import {
  analyzeFrame,
  buildHist,
  findTextBand,
  histIntersection,
  lumaPlane,
  pixelDiff,
  sobelMagnitude,
} from "../src/metrics";

function solid(width: number, height: number, rgb: [number, number, number]): Uint8Array {
  const buffer = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i += 1) {
    buffer[i * 3] = rgb[0];
    buffer[i * 3 + 1] = rgb[1];
    buffer[i * 3 + 2] = rgb[2];
  }
  return buffer;
}

test("直方图交集：同图 = 1，异色 = 0", () => {
  const red = buildHist(solid(16, 16, [255, 0, 0]));
  const redAgain = buildHist(solid(16, 16, [255, 0, 0]));
  const blue = buildHist(solid(16, 16, [0, 0, 255]));

  assert.ok(Math.abs(histIntersection(red, redAgain) - 1) < 1e-6);
  assert.equal(histIntersection(red, blue), 0);
});

test("像素差与亮度：全黑帧亮度为 0、标准差为 0", () => {
  const black = solid(8, 8, [0, 0, 0]);
  const white = solid(8, 8, [255, 255, 255]);
  assert.equal(pixelDiff(black, white), 1);

  const frame = analyzeFrame(black, 8, 8, 0, 0);
  assert.equal(frame.luma, 0);
  assert.equal(frame.lumaStd, 0);
  assert.equal(frame.edge, 0);
});

test("Sobel：黑白竖条边界上有能量，纯色区域为 0", () => {
  const width = 16;
  const height = 8;
  const buffer = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const value = x < width / 2 ? 255 : 0;
      const offset = (y * width + x) * 3;
      buffer[offset] = value;
      buffer[offset + 1] = value;
      buffer[offset + 2] = value;
    }
  }
  const luma = lumaPlane(buffer, width, height);
  const edge = sobelMagnitude(luma, width, height);
  assert.ok((edge[4 * width + 7] ?? 0) > 50);
  assert.equal(edge[0], 0);
});

test("字幕带：底部一条文字带能被框出来，全黑画面不会误判", () => {
  const width = 100;
  const height = 50;
  const edge = new Float32Array(width * height);
  for (let y = 40; y < 46; y += 1) {
    for (let x = 20; x < 80; x += 1) {
      edge[y * width + x] = 100;
    }
  }
  const box = findTextBand(edge, width, height, 34, height);
  assert.ok(box);
  assert.ok(Math.abs((box.x0 ?? 0) - 0.2) < 0.02);
  assert.ok(Math.abs((box.x1 ?? 0) - 0.8) < 0.02);
  assert.ok((box.y0 ?? 0) > 0.75);

  const empty = new Float32Array(width * height);
  assert.equal(findTextBand(empty, width, height, 34, height), null);
});

test("字幕带：横贯整幅的纹理条带不算字幕（012 的水面误报）", () => {
  const width = 100;
  const height = 50;
  const edge = new Float32Array(width * height);
  for (let y = 42; y < 50; y += 1) {
    for (let x = 0; x < width; x += 1) edge[y * width + x] = 100;
  }
  assert.equal(findTextBand(edge, width, height, 34, height), null);
});

test("字幕带：贴住区域顶边（被截断）的条带不算字幕", () => {
  const width = 100;
  const height = 50;
  const edge = new Float32Array(width * height);
  for (let y = 34; y < 40; y += 1) {
    for (let x = 30; x < 70; x += 1) edge[y * width + x] = 100;
  }
  assert.equal(findTextBand(edge, width, height, 34, height), null);
});
