/**
 * 积分单位：整数微积分（1 积分 = 10_000 微积分 = 4 位小数）。
 *
 * 铁律：余额、扣费、成本一律整数。本模块是全仓唯一允许把「积分」和「微积分」
 * 互相转换的地方；JS number 浮点只允许出现在展示层，且必须经 formatCredits。
 *
 * 入参约定（避免"1 积分还是 1 微积分"的歧义）：
 *   - string  = 积分十进制，最多 4 位小数   parseCredits("1.2345") -> 12345
 *   - number  = 微积分整数                  parseCredits(12345)    -> 12345
 *   - 浮点 number 一律抛错（不允许把 1.2345 这种浮点带进账本）
 *   需要强调单位时用 microCredits()，返回 branded 类型 MicroCredit。
 */

export const MICRO_PER_CREDIT = 10_000;

/** 整数微积分。branded，防止把「积分」直接当参数传进账本而不自知。 */
export type MicroCredit = number & { readonly __microCredit: unique symbol };

/** 账本只接受：字符串（积分）或整数微积分；不接受裸浮点。 */
export type CreditInput = MicroCredit | string | number;

export class CreditAmountError extends Error {
  override readonly name = "CreditAmountError";
}

const DECIMAL_RE = /^(?:0|[1-9]\d*)(?:\.(\d{1,4}))?$/;

/** 显式构造微积分（内部/测试用）。必须是非负安全整数。 */
export function microCredits(value: number | bigint): MicroCredit {
  const asNumber = typeof value === "bigint" ? Number(value) : value;
  assertSafeAmount(asNumber, "微积分");
  return asNumber as MicroCredit;
}

/**
 * 把外部输入转成微积分：
 *   - string：十进制积分（"12.5"、"0.0001"）
 *   - number：微积分整数（"积分"请用字符串，避免单位混淆）
 */
export function parseCredits(input: CreditInput): MicroCredit {
  if (typeof input === "string") {
    const text = input.trim();
    const match = DECIMAL_RE.exec(text);
    if (!match) {
      throw new CreditAmountError(`非法积分字符串: "${input}"（最多 4 位小数，不接受科学计数法/负数）`);
    }
    const [whole = "0", fraction = ""] = text.split(".");
    const padded = fraction.padEnd(4, "0");
    const micro = Number(whole) * MICRO_PER_CREDIT + Number(padded || "0");
    assertSafeAmount(micro, "微积分");
    return micro as MicroCredit;
  }

  if (typeof input === "number") {
    if (!Number.isFinite(input)) throw new CreditAmountError(`积分必须是有限数: ${input}`);
    if (!Number.isInteger(input)) {
      throw new CreditAmountError(
        `不允许浮点积分: ${input}。小数请用字符串传入（如 "0.1234"）。`,
      );
    }
    return microCredits(input);
  }

  throw new CreditAmountError(`未知积分类型: ${typeof input}`);
}

export function isMicroCredit(value: unknown): value is MicroCredit {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function assertSafeAmount(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new CreditAmountError(`${label}必须是安全整数，收到 ${value}`);
  }
  if (value < 0) {
    throw new CreditAmountError(`${label}不能为负，收到 ${value}`);
  }
}

/** 精确格式化微积分（去掉尾随 0，整数不带小数点）。 */
export function formatMicro(micro: number): string {
  if (!Number.isInteger(micro)) throw new CreditAmountError(`微积分必须是整数: ${micro}`);
  const sign = micro < 0 ? "-" : "";
  const abs = Math.abs(micro);
  const whole = Math.floor(abs / MICRO_PER_CREDIT);
  const fraction = abs % MICRO_PER_CREDIT;
  if (fraction === 0) return `${sign}${whole}`;
  return `${sign}${whole}.${String(fraction).padStart(4, "0").replace(/0+$/, "")}`;
}

/** 展示用：固定小数位，向下截断（展示永不高于真实余额）。 */
export function formatCredits(micro: number, decimals = 2): string {
  if (!Number.isInteger(micro)) throw new CreditAmountError(`微积分必须是整数: ${micro}`);
  if (decimals < 0 || decimals > 4 || !Number.isInteger(decimals)) {
    throw new CreditAmountError(`decimals 必须是 0..4 的整数: ${decimals}`);
  }
  const sign = micro < 0 ? "-" : "";
  const abs = Math.abs(micro);
  const unit = 10 ** (4 - decimals);
  const truncated = Math.floor(abs / unit);
  if (decimals === 0) return `${sign}${truncated}`;
  const whole = Math.floor(truncated / 10 ** decimals);
  const fraction = String(truncated % 10 ** decimals).padStart(decimals, "0");
  return `${sign}${whole}.${fraction}`;
}

export interface TokenUsage {
  /** 输入 token 数（整数） */
  in: number;
  /** 输出 token 数（整数） */
  out: number;
}

/**
 * 计价系数：每 1000 token 的微积分单价，整数配置（例如 1.5 积分/千 token = 15000）。
 * 用整数而不是浮点 Cin/Cout，保证换算结果不依赖浮点舍入。
 */
export interface ModelPrice {
  microPer1kIn: number;
  microPer1kOut: number;
}

export function assertTokenUsage(tokens: TokenUsage): void {
  for (const key of ["in", "out"] as const) {
    const value = tokens[key];
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new CreditAmountError(`tokens.${key} 必须是非负整数，收到 ${String(value)}`);
    }
  }
}

export function ceilDiv(numerator: number, denominator: number): number {
  if (!Number.isSafeInteger(numerator) || numerator < 0) {
    throw new CreditAmountError(`ceilDiv 分子必须是非负整数: ${numerator}`);
  }
  if (!Number.isSafeInteger(denominator) || denominator <= 0) {
    throw new CreditAmountError(`ceilDiv 分母必须是正整数: ${denominator}`);
  }
  return Math.floor((numerator + denominator - 1) / denominator);
}

/**
 * `积分 = in × Cin + out × Cout`，按 1000 token 为单位向上取整到 1 微积分。
 * 向上取整 = 平台不会因舍入漏收；单次最多多收 1 微积分（0.0001 积分）。
 */
export function costFromTokens(tokens: TokenUsage, price: ModelPrice): MicroCredit {
  assertTokenUsage(tokens);
  for (const [key, value] of Object.entries(price)) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new CreditAmountError(`price.${key} 必须是非负整数微积分，收到 ${String(value)}`);
    }
  }
  const inCost = ceilDiv(tokens.in * price.microPer1kIn, 1000);
  const outCost = ceilDiv(tokens.out * price.microPer1kOut, 1000);
  const total = inCost + outCost;
  assertSafeAmount(total, "本次成本");
  return total as MicroCredit;
}

export function sumMicro(values: Iterable<number>): MicroCredit {
  let total = 0;
  for (const value of values) {
    assertSafeAmount(value, "微积分");
    total += value;
    assertSafeAmount(total, "微积分合计");
  }
  return total as MicroCredit;
}
