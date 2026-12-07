/**
 * outline prompt。
 *
 * 创作契约（三层时间轴 / ASL / 常见死法）来自工具，是硬约束；
 * 这里不写时长缩放规则，也不写任何通过阈值。
 */

import type { ChatMessage } from "../provider.js";
import type { Brief, Outline, OutlinePatch } from "../../schemas.js";
import type { CreativeContract } from "../../tools/goodVido.js";

export const OUTLINE_SYSTEM = `你是中文知识科普视频的策划。

根据 Brief 和创作契约写一份分节大纲：
- 按契约的三层时间轴安排顺序，开场尽快给出主题或反常识结论。
- 每节只推进一个信息增量，要点具体、短、可口播。
- 每节至少一个要点，不要写成长段落。
- durationSec 是你对每节时长的相对估计；装配器会按比例缩放到目标总时长，不用自己凑总和。

只输出 JSON，字段为 title 和 sections；每个 section 包含 title、points、durationSec。`;

export interface OutlinePromptInput {
  brief: Brief;
  contract: CreativeContract;
  previousOutline: Outline | null;
  edits: OutlinePatch | null;
  revision: number;
  /** 聊天框里记录下来的补充要求（例如“第二镜慢一点”）。 */
  directives?: string[];
}

export function buildOutlineMessages(input: OutlinePromptInput): ChatMessage[] {
  const parts: string[] = [];
  parts.push(`Brief：\n${JSON.stringify(input.brief, null, 2)}`);
  parts.push(`创作契约：\n${JSON.stringify(input.contract, null, 2)}`);
  parts.push(`这是第 ${input.revision} 次生成大纲。`);

  if (input.directives && input.directives.length > 0) {
    parts.push(`用户补充要求（能落实就落实，不要忽略）：\n${input.directives.map((item) => `- ${item}`).join("\n")}`);
  }

  if (input.previousOutline) {
    parts.push(`上一版大纲：\n${JSON.stringify(input.previousOutline, null, 2)}`);
  }

  if (input.edits) {
    parts.push(`用户的修改意见：\n${JSON.stringify(input.edits, null, 2)}`);
    parts.push("请输出一版新的完整大纲：保留没有被修改的部分，认真落实修改意见，不要只返回改动章节。");
  } else {
    parts.push("请输出一版完整大纲。");
  }

  return [{ role: "user", content: parts.join("\n\n") }];
}
