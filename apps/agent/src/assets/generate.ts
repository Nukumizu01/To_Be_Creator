import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseSpec, type SceneLayer, type VideoSpec } from "@video/spec";
import { AssetStore, type Asset, type AssetProvenance } from "./store.js";

/**
 * AI 图 P3（Phase 2-6）：asset.plan → asset.generate → asset.register。
 *
 * 硬约束：
 * - 只允许 L2 主视觉（hero）与封面（cover）两种 role；
 * - 提示词固定带 negative：text / letters / numbers / data chart / HUD / logo；
 * - 注册必须带 provenance（provider / model / prompt / seed / role / generatedAt）；
 * - 主视觉只能挂到 freeform scene 的 image 图层；旧 recipe 场景只写 shot.image。
 */

export const P3_NEGATIVE_PROMPT =
  "text, letters, numbers, typography, data chart, table, HUD, UI, logo, watermark";

export type AssetRole = "hero" | "cover";

export interface AssetPlanItem {
  id: string;
  role: AssetRole;
  shotId?: string;
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  seed: number;
}

export interface AssetPlan {
  version: 1;
  items: AssetPlanItem[];
}

export interface GeneratedImage {
  planId: string;
  role: AssetRole;
  shotId?: string;
  bytes: Buffer;
  mimeType: "image/png";
  provider: string;
  model: string;
  prompt: string;
  negativePrompt: string;
  seed: number;
  generatedAt: number;
}

export interface ImageGenerationProvider {
  readonly id: string;
  readonly model: string;
  generate(item: AssetPlanItem): Promise<GeneratedImage>;
}

export type AssetGenerationErrorCode =
  | "P3_ROLE_UNSUPPORTED"
  | "P3_PROMPT_INVALID"
  | "P3_SCENE_UNSUPPORTED"
  | "P3_ASSET_ID_INVALID"
  | "P3_EXPORT_FAILED";

export class AssetGenerationError extends Error {
  override readonly name = "AssetGenerationError";
  readonly code: AssetGenerationErrorCode;

  constructor(code: AssetGenerationErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/** 测试 / 离线用：不联网，返回确定性 PNG（尾部带 planId，避免 hero/cover 去重成同一资产）。 */
export class FakeImageProvider implements ImageGenerationProvider {
  readonly id = "fake-image";
  readonly model = "fake-sdxl-tiny";
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? Date.now;
  }

  async generate(item: AssetPlanItem): Promise<GeneratedImage> {
    return {
      planId: item.id,
      role: item.role,
      ...(item.shotId ? { shotId: item.shotId } : {}),
      bytes: Buffer.concat([ONE_PIXEL_PNG, Buffer.from(`\n${item.id}`)]),
      mimeType: "image/png",
      provider: this.id,
      model: this.model,
      prompt: item.prompt,
      negativePrompt: item.negativePrompt,
      seed: item.seed,
      generatedAt: this.now(),
    };
  }
}

export function planAssets(
  spec: VideoSpec,
  options: { includeCover?: boolean; now?: () => number } = {},
): AssetPlan {
  const chapter = spec.chapters[0];
  if (!chapter) throw new AssetGenerationError("P3_SCENE_UNSUPPORTED", "Spec 没有 chapter");
  const shot =
    chapter.shots.find((item) => /hero|title/u.test(item.block ?? "")) ?? chapter.shots[0]!;
  const canAttach = !shot.scene || shot.scene.archetype === "freeform";
  const claim = shot.visualClaim ?? shot.title ?? spec.title;
  const items: AssetPlanItem[] = [];

  if (canAttach) {
    items.push({
      id: `hero-${shot.id}`,
      role: "hero",
      shotId: shot.id,
      prompt: `Cinematic key visual for "${claim}", abstract light and geometry, no typography. Negative: ${P3_NEGATIVE_PROMPT}`,
      negativePrompt: P3_NEGATIVE_PROMPT,
      width: spec.size.width,
      height: spec.size.height,
      seed: 1_000,
    });
  }
  if (options.includeCover !== false) {
    items.push({
      id: "cover",
      role: "cover",
      prompt: `Editorial cover image for "${spec.title}", abstract light and geometry, no typography. Negative: ${P3_NEGATIVE_PROMPT}`,
      negativePrompt: P3_NEGATIVE_PROMPT,
      width: spec.size.width,
      height: spec.size.height,
      seed: 2_000,
    });
  }
  return { version: 1, items };
}

export async function generateAssets(
  plan: AssetPlan,
  provider: ImageGenerationProvider,
): Promise<GeneratedImage[]> {
  const out: GeneratedImage[] = [];
  for (const item of plan.items) {
    if (item.role !== "hero" && item.role !== "cover") {
      throw new AssetGenerationError("P3_ROLE_UNSUPPORTED", `P3 只允许 hero / cover，收到 ${item.role}`);
    }
    if (!item.negativePrompt.includes("text") || !item.negativePrompt.includes("HUD")) {
      throw new AssetGenerationError("P3_PROMPT_INVALID", "P3 negative prompt 必须排除 text / HUD");
    }
    out.push(await provider.generate(item));
  }
  return out;
}

export interface RegisteredGeneratedAsset {
  generated: GeneratedImage;
  asset: Asset;
}

export function registerGeneratedAssets(
  store: AssetStore,
  generated: readonly GeneratedImage[],
): RegisteredGeneratedAsset[] {
  const dir = mkdtempSync(path.join(tmpdir(), "vv-p3-"));
  try {
    return generated.map((image) => {
      const file = path.join(dir, `${image.planId}.png`);
      writeFileSync(file, image.bytes);
      const provenance: AssetProvenance = {
        provider: image.provider,
        model: image.model,
        prompt: image.prompt,
        negativePrompt: image.negativePrompt,
        seed: image.seed,
        role: image.role,
        ...(image.shotId ? { shotId: image.shotId } : {}),
        generatedAt: image.generatedAt,
      };
      const { asset } = store.register({
        file,
        kind: "image",
        license: { type: "ai-generated", source: `${image.provider}/${image.model}` },
        provenance,
        name: `${image.role}-${image.planId}.png`,
      });
      return { generated: image, asset };
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function nextLayerId(layers: readonly SceneLayer[]): string {
  const max = Math.max(0, ...layers.map((layer) => Number(/^l(\d+)$/u.exec(layer.id)?.[1] ?? 0)));
  return `l${String(max + 1).padStart(2, "0")}`;
}

export function attachHeroImage(
  spec: VideoSpec,
  input: { shotId: string; assetId: string; focalPoint?: { x: number; y: number } },
): VideoSpec {
  if (!/^sha256:[a-f0-9]{64}$/u.test(input.assetId)) {
    throw new AssetGenerationError("P3_ASSET_ID_INVALID", `assetId 非法：${input.assetId}`);
  }
  const next = structuredClone(spec);
  const shot = next.chapters[0]?.shots.find((item) => item.id === input.shotId);
  if (!shot) throw new AssetGenerationError("P3_SCENE_UNSUPPORTED", `镜头 ${input.shotId} 不存在`);

  if (!shot.scene) {
    shot.image = {
      assetId: input.assetId,
      fit: "cover",
      ...(input.focalPoint ? { focalPoint: input.focalPoint } : {}),
    };
  } else if (shot.scene.archetype === "freeform") {
    shot.scene.layers.push({
      id: nextLayerId(shot.scene.layers),
      kind: "image",
      slot: "free-image-hero",
      region: [0.05, 0.08, 0.9, 0.62],
      assetId: input.assetId,
      fit: "cover",
      ...(input.focalPoint ? { focalPoint: input.focalPoint } : {}),
      motion: { preset: "fade" },
    });
  } else {
    throw new AssetGenerationError(
      "P3_SCENE_UNSUPPORTED",
      `P3 主视觉只支持 freeform scene，镜头 ${shot.id} 是 ${shot.scene.archetype}`,
    );
  }

  next.revision = spec.revision + 1;
  return parseSpec(next);
}

export interface ProjectAssetResult {
  plan: AssetPlan;
  generated: GeneratedImage[];
  registered: RegisteredGeneratedAsset[];
  spec: VideoSpec;
  coverAssetId?: string;
}

export async function generateProjectAssets(input: {
  spec: VideoSpec;
  store: AssetStore;
  provider: ImageGenerationProvider;
  includeCover?: boolean;
}): Promise<ProjectAssetResult> {
  const plan = planAssets(input.spec, {
    ...(input.includeCover === undefined ? {} : { includeCover: input.includeCover }),
  });
  const generated = await generateAssets(plan, input.provider);
  const registered = registerGeneratedAssets(input.store, generated);
  const hero = registered.find((item) => item.generated.role === "hero");
  const nextSpec =
    hero && hero.generated.shotId
      ? attachHeroImage(input.spec, {
          shotId: hero.generated.shotId,
          assetId: hero.asset.id,
        })
      : input.spec;
  const cover = registered.find((item) => item.generated.role === "cover");
  return {
    plan,
    generated,
    registered,
    spec: nextSpec,
    ...(cover ? { coverAssetId: cover.asset.id } : {}),
  };
}
