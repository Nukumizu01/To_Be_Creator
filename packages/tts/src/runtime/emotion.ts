/**
 * 参考音情绪枚举。
 *
 * 只做“选哪条参考音”的粗分类，不做心理学建模：
 * 6 类足够覆盖口播的常见语气，再细会频繁切换参考音，
 * 反而让音色/能量在句子之间跳。
 */

export const EMOTIONS = [
  "neutral",
  "warm",
  "serious",
  "sad",
  "playful",
  "question",
] as const;

export type Emotion = (typeof EMOTIONS)[number];

const EMOTION_SET: ReadonlySet<string> = new Set<string>(EMOTIONS);

export function isEmotion(value: unknown): value is Emotion {
  return typeof value === "string" && EMOTION_SET.has(value);
}
