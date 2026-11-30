/**
 * 前端侧 trace：记录 M1 的版式降级（RECIPE_DEGRADED）。
 *
 * 真实出片时这份 trace 应该随 render 入队一起上报（由 J 的 server 落库）；
 * mock 阶段先落内存 + console，并在 `window.__vvTrace` 暴露给无头脚本/测试。
 */

import type { Recipe, RenderRecipe, VideoSpecView } from "./contracts";

export interface RecipeDegradedTrace {
  code: "RECIPE_DEGRADED";
  jobId: string;
  shotId: string;
  from: Recipe;
  to: RenderRecipe;
  policy: "m1-demo";
  at: number;
}

const events: RecipeDegradedTrace[] = [];

export function traceSpecDegradations(spec: VideoSpecView, jobId: string): RecipeDegradedTrace[] {
  const recorded: RecipeDegradedTrace[] = [];
  if (typeof window !== "undefined") {
    (window as unknown as { __vvTrace?: RecipeDegradedTrace[] }).__vvTrace = events;
  }
  for (const chapter of spec.chapters) {
    for (const shot of chapter.shots) {
      if (!shot.degraded) continue;
      const event: RecipeDegradedTrace = {
        code: "RECIPE_DEGRADED",
        jobId,
        shotId: shot.id,
        from: shot.recipe,
        to: shot.renderRecipe,
        policy: "m1-demo",
        at: Date.now(),
      };
      events.push(event);
      recorded.push(event);
      if (import.meta.env?.DEV) console.debug("[trace]", event);
    }
  }
  return recorded;
}

export function readTrace(): readonly RecipeDegradedTrace[] {
  return [...events];
}

export function resetTrace(): void {
  events.length = 0;
  if (typeof window !== "undefined") {
    (window as unknown as { __vvTrace?: RecipeDegradedTrace[] }).__vvTrace = events;
  }
}
