import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

/**
 * Worker 侧资产解析（Phase 1-6）。
 *
 * Agent 的 AssetStore 落盘布局：<AGENT_ASSET_DIR>/files/<sha256>.<ext>。
 * Worker 只读这个目录，把命中的文件复制进本次 job 的 public/assets，
 * 再交给 @video/render 的 AssetResolver。
 */

export function contentAddressedAssetFile(assetDir: string, assetId: string): string | null {
  const match = /^sha256:([a-f0-9]{64})$/u.exec(assetId);
  if (!match) return null;
  const hex = match[1]!;
  const filesDir = path.join(assetDir, "files");
  if (!existsSync(filesDir)) return null;
  const name = readdirSync(filesDir).find(
    (entry) => entry === hex || entry.startsWith(`${hex}.`),
  );
  if (!name) return null;
  const file = path.join(filesDir, name);
  return statSync(file).isFile() ? file : null;
}

export function copyAssetIntoPublic(
  assetDir: string,
  assetId: string,
  publicAssetsDir: string,
): { src: string; file: string } | null {
  const source = contentAddressedAssetFile(assetDir, assetId);
  if (!source) return null;
  mkdirSync(publicAssetsDir, { recursive: true });
  const name = path.basename(source);
  const target = path.join(publicAssetsDir, name);
  if (!existsSync(target)) copyFileSync(source, target);
  return { src: `assets/${name}`, file: target };
}
