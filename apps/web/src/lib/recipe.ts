/**
 * Recipe 降级策略（M1 demo 专用）。
 *
 * spec 有 4 种版式，packages/render 只实现 2 种。口径（与 D 线约定一致）：
 *   - 渲染层**默认拒绝**未实现的版式：`toRenderRecipe("data-viz")` 直接抛错；
 *   - 只有显式传 `M1_DEMO_DEGRADE`（M1 演示）才降级为 keyword，并写入 trace；
 *   - 预览与出片调用**同一个函数、同一份参数**，因此不可能出现“预览图表、出片 keyword”。
 *
 * UI 必须显示「M1 暂不支持，已降级」，trace 记 `RECIPE_DEGRADED`。
 */

import type { Recipe, RenderRecipe } from "./contracts";

/** 与 packages/render/src/types.ts 的 RECIPES 一致；这是唯一的原生映射。 */
const NATIVE_RECIPE: Partial<Record<Recipe, RenderRecipe>> = {
  "talking-card": "talking-card",
  keyword: "keyword",
};

export type DegradePolicy = { allowDegrade: boolean };

/** 唯一允许降级的入口：M1 演示。D 线默认走 toRenderRecipe(recipe) 并拒绝。 */
export const M1_DEMO_DEGRADE: DegradePolicy = { allowDegrade: true };

export class RecipeUnsupportedError extends Error {
  constructor(readonly recipe: Recipe) {
    super(`RECIPE_UNSUPPORTED: 渲染层尚未实现 ${recipe}（默认拒绝；M1 演示需显式 degrade）`);
    this.name = "RecipeUnsupportedError";
  }
}

/**
 * spec 版式 → 渲染层版式。
 * 未实现且未显式降级时抛错——绝不静默换成别的版式。
 */
export function toRenderRecipe(recipe: Recipe, policy?: DegradePolicy): RenderRecipe {
  const native = NATIVE_RECIPE[recipe];
  if (native) return native;
  if (!policy?.allowDegrade) throw new RecipeUnsupportedError(recipe);
  return "keyword";
}

/** 该版式是否发生了降级（预览/出片都必须用同一个结果）。 */
export function isDegraded(recipe: Recipe, policy?: DegradePolicy): boolean {
  return toRenderRecipe(recipe, policy) !== recipe;
}

export function isRecipe(value: string): value is Recipe {
  return value === "talking-card" || value === "keyword" || value === "data-viz" || value === "code-demo";
}

/** 打字用：让 Record 覆盖全部 4 值，避免新增版式时漏掉。 */
export const RECIPE_COVERAGE: Record<Recipe, true> = {
  "talking-card": true,
  keyword: true,
  "data-viz": true,
  "code-demo": true,
};
