/**
 * 用户意图的确定性判断。
 *
 * 只做「是否明确要求开始」这一件事；具体内容仍交给模型。
 * 放在 lib 里，routes 与 discuss 节点共用，避免两处正则漂移。
 */

const START_PATTERN =
  /(开始生成|直接生成|直接开始|开始吧|开拍|生成吧|就按这个|就这个方案|不用问了|可以开始|现在就做|立刻生成)/u;

const AFFIRMATIVE_PATTERN =
  /^(好|好的|好啊|可以|行|没问题|嗯|对|确定|确认|继续|开始|开拍|ok|okay)[。！!，,.\s]*$/iu;

const GREETING_PATTERN =
  /^(你好|您好|在吗|在不在|hi|hello|hey|嗨|哈喽)[!！?？。.,，~\s]*$/iu;

/** 用户是否明确要求跳过讨论、直接开始生成。 */
export function wantsStart(text: string): boolean {
  return START_PATTERN.test(text);
}

/** 单独一句「好 / 可以 / 开始」等确认。 */
export function isAffirmative(text: string): boolean {
  return AFFIRMATIVE_PATTERN.test(text.trim());
}

/** 纯问候，没有携带任何视频需求。 */
export function isGreeting(text: string): boolean {
  return GREETING_PATTERN.test(text.trim());
}
