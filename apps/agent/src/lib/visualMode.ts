/**
 * 视觉写入者开关（Phase 0）：
 * - 默认 `AGENT_VISUAL_V2=1`：scenes 节点是唯一视觉写入者（自由画面 → 舞台展开）。
 * - `AGENT_VISUAL_V2=0`：回滚到 shots 写入的 legacy recipe/title/bullets，
 *   scenes 节点直接跳过，不再调模型、不再覆盖视觉。
 *
 * 只影响固定图；Director 的 scenePlan 是另一条迁移路径。
 */
export function visualV2Enabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env["AGENT_VISUAL_V2"] !== "0";
}
