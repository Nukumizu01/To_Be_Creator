-- 0002_usage_provider_cost.down.sql
ALTER TABLE usage_events DROP COLUMN provider_cost_micro_usd;
