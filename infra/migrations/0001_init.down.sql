-- 0001_init.down.sql
-- 反向迁移：与 up 完全对称，drop 顺序 = 建表逆序。
-- _migrations 由迁移 runner 管理，不在此文件里删除。

DROP INDEX IF EXISTS compute_events_user_idx;
DROP INDEX IF EXISTS compute_events_job_idx;
DROP TABLE IF EXISTS compute_events;

DROP INDEX IF EXISTS usage_events_project_idx;
DROP INDEX IF EXISTS usage_events_job_idx;
DROP INDEX IF EXISTS usage_events_user_idx;
DROP TABLE IF EXISTS usage_events;

DROP INDEX IF EXISTS jobs_project_idx;
DROP INDEX IF EXISTS jobs_status_idx;
DROP INDEX IF EXISTS jobs_user_idx;
DROP INDEX IF EXISTS jobs_dedupe_uq;
DROP TABLE IF EXISTS jobs;

DROP INDEX IF EXISTS chapters_project_idx;
DROP TABLE IF EXISTS chapters;

DROP INDEX IF EXISTS specs_user_idx;
DROP TABLE IF EXISTS specs;

DROP TABLE IF EXISTS credits;

DROP INDEX IF EXISTS users_phone_uq;
DROP INDEX IF EXISTS users_email_uq;
DROP TABLE IF EXISTS users;
