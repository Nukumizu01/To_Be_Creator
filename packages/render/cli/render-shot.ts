import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertPhysicalProps } from "../src/props";
import { ensureBundle } from "../src/pipeline/bundle";
import { renderShotFile } from "../src/pipeline/render";
import { asString, parseArgs } from "./args";

/**
 * 单镜头渲染命令（缓存键 = 镜头 props hash）。
 *
 *   pnpm --filter @video/render render:shot -- --props out/demo/9x16/props.json --shot sh02
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = parseArgs();
const propsPath = path.resolve(root, asString(args.props, path.join("out", "demo", "9x16", "props.json")));
const props = assertPhysicalProps(JSON.parse(readFileSync(propsPath, "utf8")));
const shotId = asString(args.shot, props.shots[0]!.id);
const shot = props.shots.find((item) => item.id === shotId);
if (!shot) throw new Error(`props 里没有镜头 ${shotId}`);

const output = path.resolve(root, asString(args.out, path.join("out", "single", `${shot.id}.mp4`)));
const publicDirArg = asString(args["public-dir"], "");
const publicDir = publicDirArg ? path.resolve(root, publicDirArg) : undefined;
const started = Date.now();
const bundleResult = await ensureBundle({
  root,
  cacheDir: path.join(root, "out", ".cache"),
  ...(publicDir ? { publicDir } : {}),
  fresh: Boolean(args.fresh),
  log: (message) => console.log(message),
});
const result = await renderShotFile({
  serveUrl: bundleResult.serveUrl,
  publicDir: bundleResult.publicDir,
  props,
  shot,
  output,
  log: (message) => console.log(message),
});

console.log(
  JSON.stringify(
    {
      shot: result.id,
      frames: result.frames,
      ms: result.ms,
      totalMs: Date.now() - started,
      bundleCached: bundleResult.cached,
      output: path.relative(root, output),
      key: result.key,
    },
    null,
    2,
  ),
);
