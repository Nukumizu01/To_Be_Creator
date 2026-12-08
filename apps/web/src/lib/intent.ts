/**
 * 与后端 apps/agent/src/lib/intent.ts 保持同一组关键词。
 * 前端只用它决定「这句话是不是在要求开始」，不参与内容生成。
 */
const START_PATTERN =
  /(开始生成|直接生成|直接开始|开始吧|开拍|生成吧|就按这个|就这个方案|不用问了|可以开始|现在就做|立刻生成)/u;

const AFFIRMATIVE_PATTERN =
  /^(好|好的|好啊|可以|行|没问题|嗯|对|确定|确认|继续|开始|开拍|ok|okay)[。！!，,.\s]*$/iu;

export function wantsStart(text: string): boolean {
  return START_PATTERN.test(text);
}

export function isAffirmative(text: string): boolean {
  return AFFIRMATIVE_PATTERN.test(text.trim());
}
