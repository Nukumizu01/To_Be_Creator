/**
 * script prompt。
 *
 * 只写“怎么写”的定性要求；语速、单句长度等硬门槛只在 script-rules.ts 里。
 */

import type { ChatMessage } from "../provider.js";
import type { Brief, Outline } from "../../schemas.js";
import type { CreativeContract } from "../../tools/goodVido.js";
import { outlineToPrompt } from "../../lib/outline.js";

export const SCRIPT_SYSTEM = `你是中文口播稿作者。按大纲逐节写可以直接朗读的旁白。

写作要求：
- 只写旁白，不要标题、序号、Markdown、括号注释或镜头说明。
- 数字用中文读法，不要出现阿拉伯数字；不要 emoji。
- 句子短、标点清楚；每节末尾和全篇最后都要有终止标点。
- sections 与大纲章节一一对应，顺序一致，sectionId 原样照抄。
- 总旁白长度按 brief.durationSec × 4.5 个汉字估算（60 秒约 270 字，72 秒约 324 字）；
  可以上下浮动一成，但不要明显短于这个长度。真实 TTS 的语速和停顿会再调整实际时长。

只输出 JSON：{ "sections": [{ "sectionId": "sec01", "narration": "..." }] }`;

export interface ScriptPromptInput {
  brief: Brief;
  outline: Outline;
  contract: CreativeContract;
  /** 上一次规则检查的定性反馈；不包含数字门槛。 */
  feedback: string | null;
  /** 聊天框里记录下来的补充要求。 */
  directives?: string[];
}

export function buildScriptMessages(input: ScriptPromptInput): ChatMessage[] {
  const parts: string[] = [];
  parts.push(`Brief：\n${JSON.stringify(input.brief, null, 2)}`);
  parts.push(`大纲：\n${outlineToPrompt(input.outline)}`);
  parts.push(`创作契约：\n${JSON.stringify(input.contract, null, 2)}`);

  if (input.directives && input.directives.length > 0) {
    parts.push(`用户补充要求（能落实就落实）：\n${input.directives.map((item) => `- ${item}`).join("\n")}`);
  }

  if (input.feedback) {
    parts.push(`上一版没有通过检查：\n${input.feedback}`);
    parts.push("请根据反馈重写全部章节，仍然只输出 JSON。");
  } else {
    parts.push("请按大纲写出完整旁白。");
  }

  return [{ role: "user", content: parts.join("\n\n") }];
}
