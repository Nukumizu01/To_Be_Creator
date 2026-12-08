import assert from "node:assert/strict";
import test from "node:test";
import { parseSpec } from "@video/spec";
import { MockLedger, checkScript, createAgent } from "../src/index.js";
import { createScenarioModel, SCENARIOS } from "./fixtures/scenarios.js";
import { createFixtureAlignTool, makeTempAssetDir } from "./fixtures/spec-fixture.js";
import { resumeRenderDone, startFromDiscuss } from "./helpers.js";

interface Row {
  id: string;
  durationSec: number;
  questions: number;
  outlineSections: number;
  scriptAttempts: number;
  hanChars: number;
  charsPerSecond: number;
  segments: number;
  words: number;
  shots: number;
  specDurationMs: number;
  llmCalls: number;
  charged: number;
}

test("10 条不同输入：平均提问 ≤2.5，稿件全部通过五条规则", async () => {
  const rows: Row[] = [];
  let schemaCalls = 0;
  let schemaFailures = 0;

  for (const scenario of SCENARIOS) {
    const model = createScenarioModel(scenario);
    const ledger = new MockLedger({ initialBalance: 1000 });
    const agent = createAgent({
      model,
      ledger,
      tools: { align: createFixtureAlignTool() },
      assetDir: makeTempAssetDir(`ten-${scenario.id}-`),
    });
    const threadId = `ten_${scenario.id}`;

    const first = await agent.run({ threadId, input: scenario.input });
    assert.equal(first.status, "interrupt", `${scenario.id}: 首轮应停在讨论`);
    if (first.interrupt?.kind !== "discuss") {
      throw new Error(`${scenario.id}: 第一个 interrupt 不是 discuss`);
    }

    const brief = await startFromDiscuss(agent, threadId);
    assert.equal(brief.status, "interrupt", `${scenario.id}: 应停在 brief 确认`);
    if (brief.interrupt?.kind !== "confirm_brief") {
      throw new Error(`${scenario.id}: 讨论后不是 confirm_brief`);
    }

    const questions = brief.interrupt.questions.length;
    assert.ok(questions <= 3, `${scenario.id}: 提问数超过 3`);
    assert.deepEqual(brief.state.briefDraft, scenario.brief, `${scenario.id}: brief 默认值不符`);

    const afterBrief = await agent.resume({
      threadId,
      resume: {
        kind: "brief",
        approved: true,
        idempotencyKey: `brief_${scenario.id}`,
      },
    });
    assert.equal(afterBrief.status, "interrupt", `${scenario.id}: 应停在 outline 确认`);
    if (afterBrief.interrupt?.kind !== "confirm_outline") {
      throw new Error(`${scenario.id}: 第二个 interrupt 不是 confirm_outline`);
    }

    const outline = afterBrief.interrupt.outline;
    const outlineTotal = outline.sections.reduce((sum, section) => sum + section.durationSec, 0);
    assert.equal(outlineTotal, scenario.brief.durationSec, `${scenario.id}: 大纲时长必须精确闭合`);
    assert.deepEqual(afterBrief.state.brief, scenario.brief, `${scenario.id}: 确认后的 brief 不符`);

    let afterOutline = await agent.resume({
      threadId,
      resume: {
        kind: "outline",
        approved: true,
        idempotencyKey: `outline_${scenario.id}`,
      },
    });
    if (afterOutline.interrupt?.kind === "await_render" && afterOutline.spec) {
      afterOutline = await resumeRenderDone(agent, threadId, afterOutline.spec);
    }

    assert.equal(afterOutline.status, "completed", `${scenario.id}: 应完成全图`);
    assert.equal(afterOutline.state.abortReason, null, `${scenario.id}: 不应 abort`);
    assert.equal(afterOutline.state.specStatus, "timed", `${scenario.id}: spec 应为 timed`);
    assert.ok(afterOutline.state.script, `${scenario.id}: 应有 script`);
    assert.ok(afterOutline.spec, `${scenario.id}: 应产出 timed VideoSpec`);

    const script = afterOutline.state.script!;
    const checked = checkScript(script.text, script.targetDurationSec);
    assert.equal(checked.ok, true, `${scenario.id}: 五条规则未通过：${checked.issues.map((i) => i.code).join(",")}`);
    assert.equal(script.sections.length, outline.sections.length);
    assert.equal(script.title, outline.title);

    const spec = parseSpec(afterOutline.spec);
    const chapter = spec.chapters[0]!;
    assert.equal(spec.status, "timed");
    assert.equal(chapter.script.text, script.text, `${scenario.id}: spec.Script.text 必须等于稿件`);
    assert.ok(chapter.measurement.words.length > 0);
    assert.ok(chapter.shots.length > 0);
    assert.ok(chapter.shots.every((shot) => shot.durationInFrames > 0));
    assert.ok(afterOutline.state.specSummary, `${scenario.id}: 应有 specSummary`);

    assert.ok(ledger.chargeCount > 0, `${scenario.id}: 应有扣费记录`);
    assert.ok(afterOutline.state.budget.llmCalls <= 160);
    assert.ok(afterOutline.state.budget.turns <= 40);
    assert.ok(afterOutline.state.budget.ttsCalls <= 1200);

    schemaCalls += model.calls.length;
    schemaFailures += model.structuredFailures + model.outputParseFailures;

    rows.push({
      id: scenario.id,
      durationSec: scenario.brief.durationSec,
      questions,
      outlineSections: outline.sections.length,
      scriptAttempts: script.sections.length > 0 ? afterOutline.state.scriptAttempts : 0,
      hanChars: script.totalHanChars,
      charsPerSecond: Number(script.charsPerSecond.toFixed(2)),
      segments: chapter.script.segments.length,
      words: chapter.measurement.words.length,
      shots: chapter.shots.length,
      specDurationMs: afterOutline.state.specSummary!.durationMs,
      llmCalls: afterOutline.state.budget.llmCalls,
      charged: ledger.chargeCount,
    });
  }

  const averageQuestions =
    rows.reduce((sum, row) => sum + row.questions, 0) / rows.length;
  assert.ok(averageQuestions <= 2.5, `平均提问 ${averageQuestions} 超过 2.5`);

  const schemaPassRate = schemaCalls === 0 ? 0 : (schemaCalls - schemaFailures) / schemaCalls;
  assert.equal(schemaPassRate, 1, "10 条输入的最终结构化输出应 100% 通过");

  // 验收表：测试输出里可直接抄进回报。
  console.log("\n10 条输入验收表");
  console.log("| # | scenario | 目标s | 提问 | 大纲节 | 稿件尝试 | 汉字 | 字/秒 | 段 | 词 | 镜 | spec时长s | LLM | 扣费 |");
  console.log("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  rows.forEach((row, index) => {
    console.log(
      `| ${index + 1} | ${row.id} | ${row.durationSec} | ${row.questions} | ${row.outlineSections} | ${row.scriptAttempts} | ${row.hanChars} | ${row.charsPerSecond} | ${row.segments} | ${row.words} | ${row.shots} | ${(row.specDurationMs / 1000).toFixed(2)} | ${row.llmCalls} | ${row.charged} |`,
    );
  });
  console.log(
    `平均提问：${averageQuestions.toFixed(2)}；schema 通过率：${(schemaPassRate * 100).toFixed(1)}%（${schemaCalls} 次调用，${schemaFailures} 次失败）\n`,
  );
});
