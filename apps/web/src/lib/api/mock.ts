/**
 * Mock API：用内存 + localStorage 复刻真实图的行为。
 *
 * 复刻的四件事（design §8.5 / §15）：
 *  1. 只有四种 interrupt：discuss / confirm_brief / confirm_outline / await_render
 *  2. resume 必须带 idempotencyKey，重复 resume 返回同一结果、不重复扣费
 *  3. 余额不足停在“下一个 LLM 调用之前”，草稿保留，充值后原地续跑
 *  4. 每次扣费都留 usage event（token + 积分 + 余额）
 *
 * 注意：这里不做时间推导。采样点是整数，帧号由 fixtures 用 round 派生。
 */

import type {
  Asset,
  AssetKind,
  Brief,
  ChatMessage,
  Estimates,
  ImageUsage,
  Me,
  Outline,
  PipelineSettings,
  ProjectSummary,
  Question,
  Ratio,
  Resume,
  RunResult,
  StoryboardManifestView,
  ThreadSnapshot,
  UsageEventView,
  VideoSpecView,
  VoiceProfile,
  VerifyIssue,
} from "../contracts";
import { idempotencyKey as makeKey, clamp, uid } from "../format";
import { wantsStart } from "../intent";
import { resetTrace, traceSpecDegradations } from "../trace";
import storyboard916 from "./storyboard-916.json";
import {
  CRITIQUE,
  DEFAULT_BRIEF,
  FPS,
  ISSUES,
  OUTLINE,
  PALETTES,
  PROJECTS,
  QUESTION_BANK,
  SAMPLE_RATE,
  VOICES,
  buildSpec,
} from "./fixtures";

/* ------------------------------------------------------------------ *
 * 存储
 * ------------------------------------------------------------------ */

const STORAGE_KEY = "vv.web.v1";
const RENDER_MS = 6_000;

interface ThreadRecord {
  id: string;
  title: string;
  status: "draft" | "rendering" | "done";
  brief: Brief | null;
  outline: Outline | null;
  spec: VideoSpecView | null;
  issues: VerifyIssue[];
  /** render.storyboard 的产物（mock 预生成；真实接口由后端返回）。 */
  storyboard: StoryboardManifestView | null;
  critique: ThreadSnapshot["critique"];
  messages: ChatMessage[];
  jobId?: string;
  renderStartedAt?: number;
  renderMaterialized?: boolean;
  /** 讨论轮次；0 表示还没进入讨论。 */
  discussRound?: number;
  /** 渲染时的画幅快照；没有就用当前设置（设置改了不重渲旧片）。 */
  renderRatio?: Ratio;
  savedAt: number;
  /** 去重：已经处理过的 resume key。 */
  applied: string[];
}

interface MockStore {
  version: 1;
  me: Me;
  settings: PipelineSettings;
  assets: Asset[];
  usage: UsageEventView[];
  threads: Record<string, ThreadRecord>;
  projects: ProjectSummary[];
  seed: string | null;
  balanceFloor: number;
}

function emptyStore(): MockStore {
  return {
    version: 1,
    me: {
      id: "u_me",
      name: "林间有雨",
      plan: "Origin 年费",
      credits: 1280,
      lowWaterMark: 40,
    },
    settings: {
      ratio: "9:16",
      resolution: "1080p",
      fps: 30,
      voiceProfileId: VOICES[0]!.id,
    },
    assets: [],
    usage: [],
    threads: {},
    projects: PROJECTS,
    seed: null,
    balanceFloor: 0,
  };
}

let store: MockStore = load();

function load(): MockStore {
  if (typeof localStorage === "undefined") return emptyStore();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyStore();
    const parsed = JSON.parse(raw) as MockStore;
    if (parsed.version !== 1) return emptyStore();
    // objectURL 不跨会话；预览图仅本会话有效。
    parsed.assets = parsed.assets.map((asset) => ({ ...asset, previewUrl: undefined }));
    return parsed;
  } catch {
    return emptyStore();
  }
}

function save(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // 存储满了也不阻塞交互：草稿仍在内存里。
  }
}

export function resetMockStore(): void {
  store = emptyStore();
  store.seed = null;
  resetTrace();
  save();
}

/* ------------------------------------------------------------------ *
 * 计费
 * ------------------------------------------------------------------ */

interface StageCost {
  stage: UsageEventView["stage"];
  model: string;
  tokensIn: number;
  tokensOut: number;
  credits: number;
  label: string;
}

/** 价目按 design §15.3：1 积分 = 1000 tokens（此处已按模型系数折算好）。 */
const COST: Record<"understand" | "outline" | "script" | "shots" | "review" | "fix", StageCost> = {
  understand: { stage: "understand", model: "doubao-pro", tokensIn: 2400, tokensOut: 900, credits: 1.2, label: "理解需求" },
  outline: { stage: "outline", model: "doubao-pro", tokensIn: 5200, tokensOut: 1800, credits: 6.4, label: "列大纲" },
  script: { stage: "script", model: "doubao-pro", tokensIn: 9000, tokensOut: 3400, credits: 12.6, label: "写旁白" },
  shots: { stage: "shots", model: "doubao-pro", tokensIn: 6000, tokensOut: 2200, credits: 7.4, label: "排分镜" },
  review: { stage: "review", model: "vlm-review", tokensIn: 8000, tokensOut: 1200, credits: 3.2, label: "机检与评审" },
  fix: { stage: "fix", model: "doubao-pro", tokensIn: 3600, tokensOut: 1100, credits: 3.4, label: "定点修复" },
};

class InsufficientCredits extends Error {
  constructor(
    readonly required: number,
    readonly balance: number,
  ) {
    super("积分不足");
  }
}

function charge(threadId: string, cost: StageCost, callId: string): void {
  if (store.usage.some((event) => event.id === `use_${callId}`)) return; // 幂等
  if (store.me.credits < cost.credits) throw new InsufficientCredits(cost.credits, store.me.credits);
  store.me.credits = Math.round((store.me.credits - cost.credits) * 10_000) / 10_000;
  store.usage.unshift({
    id: `use_${callId}`,
    threadId,
    stage: cost.stage,
    model: cost.model,
    tokensIn: cost.tokensIn,
    tokensOut: cost.tokensOut,
    credits: cost.credits,
    balanceAfter: store.me.credits,
    reason: "llm",
    createdAt: Date.now(),
  });
}

function estimate(costs: StageCost[], nextLabel: string): Estimates {
  return {
    next: Math.round(costs.reduce((sum, cost) => sum + cost.credits, 0) * 10) / 10,
    nextLabel,
    breakdown: costs.map((cost) => ({ label: cost.label, credits: cost.credits })),
  };
}

function estimatesFor(thread: ThreadRecord): Estimates {
  const status = thread.status;
  if (status === "done") return estimate([], "已完成，导出不额外收费");
  if (status === "rendering") return estimate([COST.fix], "评审后的定点修复（按需）");
  if (thread.outline) return estimate([COST.script, COST.shots], "确认大纲后：写旁白 + 排分镜");
  if (thread.brief) return estimate([COST.outline], "确认需求后：列大纲");
  return estimate([COST.understand], "理解你的需求");
}

/* ------------------------------------------------------------------ *
 * 线程工具
 * ------------------------------------------------------------------ */

function voiceOf(settings: PipelineSettings): VoiceProfile {
  return VOICES.find((voice) => voice.id === settings.voiceProfileId) ?? VOICES[0]!;
}

function newThread(id: string, title: string): ThreadRecord {
  return {
    id,
    title,
    status: "draft",
    brief: null,
    outline: null,
    spec: null,
    issues: [],
    storyboard: null,
    critique: null,
    messages: [],
    savedAt: Date.now(),
    applied: [],
  };
}

function aiMessage(thread: ThreadRecord, text: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  const message: ChatMessage = { id: uid("m"), role: "ai", text, at: Date.now(), ...extra };
  thread.messages.push(message);
  thread.savedAt = Date.now();
  return message;
}

function materializeRender(thread: ThreadRecord): void {
  if (!thread.jobId || thread.renderMaterialized) return;
  const elapsed = Date.now() - (thread.renderStartedAt ?? Date.now());
  if (elapsed < RENDER_MS) return;
  const spec = buildSpec({
    id: `sp_${thread.id.slice(3, 9)}`,
    title: thread.title,
    ratio: thread.renderRatio ?? store.settings.ratio,
    voice: voiceOf(store.settings),
  });
  thread.spec = spec;
  traceSpecDegradations(spec, thread.jobId);
  thread.issues = ISSUES;
  // M1 只提供 9:16 的静帧门产物；16:9 保持旧路径（storyboard 为空）。
  thread.storyboard =
    spec.size.height > spec.size.width ? (storyboard916 as unknown as StoryboardManifestView) : null;
  thread.critique = CRITIQUE;
  thread.status = "rendering";
  thread.renderMaterialized = true;
  // 评审在渲染完成后才发生（机检 + VLM）。
  try {
    charge(thread.id, COST.review, `${thread.id}_review_${thread.jobId}`);
  } catch {
    // 余额不足：成片仍可看，评审记为未计费（真实接口会停在调用之前）。
  }
  const last = [...thread.messages].reverse().find((message) => message.interrupt?.kind === "await_render");
  if (last?.interrupt && last.interrupt.kind === "await_render") {
    last.interrupt = { ...last.interrupt, progress: 1 };
  }
  save();
}

function progressOf(thread: ThreadRecord): number {
  if (!thread.jobId) return 0;
  if (thread.renderMaterialized) return 1;
  const elapsed = Date.now() - (thread.renderStartedAt ?? Date.now());
  return clamp(Math.round((elapsed / RENDER_MS) * 100) / 100, 0, 0.98);
}

function snapshot(thread: ThreadRecord): ThreadSnapshot {
  materializeRender(thread);
  const active =
    [...thread.messages]
      .reverse()
      .find((message) => message.interrupt && message.interruptState === "pending")?.interrupt ?? null;
  const progress = progressOf(thread);
  if (active && active.kind === "await_render") {
    active.progress = Math.max(active.progress, progress);
  }
  return {
    id: thread.id,
    title: thread.title,
    status: thread.status,
    messages: thread.messages.map((message) => ({ ...message })),
    brief: thread.brief,
    outline: thread.outline,
    spec: thread.spec,
    issues: thread.issues,
    storyboard: thread.storyboard ?? null,
    critique: thread.critique,
    estimates: estimatesFor(thread),
    renderProgress: progress,
    savedAt: thread.savedAt,
  };
}

function insufficient(thread: ThreadRecord, error: InsufficientCredits, resume: Resume): RunResult {
  const last = [...thread.messages].reverse().find((message) => message.interruptState === "pending");
  if (last) last.blocked = { resume, required: error.required };
  save();
  return {
    status: "insufficient",
    required: error.required,
    balance: error.balance,
    thread: snapshot(thread),
    message: "积分不足，已停在安全边界。草稿已保留，充值后可以继续。",
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ------------------------------------------------------------------ *
 * API
 * ------------------------------------------------------------------ */

export const mockApi = {
  getMe(): Me {
    return { ...store.me };
  },

  getSettings(): PipelineSettings {
    return { ...store.settings };
  },

  async updateSettings(patch: Partial<PipelineSettings>): Promise<PipelineSettings> {
    await sleep(120);
    store.settings = { ...store.settings, ...patch };
    save();
    return { ...store.settings };
  },

  async topUp(credits: number): Promise<Me> {
    await sleep(200);
    store.me.credits = Math.round((store.me.credits + credits) * 10_000) / 10_000;
    store.usage.unshift({
      id: uid("use_grant"),
      threadId: "-",
      stage: "understand",
      model: "grant",
      tokensIn: 0,
      tokensOut: 0,
      credits: 0,
      balanceAfter: store.me.credits,
      reason: "grant",
      createdAt: Date.now(),
    });
    save();
    return { ...store.me };
  },

  /** 演示用：把余额压到低水位，验证“充值后继续”。 */
  async setBalanceDemo(credits: number): Promise<Me> {
    store.me.credits = credits;
    save();
    return { ...store.me };
  },

  listUsage(): UsageEventView[] {
    return store.usage.map((event) => ({ ...event }));
  },

  listProjects(): ProjectSummary[] {
    return store.projects.map((project) => ({ ...project }));
  },

  async deleteProject(threadId: string): Promise<void> {
    await sleep(150);
    store.projects = store.projects.filter((project) => project.threadId !== threadId);
    delete store.threads[threadId];
    save();
  },

  listAssets(): Asset[] {
    return store.assets.map((asset) => ({ ...asset }));
  },

  listVoices(): VoiceProfile[] {
    return VOICES.map((voice) => ({ ...voice }));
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
  }): Promise<Asset> {
    await sleep(260);
    const asset: Asset = {
      id: uid("as"),
      kind: input.kind,
      name: input.name,
      bytes: input.bytes,
      mimeType: input.mimeType,
      authorized: input.authorized,
      ...(input.usage ? { usage: input.usage } : {}),
      ...(input.placement ? { placement: input.placement } : {}),
      ...(input.previewUrl ? { previewUrl: input.previewUrl } : {}),
      createdAt: Date.now(),
    };
    store.assets.unshift(asset);
    save();
    return { ...asset };
  },

  async removeAsset(id: string): Promise<void> {
    store.assets = store.assets.filter((asset) => asset.id !== id);
    save();
  },

  getThread(threadId: string): ThreadSnapshot {
    const thread = store.threads[threadId] ?? threadFromProject(threadId);
    if (!thread) throw new Error("会话不存在");
    const result = snapshot(thread);
    save();
    return result;
  },

  async createThread(input: string): Promise<RunResult> {
    await sleep(650);
    const threadId = uid("th");
    const thread = newThread(threadId, input.slice(0, 18) || "未命名草稿");
    thread.messages.push({ id: uid("m"), role: "me", text: input, at: Date.now() });

    const callId = `${threadId}_understand_1`;
    try {
      charge(threadId, COST.understand, callId);
    } catch (error) {
      if (!(error instanceof InsufficientCredits)) throw error;
      store.threads[threadId] = thread;
      return {
        status: "insufficient",
        required: error.required,
        balance: error.balance,
        thread: snapshot(thread),
        message: "积分不足，草稿已保留。充值后可以继续。",
      };
    }

    thread.brief = { ...DEFAULT_BRIEF, topic: input };
    const brief = { ...thread.brief };
    const questions: Question[] = [QUESTION_BANK.tone, QUESTION_BANK.audience];

    // 用户明确说「开始生成」才跳过讨论；否则先聊清楚。
    if (wantsStart(input)) {
      aiMessage(thread, "需求我理解清楚了，确认一下就可以继续。", {
        usage: { tokensIn: COST.understand.tokensIn, tokensOut: COST.understand.tokensOut, credits: COST.understand.credits },
        interrupt: { kind: "confirm_brief", brief, questions: [] },
        interruptState: "pending",
      });
      store.threads[threadId] = thread;
      save();
      return {
        status: "interrupt",
        interrupt: { kind: "confirm_brief", brief, questions: [] },
        thread: snapshot(thread),
      };
    }

    const message = `我先复述一下理解：主题「${input}」，约 ${brief.durationSec} 秒。开始前想确认一下口吻和受众，避免做偏。`;
    const interrupt = { kind: "discuss" as const, message, questions, ready: false, round: 1 };
    thread.discussRound = 1;
    aiMessage(thread, message, {
      usage: { tokensIn: COST.understand.tokensIn, tokensOut: COST.understand.tokensOut, credits: COST.understand.credits },
      interrupt,
      interruptState: "pending",
    });

    store.threads[threadId] = thread;
    save();
    return { status: "interrupt", interrupt, thread: snapshot(thread) };
  },

  async resume(threadId: string, resume: Resume): Promise<RunResult> {
    const thread = store.threads[threadId];
    if (!thread) throw new Error("会话不存在");
    const key = resume.kind === "render" ? "" : resume.idempotencyKey;
    if (resume.kind !== "render" && thread.applied.includes(key)) {
      return { status: "interrupt", thread: snapshot(thread) };
    }
    await sleep(600);

    try {
      if (resume.kind === "render") {
        // 只由 worker 签名回调；mock 里用这份 resume 推进时间线，不读 mp4 字节。
        if (resume.status === "failed") {
          aiMessage(thread, `渲染失败：${resume.error ?? "未知错误"}。草稿与已确认内容都保留，可以直接重试。`);
          save();
          return { status: "aborted", thread: snapshot(thread), message: "渲染失败" };
        }
        thread.renderMaterialized = false;
        thread.renderStartedAt = Date.now() - RENDER_MS - 1;
        thread.spec = null;
        const done = snapshot(thread);
        save();
        return { status: "completed", thread: done, message: "渲染完成" };
      }

      if (resume.kind === "discuss") {
        thread.messages.push({ id: uid("m"), role: "me", text: resume.text, at: Date.now() });
        collapsePending(thread, "approved");

        if (resume.start || wantsStart(resume.text)) {
          const brief = { ...thread.brief! };
          const interrupt = { kind: "confirm_brief" as const, brief, questions: [] };
          aiMessage(thread, "需求我理解清楚了，确认一下就可以写大纲。", { interrupt, interruptState: "pending" });
          thread.applied.push(key);
          save();
          return { status: "interrupt", interrupt, thread: snapshot(thread) };
        }

        thread.discussRound = (thread.discussRound ?? 1) + 1;
        const brief = thread.brief!;
        const message = `收到，我把理解更新成：主题「${brief.topic}」，约 ${brief.durationSec} 秒，口吻「${brief.tone}」，面向「${brief.audience}」。要按这个方向开始吗？也可以继续补充。`;
        const interrupt = {
          kind: "discuss" as const,
          message,
          questions: [] as Question[],
          ready: true,
          round: thread.discussRound,
        };
        aiMessage(thread, message, { interrupt, interruptState: "pending" });
        thread.applied.push(key);
        save();
        return { status: "interrupt", interrupt, thread: snapshot(thread) };
      }

      if (resume.kind === "brief") {
        applyBriefEdits(thread, resume.edits);
        const draftBrief = { ...thread.brief! };
        if (!resume.approved) {
          charge(threadId, COST.outline, `${threadId}_outline_${key}`);
          collapsePending(thread, "revised");
          aiMessage(thread, "按你的修改更新了需求摘要，再确认一次就可以列大纲。", {
            interrupt: { kind: "confirm_brief", brief: draftBrief, questions: [] },
            interruptState: "pending",
          });
          thread.applied.push(key);
          save();
          return { status: "interrupt", interrupt: { kind: "confirm_brief", brief: draftBrief, questions: [] }, thread: snapshot(thread) };
        }

        charge(threadId, COST.outline, `${threadId}_outline_${key}`);
        collapsePending(thread, "approved");
        thread.brief = draftBrief;
        thread.outline = cloneOutline(OUTLINE);
        const outline = cloneOutline(thread.outline);
        aiMessage(thread, "大纲写好了，四节各十五秒。可以逐节改，也可以直接确认。", {
          usage: { tokensIn: COST.outline.tokensIn, tokensOut: COST.outline.tokensOut, credits: COST.outline.credits },
          interrupt: { kind: "confirm_outline", outline, editableSections: outline.sections.map((section) => section.id) },
          interruptState: "pending",
        });
        thread.applied.push(key);
        save();
        return {
          status: "interrupt",
          interrupt: { kind: "confirm_outline", outline, editableSections: outline.sections.map((section) => section.id) },
          thread: snapshot(thread),
        };
      }

      // outline
      if (!resume.approved) {
        charge(threadId, COST.outline, `${threadId}_outline_regen_${key}`);
        collapsePending(thread, "revised");
        if (resume.edits?.sections || resume.edits?.title) {
          thread.outline = {
            ...thread.outline!,
            ...(resume.edits.title ? { title: resume.edits.title } : {}),
            sections: thread.outline!.sections.map((section) => {
              const patch = resume.edits?.sections?.find((item) => item.id === section.id);
              if (!patch) return section;
              return {
                ...section,
                ...(patch.title ? { title: patch.title } : {}),
                ...(patch.points && patch.points.length > 0 ? { points: patch.points } : {}),
              };
            }),
          };
        }
        const outline = cloneOutline(thread.outline!);
        aiMessage(thread, "按你的意见重排了大纲，再确认一次。", {
          usage: { tokensIn: COST.outline.tokensIn, tokensOut: COST.outline.tokensOut, credits: COST.outline.credits },
          interrupt: { kind: "confirm_outline", outline, editableSections: outline.sections.map((section) => section.id) },
          interruptState: "pending",
        });
        thread.applied.push(key);
        save();
        return {
          status: "interrupt",
          interrupt: { kind: "confirm_outline", outline, editableSections: outline.sections.map((section) => section.id) },
          thread: snapshot(thread),
        };
      }

      charge(threadId, COST.script, `${threadId}_script_${key}`);
      collapsePending(thread, "approved");
      charge(threadId, COST.shots, `${threadId}_shots_${key}`);
      thread.outline = thread.outline
        ? {
            ...thread.outline,
            ...(resume.edits?.title ? { title: resume.edits.title } : {}),
          }
        : thread.outline;
      thread.status = "rendering";
      thread.jobId = uid("job");
      thread.renderStartedAt = Date.now();
      thread.renderMaterialized = false;
      thread.renderRatio = store.settings.ratio;
      const interrupt = { kind: "await_render" as const, jobId: thread.jobId, progress: 0 };
      aiMessage(thread, "旁白和分镜都排好了，正在按半分辨率出预览。渲染完我会把评审结论一起给你。", {
        usage: {
          tokensIn: COST.script.tokensIn + COST.shots.tokensIn,
          tokensOut: COST.script.tokensOut + COST.shots.tokensOut,
          credits: COST.script.credits + COST.shots.credits,
        },
        interrupt,
        interruptState: "pending",
      });
      thread.applied.push(key);
      save();
      return { status: "interrupt", interrupt, thread: snapshot(thread) };
    } catch (error) {
      if (!(error instanceof InsufficientCredits)) throw error;
      return insufficient(thread, error, resume);
    }
  },

  async chat(threadId: string, text: string): Promise<RunResult> {
    const thread = store.threads[threadId];
    if (!thread) throw new Error("会话不存在");
    const pending = [...thread.messages].reverse().find((message) => message.interruptState === "pending");
    if (pending?.interrupt?.kind === "discuss") {
      return mockApi.resume(threadId, {
        kind: "discuss",
        text,
        start: false,
        idempotencyKey: makeKey("discuss"),
      });
    }

    await sleep(250);
    thread.messages.push({ id: uid("m"), role: "me", text, at: Date.now() });
    const reply =
      pending?.interrupt?.kind === "await_render"
        ? "成片还在渲染，等它出来我会把评审结论一起给你。"
        : "收到补充。当前在确认阶段，你可以直接在卡片里改，或者说「确认」让我继续。";
    aiMessage(thread, reply);
    save();
    return { status: "completed", thread: snapshot(thread), message: reply };
  },

  async confirmRender(threadId: string): Promise<RunResult> {
    const thread = store.threads[threadId];
    if (!thread) throw new Error("会话不存在");
    await sleep(300);
    thread.status = "done";
    thread.messages
      .filter((message) => message.interruptState === "pending")
      .forEach((message) => (message.interruptState = "approved"));
    aiMessage(thread, "已确认成片，保存到项目里了。导出不额外收费。");
    save();
    return { status: "completed", thread: snapshot(thread), message: "已确认成片" };
  },

  async requestFix(threadId: string, prompt: string, issueId?: string): Promise<RunResult> {
    const thread = store.threads[threadId];
    if (!thread) throw new Error("会话不存在");
    await sleep(500);
    const key = makeKey("fix");
    try {
      charge(threadId, COST.fix, `${threadId}_fix_${key}`);
    } catch (error) {
      if (!(error instanceof InsufficientCredits)) throw error;
      return insufficient(thread, error, { kind: "outline", approved: false, idempotencyKey: key });
    }
    thread.messages.push({ id: uid("m"), role: "me", text: prompt, at: Date.now() });
    if (issueId) {
      thread.issues = thread.issues.map((issue) =>
        issue.id === issueId
          ? { ...issue, severity: "info", message: `${issue.message}（已按你的意见修复）` }
          : issue,
      );
    }
    aiMessage(thread, "只改了问题指向的这一镜，其余镜头没有重渲。下面是新版本。", {
      usage: { tokensIn: COST.fix.tokensIn, tokensOut: COST.fix.tokensOut, credits: COST.fix.credits },
    });
    save();
    return { status: "completed", thread: snapshot(thread), message: "已完成定点修复" };
  },

  /* --------------------------- 演示种子 --------------------------- */

  applySeed(seed: string): void {
    if (store.seed === seed) return;
    store.seed = seed;
    const seedParam = seed;
    const threadId = "th_rain_neon";
    const ratio: Ratio = seedParam === "wide" ? "16:9" : "9:16";
    const thread = newThread(threadId, "迟到的信");
    thread.messages.push({
      id: uid("m"),
      role: "me",
      text: "雨夜的小镇车站，一个女孩等一封迟到的信。",
      at: Date.now() - 60_000,
    });
    thread.brief = { ...DEFAULT_BRIEF };
    thread.messages.push({
      id: uid("m"),
      role: "ai",
      text: "我先复述需求，再列大纲。有两个地方想跟你确认。",
      at: Date.now() - 58_000,
      usage: { tokensIn: COST.understand.tokensIn, tokensOut: COST.understand.tokensOut, credits: COST.understand.credits },
      interrupt: { kind: "confirm_brief", brief: thread.brief, questions: [QUESTION_BANK.tone, QUESTION_BANK.audience] },
      interruptState: "pending",
    });
    store.settings = { ...store.settings, ratio };
    if (seedParam === "low") store.me.credits = 3.2;
    if (seedParam === "outline" || seedParam === "render" || seedParam === "done" || seedParam === "wide") {
      thread.messages[1]!.interruptState = "approved";
      thread.messages.push({
        id: uid("m"),
        role: "ai",
        text: "大纲写好了，四节各十五秒。可以逐节改，也可以直接确认。",
        at: Date.now() - 40_000,
        usage: { tokensIn: COST.outline.tokensIn, tokensOut: COST.outline.tokensOut, credits: COST.outline.credits },
        interrupt: { kind: "confirm_outline", outline: cloneOutline(OUTLINE), editableSections: OUTLINE.sections.map((section) => section.id) },
        interruptState: "pending",
      });
      thread.outline = cloneOutline(OUTLINE);
    }
    if (seedParam === "render" || seedParam === "done" || seedParam === "wide") {
      thread.messages[2]!.interruptState = "approved";
      thread.status = "rendering";
      thread.jobId = "job_seed";
      thread.renderStartedAt = Date.now() - RENDER_MS - 1000;
      thread.renderRatio = ratio;
      thread.messages.push({
        id: uid("m"),
        role: "ai",
        text: "旁白和分镜都排好了，正在按半分辨率出预览。渲染完我会把评审结论一起给你。",
        at: Date.now() - 20_000,
        usage: {
          tokensIn: COST.script.tokensIn + COST.shots.tokensIn,
          tokensOut: COST.script.tokensOut + COST.shots.tokensOut,
          credits: COST.script.credits + COST.shots.credits,
        },
        interrupt: { kind: "await_render", jobId: "job_seed", progress: 1 },
        interruptState: "pending",
      });
      if (seedParam === "done") {
        thread.messages[3]!.interruptState = "approved";
        thread.status = "done";
      }
    }
    store.threads[threadId] = thread;
    save();
  },
};

/* ------------------------------------------------------------------ *
 * 内部工具
 * ------------------------------------------------------------------ */

/** 历史页链接进来的旧项目：按需装配一个只读成片会话。 */
function threadFromProject(threadId: string): ThreadRecord | null {
  const project = store.projects.find((item) => item.threadId === threadId);
  if (!project) return null;
  const thread = newThread(threadId, project.title);
  thread.brief = { ...DEFAULT_BRIEF, topic: project.poster.title, durationSec: project.durationSec };
  thread.outline = cloneOutline(OUTLINE);
  thread.messages.push({ id: uid("m"), role: "me", text: project.poster.title, at: project.updatedAt });
  thread.messages.push({
    id: uid("m"),
    role: "ai",
    text: "这是之前那一版的需求摘要与大纲，已经确认过了。",
    at: project.updatedAt,
    interrupt: { kind: "confirm_brief", brief: thread.brief, questions: [] },
    interruptState: "approved",
  });
  thread.messages.push({
    id: uid("m"),
    role: "ai",
    text: "大纲也确认过了，后面直接进渲染。",
    at: project.updatedAt,
    interrupt: { kind: "confirm_outline", outline: cloneOutline(OUTLINE), editableSections: [] },
    interruptState: "approved",
  });
  thread.messages.push({
    id: uid("m"),
    role: "ai",
    text: "成片和评审结论都在下面。",
    at: project.updatedAt,
    interrupt: { kind: "await_render", jobId: `job_${project.id}`, progress: 1 },
    interruptState: project.status === "已完成" ? "approved" : "pending",
  });
  thread.renderRatio = project.ratio;
  if (project.status === "草稿") {
    thread.status = "draft";
  } else {
    thread.status = project.status === "已完成" ? "done" : "rendering";
    thread.jobId = `job_${project.id}`;
    thread.renderStartedAt = Date.now() - RENDER_MS - 1000;
  }
  store.threads[threadId] = thread;
  save();
  return thread;
}

function applyBriefEdits(thread: ThreadRecord, edits: Partial<Brief> | undefined): void {
  if (!thread.brief || !edits) return;
  thread.brief = {
    ...thread.brief,
    ...(edits.topic ? { topic: edits.topic } : {}),
    ...(edits.durationSec ? { durationSec: edits.durationSec } : {}),
    ...(edits.tone ? { tone: edits.tone } : {}),
    ...(edits.audience ? { audience: edits.audience } : {}),
  };
}

function collapsePending(thread: ThreadRecord, state: "approved" | "revised"): void {
  const last = [...thread.messages].reverse().find((message) => message.interruptState === "pending");
  if (last) {
    last.interruptState = state;
    last.blocked = undefined;
  }
}

export function cloneOutline(outline: Outline): Outline {
  return {
    title: outline.title,
    sections: outline.sections.map((section) => ({ ...section, points: [...section.points] })),
  };
}

export const DEMO_PALETTES = PALETTES;
export { FPS, SAMPLE_RATE };
