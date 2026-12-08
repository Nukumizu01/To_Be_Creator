/**
 * @video/render —— Renderer 入口。
 *
 * 输入只有物理 props（帧、像素、dB、颜色），不读库、不调模型、不回写 spec。
 *
 *   import { runProject, renderShotFile, validateProps } from "@video/render";
 */

export * from "./types";
export {
  assertAssetResolver,
  resolveAsset,
  AssetResolverError,
  type AssetResolver,
  type AssetErrorCode,
  type ResolvedAsset,
} from "./assets";
export { validateProps, assertPhysicalProps, findForbiddenKeys, PropsError } from "./props";
export { contentHash, canonicalJson, sha256 } from "./canonical";
export { toSrt, extractCoverFrame, type SrtOptions, type CoverFrameOptions } from "./export";
export { resolveTheme, type ThemeTokens } from "./theme";
export { fitText, wrapUnits, textUnits } from "./text/fit";
export { layoutCaption, activeWordIndex, pageForFrame } from "./text/caption";
export { speechIntervals, duckingExpression, finalMix, concatChapters } from "./pipeline/mix";
export { frameDigest, compareFrames } from "./pipeline/frames";
export {
  renderShotFile,
  renderShotStill,
  renderChapter,
  shotCacheKey,
  shotCacheName,
  shotCachePath,
  reuseShotCache,
  storeShotCache,
  SHOT_RENDER_VERSION,
  CONCURRENCY,
} from "./pipeline/render";
export { runProject } from "./pipeline/run";
export type { RunOptions, RunResult, ScreenshotResult } from "./pipeline/run";
export {
  RenderAbortError,
  isRenderAbortError,
  abortErrorFromSignal,
  classifyAbortReason,
  throwIfAborted,
  raceWithAbort,
  type RenderAbortCode,
  type RenderAbortContext,
} from "./pipeline/abort";
export {
  STORYBOARD_SCHEMA_VERSION,
  STORYBOARD_FRACTIONS,
  stillFrame,
  stillFileName,
  buildStoryboardManifest,
  verifyStoryboard,
  renderStoryboard,
  type StoryboardManifest,
  type StoryboardShot,
  type StoryboardStill,
  type StoryboardVerifyResult,
  type StoryboardRenderHooks,
  type StoryboardRenderResult,
} from "./pipeline/storyboard";
export {
  ensureBundle,
  sourceKey,
  publicKey,
  packageRoot,
  resolvePublicDir,
  assertPublicDir,
  assertBundlePublicDir,
} from "./pipeline/bundle";
export { ffmpegPath, ffprobePath, probe, measureLoudness, runFfmpeg } from "./pipeline/ffmpeg";
export {
  specToProps,
  sceneToProps,
  withSize,
  M1_RECIPES,
  RecipeNotImplementedError,
  SceneBlockNotImplementedError,
  SceneAnchorError,
  type SpecToPropsOptions,
} from "./adapters/fromSpec";
export {
  checkAnchor,
  SAFE_AREA,
  SAFE_AREA_SHARE,
  ANCHOR_MIN_SHARE,
  GROUP_LAYER_MIN_SHARE,
  GROUP_MIN_LAYERS,
  type AnchorCheck,
  type AnchorCandidate,
  type AnchorPath,
} from "./kit/anchor";
export {
  BLOCKS,
  KIT_BLOCK_IDS,
  KIT_MANIFEST_VERSION,
  blockManifest,
  validateScene,
  assertScene,
  SceneValidationError,
  type BlockManifest,
  type SceneCheckResult,
  type SceneIssue,
} from "./kit/registry";
export { buildM1Props, M1_BLOCK_EXAMPLES, M1_STORYBOARD_SIZE } from "./kit/examples";
export {
  M1_DEMO_ONLY,
  M1_RECIPE_SUBSTITUTED,
  applyM1DemoSubstitution,
  m1RenderRecipe,
  type M1DemoSubstitutionResult,
  type M1RecipeSubstitution,
} from "./m1-demo";
