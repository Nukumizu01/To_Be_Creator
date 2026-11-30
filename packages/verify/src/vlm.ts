/**
 * VLM 六维评分：OpenAI 兼容的 /chat/completions + 图片 base64。
 *
 * 只认环境变量 / CLI 显式传入的凭证，不读 localStorage、不写回任何文件；
 * 没凭证时返回 status=skipped，报告里明确写「未评分」，不拿启发式分数冒充 VLM。
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { buildRubricPrompt, emptyVlm, parseVlmResponse, type RubricPromptInput } from "./rubric";
import type { VlmResult } from "./types";

export interface VlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
}

export interface VlmConfigSource {
  baseUrl?: string | undefined;
  apiKey?: string | undefined;
  model?: string | undefined;
}

export function loadVlmConfig(env: NodeJS.ProcessEnv = process.env, overrides: VlmConfigSource = {}): VlmConfig | null {
  const baseUrl =
    overrides.baseUrl ??
    env["VERIFY_LLM_BASE_URL"] ??
    env["OPENAI_BASE_URL"] ??
    env["AGENT_LLM_BASE_URL"] ??
    "";
  const apiKey =
    overrides.apiKey ?? env["VERIFY_LLM_API_KEY"] ?? env["OPENAI_API_KEY"] ?? env["AGENT_LLM_API_KEY"] ?? "";
  const model = overrides.model ?? env["VERIFY_LLM_MODEL"] ?? env["AGENT_LLM_MODEL"] ?? "";
  if (!baseUrl || !model) return null;
  return {
    baseUrl: baseUrl.replace(/\/+$/, ""),
    apiKey,
    model,
    timeoutMs: Number(env["VERIFY_LLM_TIMEOUT_MS"] ?? 120_000),
  };
}

function imageDataUrl(file: string): string {
  const extension = path.extname(file).toLowerCase();
  const mime = extension === ".png" ? "image/png" : "image/jpeg";
  return `data:${mime};base64,${readFileSync(file).toString("base64")}`;
}

interface ChatResponse {
  choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

function messageText(response: ChatResponse): string {
  const content = response.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part.text === "string" ? part.text : ""))
      .join("")
      .trim();
  }
  return "";
}

export interface ScoreInput extends RubricPromptInput {
  images: string[];
}

export async function scoreWithVlm(config: VlmConfig, input: ScoreInput): Promise<VlmResult> {
  const started = Date.now();
  const prompt = buildRubricPrompt(input);
  const content = [
    { type: "text", text: prompt },
    ...input.images.map((file) => ({ type: "image_url", image_url: { url: imageDataUrl(file) } })),
  ];

  const body = {
    model: config.model,
    temperature: 0.2,
    max_tokens: 1200,
    messages: [
      {
        role: "system",
        content:
          "你是严格但公平的短视频评审。只输出 JSON。评分必须落在锚点上，理由必须引用你实际看到的画面或给定的实测数字。",
      },
      { role: "user", content },
    ],
  };

  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    try {
      const response = await fetch(`${config.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await response.text();
      if (!response.ok) {
        throw new Error(`LLM HTTP ${response.status}: ${text.slice(0, 400)}`);
      }
      const json = JSON.parse(text) as ChatResponse;
      const parsed = parseVlmResponse(messageText(json));
      return {
        status: "ok",
        model: config.model,
        scores: parsed.scores,
        total: parsed.total,
        verdict: parsed.verdict,
        summary: parsed.summary,
        ms: Date.now() - started,
        usage: {
          in: json.usage?.prompt_tokens ?? 0,
          out: json.usage?.completion_tokens ?? 0,
        },
      };
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 1500));
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    ...emptyVlm("failed", lastError?.message ?? "未知错误"),
    model: config.model,
    ms: Date.now() - started,
  };
}
