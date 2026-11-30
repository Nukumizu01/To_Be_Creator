/**
 * Recipe 前端辅助。
 *
 * 映射本身**不在前端**：唯一来源是 `@video/render` 的 `m1-demo` 子路径（D 维护）。
 * 预览与出片都调同一个 `m1RenderRecipe(shot.recipe)`，前端不再保留任何映射表，
 * 避免出现「预览 keyword、出片 talking-card」这类跨端漂移（I-1）。
 *
 * 只 import 纯子路径：该模块只有 import type + 纯函数，不含 Remotion / Node / ffmpeg。
 */

import { m1RenderRecipe } from "@video/render/m1-demo";
import type { Recipe, RenderRecipe } from "./contracts";

/**
 * 未知 recipe 的显式错误类型。
 *
 * `m1RenderRecipe` 对未知值抛普通 Error（D 的口径：不猜映射）；调用方需要
 * 类型化错误时在边界转成这个类。前端自身不产生映射，因此这里只做类型收窄。
 */
export class RecipeUnsupportedError extends Error {
  constructor(
    readonly recipe: string,
    options?: { cause?: unknown },
  ) {
    super(`RECIPE_UNSUPPORTED: 不做映射猜测（${recipe}）`, options);
    this.name = "RecipeUnsupportedError";
  }
}

/** 该 recipe 在 M1 是否会被替换成别的模板（映射结果由 D 决定）。 */
export function isDegraded(recipe: Recipe): boolean {
  return m1RenderRecipe(recipe) !== recipe;
}

export function isRecipe(value: string): value is Recipe {
  return value === "talking-card" || value === "keyword" || value === "data-viz" || value === "code-demo";
}

/** 打字用：Record 覆盖全部 4 值，新增版式时若漏掉会编译失败。 */
export const RECIPE_COVERAGE: Record<Recipe, true> = {
  "talking-card": true,
  keyword: true,
  "data-viz": true,
  "code-demo": true,
};
