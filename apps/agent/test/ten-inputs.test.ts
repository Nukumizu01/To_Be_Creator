import assert from "node:assert/strict";
import test from "node:test";
import { MockLedger, checkScript, createAgent } from "../src/index.js";
import { createScenarioModel, SCENARIOS } from "./fixtures/scenarios.js";

interface Row {
  id: string;
  durationSec: number;
  questions: number;
  outlineSections: number;
  scriptAttempts: number;
  hanChars: number;
  charsPerSecond: number;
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
    const agent = createAgent({ model, ledger });
    const threadId = `ten_${scenario.id}`;

    const first = await agent.run({ threadId, input: scenario.input });
    assert.equal(first.status, "interrupt", `${scenario.id}: 应停在 brief 确认`);
    if (first.interrupt?.kind !== "confirm_brief") {
      throw new Error(`${scenario.id}: 第一个 interrupt 不是 confirm_brief`);
    }

    const questions = first.interrupt.questions.length;
    assert.ok(questions <= 3, `${scenario.id}: 提问数超过 3`);
    assert.deepEqual(first.state.briefDraft, scenario.brief, `${scenario.id}: brief 默认值不符`);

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

    const afterOutline = await agent.resume({
      threadId,
      resume: {
        kind: "outline",
        approved: true,
        idempotencyKey: `outline_${scenario.id}`,
      },
    });

    assert.equal(afterOutline.status, "completed", `${scenario.id}: 应完成 script`);
    assert.equal(afterOutline.state.abortReason, null, `${scenario.id}: 不应 abort`);
    assert.ok(afterOutline.state.script, `${scenario.id}: 应有 script`);

    const script = afterOutline.state.script!;
    const checked = checkScript(script.text, script.targetDurationSec);
    assert.equal(checked.ok, true, `${scenario.id}: 五条规则未通过：${checked.issues.map((i) => i.code).join(",")}`);
    assert.equal(script.sections.length, outline.sections.length);
    assert.equal(script.title, outline.title);

    assert.ok(ledger.chargeCount > 0, `${scenario.id}: 应有扣费记录`);
    assert.ok(afterOutline.state.budget.llmCalls <= 160);
    assert.ok(afterOutline.state.budget.turns <= 40);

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
  console.log("| # | scenario | 时长s | 提问数 | 大纲节数 | script尝试 | 汉字 | 字/秒 | LLM调用 | 扣费 |");
  console.log("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|");
  rows.forEach((row, index) => {
    console.log(
      `| ${index + 1} | ${row.id} | ${row.durationSec} | ${row.questions} | ${row.outlineSections} | ${row.scriptAttempts} | ${row.hanChars} | ${row.charsPerSecond} | ${row.llmCalls} | ${row.charged} |`,
    );
  });
  console.log(
    `平均提问：${averageQuestions.toFixed(2)}；schema 通过率：${(schemaPassRate * 100).toFixed(1)}%（${schemaCalls} 次调用，${schemaFailures} 次失败）\n`,
  );
});
