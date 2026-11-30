import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { layoutCaption } from "../src/text/caption";
import { fitText, textUnits } from "../src/text/fit";
import { resolveTheme } from "../src/theme";
import type { Props } from "../src/types";
import { asString, parseArgs } from "./args";

/**
 * 文字溢出检查（确定性布局模型）。
 *
 * 对每个镜头检查：标题 / kicker / bullets / 字幕行宽是否装进安全区。
 * 同一套检查同时跑 9:16 与 16:9，输出利用率，便于发现「刚好差 2px」。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = parseArgs();
const demoRoot = path.resolve(root, asString(args.demo, path.join("out", "demo")));
const ratioArg = asString(args.ratio, "both");
const ratios = ratioArg === "both" ? ["9x16", "16x9"] : [ratioArg];

let failures = 0;
let checked = 0;

for (const ratio of ratios) {
  const propsFile = path.join(demoRoot, ratio, "props.json");
  if (!existsSync(propsFile)) {
    console.log(`跳过 ${ratio}：没有 props.json`);
    continue;
  }
  const props = JSON.parse(readFileSync(propsFile, "utf8")) as Props;
  const tokens = resolveTheme(props.theme, props.size);
  const contentWidth = props.size.width - tokens.safe.x * 2;
  console.log(`\n[${ratio}] ${props.size.width}×${props.size.height} 安全区 ${tokens.safe.x}px`);

  for (const shot of props.shots) {
    const titleBase = shot.recipe === "keyword" ? tokens.type.hero : tokens.type.title;
    const titleHeight = props.size.height * (shot.recipe === "keyword" ? 0.4 : shot.bullets?.length ? 0.26 : 0.42);
    const title = fitText({
      text: shot.title,
      maxWidth: contentWidth,
      maxHeight: titleHeight,
      maxLines: 3,
      baseFontSize: titleBase,
      minFontSize: Math.max(12, Math.round(titleBase * 0.42)),
      lineHeight: shot.recipe === "keyword" ? 1.12 : 1.16,
    });
    checked += 1;
    const titleOk = title.fits;
    if (!titleOk) failures += 1;
    console.log(
      `${titleOk ? "ok " : "FAIL"} ${shot.id} title ${title.fontSize}px lines=${title.lines.length} ` +
        `w=${Math.round(title.width)}/${contentWidth}`,
    );

    if (shot.kicker) {
      const kickerWidth = textUnits(shot.kicker) * tokens.type.kicker + tokens.type.kicker * 1.8;
      const ok = kickerWidth <= contentWidth;
      checked += 1;
      if (!ok) failures += 1;
      console.log(`     kicker ${Math.round(kickerWidth)}/${contentWidth} ${ok ? "ok" : "FAIL"}`);
    }

    for (const [index, bullet] of (shot.bullets ?? []).entries()) {
      const bulletWidth = contentWidth - tokens.type.body * 2;
      const fitted = fitText({
        text: bullet,
        maxWidth: bulletWidth,
        maxHeight: props.size.height,
        maxLines: 3,
        baseFontSize: tokens.type.body,
        minFontSize: 12,
        lineHeight: 1.35,
      });
      checked += 1;
      if (!fitted.fits) failures += 1;
      console.log(
        `     bullet[${index}] ${Math.round(fitted.width)}/${Math.round(bulletWidth)} ` +
          `${fitted.fits ? "ok" : "FAIL"}`,
      );
    }

    if (shot.words.length > 0) {
      const layout = layoutCaption(shot.words, {
        maxCharsPerLine: tokens.caption.maxCharsPerLine,
        maxLines: tokens.caption.maxLines,
      });
      const widest = Math.max(
        0,
        ...layout.pages.flatMap((page) => page.lines.map((line) => line.units)),
      );
      const pixelWidth = widest * tokens.caption.fontSize;
      const ok = pixelWidth <= tokens.caption.maxWidth + 0.5;
      checked += 1;
      if (!ok) failures += 1;
      console.log(
        `     caption ${layout.pages.length}p ${Math.round(pixelWidth)}/${Math.round(
          tokens.caption.maxWidth,
        )} ${ok ? "ok" : "FAIL"}`,
      );
    }
  }
}

console.log(`\n${failures === 0 ? "PASS" : "FAIL"} · 检查 ${checked} 项 · 溢出 ${failures} 项`);
if (failures > 0) process.exitCode = 1;
