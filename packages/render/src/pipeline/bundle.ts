import { bundle } from "@remotion/bundler";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Remotion bundle 缓存。
 *
 * 为什么要缓存：单镜头重渲必须 < 20s，而 webpack 冷启动本身就要十几秒。
 * 缓存键 = 浏览器源码 + remotion.config.ts + package.json + publicDir 内容哈希。
 * 改了模板或素材，键就变，自动重新打包（不会用到旧 bundle）。
 *
 * publicDir 必须由调用方显式传入：评测 / 前端自有素材目录，不允许再往
 * bundle 缓存目录里写探针文件（eval ISSUE #1）。
 */

export interface BundleResult {
  serveUrl: string;
  cached: boolean;
  key: string;
  /** publicDir 的内容指纹；换素材即换键。 */
  publicKey: string;
  publicDir: string;
  ms: number;
  outDir: string;
}

interface BundleMeta {
  version: 2;
  key: string;
  publicKey: string;
  publicDir: string;
}

const BUNDLE_META_FILE = "render-bundle.json";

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

/** publicDir 里的所有文件都参与指纹（图片 / 音频 / 字体都可能被 staticFile 读取）。 */
function listAllFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listAllFiles(full, base));
    else out.push(path.relative(base, full));
  }
  return out;
}

export function assertPublicDir(publicDir: string): string {
  const dir = path.resolve(publicDir);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw new Error(`publicDir 不存在或不是目录：${dir}`);
  }
  return dir;
}

/**
 * 解析 publicDir：
 * - 调用方显式传值：必须存在，否则抛错（不掩盖配置错误）；
 * - 未传（默认 root/public）：不存在就创建空目录，fresh checkout / CI 可以直接 bundle。
 */
export function resolvePublicDir(publicDir: string | undefined, root = packageRoot()): string {
  if (publicDir !== undefined) {
    return assertPublicDir(publicDir);
  }
  const fallback = path.join(root, "public");
  if (!existsSync(fallback)) {
    mkdirSync(fallback, { recursive: true });
    return fallback;
  }
  if (!statSync(fallback).isDirectory()) {
    throw new Error(`默认 public 路径不是目录：${fallback}`);
  }
  return fallback;
}

/** publicDir 内容指纹：与路径无关，只由文件相对路径 + 字节决定。 */
export function publicKey(publicDir: string): string {
  const hash = createHash("sha256");
  hash.update("render-public-v1");
  const dir = path.resolve(publicDir);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    hash.update("missing");
    return hash.digest("hex");
  }
  hashTree(dir, listAllFiles(dir), hash);
  return hash.digest("hex");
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
const BUNDLE_DIRS = ["src/components", "src/recipes", "src/compositions", "src/text", "src/kit"];

export function sourceKey(root = packageRoot(), publicDir = path.join(root, "public")): string {
  const hash = createHash("sha256");
  hash.update("render-bundle-v2");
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
  hash.update("public");
  hash.update(publicKey(publicDir));
  return hash.digest("hex");
}

function writeBundleMeta(outDir: string, meta: BundleMeta): void {
  writeFileSync(path.join(outDir, BUNDLE_META_FILE), `${JSON.stringify(meta, null, 2)}\n`, "utf8");
}

export function readBundleMeta(serveUrl: string): BundleMeta | null {
  const file = path.join(serveUrl, BUNDLE_META_FILE);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8")) as BundleMeta;
}

/**
 * 渲染前确认 serveUrl 就是用这份 publicDir 打出来的 bundle。
 * 这样渲染链永远读调用方的 publicDir，而不是 bundle 缓存目录里的副本。
 */
export function assertBundlePublicDir(serveUrl: string, publicDir: string): BundleMeta {
  const dir = assertPublicDir(publicDir);
  const meta = readBundleMeta(serveUrl);
  if (!meta) {
    throw new Error(
      `bundle 缺少 ${BUNDLE_META_FILE}：${serveUrl}（请通过 ensureBundle 生成，不要手拼 serveUrl）`,
    );
  }
  if (path.resolve(meta.publicDir) !== dir) {
    throw new Error(`bundle 的 publicDir 与本次渲染不一致：${meta.publicDir} ≠ ${dir}`);
  }
  const expected = publicKey(dir);
  if (meta.publicKey !== expected) {
    throw new Error(`bundle 的 publicDir 内容已变化（${meta.publicKey} ≠ ${expected}），请重新 ensureBundle`);
  }
  return meta;
}

export async function ensureBundle(options: {
  root?: string;
  cacheDir: string;
  publicDir?: string;
  fresh?: boolean;
  log?: (message: string) => void;
}): Promise<BundleResult> {
  const root = options.root ?? packageRoot();
  const publicDir = resolvePublicDir(options.publicDir, root);
  const publicDigest = publicKey(publicDir);
  const key = sourceKey(root, publicDir);
  const outDir = path.join(path.resolve(options.cacheDir), `bundle-${key.slice(0, 16)}`);
  const log = options.log ?? (() => undefined);
  const meta: BundleMeta = { version: 2, key, publicKey: publicDigest, publicDir };

  if (!options.fresh && existsSync(path.join(outDir, "index.html"))) {
    writeBundleMeta(outDir, meta);
    log(`bundle 命中缓存：${path.basename(outDir)}`);
    return { serveUrl: outDir, cached: true, key, publicKey: publicDigest, publicDir, ms: 0, outDir };
  }

  const started = Date.now();
  log(`bundle 打包中（${key.slice(0, 12)}）…`);
  await bundle({
    entryPoint: path.join(root, "src", "entry.tsx"),
    publicDir,
    outDir,
    onProgress: (progress) => {
      if (progress % 25 === 0) log(`  webpack ${progress}%`);
    },
  });
  const ms = Date.now() - started;
  if (!existsSync(path.join(outDir, "index.html"))) {
    throw new Error(`bundle 没有产出 index.html：${outDir}`);
  }
  writeBundleMeta(outDir, meta);
  log(`bundle 完成：${ms}ms`);
  return { serveUrl: outDir, cached: false, key, publicKey: publicDigest, publicDir, ms, outDir };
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
