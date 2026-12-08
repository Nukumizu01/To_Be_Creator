import type { CompiledStyle, StylePack, StylePackId } from "./types.ts";
import { STYLE_PACKS } from "./packs.ts";
import { isStylePackId } from "./validate.ts";

/**
 * 把 Style Pack 编译成 Spec 已有字段：
 * - theme：palette / font / caption / motion；
 * - scene：backdrop / camera / 首镜 fade。
 *
 * 不扩 Spec schema；旧 Spec 仍可渲染。
 */
export function compileStyle(
  pack: StylePack,
  options: { maxCharsPerLine?: number; safeBottomPx?: number } = {},
): CompiledStyle {
  return {
    theme: {
      palette: [pack.palette[0], pack.palette[1], pack.palette[2]],
      font: pack.type.font,
      caption: {
        maxCharsPerLine: options.maxCharsPerLine ?? 14,
        maxLines: 1,
        safeBottomPx: options.safeBottomPx ?? 240,
        style: pack.captionStyle,
      },
      motion: pack.motion,
    },
    scene: {
      backdrop: pack.backdrop,
      camera: pack.camera,
      transitionIn: "fade",
    },
  };
}

export function getStylePack(id: StylePackId): StylePack {
  const pack = STYLE_PACKS.find((item) => item.id === id);
  if (!pack) throw new Error(`未知 Style Pack：${id}`);
  return pack;
}

/**
 * 选择 Style Pack：
 * - 显式指定优先；
 * - 环境变量 AGENT_STYLE_PACK 次之；
 * - 都没命中返回 undefined，由调用方回落到旧 mood 逻辑。
 */
export function selectStylePack(
  explicit?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): StylePack | undefined {
  const candidate = explicit ?? env["AGENT_STYLE_PACK"];
  return isStylePackId(candidate) ? getStylePack(candidate) : undefined;
}
