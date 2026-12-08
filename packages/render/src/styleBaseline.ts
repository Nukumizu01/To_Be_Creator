/**
 * Golden still 基线：三风格抽帧的稳定指纹。
 *
 * 只存与画风有关的字段，不存图片、不存时间戳：
 * - sha256：整张 PNG 的确定性指纹；
 * - font / motion / palette：风格编译结果；
 * - averageRgb：粗粒度色彩指纹（跨平台时给 ±2 容差）。
 *
 * 图片本身在 out/（gitignore）；基线文件进 git，用于 `style:check`。
 */

export interface StyleBaselinePack {
  id: string;
  sha256: string;
  bytes: number;
  averageRgb: [number, number, number];
  font: string;
  motion: string;
  palette: [string, string, string];
}

export interface StyleBaseline {
  version: 1;
  spec: string;
  shotId: string;
  frame: number;
  packs: StyleBaselinePack[];
}

export function buildStyleBaseline(input: {
  spec: string;
  shotId: string;
  frame: number;
  results: readonly StyleBaselinePack[];
}): StyleBaseline {
  return {
    version: 1,
    spec: input.spec,
    shotId: input.shotId,
    frame: input.frame,
    packs: [...input.results]
      .map((pack) => ({ ...pack, palette: [...pack.palette] as [string, string, string] }))
      .sort((left, right) => left.id.localeCompare(right.id)),
  };
}

function rgbDistance(left: readonly number[], right: readonly number[]): number {
  return (
    Math.abs((left[0] ?? 0) - (right[0] ?? 0)) +
    Math.abs((left[1] ?? 0) - (right[1] ?? 0)) +
    Math.abs((left[2] ?? 0) - (right[2] ?? 0))
  );
}

export interface CompareStyleBaselineResult {
  ok: boolean;
  diffs: string[];
}

export function compareStyleBaseline(
  baseline: StyleBaseline,
  current: readonly StyleBaselinePack[],
  meta?: { spec?: string; shotId?: string; frame?: number },
): CompareStyleBaselineResult {
  const diffs: string[] = [];
  if (baseline.version !== 1) diffs.push(`基线版本不支持：${String(baseline.version)}`);
  if (meta?.spec !== undefined && meta.spec !== baseline.spec) {
    diffs.push(`spec 变化：${baseline.spec} → ${meta.spec}`);
  }
  if (meta?.shotId !== undefined && meta.shotId !== baseline.shotId) {
    diffs.push(`shotId 变化：${baseline.shotId} → ${meta.shotId}`);
  }
  if (meta?.frame !== undefined && meta.frame !== baseline.frame) {
    diffs.push(`frame 变化：${baseline.frame} → ${meta.frame}`);
  }

  const expected = new Map(baseline.packs.map((pack) => [pack.id, pack]));
  for (const pack of current) {
    const ref = expected.get(pack.id);
    if (!ref) {
      diffs.push(`新增 pack：${pack.id}`);
      continue;
    }
    expected.delete(pack.id);
    if (ref.sha256 !== pack.sha256) {
      diffs.push(`${pack.id}: sha256 ${ref.sha256.slice(0, 12)} → ${pack.sha256.slice(0, 12)}`);
    }
    if (ref.font !== pack.font) diffs.push(`${pack.id}: font ${ref.font} → ${pack.font}`);
    if (ref.motion !== pack.motion) diffs.push(`${pack.id}: motion ${ref.motion} → ${pack.motion}`);
    if (ref.palette.join(",") !== pack.palette.join(",")) {
      diffs.push(`${pack.id}: palette ${ref.palette.join(" / ")} → ${pack.palette.join(" / ")}`);
    }
    if (rgbDistance(ref.averageRgb, pack.averageRgb) > 2) {
      diffs.push(
        `${pack.id}: averageRgb ${ref.averageRgb.join(",")} → ${pack.averageRgb.join(",")}`,
      );
    }
  }
  for (const id of expected.keys()) diffs.push(`缺少 pack：${id}`);

  return { ok: diffs.length === 0, diffs };
}
