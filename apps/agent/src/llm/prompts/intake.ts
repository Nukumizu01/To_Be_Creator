/**
 * intake prompt。
 *
 * 不写预算数字、不写通过阈值；只描述字段与“问最关键的缺失信息”。
 */

import type { ChatMessage } from "../provider.js";
import type { DiscussionTurn } from "../../state.js";

export const INTAKE_SYSTEM = `你是一个中文短视频创作助理，只做需求整理，不闲聊、不写稿。

把用户的话整理成四个字段：
- topic：用户想讲的主题；说不清就留空字符串。
- durationSec：目标时长（整数秒）；没说就填 null。
- tone：口吻/语气；没说就填 null。
- audience：目标受众；没说就填 null。

用户可能已经和助手来回讨论过几轮。要把「最初需求」和「后续补充」合起来理解：
后续对话里明确过的信息必须填上，不要重复追问。

missing：把所有为空/未说的字段名列出来，必须和空字段严格一致。
questions：只问 missing 里的字段，优先问主题；每个问题给两个具体、互斥的建议选项。
reply：用一句自然中文回应用户（不超过 60 字），可以复述你理解到的信息或指出还缺什么；
不要承诺马上开始生成，不要编造用户没说的主题。
不要追问已经明确的信息，也不要问与创作无关的问题。

只输出 JSON，字段名严格使用 topic、durationSec、tone、audience、missing、questions、reply。`;

export function buildIntakeMessages(
  userInput: string,
  discussion: DiscussionTurn[] = [],
): ChatMessage[] {
  const parts = [`最初需求：${userInput}`];
  const replies = discussion.filter((turn) => turn.role === "me" && turn.text.trim().length > 0);
  if (replies.length > 0) {
    parts.push("后续讨论（用户补充）：");
    for (const reply of replies) parts.push(`- ${reply.text}`);
  }
  parts.push("请综合以上全部对话，重新整理四个字段；已经明确的信息不要重复追问。");
  return [{ role: "user", content: parts.join("\n") }];
}
