/**
 * M1 E2E 共享装配：真实 render ports + artifact/Gate 收口。
 *
 * 同时给 `m1-e2e.ts`（脚本化）与 `m1-e2e-llm.ts`（真实 LLM 自主）复用：
 * - createRenderPorts：storyboard / video 都走真实 Remotion；
 * - collectRenderExecution：读 artifact、校验 storyboard/still gate、落最终输出。
 *
 * 本模块不创建 Director runtime，也不决定 planner；planner 由调用方注入。
 */

import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  renderShotStill,
  runProject,
  type AssetResolver,
  type RunResult,
  type StoryboardManifest,
} from "@video/render";
import type {
  DirectorPorts,
  DirectorRunResult,
  DirectorRuntime,
} from "../src/index.js";

export interface RenderDirs {
  outDir: string;
  storeDir: string;
  publicDir: string;
  storyboardDir: string;
  stillsDir: string;
  cacheDir: string;
  renderDir: string;
}

export interface RenderTiming {
  storyboardStillWallMs: number;
  renderVideoWallMs: number;
  runResults: RunResult[];
}

export interface StillGateContent {
  pass?: boolean;
  errors?: unknown[];
  warns?: unknown[];
  acceptedWithWarnings?: boolean;
  metrics?: unknown;
  evidence?: unknown;
}

export interface RenderExecution {
  manifest: StoryboardManifest;
  stillGate: StillGateContent;
  renderManifest: { mp4?: string; frames?: number; status?: string };
  manifestPath: string;
  verifyStillsPath: string;
  tracePath: string;
  finalPath: string;
  blockDistribution: Record<string, number>;
  anchorPassCount: number;
  anchorPassRate: number;
  anchorMinPct: number | null;
  stillCount: number;
  renderedShots: number | null;
  cachedShots: number | null;
}

export function ensureRenderDirs(dirs: RenderDirs): void {
  for (const dir of Object.values(dirs)) {
    mkdirSync(dir, { recursive: true });
  }
}

export function createRenderPorts(input: {
  assets: AssetResolver;
  dirs: RenderDirs;
  logPrefix?: string;
}): { ports: DirectorPorts; timing: RenderTiming } {
  const { assets, dirs } = input;
  const prefix = input.logPrefix ?? "";
  const timing: RenderTiming = {
    storyboardStillWallMs: 0,
    renderVideoWallMs: 0,
    runResults: [],
  };

  const ports: DirectorPorts = {
    storyboardRender: {
      assets,
      publicDir: dirs.publicDir,
      stillDir: dirs.stillsDir,
      cacheDir: dirs.cacheDir,
      log: (message) => console.log(`${prefix}[storyboard] ${message}`),
      renderStill: async (stillInput) => {
        const started = Date.now();
        const output = await renderShotStill(stillInput);
        timing.storyboardStillWallMs += Date.now() - started;
        return output;
      },
    },
    videoRender: {
      assets,
      publicDir: dirs.publicDir,
      outDir: dirs.renderDir,
      cacheDir: dirs.cacheDir,
      log: (message) => console.log(`${prefix}[video] ${message}`),
      runProject: async (runOptions): Promise<RunResult> => {
        const started = Date.now();
        const result = await runProject(runOptions);
        timing.renderVideoWallMs += Date.now() - started;
        timing.runResults.push(result);
        return result;
      },
    },
  };

  return { ports, timing };
}

export async function collectRenderExecution(input: {
  runtime: DirectorRuntime;
  result: DirectorRunResult;
  dirs: RenderDirs;
  timing: RenderTiming;
}): Promise<RenderExecution> {
  const { runtime, result, dirs, timing } = input;

  const storyboardFound = await runtime.store.latest("storyboard");
  const stillsFound = await runtime.store.latest("verifyStills");
  const renderFound = await runtime.store.latest("render");

  const manifest = storyboardFound?.content as StoryboardManifest | undefined;
  const stillGate = stillsFound?.content as StillGateContent | undefined;
  const renderManifest = renderFound?.content as
    | { mp4?: string; frames?: number; status?: string }
    | undefined;

  if (!manifest) {
    throw new Error("render.storyboard 没有产出 storyboard artifact（不伪造 still）");
  }
  if (manifest.pass !== true) {
    throw new Error(
      `storyboard manifest pass=false：${manifest.shots
        .filter((shot) => !shot.pass)
        .map((shot) => `${shot.shotId}: ${shot.errors.map((error) => error.code).join(",")}`)
        .join(" | ")}`,
    );
  }
  if (!stillGate) {
    throw new Error("verify.stills 没有产出 GateResult");
  }
  if (stillGate.pass !== true) {
    throw new Error(
      `verify.stills FAIL：${(stillGate.errors ?? [])
        .map((issue) =>
          typeof issue === "object" && issue && "message" in issue
            ? String(issue.message)
            : String(issue),
        )
        .join(" | ")}`,
    );
  }
  if (!renderManifest?.mp4 || !existsSync(renderManifest.mp4)) {
    throw new Error("render.video 没有产出可读 mp4");
  }

  const manifestPath = join(dirs.storyboardDir, "manifest.json");
  const verifyStillsPath = join(dirs.outDir, "verify-stills.json");
  const tracePath = join(dirs.outDir, "trace.json");
  const finalPath = join(dirs.outDir, "final.mp4");

  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  writeFileSync(verifyStillsPath, `${JSON.stringify(stillGate, null, 2)}\n`, "utf8");
  writeFileSync(
    tracePath,
    `${JSON.stringify({ runId: result.runId, status: result.status, trace: result.trace }, null, 2)}\n`,
    "utf8",
  );
  copyFileSync(renderManifest.mp4, finalPath);

  const blockDistribution: Record<string, number> = {};
  let anchorPassCount = 0;
  for (const shot of manifest.shots) {
    blockDistribution[shot.block] = (blockDistribution[shot.block] ?? 0) + 1;
    if (shot.anchorPct !== null) anchorPassCount += 1;
  }
  const anchorPcts = manifest.shots
    .map((shot) => shot.anchorPct)
    .filter((value): value is number => typeof value === "number");
  const finishedRun = timing.runResults.at(-1);

  return {
    manifest,
    stillGate,
    renderManifest,
    manifestPath,
    verifyStillsPath,
    tracePath,
    finalPath,
    blockDistribution,
    anchorPassCount,
    anchorPassRate: manifest.shots.length === 0 ? 0 : anchorPassCount / manifest.shots.length,
    anchorMinPct: anchorPcts.length > 0 ? Math.min(...anchorPcts) : null,
    stillCount: manifest.shots.reduce((sum, shot) => sum + shot.stills.length, 0),
    renderedShots: finishedRun
      ? finishedRun.chapters.reduce((sum, chapter) => sum + chapter.rendered, 0)
      : null,
    cachedShots: finishedRun
      ? finishedRun.chapters.reduce((sum, chapter) => sum + chapter.fromCache, 0)
      : null,
  };
}

/** 把 artifact store 里每类最新 revision 落成 `artifacts/<kind>.json` + index。 */
export async function writeArtifactDumps(
  runtime: DirectorRuntime,
  outDir: string,
): Promise<string> {
  const artifactsDir = join(outDir, "artifacts");
  mkdirSync(artifactsDir, { recursive: true });
  const refs = await runtime.store.list();
  const index: unknown[] = [];

  for (const ref of refs) {
    if (ref.kind === "trace") continue;
    const found = await runtime.store.get(ref.kind, ref.revision);
    if (!found) continue;
    writeFileSync(
      join(artifactsDir, `${ref.kind}.json`),
      `${JSON.stringify({ ref: found.ref, content: found.content }, null, 2)}\n`,
      "utf8",
    );
    index.push(found.ref);
  }

  writeFileSync(
    join(artifactsDir, "index.json"),
    `${JSON.stringify({ artifacts: index }, null, 2)}\n`,
    "utf8",
  );
  return artifactsDir;
}
