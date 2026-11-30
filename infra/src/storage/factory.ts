/**
 * 存储工厂：配置 -> 适配器。三端（local / R2 / OSS）唯一入口。
 *
 * 环境变量（STORAGE_DRIVER 选择实现）：
 *   local: STORAGE_LOCAL_ROOT=.data/storage
 *   r2:    R2_ENDPOINT | R2_ACCOUNT_ID、R2_BUCKET、R2_ACCESS_KEY_ID、R2_SECRET_ACCESS_KEY、[R2_SESSION_TOKEN]
 *          region 固定 "auto"
 *   oss:   OSS_ENDPOINT、OSS_BUCKET、OSS_REGION、OSS_ACCESS_KEY_ID、OSS_SECRET_ACCESS_KEY、[OSS_SESSION_TOKEN]
 */
import { LocalStorage } from "./local.js";
import { S3CompatibleStorage } from "./s3.js";
import type { StorageAdapter, StorageKind } from "./types.js";

export type StorageConfig =
  | { kind: "local"; root: string }
  | {
      kind: "r2";
      accountId?: string;
      endpoint?: string;
      bucket: string;
      accessKeyId: string;
      secretAccessKey: string;
      sessionToken?: string;
      forcePathStyle?: boolean;
    }
  | {
      kind: "oss";
      endpoint: string;
      bucket: string;
      region: string;
      accessKeyId: string;
      secretAccessKey: string;
      sessionToken?: string;
      forcePathStyle?: boolean;
    };

export function createStorage(config: StorageConfig): StorageAdapter {
  switch (config.kind) {
    case "local":
      return new LocalStorage({ root: config.root });
    case "r2": {
      const endpoint =
        config.endpoint ?? (config.accountId ? `https://${config.accountId}.r2.cloudflarestorage.com` : undefined);
      if (!endpoint) throw new Error("R2 需要 R2_ENDPOINT 或 R2_ACCOUNT_ID");
      return new S3CompatibleStorage({
        kind: "r2",
        endpoint,
        bucket: config.bucket,
        region: "auto",
        credentials: {
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
          ...(config.sessionToken ? { sessionToken: config.sessionToken } : {}),
        },
        forcePathStyle: config.forcePathStyle,
      });
    }
    case "oss":
      return new S3CompatibleStorage({
        kind: "oss",
        endpoint: config.endpoint,
        bucket: config.bucket,
        region: config.region,
        credentials: {
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
          ...(config.sessionToken ? { sessionToken: config.sessionToken } : {}),
        },
        forcePathStyle: config.forcePathStyle,
      });
  }
}

export function storageFromEnv(env: NodeJS.ProcessEnv = process.env): StorageAdapter {
  const driver = (env["STORAGE_DRIVER"] ?? "local").toLowerCase() as StorageKind;
  if (driver === "local") {
    return createStorage({ kind: "local", root: env["STORAGE_LOCAL_ROOT"] ?? ".data/storage" });
  }
  if (driver === "r2") {
    return createStorage({
      kind: "r2",
      ...(env["R2_ENDPOINT"] ? { endpoint: env["R2_ENDPOINT"] } : {}),
      ...(env["R2_ACCOUNT_ID"] ? { accountId: env["R2_ACCOUNT_ID"] } : {}),
      bucket: required(env, "R2_BUCKET"),
      accessKeyId: required(env, "R2_ACCESS_KEY_ID"),
      secretAccessKey: required(env, "R2_SECRET_ACCESS_KEY"),
      ...(env["R2_SESSION_TOKEN"] ? { sessionToken: env["R2_SESSION_TOKEN"] } : {}),
    });
  }
  if (driver === "oss") {
    return createStorage({
      kind: "oss",
      endpoint: required(env, "OSS_ENDPOINT"),
      bucket: required(env, "OSS_BUCKET"),
      region: required(env, "OSS_REGION"),
      accessKeyId: required(env, "OSS_ACCESS_KEY_ID"),
      secretAccessKey: required(env, "OSS_SECRET_ACCESS_KEY"),
      ...(env["OSS_SESSION_TOKEN"] ? { sessionToken: env["OSS_SESSION_TOKEN"] } : {}),
    });
  }
  throw new Error(`未知 STORAGE_DRIVER: ${driver}（可选 local | r2 | oss）`);
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`缺少环境变量 ${name}`);
  return value;
}
