/**
 * 证据图路径的唯一生产者与校验器。
 *
 * 约定（web/API 直接读 `report.json` 的 `evidencePath` 做静态拼接）：
 *   - 永远是**相对 report 目录**的 POSIX 路径，形如 `evidence/002/loudness-000000.jpg`
 *   - 不含盘符、协议头、反斜杠、`.` / `..` 段、空段
 *   - verify 不提供静态文件服务、不开端口；report 与 evidence 由 infra 一起上传/托管
 *
 * `resolveEvidencePath()` 给 web/API 复用：它按同一套规则拒绝危险路径，
 * 并保证解析结果仍在 report 目录之内（防目录穿越）。
 */

import path from "node:path";

import type { VerifyReport } from "./types";

/** 证据图必须落在 report 目录下的这个子目录里 */
export const EVIDENCE_ROOT = "evidence";

const PROTOCOL = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const WINDOWS_DRIVE = /^[a-zA-Z]:/;

/** 把绝对文件路径转成相对 report 目录的 POSIX 路径，并立即校验。 */
export function toRelativeEvidencePath(reportDir: string, file: string): string {
  const relative = path.relative(path.resolve(reportDir), path.resolve(file)).split(path.sep).join("/");
  assertSafeEvidencePath(relative);
  return relative;
}

/**
 * 安全判定（纯函数）。返回 true 表示可以作为 `report.json` 的 evidencePath 使用。
 * 宁可拒绝可疑形态，也不要让 web 侧替我们兜底。
 */
export function isSafeEvidencePath(value: unknown): value is string {
  return isSafeRelative(value, 3);
}

/** `evidence/<videoId>` 这种目录（video.evidenceDir）只要两段。 */
export function isSafeEvidenceDir(value: unknown): value is string {
  return isSafeRelative(value, 2) && String(value).split("/").length === 2;
}

function isSafeRelative(value: unknown, minSegments: number): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) return false;
  if (value.includes("\0") || value.includes("\\")) return false;
  if (PROTOCOL.test(value) || WINDOWS_DRIVE.test(value)) return false;
  if (value.startsWith("/")) return false;
  // 百分号编码的穿越（%2e%2e / %2f / %5c）一律拒绝：我们只产出字面路径
  if (/%2e|%2f|%5c/i.test(value)) return false;

  const segments = value.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) return false;
  if (segments[0] !== EVIDENCE_ROOT) return false;
  return segments.length >= minSegments;
}

export function assertSafeEvidencePath(value: string): void {
  if (!isSafeEvidencePath(value)) {
    throw new Error(`evidencePath 不合法（必须是 ${EVIDENCE_ROOT}/<videoId>/<file> 的相对路径）：${JSON.stringify(value)}`);
  }
}

/**
 * web/API 侧的拼接入口：`resolveEvidencePath(reportDir, issue.evidencePath)`。
 * 不安全时抛错，而不是返回一个可能越界的路径。
 */
export function resolveEvidencePath(reportDir: string, evidencePath: string | null): string | null {
  if (evidencePath === null) return null;
  assertSafeEvidencePath(evidencePath);
  const root = path.resolve(reportDir);
  const resolved = path.resolve(root, ...evidencePath.split("/"));
  const inside = path.relative(root, resolved);
  if (inside.startsWith("..") || path.isAbsolute(inside)) {
    throw new Error(`evidencePath 解析后越出 report 目录：${evidencePath}`);
  }
  return resolved;
}

export interface UnsafeEvidencePath {
  videoId: string;
  issueId: string | null;
  evidencePath: string;
}

/** 报告级体检：任何一条不合规就返回清单，CLI 会直接失败（不写出坏报告）。 */
export function findUnsafeEvidencePaths(report: VerifyReport): UnsafeEvidencePath[] {
  const problems: UnsafeEvidencePath[] = [];
  for (const video of report.videos) {
    if (video.evidenceDir && !isSafeEvidenceDir(video.evidenceDir)) {
      problems.push({ videoId: video.id, issueId: null, evidencePath: video.evidenceDir });
    }
    for (const issue of video.issues) {
      if (issue.evidencePath !== null && !isSafeEvidencePath(issue.evidencePath)) {
        problems.push({ videoId: video.id, issueId: issue.id, evidencePath: issue.evidencePath });
      }
    }
  }
  return problems;
}
