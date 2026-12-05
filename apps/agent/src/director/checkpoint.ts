/**
 * Checkpoint：预算停止 / 异常停止时保存可续跑快照。
 *
 * 只保存可序列化内容：plan、budget、最近结果、artifact 指针、trace 尾部。
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Checkpoint } from "./types.js";

export function checkpointDir(root: string): string {
  return join(resolve(root), "checkpoints");
}

export function checkpointFile(root: string, runId: string): string {
  return join(checkpointDir(root), `${runId}.json`);
}

export async function saveCheckpoint(root: string, checkpoint: Checkpoint): Promise<string> {
  const file = checkpointFile(root, checkpoint.runId);
  await mkdir(checkpointDir(root), { recursive: true });
  await writeFile(file, `${JSON.stringify(checkpoint, null, 2)}\n`, "utf8");
  return file;
}

export async function loadCheckpoint(root: string, runId: string): Promise<Checkpoint | null> {
  try {
    const raw = await readFile(checkpointFile(root, runId), "utf8");
    return JSON.parse(raw) as Checkpoint;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
