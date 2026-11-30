/**
 * 迁移 CLI：
 *   pnpm --filter @video/infra db:up
 *   pnpm --filter @video/infra db:down
 *   pnpm --filter @video/infra db:status
 *   pnpm --filter @video/infra db:reset
 *
 * 参数：--db <path>  --to <version>  --steps <n>  --migrations <dir>  --json
 */
import { existsSync, rmSync } from "node:fs";
import { defaultDbFile, openDatabase } from "../db/open.js";
import { migrateDown, migrateDownAll, migrateUp, migrationStatus } from "../db/migrate.js";

interface Args {
  command: "up" | "down" | "status" | "reset";
  db: string;
  to?: number;
  steps?: number;
  all: boolean;
  migrationsDir?: string;
  json: boolean;
}

function parseArgs(argv: string[]): Args {
  const command = (argv[0] ?? "status") as Args["command"];
  if (!["up", "down", "status", "reset"].includes(command)) {
    throw new Error(`未知命令: ${command}（up | down | status | reset）`);
  }
  const args: Args = { command, db: defaultDbFile(), json: false, all: false };
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i]!;
    const next = argv[i + 1];
    if (token === "--db" && next) {
      args.db = next;
      i += 1;
    } else if (token === "--to" && next) {
      args.to = Number(next);
      i += 1;
    } else if (token === "--steps" && next) {
      args.steps = Number(next);
      i += 1;
    } else if (token === "--all") {
      args.all = true;
    } else if (token === "--migrations" && next) {
      args.migrationsDir = next;
      i += 1;
    } else if (token === "--json") {
      args.json = true;
    } else {
      throw new Error(`未知参数: ${token}`);
    }
  }
  return args;
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));

  if (args.command === "reset") {
    for (const suffix of ["", "-wal", "-shm"]) {
      const file = `${args.db}${suffix}`;
      if (existsSync(file)) rmSync(file, { force: true });
    }
  }

  const db = openDatabase({ file: args.db });
  try {
    let result: unknown;
    if (args.command === "up") {
      const ran = migrateUp(db, { to: args.to, migrationsDir: args.migrationsDir });
      result = { command: "up", db: args.db, applied: ran };
    } else if (args.command === "reset") {
      const ran = migrateUp(db, { migrationsDir: args.migrationsDir });
      result = { command: "reset", db: args.db, applied: ran };
    } else if (args.command === "down") {
      const ran = args.all
        ? migrateDownAll(db, { migrationsDir: args.migrationsDir })
        : migrateDown(db, { steps: args.steps ?? 1, to: args.to, migrationsDir: args.migrationsDir });
      result = { command: "down", db: args.db, reverted: ran };
    } else {
      result = { command: "status", db: args.db, migrations: migrationStatus(db, { migrationsDir: args.migrationsDir }) };
    }

    if (args.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else if (args.command === "status") {
      const status = (result as { migrations: ReturnType<typeof migrationStatus> }).migrations;
      for (const row of status) {
        const mark = row.applied ? (row.checksumMatches ? "✔" : "✖ checksum") : "·";
        process.stdout.write(`${mark} ${String(row.version).padStart(4, "0")}_${row.name}\n`);
      }
    } else {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    }
  } finally {
    db.close();
  }
}

try {
  main();
} catch (error) {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exitCode = 1;
}
