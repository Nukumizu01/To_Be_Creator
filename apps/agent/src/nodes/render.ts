/**
 * render：入队 → await_render interrupt → worker resume → verify。
 *
 * 入队是幂等的（dedupeKey = specId:revision:scale），所以 interrupt 重放不会重复渲染。
 * partial / failed 一律 abort；verify 的 Issue 只记录，不改 Spec。
 */

import { interrupt } from "@langchain/langgraph";
import type { LangGraphRunnableConfig } from "@langchain/langgraph";
import { AwaitRenderInterruptSchema, parseRenderResume } from "../contracts.js";
import type { AgentDeps } from "../deps.js";
import type { AgentStateType, AgentStateUpdate } from "../state.js";
import { abort, errorMessage, getThreadId } from "./shared.js";

export function createRenderNode(deps: AgentDeps) {
  return async (
    state: AgentStateType,
    config?: LangGraphRunnableConfig,
  ): Promise<AgentStateUpdate> => {
    if (state.abortReason) return {};
    const spec = state.specId ? deps.validatedSpecs.get(state.specId) : undefined;
    if (!spec) return abort("RENDER_SPEC_MISSING", "render 需要 validate 产出的 timed Spec");

    let enqueued;
    try {
      enqueued = await deps.tools.render.enqueue({
        spec,
        scale: deps.renderScale ?? 1,
        threadId: getThreadId(config),
      });
    } catch (error) {
      return abort("RENDER_ENQUEUE_FAILED", errorMessage(error));
    }

    const payload = AwaitRenderInterruptSchema.parse({
      kind: "await_render" as const,
      jobId: enqueued.jobId,
      progress: 0,
    });

    // interrupt() 通过抛出控制流异常暂停图；不要包 try/catch，否则会被当成失败。
    const raw = interrupt(payload) as unknown;

    let resume;
    try {
      resume = parseRenderResume(raw);
    } catch (error) {
      return abort("RENDER_RESUME_INVALID", errorMessage(error));
    }

    if (resume.status === "failed") {
      return {
        renderJobId: enqueued.jobId,
        renderStatus: "failed",
        ...abort("RENDER_FAILED", resume.error ?? "worker 渲染失败"),
      };
    }
    if (!resume.mp4 || !resume.timeline || resume.timeline.length === 0) {
      return abort("RENDER_RESUME_INVALID", "status=done 必须带 mp4 与非空 timeline");
    }

    let verifyResult;
    try {
      verifyResult = await deps.tools.verify.run({ spec, mp4: resume.mp4 });
    } catch (error) {
      return {
        renderJobId: enqueued.jobId,
        renderMp4: resume.mp4,
        renderTimeline: resume.timeline,
        renderStatus: "done",
        ...abort("VERIFY_FAILED", errorMessage(error)),
      };
    }

    return {
      renderJobId: enqueued.jobId,
      renderMp4: resume.mp4,
      renderTimeline: resume.timeline,
      renderStatus: verifyResult.ok ? "done" : "failed",
      verifyIssues: verifyResult.issues,
      verifyScore: verifyResult.score,
    };
  };
}
