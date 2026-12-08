import { parseSpec, type Scene, type SceneLayer, type VideoSpec } from "@video/spec";
import { textSimilarity } from "@video/verify";

/** fixer 只依赖 Issue 的最小结构，避免构建期依赖 verify 的 type 导出。 */
export interface StillFixIssue {
  shotId: string;
  rule: string;
}

/**
 * 静帧门的确定性 fixer（v0）：
 * - visual-anchor：freeform 纯文字镜补一个 accent ring 锚点；
 * - caption-duplication：删掉与口播整句复读的文本层（保留短标签）；
 * - reveal-late：把图层入场词改到镜头首词。
 *
 * 只改 Issue 指向的镜头；不认识的规则/非 freeform 结构返回 null，
 * 交给 Director / 模型修，避免“确定性修复”把画面改坏。
 */
export function fixStillIssues(
  spec: VideoSpec,
  errors: readonly StillFixIssue[],
): VideoSpec | null {
  const byShot = new Map<string, Set<string>>();
  for (const issue of errors) {
    if (!issue.shotId || issue.shotId === "manifest") continue;
    const set = byShot.get(issue.shotId) ?? new Set<string>();
    set.add(String(issue.rule));
    byShot.set(issue.shotId, set);
  }
  if (byShot.size === 0) return null;

  const next = structuredClone(spec);
  let changed = false;

  for (const chapter of next.chapters) {
    const words = chapter.measurement.words;
    for (const shot of chapter.shots) {
      const rules = byShot.get(shot.id);
      const scene = shot.scene as Scene | undefined;
      if (!rules || !scene) continue;

      if (
        rules.has("visual-anchor") &&
        scene.archetype === "freeform" &&
        !scene.layers.some((layer) => layer.kind !== "text")
      ) {
        const maxLayerId = Math.max(
          0,
          ...scene.layers.map((layer) => Number(/^l(\d+)$/u.exec(layer.id)?.[1] ?? 0)),
        );
        const anchor: SceneLayer = {
          id: `l${String(maxLayerId + 1).padStart(2, "0")}`,
          kind: "shape",
          slot: `free-anchor-${shot.id}`,
          region: [0.66, 0.1, 0.26, 0.26],
          shape: "ring",
          fill: "accent",
          alpha: 0.35,
          motion: { preset: "scale-in" },
        };
        scene.layers.push(anchor);
        changed = true;
      }

      if (rules.has("caption-duplication")) {
        const transcript = words
          .slice(shot.fromWord, shot.toWord + 1)
          .map((word) => word.t)
          .join("");
        const kept = scene.layers.filter((layer) => {
          if (layer.kind !== "text") return true;
          if (layer.text.length < 6) return true;
          return textSimilarity(layer.text, transcript) < 0.8;
        });
        if (kept.length !== scene.layers.length) {
          scene.layers = kept;
          changed = true;
        }
      }

      if (rules.has("reveal-late")) {
        for (const layer of scene.layers) {
          if (layer.motion?.atWord !== undefined) {
            layer.motion = { ...layer.motion, atWord: shot.fromWord };
            changed = true;
          }
        }
      }
    }
  }

  if (!changed) return null;
  next.revision = spec.revision + 1;
  return parseSpec(next);
}
