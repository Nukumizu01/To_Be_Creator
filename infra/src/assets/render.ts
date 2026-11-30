/**
 * 给 packages/render（D 线）的 AssetResolver 实现。
 *
 * 契约（与 packages/render/src/types.ts 对齐）：
 *   local      → { src: file:// URL（预览定位符）, file: 绝对路径（ffmpeg） }
 *   R2 / OSS   → { src: 预签名 URL }
 *
 * 注意（决策 A）：local 的 `src` 是 `file://`，**不要**直接当 Remotion `staticFile` 用；
 * 预览侧如何映射到 public/ 由 D 负责（infra 不写 render 目录）。`file` 只给 ffmpeg。
 * 云端 `src` 是 https 预签名 URL，可直接给 Remotion / ffmpeg。
 *
 * 两种调用方式等价：`resolver(assetId)` 或 `resolver.resolveAsset(assetId)`。
 */
import { pathToFileURL } from "node:url";
import type { AssetStore } from "./store.js";

export interface RenderAssetRef {
  /** 预览定位符：local 为 file://，云端为 https 预签名 URL */
  src: string;
  /** ffmpeg 直接读的绝对路径（仅 local） */
  file?: string;
}

export interface RenderAssetResolver {
  (assetId: string): Promise<RenderAssetRef>;
  /** 显式命名，便于按 AssetResolver 接口接线 */
  resolveAsset(assetId: string): Promise<RenderAssetRef>;
}

export interface RenderAssetResolverOptions {
  /** 云端预签名有效期（秒），默认 1 小时 */
  expiresIn?: number;
}

export function createRenderAssetResolver(
  store: AssetStore,
  options: RenderAssetResolverOptions = {},
): RenderAssetResolver {
  const resolveAsset = async (assetId: string): Promise<RenderAssetRef> => {
    const resolved = await store.resolveAsset(assetId);
    if (resolved.localPath) {
      // 决策 A：src 只作预览定位符；D 负责映射到自己的 public/ 后再 staticFile。
      return { src: pathToFileURL(resolved.localPath).href, file: resolved.localPath };
    }
    const src = await store.signedUrl(assetId, { expiresIn: options.expiresIn ?? 3600 });
    return { src };
  };

  return Object.assign(resolveAsset, { resolveAsset });
}
