/**
 * 构建期 shim：@video/render 当前只导出 .ts 源码，没有 dist。
 *
 * typecheck 仍然解析真实源码（保证 API 不漂移）；只有 `tsc -p tsconfig.build.json`
 * 用这份声明，避免把 render/spec 的源码拉进 verify 的 rootDir。
 * 运行时 verify 真的 import @video/render，由 workspace 依赖解析。
 *
 * 只声明 verify 实际用到的 API；新增用法时同步这里。
 */
declare module "@video/render" {
  export interface Word {
    t: string;
    f: number;
    n: number;
  }

  export interface SceneIssue {
    code: string;
    path: string;
    message: string;
  }

  export interface AnchorCheck {
    ok: boolean;
    path: string;
    area: number;
    areaPct: number;
    anchors: string[];
    candidates: unknown[];
    issue?: SceneIssue;
  }

  export interface SceneCheckResult {
    ok: boolean;
    errors: SceneIssue[];
    warnings: string[];
    anchor: AnchorCheck | null;
  }

  export interface LayerMotion {
    preset: string;
    atFrame?: number;
    emphasis?: { preset: string; atFrame: number };
    [key: string]: unknown;
  }

  interface BaseLayer {
    id: string;
    kind: string;
    slot: string;
    motion: LayerMotion;
    [key: string]: unknown;
  }

  export interface TextLayer extends BaseLayer {
    kind: "text";
    text: string;
  }

  export interface ShapeLayer extends BaseLayer {
    kind: "shape";
    shape: string;
  }

  export interface IconLayer extends BaseLayer {
    kind: "icon";
    name: string;
  }

  export interface ChartLayer extends BaseLayer {
    kind: "chart";
    chart: {
      type: "bar" | "line" | "pie" | "counter";
      series: Array<{ label: string; value: number }>;
      unit?: string;
    };
  }

  export interface ImageLayer extends BaseLayer {
    kind: "image";
    src: string;
  }

  export type Layer = TextLayer | ShapeLayer | IconLayer | ChartLayer | ImageLayer;

  export interface Scene {
    archetype: string;
    layers: Layer[];
    [key: string]: unknown;
  }

  export interface ShotProps {
    id: string;
    from: number;
    durationInFrames: number;
    words: Word[];
    scene?: Scene;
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
    assets: (assetId: string) => { src: string; file?: string };
    [key: string]: unknown;
  }

  export function validateScene(
    scene: Scene,
    options: {
      durationInFrames: number;
      words?: readonly Word[];
      size?: { width: number; height: number };
    },
  ): SceneCheckResult;

  export function specToProps(
    spec: unknown,
    chapter: unknown,
    options: SpecToPropsOptions,
  ): Props;
}
