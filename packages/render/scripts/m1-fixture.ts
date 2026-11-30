/**
 * demo / 单测用的 M1 夹具预处理。
 *
 * 这不是渲染器行为：`specToProps` 对 data-viz / code-demo 会直接抛
 * RECIPE_NOT_IMPLEMENTED。但 spec 的合法 fixture 已经包含这两类 recipe，
 * M1 阶段需要一条 15s 的端到端链路验证 mux / loudnorm / 两版式，
 * 所以由调用方显式把未实现模板换成 M1 已实现模板，并把替换结果打出来。
 *
 * M2 实现两套模板后删除本文件，demo 直接用原始 spec。
 */

import type { VideoSpec } from "@video/spec";

const M1_RECIPE: Record<string, "talking-card" | "keyword"> = {
  "talking-card": "talking-card",
  keyword: "keyword",
  "data-viz": "keyword",
  "code-demo": "talking-card",
};

export interface M1FixtureResult {
  spec: VideoSpec;
  remapped: Array<{ shotId: string; from: string; to: string }>;
}

export function toM1Fixture(spec: VideoSpec): M1FixtureResult {
  const copy = structuredClone(spec);
  const remapped: M1FixtureResult["remapped"] = [];

  for (const chapter of copy.chapters) {
    for (const shot of chapter.shots) {
      const mapped = M1_RECIPE[shot.recipe];
      if (!mapped) {
        throw new Error(`M1 夹具不知道 recipe "${shot.recipe}"（${chapter.id}/${shot.id}）`);
      }
      if (mapped !== shot.recipe) {
        remapped.push({ shotId: shot.id, from: shot.recipe, to: mapped });
      }
      shot.recipe = mapped;
    }
  }

  return { spec: copy, remapped };
}
