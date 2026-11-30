/**
 * Recipe 降级映射：spec 有 4 种版式，packages/render 目前只实现 2 种。
 *
 * 规则（显式、可测，不允许静默崩）：
 *   talking-card → talking-card
 *   keyword      → keyword
 *   data-viz     → keyword（渲染层未实现；图表数据仍保留在 shot.chart 里，预览页自己画）
 *   code-demo    → keyword（同上，代码片段保留在 shot.code）
 *
 * 前端预览（StageView）按 4 种版式分别渲染；真正交给 Remotion 时走 toRenderRecipe。
 */

import type { Recipe } from "./contracts";

/** 与 packages/render/src/types.ts 的 RECIPES 保持一致（test/contract-parity 里双向断言）。 */
export type RenderRecipe = "talking-card" | "keyword";

export const RENDER_RECIPE: Record<Recipe, RenderRecipe> = {
  "talking-card": "talking-card",
  keyword: "keyword",
  "data-viz": "keyword",
  "code-demo": "keyword",
};

/** 是否发生了降级（给日志/评测用，不改变画面）。 */
export const RECIPE_DEGRADED: Record<Recipe, boolean> = {
  "talking-card": false,
  keyword: false,
  "data-viz": true,
  "code-demo": true,
};

export function toRenderRecipe(recipe: Recipe): RenderRecipe {
  return RENDER_RECIPE[recipe];
}

export function isRecipe(value: string): value is Recipe {
  return value in RENDER_RECIPE;
}
