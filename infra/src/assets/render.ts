/**
 * 给 packages/render（D 线）的 AssetResolver 实现。
 *
 * 契约（与 packages/render/src/types.ts 对齐）：
 *   local      → { src: file:// URL, file: 绝对路径 }
 *   R2 / OSS   → { src: 预签名 URL }
 *
 * 渲染侧不改：它拿到 {src,file} 后自己决定用 staticFile 还是 ffmpeg。
 * 本文件只做“assetId → 可读位置”的解析，不碰 render 的目录与 public/。
 */
import { pathToFileURL } from "node:url";
import type { AssetStore } from "./store.js";

export interface RenderAssetRef {
  src: string;
  /** ffmpeg 直接读的绝对路径（仅 local） */
  file?: string;
}

export type RenderAssetResolver = (assetId: string) => Promise<RenderAssetRef>;

export interface RenderAssetResolverOptions {
  /** 云端预签名有效期（秒），默认 1 小时 */
  expiresIn?: number;
}

export function createRenderAssetResolver(
  store: AssetStore,
  options: RenderAssetResolverOptions = {},
): RenderAssetResolver {
  return async (assetId: string): Promise<RenderAssetRef> => {
    const resolved = await store.resolveAsset(assetId);
    if (resolved.localPath) {
      return { src: pathToFileURL(resolved.localPath).href, file: resolved.localPath };
    }
    const src = await store.signedUrl(assetId, { expiresIn: options.expiresIn ?? 3600 });
    return { src };
  };
}
