/**
 * 聊天框自由文本 → 结构化 patch。
 *
 * confirm_brief / confirm_outline 挂起时，用户在聊天框说的补充不再只是
 * “记录并回复”，而是先由模型提取成 BriefPatch / OutlinePatch，再走现有
 * resume 通道应用；这样聊天框和卡片是同一套语义。
 */

import { z } from "zod";
import type { ChatMessage } from "../llm/provider.js";
import {
  BriefPatchSchema,
  OutlinePatchSchema,
  type Brief,
  type Outline,
} from "../schemas.js";

export const BriefPatchReplySchema = z.strictObject({
  patch: BriefPatchSchema,
  reply: z.string().min(1).max(200),
});
export type BriefPatchReply = z.infer<typeof BriefPatchReplySchema>;

export const OutlinePatchReplySchema = z.strictObject({
  patch: OutlinePatchSchema,
  reply: z.string().min(1).max(200),
});
export type OutlinePatchReply = z.infer<typeof OutlinePatchReplySchema>;

export const BRIEF_PATCH_SYSTEM = `你是短视频需求编辑助手。根据用户这句话，只提取需要修改的需求字段：
- topic：主题
- durationSec：15–600 的整数秒
- tone：口吻/语气
- audience：目标受众

规则：
1. 用户没提到的字段不要填，不要编造。
2. 如果用户说的是分镜、画面或成片层面的意见（比如“第二镜慢一点”），patch 返回空对象 {}，
   在 reply 里说明会在后续阶段处理。
3. reply 用一句话说明改了什么，中文，不超过 60 字。

只输出 JSON：{"patch": {...}, "reply": "..."}。`;

export const OUTLINE_PATCH_SYSTEM = `你是短视频大纲编辑助手。根据用户这句话，产出要应用到大纲的 patch：
- instruction：自然语言重排指令（最常用）
- title：新标题（可选）
- sections：只改给定 id 的章节，字段 title / points

规则：
1. 只能使用当前大纲里已有的 section id，不要新增章节。
2. 用户没提到的章节不要写。
3. 如果用户说的是旁白/分镜/成片层面的意见，patch 里放 instruction 说明方向即可。
4. reply 用一句话说明改了什么，中文，不超过 60 字。

只输出 JSON：{"patch": {...}, "reply": "..."}。`;

export function buildBriefPatchMessages(brief: Brief, text: string): ChatMessage[] {
  return [
    {
      role: "user",
      content: `当前需求：${JSON.stringify(brief)}\n用户这句话：${text}`,
    },
  ];
}

export function buildOutlinePatchMessages(outline: Outline, text: string): ChatMessage[] {
  return [
    {
      role: "user",
      content: `当前大纲：${JSON.stringify(outline)}\n用户这句话：${text}`,
    },
  ];
}
