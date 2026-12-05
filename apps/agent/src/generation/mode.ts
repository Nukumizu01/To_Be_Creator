/**
 * 生成链路 feature flag。
 *
 * - `legacy`：旧 shots 节点一次产出 recipe/title/bullets（fallback，默认）。
 * - `beats`：Beat → ShotPlan → ScenePlan 三级生成。
 *
 * 只有显式 `AGENT_GENERATION=beats` 才切换新链路；拼错/未知值保持 legacy，
 * 保证迁移期不会因为环境变量漂移悄悄换写入者。
 */

export type GenerationMode = "legacy" | "beats";

export const GENERATION_ENV = "AGENT_GENERATION";

export function resolveGenerationMode(value: string | undefined = process.env[GENERATION_ENV]): GenerationMode {
  return (value ?? "").trim().toLowerCase() === "beats" ? "beats" : "legacy";
}

export function generationToolNames(mode: GenerationMode): string[] {
  return mode === "beats"
    ? [
        "beats.write",
        "beats.patch",
        "shotPlan.write",
        "shotPlan.patch",
        "scenePlan.write",
        "scenePlan.patch",
      ]
    : ["shots.plan"];
}
