/**
 * @deprecated 本地 schema 已删除。
 *
 * Scene 的唯一 schema 在 `@video/spec`（`packages/spec/src/scene.ts`）。
 * 渲染侧只保留 `atWord → atFrame` 的物理适配与反向校验：
 * - 物理 props：`validatePhysicalScene()`（把 atFrame 映射回 atWord 后交 Spec schema）
 * - 适配器：`src/adapters/fromSpec.ts`
 *
 * 这个文件只做兼容再导出，不再定义第二份字段表。
 */

export { SceneSchema } from "@video/spec";
export {
  frameToWordIndex,
  physicalSceneToSpec,
  validatePhysicalScene,
  type SceneParseIssue,
  type SceneParseResult,
} from "./sceneTime";
