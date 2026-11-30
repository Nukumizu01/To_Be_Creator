/**
 * 唯一的 SHA-256 实现（storage 与 assets 共用）。
 * 内容寻址的 assetId / etag / 签名 payload hash 都从这里来，避免多处实现漂移。
 */
import { createHash } from "node:crypto";

export function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}
