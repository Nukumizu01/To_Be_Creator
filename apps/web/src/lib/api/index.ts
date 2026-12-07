/**
 * API 门面：默认 mock，设置 VITE_API_BASE 后切真接口。
 *
 * 切真接口只改这一个文件（或环境变量），页面代码不需要动：
 * 页面只依赖 WebApi 这组签名。
 */

import type {
  Asset,
  AssetKind,
  ImageUsage,
  Me,
  PipelineSettings,
  ProjectSummary,
  Resume,
  RunResult,
  ThreadSnapshot,
  UsageEventView,
  VoiceProfile,
} from "../contracts";
import { createHttpApi } from "./http";
import { mockApi, resetMockStore } from "./mock";

export interface WebApi {
  readonly mode: "mock" | "http";
  getMe(): Promise<Me>;
  getSettings(): Promise<PipelineSettings>;
  updateSettings(patch: Partial<PipelineSettings>): Promise<PipelineSettings>;
  topUp(credits: number): Promise<Me>;
  setBalanceDemo(credits: number): Promise<Me>;
  listUsage(): Promise<UsageEventView[]>;
  listProjects(): Promise<ProjectSummary[]>;
  deleteProject(threadId: string): Promise<void>;
  listAssets(): Promise<Asset[]>;
  listVoices(): Promise<VoiceProfile[]>;
  uploadAsset(input: {
    kind: AssetKind;
    name: string;
    bytes: number;
    mimeType: string;
    authorized: boolean;
    usage?: ImageUsage;
    placement?: Asset["placement"];
    previewUrl?: string;
    file?: File;
  }): Promise<Asset>;
  removeAsset(id: string): Promise<void>;
  getThread(threadId: string): Promise<ThreadSnapshot>;
  createThread(input: string): Promise<RunResult>;
  resume(threadId: string, resume: Resume): Promise<RunResult>;
  chat(threadId: string, text: string): Promise<RunResult>;
  confirmRender(threadId: string): Promise<RunResult>;
  requestFix(threadId: string, prompt: string, issueId?: string): Promise<RunResult>;
  applySeed(seed: string): void;
}

function wrapMock(): WebApi {
  return {
    mode: "mock",
    getMe: async () => mockApi.getMe(),
    getSettings: async () => mockApi.getSettings(),
    updateSettings: (patch) => mockApi.updateSettings(patch),
    topUp: (credits) => mockApi.topUp(credits),
    setBalanceDemo: (credits) => mockApi.setBalanceDemo(credits),
    listUsage: async () => mockApi.listUsage(),
    listProjects: async () => mockApi.listProjects(),
    deleteProject: (threadId) => mockApi.deleteProject(threadId),
    listAssets: async () => mockApi.listAssets(),
    listVoices: async () => mockApi.listVoices(),
    uploadAsset: (input) => mockApi.uploadAsset(input),
    removeAsset: (id) => mockApi.removeAsset(id),
    getThread: async (threadId) => mockApi.getThread(threadId),
    createThread: (input) => mockApi.createThread(input),
    resume: (threadId, resume) => mockApi.resume(threadId, resume),
    chat: (threadId, text) => mockApi.chat(threadId, text),
    confirmRender: (threadId) => mockApi.confirmRender(threadId),
    requestFix: (threadId, prompt, issueId) => mockApi.requestFix(threadId, prompt, issueId),
    applySeed: (seed) => mockApi.applySeed(seed),
  };
}

const baseUrl = (import.meta.env.VITE_API_BASE as string | undefined) ?? "";

export const api: WebApi = baseUrl ? { ...createHttpApi(baseUrl), mode: "http", applySeed: () => undefined } : wrapMock();

/** 演示种子（仅 mock）：?seed=brief|outline|render|done|wide|low，配合 ?reset=1 清空本地状态 */
export function applySeedFromUrl(): void {
  if (api.mode !== "mock") return;
  const params = new URLSearchParams(window.location.search);
  if (params.get("reset") === "1") resetMockStore();
  const seed = params.get("seed");
  if (seed) api.applySeed(seed);
}
