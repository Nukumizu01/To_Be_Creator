/**
 * 素材解析边界。
 *
 * Spec 里只有内容寻址的 `assetId`（`sha256:…`），渲染层不允许知道存储在哪：
 * 对象存储、本地 public、URL 都可能是实现。本文件只定义接口与失败语义，
 * **不实现任何存储**；由基础设施 / 前端注入具体 resolver。
 *
 * 约定：
 * - `src`：Remotion `staticFile()` 可直接读的 public 相对路径；
 * - `file`：ffmpeg 可直接读的绝对路径（可选，缺省时由渲染侧按 publicDir 拼）。
 */

export interface ResolvedAsset {
  src: string;
  file?: string;
}

/** `assetId → { src, file? }`；同步解析，失败必须抛错，不允许返回空对象。 */
export type AssetResolver = (assetId: string) => ResolvedAsset;

export type AssetErrorCode = "ASSET_RESOLVER_MISSING" | "ASSET_NOT_RESOLVED";

export class AssetResolverError extends Error {
  override name = "AssetResolverError";
  readonly code: AssetErrorCode;
  readonly assetId?: string;

  constructor(code: AssetErrorCode, message: string, options?: { assetId?: string; cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    this.assetId = options?.assetId;
  }
}

/** 明确拒绝「没有 resolver 就悄悄用默认路径」的做法。 */
export function assertAssetResolver(resolver: AssetResolver | undefined | null): AssetResolver {
  if (typeof resolver !== "function") {
    throw new AssetResolverError(
      "ASSET_RESOLVER_MISSING",
      "specToProps 需要 AssetResolver（assetId → { src, file? }）；渲染层不实现素材存储，请由 F/基础设施注入",
    );
  }
  return resolver;
}

/** 解析单个 assetId，并把「解析失败」统一成带 assetId 与用途的错误。 */
export function resolveAsset(
  resolver: AssetResolver,
  assetId: string,
  purpose: string,
): ResolvedAsset {
  let resolved: ResolvedAsset;
  try {
    resolved = resolver(assetId);
  } catch (error) {
    if (error instanceof AssetResolverError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new AssetResolverError(
      "ASSET_NOT_RESOLVED",
      `无法解析${purpose} assetId ${assetId}：${detail}`,
      { assetId, cause: error },
    );
  }

  if (!resolved || typeof resolved.src !== "string" || resolved.src.trim() === "") {
    throw new AssetResolverError(
      "ASSET_NOT_RESOLVED",
      `${purpose} assetId ${assetId} 没有解析出可用的 src`,
      { assetId },
    );
  }
  if (resolved.file !== undefined && (typeof resolved.file !== "string" || resolved.file.trim() === "")) {
    throw new AssetResolverError(
      "ASSET_NOT_RESOLVED",
      `${purpose} assetId ${assetId} 的 file 必须是非空字符串或省略`,
      { assetId },
    );
  }
  return resolved;
}
