/**
 * 版本迁移占位（闸门 4）。
 *
 * 现状：v0.3 是唯一可读版本。v0.2 的 `scene.tts`（每镜自带音频）模型已被
 * design §5 取代，**无法自动迁移**——一章一条整轨音频、一条词流、一组镜头锚点
 * 必须由 split → synth → concat → align → resolve 重新产出，凭空补数是错的。
 *
 * 所以这里选择「大声失败」而不是「猜一个能跑的 spec」：
 * 宁可在入口处炸掉，也不让一份语义错误的 spec 流到渲染。
 * 以后要支持 0.1/0.2，往 `MIGRATIONS` 里加实现即可，入口不用改。
 */

import { SpecMigrationError } from "./errors.js";
import { PREVIOUS_SCHEMA_VERSION, SCHEMA_VERSION } from "./version.js";

export type Migration = {
  from: (version: string) => boolean;
  to: typeof SCHEMA_VERSION;
  /** 返回迁移后的结构；抛 SpecMigrationError 表示暂不支持。 */
  run: (input: unknown) => unknown;
};

export const MIGRATIONS: readonly Migration[] = [
  {
    from: (version) => version === SCHEMA_VERSION,
    to: SCHEMA_VERSION,
    run: (input) => input,
  },
  {
    from: (version) => /^0\.2\.\d+$/.test(version),
    to: SCHEMA_VERSION,
    run: () => {
      throw new SpecMigrationError(
        "MIGRATION_NOT_IMPLEMENTED",
        [
          `v${PREVIOUS_SCHEMA_VERSION} → v${SCHEMA_VERSION} 迁移尚未实现（占位）。`,
          "v0.2 的 scene.tts（每镜自带音频）模型已作废；v0.3 需要一章一条整轨音频 + 词流 + 镜头锚点，",
          "这些时间信息只能由 split → synth → concat → align → resolve 重新产出，不能从旧结构推断。",
          "请按 docs/design-v1.0.md §5 重建 spec；需要读旧数据时，把旧 JSON 当「稿件 + 视觉描述」的输入。",
        ].join(""),
        SCHEMA_VERSION,
        PREVIOUS_SCHEMA_VERSION,
      );
    },
  },
];

function readSchemaVersion(input: unknown): string {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new SpecMigrationError("MIGRATION_BAD_INPUT", "migrate 需要一个 spec 对象", SCHEMA_VERSION);
  }
  const raw = (input as Record<string, unknown>)["schemaVersion"];
  if (typeof raw !== "string" || raw.length === 0) {
    throw new SpecMigrationError("MIGRATION_BAD_INPUT", "spec 缺少 schemaVersion 字段", SCHEMA_VERSION);
  }
  return raw;
}

/** 是否需要迁移（0.3 原样返回 false）。 */
export function needsMigration(input: unknown): boolean {
  return readSchemaVersion(input) !== SCHEMA_VERSION;
}

/**
 * 把任意历史版本变成当前版本。
 * - v0.3.x：原样返回（不做深拷贝，调用方随后应走 parseSpec）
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
