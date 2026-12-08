/**
 * Artifact Store（M1）：文件系统 + JSON manifest。
 *
 * 约定（docs/agent-runtime-v1.0.md §4.2）：
 * - artifact 不可变；写入产生新 revision，旧文件不再改写；
 * - revision 从 1 单调递增；
 * - 每次写入带 parentRevision / contentHash / toolCallId / createdAt；
 * - 删除只做 tombstone（本实现先只提供 status 字段，不物理删）。
 *
 * 目录：
 *   <root>/manifest.json
 *   <root>/artifacts/<kind>/r<n>.json
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { contentHash } from "@video/spec";
import { isToolError, toolError } from "./errors.js";
import type { ArtifactRef, ArtifactSliceRequest, ArtifactStatus } from "./types.js";

interface ManifestRevision {
  revision: number;
  hash: string;
  status: ArtifactStatus;
  parentRevision: number | null;
  toolCallId: string;
  createdAt: string;
  summary: string;
  path: string;
}

interface ManifestEntry {
  latestRevision: number;
  revisions: ManifestRevision[];
}

interface Manifest {
  version: 1;
  projectId: string;
  updatedAt: string;
  artifacts: Record<string, ManifestEntry>;
}

interface RevisionFile {
  kind: string;
  revision: number;
  parentRevision: number | null;
  contentHash: string;
  toolCallId: string;
  createdAt: string;
  status: ArtifactStatus;
  summary: string;
  content: unknown;
}

export interface ArtifactStoreOptions {
  root: string;
  projectId?: string;
  now?: () => number;
}

export interface WriteArtifactOptions {
  toolCallId: string;
  /** number / null 会严格比对 latest；"any" 表示内部写入（plan/trace/checkpoint）。 */
  expectedRevision?: number | null | "any";
  parentRevision?: number | null;
  status?: ArtifactStatus;
  summary?: string;
}

export interface SlicedArtifact {
  kind: string;
  revision: number;
  hash: string;
  summary: string;
  value: unknown;
  truncated: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function stringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function clip(text: string, max = 360): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export function summarizeArtifact(kind: string, content: unknown): string {
  const record = asRecord(content);
  if (!record) return clip(stringify(content));

  switch (kind) {
    case "brief":
      return clip(
        `${str(record["topic"])} / ${num(record["durationSec"])}s / ${str(record["tone"])} / ${str(record["audience"])}`,
      );
    case "outline": {
      const sections = Array.isArray(record["sections"]) ? record["sections"] : [];
      const titles = sections
        .slice(0, 6)
        .map((section) => str(asRecord(section)?.["title"]))
        .filter(Boolean)
        .join(" / ");
      return clip(`${str(record["title"])}：${sections.length} 节 — ${titles}`);
    }
    case "script": {
      const sections = Array.isArray(record["sections"]) ? record["sections"] : [];
      const first = asRecord(sections[0]);
      return clip(
        `${str(record["title"])}：${num(record["totalHanChars"])} 字 / ${sections.length} 节；首段 ${clip(str(first?.["text"]), 80)}`,
      );
    }
    case "audio": {
      const draft = asRecord(record["specDraft"]);
      const chapter = asRecord(draft?.["chapter"]);
      const segments = Array.isArray(chapter?.["segments"]) ? chapter["segments"] : [];
      return clip(
        `音频 ${num(record["durationSamples"])} samples @ ${num(record["sampleRate"])}Hz；${segments.length} 段；wav=${str(record["wavPath"])}`,
      );
    }
    case "words": {
      const words = Array.isArray(record["words"]) ? record["words"] : [];
      const first = asRecord(words[0]);
      const last = asRecord(words.at(-1));
      return clip(`词流 ${words.length} 词；首=${str(first?.["t"])} 末=${str(last?.["t"])}`);
    }
    case "beats": {
      const beats = Array.isArray(record["beats"]) ? record["beats"] : [];
      const first = asRecord(beats[0]);
      return clip(
        `Beats ${beats.length} 拍；首拍 ${str(first?.["id"])} ${str(first?.["beatType"])} [${num(first?.["fromWord"])},${num(first?.["toWord"])}]`,
      );
    }
    case "shotPlan": {
      const shots = Array.isArray(record["shots"]) ? record["shots"] : [];
      const first = asRecord(shots[0]);
      const block = first?.["block"] ?? first?.["recipe"];
      return clip(`分镜 ${shots.length} 镜；首镜 ${str(first?.["id"])} ${str(block)}`);
    }
    case "scenePlan": {
      const shots = Array.isArray(record["shots"]) ? record["shots"] : [];
      const layers = shots.reduce((sum, shot) => {
        const scene = asRecord(asRecord(shot)?.["scene"]);
        return sum + (Array.isArray(scene?.["layers"]) ? (scene?.["layers"] as unknown[]).length : 0);
      }, 0);
      return clip(`ScenePlan ${shots.length} 镜 / ${layers} 层`);
    }
    case "specProposal": {
      const draft = asRecord(record["specDraft"]);
      const chapter = asRecord(draft?.["chapter"]);
      const shots = Array.isArray(chapter?.["shots"]) ? chapter["shots"] : [];
      return clip(`Spec 提案：${shots.length} 镜；已 resolve，尚未 validate`);
    }
    case "spec": {
      const summary = summarizeSpecLike(record);
      if (summary) return clip(summary);
      return clip(`Spec revision=${num(record["revision"])}`);
    }
    case "storyboard": {
      const shots = Array.isArray(record["shots"]) ? record["shots"] : [];
      const stills = shots.reduce(
        (sum, shot) => sum + (Array.isArray(asRecord(shot)?.["stills"]) ? (asRecord(shot)?.["stills"] as unknown[]).length : 0),
        0,
      );
      return clip(`Storyboard：${shots.length} 镜 / ${stills} still`);
    }
    case "render": {
      const status = str(record["status"]);
      const mp4 = record["mp4"] ? ` mp4=${str(record["mp4"])}` : "";
      return clip(`Render ${status}${mp4}；frames=${num(record["frames"])}`);
    }
    case "verifyStills":
    case "verifyVideo": {
      const errors = Array.isArray(record["errors"]) ? record["errors"].length : 0;
      const warns = Array.isArray(record["warns"]) ? record["warns"].length : 0;
      return clip(`Gate pass=${String(record["pass"])}；errors=${errors} warns=${warns}`);
    }
    case "plan": {
      const todos = Array.isArray(record["todos"]) ? record["todos"] : [];
      const done = todos.filter((todo) => str(asRecord(todo)?.["status"]) === "done").length;
      return clip(`计划 r${num(record["revision"])}：${done}/${todos.length} 完成`);
    }
    case "trace": {
      const events = Array.isArray(record["events"]) ? record["events"] : Array.isArray(record) ? record : [];
      return clip(`Trace：${events.length} 个事件`);
    }
    case "checkpoint":
      return clip(`Checkpoint：${str(record["stopReason"])} @ loop ${num(record["loopIndex"])}`);
    default:
      return clip(stringify(content));
  }
}

function summarizeSpecLike(record: Record<string, unknown>): string | null {
  const chapters = Array.isArray(record["chapters"]) ? record["chapters"] : null;
  if (!chapters) return null;
  let segments = 0;
  let words = 0;
  let shots = 0;
  for (const chapter of chapters) {
    const chapterRecord = asRecord(chapter);
    const script = asRecord(chapterRecord?.["script"]);
    const measurement = asRecord(chapterRecord?.["measurement"]);
    segments += Array.isArray(script?.["segments"]) ? script["segments"].length : 0;
    words += Array.isArray(measurement?.["words"]) ? measurement["words"].length : 0;
    shots += Array.isArray(chapterRecord?.["shots"]) ? chapterRecord["shots"].length : 0;
  }
  return `Spec：${chapters.length} 章 / ${segments} 段 / ${words} 词 / ${shots} 镜`;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
}

function num(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
}

/** 切片：按 shotId / JSON path / head / offset+limit 取内容。 */
export function sliceContent(
  kind: string,
  content: unknown,
  request: ArtifactSliceRequest | undefined,
  maxChars = 8_000,
): { value: unknown; truncated: boolean } {
  let value: unknown = content;

  if (request?.shotId) {
    value = findShot(value, request.shotId);
  } else if (request?.path && request.path.length > 0) {
    value = value;
    for (const segment of request.path) {
      if (Array.isArray(value) && typeof segment === "number") {
        value = value[segment];
      } else if (asRecord(value)) {
        value = (value as Record<string, unknown>)[String(segment)];
      } else {
        value = undefined;
        break;
      }
    }
  } else if (request?.head !== undefined) {
    value = head(value, request.head);
  }

  if (request?.offset !== undefined || request?.limit !== undefined) {
    const offset = request.offset ?? 0;
    const end = request.limit === undefined ? undefined : offset + request.limit;
    if (Array.isArray(value)) {
      value = value.slice(offset, end);
    } else {
      // beats / shotPlan / scenePlan 等 artifact 的数组在对象内部；
      // 允许 `{kind:"beats", slice:{offset:0,limit:20}}` 直接切 beats[]。
      const record = asRecord(value);
      if (record) {
        const arrayKey = ["beats", "shots", "segments", "words", "sections", "chapters"].find(
          (key) => Array.isArray(record[key]),
        );
        if (arrayKey) {
          value = { ...record, [arrayKey]: (record[arrayKey] as unknown[]).slice(offset, end) };
        }
      }
    }
  }

  const serialized = stringify(value);
  if (serialized.length <= maxChars) return { value, truncated: false };

  if (Array.isArray(value)) {
    let low = 0;
    let high = value.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (stringify(value.slice(0, mid)).length <= maxChars) low = mid;
      else high = mid - 1;
    }
    return { value: value.slice(0, low), truncated: low < value.length };
  }
  if (typeof value === "string") {
    return { value: value.slice(0, maxChars), truncated: true };
  }
  if (asRecord(value)) {
    const out: Record<string, unknown> = {};
    let used = 2;
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const piece = stringify({ [key]: item });
      if (used + piece.length > maxChars) return { value: out, truncated: true };
      out[key] = item;
      used += piece.length;
    }
    return { value: out, truncated: true };
  }
  return { value: clip(serialized, maxChars), truncated: true };
}

function head(value: unknown, count: number): unknown {
  if (Array.isArray(value)) return value.slice(0, count);
  if (typeof value === "string") return value.slice(0, count);
  const record = asRecord(value);
  if (record) {
    for (const key of ["sections", "beats", "shots", "segments", "words", "chapters"]) {
      if (Array.isArray(record[key])) return { ...record, [key]: record[key].slice(0, count) };
    }
  }
  return value;
}

function findShot(value: unknown, shotId: string): unknown {
  const record = asRecord(value);
  if (record && Array.isArray(record["shots"])) {
    const found = record["shots"].find((shot) => asRecord(shot)?.["id"] === shotId);
    if (found) return found;
  }
  if (record && Array.isArray(record["chapters"])) {
    for (const chapter of record["chapters"]) {
      const shots = asRecord(chapter)?.["shots"];
      if (Array.isArray(shots)) {
        const found = shots.find((shot) => asRecord(shot)?.["id"] === shotId);
        if (found) return found;
      }
    }
  }
  return undefined;
}

/** 文件系统 Artifact Store；同一实例的写操作串行化。 */
export class ArtifactStore {
  readonly root: string;
  readonly projectId: string;
  private readonly now: () => number;
  private manifest: Manifest | null = null;
  private loading: Promise<Manifest> | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: ArtifactStoreOptions) {
    this.root = resolve(options.root);
    this.projectId = options.projectId ?? "project_default";
    this.now = options.now ?? (() => Date.now());
  }

  get manifestFile(): string {
    return join(this.root, "manifest.json");
  }

  artifactDir(kind: string): string {
    assertKind(kind);
    return join(this.root, "artifacts", kind);
  }

  revisionFile(kind: string, revision: number): string {
    return join(this.artifactDir(kind), `r${revision}.json`);
  }

  async init(): Promise<void> {
    await this.load();
  }

  private async load(): Promise<Manifest> {
    if (this.manifest) return this.manifest;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      try {
        const raw = await readFile(this.manifestFile, "utf8");
        const parsed = JSON.parse(raw) as Manifest;
        this.manifest = parsed;
        return parsed;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        const manifest: Manifest = {
          version: 1,
          projectId: this.projectId,
          updatedAt: new Date(this.now()).toISOString(),
          artifacts: {},
        };
        this.manifest = manifest;
        return manifest;
      }
    })();
    return this.loading;
  }

  private async persist(manifest: Manifest): Promise<void> {
    manifest.updatedAt = new Date(this.now()).toISOString();
    await mkdir(dirname(this.manifestFile), { recursive: true });
    const tmp = `${this.manifestFile}.tmp`;
    await writeFile(tmp, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    await rename(tmp, this.manifestFile);
  }

  /** 串行写：避免两个工具同时更新 manifest。 */
  async write(
    kind: string,
    content: unknown,
    options: WriteArtifactOptions,
  ): Promise<ArtifactRef> {
    const run = this.queue.then(async () => {
      const manifest = await this.load();
      const entry = manifest.artifacts[kind];
      const latest = entry?.revisions.at(-1) ?? null;
      const expected = options.expectedRevision ?? "any";

      if (expected !== "any") {
        const current = latest?.revision ?? null;
        if (current !== expected) {
          throw toolError({
            code: "REVISION_CONFLICT",
            message: `artifact ${kind} 的 revision 不匹配：期望 ${String(expected)}，实际 ${String(current)}`,
            path: `artifacts.${kind}`,
            expected: `expectedRevision=${String(expected)}`,
            actual: `latestRevision=${String(current)}`,
            retryable: true,
            suggestion: "重新读取最新 revision 后重试",
            nextActions: ["artifact.get 读取最新 revision", "重试写入"],
          });
        }
      }

      const revision = latest ? latest.revision + 1 : 1;
      const createdAt = new Date(this.now()).toISOString();
      const hash = contentHash(content);
      const summary = options.summary ?? summarizeArtifact(kind, content);
      const status = options.status ?? "active";
      const relativePath = join("artifacts", kind, `r${revision}.json`);

      const file: RevisionFile = {
        kind,
        revision,
        parentRevision: options.parentRevision ?? latest?.revision ?? null,
        contentHash: hash,
        toolCallId: options.toolCallId,
        createdAt,
        status,
        summary,
        content,
      };

      const filePath = this.revisionFile(kind, revision);
      await mkdir(dirname(filePath), { recursive: true });
      try {
        await stat(filePath);
        throw toolError({
          code: "TOOL_INTERNAL_ERROR",
          message: `artifact revision 文件已存在，拒绝覆盖：${relativePath}`,
          path: relativePath,
          retryable: false,
          suggestion: "检查并发写入或手动清理损坏的 store",
          nextActions: ["artifact.list 检查 revision", "停止当前 run"],
        });
      } catch (error) {
        if (isToolError(error)) throw error;
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }

      const tmp = `${filePath}.tmp`;
      await writeFile(tmp, `${JSON.stringify(file, null, 2)}\n`, "utf8");
      await rename(tmp, filePath);

      const record: ManifestRevision = {
        revision,
        hash,
        status,
        parentRevision: file.parentRevision,
        toolCallId: options.toolCallId,
        createdAt,
        summary,
        path: relativePath,
      };
      if (!entry) {
        manifest.artifacts[kind] = { latestRevision: revision, revisions: [record] };
      } else {
        entry.latestRevision = revision;
        entry.revisions.push(record);
      }
      await this.persist(manifest);

      return {
        kind,
        revision,
        hash,
        status,
        parentRevision: file.parentRevision,
        toolCallId: options.toolCallId,
        createdAt,
        summary,
        path: relativePath,
      };
    });
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async readRevision(kind: string, revision: number): Promise<RevisionFile> {
    const filePath = this.revisionFile(kind, revision);
    try {
      return JSON.parse(await readFile(filePath, "utf8")) as RevisionFile;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw toolError({
          code: "PRECONDITION_FAILED",
          message: `artifact ${kind} r${revision} 不存在`,
          path: filePath,
          expected: `${kind} 已有 r${revision}`,
          actual: "未找到",
          suggestion: "先运行产出该 artifact 的工具",
          nextActions: ["artifact.list 查看可用 revision"],
        });
      }
      throw error;
    }
  }

  async latest(kind: string): Promise<{ ref: ArtifactRef; content: unknown } | null> {
    await this.queue;
    const manifest = await this.load();
    const entry = manifest.artifacts[kind];
    const revision = entry?.revisions.at(-1);
    if (!entry || !revision) return null;
    const file = await this.readRevision(kind, revision.revision);
    return {
      ref: {
        kind,
        revision: file.revision,
        hash: file.contentHash,
        status: file.status,
        parentRevision: file.parentRevision,
        toolCallId: file.toolCallId,
        createdAt: file.createdAt,
        summary: file.summary,
        path: revision.path,
      },
      content: file.content,
    };
  }

  async get(
    kind: string,
    revision?: number,
  ): Promise<{ ref: ArtifactRef; content: unknown } | null> {
    await this.queue;
    const manifest = await this.load();
    const entry = manifest.artifacts[kind];
    if (!entry) return null;
    const target = revision ?? entry.latestRevision;
    const record = entry.revisions.find((item) => item.revision === target);
    if (!record) return null;
    const file = await this.readRevision(kind, target);
    return {
      ref: {
        kind,
        revision: file.revision,
        hash: file.contentHash,
        status: file.status,
        parentRevision: file.parentRevision,
        toolCallId: file.toolCallId,
        createdAt: file.createdAt,
        summary: file.summary,
        path: record.path,
      },
      content: file.content,
    };
  }

  async slice(
    kind: string,
    revision: number | undefined,
    request: ArtifactSliceRequest | undefined,
    maxChars = 8_000,
  ): Promise<SlicedArtifact> {
    const found = await this.get(kind, revision);
    if (!found) {
      throw toolError({
        code: "PRECONDITION_FAILED",
        message: `artifact ${kind}${revision === undefined ? "" : ` r${revision}`} 不存在`,
        path: `artifacts.${kind}`,
        expected: "artifact 已存在",
        actual: "未找到",
        suggestion: "先用对应工具产出 artifact",
        nextActions: ["artifact.list 查看已有 artifact"],
      });
    }
    const sliced = sliceContent(kind, found.content, request, maxChars);
    return {
      kind,
      revision: found.ref.revision,
      hash: found.ref.hash,
      summary: found.ref.summary,
      value: sliced.value,
      truncated: sliced.truncated,
    };
  }

  async list(): Promise<ArtifactRef[]> {
    await this.queue;
    const manifest = await this.load();
    const refs: ArtifactRef[] = [];
    for (const [kind, entry] of Object.entries(manifest.artifacts)) {
      const latest = entry.revisions.at(-1);
      if (!latest) continue;
      refs.push({
        kind,
        revision: latest.revision,
        hash: latest.hash,
        status: latest.status,
        parentRevision: latest.parentRevision,
        toolCallId: latest.toolCallId,
        createdAt: latest.createdAt,
        summary: latest.summary,
        path: latest.path,
      });
    }
    return refs.sort((left, right) => left.kind.localeCompare(right.kind));
  }

  async revisions(kind: string): Promise<ManifestRevision[]> {
    await this.queue;
    const manifest = await this.load();
    return [...(manifest.artifacts[kind]?.revisions ?? [])];
  }

  async exists(kind: string): Promise<boolean> {
    await this.queue;
    const manifest = await this.load();
    return Boolean(manifest.artifacts[kind]?.revisions.length);
  }

  /** trace / checkpoint 这类内部写入也走 store，保证同一份审计链。 */
  async writeInternal(kind: string, content: unknown, toolCallId: string): Promise<ArtifactRef> {
    return this.write(kind, content, { toolCallId, expectedRevision: "any" });
  }
}

function assertKind(kind: string): void {
  if (!/^[A-Za-z][A-Za-z0-9_.-]*$/u.test(kind)) {
    throw toolError({
      code: "TOOL_INTERNAL_ERROR",
      message: `非法 artifact kind：${kind}`,
      path: "artifact.kind",
      suggestion: "使用字母开头的 kebab/camel 名称",
      nextActions: ["检查工具 writes 声明"],
    });
  }
}

export function hashInput(value: unknown): string {
  return createHash("sha256").update(stringify(value)).digest("hex").slice(0, 16);
}
