import type { ChapterSceneProps, Props, ShotSceneProps, ThemeProps } from "./types";

/** Studio / 单测用的最小物理样例。全部是帧，没有秒。 */

export const defaultTheme: ThemeProps = {
  palette: ["#0E1116", "#F5F7FA", "#FFB020"],
  font: "Noto Sans SC",
  caption: {
    maxCharsPerLine: 12,
    maxLines: 2,
    safeBottomPx: 240,
    style: "brand",
  },
  motion: "fade-slide",
};

const DEMO_TEXT = "字幕跟着物理词流逐字高亮";

const demoWords = Array.from(DEMO_TEXT).map((t, index) => ({
  t,
  f: index * 6,
  n: 6,
}));

export const defaultShot: ShotSceneProps = {
  fps: 30,
  size: { width: 1080, height: 1920 },
  theme: defaultTheme,
  chapterDurationInFrames: 96,
  shot: {
    id: "sh01",
    from: 0,
    durationInFrames: 96,
    recipe: "talking-card",
    title: "同一件事，早晚效率差很多",
    kicker: "开场现象",
    bullets: ["先给结论", "再看证据"],
    words: demoWords,
    cues: [
      { atFrame: 18, action: "highlight" },
      { atFrame: 48, action: "reveal" },
    ],
  },
};

export const defaultChapter: ChapterSceneProps = {
  fps: 30,
  size: { width: 1080, height: 1920 },
  theme: defaultTheme,
  audio: null,
  durationInFrames: defaultShot.shot.durationInFrames,
  shots: [defaultShot.shot],
};

export const defaultProps: Props = {
  fps: 30,
  durationInFrames: defaultShot.shot.durationInFrames,
  size: defaultShot.size,
  theme: defaultTheme,
  audio: null,
  bgm: null,
  targetLufs: -14,
  shots: [defaultShot.shot],
};
