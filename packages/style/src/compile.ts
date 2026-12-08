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

export interface StyleChoiceInput {
  brief?: { topic?: string; tone?: string; audience?: string } | null;
  outline?: unknown;
  scriptText?: string;
}

/**
 * 内容推断：只在没有显式 pack / AGENT_STYLE_PACK 时使用。
 * 关键词只做风格锚点，不做语义理解；命中不了默认 noir-cinema。
 */
export function chooseStylePack(input: StyleChoiceInput): StylePack {
  const text = [
    input.brief?.topic,
    input.brief?.tone,
    input.brief?.audience,
    input.outline === undefined ? "" : JSON.stringify(input.outline),
    input.scriptText,
  ]
    .filter((item): item is string => typeof item === "string" && item.length > 0)
    .join("\n");

  if (/历史|年代|古代|战争|编年|朝代|世纪|典故|人文/u.test(text)) {
    return getStylePack("parchment");
  }
  if (/教程|步骤|如何|怎么|入门|操作|指南|拆解/u.test(text)) {
    return getStylePack("whiteboard-handdrawn");
  }
  if (/架构|系统|代码|工程|原理|技术|协议|算法|部署|数据库|接口/u.test(text)) {
    return getStylePack("blueprint");
  }
  if (/观点|评论|热点|现象|社会|消费|对比/u.test(text)) {
    return getStylePack("vox-collage");
  }
  if (/品牌|产品发布|人物|访谈|故事/u.test(text)) {
    return getStylePack("minimal-editorial");
  }
  return getStylePack("noir-cinema");
}
