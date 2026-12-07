/**
 * 需求确认前的完整文稿预览。
 *
 * 不是最终的 sections Script，也不参与 TTS/对齐；只用于在确认需求前
 * 让用户以纯文本看到“这条视频大概会怎么讲”。
 */

import type { ChatMessage } from "../provider.js";
import type { Brief } from "../../schemas.js";

export const SCRIPT_PREVIEW_SYSTEM = `你是中文短视频编导。根据 Brief 和用户补充要求，写一版完整的口播文稿。

要求：
- 纯文本，分段；不要标题、序号、Markdown、括号注释或镜头说明。
- 数字用中文读法，不要出现阿拉伯数字；不要 emoji。
- 句子短、标点清楚，适合直接朗读。
- 按 brief.durationSec × 4 个汉字估算总长度（六十秒约二百四十字），不要明显超长。
- 文稿要覆盖主题、核心信息和收束，不要只写开场。
- 不要写“接下来我将生成”之类的话。

只输出 JSON：{ "title": "文稿标题", "text": "完整口播文稿" }`;

export function buildScriptPreviewMessages(
  brief: Brief,
  directives: readonly string[] = [],
): ChatMessage[] {
  const parts = [`Brief：\n${JSON.stringify(brief, null, 2)}`];
  if (directives.length > 0) {
    parts.push(`用户补充要求：\n${directives.map((item) => `- ${item}`).join("\n")}`);
  }
  parts.push("请输出完整口播文稿。只输出 JSON。");
  return [{ role: "user", content: parts.join("\n\n") }];
}
