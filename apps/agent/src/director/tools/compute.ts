/**
 * Phase 1 compute 工具：
 * tts.synthesize / align.run / shots.plan / spec.resolve / spec.validate /
 * render.storyboard / verify.stills / render.video / verify.video。
 *
 * 中段全部复用旧 LangGraph 节点；render/verify 通过 DirectorPorts 可注入，
 * 默认实现只做真实可做的部分（align/verify 用现有 tool，render 入队）。
 */

import { z } from "zod";
import { summarizeSpec, type Shot, type VideoSpec } from "@video/spec";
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
import { toolError } from "../errors.js";
import type {
  ArtifactRef,
  GateResult,
  RenderManifest,
  StoryboardManifest,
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
  shotsOfSpec,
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

function toToolIssue(issue: {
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

function defaultStoryboardGate(
  spec: VideoSpec,
  manifest: StoryboardManifest,
): GateResult {
  const errors: ToolIssue[] = [];
  const warns: ToolIssue[] = [];
  const shots = new Map<string, Shot>();
  for (const chapter of spec.chapters) {
    for (const shot of chapter.shots) shots.set(shot.id, shot);
  }

  const manifestShots = new Map(manifest.shots.map((shot) => [shot.shotId, shot]));
  for (const [shotId, shot] of shots) {
    const entry = manifestShots.get(shotId);
    if (!entry) {
      errors.push({
        code: "STILL_MISSING",
        severity: "error",
        message: `${shotId} 没有 storyboard 记录`,
        shotId,
      });
      continue;
    }
    if (entry.stills.length < 3) {
      errors.push({
        code: "STILL_COUNT",
        severity: "error",
        message: `${shotId} 只有 ${entry.stills.length} 张 still，要求每镜 3 张`,
        shotId,
      });
    }
    for (const still of entry.stills) {
      if (
        !Number.isInteger(still.frame) ||
        still.frame < shot.startFrame ||
        still.frame >= shot.startFrame + shot.durationInFrames
      ) {
        errors.push({
          code: "STILL_FRAME_RANGE",
          severity: "error",
          message: `${shotId} still frame=${still.frame} 越界 [${shot.startFrame}, ${shot.startFrame + shot.durationInFrames})`,
          shotId,
        });
      }
    }
  }
  for (const shotId of manifestShots.keys()) {
    if (!shots.has(shotId)) {
      errors.push({
        code: "STILL_UNKNOWN_SHOT",
        severity: "error",
        message: `storyboard 含未知镜头 ${shotId}`,
        shotId,
      });
    }
  }

  for (const shot of shots.values()) {
    const scene = shot.scene;
    if (!scene) {
      warns.push({
        code: "STILL_LEGACY_RECIPE",
        severity: "warn",
        message: `${shot.id} 使用 legacy recipe；Phase 1 跳过 scene 锚点检查`,
        shotId: shot.id,
      });
      continue;
    }
    const nonText = scene.layers.filter((layer) => layer.kind !== "text");
    if (nonText.length === 0) {
      errors.push({
        code: "SCENE_PURE_TEXT",
        severity: "error",
        message: `${shot.id} 只有文字层，没有视觉锚点`,
        shotId: shot.id,
        suggestion: "加 shape / icon / chart / image 层",
      });
    }
  }

  return {
    gateId: "verify.stills",
    stage: "still",
    pass: errors.length === 0,
    errors,
    warns,
    acceptedWithWarnings: errors.length === 0 && warns.length > 0,
    evidence: {
      specId: spec.id,
      specRevision: spec.revision,
      shots: manifest.shots.length,
      stills: manifest.shots.reduce((sum, shot) => sum + shot.stills.length, 0),
      totalFrames: summarizeSpec(spec).totalFrames,
    },
    nextActions:
      errors.length === 0
        ? [{ tool: "render.video", reason: "静帧门已通过" }]
        : [{ tool: "repair", reason: "按 Issue 修复 storyboard" }],
  };
}

export function createComputeTools(): ToolDefinition[] {
  return [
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
          nextActions: [{ tool: "shots.plan", reason: "词流已就绪，开始分镜" }],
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
      description: "shotPlan 锚点 → 帧号投影，产出 specProposal（旧 resolve 节点）。",
      inputSchema: z.strictObject({
        expectedRevision: ExpectedRevision,
        shotPlanRevision: z.number().int().min(1).optional(),
      }),
      outputSchema: z.unknown(),
      preconditions: [
        videoProductionSkillPrecondition(),
        artifactPrecondition("shotPlan", "spec.resolve 需要 shotPlan"),
        artifactPrecondition("words", "spec.resolve 需要 words"),
      ],
      sideEffects: { writes: ["specProposal"] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 10_000 },
      idempotency: {
        strategy: "content-hash",
        key: (input) => `resolve|${input.shotPlanRevision ?? "latest"}|${String(input.expectedRevision)}`,
      },
      permissions: { roles: ["director"] },
      timeout: { softMs: 10_000, hardMs: 20_000 },
      execute: async (input, ctx) => {
        const shotPlanFound = await latestOrFail(ctx, "shotPlan");
        const draft = draftOf(shotPlanFound.content);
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
      description: "已验证 Spec → 每镜 N 张 still + manifest；Phase 1 通过 DirectorPorts 注入渲染实现。",
      inputSchema: z.strictObject({
        expectedRevision: ExpectedRevision,
        specRevision: z.number().int().min(1).optional(),
        stillsPerShot: z.number().int().min(1).max(5).default(3),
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
          `storyboard|${input.specRevision ?? "latest"}|${input.stillsPerShot}|${String(input.expectedRevision)}`,
      },
      permissions: { roles: ["director"] },
      timeout: { softMs: 120_000, hardMs: 300_000 },
      execute: async (input, ctx) => {
        const specFound = await latestOrFail(ctx, "spec");
        const spec = specOf(specFound.content);
        if (!ctx.ports.renderStoryboard) {
          throw toolError({
            code: "PRECONDITION_FAILED",
            message: "render.storyboard 未注入渲染端口",
            path: "ports.renderStoryboard",
            expected: "已配置 DirectorPorts.renderStoryboard",
            actual: "undefined",
            suggestion: "注入 Remotion storyboard 渲染器或在测试中使用 fake port",
            nextActions: ["project.get_state", "切换旧图 fallback"],
          });
        }
        const started = ctx.now();
        const manifest = await ctx.ports.renderStoryboard({
          spec,
          stillsPerShot: input.stillsPerShot,
          ctx,
        });
        const ref = await ctx.store.write("storyboard", manifest, {
          toolCallId: ctx.toolCallId,
          expectedRevision: input.expectedRevision,
        });
        const stills = manifest.shots.reduce((sum, shot) => sum + shot.stills.length, 0);
        return ok(`Storyboard r${ref.revision}：${manifest.shots.length} 镜 / ${stills} still`, {
          artifacts: [ref],
          data: { shots: manifest.shots.length, stills },
          metrics: {
            frames: stills,
            gpuSeconds: 10,
            wallMs: ctx.now() - started,
          },
          nextActions: [{ tool: "verify.stills", reason: "静帧门：先机检再看成片" }],
        });
      },
    }),

    /* ------------------------------------------------------------------ *
     * verify.stills
     * ------------------------------------------------------------------ */
    defineTool({
      name: "verify.stills",
      category: "compute",
      description: "检查 storyboard 完整性、每镜 3 still、scene 非纯文字；产出 verifyStills Gate。",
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
        const started = ctx.now();
        const gate = ctx.ports.verifyStills
          ? await ctx.ports.verifyStills({ spec, manifest, ctx })
          : defaultStoryboardGate(spec, manifest);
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
      timeout: { softMs: 600_000, hardMs: 900_000 },
      execute: async (input, ctx) => {
        const specFound = await latestOrFail(ctx, "spec");
        const spec = specOf(specFound.content);
        const started = ctx.now();
        let manifest: RenderManifest;
        if (ctx.ports.renderVideo) {
          manifest = await ctx.ports.renderVideo({ spec, scale: input.scale, ctx });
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
            toToolIssue({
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

export { shotsOfSpec };
