/**
 * 白名单 patch（闸门 3）。
 *
 * AI 只能这样改 spec：给一组 `{op, path, value}`，路径必须命中白名单。
 * `id / 采样点 / 词流 / 帧号 / revision / schemaVersion` 一律不许模型写。
 *
 * `applyPatch` 的三条保证：
 * 1. **原子**：先深拷贝，全部 op 成功且通过 parseSpec 才返回；失败不污染原对象
 * 2. **派生量重算**：改完锚点后统一重跑 resolve，帧号永远由代码写
 * 3. **校验兜底**：结果必须过五条恒等式，否则整个 patch 被拒
 */

import { SpecPatchError, SpecValidationError, type PathSegment } from "./errors.js";
import { parseSpec } from "./parse.js";
import { resolveChapterShots } from "./resolve.js";
import type { VideoSpec } from "./spec.js";

/* ------------------------------------------------------------------ *
 * 白名单
 * ------------------------------------------------------------------ */

/**
 * 允许 AI 修改的路径。
 *
 * 为什么这些不在白名单里：
 * - `chapters[*].script.* / voice`：改台词 = 重新合成 + 重新对齐，属于管线动作，不是 patch
 * - `measurement.asset / words`：对齐器写，AI 写就是伪造时间
 * - `startFrame / durationInFrames`：派生量（applyPatch 会重算）
 * - `id / revision / schemaVersion / chapters[*].id`：不可变标识
 */
export const PATCHABLE_PATHS = [
  "title",
  "theme.palette",
  "theme.font",
  "theme.caption",
  "theme.caption.maxCharsPerLine",
  "theme.caption.maxLines",
  "theme.caption.safeBottomPx",
  "theme.caption.style",
  "theme.logo",
  "theme.motion",
  "audio.bgm",
  "audio.bgm.assetId",
  "audio.bgm.gainDb",
  "audio.bgm.loop",
  "audio.bgm.duckingDb",
  "audio.targetLufs",
  "chapters[*].title",
  "chapters[*].shots[*].recipe",
  "chapters[*].shots[*].title",
  "chapters[*].shots[*].kicker",
  "chapters[*].shots[*].bullets",
  "chapters[*].shots[*].cues",
  "chapters[*].shots[*].image",
  "chapters[*].shots[*].chart",
  "chapters[*].shots[*].code",
  "chapters[*].shots[*].scene",
  "chapters[*].shots[*].intent",
  "chapters[*].shots[*].beatType",
  "chapters[*].shots[*].visualClaim",
  "chapters[*].shots[*].textRole",
  "chapters[*].shots[*].block",
  "chapters[*].shots[*].fromWord",
  "chapters[*].shots[*].toWord",
] as const;

/* ------------------------------------------------------------------ *
 * patch 结构
 * ------------------------------------------------------------------ */

export type PatchOp =
  | { op: "replace"; path: string; value: unknown }
  | { op: "remove"; path: string };

export type SpecPatch = PatchOp[];

/* ------------------------------------------------------------------ *
 * 路径解析
 * ------------------------------------------------------------------ */

export type PathToken =
  | { kind: "key"; key: string }
  | { kind: "index"; index: number }
  | { kind: "anyIndex" }
  | { kind: "id"; id: string };

const KEY_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*/;
const BARE_ID_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** 支持 `$.a[0].b` / `a[*].b` / `chapters[ch01].shots[sh03].title`。 */
export function tokenizePath(path: string): PathToken[] {
  const tokens: PathToken[] = [];
  let index = 0;
  if (path.startsWith("$")) index = 1;

  while (index < path.length) {
    const char = path[index]!;

    if (char === ".") {
      const match = KEY_PATTERN.exec(path.slice(index + 1));
      if (match === null) throw new SpecPatchError("PATCH_PATH_INVALID", "路径的字段名非法", path);
      tokens.push({ kind: "key", key: match[0] });
      index += 1 + match[0].length;
      continue;
    }

    if (char === "[") {
      const close = path.indexOf("]", index);
      if (close < 0) throw new SpecPatchError("PATCH_PATH_INVALID", "路径缺少 ]", path);
      const raw = path.slice(index + 1, close).trim();
      if (raw === "*") {
        tokens.push({ kind: "anyIndex" });
      } else if (/^\d+$/.test(raw)) {
        tokens.push({ kind: "index", index: Number(raw) });
      } else if (/^"[^"]*"$/.test(raw) || /^'[^']*'$/.test(raw)) {
        tokens.push({ kind: "id", id: raw.slice(1, -1) });
      } else if (BARE_ID_PATTERN.test(raw)) {
        tokens.push({ kind: "id", id: raw });
      } else {
        throw new SpecPatchError("PATCH_PATH_INVALID", `路径下标 "${raw}" 非法`, path);
      }
      index = close + 1;
      continue;
    }

    /* 允许裸起手：`title` / `chapters[0]`（不强制 $ 或前导点） */
    if (index === 0) {
      const match = KEY_PATTERN.exec(path);
      if (match !== null) {
        tokens.push({ kind: "key", key: match[0] });
        index = match[0].length;
        continue;
      }
    }

    throw new SpecPatchError("PATCH_PATH_INVALID", `路径在 "${char}" 处非法`, path);
  }

  return tokens;
}

const PATCHABLE_TOKENS: ReadonlyArray<readonly PathToken[]> = PATCHABLE_PATHS.map((path) => tokenizePath(path));

function tokenMatches(pattern: PathToken, actual: PathToken): boolean {
  if (pattern.kind === "anyIndex") {
    return actual.kind === "index" || actual.kind === "id" || actual.kind === "anyIndex";
  }
  if (pattern.kind === "index") return actual.kind === "index" && pattern.index === actual.index;
  if (pattern.kind === "id") return actual.kind === "id" && pattern.id === actual.id;
  return actual.kind === "key" && pattern.key === actual.key;
}

function matchesWhitelist(tokens: readonly PathToken[]): boolean {
  return PATCHABLE_TOKENS.some(
    (pattern) =>
      pattern.length === tokens.length && pattern.every((token, index) => tokenMatches(token, tokens[index]!)),
  );
}

/** 这个路径能不能被 patch（给 Agent 的 tool schema 与前端用）。 */
export function isPatchable(path: string): boolean {
  return matchesWhitelist(tokenizePath(path));
}

/* ------------------------------------------------------------------ *
 * 应用
 * ------------------------------------------------------------------ */

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function applyAt(container: unknown, tokens: readonly PathToken[], op: PatchOp): number {
  if (tokens.length === 0) return 0;
  const [token, ...rest] = tokens as [PathToken, ...PathToken[]];

  if (token.kind === "key") {
    if (!isRecord(container)) return 0;

    if (rest.length === 0) {
      if (op.op === "remove") {
        if (!(token.key in container)) return 0;
        delete container[token.key];
        return 1;
      }
      /*
       * replace 允许新建“可选字段”：0.3 → 0.4 迁移后补 `scene` / 元数据必须走这里。
       * 未知字段仍会被 parseSpec 的 strictObject 拒绝，不会绕开契约。
       */
      container[token.key] = op.value;
      return 1;
    }

    return applyAt(container[token.key], rest, op);
  }

  if (!Array.isArray(container)) return 0;

  const targets: number[] = [];
  if (token.kind === "index") {
    if (token.index < 0 || token.index >= container.length) return 0;
    targets.push(token.index);
  } else if (token.kind === "anyIndex") {
    for (let i = 0; i < container.length; i += 1) targets.push(i);
  } else {
    container.forEach((item, i) => {
      if (isRecord(item) && item["id"] === token.id) targets.push(i);
    });
  }

  if (rest.length === 0) {
    if (op.op === "remove") {
      for (const i of [...targets].reverse()) container.splice(i, 1);
      return targets.length;
    }
    for (const i of targets) container[i] = op.value;
    return targets.length;
  }

  let applied = 0;
  for (const i of targets) applied += applyAt(container[i], rest, op);
  return applied;
}

function normalizeOp(raw: unknown, index: number): PatchOp {
  if (!isRecord(raw)) {
    throw new SpecPatchError("PATCH_OP_UNSUPPORTED", `第 ${index} 个 patch 不是对象`);
  }
  const op = raw["op"];
  const path = raw["path"];
  if (typeof path !== "string" || path.length === 0) {
    throw new SpecPatchError("PATCH_PATH_INVALID", `第 ${index} 个 patch 缺少 path`);
  }
  if (op === "remove") {
    return { op: "remove", path };
  }
  if (op === "replace") {
    if (!("value" in raw)) {
      throw new SpecPatchError("PATCH_OP_UNSUPPORTED", `第 ${index} 个 replace 缺少 value`, path);
    }
    return { op: "replace", path, value: raw["value"] };
  }
  throw new SpecPatchError(
    "PATCH_OP_UNSUPPORTED",
    `第 ${index} 个 patch 的 op 必须是 "replace" 或 "remove"`,
    path,
  );
}

/**
 * 应用 patch。失败抛 SpecPatchError（路径/权限）或 SpecValidationError（结果不合法）。
 * 永远不会修改传入的 spec。
 */
export interface ApplyPatchOptions {
  /**
   * 乐观并发：调用方基于哪个 revision 生成 patch。
   * 不匹配直接拒绝，不静默覆盖别人的修改。
   */
  expectRevision?: number;
}

export function applyPatch(
  spec: VideoSpec,
  patch: SpecPatch,
  options: ApplyPatchOptions = {},
): VideoSpec {
  if (!Array.isArray(patch)) {
    throw new SpecPatchError("PATCH_NOT_AN_ARRAY", "patch 必须是数组");
  }
  if (options.expectRevision !== undefined && options.expectRevision !== spec.revision) {
    throw new SpecPatchError(
      "PATCH_REVISION_CONFLICT",
      `revision 冲突：期望 ${options.expectRevision}，实际 ${spec.revision}`,
    );
  }

  const draft = structuredClone(spec) as VideoSpec;

  patch.forEach((rawOp, index) => {
    const op = normalizeOp(rawOp, index);
    const tokens = tokenizePath(op.path);

    if (tokens.length === 0) {
      throw new SpecPatchError("PATCH_PATH_INVALID", `第 ${index} 个 patch 不能指向根节点`, op.path);
    }
    if (!matchesWhitelist(tokens)) {
      throw new SpecPatchError(
        "PATCH_PATH_NOT_ALLOWED",
        `路径不在白名单（派生量/不可变标识由代码写）`,
        op.path,
      );
    }

    const applied = applyAt(draft, tokens, op);
    if (applied === 0) {
      throw new SpecPatchError("PATCH_TARGET_NOT_FOUND", "patch 路径没有匹配到任何字段", op.path);
    }
  });

  /* 投影层永远重算：锚点变了，帧号跟着变 */
  draft.chapters.forEach((chapter, ci) => {
    const resolved = resolveChapterShots(chapter, draft.size.fps, ["chapters", ci]);
    if (!resolved.ok) throw new SpecValidationError(resolved.issues, "invariant");
    chapter.shots = resolved.shots;
  });

  /* 每次成功 patch 产生新 revision；派生量已重算。 */
  draft.revision = spec.revision + 1;
  return parseSpec(draft);
}

/** 便于测试/调试：把路径解析成下标链。 */
export function describePatchPath(path: string): PathSegment[] {
  return tokenizePath(path).map((token) => {
    if (token.kind === "key") return token.key;
    if (token.kind === "index") return token.index;
    if (token.kind === "id") return token.id;
    return "*";
  });
}
