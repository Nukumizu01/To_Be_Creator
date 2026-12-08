/**
 * 10 条不同输入的测试场景。
 *
 * 每个场景预置 intake 输出、大纲草稿与稿件素材；假模型只负责“返回录制结果”，
 * 真正的 schema 校验、时长缩放、五条规则检查仍走生产代码。
 */

import { spokenText } from "@video/spec";
import { splitText } from "@video/tts";
import {
  allocateDurations,
  assembleOutline,
  countHan,
  type Brief,
  type BriefField,
  type IntakeOutput,
  type OutlineDraft,
  type Question,
  type ScriptDraft,
  type ShotDraftList,
} from "../../src/index.js";
import { FakeChatModel, type FakeHandler } from "../helpers.js";

export interface ScenarioSection {
  title: string;
  points: string[];
  weight: number;
}

export interface Scenario {
  id: string;
  input: string;
  brief: Brief;
  missing: BriefField[];
  sections: ScenarioSection[];
  extraSentences: string[];
  /** 第一条稿件故意违反“单句过长”，用来验证规则重试。 */
  firstScriptInvalid?: boolean;
}

const DEFAULT_TONE = "清晰、可信、口语化";
const DEFAULT_AUDIENCE = "对知识科普感兴趣的普通观众";

export const SCENARIOS: Scenario[] = [
  {
    id: "sky",
    input: "讲一下为什么天空是蓝色的",
    brief: { topic: "为什么天空是蓝色的", durationSec: 60, tone: DEFAULT_TONE, audience: DEFAULT_AUDIENCE },
    missing: ["duration", "tone", "audience"],
    sections: [
      { title: "天空的颜色", points: ["白天抬头看到蓝色", "日落时变成橙色"], weight: 15 },
      { title: "瑞利散射", points: ["短波更容易被散射", "蓝光比红光散得更开"], weight: 35 },
      { title: "为什么不是海洋", points: ["反射海洋不是主因", "换个星球答案会变"], weight: 10 },
    ],
    extraSentences: ["天空的蓝色来自散射。", "短波蓝光更容易改变方向。", "日落时光要穿过更厚的大气。"],
  },
  {
    id: "photosynthesis",
    input: "用轻松的口吻给小学生讲清楚什么是光合作用，大概一分钟",
    brief: { topic: "什么是光合作用", durationSec: 60, tone: "轻松、形象", audience: "小学生" },
    missing: [],
    sections: [
      { title: "植物吃什么", points: ["阳光不是食物", "空气和水才是原料"], weight: 15 },
      { title: "叶绿体的工作", points: ["吸收光能", "把二氧化碳变成糖"], weight: 35 },
      { title: "氧气从哪来", points: ["水被分解", "氧气是副产品"], weight: 10 },
    ],
    extraSentences: ["植物会自己制造养分。", "叶绿体像一个小小的厨房。", "我们呼吸的氧气就是副产品。"],
  },
  {
    id: "float",
    input: "给程序员做一个三分钟的科普，主题是为什么浮点数不精确",
    brief: {
      topic: "为什么浮点数不精确",
      durationSec: 180,
      tone: DEFAULT_TONE,
      audience: "有编程经验的开发者",
    },
    missing: ["tone"],
    sections: [
      { title: "看起来没问题", points: ["小数在屏幕上很整齐", "计算结果却对不上"], weight: 30 },
      { title: "二进制表示", points: ["很多小数无法精确表示", "只能存一个近似值"], weight: 60 },
      { title: "误差怎么累积", points: ["加法会放大误差", "比较相等会出错"], weight: 60 },
      { title: "工程上的做法", points: ["设一个容差", "避免直接比较浮点数"], weight: 30 },
    ],
    extraSentences: ["屏幕上的小数并不等于内存里的值。", "二进制只能表示一部分分数。", "误差会在连续运算里慢慢累积。"],
  },
  {
    id: "quantum",
    input: "严肃地讲讲量子纠缠，面向大学生",
    brief: { topic: "量子纠缠", durationSec: 60, tone: "严肃、准确", audience: "大学生" },
    missing: ["duration"],
    sections: [
      { title: "两个粒子的关联", points: ["测量一个会影响另一个", "关联无法用普通直觉解释"], weight: 20 },
      { title: "不是超光速通信", points: ["不能用来传信息", "关联本身不传递信号"], weight: 45 },
      { title: "它到底意味着什么", points: ["量子态是整体描述", "实验结果挑战经典直觉"], weight: 25 },
    ],
    extraSentences: ["纠缠描述的是一个整体状态。", "测量结果之间存在关联。", "这种关联不能用来超光速通信。"],
  },
  {
    id: "cat",
    input: "两分钟讲清楚为什么猫会呼噜",
    brief: { topic: "为什么猫会呼噜", durationSec: 120, tone: DEFAULT_TONE, audience: DEFAULT_AUDIENCE },
    missing: ["tone", "audience"],
    sections: [
      { title: "呼噜声从哪来", points: ["喉部肌肉快速振动", "吸气和呼气都可能发声"], weight: 25 },
      { title: "常见的原因", points: ["放松和满足", "也可能是在自我安抚"], weight: 45 },
      { title: "什么时候需要留意", points: ["频繁变化要观察", "伴随症状要看医生"], weight: 35 },
      { title: "一个温柔的结论", points: ["呼噜通常不是坏事", "但要结合日常状态判断"], weight: 15 },
    ],
    extraSentences: ["猫的呼噜来自喉部振动。", "它不一定只代表开心。", "观察频率变化比单次声音更有用。"],
  },
  {
    id: "blockchain",
    input: "给完全没基础的人解释区块链，口吻要通俗一点",
    brief: {
      topic: "区块链",
      durationSec: 60,
      tone: "通俗、耐心",
      audience: "完全没基础的新手",
    },
    missing: ["duration"],
    sections: [
      { title: "账本为什么难改", points: ["每个区块连着前一个", "改一块要重算后面"], weight: 20 },
      { title: "共识怎么形成", points: ["多人共同维护副本", "按规则选出有效记录"], weight: 45 },
      { title: "它能解决什么", points: ["适合多方对账", "不适合所有场景"], weight: 25 },
    ],
    extraSentences: ["可以把区块链想成一本共享账本。", "每一页都和前页连在一起。", "改一页就要重算后面所有页。"],
  },
  {
    id: "stars",
    input: "做一条九十秒的视频，聊聊为什么晚上星星会眨眼，面向普通观众",
    brief: { topic: "为什么星星会眨眼", durationSec: 90, tone: DEFAULT_TONE, audience: "普通观众" },
    missing: ["tone"],
    sections: [
      { title: "星星在闪吗", points: ["星星本身很稳定", "变化发生在地球大气"], weight: 20 },
      { title: "大气在捣乱", points: ["空气密度不断变化", "光线被折射和扰动"], weight: 45 },
      { title: "为什么行星不闪", points: ["行星看起来是一个小圆面", "扰动被平均掉了"], weight: 25 },
    ],
    extraSentences: ["星星的光要穿过厚厚的大气。", "空气流动会让光线不断偏折。", "行星的视面更大所以更稳定。"],
  },
  {
    id: "vectordb",
    input: "用专业但不枯燥的方式，给产品经理讲什么是向量数据库，五分钟",
    brief: {
      topic: "向量数据库",
      durationSec: 300,
      tone: "专业但不枯燥",
      audience: "产品经理",
    },
    missing: [],
    sections: [
      { title: "为什么需要它", points: ["传统检索靠关键词", "语义相似更难直接比较"], weight: 40 },
      { title: "向量是什么", points: ["把对象变成一串数字", "相似对象距离更近"], weight: 70 },
      { title: "索引怎么加速", points: ["暴力比较太慢", "用近似最近邻索引"], weight: 80 },
      { title: "召回与精度", points: ["近似会牺牲一点精度", "用参数平衡速度和召回"], weight: 70 },
      { title: "落地时的选择", points: ["先看数据规模", "再看延迟和成本"], weight: 40 },
    ],
    extraSentences: ["关键词检索很难理解同义表达。", "向量把语义变成可以计算的距离。", "索引让相似搜索不必逐条比较。"],
  },
  {
    id: "ai",
    input: "随便讲讲人工智能会不会取代人类",
    brief: {
      topic: "人工智能会不会取代人类",
      durationSec: 60,
      tone: DEFAULT_TONE,
      audience: DEFAULT_AUDIENCE,
    },
    missing: ["duration", "tone", "audience"],
    firstScriptInvalid: true,
    sections: [
      { title: "问题本身", points: ["取代是一个模糊说法", "先分清任务和职业"], weight: 15 },
      { title: "AI擅长什么", points: ["重复和模式识别", "缺少真实世界经验"], weight: 35 },
      { title: "人该做什么", points: ["把AI当工具", "保留判断和责任"], weight: 10 },
    ],
    extraSentences: ["先要分清任务和整个职业。", "AI很擅长重复的模式识别。", "真实世界的判断仍然需要人。"],
  },
  {
    id: "seasons",
    input: "四分钟，给高中生讲讲为什么会有四季，语气活泼一点",
    brief: { topic: "为什么会有四季", durationSec: 240, tone: "活泼、清楚", audience: "高中生" },
    missing: [],
    sections: [
      { title: "太阳高度在变", points: ["阳光直射时更集中", "斜射时能量被摊开"], weight: 40 },
      { title: "白天为什么变长", points: ["地轴是倾斜的", "公转让昼长变化"], weight: 80 },
      { title: "为什么不是距离", points: ["冬天地球并不更远", "北半球和南半球相反"], weight: 70 },
      { title: "四季的共同规律", points: ["能量分布随季节变化", "温度和生态跟着响应"], weight: 50 },
    ],
    extraSentences: ["四季的关键不是地球离太阳远近。", "地轴倾斜让阳光角度发生变化。", "南北半球的季节正好相反。"],
  },
];

const QUESTION_LIBRARY: Record<Exclude<BriefField, "topic">, { question: string; options: [string, string] }> = {
  duration: { question: "这条视频大概多长？", options: ["三十秒左右", "两分钟"] },
  tone: { question: "你想要什么口吻？", options: ["轻松口语", "专业克制"] },
  audience: { question: "主要讲给谁听？", options: ["完全没基础的新手", "有相关背景的人"] },
};

export function questionsFor(scenario: Scenario): Question[] {
  return scenario.missing
    .filter((field): field is Exclude<BriefField, "topic"> => field !== "topic")
    .map((field) => ({ field, ...QUESTION_LIBRARY[field] }));
}

export function intakeFor(scenario: Scenario): IntakeOutput {
  return {
    topic: scenario.brief.topic,
    durationSec: scenario.missing.includes("duration") ? null : scenario.brief.durationSec,
    tone: scenario.missing.includes("tone") ? null : scenario.brief.tone,
    audience: scenario.missing.includes("audience") ? null : scenario.brief.audience,
    missing: [...scenario.missing],
    questions: questionsFor(scenario),
  };
}

export function outlineDraftFor(scenario: Scenario): OutlineDraft {
  return {
    title: scenario.brief.topic,
    sections: scenario.sections.map((section) => ({
      title: section.title,
      points: [...section.points],
      durationSec: section.weight,
    })),
  };
}

const HAN_POOL =
  "我们先从一个常见的现象开始观察它背后的原因往往并不复杂把过程拆成几步会更清楚第一步是找到变化本身第二步是寻找不变的规律第三步用简单的例子验证这个思路在生活里经常出现理解以后很多问题都会变得清楚需要提醒的是任何结论都有条件条件改变结果也会跟着改变所以不要只记住一个答案更重要的是学会判断的方法这也是科普最想传递的东西下次遇到类似问题可以自己试一试";

const POOL_SENTENCES = [
  "我们先从一个常见的现象说起。",
  "背后的原因并不复杂。",
  "可以把过程拆成几步来看。",
  "第一步是观察变化本身。",
  "第二步是寻找不变的规律。",
  "第三步用简单的例子验证。",
  "这个思路在生活里经常出现。",
  "理解以后很多问题会变得清楚。",
  "需要提醒的是结论都有条件。",
  "条件改变结果也会跟着改变。",
  "所以不要只记住一个答案。",
  "更重要的是学会判断的方法。",
  "这也是科普最想传递的东西。",
  "下次遇到类似问题可以自己试一试。",
];

function hanSlice(length: number): string {
  if (length <= 0) return "";
  let out = "";
  let cursor = 0;
  while (out.length < length) {
    out += HAN_POOL[cursor % HAN_POOL.length];
    cursor += 1;
  }
  return out.slice(0, length);
}

function makeExactNarration(targetHan: number, extras: string[]): string {
  const candidates = [...extras, ...POOL_SENTENCES].filter(
    (sentence) => countHan(sentence) > 0 && countHan(sentence) <= 32,
  );
  const parts: string[] = [];
  let count = 0;
  let index = 0;

  while (count < targetHan) {
    const remaining = targetHan - count;
    const sentence = candidates[index % candidates.length]!;
    const sentenceHan = countHan(sentence);
    if (sentenceHan <= remaining) {
      parts.push(sentence);
      count += sentenceHan;
      index += 1;
      continue;
    }
    parts.push(`${hanSlice(remaining)}。`);
    count = targetHan;
  }

  return parts.join("");
}

/** 按大纲时长分配精确汉字数；总字数 = 4.8 × 总时长，稳定落在规则区间内。 */
export function scriptDraftFor(scenario: Scenario): ScriptDraft {
  const outline = assembleOutline(outlineDraftFor(scenario), scenario.brief.durationSec);
  const totalTarget = Math.round(scenario.brief.durationSec * 4.8);
  const targets = allocateDurations(
    outline.sections.map((section) => section.durationSec),
    totalTarget,
  );
  return {
    sections: outline.sections.map((section, index) => ({
      sectionId: section.id,
      narration: makeExactNarration(targets[index]!, scenario.extraSentences),
    })),
  };
}

const LONG_CLAUSE =
  "这是一个故意写得很长而且中间没有任何停顿标点的句子用来验证规则检查是否真的生效";

function withLongClause(draft: ScriptDraft): ScriptDraft {
  const [first, ...rest] = draft.sections;
  if (!first) return draft;
  return {
    sections: [{ ...first, narration: `${LONG_CLAUSE}，${first.narration}` }, ...rest],
  };
}

/** split 后的词数（与 align 的 words 数一致）。 */
export function wordCountFor(scenario: Scenario): number {
  const script = scriptDraftFor(scenario);
  const text = script.sections.map((section) => section.narration).join("");
  return splitText(text).reduce((sum, segment) => sum + spokenText(segment.text).length, 0);
}

/** 测试用分镜草稿：模型只写锚点与视觉，不写时间。 */
export function shotsDraftFor(scenario: Scenario): ShotDraftList {
  const wordCount = wordCountFor(scenario);
  const chunk = 24;
  const shots: ShotDraftList["shots"] = [];
  for (let from = 0; from < wordCount; from += chunk) {
    const to = Math.min(wordCount - 1, from + chunk - 1);
    const index = shots.length;
    shots.push({
      fromWord: from,
      toWord: to,
      recipe: index % 4 === 3 ? "talking-card" : "keyword",
      title: `第${index + 1}镜`,
      bullets: ["一句话要点"],
      ...(from + 1 <= to
        ? { cues: [{ atWord: from + 1, action: "highlight" as const }] }
        : {}),
    });
  }
  return { shots };
}

export function scenarioHandlers(scenario: Scenario): Record<string, FakeHandler> {
  const validScript = scriptDraftFor(scenario);
  const outlineDraft = outlineDraftFor(scenario);
  const shots = shotsDraftFor(scenario);

  return {
    IntakeOutput: () => intakeFor(scenario),
    OutlineDraft: () => outlineDraft,
    ScriptDraft: (_request, index) => {
      if (scenario.firstScriptInvalid && index === 0) return withLongClause(validScript);
      return validScript;
    },
    ShotDraftList: () => shots,
    FreeformSceneDraft: freeformSceneHandler,
  };
}

/** 测试用的自由画面：每个镜头交替两种构图，证明不依赖固定 slot 模板。 */
export function freeformSceneHandler(
  request: Parameters<FakeHandler>[0],
): { shots: Array<Record<string, unknown>> } {
  const content = String(request.messages.at(-1)?.content ?? "");
  const match = content.match(/镜头清单（JSON）：\n(\[[\s\S]*?\])\n\n/u);
  const shots = match
    ? (JSON.parse(match[1]!) as Array<{ id: string; fromWord: number; title?: string }>)
    : [];
  return {
    shots: shots.map((shot, index) => {
      const top = index % 2 === 0;
      return {
        shotId: shot.id,
        backdrop: { variant: "halo", intensity: 0.35 },
        camera: { preset: "push-in", intensity: "subtle" },
        transitionIn: { preset: index % 2 === 0 ? "fade" : "mask-wipe" },
        layers: [
          {
            region: top ? [0.08, 0.16, 0.84, 0.2] : [0.08, 0.6, 0.84, 0.2],
            kind: "text",
            text: shot.title ?? `第${index + 1}镜`,
            size: "title",
            motion: { preset: "fade", atWord: shot.fromWord },
          },
          {
            region: top ? [0.58, 0.42, 0.3, 0.28] : [0.12, 0.24, 0.3, 0.28],
            kind: "shape",
            shape: index % 2 === 0 ? "rect" : "circle",
            fill: "accent",
            alpha: 0.3,
            motion: { preset: "rise", atWord: shot.fromWord },
          },
          {
            region: top ? [0.1, 0.48, 0.12, 0.1] : [0.74, 0.3, 0.12, 0.1],
            kind: "icon",
            icon: "spark",
            motion: { preset: "pop", atWord: shot.fromWord },
          },
        ],
      };
    }),
  };
}

export function createScenarioModel(scenario: Scenario): FakeChatModel {
  return new FakeChatModel(scenarioHandlers(scenario));
}
