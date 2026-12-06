/**
 * Runtime 的机器路径与引擎版本。
 *
 * 引擎构建号按**本机实际**记录：`20250604-nvidia50`。
 * design 里钉的 `20250606v2pro@d7c2210` 是上游版本；本机包是 20250604，
 * 不要为了对齐文档写成 20250606（否则 voiceVersion 会撒谎）。
 */

export const GSV_ENGINE_BUILD = "20250604-nvidia50";

const DEFAULT_ENGINE_ROOT = "D:\\Soft\\GPT-SoVITS\\GPT-SoVITS-v2pro-20250604-nvidia50";
const DEFAULT_DATA_ROOT = "D:\\Soft\\GPT-SoVITS";

/** GPT-SoVITS 引擎目录（api_v2.py / runtime / 权重）。 */
export function engineRoot(): string {
  return (
    process.env["GSV_ROOT"]?.trim() ||
    process.env["GSV_ENGINE_ROOT"]?.trim() ||
    DEFAULT_ENGINE_ROOT
  );
}

/** 角色资料目录（流萤参考音频 / DATA/SliverWolf）。 */
export function dataRoot(): string {
  return process.env["GSV_DATA_ROOT"]?.trim() || DEFAULT_DATA_ROOT;
}
