/**
 * M1 阈值加载。
 *
 * 与 `eval/thresholds.json` 分开：M1 指标不进入旧 `pnpm eval --gate`，
 * 只在 `m1:collect --gate` 时使用。数值全部标注「M1 实测后校准」。
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { PACKAGE_ROOT } from "../cases.js";
import { M1ThresholdsSchema, type M1Thresholds } from "./types.js";

export const M1_THRESHOLDS_PATH = path.join(PACKAGE_ROOT, "m1", "thresholds.json");

export function loadM1Thresholds(file: string = M1_THRESHOLDS_PATH): M1Thresholds {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(
      `M1 thresholds 读取失败 ${file}：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const parsed = M1ThresholdsSchema.safeParse(json);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    throw new Error(`M1 thresholds 校验失败 ${file} -> ${detail}`);
  }
  return parsed.data;
}
