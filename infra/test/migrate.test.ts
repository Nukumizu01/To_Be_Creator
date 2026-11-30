import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "../src/db/open.js";
import {
  DEFAULT_MIGRATIONS_DIR,
  MigrationError,
  migrateDown,
  migrateDownAll,
  migrateUp,
  migrationStatus,
} from "../src/db/migrate.js";
import { fileDb, tempDir } from "./helpers.js";

const EXPECTED_TABLES = [
  "_migrations",
  "chapters",
  "compute_events",
  "credits",
  "jobs",
  "specs",
  "usage_events",
  "users",
];

function tables(db: ReturnType<typeof openDatabase>): string[] {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as { name: string }[];
  return rows.map((row) => row.name);
}

test("迁移 up：建出全部 7 张业务表（+ _migrations）", () => {
  const { db } = fileDb();
  try {
    assert.deepEqual(tables(db), EXPECTED_TABLES);
    const status = migrationStatus(db);
    assert.equal(status.length, 2);
    assert.deepEqual(
      status.map((row) => [row.version, row.applied, row.checksumMatches]),
      [
        [1, true, true],
        [2, true, true],
      ],
    );
    // 幂等：再跑一次不重复应用
    assert.deepEqual(migrateUp(db), []);
  } finally {
    db.close();
  }
});

test("迁移 down：清空业务表，保留版本表；可再次 up", () => {
  const { db } = fileDb();
  try {
    const reverted = migrateDownAll(db);
    assert.deepEqual(reverted, [2, 1]);
    assert.deepEqual(tables(db), ["_migrations"]);
    assert.equal(migrationStatus(db).every((row) => !row.applied), true);

    const applied = migrateUp(db);
    assert.deepEqual(applied, [1, 2]);
    assert.deepEqual(tables(db), EXPECTED_TABLES);
  } finally {
    db.close();
  }
});

test("迁移可 up/down 反复执行 3 轮", () => {
  const { db } = fileDb();
  try {
    for (let round = 0; round < 3; round += 1) {
      assert.deepEqual(migrateDown(db, { steps: 1 }), [2], `第 ${round + 1} 轮 down`);
      assert.deepEqual(tables(db), EXPECTED_TABLES, `第 ${round + 1} 轮 down 后表仍在`);
      assert.deepEqual(migrateDown(db, { steps: 1 }), [1], `第 ${round + 1} 轮 down 到底`);
      assert.deepEqual(tables(db), ["_migrations"], `第 ${round + 1} 轮 down 到底后`);
      assert.deepEqual(migrateUp(db), [1, 2], `第 ${round + 1} 轮 up`);
      assert.deepEqual(tables(db), EXPECTED_TABLES, `第 ${round + 1} 轮 up 后`);
    }
  } finally {
    db.close();
  }
});

test("已应用迁移被篡改 -> 拒绝继续（checksum 保护）", () => {
  const dir = tempDir("vibe-migrations-");
  cpSync(DEFAULT_MIGRATIONS_DIR, dir, { recursive: true });
  const { db } = fileDb();

  try {
    migrateUp(db, { migrationsDir: dir });
    const upPath = join(dir, "0001_init.up.sql");
    writeFileSync(upPath, `${readFileSync(upPath, "utf8")}\n-- tampered\n`, "utf8");

    assert.throws(() => migrateUp(db, { migrationsDir: dir }), MigrationError);
    // 只回退 1 步时不会碰 0001（只校验本次要动的迁移）；回退 2 步必须被 checksum 拦下
    assert.throws(() => migrateDown(db, { steps: 2, migrationsDir: dir }), MigrationError);
  } finally {
    db.close();
  }
});

test("外键约束生效：chapter 不能没有 spec", () => {
  const { db } = fileDb();
  try {
    assert.throws(
      () =>
        db
          .prepare(
            `INSERT INTO chapters (id, spec_id, project_id, idx, duration_samples, start_frame, duration_frames, created_at)
             VALUES ('c1', 'missing-spec', 'p1', 0, 0, 0, 0, 0)`,
          )
          .run(),
      /FOREIGN KEY constraint failed/,
    );
  } finally {
    db.close();
  }
});

test("余额列级约束：任何负余额/浮点余额都写不进去", () => {
  const { db } = fileDb();
  try {
    db.prepare(
      "INSERT INTO users (id, email, created_at, updated_at) VALUES ('u1', 'a@b.co', 0, 0)",
    ).run();
    db.prepare("INSERT INTO credits (user_id, updated_at) VALUES ('u1', 0)").run();

    assert.throws(
      () => db.prepare("UPDATE credits SET balance_micro = -1 WHERE user_id = 'u1'").run(),
      /CHECK constraint failed/,
    );
    assert.throws(
      () => db.prepare("UPDATE credits SET balance_micro = 1.5 WHERE user_id = 'u1'").run(),
      /CHECK constraint failed/,
    );
    db.prepare("UPDATE credits SET balance_micro = 0 WHERE user_id = 'u1'").run();
  } finally {
    db.close();
  }
});
