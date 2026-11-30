/**
 * 回归：eval 不再依赖 `packages/render/public`。
 *
 * 做法：把 render 的默认 publicDir 临时改名（try/finally + exit 兜底恢复），
 * 跑一条 4/6 帧的小探针；能过就说明 bundle 与渲染都只读 eval 自己的 publicDir。
 *
 * 这条测试会真的打包一次 Remotion bundle（~20-40s），是 eval 测试里最慢的一条。
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, renameSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadGoldenSet } from "../src/cases.js";
import { runRenderProbe } from "../src/graders/render.js";
import { produceStub } from "../src/producer/stub.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const evalRoot = path.resolve(here, "..");
const renderRoot = path.resolve(evalRoot, "..", "packages", "render");
const renderPublic = path.join(renderRoot, "public");

test("rename packages/render/public 后，eval 探针仍能渲染（eval 自带 publicDir）", { timeout: 10 * 60_000 }, async () => {
  const golden = loadGoldenSet();
  const artifact = produceStub(golden.byId.get("tech-01")!);

  const backup = path.join(renderRoot, `.public-eval-regression-${process.pid}`);
  if (existsSync(backup)) {
    throw new Error(`上一轮测试残留了备份目录：${backup}（请手动恢复后再跑）`);
  }

  let moved = false;
  if (existsSync(renderPublic)) {
    renameSync(renderPublic, backup);
    moved = true;
  }
  // 进程异常退出也尽量恢复，避免把别人的目录弄丢
  if (moved) {
    process.once("exit", () => {
      if (existsSync(backup) && !existsSync(renderPublic)) renameSync(backup, renderPublic);
    });
  }

  const outDir = mkdtempSync(path.join(os.tmpdir(), "eval-nopublic-"));
  try {
    const probe = await runRenderProbe(artifact.spec, "tech-01", outDir, {
      previewFrames: 4,
      renderFrames: 6,
      scale: 0.5,
      log: () => undefined,
    });

    assert.equal(probe.renderError, null, probe.renderError ?? "");
    assert.equal(probe.consistency.ratio, 1, "同 spec 一致性必须 100%");
    assert.ok(probe.renderMs > 0 && probe.previewMs > 0);
    assert.ok(existsSync(path.join(outDir, "public", "assets")), "eval 必须用自己的 publicDir");
  } finally {
    if (moved && existsSync(backup) && !existsSync(renderPublic)) {
      renameSync(backup, renderPublic);
    }
  }
});
