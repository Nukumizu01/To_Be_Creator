import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildM1Props } from "../src/kit/examples";
import {
  reuseShotCache,
  shotCacheKey,
  shotCacheName,
  shotCachePath,
  storeShotCache,
} from "../src/pipeline/render";

test("shot cache key：同镜稳定，改 scene / theme 会失效", () => {
  const props = buildM1Props();
  const shot = props.shots[0]!;
  const key = shotCacheKey(props, shot);
  assert.equal(shotCacheKey(props, shot), key);

  const changedShot = { ...shot, title: `${shot.title}（改）` };
  assert.notEqual(shotCacheKey(props, changedShot), key);

  const changedTheme = { ...props, theme: { ...props.theme, palette: ["#000000", "#FFFFFF", "#FF0000"] } };
  assert.notEqual(shotCacheKey(changedTheme, shot), key);
});

test("shot cache：写入共享缓存后可被另一个 job 复用", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vv-shot-cache-"));
  try {
    const cacheDir = path.join(dir, "cache");
    const shotId = "sh01";
    const key = shotCacheKey(buildM1Props(), buildM1Props().shots[0]!);
    const rendered = path.join(dir, "job-a", "shots", shotCacheName(shotId, key));
    mkdirSync(path.dirname(rendered), { recursive: true });
    writeFileSync(rendered, "mp4-bytes");

    storeShotCache(cacheDir, rendered, shotId, key);
    assert.equal(readFileSync(shotCachePath(cacheDir, shotId, key), "utf8"), "mp4-bytes");

    const output = path.join(dir, "job-b", "shots", shotCacheName(shotId, key));
    assert.equal(reuseShotCache(cacheDir, output, shotId, key), true);
    assert.equal(readFileSync(output, "utf8"), "mp4-bytes");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shot cache：未命中 / 未配置目录返回 false", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vv-shot-cache-"));
  try {
    assert.equal(reuseShotCache(undefined, path.join(dir, "a.mp4"), "sh01", "k"), false);
    assert.equal(reuseShotCache(path.join(dir, "empty"), path.join(dir, "b.mp4"), "sh01", "k"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
