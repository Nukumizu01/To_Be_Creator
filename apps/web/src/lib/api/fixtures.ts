/**
 * Mock 数据源：只在 mock API 里使用。
 *
 * 这里的十六进制色值来自 brand kit（theme.palette）——它们是**内容数据**，
 * 不是 UI 颜色；UI 颜色只能走 src/styles/tokens.css（scripts/check-tokens.mjs
 * 只对本文件放行 hex）。
 *
 * 时间一律先用整数采样点，帧号由 round(样本 × fps / 采样率) 派生（铁律 1）。
 */

import type {
  Brief,
  Chart,
  CodeBlock,
  CritiqueSummary,
  Outline,
  ProjectSummary,
  Question,
  Recipe,
  Scene,
  SpecChapter,
  SpecSegment,
  SpecShot,
  SpecWord,
  VideoSpecView,
  VoiceProfile,
  VerifyIssue,
} from "../contracts";
import { m1RenderRecipe } from "@video/render/m1-demo";
import { buildShotScene, type SceneSeed } from "./scene-fixtures";

export const SAMPLE_RATE = 48_000;
export const FPS = 30;

export const DEFAULT_BRIEF: Brief = {
  topic: "雨夜的小镇车站，一个女孩等一封迟到的信",
  durationSec: 60,
  tone: "克制、温柔，像深夜电台",
  audience: "喜欢慢节奏叙事的年轻人",
};

export const QUESTION_BANK: Record<"tone" | "audience" | "duration", Question> = {
  tone: {
    field: "tone",
    question: "这条片子想要什么口吻？",
    options: ["克制、温柔，像深夜电台", "轻快、明亮，像城市 vlog"],
  },
  audience: {
    field: "audience",
    question: "主要给谁看？",
    options: ["喜欢慢节奏叙事的年轻人", "通勤路上刷视频的上班族"],
  },
  duration: {
    field: "duration",
    question: "时长按哪个走？",
    options: ["六十秒，一条完整的小故事", "三十秒，只留一个瞬间"],
  },
};

export const OUTLINE: Outline = {
  title: "迟到的信",
  sections: [
    {
      id: "sec01",
      title: "站台亮起来之前",
      points: ["雨先落在铁皮顶上", "她把信按进外套内袋", "末班车还有十一分钟"],
      durationSec: 15,
    },
    {
      id: "sec02",
      title: "那封信迟到很久了",
      points: ["信封上的邮戳是三年前", "她一直没拆", "风把站牌吹得轻轻响"],
      durationSec: 15,
    },
    {
      id: "sec03",
      title: "车来了又走",
      points: ["车窗里有人也在等", "她抬手又放下", "灯一盏一盏熄灭"],
      durationSec: 15,
    },
    {
      id: "sec04",
      title: "她终于拆开信",
      points: ["字迹被雨水晕开", "她笑了一下", "镜头停在空站台"],
      durationSec: 15,
    },
  ],
};

interface ShotSeed extends SceneSeed {
  narration: string;
  recipe: Recipe;
  bullets?: string[];
  chart?: Chart;
  code?: CodeBlock;
  /** 生成元数据：渲染器忽略，检视/评审使用。 */
  visualClaim: string;
  textRole: string;
  beatType: "hook" | "claim" | "evidence" | "mechanism" | "contrast" | "process" | "example" | "payoff";
  intent: string;
}

/** 十二个镜头 × 五秒 = 六十秒；每镜旁白约二十字（约 4.0 字/秒）。 */
const SHOT_SEEDS: ShotSeed[] = [
  {
    title: "雨落在铁皮顶上",
    kicker: "一 · 站台",
    narration: "雨先落在铁皮顶上，声音很密。",
    recipe: "keyword",
    bullets: ["铁皮顶", "雨声很密", "灯还没亮"],
    block: "hero-statement",
    footnote: "声音很密",
    visualClaim: "先听见雨，再看见人",
    textRole: "结论",
    beatType: "hook",
    intent: "反常识开场",
  },
  {
    title: "她把信按进内袋",
    kicker: "一 · 站台",
    narration: "她把那封信按进外套内袋，怕它淋湿。",
    recipe: "talking-card",
    block: "split-compare",
    compare: { left: "信", leftBody: "按进内袋", right: "雨", rightBody: "还在下" },
    visualClaim: "信比人更怕雨",
    textRole: "动作",
    beatType: "claim",
    intent: "用一个动作说明在意",
  },
  {
    title: "末班车十一分钟",
    kicker: "一 · 站台",
    narration: "站牌写着末班车还有十一分钟。",
    recipe: "keyword",
    bullets: ["十一分钟", "空站台", "风穿过长椅"],
    block: "stat-slam",
    stat: { value: 11, unit: "分钟", label: "末班车还有" },
    footnote: "站牌上写着",
    visualClaim: "等待被压缩成一个数字",
    textRole: "数字",
    beatType: "evidence",
    intent: "把等待量化",
  },
  {
    title: "信里数过的四季",
    kicker: "二 · 那封信",
    narration: "信里数过四季，每一季都写下了天气。",
    recipe: "data-viz",
    block: "data-chart",
    chart: { type: "bar", unit: "次", series: [{ label: "春", value: 12 }, { label: "夏", value: 18 }, { label: "秋", value: 9 }, { label: "冬", value: 15 }] },
    chartScene: {
      headline: "信里数过四季",
      takeaway: "每一季都写了天气",
      source: "数据来自信里的记录",
      series: [{ label: "春", value: 12 }, { label: "夏", value: 18 }, { label: "秋", value: 9 }, { label: "冬", value: 15 }],
    },
    visualClaim: "四季被记录成四次天气",
    textRole: "证据",
    beatType: "evidence",
    intent: "让信有厚度",
  },
  {
    title: "她一直没拆",
    kicker: "二 · 那封信",
    narration: "她一直没拆，像在等一个更合适的晚上。",
    recipe: "talking-card",
    block: "hero-statement",
    footnote: "像在等一个晚上",
    visualClaim: "不拆也是一种回答",
    textRole: "悬念",
    beatType: "mechanism",
    intent: "把动作停在悬念上",
  },
  {
    title: "站牌在响",
    kicker: "二 · 那封信",
    narration: "风把站牌吹得轻轻响，像有人在催。",
    recipe: "keyword",
    bullets: ["风", "站牌轻响", "雨小了"],
    block: "list-reveal",
    items: ["风穿过站台", "站牌轻轻响", "雨小了一点"],
    visualClaim: "站台在替她着急",
    textRole: "细节",
    beatType: "mechanism",
    intent: "用环境声推进",
  },
  {
    title: "车来了",
    kicker: "三 · 车来了",
    narration: "车来了，灯从雨里慢慢推近。",
    recipe: "keyword",
    bullets: ["进站", "灯光推近", "水汽升起"],
    block: "title-card",
    chapterNo: "第三章",
    visualClaim: "车灯把雨切开",
    textRole: "章节",
    beatType: "process",
    intent: "换章节，换光",
  },
  {
    title: "有人也在等",
    kicker: "三 · 车来了",
    narration: "车窗里有人也在等，手里拎着同样的伞。",
    recipe: "talking-card",
    block: "split-compare",
    compare: { left: "她", leftBody: "没有上车", right: "车窗", rightBody: "同样的伞" },
    visualClaim: "两个人隔着一层玻璃等",
    textRole: "对照",
    beatType: "contrast",
    intent: "把孤独对照出来",
  },
  {
    title: "一行决定",
    kicker: "三 · 车来了",
    narration: "她没有上车，只在便签里写下一行，又删掉。",
    recipe: "code-demo",
    code: { language: "ts", snippet: "if (lastBus) {\n  stay();\n} else {\n  wait();\n}" },
    bullets: ["留下", "删掉", "没上车"],
    block: "list-reveal",
    items: ["写下留下", "又删掉", "没上车"],
    visualClaim: "决定只存在了一行",
    textRole: "选择",
    beatType: "process",
    intent: "把选择缩到一行",
  },
  {
    title: "字迹被雨晕开",
    kicker: "四 · 拆信",
    narration: "她终于拆开信，字迹被雨水晕开一小片。",
    recipe: "talking-card",
    block: "hero-statement",
    footnote: "一小片墨迹",
    visualClaim: "等到的字已经模糊",
    textRole: "转折",
    beatType: "payoff",
    intent: "把答案打湿",
  },
  {
    title: "她笑了一下",
    kicker: "四 · 拆信",
    narration: "她读完，抬头笑了一下，没有出声。",
    recipe: "keyword",
    bullets: ["读完", "笑了一下", "没有出声"],
    block: "hero-statement",
    footnote: "没有出声",
    visualClaim: "读完没有出声",
    textRole: "情绪",
    beatType: "payoff",
    intent: "收在表情上",
  },
  {
    title: "空站台",
    kicker: "四 · 拆信",
    narration: "镜头停在空站台上，雨还在下。",
    recipe: "keyword",
    bullets: ["空站台", "雨还在下", "灯熄灭"],
    block: "title-card",
    chapterNo: "第四章",
    visualClaim: "人走了，雨还在",
    textRole: "收束",
    beatType: "payoff",
    intent: "把镜头留空",
  },
];

const SHOT_SECONDS = 5;

/** 采样点 → 帧（round，不用 floor；Σ 帧闭合，design §9.3）。 */
export function frameAt(samples: number, fps = FPS, sampleRate = SAMPLE_RATE): number {
  return Math.round((samples * fps) / sampleRate);
}

export function buildChapter(size: { fps: number; width: number; height: number }, voice: VoiceProfile): SpecChapter {
  const shots: SpecShot[] = [];
  const words: SpecWord[] = [];
  const segments: SpecSegment[] = [];

  let sampleCursor = 0;
  let wordCursor = 0;

  SHOT_SEEDS.forEach((seed, index) => {
    const shotSamples = SHOT_SECONDS * SAMPLE_RATE;
    const chars = Array.from(seed.narration);
    const startSample = sampleCursor;
    const endSample = sampleCursor + shotSamples;
    const segId = `s${String(index + 1).padStart(3, "0")}`;

    const perChar = Math.floor(shotSamples / chars.length);
    const remainder = shotSamples - perChar * chars.length;

    let charCursor = startSample;
    const fromWord = wordCursor;
    chars.forEach((char, charIndex) => {
      const span = perChar + (charIndex < remainder ? 1 : 0);
      words.push({ t: char, segId, startSample: charCursor, endSample: charCursor + span });
      charCursor += span;
      wordCursor += 1;
    });

    segments.push({ id: segId, text: seed.narration, startSample, endSample });
    const renderRecipe = m1RenderRecipe(seed.recipe);
    const portrait = size.width <= size.height;
    // M1 只验收 9:16 × 1080p；16:9 不猜布局，保留 legacy recipe 路径。
    const scene: Scene | undefined = portrait
      ? buildShotScene(seed, {
          fromWord,
          toWord: wordCursor - 1,
          index,
          label: seed.kicker,
        })
      : undefined;
    shots.push({
      id: `sh${String(index + 1).padStart(2, "0")}`,
      fromWord,
      toWord: wordCursor - 1,
      recipe: seed.recipe,
      title: seed.title,
      kicker: seed.kicker,
      ...(seed.bullets ? { bullets: seed.bullets } : {}),
      ...(seed.chart ? { chart: seed.chart } : {}),
      ...(seed.code ? { code: seed.code } : {}),
      ...(scene ? { scene } : {}),
      visualClaim: seed.visualClaim,
      textRole: seed.textRole,
      beatType: seed.beatType,
      intent: seed.intent,
      startFrame: frameAt(startSample, size.fps),
      durationInFrames: frameAt(endSample, size.fps) - frameAt(startSample, size.fps),
      renderRecipe,
      degraded: renderRecipe !== seed.recipe,
    });

    sampleCursor = endSample;
  });

  return {
    id: "ch01",
    title: OUTLINE.title,
    narration: SHOT_SEEDS.map((seed) => seed.narration).join(""),
    segments,
    words,
    shots,
  };
}

export const PALETTES = {
  rainNeon: ["#1E1A2E", "#F6F1EA", "#F4B9A0"],
  warmWindow: ["#241A22", "#FFF3E4", "#F5E0A8"],
  coldStation: ["#15202B", "#EAF2F8", "#BFDDF5"],
  lantern: ["#201A2C", "#F3F0F7", "#8A79F2"],
} as const;

export function buildSpec(options: {
  id: string;
  title: string;
  ratio: "16:9" | "9:16" | "1:1";
  voice: VoiceProfile;
  logo?: { name: string; placement: "intro" | "outro" | "watermark"; opacity: number };
}): VideoSpecView {
  const size =
    options.ratio === "9:16"
      ? { width: 1080, height: 1920, fps: FPS }
      : options.ratio === "1:1"
        ? { width: 1080, height: 1080, fps: FPS }
        : { width: 1920, height: 1080, fps: FPS };
  const previewSize =
    options.ratio === "9:16"
      ? { width: 540, height: 960 }
      : options.ratio === "1:1"
        ? { width: 540, height: 540 }
        : { width: 960, height: 540 };
  const chapter = buildChapter(size, options.voice);
  return {
    id: options.id,
    revision: 3,
    status: "rendered",
    title: options.title,
    size,
    sampleRate: SAMPLE_RATE,
    theme: {
      palette: [...PALETTES.rainNeon],
      font: "Noto Serif SC",
      ...(options.logo ? { logo: options.logo } : {}),
      caption: { maxCharsPerLine: 14, maxLines: 1, safeBottomPx: 120, style: "brand" },
    },
    chapters: [chapter],
    preview: {
      src: "",
      ...previewSize,
    },
  };
}

export const ISSUES: VerifyIssue[] = [
  {
    id: "issue_sub_overflow",
    code: "SUBTITLE_OVERFLOW",
    rule: "caption-overflow",
    stage: "video",
    severity: "warn",
    message: "第五镜的字幕单行超过十四个字，靠近安全区边缘。",
    shotId: "sh05",
    timeMs: 20_400,
    evidenceFrame: frameAt(20_400 * (SAMPLE_RATE / 1000)),
    suggestion: "把这一句断成两行，或缩短到十二个字以内。",
  },
  {
    id: "issue_density",
    code: "INFO_DENSITY",
    rule: "information-gain",
    stage: "video",
    severity: "info",
    message: "第八镜到第九镜之间三秒内没有新的信息增量。",
    shotId: "sh08",
    timeMs: 35_200,
    evidenceFrame: frameAt(35_200 * (SAMPLE_RATE / 1000)),
    suggestion: "在第九镜开头给一个具体动作，或并掉半句旁白。",
  },
  {
    id: "issue_palette",
    code: "PALETTE_COUNT",
    rule: "palette-count",
    stage: "video",
    severity: "warn",
    message: "第三镜的背景出现了第四种主色，超出三种。",
    shotId: "sh03",
    timeMs: 10_600,
    evidenceFrame: frameAt(10_600 * (SAMPLE_RATE / 1000)),
    suggestion: "把窗外的霓虹压回品牌色的冷端。",
  },
  {
    id: "issue_still_duplicate",
    code: "SCENE_CAPTION_DUPLICATE",
    rule: "caption-duplication",
    stage: "still",
    severity: "warn",
    message: "第六镜的画面文字与字幕相似度 0.62，接近复读阈值。",
    shotId: "sh06",
    evidenceFrame: 750 + 75,
    suggestion: "把「站牌轻轻响」换成一个更具体的动作，别重复旁白。",
  },
  {
    id: "issue_still_repeat",
    code: "SCENE_ARCHETYPE_REPEAT",
    rule: "archetype-repeat",
    stage: "still",
    severity: "warn",
    message: "第九镜与第六镜同为清单版式，整章已到 2 次连续上限。",
    shotId: "sh09",
    evidenceFrame: 1200 + 15,
    suggestion: "下一版可以把第九镜换成对比或金句，留出呼吸。",
  },
];

export const CRITIQUE: CritiqueSummary = {
  score: 24,
  dimensions: [
    { key: "topic", label: "选题", score: 4 },
    { key: "motion", label: "动效", score: 4 },
    { key: "texture", label: "质感", score: 4 },
    { key: "style", label: "风格", score: 4 },
    { key: "idea", label: "创意", score: 4 },
    { key: "layout", label: "排版", score: 4 },
  ],
};

export const VOICES: VoiceProfile[] = [
  { id: "vp_night_radio", name: "夜航", description: "低音、慢速，适合叙事", version: "s2-2026.11", seed: 20261123 },
  { id: "vp_soft_female", name: "轻语", description: "偏气声、句尾略收", version: "s2-2026.11", seed: 20260418 },
  { id: "vp_clear_male", name: "白昼", description: "清楚、偏快，适合讲解", version: "s2-2026.10", seed: 20260906 },
];

export const PROJECTS: ProjectSummary[] = [
  {
    id: "p1",
    threadId: "th_rain_neon",
    title: "迟到的信",
    status: "已完成",
    shots: 12,
    durationSec: 60,
    updatedAt: Date.now() - 1000 * 60 * 12,
    ratio: "9:16",
    poster: { kicker: "一 · 站台", title: "雨落在铁皮顶上", palette: [...PALETTES.rainNeon] },
  },
  {
    id: "p2",
    threadId: "th_window",
    title: "窗边的下午",
    status: "渲染中",
    shots: 8,
    durationSec: 42,
    updatedAt: Date.now() - 1000 * 60 * 60 * 20,
    ratio: "16:9",
    poster: { kicker: "二 · 光", title: "光从窗台滑到桌角", palette: [...PALETTES.warmWindow] },
  },
  {
    id: "p3",
    threadId: "th_station",
    title: "北站的雾",
    status: "草稿",
    shots: 5,
    durationSec: 28,
    updatedAt: Date.now() - 1000 * 60 * 60 * 24 * 3,
    ratio: "9:16",
    poster: { kicker: "草稿", title: "雾里只有站牌亮着", palette: [...PALETTES.coldStation] },
  },
  {
    id: "p4",
    threadId: "th_lantern",
    title: "花园里的灯",
    status: "已完成",
    shots: 9,
    durationSec: 48,
    updatedAt: Date.now() - 1000 * 60 * 60 * 24 * 9,
    ratio: "16:9",
    poster: { kicker: "三 · 灯", title: "一盏一盏亮起来", palette: [...PALETTES.lantern] },
  },
];
