import assert from "node:assert/strict";
import { test } from "node:test";
import { mockApi, resetMockStore } from "../src/lib/api/mock.ts";

/** 这些测试跑在 node 里：mock 检测不到 localStorage，自动走内存。 */

/** 新会话先讨论；这里用一句「开始生成」进入 brief 确认。 */
async function startThread(input: string) {
  const created = await mockApi.createThread(input);
  assert.equal(created.interrupt?.kind, "discuss");
  const confirmed = await mockApi.resume(created.thread.id, {
    kind: "discuss",
    text: "开始生成",
    start: true,
    idempotencyKey: `d_${created.thread.id}`,
  });
  assert.equal(confirmed.interrupt?.kind, "confirm_brief");
  return { created, confirmed, threadId: created.thread.id };
}

test("首轮先讨论：给出 ≤3 个问题，问清楚后才进入确认卡", async () => {
  resetMockStore();
  const result = await mockApi.createThread("雨夜的小镇车站，一个女孩等一封迟到的信。");
  assert.equal(result.status, "interrupt");
  assert.equal(result.interrupt?.kind, "discuss");
  if (result.interrupt?.kind !== "discuss") return;
  assert.ok(result.interrupt.questions.length > 0);
  assert.ok(result.interrupt.questions.length <= 3);
  for (const question of result.interrupt.questions) {
    assert.equal(question.options.length, 2);
    assert.notEqual(question.options[0], question.options[1]);
  }
  assert.ok(result.thread.messages.some((message) => message.usage));

  const confirmed = await mockApi.resume(result.thread.id, {
    kind: "discuss",
    text: "开始生成",
    start: true,
    idempotencyKey: "d_start",
  });
  assert.equal(confirmed.interrupt?.kind, "confirm_brief");
});

test("明确说「开始生成」会跳过讨论，直接到需求确认", async () => {
  resetMockStore();
  const result = await mockApi.createThread("雨夜的车站，直接开始生成");
  assert.equal(result.interrupt?.kind, "confirm_brief");
});

test("brief 确认后进入第二个确认点，拒绝则留在需求", async () => {
  resetMockStore();
  const { threadId } = await startThread("文件名与封面，一条六十秒的短片");

  const revised = await mockApi.resume(threadId, {
    kind: "brief",
    approved: false,
    edits: { tone: "轻快一点" },
    idempotencyKey: "k_revise",
  });
  assert.equal(revised.interrupt?.kind, "confirm_brief");
  assert.equal(revised.thread.brief?.tone, "轻快一点");

  const approved = await mockApi.resume(threadId, { kind: "brief", approved: true, idempotencyKey: "k_approve" });
  assert.equal(approved.interrupt?.kind, "confirm_outline");
  assert.ok(approved.thread.outline);
  const totalSeconds = approved.thread.outline!.sections.reduce((sum, section) => sum + section.durationSec, 0);
  assert.equal(totalSeconds, approved.thread.brief!.durationSec);
});

test("大纲确认后进入第三个确认点（渲染中），并扣掉写稿与分镜的费用", async () => {
  resetMockStore();
  const { threadId } = await startThread("一段关于海边黄昏的短片");
  await mockApi.resume(threadId, { kind: "brief", approved: true, idempotencyKey: "k1" });
  const before = mockApi.getMe().credits;
  const rendering = await mockApi.resume(threadId, { kind: "outline", approved: true, idempotencyKey: "k2" });
  assert.equal(rendering.interrupt?.kind, "await_render");
  assert.equal(rendering.thread.status, "rendering");
  assert.ok(mockApi.getMe().credits < before);
  assert.ok(mockApi.listUsage().some((event) => event.stage === "shots"));
});

test("同一个 idempotencyKey 重放不会重复扣费", async () => {
  resetMockStore();
  const { threadId } = await startThread("重放测试");
  await mockApi.resume(threadId, { kind: "brief", approved: true, idempotencyKey: "same-key" });
  const afterFirst = mockApi.getMe().credits;
  await mockApi.resume(threadId, { kind: "brief", approved: true, idempotencyKey: "same-key" });
  assert.equal(mockApi.getMe().credits, afterFirst);
});

test("余额不足时停在原地：状态不变、草稿保留、返回 required/balance", async () => {
  resetMockStore();
  const { threadId } = await startThread("余额不足演示");
  await mockApi.setBalanceDemo(1);

  const before = mockApi.getThread(threadId);
  const result = await mockApi.resume(threadId, { kind: "brief", approved: true, idempotencyKey: "k_low" });
  assert.equal(result.status, "insufficient");
  assert.ok((result.required ?? 0) > (result.balance ?? 0));
  assert.equal(result.thread.messages.length, before.messages.length);
  const pending = result.thread.messages.find((message) => message.interruptState === "pending");
  assert.equal(pending?.interrupt?.kind, "confirm_brief");
  assert.equal(pending?.blocked?.required, result.required);
  assert.equal(mockApi.getThread(threadId).brief?.topic, before.brief?.topic);

  // 充值后同一份 resume 可以续跑
  await mockApi.topUp(100);
  const resumed = await mockApi.resume(threadId, { kind: "brief", approved: true, idempotencyKey: "k_low" });
  assert.equal(resumed.interrupt?.kind, "confirm_outline");
});

test("成片确认后状态收尾，pending 确认点全部折叠", async () => {
  resetMockStore();
  mockApi.applySeed("render");
  const snapshot = mockApi.getThread("th_rain_neon");
  assert.equal(snapshot.spec?.chapters[0]?.shots.length, 12);
  assert.ok(snapshot.issues.length > 0);
  const done = await mockApi.confirmRender("th_rain_neon");
  assert.equal(done.thread.status, "done");
  assert.ok(done.thread.messages.every((message) => message.interruptState !== "pending"));
});

test("9:16 成片带 storyboard@1 与静帧 Issue；16:9 保持旧路径", () => {
  resetMockStore();
  mockApi.applySeed("render");
  const portrait = mockApi.getThread("th_rain_neon");
  assert.ok(portrait.storyboard, "9:16 应返回 storyboard");
  assert.equal(portrait.storyboard!.shots.length, 12);
  assert.ok(portrait.storyboard!.shots.every((shot) => shot.stills.length === 3));
  assert.ok(portrait.storyboard!.shots.every((shot) => shot.block !== "missing"));
  assert.ok(portrait.issues.some((issue) => issue.stage === "still"));

  resetMockStore();
  mockApi.applySeed("wide");
  const wide = mockApi.getThread("th_rain_neon");
  assert.equal(wide.storyboard, null);
});

test("删除项目：列表移除，会话不再可取", async () => {
  resetMockStore();
  mockApi.applySeed("render");
  const project = mockApi.listProjects().find((item) => item.threadId === "th_rain_neon");
  assert.ok(project, "种子项目应存在");

  await mockApi.deleteProject("th_rain_neon");

  assert.equal(
    mockApi.listProjects().some((item) => item.threadId === "th_rain_neon"),
    false,
  );
  assert.throws(() => mockApi.getThread("th_rain_neon"));
});

test("上传素材记录授权与用途，移除后列表清空", async () => {
  resetMockStore();
  const asset = await mockApi.uploadAsset({
    kind: "image",
    name: "station.png",
    bytes: 2048,
    mimeType: "image/png",
    authorized: true,
    usage: "reference",
  });
  assert.equal(asset.authorized, true);
  assert.equal(asset.usage, "reference");
  assert.equal(mockApi.listAssets().length, 1);
  await mockApi.removeAsset(asset.id);
  assert.equal(mockApi.listAssets().length, 0);
});
