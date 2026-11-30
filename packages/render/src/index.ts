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
  SHOT_RENDER_VERSION,
  CONCURRENCY,
} from "./pipeline/render";
export { runProject } from "./pipeline/run";
export type { RunOptions, RunResult, ScreenshotResult } from "./pipeline/run";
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
  withSize,
  M1_RECIPES,
  RecipeNotImplementedError,
  type SpecToPropsOptions,
} from "./adapters/fromSpec";
export {
  M1_DEMO_ONLY,
  M1_RECIPE_SUBSTITUTED,
  applyM1DemoSubstitution,
  m1RenderRecipe,
  type M1DemoSubstitutionResult,
  type M1RecipeSubstitution,
} from "./m1-demo";
