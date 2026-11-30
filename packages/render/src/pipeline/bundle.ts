import { bundle } from "@remotion/bundler";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Remotion bundle 缓存。
 *
 * 为什么要缓存：单镜头重渲必须 < 20s，而 webpack 冷启动本身就要十几秒。
 * 缓存键 = src/** + remotion.config.ts + package.json 的内容哈希。
 * 改了任何模板代码，键就变，自动重新打包（不会用到旧 bundle）。
 */

export interface BundleResult {
  serveUrl: string;
  cached: boolean;
  key: string;
  ms: number;
  outDir: string;
}

function hashTree(root: string, files: string[], hash: ReturnType<typeof createHash>) {
  for (const name of files.sort()) {
    hash.update(name);
    hash.update(readFileSync(path.join(root, name)));
  }
}

function listFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else if (/\.(ts|tsx|css|json)$/.test(entry.name)) out.push(path.relative(base, full));
  }
  return out;
}

export function packageRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
}

/** 只有会被 webpack 打进浏览器 bundle 的源码参与哈希；改 CLI / 合成链不该重打包。 */
const BUNDLE_FILES = [
  "src/entry.tsx",
  "src/root.tsx",
  "src/anim.ts",
  "src/theme.ts",
  "src/types.ts",
  "src/defaults.ts",
  "src/styles.css",
];
const BUNDLE_DIRS = ["src/components", "src/recipes", "src/compositions", "src/text"];

export function sourceKey(root = packageRoot()): string {
  const hash = createHash("sha256");
  hash.update("render-bundle-v1");
  const browserFiles = [
    ...BUNDLE_FILES,
    ...BUNDLE_DIRS.flatMap((dir) => listFiles(path.join(root, dir)).map((file) => path.join(dir, file))),
  ];
  hashTree(root, browserFiles, hash);
  for (const file of ["remotion.config.ts", "package.json"]) {
    const full = path.join(root, file);
    if (existsSync(full)) {
      hash.update(file);
      hash.update(readFileSync(full));
    }
  }
  return hash.digest("hex");
}

export async function ensureBundle(options: {
  root?: string;
  cacheDir: string;
  fresh?: boolean;
  log?: (message: string) => void;
}): Promise<BundleResult> {
  const root = options.root ?? packageRoot();
  const key = sourceKey(root);
  const outDir = path.join(path.resolve(options.cacheDir), `bundle-${key.slice(0, 16)}`);
  const log = options.log ?? (() => undefined);

  if (!options.fresh && existsSync(path.join(outDir, "index.html"))) {
    log(`bundle 命中缓存：${path.basename(outDir)}`);
    return { serveUrl: outDir, cached: true, key, ms: 0, outDir };
  }

  const started = Date.now();
  log(`bundle 打包中（${key.slice(0, 12)}）…`);
  await bundle({
    entryPoint: path.join(root, "src", "entry.tsx"),
    publicDir: path.join(root, "public"),
    outDir,
    onProgress: (progress) => {
      if (progress % 25 === 0) log(`  webpack ${progress}%`);
    },
  });
  const ms = Date.now() - started;
  if (!existsSync(path.join(outDir, "index.html"))) {
    throw new Error(`bundle 没有产出 index.html：${outDir}`);
  }
  log(`bundle 完成：${ms}ms`);
  return { serveUrl: outDir, cached: false, key, ms, outDir };
}

export function dirSize(dir: string): number {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? dirSize(full) : statSync(full).size;
  }
  return total;
}
