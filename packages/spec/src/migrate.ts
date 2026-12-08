/**
 * 版本迁移（闸门 4）。
 *
 * 版本链：
 * - 0.2.x：`scene.tts`（每镜自带音频）模型，已作废，**无法自动迁移**。
 *   一章一条整轨音频、一条词流、一组镜头锚点必须由 split → synth → concat → align → resolve 重新产出。
 * - 0.3.x：章节 + 整轨音频 + 词流 + 镜头锚点；0.4.0 只新增可选 `shots[].scene` 与生成元数据，
 *   所以 0.3.x → 0.4.0 是**恒等迁移**：除 `schemaVersion` 外内容逐字段不变。
 * - 0.4.x：当前版本，原样返回。
 *
 * 迁移只改语法，不猜语义；不能从旧结构推断的时间信息一律大声失败。
 */

import { SpecMigrationError } from "./errors.js";
import { LEGACY_SCENE_TTS_VERSION, SCHEMA_VERSION } from "./version.js";

export type Migration = {
  from: (version: string) => boolean;
  to: typeof SCHEMA_VERSION;
  /** 返回迁移后的结构；抛 SpecMigrationError 表示暂不支持。 */
  run: (input: unknown) => unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const MIGRATIONS: readonly Migration[] = [
  {
    from: (version) => version === SCHEMA_VERSION,
    to: SCHEMA_VERSION,
    run: (input) => input,
  },
  {
    /* 0.3.x → 0.4.0：只新增可选字段，恒等迁移。 */
    from: (version) => /^0\.3\.\d+$/.test(version),
    to: SCHEMA_VERSION,
    run: (input) => {
      if (!isRecord(input)) {
        throw new SpecMigrationError("MIGRATION_BAD_INPUT", "migrate 需要一个 spec 对象", SCHEMA_VERSION);
      }
      return { ...input, schemaVersion: SCHEMA_VERSION };
    },
  },
  {
    from: (version) => /^0\.2\.\d+$/.test(version),
    to: SCHEMA_VERSION,
    run: () => {
      throw new SpecMigrationError(
        "MIGRATION_NOT_IMPLEMENTED",
        [
          `v${LEGACY_SCENE_TTS_VERSION} → v${SCHEMA_VERSION} 迁移尚未实现（占位）。`,
          "v0.2 的 scene.tts（每镜自带音频）模型已作废；v0.3+ 需要一章一条整轨音频 + 词流 + 镜头锚点，",
          "这些时间信息只能由 split → synth → concat → align → resolve 重新产出，不能从旧结构推断。",
          "请按 docs/design-v1.0.md §5 重建 spec；需要读旧数据时，把旧 JSON 当「稿件 + 视觉描述」的输入。",
        ].join(""),
        SCHEMA_VERSION,
        LEGACY_SCENE_TTS_VERSION,
      );
    },
  },
];

function readSchemaVersion(input: unknown): string {
  if (!isRecord(input)) {
    throw new SpecMigrationError("MIGRATION_BAD_INPUT", "migrate 需要一个 spec 对象", SCHEMA_VERSION);
  }
  const raw = input["schemaVersion"];
  if (typeof raw !== "string" || raw.length === 0) {
    throw new SpecMigrationError("MIGRATION_BAD_INPUT", "spec 缺少 schemaVersion 字段", SCHEMA_VERSION);
  }
  return raw;
}

/** 是否需要迁移（0.4.x 原样返回 false）。 */
export function needsMigration(input: unknown): boolean {
  return readSchemaVersion(input) !== SCHEMA_VERSION;
}

/**
 * 把任意历史版本变成当前版本。
 * - v0.4.x：原样返回（不做深拷贝）
 * - v0.3.x：浅拷贝 + 改 schemaVersion（内容恒等）
 * - v0.2.x：抛 MIGRATION_NOT_IMPLEMENTED（见文件头）
 */
export function migrateSpec(input: unknown): unknown {
  const version = readSchemaVersion(input);
  const migration = MIGRATIONS.find((candidate) => candidate.from(version));
  if (migration === undefined) {
    throw new SpecMigrationError(
      "MIGRATION_UNKNOWN_VERSION",
      `不认识的 schemaVersion "${version}"，当前只支持 ${SCHEMA_VERSION}`,
      SCHEMA_VERSION,
      version,
    );
  }
  return migration.run(input);
}
