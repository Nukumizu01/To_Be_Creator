/**
 * 评测专用语料（**不是 prompt few-shot**）。
 *
 * 只被离线 stub producer 用来凑够目标字数，不发给任何模型、不参与评分。
 * 句子刻意写成「与主题无关的结构句」，避免任何人把它当成写作示例。
 */

import type { Domain } from "./types.js";

export const DOMAIN_CLAUSES: Record<Domain, readonly string[]> = {
  tech: [
    "先把结论放在前面，再解释它为什么成立。",
    "原理往往只有一层窗户纸，难的是把它说清楚。",
    "我们按输入、处理、输出三段来拆。",
    "第一个容易忽略的前提是时间尺度。",
    "第二个前提是资源是有限的，取舍不可避免。",
    "如果只记住一个比喻，就记住这条流水线。",
    "这里有一个反直觉的地方，值得停一下。",
    "把它放到真实场景里，答案会更具体。",
    "最后说说它不适合用在什么地方。",
    "理解边界，比记住结论更有用。",
  ],
  life: [
    "先说结论，再讲清楚背后的条件。",
    "日常经验里，因果经常被顺序误导。",
    "这件事没有标准答案，只有适用条件。",
    "我们把它拆成可以马上验证的小步骤。",
    "第一个变量是频率，第二个是强度。",
    "如果你只做一件事，先做成本最低的那件。",
    "很多不适来自节奏，而不是来自某一次选择。",
    "把观察周期拉长，判断会稳很多。",
    "这里要提醒一个常见误区。",
    "适合自己的方案，通常是可以长期坚持的那个。",
  ],
  business: [
    "先看数字，再看故事。",
    "一门生意能不能成立，先算固定成本和变动成本。",
    "价格从来不是成本加一点利润这么简单。",
    "把收入拆成客单价和复购次数。",
    "现金流比利润更早决定生死。",
    "第一个杠杆是转化率，第二个是复购率。",
    "小团队的优势是决策快，劣势是样本少。",
    "先做一次最小可行的验证，再谈扩张。",
    "这里有一个容易被忽略的隐性成本。",
    "最后给出一个可以本周执行的检查清单。",
  ],
  education: [
    "先说方法，再说为什么有效。",
    "学习的问题，多半出在反馈太慢。",
    "把它拆成输入、练习、纠错三步。",
    "第一个关键是主动回忆，而不是重复阅读。",
    "第二个关键是间隔，让遗忘参与进来。",
    "如果只能改一个习惯，先改练习后的复盘。",
    "讲给别人听，是最快的自检方式。",
    "错题要归因到知识点，而不是归因到粗心。",
    "这里有一个常见的低效做法。",
    "把计划写到具体时段，执行率会明显提高。",
  ],
};

/** 章标题模板：topic 来自 case 标题，序号保证可读。 */
export function chapterTitle(index: number, total: number, topic: string): string {
  if (total === 1) return topic;
  if (index === 0) return `开场：${topic}`;
  if (index === total - 1) return "收束：把结论落到行动";
  return `展开：${topic}（${index + 1}）`;
}

/**
 * 组装一章文本：用户原话开头 + 领域结构句补足字数。
 * 保证：不含阿拉伯数字 / emoji、末句有标点。
 */
export function composeChapterText(
  input: string,
  domain: Domain,
  targetHan: number,
  seed: number,
): string {
  const head = input.replace(/[。！？；，、\s]+$/u, "");
  const clauses = DOMAIN_CLAUSES[domain];
  const parts: string[] = [`${head}。`];
  let count = countHan(parts[0]!);

  for (let i = 0; count < targetHan; i += 1) {
    const clause = clauses[(seed + i) % clauses.length]!;
    parts.push(clause);
    count += countHan(clause);
    if (i > 400) break; // 防呆，理论上不会触发
  }

  let text = parts.join("");
  // 末句必须有标点（语料自带标点，这里只兜底）
  if (!/[。！？]$/u.test(text)) text = `${text}。`;
  return text;
}

function countHan(text: string): number {
  let count = 0;
  for (const ch of text) if (/^\p{Script=Han}$/u.test(ch)) count += 1;
  return count;
}
