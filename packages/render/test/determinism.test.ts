import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { contentHash } from "../src/canonical";
import { buildM1Props } from "../src/kit/examples";
import { buildStoryboardManifest } from "../src/pipeline/storyboard";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function listSource(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listSource(full);
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

test("确定性：同输入两次 buildM1Props / propsHash 完全一致", () => {
  const a = buildM1Props();
  const b = buildM1Props();
  assert.deepEqual(a, b);
  assert.equal(contentHash(a), contentHash(b));
});

test("确定性：storyboard manifest 同输入同输出", () => {
  const props = buildM1Props();
  const a = buildStoryboardManifest(props);
  const b = buildStoryboardManifest(props);
  assert.deepEqual(a, b);
  assert.equal(a.pass, true);
  assert.equal(a.shots.length, 6);
  for (const shot of a.shots) assert.equal(shot.stills.length, 3);
  assert.ok(a.shots.every((shot) => (shot.anchorPct ?? 0) >= 6));
});

test("确定性：渲染/适配代码不读 Date.now / Math.random / new Date", () => {
  const files = [
    ...listSource(path.join(root, "src", "kit")),
    ...listSource(path.join(root, "src", "adapters")),
    path.join(root, "cli", "kit.ts"),
    path.join(root, "src", "pipeline", "storyboard.ts"),
  ];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    assert.ok(!/Math\.random\s*\(/.test(source), `${file} 使用 Math.random`);
    assert.ok(!/Date\.now\s*\(/.test(source), `${file} 使用 Date.now`);
    assert.ok(!/new Date\s*\(/.test(source), `${file} 使用 new Date`);
  }
});
