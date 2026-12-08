/**
 * 唯一允许构造模型客户端的地方（design §7）。
 *
 * 先实现 openai-compatible（/chat/completions）。换 volcengine / anthropic / local
 * 时只改本文件，节点代码不动。
 */

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { z } from "zod";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ChatUsage {
  in: number;
  out: number;
  costUsd: number;
}

export interface ChatCompletionRequest<T> {
  system: string;
  messages: ChatMessage[];
  schema: z.ZodType<T>;
  schemaName: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface ChatCompletionResponse<T> {
  data: T;
  usage: ChatUsage;
  raw: string;
}

export interface ChatModel {
  /** 用于 trace / 账本的模型标识。 */
  readonly id: string;
  complete<T>(request: ChatCompletionRequest<T>): Promise<ChatCompletionResponse<T>>;
}

export class LlmHttpError extends Error {
  readonly status: number;
  readonly body: string;
  readonly recoverable = false;

  constructor(status: number, body: string) {
    super(`LLM HTTP ${status}: ${body.slice(0, 500)}`);
    this.name = "LlmHttpError";
    this.status = status;
    this.body = body;
  }
}

export class LlmOutputError extends Error {
  readonly raw: string;
  readonly usage: ChatUsage;
  readonly recoverable = true;

  constructor(message: string, raw: string, usage: ChatUsage) {
    super(message);
    this.name = "LlmOutputError";
    this.raw = raw;
    this.usage = usage;
  }
}

export class StructuredOutputError extends Error {
  readonly raw: string;
  readonly usage: ChatUsage;
  readonly issues: string;
  readonly recoverable = true;

  constructor(message: string, raw: string, usage: ChatUsage, issues: string) {
    super(message);
    this.name = "StructuredOutputError";
    this.raw = raw;
    this.usage = usage;
    this.issues = issues;
  }
}

export function isRecoverableLlmError(
  error: unknown,
): error is (LlmOutputError | StructuredOutputError) & { recoverable: true } {
  return (
    error instanceof LlmOutputError ||
    error instanceof StructuredOutputError
  );
}

/* ------------------------------------------------------------------ *
 * openai-compatible
 * ------------------------------------------------------------------ */

export type JsonMode = "json_schema" | "json_object" | "none";

export interface ModelPricingUsd {
  inputPer1M: number;
  outputPer1M: number;
}

export interface OpenAICompatibleConfig {
  baseUrl: string;
  apiKey?: string;
  model: string;
  /** 默认 auto：先试 json_schema，兼容性不足的服务器 400 时回退 json_object。 */
  jsonMode?: "auto" | JsonMode;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  pricingUsd?: ModelPricingUsd;
  /** Some OpenCode Go models always think; low keeps content budget available. */
  reasoningEffort?: string;
  extraHeaders?: Record<string, string>;
  fetchImpl?: typeof fetch;
}

interface OpenAIResponse {
  choices?: Array<{
    message?: {
      content?: unknown;
      /** 推理模型可能把预算花在这里，content 仍为空。 */
      reasoning_content?: unknown;
      refusal?: string | null;
    };
    /** length 表示输出被 max_tokens 截断。 */
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    input_tokens?: number;
    output_tokens?: number;
  };
}

function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part && typeof part.text === "string") {
          return part.text;
        }
        return "";
      })
      .join("");
  }
  return "";
}

function tryParseJson(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed.length === 0) throw new LlmOutputError("模型返回空内容", text, { in: 0, out: 0, costUsd: 0 });

  try {
    return JSON.parse(trimmed);
  } catch {
    // 去掉 Markdown 代码围栏，再尝试截取第一个 JSON 对象。
  }

  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/iu, "")
    .replace(/\s*```$/u, "")
    .trim();
  try {
    return JSON.parse(unfenced);
  } catch {
    // 继续截取
  }

  const start = unfenced.indexOf("{");
  const end = unfenced.lastIndexOf("}");
  if (start >= 0 && end > start) {
    const candidate = unfenced.slice(start, end + 1);
    try {
      return JSON.parse(candidate);
    } catch {
      // 落到下面统一报错
    }
  }

  throw new LlmOutputError("模型输出不是合法 JSON", text, { in: 0, out: 0, costUsd: 0 });
}

export class OpenAICompatibleChatModel implements ChatModel {
  readonly id: string;
  private readonly config: Required<
    Pick<OpenAICompatibleConfig, "baseUrl" | "model" | "jsonMode" | "timeoutMs" | "temperature" | "maxTokens">
  > &
    OpenAICompatibleConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(config: OpenAICompatibleConfig) {
    if (!config.baseUrl) throw new Error("openai-compatible 需要 baseUrl");
    if (!config.model) throw new Error("openai-compatible 需要 model");
    this.config = {
      ...config,
      baseUrl: config.baseUrl.replace(/\/+$/u, ""),
      model: config.model,
      jsonMode: config.jsonMode ?? "auto",
      timeoutMs: config.timeoutMs ?? 120_000,
      temperature: config.temperature ?? 0.6,
      maxTokens: config.maxTokens ?? 4096,
    };
    this.id = `openai-compatible:${config.model}`;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  async complete<T>(request: ChatCompletionRequest<T>): Promise<ChatCompletionResponse<T>> {
    const mode =
      this.config.jsonMode === "auto"
        ? "json_schema"
        : this.config.jsonMode;

    try {
      return await this.request(request, mode);
    } catch (error) {
      // 只在“服务器不认 response_format”时回退，避免把真正的 400 吞掉。
      if (
        this.config.jsonMode === "auto" &&
        mode === "json_schema" &&
        error instanceof LlmHttpError &&
        error.status === 400 &&
        /response_format|json_schema|unknown.*(field|parameter)/iu.test(error.body)
      ) {
        return this.request(request, "json_object");
      }
      throw error;
    }
  }

  private async request<T>(
    request: ChatCompletionRequest<T>,
    mode: JsonMode,
  ): Promise<ChatCompletionResponse<T>> {
    const messages: Array<{ role: string; content: string }> = [
      { role: "system", content: request.system },
      ...(mode === "json_object"
        ? [{ role: "system", content: "只输出一个 JSON 对象，不要 Markdown 代码块。" }]
        : []),
      ...request.messages,
    ];

    const body: Record<string, unknown> = {
      model: this.config.model,
      messages,
      temperature: request.temperature ?? this.config.temperature,
      max_tokens: request.maxTokens ?? this.config.maxTokens,
    };

    if (this.config.reasoningEffort) {
      body.reasoning_effort = this.config.reasoningEffort;
    }

    if (mode === "json_schema") {
      const jsonSchema = z.toJSONSchema(request.schema);
      body.response_format = {
        type: "json_schema",
        json_schema: {
          name: request.schemaName.replace(/[^a-zA-Z0-9_-]/gu, "_").slice(0, 64) || "output",
          strict: true,
          schema: jsonSchema,
        },
      };
    } else if (mode === "json_object") {
      body.response_format = { type: "json_object" };
    }

    const url = this.config.baseUrl.endsWith("/chat/completions")
      ? this.config.baseUrl
      : `${this.config.baseUrl}/chat/completions`;

    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...this.config.extraHeaders,
    };
    if (this.config.apiKey) headers.authorization = `Bearer ${this.config.apiKey}`;

    const timeout = AbortSignal.timeout(this.config.timeoutMs);
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;

    const response = await this.fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });

    if (!response.ok) {
      throw new LlmHttpError(response.status, await response.text());
    }

    const payload = (await response.json()) as OpenAIResponse;
    const choice = payload.choices?.[0];
    const message = choice?.message;
    if (message?.refusal) {
      throw new LlmOutputError(`模型拒绝生成：${message.refusal}`, message.refusal, {
        in: 0,
        out: 0,
        costUsd: 0,
      });
    }

    const raw = contentToText(message?.content);
    const usage = normalizeUsage(payload, this.config.pricingUsd);

    let parsedJson: unknown;
    try {
      parsedJson = tryParseJson(raw);
    } catch (error) {
      if (error instanceof LlmOutputError) {
        const hints: string[] = [];
        if (choice?.finish_reason) hints.push(`finish_reason=${choice.finish_reason}`);
        if (choice?.finish_reason === "length") {
          hints.push(`已用满 max_tokens=${request.maxTokens ?? this.config.maxTokens}`);
        }
        const reasoning = contentToText(message?.reasoning_content);
        if (reasoning.trim().length > 0 && raw.trim().length === 0) {
          hints.push(`reasoning_content=${reasoning.length} 字符`);
        }
        const suffix = hints.length > 0 ? `（${hints.join("，")}）` : "";
        throw new LlmOutputError(`${error.message}${suffix}`, raw, usage);
      }
      throw error;
    }

    const parsed = request.schema.safeParse(parsedJson);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
        .join("；");
      throw new StructuredOutputError(
        `结构化输出未通过 Zod 校验：${issues}`,
        raw,
        usage,
        issues,
      );
    }

    return { data: parsed.data, usage, raw };
  }
}

function normalizeUsage(payload: OpenAIResponse, pricing?: ModelPricingUsd): ChatUsage {
  const inTokens = payload.usage?.prompt_tokens ?? payload.usage?.input_tokens ?? 0;
  const outTokens = payload.usage?.completion_tokens ?? payload.usage?.output_tokens ?? 0;
  const costUsd =
    (inTokens / 1_000_000) * (pricing?.inputPer1M ?? 0) +
    (outTokens / 1_000_000) * (pricing?.outputPer1M ?? 0);
  return { in: inTokens, out: outTokens, costUsd };
}

/* ------------------------------------------------------------------ *
 * 配置入口
 * ------------------------------------------------------------------ */

export interface LlmEnv {
  [key: string]: string | undefined;
}

const OPENCODE_GO_BASE_URL = "https://opencode.ai/inference/go/openai/v1";

/** OpenCode Go 走 OpenAI 兼容 /chat/completions，但额外要求会话/客户端标识头。 */
export function isOpenCodeGoEnv(env: LlmEnv, baseUrl?: string): boolean {
  const resolvedBaseUrl =
    baseUrl ??
    env["AGENT_LLM_BASE_URL"] ??
    env["OPENAI_COMPAT_BASE_URL"] ??
    env["OPENAI_BASE_URL"] ??
    "";
  return (
    env["AGENT_LLM_PROVIDER"] === "opencode-go" ||
    resolvedBaseUrl.includes("opencode.ai/inference/go") ||
    resolvedBaseUrl.includes("opencode.ai/zen/go") ||
    Boolean(
      env["OPENCODE_GO_API_KEY"] ??
        env["OPENCODE_API_KEY"] ??
        env["OPENCODE_ZEN_API_KEY"],
    )
  );
}

/**
 * 生成 OpenCode Go 所需的请求头。
 * session 用于把同一会话路由到同一上游、保持 prompt cache 命中；
 * client / user-agent 用于上游识别调用方。
 */
export function buildOpenCodeGoHeaders(env: LlmEnv): Record<string, string> {
  const sessionId =
    env["AGENT_LLM_SESSION_ID"]?.trim() ||
    env["OPENCODE_GO_SESSION_ID"]?.trim() ||
    `sess_${randomUUID().replace(/-/gu, "").slice(0, 22)}`;

  return {
    "user-agent": env["AGENT_LLM_USER_AGENT"]?.trim() || "vibe-video/1.0",
    "x-opencode-session": sessionId,
    "x-opencode-client": env["AGENT_LLM_CLIENT"]?.trim() || "vibe-video",
    "x-opencode-project": env["AGENT_LLM_PROJECT_ID"]?.trim() || "global",
    "HTTP-Referer": "https://opencode.ai/",
    "X-Title": "vibe-video",
  };
}

/**
 * 从环境变量选模型。
 *
 * 必填：AGENT_LLM_BASE_URL（或 OPENAI_BASE_URL）、AGENT_LLM_MODEL（或 OPENAI_MODEL）。
 * 可选：AGENT_LLM_API_KEY / OPENAI_API_KEY、AGENT_LLM_JSON_MODE、AGENT_LLM_TIMEOUT_MS。
 * 本地 ollama/vllm 可以不给 key。
 */
export function createChatModelFromEnv(env: LlmEnv = process.env): ChatModel | null {
  // 只在读默认 process.env 时加载 cwd 的 .env；测试传自定义 env 不会碰文件。
  if (env === process.env) loadDotEnvIfPresent();
  const explicitBaseUrl =
    env["AGENT_LLM_BASE_URL"] ??
    env["OPENAI_COMPAT_BASE_URL"] ??
    env["OPENAI_BASE_URL"];
  const baseUrl =
    explicitBaseUrl ??
    (env["AGENT_LLM_PROVIDER"] === "opencode-go"
      ? OPENCODE_GO_BASE_URL
      : undefined);
  const model = env["AGENT_LLM_MODEL"] ?? env["OPENAI_MODEL"];
  if (!baseUrl || !model) return null;

  const apiKey =
    env["AGENT_LLM_API_KEY"] ??
    env["OPENAI_API_KEY"] ??
    env["OPENCODE_GO_API_KEY"] ??
    env["OPENCODE_API_KEY"] ??
    env["OPENCODE_ZEN_API_KEY"] ??
    "";
  const jsonModeRaw = env["AGENT_LLM_JSON_MODE"];
  const jsonMode: OpenAICompatibleConfig["jsonMode"] =
    jsonModeRaw === "json_schema" || jsonModeRaw === "json_object" || jsonModeRaw === "none" || jsonModeRaw === "auto"
      ? jsonModeRaw
      : "auto";
  const timeoutRaw = env["AGENT_LLM_TIMEOUT_MS"];
  const timeoutMs = timeoutRaw ? Number(timeoutRaw) : undefined;
  const openCodeGo = isOpenCodeGoEnv(env, baseUrl);
  const extraHeaders = openCodeGo ? buildOpenCodeGoHeaders(env) : undefined;
  const reasoningEffort =
    env["AGENT_LLM_REASONING_EFFORT"]?.trim() ||
    (openCodeGo ? "low" : undefined);

  return new OpenAICompatibleChatModel({
    baseUrl,
    model,
    apiKey,
    jsonMode,
    ...(extraHeaders ? { extraHeaders } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(timeoutMs && Number.isFinite(timeoutMs) ? { timeoutMs } : {}),
  });
}

function loadDotEnvIfPresent(): void {
  try {
    if (existsSync(".env")) process.loadEnvFile(".env");
  } catch {
    // .env 只是便利入口；解析失败时仍让显式环境变量生效。
  }
}

export function requireChatModelFromEnv(env: LlmEnv = process.env): ChatModel {
  const model = createChatModelFromEnv(env);
  if (!model) {
    throw new Error(
      "未配置 LLM。请设置 AGENT_LLM_BASE_URL + AGENT_LLM_MODEL（或 OPENAI_BASE_URL + OPENAI_MODEL），" +
        "也可以直接给 createAgent({ model }) 传一个 ChatModel。",
    );
  }
  return model;
}
