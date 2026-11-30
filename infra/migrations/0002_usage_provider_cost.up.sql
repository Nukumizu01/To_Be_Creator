-- 0002_usage_provider_cost.up.sql
-- 记录 LLM 供应商成本（微美元，整数），用于内部核算；与用户扣费无关。
-- 设计 §15.3：系统重试的平台成本要能对账；Agent 每次调用也会带 costUsd，
-- 这里统一落成整数微美元（1 USD = 1_000_000 微美元），不引入浮点。

ALTER TABLE usage_events
  ADD COLUMN provider_cost_micro_usd INTEGER NOT NULL DEFAULT 0
  CHECK (typeof(provider_cost_micro_usd) = 'integer' AND provider_cost_micro_usd >= 0);
