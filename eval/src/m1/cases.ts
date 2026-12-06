/**
 * M1 任务加载与覆盖校验。
 *
 * 固定 5 条；任何一条不合 schema、覆盖不到 8 类 beat、或缺少
 * numeric / abstract 形态，都直接拒绝运行，避免“少跑一条也能绿”。
 */

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { BEAT_TYPES } from "@video/spec";
import { PACKAGE_ROOT } from "../cases.js";
import { M1_BLOCKS, M1TaskSchema, type M1Task } from "./types.js";

export const M1_CASES_DIR = path.join(PACKAGE_ROOT, "m1", "cases");
export const M1_EXPECTED_CASES = 5;

export interface M1TaskSet {
  tasks: M1Task[];
  byId: Map<string, M1Task>;
  /** 任务内容哈希：报告里记录，防止偷偷改任务让指标变绿。 */
  hash: string;
}

export function loadM1Tasks(dir: string = M1_CASES_DIR): M1TaskSet {
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort();
  if (files.length === 0) throw new Error(`M1 任务为空：${dir}`);

  const tasks: M1Task[] = [];
  const byId = new Map<string, M1Task>();

  for (const file of files) {
    const raw = readFileSync(path.join(dir, file), "utf8");
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (error) {
      throw new Error(`M1 任务 JSON 解析失败 ${file}：${error instanceof Error ? error.message : String(error)}`);
    }
    const parsed = M1TaskSchema.safeParse(json);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
        .join("; ");
      throw new Error(`M1 任务校验失败 ${file} -> ${detail}`);
    }
    const value = parsed.data;
    if (path.basename(file, ".json") !== value.id) {
      throw new Error(`文件名必须等于 task.id：${file} vs ${value.id}`);
    }
    if (byId.has(value.id)) throw new Error(`M1 任务 id 重复：${value.id}`);
    byId.set(value.id, value);
    tasks.push(value);
  }

  assertM1Coverage(tasks);
  const hash = createHash("sha256")
    .update(JSON.stringify(tasks.map((task) => [task.id, task.beats, task.requiredBlocks, task.evidence])))
    .digest("hex")
    .slice(0, 16);

  return { tasks: [...tasks].sort((left, right) => left.id.localeCompare(right.id)), byId, hash };
}

export function assertM1Coverage(tasks: readonly M1Task[]): void {
  if (tasks.length !== M1_EXPECTED_CASES) {
    throw new Error(`M1 任务必须正好 ${M1_EXPECTED_CASES} 条，当前 ${tasks.length} 条`);
  }

  const ids = new Set(tasks.map((task) => task.id));
  if (ids.size !== tasks.length) throw new Error("M1 任务 id 重复");

  const beatTypes = new Set(tasks.flatMap((task) => task.beats.map((beat) => beat.type)));
  const missingBeats = BEAT_TYPES.filter((type) => !beatTypes.has(type));
  if (missingBeats.length > 0) {
    throw new Error(`M1 任务没有覆盖 8 类 beat，缺少：${missingBeats.join(", ")}`);
  }

  const kinds = new Set(tasks.map((task) => task.kind));
  if (!kinds.has("numeric")) throw new Error("M1 任务必须至少 1 条 numeric（带真实数字 + 来源）");
  if (!kinds.has("abstract")) throw new Error("M1 任务必须至少 1 条 abstract（纯抽象）");

  const blockUnion = new Set(tasks.flatMap((task) => task.requiredBlocks));
  const missingBlocks = M1_BLOCKS.filter((block) => !blockUnion.has(block));
  if (missingBlocks.length > 0) {
    throw new Error(`M1 任务没有覆盖全部 6 个 block，缺少：${missingBlocks.join(", ")}`);
  }

  for (const task of tasks) {
    const { min, max } = task.durationSec;
    if (min < 60 || max > 90 || min > max) {
      throw new Error(`${task.id} 时长 ${min}–${max}s 不在 M1 的 60–90s 区间`);
    }
    if (task.assets.images.length > 0) {
      throw new Error(`${task.id} 在 M1 不允许使用外部图片（assets.images 必须为空）`);
    }
  }
}
