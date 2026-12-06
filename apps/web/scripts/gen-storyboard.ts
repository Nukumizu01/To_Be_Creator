/**
 * 生成 mock 的 storyboard manifest（storyboard@1）。
 *
 * 为什么要预生成：前端不能 import `packages/render/src/pipeline/storyboard.ts`
 * （它依赖 node:crypto）也不能自己跑 Chromium 出 still。mock 把这份 manifest
 * 当作「后端产物」返回；`test/render-parity.test.ts` 会用同一份物理 props
 * 重新调用 render 的 `buildStoryboardManifest`，逐字段比对，防止 fixture 过期。
 *
 * 运行：
 *   pnpm build:spec
 *   pnpm --filter @video/web exec tsx scripts/gen-storyboard.ts
 */

import { writeFileSync } from "node:fs";
import { buildSpec, VOICES } from "../src/lib/api/fixtures.ts";
import { buildChapterPreview } from "../src/lib/render-adapter.ts";
import { buildStoryboardManifest } from "../../../packages/render/src/pipeline/storyboard.ts";

const spec = buildSpec({
  id: "sp_m1board",
  title: "迟到的信",
  ratio: "9:16",
  voice: VOICES[0]!,
});
const chapter = spec.chapters[0];
if (!chapter) throw new Error("fixture 缺少章节");

const preview = buildChapterPreview(spec, chapter);
const manifest = buildStoryboardManifest(preview.props, { chapterId: chapter.id });

const target = new URL("../src/lib/api/storyboard-916.json", import.meta.url);
writeFileSync(target, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
console.log(
  `storyboard-916.json: ${manifest.shots.length} 镜 / pass=${manifest.pass} / warnings=${manifest.acceptedWithWarnings.length}`,
);
