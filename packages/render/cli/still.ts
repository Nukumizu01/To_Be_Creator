import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertPhysicalProps } from "../src/props";
import { ensureBundle } from "../src/pipeline/bundle";
import { renderShotStill } from "../src/pipeline/render";
import { asNumber, asString, parseArgs } from "./args";

/**
 * 截关键帧。
 *
 *   pnpm --filter @video/render still -- --props out/demo/9x16/props.json --shot sh02 --frame 40
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = parseArgs();
const propsPath = path.resolve(root, asString(args.props, path.join("out", "demo", "9x16", "props.json")));
const props = assertPhysicalProps(JSON.parse(readFileSync(propsPath, "utf8")));
const shotId = asString(args.shot, props.shots[0]!.id);
const shot = props.shots.find((item) => item.id === shotId);
if (!shot) throw new Error(`props 里没有镜头 ${shotId}`);
const frame = Math.trunc(asNumber(args.frame, Math.min(30, shot.durationInFrames - 1)));
const output = path.resolve(root, asString(args.out, path.join("out", "stills", `${shot.id}-${frame}.png`)));
const publicDirArg = asString(args["public-dir"], "");
const publicDir = publicDirArg ? path.resolve(root, publicDirArg) : undefined;

const bundleResult = await ensureBundle({
  root,
  cacheDir: path.join(root, "out", ".cache"),
  ...(publicDir ? { publicDir } : {}),
});
const file = await renderShotStill({
  serveUrl: bundleResult.serveUrl,
  publicDir: bundleResult.publicDir,
  props,
  shot,
  frame,
  output,
});
console.log(path.relative(root, file));
