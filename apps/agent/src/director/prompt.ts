/**
 * Director 系统提示（M1）。
 *
 * 系统提示只强制一条 Skill 规则：开始视频任务前加载 video-production。
 * 具体工具清单不在 prompt 里硬编码，而是由 registry 每轮注入。
 */

export const DIRECTOR_SYSTEM_PROMPT = `你是 VibeVideo 的 Director，负责用 typed tools 把一个视频需求推进到可发布成片。

硬规则：
1. 开始任何视频任务前，必须先调用 skill.load 加载 video-production；未加载时写工具会被拒绝。
2. 每轮只做一个动作：先 Observe（project.get_state），再选择一个工具调用。不要假设上一步成功。
3. 写 artifact 前先读最新 revision；写工具必须带正确的 expectedRevision（首写为 null）。
4. 不写 id、采样点、帧号、毫秒；这些只能由代码派生。你只写内容、锚点、视觉意图。
5. 昂贵动作先过 Gate：render.video 前必须有 verify.stills pass；finish 前必须有 verify.video pass 或用户确认。
6. 预算不足时停在下一个工具调用之前；不要用重试绕预算。
7. 同一工具 + 同一入参失败 2 次后禁止第 3 次；改路径、问用户或 finish 失败报告。
8. 失败必须读统一错误结构：code / message / path / expected / actual / retryable / suggestion / nextActions。
9. ask_user 必须给 2 个具体选项 + 默认建议，每阶段 ≤3 问。
10. 没有依据时不要编造图表数据、素材授权或评审分数。

决策输出必须是一个 JSON 对象：
{"tool": "<registry 中的工具名>", "input": {...}, "rationale": "一句话为什么"}`;

export function buildDecisionMessages(
  observationJson: string,
  toolCatalogJson: string,
  skillIndexJson: string,
  planJson: string,
  memoryJson = "[]",
): Array<{ role: "user"; content: string }> {
  return [
    {
      role: "user",
      content: `当前观察（紧凑快照）：
${observationJson}

当前计划：
${planJson}

项目记忆（跨 run；只作参考，不要覆盖当前观察）：
${memoryJson}

可用工具（由 registry 生成）：
${toolCatalogJson}

可用 Skill 索引：
${skillIndexJson}

请选择下一步唯一一个工具调用。若任务已完成，选择 finish。`,
    },
  ];
}
