/**
 * M1_DEMO_ONLY 的兼容入口。
 *
 * 真正的替换逻辑在 `src/m1-demo.ts`，这样 G 的预览与 D 的出片可以 import
 * `@video/render` 的同一个函数，保证降级结果一致。
 * 本文件只给 demo / 单测使用；M2 实现 data-viz / code-demo 后删除。
 */

export {
  M1_DEMO_ONLY,
  M1_RECIPE_SUBSTITUTED,
  applyM1DemoSubstitution,
  m1RenderRecipe,
  type M1DemoSubstitutionResult,
  type M1RecipeSubstitution,
} from "../src/m1-demo";
