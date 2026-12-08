/** Beat → ShotPlan → ScenePlan 公共出口。 */

export {
  applyArtDirectionToScene,
  applyArtDirectionToTheme,
  artDirectionPrompt,
  chooseMood,
  deriveArtDirection,
  type ArtDirection,
  type ArtDirectionMood,
} from "./artDirection.js";
export { expandCinematicScene } from "./sceneExpand.js";
export {
  BEAT_MAX_MS,
  BEAT_MAX_COUNT,
  BEAT_MIN_MS,
  PAUSE_BOUNDARY_MS,
  assertBeatPlan,
  beatsArtifact,
  isMergeableCut,
  legalCutBoundaries,
  postprocessBeats,
  type PostprocessBeatsResult,
} from "./beats.js";
export {
  BEAT_BLOCK_MAP,
  M1_GENERATION_BLOCKS,
  buildShotPlan,
  coerceShotPlanDraft,
  diversityBlocks,
  numbersIn,
  shotPlanArtifact,
  validateShotPlan,
  type ShotPlanBuildOptions,
} from "./shotPlan.js";
export {
  buildSceneForShot,
  buildScenePlan,
  rebuildSceneRecord,
  type BuildSceneInput,
  type BuildScenePlanResult,
} from "./scenePlan.js";
export {
  BeatsDraftSchema,
  ScenePlanDraftSchema,
  ScenePlanPatchSchema,
  ShotPlanDraftSchema,
  ShotPlanPatchSchema,
  type BeatsDraft,
  type ScenePlanDraft,
  type ScenePlanPatch,
  type ShotPlanDraft,
  type ShotPlanPatch,
} from "./schemas.js";
export {
  GENERATION_ENV,
  generationToolNames,
  resolveGenerationMode,
  type GenerationMode,
} from "./mode.js";
export { TEXT_ROLES, type TextRole } from "./types.js";
export type {
  Beat,
  BeatEnergy,
  BeatsArtifact,
  LayerDraft,
  MotionDraft,
  PrimaryCarrier,
  RevealPlan,
  ScenePlanArtifact,
  ScenePlanShotRecord,
  SceneShotDraftInput,
  ShotPlanArtifact,
  ShotPlanShot,
} from "./types.js";
