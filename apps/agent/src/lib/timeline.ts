import {
  parseSpec,
  resolveChapterShots,
  type Chapter,
  type Scene,
  type Shot,
  type VideoSpec,
} from "@video/spec";

/**
 * 时间线共编（Phase 2-2）。
 *
 * AI 与 UI 共用同一组 typed command；一次请求要么全部生效，要么全部不生效：
 * - 先校验 expectRevision；
 * - 在 structuredClone 上执行命令；
 * - 统一重算镜头帧号（resolveChapterShots）并 parseSpec；
 * - 成功后 revision + 1。
 *
 * 命令不允许写 startFrame / durationInFrames / 采样点：
 * 这些全部由 resolve 从 fromWord/toWord 派生。
 */

export interface TimelineShotUpdate {
  title?: string;
  /** null 表示删除。 */
  kicker?: string | null;
  bullets?: string[] | null;
  intent?: string | null;
  visualClaim?: string | null;
  textRole?: string | null;
  block?: string | null;
  /** null 表示删除画面，回落到 legacy recipe。 */
  scene?: Scene | null;
}

export type TimelineCommand =
  | { kind: "shot.update"; shotId: string; update: TimelineShotUpdate }
  | { kind: "shot.range"; shotId: string; fromWord: number; toWord: number }
  | { kind: "shot.split"; shotId: string; atWord: number }
  | { kind: "shot.merge"; shotId: string };

export interface TimelineEditOptions {
  expectRevision?: number;
  chapterIndex?: number;
}

export interface TimelineEditResult {
  spec: VideoSpec;
  revision: number;
  changedShots: string[];
}

export type TimelineErrorCode =
  | "TIMELINE_REVISION_CONFLICT"
  | "TIMELINE_EMPTY"
  | "TIMELINE_CHAPTER_NOT_FOUND"
  | "TIMELINE_SHOT_NOT_FOUND"
  | "TIMELINE_UPDATE_EMPTY"
  | "TIMELINE_RANGE_INVALID"
  | "TIMELINE_COVERAGE_INVALID"
  | "TIMELINE_ID_EXHAUSTED";

export class TimelineError extends Error {
  override readonly name = "TimelineError";
  readonly code: TimelineErrorCode;
  readonly status: number;

  constructor(code: TimelineErrorCode, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function shotIndex(chapter: Chapter, shotId: string): number {
  const index = chapter.shots.findIndex((shot) => shot.id === shotId);
  if (index < 0) {
    throw new TimelineError("TIMELINE_SHOT_NOT_FOUND", `镜头 ${shotId} 不存在`);
  }
  return index;
}

function nextShotId(shots: readonly Shot[]): string {
  let max = 0;
  for (const shot of shots) {
    const match = /^sh(\d{2,3})$/u.exec(shot.id);
    if (match) max = Math.max(max, Number(match[1]));
  }
  const next = max + 1;
  if (next > 999) throw new TimelineError("TIMELINE_ID_EXHAUSTED", "镜头 id 已用尽（sh999）");
  return `sh${String(next).padStart(2, "0")}`;
}

function updateShot(shot: Shot, update: TimelineShotUpdate): boolean {
  let changed = false;
  if (update.title !== undefined) {
    shot.title = update.title;
    changed = true;
  }
  if (update.kicker !== undefined) {
    if (update.kicker === null) delete shot.kicker;
    else shot.kicker = update.kicker;
    changed = true;
  }
  if (update.bullets !== undefined) {
    if (update.bullets === null) delete shot.bullets;
    else shot.bullets = [...update.bullets];
    changed = true;
  }
  if (update.intent !== undefined) {
    if (update.intent === null) delete shot.intent;
    else shot.intent = update.intent;
    changed = true;
  }
  if (update.visualClaim !== undefined) {
    if (update.visualClaim === null) delete shot.visualClaim;
    else shot.visualClaim = update.visualClaim;
    changed = true;
  }
  if (update.textRole !== undefined) {
    if (update.textRole === null) delete shot.textRole;
    else shot.textRole = update.textRole;
    changed = true;
  }
  if (update.block !== undefined) {
    if (update.block === null) delete shot.block;
    else shot.block = update.block;
    changed = true;
  }
  if (update.scene !== undefined) {
    if (update.scene === null) delete shot.scene;
    else shot.scene = structuredClone(update.scene);
    changed = true;
  }
  return changed;
}

function clampSceneToRange(shot: Shot): void {
  if (!shot.scene) return;
  shot.scene.layers = shot.scene.layers.filter((layer) => {
    const atWord = layer.motion?.atWord;
    return atWord === undefined || (atWord >= shot.fromWord && atWord <= shot.toWord);
  });
  if (!shot.scene.layers.some((layer) => layer.kind !== "text")) delete shot.scene;
}

function validateCoverage(chapter: Chapter): void {
  const words = chapter.measurement.words.length;
  if (chapter.shots.length === 0) {
    throw new TimelineError("TIMELINE_COVERAGE_INVALID", "章内至少需要 1 个镜头");
  }
  const ids = new Set<string>();
  let expected = 0;
  for (const shot of chapter.shots) {
    if (ids.has(shot.id)) {
      throw new TimelineError("TIMELINE_COVERAGE_INVALID", `镜头 id 重复：${shot.id}`);
    }
    ids.add(shot.id);
    if (shot.fromWord !== expected) {
      throw new TimelineError(
        "TIMELINE_COVERAGE_INVALID",
        `镜头 ${shot.id} 的 fromWord=${shot.fromWord}，期望 ${expected}（词流必须连续覆盖）`,
      );
    }
    if (shot.toWord < shot.fromWord) {
      throw new TimelineError(
        "TIMELINE_COVERAGE_INVALID",
        `镜头 ${shot.id} 的 toWord=${shot.toWord} 小于 fromWord=${shot.fromWord}`,
      );
    }
    expected = shot.toWord + 1;
  }
  if (expected !== words) {
    throw new TimelineError(
      "TIMELINE_COVERAGE_INVALID",
      `镜头只覆盖到 ${expected} 个词，实际 ${words} 个（末镜必须覆盖最后一个字）`,
    );
  }
}

export function applyTimelineCommands(
  spec: VideoSpec,
  commands: readonly TimelineCommand[],
  options: TimelineEditOptions = {},
): TimelineEditResult {
  if (options.expectRevision !== undefined && options.expectRevision !== spec.revision) {
    throw new TimelineError(
      "TIMELINE_REVISION_CONFLICT",
      `revision 冲突：期望 ${options.expectRevision}，实际 ${spec.revision}`,
      409,
    );
  }
  if (commands.length === 0) {
    throw new TimelineError("TIMELINE_EMPTY", "commands 不能为空");
  }

  const next = structuredClone(spec);
  const chapterIndex = options.chapterIndex ?? 0;
  const chapter = next.chapters[chapterIndex];
  if (!chapter) {
    throw new TimelineError("TIMELINE_CHAPTER_NOT_FOUND", `章节 ${chapterIndex} 不存在`);
  }

  const changed = new Set<string>();
  for (const command of commands) {
    if (command.kind === "shot.update") {
      const shot = chapter.shots[shotIndex(chapter, command.shotId)]!;
      if (!updateShot(shot, command.update)) {
        throw new TimelineError("TIMELINE_UPDATE_EMPTY", `镜头 ${command.shotId} 的 update 为空`);
      }
      changed.add(shot.id);
      continue;
    }
    if (command.kind === "shot.range") {
      if (
        !Number.isInteger(command.fromWord) ||
        !Number.isInteger(command.toWord) ||
        command.fromWord > command.toWord
      ) {
        throw new TimelineError("TIMELINE_RANGE_INVALID", "fromWord/toWord 必须是递增整数");
      }
      const shot = chapter.shots[shotIndex(chapter, command.shotId)]!;
      shot.fromWord = command.fromWord;
      shot.toWord = command.toWord;
      clampSceneToRange(shot);
      changed.add(shot.id);
      continue;
    }
    if (command.kind === "shot.split") {
      const index = shotIndex(chapter, command.shotId);
      const shot = chapter.shots[index]!;
      if (
        !Number.isInteger(command.atWord) ||
        command.atWord <= shot.fromWord ||
        command.atWord > shot.toWord
      ) {
        throw new TimelineError(
          "TIMELINE_RANGE_INVALID",
          `atWord=${command.atWord} 必须落在 (${shot.fromWord}, ${shot.toWord}]`,
        );
      }
      const newId = nextShotId(chapter.shots);
      const newShot: Shot = {
        id: newId,
        fromWord: command.atWord,
        toWord: shot.toWord,
        recipe: shot.recipe,
        ...(shot.title ? { title: shot.title } : {}),
        ...(shot.kicker ? { kicker: shot.kicker } : {}),
        ...(shot.beatType ? { beatType: shot.beatType } : {}),
        ...(shot.intent ? { intent: shot.intent } : {}),
        ...(shot.visualClaim ? { visualClaim: shot.visualClaim } : {}),
        ...(shot.textRole ? { textRole: shot.textRole } : {}),
        ...(shot.block ? { block: shot.block } : {}),
        startFrame: 0,
        durationInFrames: 1,
      };
      shot.toWord = command.atWord - 1;
      clampSceneToRange(shot);
      chapter.shots.splice(index + 1, 0, newShot);
      changed.add(shot.id);
      changed.add(newId);
      continue;
    }
    if (command.kind === "shot.merge") {
      const index = shotIndex(chapter, command.shotId);
      const shot = chapter.shots[index]!;
      const nextShot = chapter.shots[index + 1];
      if (!nextShot) {
        throw new TimelineError(
          "TIMELINE_RANGE_INVALID",
          `镜头 ${shot.id} 没有下一个镜头可合并`,
        );
      }
      shot.toWord = nextShot.toWord;
      chapter.shots.splice(index + 1, 1);
      changed.add(shot.id);
      changed.add(nextShot.id);
      continue;
    }
    const exhaustive: never = command;
    throw new TimelineError("TIMELINE_RANGE_INVALID", `未知命令：${String(exhaustive)}`);
  }

  validateCoverage(chapter);
  const resolved = resolveChapterShots(chapter, next.size.fps, ["chapters", chapterIndex]);
  if (!resolved.ok) {
    throw new TimelineError(
      "TIMELINE_COVERAGE_INVALID",
      resolved.issues.map((issue) => issue.message).join("；"),
    );
  }
  chapter.shots = resolved.shots;
  next.revision = spec.revision + 1;
  return { spec: parseSpec(next), revision: next.revision, changedShots: [...changed] };
}
