/**
 * @video/infra 公共出口。
 *
 * 边界：本包只提供"设施"，不含业务编排。
 *   - db      ：连接 / 事务 / 迁移 / 行级仓储
 *   - credits ：整数微积分账本（幂等扣费、试用券、退款、平台成本）
 *   - auth    ：邮箱/手机号最小鉴权 + mock 验证码 + HMAC 会话
 *   - storage ：local / R2 / OSS 同一接口
 *   - trace   ：一次任务一条 trace（节点耗时、token、积分、帧数）
 */
export * from "./db/index.js";
export * from "./credits/index.js";
export * from "./assets/index.js";
export * from "./auth/index.js";
export * from "./storage/index.js";
export * from "./trace/index.js";
