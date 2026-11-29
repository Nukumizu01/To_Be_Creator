/**
 * 预算与硬门槛（design §8.4 / §1.3 / §6.3）。
 *
 * 这些是**可执行**的限制，不是建议：超了 parseSpec 直接拒。
 */

export const LIMITS = {
  maxChapters: 10,
  maxSegments: 400,
  maxShots: 240,
  maxRenders: 240,
  maxFixes: 3,
  maxSpecAttempts: 2,
  maxTurns: 40,
  maxTtsCalls: 1200,
  maxLlmCalls: 160,
} as const;

/** 成片硬边界：15s–600s（design §11 / D9）。 */
export const MIN_DURATION_MS = 15_000;
export const MAX_DURATION_MS = 600_000;

/** 镜头时长门槛：0.8–8s；口播卡点允许到 12s（design §6.3 / §10.1）。 */
export const SHOT_MIN_MS = 800;
export const SHOT_MAX_MS = 8_000;
export const SHOT_MAX_MS_TALKING_CARD = 12_000;

/** 单段文本硬上限：32 个汉字（T1 / design §6.1）。spec 里落的是已经切好的段。 */
export const MAX_SEGMENT_CHARS = 32;
