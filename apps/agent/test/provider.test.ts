import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import {
  LlmOutputError,
  OpenAICompatibleChatModel,
  StructuredOutputError,
  buildOpenCodeGoHeaders,
  createChatModelFromEnv,
  isOpenCodeGoEnv,
} from "../src/index.js";

const OutputSchema = z.strictObject({ value: z.number().int() });
const request = {
  system: "只输出 JSON",
  messages: [{ role: "user" as const, content: "给我一个整数" }],
  schema: OutputSchema,
  schemaName: "UnitOutput",
};

function completion(
  content: string,
  usage = { prompt_tokens: 100, completion_tokens: 20 },
  finishReason?: string,
) {
  return {
    choices: [{ message: { content }, ...(finishReason ? { finish_reason: finishReason } : {}) }],
    usage,
  };
}

function response(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("openai-compatible：发送 json_schema，并解析 usage", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return response(completion('{"value":42}'));
  }) as unknown as typeof fetch;

  const model = new OpenAICompatibleChatModel({
    baseUrl: "http://localhost:1234/v1/",
    apiKey: "sk-test",
    model: "unit-model",
    fetchImpl,
    pricingUsd: { inputPer1M: 1, outputPer1M: 2 },
  });

  const result = await model.complete(request);
  assert.equal(result.data.value, 42);
  assert.equal(result.usage.in, 100);
  assert.equal(result.usage.out, 20);
  assert.ok(Math.abs(result.usage.costUsd - 0.00014) < 1e-12);

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "http://localhost:1234/v1/chat/completions");
  const body = JSON.parse(String(calls[0]!.init.body));
  assert.equal(body.model, "unit-model");
  assert.equal(body.response_format.type, "json_schema");
  assert.equal(body.response_format.json_schema.strict, true);
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.messages[0].content, "只输出 JSON");
  const headers = calls[0]!.init.headers as Record<string, string>;
  assert.equal(headers.authorization, "Bearer sk-test");
});

test("json_schema 不被支持时回退 json_object", async () => {
  const bodies: unknown[] = [];
  let call = 0;
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    call += 1;
    if (call === 1) {
      return new Response("response_format json_schema is not supported", { status: 400 });
    }
    return response(completion('{"value":7}'));
  }) as unknown as typeof fetch;

  const model = new OpenAICompatibleChatModel({
    baseUrl: "http://localhost:1234/v1",
    model: "unit-model",
    fetchImpl,
  });

  const result = await model.complete(request);
  assert.equal(result.data.value, 7);
  assert.equal(call, 2);
  assert.equal((bodies[1] as { response_format: { type: string } }).response_format.type, "json_object");
});

test("非 JSON 内容和 schema 不匹配都会抛出可重试错误", async () => {
  const badJson = new OpenAICompatibleChatModel({
    baseUrl: "http://localhost:1234/v1",
    model: "unit-model",
    fetchImpl: (async () => response(completion("这不是 JSON"))) as unknown as typeof fetch,
  });
  await assert.rejects(() => badJson.complete(request), LlmOutputError);

  const badSchema = new OpenAICompatibleChatModel({
    baseUrl: "http://localhost:1234/v1",
    model: "unit-model",
    fetchImpl: (async () => response(completion('{"value":"x"}'))) as unknown as typeof fetch,
  });
  await assert.rejects(() => badSchema.complete(request), StructuredOutputError);
});

test("finish_reason=length 时错误信息指出 max_tokens 截断，并带 reasoning_content 线索", async () => {
  const model = new OpenAICompatibleChatModel({
    baseUrl: "http://localhost:1234/v1",
    model: "unit-model",
    fetchImpl: (async () =>
      response({
        choices: [
          {
            message: { content: "", reasoning_content: "先分析镜头，再决定图层……" },
            finish_reason: "length",
          },
        ],
        usage: { prompt_tokens: 2943, completion_tokens: 4096 },
      })) as unknown as typeof fetch,
  });

  await assert.rejects(
    () => model.complete({ ...request, maxTokens: 4096 }),
    (error: unknown) => {
      assert.ok(error instanceof LlmOutputError);
      assert.match(error.message, /模型返回空内容/u);
      assert.match(error.message, /finish_reason=length/u);
      assert.match(error.message, /max_tokens=4096/u);
      assert.match(error.message, /reasoning_content=/u);
      return true;
    },
  );
});

test("环境变量未配置时返回 null；配置后返回实例", () => {
  assert.equal(createChatModelFromEnv({}), null);
  const model = createChatModelFromEnv({
    AGENT_LLM_BASE_URL: "http://localhost:1234/v1",
    AGENT_LLM_MODEL: "unit-model",
  });
  assert.ok(model instanceof OpenAICompatibleChatModel);
});

test("OpenCode Go：自动识别并生成会话/客户端请求头", () => {
  assert.equal(
    isOpenCodeGoEnv({ AGENT_LLM_PROVIDER: "opencode-go" }),
    true,
  );
  assert.equal(
    isOpenCodeGoEnv({ AGENT_LLM_BASE_URL: "https://opencode.ai/zen/go/v1" }),
    true,
  );
  assert.equal(
    isOpenCodeGoEnv({ AGENT_LLM_BASE_URL: "https://opencode.ai/inference/go/openai/v1" }),
    true,
  );
  assert.equal(isOpenCodeGoEnv({ AGENT_LLM_BASE_URL: "https://api.example.com/v1" }), false);

  const headers = buildOpenCodeGoHeaders({
    AGENT_LLM_SESSION_ID: "sess_unit_test",
    AGENT_LLM_CLIENT: "vibe-video-test",
    AGENT_LLM_PROJECT_ID: "proj_test",
  });
  assert.equal(headers["x-opencode-session"], "sess_unit_test");
  assert.equal(headers["x-opencode-client"], "vibe-video-test");
  assert.equal(headers["x-opencode-project"], "proj_test");
  assert.equal(headers["user-agent"], "vibe-video/1.0");
  assert.equal(headers["HTTP-Referer"], "https://opencode.ai/");
});

test("OpenCode Go：AGENT_LLM_PROVIDER 缺省 base URL 时也能构造实例", () => {
  const model = createChatModelFromEnv({
    AGENT_LLM_PROVIDER: "opencode-go",
    AGENT_LLM_MODEL: "deepseek-v4-pro",
    OPENCODE_GO_API_KEY: "sk-test",
  });
  assert.ok(model instanceof OpenAICompatibleChatModel);
});

test("OpenCode Go：真实调用会带 session 头与 reasoning_effort", async () => {
  const originalFetch = globalThis.fetch;
  let capturedHeaders: Record<string, string> = {};
  let capturedBody: Record<string, unknown> = {};
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return response(completion('{"value":1}'));
  }) as unknown as typeof fetch;

  try {
    const model = createChatModelFromEnv({
      AGENT_LLM_PROVIDER: "opencode-go",
      AGENT_LLM_MODEL: "deepseek-v4.1-flash",
      OPENCODE_GO_API_KEY: "sk-test",
      AGENT_LLM_SESSION_ID: "sess_unit_test",
    });
    assert.ok(model instanceof OpenAICompatibleChatModel);
    const result = await model.complete(request);
    assert.equal(result.data.value, 1);
    assert.equal(capturedHeaders["x-opencode-session"], "sess_unit_test");
    assert.equal(capturedHeaders["x-opencode-client"], "vibe-video");
    assert.equal(capturedHeaders.authorization, "Bearer sk-test");
    assert.equal(capturedBody.reasoning_effort, "low");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
