import assert from "node:assert/strict";
import { test } from "node:test";

import { ASSET_ID_PATTERN } from "@video/spec";

import {
  PAUSE_TABLE,
  PAUSE_TABLE_VERSION,
  assetKey,
  chapterKey,
  pauseTableFingerprint,
  segmentKey,
} from "../src/index.js";

const BASE_SEGMENT = {
  text: "为什么天空是蓝的。",
  voiceVersion: "vp_firefly@20250606v2pro@d7c2210",
  params: {
    textSplitMethod: "cut0",
    fragmentIntervalMs: 0,
    repetitionPenalty: 1.35,
    seed: 42,
  },
} as const;

function isSha256(value: string): boolean {
  return ASSET_ID_PATTERN.test(value);
}

test("segmentKey：稳定、内容寻址、任一输入变化即换键", () => {
  const base = segmentKey(BASE_SEGMENT);
  assert.ok(isSha256(base));
  assert.equal(segmentKey(BASE_SEGMENT), base);

  // 参数键序不同内容相同 → 同键（canonicalJson 排序）。
  assert.equal(
    segmentKey({
      ...BASE_SEGMENT,
      params: {
        seed: 42,
        repetitionPenalty: 1.35,
        fragmentIntervalMs: 0,
        textSplitMethod: "cut0",
      },
    }),
    base,
  );

  assert.notEqual(segmentKey({ ...BASE_SEGMENT, text: "为什么天空是蓝的？" }), base);
  assert.notEqual(segmentKey({ ...BASE_SEGMENT, voiceVersion: "vp_firefly@next" }), base);
  assert.notEqual(segmentKey({ ...BASE_SEGMENT, params: { ...BASE_SEGMENT.params, seed: 43 } }), base);
  assert.notEqual(segmentKey({ ...BASE_SEGMENT, trimPolicy: { maxTailTrimMs: 100 } }), base);

  // 显式写默认裁剪策略与省略等价。
  assert.equal(segmentKey({ ...BASE_SEGMENT, trimPolicy: {} }), base);

  assert.throws(() => segmentKey({ ...BASE_SEGMENT, text: "" }), /text/);
  assert.throws(() => segmentKey({ ...BASE_SEGMENT, voiceVersion: "" }), /voiceVersion/);
});

test("assetKey：同一 PCM 同键，采样点/采样率/声道变化换键", () => {
  const pcm = new Int16Array([0, 1, -1, 32_767, -32_768, 1_234]);
  const base = assetKey(pcm, { sampleRate: 32_000 });
  assert.ok(isSha256(base));
  assert.equal(assetKey(Int16Array.from(pcm), { sampleRate: 32_000 }), base);

  const changed = Int16Array.from(pcm);
  changed[3] = 32_766;
  assert.notEqual(assetKey(changed, { sampleRate: 32_000 }), base);
  assert.notEqual(assetKey(pcm, { sampleRate: 44_100 }), base);
  assert.notEqual(assetKey(pcm, { sampleRate: 32_000, channels: 2 }), base);

  // 字节序显式小端：不同内容必然不同键。
  assert.notEqual(
    assetKey(new Int16Array([1, 2]), { sampleRate: 32_000 }),
    assetKey(new Int16Array([2, 1]), { sampleRate: 32_000 }),
  );

  assert.throws(() => assetKey(pcm, { sampleRate: 32_000.5 }), /sampleRate/);
  assert.throws(() => assetKey(new Int16Array([1, 2, 3]), { sampleRate: 32_000, channels: 2 }), /整除/);
  assert.throws(
    () => assetKey(new Float32Array(4) as unknown as Int16Array, { sampleRate: 32_000 }),
    /Int16Array/,
  );
});

test("chapterKey：段顺序、停顿表内容、表版本任一变化即失效", () => {
  const k1 = segmentKey(BASE_SEGMENT);
  const k2 = segmentKey({ ...BASE_SEGMENT, text: "第二句！" });
  const base = chapterKey([k1, k2]);
  assert.ok(isSha256(base));
  assert.equal(chapterKey([k1, k2]), base);

  assert.notEqual(chapterKey([k2, k1]), base, "段顺序变了就是另一条时间轴");

  const changedTable = { ...PAUSE_TABLE, "，": 181 };
  assert.notEqual(chapterKey([k1, k2], { pauseTable: changedTable }), base);
  assert.notEqual(chapterKey([k1, k2], { pauseTableVersion: "pause-table.v2" }), base);
  assert.notEqual(
    pauseTableFingerprint(changedTable),
    pauseTableFingerprint(PAUSE_TABLE),
    "表内容指纹必须随数值变化",
  );

  assert.ok(PAUSE_TABLE_VERSION.length > 0);
  assert.throws(() => chapterKey(["not-a-hash"]), /sha256/);
});

test("缓存失效边界：只改 trimPolicy 的默认值也换 segmentKey", () => {
  const a = segmentKey({ ...BASE_SEGMENT, trimPolicy: { padMs: 10 } });
  const b = segmentKey({ ...BASE_SEGMENT, trimPolicy: { padMs: 11 } });
  assert.notEqual(a, b);
});
