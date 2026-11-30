/**
 * M1_DEMO_ONLY：M1 阶段的显式 recipe 降级。
 *
 * 渲染器默认行为（`specToProps`）对 data-viz / code-demo 一律抛
 * RECIPE_NOT_IMPLEMENTED。只有 demo / 预览在明确知道「M2 模板尚未实现」时，
 * 才调用本函数得到同一份替换结果，并把每次替换记成 M1_RECIPE_SUBSTITUTED。
 *
 * 与 G 的契约：预览和出片必须调用同一个 `applyM1DemoSubstitution`，
 * 不允许各端自己写映射；M2 实现两套模板后删除本文件与 scripts/m1-fixture.ts。
 */

import type { VideoSpec } from "@video/spec";
import type { Recipe as RenderRecipe } from "./types";

export const M1_DEMO_ONLY = "M1_DEMO_ONLY" as const;
export const M1_RECIPE_SUBSTITUTED = "M1_RECIPE_SUBSTITUTED" as const;

const M1_SUBSTITUTE: Record<string, RenderRecipe> = {
  "talking-card": "talking-card",
  keyword: "keyword",
  "data-viz": "keyword",
  "code-demo": "talking-card",
};

export interface M1RecipeSubstitution {
  marker: typeof M1_RECIPE_SUBSTITUTED;
  mode: typeof M1_DEMO_ONLY;
  chapterId: string;
  shotId: string;
  from: string;
  to: RenderRecipe;
}

export interface M1DemoSubstitutionResult {
  mode: typeof M1_DEMO_ONLY;
  spec: VideoSpec;
  substitutions: M1RecipeSubstitution[];
}

/**
 * 返回一份深拷贝，逐镜头替换未实现 recipe。
 * 任何不在四类白名单里的 recipe 都直接报错，不做猜测。
 */
export function applyM1DemoSubstitution(spec: VideoSpec): M1DemoSubstitutionResult {
  const copy = structuredClone(spec);
  const substitutions: M1RecipeSubstitution[] = [];

  for (const chapter of copy.chapters) {
    for (const shot of chapter.shots) {
      const mapped = M1_SUBSTITUTE[shot.recipe];
      if (!mapped) {
        throw new Error(
          `M1_DEMO_ONLY 不知道 recipe "${shot.recipe}"（${chapter.id}/${shot.id}）`,
        );
      }
      if (mapped !== shot.recipe) {
        substitutions.push({
          marker: M1_RECIPE_SUBSTITUTED,
          mode: M1_DEMO_ONLY,
          chapterId: chapter.id,
          shotId: shot.id,
          from: shot.recipe,
          to: mapped,
        });
      }
      shot.recipe = mapped;
    }
  }

  return { mode: M1_DEMO_ONLY, spec: copy, substitutions };
}
