/**
 * GPT-SoVITS 合成参数与四级重试阶梯。
 *
 * 参数名刻意用 camelCase 的 TS 形状，真正发 HTTP 时在 `gsv.ts` 里映射成
 * api_v2 的 snake_case 字段（`text_split_method` / `fragment_interval` …），
 * 不在这里“顺手”改成协议形状，避免缓存键跟着协议改名漂移。
 *
 * 固定不动的三条（design §6.1 / §7）：
 * - `textSplitMethod = "cut0"`：不让服务端再切句，切句只发生在我们自己的 splitter；
 * - `fragmentInterval = 0`：段内不插静音，停顿全部由停顿表控制；
 * - `batchSize = 1`：一次只合一段，避免 batch 里长短句互相影响。
 */

import { GSV_ENGINE_BUILD } from "./paths.js";

export { GSV_ENGINE_BUILD };
/**
 * @deprecated 用 `GSV_ENGINE_BUILD`；旧名保留避免下游 import 断裂。
 * 构建号就是本机实际值，不再写上游的 20250606。
 */
export const GSV_ENGINE_VERSION = GSV_ENGINE_BUILD;

export interface GsvBaseParams {
  readonly textSplitMethod: "cut0";
  readonly fragmentInterval: number;
  readonly batchSize: number;
  readonly repetitionPenalty: number;
  readonly temperature: number;
  readonly topK: number;
  readonly topP: number;
  readonly speedFactor: number;
  readonly seed: number;
  readonly batchThreshold: number;
  readonly splitBucket: boolean;
  readonly parallelInfer: boolean;
  readonly sampleSteps: number;
  readonly superSampling: boolean;
}

/** 原参：与 api_v2 的默认采样参数一致，只把三条固定项钉死。 */
export const DEFAULT_GSV_PARAMS: GsvBaseParams = Object.freeze({
  textSplitMethod: "cut0",
  fragmentInterval: 0,
  batchSize: 1,
  repetitionPenalty: 1.35,
  temperature: 1,
  topK: 15,
  topP: 1,
  speedFactor: 1,
  seed: 20261129,
  batchThreshold: 0.75,
  splitBucket: false,
  parallelInfer: true,
  sampleSteps: 32,
  superSampling: false,
});

export type GsvRetryStepName =
  | "base"
  | "penalty-temperature"
  | "resplit"
  | "speed-0.95";

export interface GsvRetryStep {
  readonly level: 0 | 1 | 2 | 3;
  readonly name: GsvRetryStepName;
  readonly repetitionPenalty: number;
  readonly temperature: number;
  readonly speedFactor: number;
  /** 这一级是否把段内文本再切小（每块仍是一次 cut0 请求）。 */
  readonly resplit: boolean;
}

/**
 * 四级阶梯，顺序不可调换：
 * 1. 原参（先相信模型）；
 * 2. 加大 repetition_penalty、降低 temperature（治重复）；
 * 3. 段内再切（缩短单次生成跨度）；
 * 4. speed 0.95（最后手段，接受 5% 变慢换稳定）。
 */
export const RETRY_LADDER: readonly GsvRetryStep[] = Object.freeze([
  Object.freeze({
    level: 0,
    name: "base",
    repetitionPenalty: 1.35,
    temperature: 1,
    speedFactor: 1,
    resplit: false,
  }),
  Object.freeze({
    level: 1,
    name: "penalty-temperature",
    repetitionPenalty: 1.5,
    temperature: 0.7,
    speedFactor: 1,
    resplit: false,
  }),
  Object.freeze({
    level: 2,
    name: "resplit",
    repetitionPenalty: 1.35,
    temperature: 1,
    speedFactor: 1,
    resplit: true,
  }),
  Object.freeze({
    level: 3,
    name: "speed-0.95",
    repetitionPenalty: 1.35,
    temperature: 1,
    speedFactor: 0.95,
    resplit: false,
  }),
] as const);

/** 把基础参数 + 某一级覆盖合成该级实际参数。 */
export function paramsForStep(
  base: GsvBaseParams,
  step: GsvRetryStep,
): GsvBaseParams {
  return {
    ...base,
    repetitionPenalty: step.repetitionPenalty,
    temperature: step.temperature,
    speedFactor: step.speedFactor,
  };
}

/** 写进 `segmentKey` 的参数；只放会影响波形的部分，别把 URL/超时塞进来。 */
export function cacheParamsOf(base: GsvBaseParams): Readonly<Record<string, unknown>> {
  return {
    engineBuild: GSV_ENGINE_BUILD,
    textSplitMethod: base.textSplitMethod,
    fragmentInterval: base.fragmentInterval,
    batchSize: base.batchSize,
    repetitionPenalty: base.repetitionPenalty,
    temperature: base.temperature,
    topK: base.topK,
    topP: base.topP,
    speedFactor: base.speedFactor,
    seed: base.seed,
    batchThreshold: base.batchThreshold,
    splitBucket: base.splitBucket,
    parallelInfer: base.parallelInfer,
    sampleSteps: base.sampleSteps,
    superSampling: base.superSampling,
  };
}

export function resolveBaseParams(patch: Partial<GsvBaseParams> = {}): GsvBaseParams {
  const params: GsvBaseParams = { ...DEFAULT_GSV_PARAMS, ...patch };
  if (params.textSplitMethod !== "cut0") {
    throw new RangeError(`textSplitMethod 必须是 cut0（服务端不许再切句），实际 ${params.textSplitMethod}`);
  }
  if (params.fragmentInterval !== 0) {
    throw new RangeError(`fragmentInterval 必须是 0（段内不插静音），实际 ${String(params.fragmentInterval)}`);
  }
  if (params.batchSize !== 1) {
    throw new RangeError(`batchSize 必须是 1（一次一段），实际 ${String(params.batchSize)}`);
  }
  if (!(params.speedFactor > 0) || params.speedFactor > 2) {
    throw new RangeError(`speedFactor 必须在 (0, 2] 内，实际 ${String(params.speedFactor)}`);
  }
  if (!(params.repetitionPenalty >= 1)) {
    throw new RangeError(`repetitionPenalty 必须 ≥ 1，实际 ${String(params.repetitionPenalty)}`);
  }
  if (!Number.isInteger(params.seed)) {
    throw new RangeError(`seed 必须是整数（-1 表示随机），实际 ${String(params.seed)}`);
  }
  return Object.freeze(params);
}
