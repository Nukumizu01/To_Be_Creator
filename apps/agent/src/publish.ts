import type { VideoSpec } from "@video/spec";

/**
 * 发布元数据 v1（Phase 2-5）。
 *
 * 只做确定性生成，不联网、不调模型：
 * - 标题：Spec title → brief topic → 兜底；
 * - 简介：主题 / 口吻 / 受众 / 镜头数 / 时长；
 * - 话题标签：主题词 + 科普类固定标签，去重限量；
 * - 文件名：安全字符 + .mp4；
 * - 导出清单：video / cover / srt 的相对 URL，而不是本机路径。
 */

export const PUBLISH_TITLE_MAX = 60;
export const PUBLISH_DESC_MAX = 500;
export const PUBLISH_TAGS_MAX = 8;

export interface PublishBriefInput {
  topic?: string;
  tone?: string;
  audience?: string;
}

export interface PublishFiles {
  video: string;
  cover?: string;
  srt?: string;
}

export interface PublishManifest {
  version: 1;
  threadId: string;
  platform: "generic";
  title: string;
  description: string;
  hashtags: string[];
  fileName: string;
  files: PublishFiles;
  video: { width: number; height: number; fps: number; durationSec: number };
  createdAt: string;
}

export interface BuildPublishInput {
  threadId: string;
  title?: string;
  brief?: PublishBriefInput | null;
  spec?: VideoSpec | null;
  render?: { width: number; height: number; fps: number } | null;
  files: PublishFiles;
  now?: () => number;
}

function clip(text: string, max: number): string {
  const value = text.trim();
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(1, max - 1))}…`;
}

export function sanitizePublishFileName(title: string, fallback: string): string {
  const safe = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 40);
  return `${safe || fallback}.mp4`;
}

export function buildHashtags(input: {
  topic?: string;
  title?: string;
  hasSpec: boolean;
}): string[] {
  const text = `${input.topic ?? ""} ${input.title ?? ""}`;
  const normalizedTopic = (input.topic ?? "").replace(/[，。！？、：；,.!?:;\s]/gu, "");
  const tags: string[] = [];

  if (normalizedTopic.length >= 2 && normalizedTopic.length <= 20) {
    tags.push(`#${normalizedTopic}`);
  }
  if (/为什么|如何|怎么|原理|科普|解释|知识/u.test(text)) tags.push("#知识科普");
  if (/历史|古代|年代|战争/u.test(text)) tags.push("#历史");
  if (/代码|架构|技术|系统|算法/u.test(text)) tags.push("#技术");
  if (input.hasSpec) tags.push("#AI视频");
  tags.push("#VibeVideo");

  const seen = new Set<string>();
  return tags.filter((tag) => {
    if (seen.has(tag)) return false;
    seen.add(tag);
    return true;
  }).slice(0, PUBLISH_TAGS_MAX);
}

export function buildPublishManifest(input: BuildPublishInput): PublishManifest {
  const now = input.now ?? Date.now;
  const spec = input.spec ?? null;
  const chapter = spec?.chapters[0];
  const fps = input.render?.fps ?? spec?.size.fps ?? 30;
  const width = input.render?.width ?? spec?.size.width ?? 1080;
  const height = input.render?.height ?? spec?.size.height ?? 1920;
  const durationSec = spec
    ? Math.round(
        spec.chapters.reduce(
          (sum, item) => sum + item.measurement.asset.durationSamples / item.measurement.asset.sampleRate,
          0,
        ),
      )
    : 0;

  const topic = input.brief?.topic?.trim() ?? "";
  const title = clip(input.title?.trim() || topic || "未命名视频", PUBLISH_TITLE_MAX);

  const parts: string[] = [];
  if (topic) parts.push(`主题：${topic}`);
  if (input.brief?.tone?.trim()) parts.push(`口吻：${input.brief.tone.trim()}`);
  if (input.brief?.audience?.trim()) parts.push(`面向：${input.brief.audience.trim()}`);
  if (chapter) parts.push(`镜头：${chapter.shots.length} 个`);
  if (durationSec > 0) parts.push(`时长：${durationSec} 秒`);
  const description = clip(parts.join("｜") || "由 VibeVideo 生成的短视频。", PUBLISH_DESC_MAX);

  return {
    version: 1,
    threadId: input.threadId,
    platform: "generic",
    title,
    description,
    hashtags: buildHashtags({ topic, title, hasSpec: spec !== null }),
    fileName: sanitizePublishFileName(title, input.threadId),
    files: { ...input.files },
    video: { width, height, fps, durationSec },
    createdAt: new Date(now()).toISOString(),
  };
}
