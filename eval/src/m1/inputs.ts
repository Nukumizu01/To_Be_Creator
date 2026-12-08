/**
 * M1 输入目录加载：spec / storyboard / verify.stills / trace。
 *
 * 四条输入缺一不可；任何一条缺失、无法解析、或彼此不是同一次运行，
 * 都显式失败，不补默认值、不造指标。
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  parseSpec,
  summarizeSpec,
  type SpecSummary,
  type VideoSpec,
} from "@video/spec";
import {
  StoryboardManifestSchema,
  TraceEventSchema,
  VerifyStillsReportSchema,
  type M1InputFile,
  type StoryboardManifest,
  type TraceEvent,
  type VerifyStillsReport,
} from "./types.js";

export const M1_INPUT_FILES = {
  spec: "spec.json",
  storyboard: "storyboard.json",
  verifyStills: "verify-stills.json",
  trace: "trace.jsonl",
} as const;

export type M1InputFileName = (typeof M1_INPUT_FILES)[keyof typeof M1_INPUT_FILES];

export type M1InputErrorCode =
  | "M1_INPUT_MISSING"
  | "M1_INPUT_INVALID"
  | "M1_INPUT_STALE"
  | "M1_TRACE_EMPTY"
  | "M1_TRACE_INVALID"
  | "M1_TRACE_MULTI_RUN";

export class M1InputError extends Error {
  readonly code: M1InputErrorCode;

  constructor(code: M1InputErrorCode, message: string) {
    super(message);
    this.name = "M1InputError";
    this.code = code;
  }
}

export interface M1Artifacts {
  spec: VideoSpec;
  summary: SpecSummary;
  storyboard: StoryboardManifest;
  verifyStills: VerifyStillsReport;
  trace: TraceEvent[];
}

export interface M1LoadedInputs extends M1Artifacts {
  inputDir: string;
  files: M1InputFile[];
}

interface RawFile {
  name: string;
  path: string;
  text: string;
  bytes: number;
  sha256: string;
}

function readRequiredFile(inputDir: string, name: string): RawFile {
  const file = path.join(inputDir, name);
  if (!existsSync(file)) {
    throw new M1InputError("M1_INPUT_MISSING", `缺少 M1 输入文件：${file}`);
  }
  const stat = statSync(file);
  if (!stat.isFile()) {
    throw new M1InputError("M1_INPUT_INVALID", `M1 输入不是文件：${file}`);
  }
  const text = readFileSync(file, "utf8");
  return {
    name,
    path: file,
    text,
    bytes: stat.size,
    sha256: createHash("sha256").update(text).digest("hex"),
  };
}

function issueSummary(error: { issues: ReadonlyArray<{ path: PropertyKey[]; message: string }> }): string {
  return error.issues.map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`).join("; ");
}

function parseJsonFile(raw: RawFile): unknown {
  try {
    return JSON.parse(raw.text);
  } catch (error) {
    throw new M1InputError(
      "M1_INPUT_INVALID",
      `${raw.name} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function parseJsonWithSchema<T>(
  raw: RawFile,
  schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false; error: { issues: ReadonlyArray<{ path: PropertyKey[]; message: string }> } } },
): T {
  const parsed = schema.safeParse(parseJsonFile(raw));
  if (!parsed.success) {
    throw new M1InputError("M1_INPUT_INVALID", `${raw.name} 结构校验失败 -> ${issueSummary(parsed.error)}`);
  }
  return parsed.data;
}

/** 一行一个 TraceEvent；空行忽略，坏行带行号报错。 */
export function parseTraceJsonl(text: string): TraceEvent[] {
  const lines = text.split(/\r?\n/u);
  const events: TraceEvent[] = [];
  lines.forEach((line, index) => {
    if (line.trim().length === 0) return;
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch (error) {
      throw new M1InputError(
        "M1_TRACE_INVALID",
        `trace.jsonl 第 ${index + 1} 行不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const parsed = TraceEventSchema.safeParse(json);
    if (!parsed.success) {
      throw new M1InputError(
        "M1_TRACE_INVALID",
        `trace.jsonl 第 ${index + 1} 行结构校验失败 -> ${issueSummary(parsed.error)}`,
      );
    }
    events.push(parsed.data);
  });
  if (events.length === 0) {
    throw new M1InputError("M1_TRACE_EMPTY", "trace.jsonl 为空：没有可采集的 Agent 事件");
  }
  return events;
}

export function loadM1Inputs(inputDir: string): M1LoadedInputs {
  const files = {
    spec: readRequiredFile(inputDir, M1_INPUT_FILES.spec),
    storyboard: readRequiredFile(inputDir, M1_INPUT_FILES.storyboard),
    verifyStills: readRequiredFile(inputDir, M1_INPUT_FILES.verifyStills),
    trace: readRequiredFile(inputDir, M1_INPUT_FILES.trace),
  };

  let spec: VideoSpec;
  try {
    spec = parseSpec(parseJsonFile(files.spec));
  } catch (error) {
    if (error instanceof M1InputError) throw error;
    throw new M1InputError(
      "M1_INPUT_INVALID",
      `spec.json 未通过 parseSpec：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const summary = summarizeSpec(spec);

  const storyboard = parseJsonWithSchema(files.storyboard, StoryboardManifestSchema);
  const verifyStills = parseJsonWithSchema(files.verifyStills, VerifyStillsReportSchema);
  const trace = parseTraceJsonl(files.trace.text);

  assertInputsConsistent({ spec, summary, storyboard, verifyStills, trace });

  return {
    inputDir,
    spec,
    summary,
    storyboard,
    verifyStills,
    trace,
    files: [files.spec, files.storyboard, files.verifyStills, files.trace].map((file) => ({
      name: file.name,
      bytes: file.bytes,
      sha256: file.sha256,
    })),
  };
}

/** 交叉校验：四份产物必须来自同一次 Spec / 同一次 storyboard。 */
export function assertInputsConsistent(input: M1Artifacts): void {
  const { spec, summary, storyboard, verifyStills, trace } = input;

  const specShots = spec.chapters.flatMap((chapter) =>
    chapter.shots.map((shot) => ({ chapterId: chapter.id, shotId: shot.id })),
  );
  const specShotIds = specShots.map((shot) => shot.shotId).sort();
  const boardShotIds = storyboard.shots.map((shot) => shot.shotId).sort();

  if (specShotIds.length !== boardShotIds.length || specShotIds.some((id, index) => id !== boardShotIds[index])) {
    const missing = specShotIds.filter((id) => !boardShotIds.includes(id));
    const extra = boardShotIds.filter((id) => !specShotIds.includes(id));
    throw new M1InputError(
      "M1_INPUT_STALE",
      `storyboard 与 spec 的镜头不一致：缺少 [${missing.join(", ")}]，多出 [${extra.join(", ")}]`,
    );
  }

  if (storyboard.fps !== spec.size.fps) {
    throw new M1InputError(
      "M1_INPUT_STALE",
      `storyboard.fps=${storyboard.fps} 与 spec.size.fps=${spec.size.fps} 不一致；请用同一份 Spec 重跑 storyboard`,
    );
  }
  if (storyboard.size.width !== spec.size.width || storyboard.size.height !== spec.size.height) {
    throw new M1InputError(
      "M1_INPUT_STALE",
      `storyboard 画幅 ${storyboard.size.width}×${storyboard.size.height} 与 spec ${spec.size.width}×${spec.size.height} 不一致`,
    );
  }
  if (storyboard.durationInFrames !== summary.totalFrames) {
    throw new M1InputError(
      "M1_INPUT_STALE",
      `storyboard.durationInFrames=${storyboard.durationInFrames} 与 spec 总帧数=${summary.totalFrames} 不一致`,
    );
  }

  if (verifyStills.evidence.specId !== spec.id) {
    throw new M1InputError(
      "M1_INPUT_STALE",
      `verify-stills.json 属于 spec ${verifyStills.evidence.specId}，当前 spec 是 ${spec.id}`,
    );
  }
  if (verifyStills.evidence.specRevision !== spec.revision) {
    throw new M1InputError(
      "M1_INPUT_STALE",
      `verify-stills.json 的 spec revision=${verifyStills.evidence.specRevision}，当前 spec revision=${spec.revision}`,
    );
  }
  if (verifyStills.evidence.manifestPropsHash !== storyboard.propsHash) {
    throw new M1InputError(
      "M1_INPUT_STALE",
      `verify-stills.json 的 manifestPropsHash=${String(verifyStills.evidence.manifestPropsHash)} 与 storyboard.propsHash=${storyboard.propsHash} 不一致`,
    );
  }
  if (verifyStills.metrics.shotCount !== specShots.length) {
    throw new M1InputError(
      "M1_INPUT_STALE",
      `verify-stills.json 镜头数=${verifyStills.metrics.shotCount}，spec 镜头数=${specShots.length}`,
    );
  }
  if (verifyStills.evidence.shots !== specShots.length) {
    throw new M1InputError(
      "M1_INPUT_STALE",
      `verify-stills.json evidence.shots=${verifyStills.evidence.shots}，spec 镜头数=${specShots.length}`,
    );
  }

  const runIds = new Set(trace.map((event) => event.runId).filter((id): id is string => Boolean(id)));
  if (runIds.size > 1) {
    throw new M1InputError(
      "M1_TRACE_MULTI_RUN",
      `trace.jsonl 含多个 runId（${[...runIds].join(", ")}）；请只保留一次 M1 运行`,
    );
  }
}
