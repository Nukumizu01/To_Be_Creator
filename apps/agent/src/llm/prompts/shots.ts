/**
 * shots prompt。
 *
 * 模型只写 fromWord/toWord/recipe/视觉/cues；帧号、毫秒、id 一律由代码写。
 * prompt 不写 0.8s/8s/12s 等门槛。
 */

import type { Word } from "@video/spec";
import type { ChatMessage } from "../provider.js";
import type { Brief, Outline, Script } from "../../schemas.js";
import { outlineToPrompt } from "../../lib/outline.js";

export const SHOTS_SYSTEM = `你是中文口播视频的分镜编排。

根据口播词流，把整章切成连续的镜头。只输出 shots 数组，每个 shot 只写：
- fromWord / toWord：章内绝对词下标，toWord 含尾；相邻镜头应连续，不要留空或重叠。
- recipe：talking-card | keyword | data-viz | code-demo 之一。
- title / kicker / bullets / image / chart / code：可选视觉字段。
- cues：可选，atWord 也是章内绝对词下标，必须落在本镜 [fromWord, toWord] 内。

禁止写 id、startFrame、durationInFrames、startMs、endMs、startSample、endSample 或任何时间字段。
镜头时长是否合适由代码在字边界上调整；你只负责“在哪里切”和视觉内容。`;

export interface ShotsPromptInput {
  brief: Brief;
  outline: Outline;
  script: Script;
  words: readonly Word[];
  /** 聊天框里记录下来的补充要求（例如“第二镜慢一点”）。 */
  directives?: string[];
}

export function buildShotsMessages(input: ShotsPromptInput): ChatMessage[] {
  const wordIndex = input.words.map((word, index) => `[${index}]${word.t}`).join(" ");
  const parts = [
    `Brief：\n${JSON.stringify(input.brief, null, 2)}`,
    `大纲：\n${outlineToPrompt(input.outline)}`,
    `口播稿：\n${input.script.text}`,
    `词流（章内绝对下标）：\n${wordIndex}`,
  ];
  if (input.directives && input.directives.length > 0) {
    parts.push(`用户补充要求（必须落实到分镜）：\n${input.directives.map((item) => `- ${item}`).join("\n")}`);
  }
  parts.push("请输出完整分镜，覆盖全部词；只输出 JSON。");
  return [{ role: "user", content: parts.join("\n\n") }];
}
