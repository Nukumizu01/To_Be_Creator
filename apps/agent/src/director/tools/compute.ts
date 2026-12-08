/**
 * Phase 1 compute 工具：
 * tts.synthesize / align.run / shots.plan / spec.resolve / spec.validate /
 * render.storyboard / verify.stills / render.video / verify.video。
 *
 * 中段全部复用旧 LangGraph 节点；render.storyboard / render.video / verify.stills
 * 默认走 @video/render、@video/verify 的真实实现，DirectorPorts 只做显式覆盖与测试注入。
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { summarizeSpec, type VideoSpec } from "@video/spec";
import {
  buildStoryboardManifest,
  contentHash,
  ensureBundle,
  renderShotStill,
  runProject,
  specToProps,
  stillFileName,
  type AssetResolver,
  type Props,
  type ShotProps,
  type StoryboardManifest,
} from "@video/render";
import {
  verifyStills as runVerifyStills,
  type StillGateResult,
  type StillShotMeta,
} from "@video/verify";
import { createAlignNode } from "../../nodes/align.js";
import { createConcatNode } from "../../nodes/concat.js";
import { createResolveNode } from "../../nodes/resolve.js";
import { createShotsNode } from "../../nodes/shots.js";
import { createSplitNode } from "../../nodes/split.js";
import { createSynthNode } from "../../nodes/synth.js";
import { createValidateNode } from "../../nodes/validate.js";
import { ScriptSchema } from "../../schemas.js";
import type { SpecDraft } from "../../spec/draft.js";
import { buildVideoSpec } from "../../spec/draft.js";
import type { GenerationMode } from "../../generation/mode.js";
import { toolError } from "../errors.js";
import type {
  GateResult,
  RenderManifest,
  ToolContext,
  ToolDefinition,
  ToolIssue,
} from "../types.js";
import {
  artifactPrecondition,
  asRecord,
  defineTool,
  framesOfSpec,
  latestOrFail,
  ok,
  runLegacyNode,
  videoProductionSkillPrecondition,
} from "./helpers.js";

const ExpectedRevision = z.number().int().min(1).nullable();

function draftOf(content: unknown): SpecDraft {
  const record = asRecord(content);
  const draft = record["specDraft"];
  if (typeof draft !== "object" || draft === null) {
    throw toolError({
      code: "TOOL_INTERNAL_ERROR",
      message: "artifact 缺少 specDraft",
      path: "artifact.specDraft",
      expected: "SpecDraft",
      actual: typeof draft,
      suggestion: "检查上游工具写入",
      nextActions: ["artifact.get"],
    });
  }
  return draft as SpecDraft;
}

function specOf(content: unknown): VideoSpec {
  const record = asRecord(content);
  if (!Array.isArray(record["chapters"])) {
    throw toolError({
      code: "PRECONDITION_FAILED",
      message: "artifact 不是 timed VideoSpec",
      path: "artifact.chapters",
      expected: "chapters[]",
      actual: typeof record["chapters"],
      suggestion: "先运行 spec.validate",
      nextActions: ["spec.validate"],
    });
  }
  return record as unknown as VideoSpec;
}

function toToolIssue(issue: StillGateResult["errors"][number]): ToolIssue {
  return {
    id: issue.id,
    code: issue.rule,
    severity: issue.severity,
    message: issue.detail,
    path: issue.layerId ? `shots.${issue.shotId}.${issue.layerId}` : `shots.${issue.shotId}`,
    shotId: issue.shotId,
    ...(issue.layerId ? { layerId: issue.layerId } : {}),
    evidenceFrame: issue.evidenceFrame,
    evidencePath: issue.evidencePath,
    confidence: issue.confidence,
    suggestion: issue.suggestion,
  };
}

function toVideoToolIssue(issue: {
  id: string;
  code: string;
  severity: "info" | "warn" | "error";
  message: string;
  shotId?: string;
  suggestion?: string;
}): ToolIssue {
  return {
    id: issue.id,
    code: issue.code,
    severity: issue.severity,
    message: issue.message,
    ...(issue.shotId ? { shotId: issue.shotId } : {}),
    ...(issue.suggestion ? { suggestion: issue.suggestion } : {}),
  };
}

/** critic 产出的 Issue 统一标 stage 并归给 fixer（Phase 4-2）。 */
function attributeGate(gate: GateResult, stage: "still" | "video"): GateResult {
  const tag = (issue: ToolIssue): ToolIssue => ({ ...issue, stage, owner: "fixer" });
  return { ...gate, errors: gate.errors.map(tag), warns: gate.warns.map(tag) };
}

function fromStillGate(gate: StillGateResult): GateResult {  return {
    gateId: gate.gateId,
    stage: gate.stage,
    pass: gate.pass,
    errors: gate.errors.map(toToolIssue),
    warns: gate.warns.map(toToolIssue),
    acceptedWithWarnings: gate.acceptedWithWarnings,
    evidence: { ...gate.evidence },
    metrics: gate.metrics,
    nextActions: gate.nextActions,
  };
}

function shotsMetaOf(spec: VideoSpec): StillShotMeta[] {
  const meta: StillShotMeta[] = [];
  for (const chapter of spec.chapters) {
    for (const shot of chapter.shots) {
      meta.push({
        shotId: shot.id,
        chapterId: chapter.id,
        ...(shot.scene ? { block: shot.scene.archetype } : {}),
        ...(shot.visualClaim ? { visualClaim: shot.visualClaim } : {}),
        ...(shot.textRole ? { textRole: shot.textRole } : {}),
      });
    }
  }
  return meta;
}

function requireStoryboardConfig(ctx: ToolContext) {
  const config = ctx.ports.storyboardRender;
  if (!config || typeof config.assets !== "function" || !config.publicDir) {
    throw toolError({
      code: "PRECONDITION_FAILED",
      message: "render.storyboard 需要 AssetResolver 与 publicDir",
      path: "ports.storyboardRender",
      expected: "DirectorPorts.storyboardRender = { assets, publicDir }",
      actual: config ? "assets 或 publicDir 缺失" : "undefined",
      suggestion: "注入 assetId → { src, file? } 的 AssetResolver 与 Remotion publicDir；否则不要伪造 still",
      nextActions: ["配置 storyboardRender", "切换旧图 fallback"],
    });
  }
  return config;
}

function chapterOf(spec: VideoSpec) {
  const chapter = spec.chapters[0];
  if (!chapter) {
    throw toolError({
      code: "PRECONDITION_FAILED",
      message: "Spec 没有章节，无法生成 storyboard",
      path: "spec.chapters",
      expected: "至少 1 章",
      actual: "0",
      suggestion: "先完成 spec.validate",
      nextActions: ["spec.validate"],
    });
  }
  return chapter;
}

function propsOfSpec(spec: VideoSpec, assets: AssetResolver): Props {
  try {
    return specToProps(spec, chapterOf(spec), { assets });
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String((error as { code: unknown }).code)
        : "TOOL_INTERNAL_ERROR";
    throw toolError({
      code,
      message: `specToProps 失败：${error instanceof Error ? error.message : String(error)}`,
      path: "spec.chapters[0]",
      expected: "Spec 可转成物理 props",
      actual: error instanceof Error ? error.message : String(error),
      suggestion: "检查 scene / assetId / 锚点范围",
      nextActions: ["spec.validate", "artifact.get spec"],
    });
  }
}

function expectedPropsHashOf(ctx: ToolContext, spec: VideoSpec): string | undefined {
  const assets = ctx.ports.storyboardRender?.assets;
  if (!assets) return undefined;
  try {
    return contentHash(propsOfSpec(spec, assets));
  } catch {
    return undefined;
  }
}

function buildStillPath(stillDir: string) {
  return (shot: ShotProps, still: { fraction: number; frame: number }) =>
    join(stillDir, stillFileName(shot.id, still.frame));
}

export function createComputeTools(options: { generation?: GenerationMode } = {}): ToolDefinition[] {
  const generation = options.generation ?? "legacy";
  /** beats 链路下 spec.resolve 读 scenePlan；legacy 仍读 shotPlan。 */
  const proposalKind = generation === "beats" ? "scenePlan" : "shotPlan";
  const tools: ToolDefinition[] = [
    /* ------------------------------------------------------------------ *
     * tts.synthesize
     * ------------------------------------------------------------------ */
    defineTool({
      name: "tts.synthesize",
      category: "compute",
      description: "脚本 → 切句 → TTS → 拼接整轨 wav，产出 audio artifact（旧 split/synth/concat）。",
      inputSchema: z.strictObject({
        expectedRevision: ExpectedRevision,
        scriptRevision: z.number().int().min(1).optional(),
      }),
      outputSchema: z.unknown(),
      preconditions: [
        videoProductionSkillPrecondition(),
        artifactPrecondition("script", "tts 需要 script artifact"),
      ],
      sideEffects: { writes: ["audio"], files: true, external: ["gpt-sovits"] },
      cost: {
        llmCalls: 0,
        llmTokens: 0,
        gpuSeconds: 30,
        ttsSeconds: 120,
        frames: 0,
        wallMs: 300_000,
        reservation: true,
      },
      idempotency: {
        strategy: "content-hash",
        key: (input) => `tts|script:${input.scriptRevision ?? "latest"}|${String(input.expectedRevision)}`,
      },
      permissions: { roles: ["director"] },
      timeout: { softMs: 300_000, hardMs: 600_000 },
      execute: async (input, ctx) => {
        const scriptFound = await latestOrFail(ctx, "script");
        const script = ScriptSchema.parse(scriptFound.content);
        const started = ctx.now();
        const beforeLlm = ctx.run.budget.llmCalls;

        const split = await runLegacyNode(ctx, createSplitNode(ctx.deps) as never, {
          script,
        });
        const synth = await runLegacyNode(ctx, createSynthNode(ctx.deps) as never, split.state);
        const concat = await runLegacyNode(ctx, createConcatNode(ctx.deps) as never, synth.state);

        const draft = concat.state.specDraft;
        if (!draft || !draft.chapter.segments || !draft.chapter.measurement || !draft.wavPath) {
          throw toolError({
            code: "TOOL_INTERNAL_ERROR",
            message: "tts 链路没有产出完整音频账本",
            path: "artifacts.audio",
            expected: "segments + measurement.asset + wavPath",
            actual: JSON.stringify({
              segments: Boolean(draft?.chapter.segments),
              measurement: Boolean(draft?.chapter.measurement),
              wavPath: Boolean(draft?.wavPath),
            }),
            suggestion: "检查 split/synth/concat",
            nextActions: ["tts.synthesize"],
          });
        }

        const durationSamples = draft.chapter.measurement.asset.durationSamples;
        const ttsSeconds = durationSamples / draft.sampleRate;
        const content = {
          specDraft: draft,
          assetId: draft.chapter.measurement.asset.id,
          wavPath: draft.wavPath,
          sampleRate: draft.sampleRate,
          durationSamples,
          segments: draft.chapter.segments,
          voice: draft.voice,
          scriptRevision: scriptFound.ref.revision,
        };
        const ref = await ctx.store.write("audio", content, {
          toolCallId: ctx.toolCallId,
          expectedRevision: input.expectedRevision,
        });
        return ok(`Audio r${ref.revision}：${ttsSeconds.toFixed(1)}s / ${draft.chapter.segments.length} 段`, {
          artifacts: [ref],
          data: {
            audio: {
              assetId: content.assetId,
              wavPath: content.wavPath,
              sampleRate: content.sampleRate,
              durationSamples,
              segments: draft.chapter.segments.length,
            },
          },
          metrics: {
            llmCalls: Math.max(0, ctx.run.budget.llmCalls - beforeLlm),
            ttsSeconds,
            gpuSeconds: ttsSeconds * 0.5,
            wallMs: ctx.now() - started,
          },
          nextActions: [{ tool: "align.run", reason: "章音频已就绪，开始对齐" }],
        });
      },
    }),

    /* ------------------------------------------------------------------ *
     * align.run
     * ------------------------------------------------------------------ */
    defineTool({
      name: "align.run",
      category: "compute",
      description: "整轨音频 + segments → words（旧 align 节点；partial 直接失败）。",
      inputSchema: z.strictObject({
        expectedRevision: ExpectedRevision,
        audioRevision: z.number().int().min(1).optional(),
      }),
      outputSchema: z.unknown(),
      preconditions: [
        videoProductionSkillPrecondition(),
        artifactPrecondition("audio", "align 需要章音频"),
      ],
      sideEffects: { writes: ["words"], external: ["whisperx"] },
      cost: {
        llmCalls: 0,
        llmTokens: 0,
        gpuSeconds: 60,
        ttsSeconds: 0,
        frames: 0,
        wallMs: 300_000,
        reservation: true,
      },
      idempotency: {
        strategy: "content-hash",
        key: (input) => `align|audio:${input.audioRevision ?? "latest"}|${String(input.expectedRevision)}`,
      },
      permissions: { roles: ["director"] },
      timeout: { softMs: 300_000, hardMs: 600_000 },
      execute: async (input, ctx) => {
        const audioFound = await latestOrFail(ctx, "audio");
        const draft = draftOf(audioFound.content);
        const started = ctx.now();

        const align = await runLegacyNode(ctx, createAlignNode(ctx.deps) as never, {
          specDraft: draft,
        });
        const nextDraft = align.state.specDraft;
        const words = nextDraft?.chapter.measurement?.words;
        if (!nextDraft || !words || words.length === 0) {
          throw toolError({
            code: "TOOL_INTERNAL_ERROR",
            message: "align 节点没有产出 words",
            path: "artifacts.words",
            expected: "words[]",
            actual: "空",
            suggestion: "检查 align tool / WhisperX",
            nextActions: ["align.run"],
          });
        }

        const content = {
          specDraft: nextDraft,
          words,
          audioRevision: audioFound.ref.revision,
          sampleRate: nextDraft.sampleRate,
        };
        const ref = await ctx.store.write("words", content, {
          toolCallId: ctx.toolCallId,
          expectedRevision: input.expectedRevision,
        });
        return ok(`Words r${ref.revision}：${words.length} 词`, {
          artifacts: [ref],
          data: { words: words.length, audioRevision: audioFound.ref.revision },
          metrics: { gpuSeconds: 30, wallMs: ctx.now() - started },
          nextActions: [
            generation === "beats"
              ? { tool: "beats.write", reason: "词流已就绪，先拆 beat" }
              : { tool: "shots.plan", reason: "词流已就绪，开始分镜" },
          ],
        });
      },
    }),

    /* ------------------------------------------------------------------ *
     * shots.plan（Phase 1 保留旧 shots 逻辑）
     * ------------------------------------------------------------------ */
    defineTool({
      name: "shots.plan",
      category: "compute",
      description: "words + brief/outline/script → legacy shots（旧 shots 节点，Phase 1 不拆 beats）。",
      inputSchema: z.strictObject({
        expectedRevision: ExpectedRevision,
        wordsRevision: z.number().int().min(1).optional(),
      }),
      outputSchema: z.unknown(),
      preconditions: [
        videoProductionSkillPrecondition(),
        artifactPrecondition("words", "shots.plan 需要 words"),
        artifactPrecondition("brief", "shots.plan 需要 brief"),
        artifactPrecondition("outline", "shots.plan 需要 outline"),
        artifactPrecondition("script", "shots.plan 需要 script"),
      ],
      sideEffects: { writes: ["shotPlan"] },
      cost: { llmCalls: 1, llmTokens: 4_000, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 120_000 },
      idempotency: {
        strategy: "content-hash",
        key: (input) => `shots|words:${input.wordsRevision ?? "latest"}|${String(input.expectedRevision)}`,
      },
      permissions: { roles: ["director"] },
      timeout: { softMs: 120_000, hardMs: 240_000 },
      execute: async (input, ctx) => {
        const [wordsFound, briefFound, outlineFound, scriptFound] = await Promise.all([
          latestOrFail(ctx, "words"),
          latestOrFail(ctx, "brief"),
          latestOrFail(ctx, "outline"),
          latestOrFail(ctx, "script"),
        ]);
        const draft = draftOf(wordsFound.content);
        const started = ctx.now();
        const beforeLlm = ctx.run.budget.llmCalls;

        const shots = await runLegacyNode(ctx, createShotsNode(ctx.deps) as never, {
          specDraft: draft,
          brief: briefFound.content as never,
          outline: outlineFound.content as never,
          script: scriptFound.content as never,
        });
        const nextDraft = shots.state.specDraft;
        if (!nextDraft?.chapter.shots || nextDraft.chapter.shots.length === 0) {
          throw toolError({
            code: "TOOL_INTERNAL_ERROR",
            message: "shots 节点没有产出镜头",
            path: "artifacts.shotPlan",
            expected: "shots[]",
            actual: "空",
            suggestion: "检查 ShotDraftList 输出",
            nextActions: ["shots.plan"],
          });
        }

        const content = {
          specDraft: nextDraft,
          shots: nextDraft.chapter.shots,
          droppedCues: shots.state.droppedCues,
          warnings: shots.state.shotWarnings,
          wordsRevision: wordsFound.ref.revision,
        };
        const ref = await ctx.store.write("shotPlan", content, {
          toolCallId: ctx.toolCallId,
          expectedRevision: input.expectedRevision,
        });
        return ok(`ShotPlan r${ref.revision}：${nextDraft.chapter.shots.length} 镜（legacy shots）`, {
          artifacts: [ref],
          data: { shots: nextDraft.chapter.shots.length, droppedCues: shots.state.droppedCues },
          metrics: {
            llmCalls: Math.max(1, ctx.run.budget.llmCalls - beforeLlm),
            wallMs: ctx.now() - started,
          },
          warnings: shots.state.shotWarnings,
          nextActions: [{ tool: "spec.resolve", reason: "锚点 → 帧" }],
        });
      },
    }),

    /* ------------------------------------------------------------------ *
     * spec.resolve
     * ------------------------------------------------------------------ */
    defineTool({
      name: "spec.resolve",
      category: "compute",
      description: "shotPlan/scenePlan 锚点 → 帧号投影，产出 specProposal（旧 resolve 节点）。",
      inputSchema: z.strictObject({
        expectedRevision: ExpectedRevision,
        shotPlanRevision: z.number().int().min(1).optional(),
      }),
      outputSchema: z.unknown(),
      preconditions: [
        videoProductionSkillPrecondition(),
        artifactPrecondition(proposalKind, `spec.resolve 需要 ${proposalKind}`),
        artifactPrecondition("words", "spec.resolve 需要 words"),
      ],
      sideEffects: { writes: ["specProposal"] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 10_000 },
      idempotency: {
        strategy: "content-hash",
        key: (input) =>
          `resolve|${input.shotPlanRevision ?? "latest"}|${String(input.expectedRevision)}`,
      },
      permissions: { roles: ["director"] },
      timeout: { softMs: 10_000, hardMs: 20_000 },
      execute: async (input, ctx) => {
        const proposalFound = await latestOrFail(ctx, proposalKind);
        const draft = draftOf(proposalFound.content);
        const started = ctx.now();
        const resolved = await runLegacyNode(ctx, createResolveNode(ctx.deps) as never, {
          specDraft: draft,
        });
        const nextDraft = resolved.state.specDraft;
        if (!nextDraft?.chapter.shots?.length) {
          throw toolError({
            code: "TOOL_INTERNAL_ERROR",
            message: "resolve 节点没有产出帧号",
            path: "artifacts.specProposal",
            expected: "shots[].startFrame",
            actual: "空",
            suggestion: "检查 resolveChapterShots",
            nextActions: ["spec.resolve"],
          });
        }
        const ref = await ctx.store.write(
          "specProposal",
          { specDraft: nextDraft, shots: nextDraft.chapter.shots },
          { toolCallId: ctx.toolCallId, expectedRevision: input.expectedRevision },
        );
        return ok(`Spec 提案 r${ref.revision}：${nextDraft.chapter.shots.length} 镜已投影`, {
          artifacts: [ref],
          data: { shots: nextDraft.chapter.shots.length },
          metrics: { wallMs: ctx.now() - started },
          nextActions: [{ tool: "spec.validate", reason: "组装并校验 timed Spec" }],
        });
      },
    }),

    /* ------------------------------------------------------------------ *
     * spec.validate
     * ------------------------------------------------------------------ */
    defineTool({
      name: "spec.validate",
      category: "compute",
      description: "specProposal → buildVideoSpec + parseSpec，产出唯一 timed spec artifact。",
      inputSchema: z.strictObject({
        expectedRevision: ExpectedRevision,
        specProposalRevision: z.number().int().min(1).optional(),
      }),
      outputSchema: z.unknown(),
      preconditions: [
        videoProductionSkillPrecondition(),
        artifactPrecondition("specProposal", "spec.validate 需要 spec.resolve 的产物"),
      ],
      sideEffects: { writes: ["spec"] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 10_000 },
      idempotency: {
        strategy: "content-hash",
        key: (input) =>
          `validate|${input.specProposalRevision ?? "latest"}|${String(input.expectedRevision)}`,
      },
      permissions: { roles: ["director"] },
      timeout: { softMs: 10_000, hardMs: 20_000 },
      execute: async (input, ctx) => {
        const proposalFound = await latestOrFail(ctx, "specProposal");
        const draft = draftOf(proposalFound.content);
        const started = ctx.now();
        const validated = await runLegacyNode(ctx, createValidateNode(ctx.deps) as never, {
          specDraft: draft,
        });
        let spec = ctx.deps.validatedSpecs.get(draft.id);
        if (!spec) {
          spec = buildVideoSpec(validated.state.specDraft ?? draft);
        }
        const summary = summarizeSpec(spec);
        const ref = await ctx.store.write("spec", spec, {
          toolCallId: ctx.toolCallId,
          expectedRevision: input.expectedRevision,
        });
        return ok(`Spec r${ref.revision}：${summary.shots} 镜 / ${summary.totalFrames} 帧`, {
          artifacts: [ref],
          data: { specId: spec.id, revision: spec.revision, summary },
          metrics: { wallMs: ctx.now() - started },
          nextActions: [{ tool: "render.storyboard", reason: "先出便宜静帧" }],
        });
      },
    }),

    /* ------------------------------------------------------------------ *
     * render.storyboard
     * ------------------------------------------------------------------ */
    defineTool({
      name: "render.storyboard",
      category: "compute",
      description: "已验证 Spec → specToProps → bundle → storyboard@1 manifest → 每镜 3 张 still；无 AssetResolver/publicDir 明确失败。",
      inputSchema: z.strictObject({
        expectedRevision: ExpectedRevision,
        specRevision: z.number().int().min(1).optional(),
      }),
      outputSchema: z.unknown(),
      preconditions: [
        videoProductionSkillPrecondition(),
        artifactPrecondition("spec", "render.storyboard 需要 validated spec"),
      ],
      sideEffects: { writes: ["storyboard"], files: true, external: ["remotion"] },
      cost: {
        llmCalls: 0,
        llmTokens: 0,
        gpuSeconds: 20,
        ttsSeconds: 0,
        frames: 300,
        wallMs: 120_000,
        reservation: true,
      },
      idempotency: {
        strategy: "content-hash",
        key: (input) =>
          `storyboard|${input.specRevision ?? "latest"}|${String(input.expectedRevision)}`,
      },
      permissions: { roles: ["director"] },
      // 21 镜 × 3 still 在 1080×1920 实机上约 7 分钟（冷 bundle 另计）；
      // 文档默认 120s/300s 会先超时、但渲染不会中止，反而留下半完成产物。
      timeout: { softMs: 900_000, hardMs: 1_200_000 },
      execute: async (input, ctx) => {
        const specFound = await latestOrFail(ctx, "spec");
        const spec = specOf(specFound.content);
        const started = ctx.now();
        let manifest: StoryboardManifest;

        if (ctx.ports.renderStoryboard) {
          manifest = await ctx.ports.renderStoryboard({ spec, ctx });
        } else {
          const config = requireStoryboardConfig(ctx);
          const props = propsOfSpec(spec, config.assets);
          const cacheDir = config.cacheDir ?? join(ctx.store.root, "render-cache");
          const bundle = config.bundle ?? ensureBundle;
          const bundleResult = await bundle({
            ...(config.root ? { root: config.root } : {}),
            cacheDir,
            publicDir: config.publicDir,
            ...(config.log ? { log: config.log } : {}),
          });
          const stillDir =
            config.stillDir ??
            join(ctx.store.root, "storyboard", `${spec.id}-r${specFound.ref.revision}`);
          manifest = buildStoryboardManifest(props, {
            chapterId: chapterOf(spec).id,
            stillPath: buildStillPath(stillDir),
          });
          const renderStill = config.renderStill ?? renderShotStill;
          for (const shot of props.shots) {
            const entry = manifest.shots.find((item) => item.shotId === shot.id);
            if (!entry) continue;
            for (const still of entry.stills) {
              await renderStill({
                serveUrl: bundleResult.serveUrl,
                publicDir: config.publicDir,
                props,
                shot,
                frame: still.frame,
                output: still.file,
              });
            }
          }
        }

        const ref = await ctx.store.write("storyboard", manifest, {
          toolCallId: ctx.toolCallId,
          expectedRevision: input.expectedRevision,
        });
        const stills = manifest.shots.reduce((sum, shot) => sum + shot.stills.length, 0);
        return ok(
          `Storyboard r${ref.revision}：${manifest.shots.length} 镜 / ${stills} still / pass=${String(manifest.pass)}`,
          {
            artifacts: [ref],
            data: {
              shots: manifest.shots.length,
              stills,
              propsHash: manifest.propsHash,
              pass: manifest.pass,
              acceptedWithWarnings: manifest.acceptedWithWarnings,
            },
            metrics: {
              frames: stills,
              gpuSeconds: 10,
              wallMs: ctx.now() - started,
            },
            acceptedWithWarnings: manifest.pass && manifest.acceptedWithWarnings.length > 0,
            warnings: manifest.acceptedWithWarnings,
            nextActions: manifest.pass
              ? [{ tool: "verify.stills", reason: "静帧门：先机检再看成片" }]
              : [{ tool: "repair", reason: "storyboard 含 scene error，先修再跑静帧门" }],
          },
        );
      },
    }),

    /* ------------------------------------------------------------------ *
     * verify.stills
     * ------------------------------------------------------------------ */
    defineTool({
      name: "verify.stills",
      category: "compute",
      description: "调用 @video/verify 的 verifyStills（manifest 硬门 + 5 条 still 规则）；error 阻断 render.video。",
      inputSchema: z.strictObject({
        expectedRevision: ExpectedRevision,
        storyboardRevision: z.number().int().min(1).optional(),
      }),
      outputSchema: z.unknown(),
      preconditions: [
        videoProductionSkillPrecondition(),
        artifactPrecondition("storyboard", "verify.stills 需要 storyboard manifest"),
        artifactPrecondition("spec", "verify.stills 需要 validated spec"),
      ],
      sideEffects: { writes: ["verifyStills"] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 5, ttsSeconds: 0, frames: 0, wallMs: 120_000 },
      idempotency: {
        strategy: "content-hash",
        key: (input) =>
          `verifyStills|${input.storyboardRevision ?? "latest"}|${String(input.expectedRevision)}`,
      },
      permissions: { roles: ["director"] },
      timeout: { softMs: 120_000, hardMs: 180_000 },
      execute: async (input, ctx) => {
        const [manifestFound, specFound] = await Promise.all([
          latestOrFail(ctx, "storyboard"),
          latestOrFail(ctx, "spec"),
        ]);
        const manifest = manifestFound.content as StoryboardManifest;
        const spec = specOf(specFound.content);
        const expectedPropsHash = expectedPropsHashOf(ctx, spec);
        const shots = shotsMetaOf(spec);
        const started = ctx.now();

        let gate = ctx.ports.verifyStills
          ? await ctx.ports.verifyStills({
              spec,
              manifest,
              ...(expectedPropsHash ? { expectedPropsHash } : {}),
              shots,
              ctx,
            })
          : fromStillGate(
              runVerifyStills({
                spec,
                manifest,
                ...(expectedPropsHash ? { expectedPropsHash } : {}),
                shots,
                ...(ctx.ports.storyboardRender
                  ? { options: { fileExists: (file: string) => existsSync(file) } }
                  : {}),
              }),
            );

        gate = attributeGate(gate, "still");
        const content = { ...gate, storyboardRevision: manifestFound.ref.revision };
        const ref = await ctx.store.write("verifyStills", content, {
          toolCallId: ctx.toolCallId,
          expectedRevision: input.expectedRevision,
        });
        ctx.run.issues = [...ctx.run.issues, ...gate.errors, ...gate.warns];

        return ok(
          `Still Gate ${gate.pass ? "PASS" : "FAIL"}：${gate.errors.length} error / ${gate.warns.length} warn`,
          {
            artifacts: [ref],
            data: { gate },
            issues: [...gate.errors, ...gate.warns],
            metrics: { gpuSeconds: 2, wallMs: ctx.now() - started },
            acceptedWithWarnings: gate.acceptedWithWarnings,
            warnings: gate.warns.map((warn) => warn.message),
            nextActions: gate.nextActions,
          },
        );
      },
    }),

    /* ------------------------------------------------------------------ *
     * render.video（硬门：verify.stills pass）
     * ------------------------------------------------------------------ */
    defineTool({
      name: "render.video",
      category: "compute",
      description: "通过静帧门后渲染成片；未过 verify.stills 直接 STILL_GATE_REQUIRED。",
      inputSchema: z.strictObject({
        expectedRevision: ExpectedRevision,
        specRevision: z.number().int().min(1).optional(),
        scale: z.number().min(0.25).max(1).default(1),
      }),
      outputSchema: z.unknown(),
      preconditions: [
        videoProductionSkillPrecondition(),
        artifactPrecondition("spec", "render.video 需要 validated spec"),
        {
          id: "gate:verify.stills",
          description: "render.video 前 verify.stills 必须通过",
          check: async (_input, ctx) => {
            const still = await ctx.store.latest("verifyStills");
            if (!still) {
              throw toolError({
                code: "STILL_GATE_REQUIRED",
                message: "render.video 前必须先通过 verify.stills",
                path: "artifacts.verifyStills",
                expected: "verify.stills pass",
                actual: "未运行静帧门",
                suggestion: "先 render.storyboard → verify.stills",
                nextActions: ["render.storyboard", "verify.stills"],
              });
            }
            const record = asRecord(still.content);
            if (record["pass"] !== true) {
              throw toolError({
                code: "STILL_GATE_FAILED",
                message: "静帧门未通过，禁止渲染成片",
                path: "artifacts.verifyStills",
                expected: "pass=true",
                actual: `pass=${String(record["pass"])}`,
                suggestion: "按 still Issue 修复后再渲染",
                nextActions: ["report.get stills", "fix storyboard", "verify.stills"],
              });
            }
          },
        },
      ],
      sideEffects: { writes: ["render"], files: true, external: ["remotion"] },
      cost: {
        llmCalls: 0,
        llmTokens: 0,
        gpuSeconds: 120,
        ttsSeconds: 0,
        frames: 2_000,
        wallMs: 600_000,
        reservation: true,
      },
      idempotency: {
        strategy: "content-hash",
        key: (input) =>
          `render|${input.specRevision ?? "latest"}|${input.scale}|${String(input.expectedRevision)}`,
      },
      permissions: { roles: ["director"] },
      // 60s / 1800 帧 / 21 镜在 4060 Laptop 上需要留足冷启动与逐镜余量。
      timeout: { softMs: 900_000, hardMs: 1_800_000 },
      execute: async (input, ctx) => {
        const specFound = await latestOrFail(ctx, "spec");
        const spec = specOf(specFound.content);
        const started = ctx.now();
        let manifest: RenderManifest;
        if (ctx.ports.renderVideo) {
          manifest = await ctx.ports.renderVideo({ spec, scale: input.scale, ctx });
        } else if (ctx.ports.videoRender) {
          const config = ctx.ports.videoRender;
          if (typeof config.assets !== "function" || !config.publicDir) {
            throw toolError({
              code: "PRECONDITION_FAILED",
              message: "render.video 需要 AssetResolver 与 publicDir",
              path: "ports.videoRender",
              expected: "DirectorPorts.videoRender = { assets, publicDir }",
              actual: "assets 或 publicDir 缺失",
              suggestion: "注入 runProject 依赖，或使用现有 render worker port",
              nextActions: ["配置 videoRender", "切换旧图 fallback"],
            });
          }
          const props = propsOfSpec(spec, config.assets);
          const run = config.runProject ?? runProject;
          const result = await run({
            name: spec.id,
            chapters: [props],
            outDir:
              config.outDir ?? join(ctx.store.root, "render", `${spec.id}-r${specFound.ref.revision}`),
            cacheDir: config.cacheDir ?? join(ctx.store.root, "render-cache"),
            publicDir: config.publicDir,
            ...(config.root ? { root: config.root } : {}),
            ...(config.log ? { log: config.log } : {}),
          });
          manifest = {
            specId: spec.id,
            specRevision: spec.revision,
            specHash: specFound.ref.hash,
            scale: input.scale,
            status: "done",
            mp4: result.finalFile,
            frames: props.durationInFrames,
            propsHash: contentHash(props),
            createdAt: new Date(ctx.now()).toISOString(),
          };
        } else {
          const enqueued = await ctx.deps.tools.render.enqueue({
            spec,
            scale: input.scale,
            threadId: ctx.run.runId,
          });
          manifest = {
            specId: spec.id,
            specRevision: spec.revision,
            specHash: specFound.ref.hash,
            scale: input.scale,
            status: "queued",
            jobId: enqueued.jobId,
            frames: framesOfSpec(spec),
            createdAt: new Date(ctx.now()).toISOString(),
          };
        }
        const ref = await ctx.store.write("render", manifest, {
          toolCallId: ctx.toolCallId,
          expectedRevision: input.expectedRevision,
        });
        const frames = manifest.frames ?? framesOfSpec(spec);
        return ok(
          manifest.mp4
            ? `Render r${ref.revision}：${frames} 帧，mp4=${manifest.mp4}`
            : `Render r${ref.revision}：已入队 job=${manifest.jobId ?? "?"}`,
          {
            artifacts: [ref],
            data: { manifest },
            metrics: { frames, gpuSeconds: 60, wallMs: ctx.now() - started },
            nextActions: [{ tool: "verify.video", reason: "成片评审" }],
          },
        );
      },
    }),

    /* ------------------------------------------------------------------ *
     * verify.video
     * ------------------------------------------------------------------ */
    defineTool({
      name: "verify.video",
      category: "compute",
      description: "章成片 → VerifyReport(stage=video)；默认复用 @video/verify 机检 tool。",
      inputSchema: z.strictObject({
        expectedRevision: ExpectedRevision,
        renderRevision: z.number().int().min(1).optional(),
      }),
      outputSchema: z.unknown(),
      preconditions: [
        videoProductionSkillPrecondition(),
        artifactPrecondition("spec", "verify.video 需要 validated spec"),
        artifactPrecondition("render", "verify.video 需要 render manifest"),
      ],
      sideEffects: { writes: ["verifyVideo"], external: ["ffmpeg"] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 30, ttsSeconds: 0, frames: 0, wallMs: 300_000 },
      idempotency: {
        strategy: "content-hash",
        key: (input) => `verifyVideo|${input.renderRevision ?? "latest"}|${String(input.expectedRevision)}`,
      },
      permissions: { roles: ["director"] },
      timeout: { softMs: 300_000, hardMs: 600_000 },
      execute: async (input, ctx) => {
        const [renderFound, specFound] = await Promise.all([
          latestOrFail(ctx, "render"),
          latestOrFail(ctx, "spec"),
        ]);
        const manifest = renderFound.content as RenderManifest;
        const spec = specOf(specFound.content);
        if (!manifest.mp4) {
          throw toolError({
            code: "PRECONDITION_FAILED",
            message: "render.video 尚未产出 mp4（可能仍在队列中）",
            path: "artifacts.render.mp4",
            expected: "render manifest 带 mp4",
            actual: manifest.status,
            suggestion: "等待 worker 回调或注入同步 render 端口",
            nextActions: ["project.get_state", "render.video"],
          });
        }
        const started = ctx.now();
        let gate: GateResult;
        if (ctx.ports.verifyVideo) {
          gate = await ctx.ports.verifyVideo({ spec, manifest, ctx });
        } else {
          const result = await ctx.deps.tools.verify.run({ spec, mp4: manifest.mp4 });
          const issues = result.issues.map((issue) =>
            toVideoToolIssue({
              id: issue.id,
              code: issue.code,
              severity: issue.severity,
              message: issue.message,
              ...(issue.shotId ? { shotId: issue.shotId } : {}),
            }),
          );
          const errors = issues.filter((issue) => issue.severity === "error");
          const warns = issues.filter((issue) => issue.severity !== "error");
          gate = {
            gateId: "verify.video",
            stage: "video",
            pass: result.ok && errors.length === 0,
            errors,
            warns,
            acceptedWithWarnings: result.ok && warns.length > 0,
            evidence: { mp4: manifest.mp4, score: result.score, issues: issues.length },
            nextActions:
              result.ok && errors.length === 0
                ? [{ tool: "finish", reason: "终验通过，可完成" }]
                : [{ tool: "repair", reason: "按视频 Issue 修复" }],
          };
        }
        gate = attributeGate(gate, "video");
        const ref = await ctx.store.write(
          "verifyVideo",
          { ...gate, renderRevision: renderFound.ref.revision, mp4: manifest.mp4 },
          { toolCallId: ctx.toolCallId, expectedRevision: input.expectedRevision },
        );
        ctx.run.issues = [...ctx.run.issues, ...gate.errors, ...gate.warns];
        return ok(
          `Video Gate ${gate.pass ? "PASS" : "FAIL"}：${gate.errors.length} error / ${gate.warns.length} warn`,
          {
            artifacts: [ref],
            data: { gate },
            issues: [...gate.errors, ...gate.warns],
            metrics: { gpuSeconds: 15, wallMs: ctx.now() - started },
            acceptedWithWarnings: gate.acceptedWithWarnings,
            warnings: gate.warns.map((warn) => warn.message),
            nextActions: gate.nextActions,
          },
        );
      },
    }),
  ];

  return generation === "beats" ? tools.filter((tool) => tool.name !== "shots.plan") : tools;
}

export function storyboardStats(manifest: StoryboardManifest): {
  shots: number;
  stills: number;
} {
  return {
    shots: manifest.shots.length,
    stills: manifest.shots.reduce((sum, shot) => sum + shot.stills.length, 0),
  };
}
