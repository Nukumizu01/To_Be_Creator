/**
 * 真接口适配器：只在设置 VITE_API_BASE 时启用。
 *
 * 和 mock 的差别只在传输层；组件永远拿到同一组 ThreadSnapshot / RunResult。
 * 契约来源：
 *  - interrupt：apps/agent contracts.ts（kind = discuss / confirm_brief / confirm_outline / await_render）
 *  - resume：discuss / brief / outline（render resume 由 worker 签名回调，前端不调）
 *  - 计费事件：apps/agent ledger.ts（node 在这里映射成对外的 stage，UI 不出现节点名）
 */

import type {
  AgentInterrupt,
  Asset,
  AssetKind,
  ImageUsage,
  Me,
  PipelineSettings,
  ProjectSummary,
  Resume,
  RunResult,
  SpecShot,
  StageId,
  ThreadSnapshot,
  UsageEventView,
  VideoSpecView,
  VoiceProfile,
} from "../contracts";
import { m1RenderRecipe } from "@video/render/m1-demo";

const STAGE_BY_NODE: Record<string, StageId> = {
  understand: "understand",
  outline: "outline",
  script: "script",
  shots: "shots",
  verify: "review",
  critique: "review",
  fix: "fix",
};

interface RawUsageEvent {
  id: string;
  threadId: string;
  node: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  credits: number;
  balanceAfter: number;
  reason: UsageEventView["reason"];
  createdAt: number;
}

export function mapUsageEvent(raw: RawUsageEvent): UsageEventView {
  return {
    id: raw.id,
    threadId: raw.threadId,
    stage: STAGE_BY_NODE[raw.node] ?? "understand",
    model: raw.model,
    tokensIn: raw.tokensIn,
    tokensOut: raw.tokensOut,
    credits: raw.credits,
    balanceAfter: raw.balanceAfter,
    reason: raw.reason,
    createdAt: raw.createdAt,
  };
}

type ShotFromWire = Omit<SpecShot, "renderRecipe" | "degraded"> & {
  renderRecipe?: SpecShot["renderRecipe"];
  degraded?: boolean;
};

/**
 * 真接口回来的 spec 可能还没有 renderRecipe/degraded（那是出片侧字段）。
 * 适配层按 M1 策略补齐，保证“预览读什么，出片就用什么”。
 */
export function normalizeSpec(spec: VideoSpecView | null | undefined): VideoSpecView | null {
  if (!spec) return null;
  return {
    ...spec,
    chapters: spec.chapters.map((chapter) => ({
      ...chapter,
      shots: chapter.shots.map((shot) => {
        const wire = shot as unknown as ShotFromWire;
        const renderRecipe = wire.renderRecipe ?? m1RenderRecipe(wire.recipe);
        return {
          ...shot,
          renderRecipe,
          degraded: wire.degraded ?? renderRecipe !== wire.recipe,
        };
      }),
    })),
  };
}

export function normalizeThreadSnapshot(snapshot: ThreadSnapshot): ThreadSnapshot {
  return { ...snapshot, spec: normalizeSpec(snapshot.spec) };
}

export function normalizeRunResult(result: RunResult): RunResult {
  return { ...result, thread: normalizeThreadSnapshot(result.thread) };
}

export function createHttpApi(baseUrl: string) {
  const base = baseUrl.replace(/\/$/, "");
  const absolute = (value: string) => (/^https?:\/\//u.test(value) ? value : `${base}${value}`);

  function normalizeSnapshot(snapshot: ThreadSnapshot): ThreadSnapshot {
    const next = normalizeThreadSnapshot(snapshot);
    if (next.spec?.preview) {
      next.spec = { ...next.spec, preview: { ...next.spec.preview, src: absolute(next.spec.preview.src) } };
    }
    if (next.spec?.audioUrl) {
      next.spec = { ...next.spec, audioUrl: absolute(next.spec.audioUrl) };
    }
    if (next.render) {
      next.render = { ...next.render, downloadUrl: absolute(next.render.downloadUrl) };
    }
    return next;
  }

  function normalizeResult(result: RunResult): RunResult {
    return { ...result, thread: normalizeSnapshot(result.thread) };
  }

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
      credentials: "include",
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      // 服务端错误统一是 { error: { code, message } }；直接把 message 抛给 UI。
      let detail = text;
      try {
        const parsed = JSON.parse(text) as { error?: { message?: string } };
        detail = parsed.error?.message ?? text;
      } catch {
        // 非 JSON（网关/代理错误页）就原样带出来。
      }
      throw new Error(`接口 ${path} 失败（${response.status}）${detail ? `：${detail}` : ""}`);
    }
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  const thread = (id: string) => `/threads/${encodeURIComponent(id)}`;

  return {
    async getMe(): Promise<Me> {
      return request<Me>("/me");
    },
    async getSettings(): Promise<PipelineSettings> {
      return request<PipelineSettings>("/settings");
    },
    async updateSettings(patch: Partial<PipelineSettings>): Promise<PipelineSettings> {
      return request<PipelineSettings>("/settings", { method: "PATCH", body: JSON.stringify(patch) });
    },
    async topUp(credits: number): Promise<Me> {
      return request<Me>("/billing/topup", { method: "POST", body: JSON.stringify({ credits }) });
    },
    async setBalanceDemo(): Promise<Me> {
      throw new Error("真接口不支持把余额改小");
    },
    async listUsage(): Promise<UsageEventView[]> {
      const raw = await request<RawUsageEvent[]>("/usage");
      return raw.map(mapUsageEvent);
    },
    async listProjects(): Promise<ProjectSummary[]> {
      return request<ProjectSummary[]>("/projects");
    },
    async deleteProject(threadId: string): Promise<void> {
      await request<void>(thread(threadId), { method: "DELETE" });
    },
    async listAssets(): Promise<Asset[]> {
      return request<Asset[]>("/assets");
    },
    async listVoices(): Promise<VoiceProfile[]> {
      return request<VoiceProfile[]>("/voices");
    },
    async uploadAsset(input: {
      kind: AssetKind;
      name: string;
      bytes: number;
      mimeType: string;
      authorized: boolean;
      usage?: ImageUsage;
      placement?: Asset["placement"];
      previewUrl?: string;
      file?: File;
    }): Promise<Asset> {
      const form = new FormData();
      form.set("kind", input.kind);
      form.set("authorized", String(input.authorized));
      if (input.usage) form.set("usage", input.usage);
      if (input.placement) form.set("placement", input.placement);
      if (input.file) form.set("file", input.file);
      const response = await fetch(`${base}/assets`, { method: "POST", body: form, credentials: "include" });
      if (!response.ok) throw new Error(`上传失败（${response.status}）`);
      return (await response.json()) as Asset;
    },
    async removeAsset(id: string): Promise<void> {
      await request<void>(`/assets/${encodeURIComponent(id)}`, { method: "DELETE" });
    },
    async getThread(threadId: string): Promise<ThreadSnapshot> {
      return normalizeSnapshot(await request<ThreadSnapshot>(thread(threadId)));
    },
    async createThread(input: string): Promise<RunResult> {
      return normalizeResult(await request<RunResult>("/threads", { method: "POST", body: JSON.stringify({ input }) }));
    },
    async resume(threadId: string, resume: Resume): Promise<RunResult> {
      return normalizeResult(
        await request<RunResult>(`${thread(threadId)}/resume`, { method: "POST", body: JSON.stringify({ resume }) }),
      );
    },
    async chat(threadId: string, text: string): Promise<RunResult> {
      return normalizeResult(
        await request<RunResult>(`${thread(threadId)}/chat`, { method: "POST", body: JSON.stringify({ text }) }),
      );
    },
    async confirmRender(threadId: string): Promise<RunResult> {
      return normalizeResult(await request<RunResult>(`${thread(threadId)}/render/confirm`, { method: "POST" }));
    },
    async requestFix(threadId: string, prompt: string, issueId?: string): Promise<RunResult> {
      return normalizeResult(
        await request<RunResult>(`${thread(threadId)}/fix`, {
          method: "POST",
          body: JSON.stringify({ prompt, issueId }),
        }),
      );
    },
    applySeed(): void {
      // 真接口不存在演示种子。
    },
  };
}

export type HttpApi = ReturnType<typeof createHttpApi>;

export function isInterrupt(value: unknown): value is AgentInterrupt {
  if (typeof value !== "object" || value === null) return false;
  const kind = (value as { kind?: unknown }).kind;
  return kind === "discuss" || kind === "confirm_brief" || kind === "confirm_outline" || kind === "await_render";
}
