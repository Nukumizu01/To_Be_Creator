/**
 * 构建期 shim：@video/render 当前只导出 .ts 源码，没有 dist。
 *
 * typecheck 仍然解析真实源码（保证 API 不漂移）；只有 `tsc -p tsconfig.build.json`
 * 用这份声明，避免把 render/spec 的源码拉进 apps/agent 的 rootDir。
 *
 * 只声明 apps/agent 实际用到的 API；新增用法时同步这里。
 */

declare module "@video/render" {
  export const SAFE_AREA: { x: number; y: number; width: number; height: number };
  export const SAFE_AREA_SHARE: number;
  export const ANCHOR_MIN_SHARE: number;
  export const GROUP_LAYER_MIN_SHARE: number;
  export const GROUP_MIN_LAYERS: number;

  export interface Word {
    t: string;
    f: number;
    n: number;
  }

  export interface ResolvedAsset {
    src: string;
    file?: string;
  }

  export type AssetResolver = (assetId: string) => ResolvedAsset;

  export interface ShotProps {
    id: string;
    from: number;
    durationInFrames: number;
    recipe?: string;
    title?: string;
    kicker?: string;
    bullets?: string[];
    words: Word[];
    cues?: Array<{ atFrame: number; action: string }>;
    scene?: unknown;
    [key: string]: unknown;
  }

  export interface Props {
    fps: number;
    durationInFrames: number;
    size: { width: number; height: number };
    shots: ShotProps[];
    [key: string]: unknown;
  }

  export interface SpecToPropsOptions {
    maxFrames?: number;
    assets?: AssetResolver;
    size?: { width: number; height: number };
  }

  export function specToProps(
    spec: unknown,
    chapter: unknown,
    options?: SpecToPropsOptions,
  ): Props;

  export interface BundleResult {
    serveUrl: string;
    cached: boolean;
    key: string;
    publicKey: string;
    publicDir: string;
    ms: number;
    outDir: string;
  }

  export function ensureBundle(options: {
    root?: string;
    cacheDir: string;
    publicDir?: string;
    fresh?: boolean;
    log?: (message: string) => void;
  }): Promise<BundleResult>;

  export const STORYBOARD_SCHEMA_VERSION: "storyboard@1";
  export const STORYBOARD_FRACTIONS: readonly number[];

  export interface StoryboardStill {
    fraction: number;
    frame: number;
    file: string;
  }

  export interface StoryboardShot {
    shotId: string;
    block: string;
    durationInFrames: number;
    stills: StoryboardStill[];
    anchorPct: number | null;
    anchorPath: string | null;
    anchorLayers: string[];
    errors: Array<{ code: string; path: string; message: string }>;
    warnings: string[];
    pass: boolean;
  }

  export interface StoryboardManifest {
    schemaVersion: "storyboard@1";
    blockManifestVersion: string;
    chapterId: string;
    fps: number;
    size: { width: number; height: number };
    durationInFrames: number;
    propsHash: string;
    shots: StoryboardShot[];
    pass: boolean;
    acceptedWithWarnings: string[];
  }

  export const KIT_MANIFEST_VERSION: string;

  export interface SlotManifest {
    name: string;
    required: boolean;
    accepts: string[];
  }

  export interface BlockManifest {
    id: string;
    tier: "block";
    archetype: string;
    name: string;
    when: string;
    tags: string[];
    slots: SlotManifest[];
    minNonTextLayers: number;
    anchorSlots: string[];
    recommends: string[];
    avoids: string[];
    example: string;
    exampleScene: unknown;
    supportedSizes: Array<{ width: number; height: number }>;
    since: string;
  }

  export const BLOCKS: readonly BlockManifest[];
  export const KIT_BLOCK_IDS: string[];
  export function blockManifest(id: string): BlockManifest | undefined;

  export interface SceneIssue {
    code: string;
    path: string;
    message: string;
  }

  export interface SceneCheckResult {
    ok: boolean;
    errors: SceneIssue[];
    warnings: string[];
    anchor: { ok: boolean; anchors: string[]; area: number; areaPct: number } | null;
  }

  export function validateScene(
    scene: unknown,
    options: {
      durationInFrames: number;
      words?: ReadonlyArray<{ t: string; f: number; n: number }>;
      size?: { width: number; height: number };
    },
  ): SceneCheckResult;

  export function stillFrame(durationInFrames: number, fraction: number): number;
  export function stillFileName(shotId: string, frame: number): string;

  export function buildStoryboardManifest(
    props: Props,
    options?: {
      chapterId?: string;
      stillPath?: (shot: ShotProps, still: { fraction: number; frame: number }) => string;
    },
  ): StoryboardManifest;

  export function renderShotStill(options: {
    serveUrl: string;
    publicDir?: string;
    props: Props;
    shot: ShotProps;
    frame: number;
    output: string;
  }): Promise<string>;

  export interface RunOptions {
    name: string;
    chapters: Props[];
    outDir: string;
    cacheDir?: string;
    publicDir?: string;
    root?: string;
    force?: boolean;
    freshBundle?: boolean;
    screenshots?: Array<{ shotId: string; frame: number; tag: string }>;
    log?: (message: string) => void;
  }

  export interface RunResult {
    finalFile: string;
    chapterFiles: string[];
    totalMs: number;
    [key: string]: unknown;
  }

  export function runProject(options: RunOptions): Promise<RunResult>;

  export function contentHash(value: unknown): string;
  export function toSrt(spec: unknown, options?: { chapterIndex?: number; maxCharsPerLine?: number }): string;
  export function extractCoverFrame(options: {
    video: string;
    output: string;
    atMs?: number;
    signal?: AbortSignal;
  }): Promise<string>;
}

declare module "@video/render/m1-demo" {
  export interface M1RecipeSubstitution {
    chapterId: string;
    shotId: string;
    from: string;
    to: string;
  }

  export interface M1DemoSubstitutionResult {
    spec: unknown;
    substitutions: M1RecipeSubstitution[];
  }

  export function applyM1DemoSubstitution(spec: unknown): M1DemoSubstitutionResult;

  export function m1RenderRecipe(recipe: string): "talking-card" | "keyword";
}
