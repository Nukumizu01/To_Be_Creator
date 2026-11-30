-- 0001_init.up.sql
-- 基础设施 v1 初始 schema（SQLite 方言；Postgres 见 README「迁移路径」）。
-- 约定：
--   * 所有时间戳 = epoch 毫秒（INTEGER）。不再存其它时间表示。
--   * 所有金额/积分 = 整数「微积分」(1 积分 = 10000 微积分，即 4 位小数)。
--     金额列都带 typeof(...)='integer' 约束，任何浮点写入直接失败（铁律：无浮点余额）。
--   * 业务逻辑只在应用层（credits/ledger.ts）；不使用触发器。

PRAGMA foreign_keys = ON;

-- ── 用户与鉴权 ──────────────────────────────────────────────────────────────
CREATE TABLE users (
  id            TEXT    PRIMARY KEY,
  email         TEXT,
  phone         TEXT,
  password_hash TEXT,
  display_name  TEXT,
  status        TEXT    NOT NULL DEFAULT 'active'
                        CHECK (status IN ('active', 'disabled')),
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  CHECK (email IS NOT NULL OR phone IS NOT NULL),
  CHECK (status = 'active' OR status = 'disabled')
);
CREATE UNIQUE INDEX users_email_uq ON users (email) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX users_phone_uq ON users (phone) WHERE phone IS NOT NULL;

-- ── 积分账户（每个用户一行；余额由账本单点写入）────────────────────────────
CREATE TABLE credits (
  user_id          TEXT    PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  balance_micro    INTEGER NOT NULL DEFAULT 0
                           CHECK (typeof(balance_micro) = 'integer' AND balance_micro >= 0),
  trial_micro      INTEGER NOT NULL DEFAULT 0
                           CHECK (typeof(trial_micro) = 'integer' AND trial_micro >= 0),
  trial_cap_micro  INTEGER NOT NULL DEFAULT 0
                           CHECK (typeof(trial_cap_micro) = 'integer' AND trial_cap_micro >= 0),
  trial_project_id TEXT,
  version          INTEGER NOT NULL DEFAULT 0,
  updated_at       INTEGER NOT NULL,
  CHECK (trial_micro <= trial_cap_micro)
);

-- ── Spec（不可变 revision；同 project 内 version 唯一）─────────────────────
CREATE TABLE specs (
  id             TEXT    PRIMARY KEY,
  user_id        TEXT    NOT NULL REFERENCES users (id),
  project_id     TEXT    NOT NULL,
  version        INTEGER NOT NULL CHECK (version >= 0),
  schema_version TEXT    NOT NULL,
  content_hash   TEXT    NOT NULL,
  json           TEXT    NOT NULL,
  created_at     INTEGER NOT NULL,
  UNIQUE (project_id, version)
);
CREATE INDEX specs_user_idx ON specs (user_id, created_at);

-- ── 章节（spec 的子单元；渲染/缓存/并行单元）───────────────────────────────
CREATE TABLE chapters (
  id               TEXT    PRIMARY KEY,
  spec_id          TEXT    NOT NULL REFERENCES specs (id) ON DELETE CASCADE,
  project_id       TEXT    NOT NULL,
  idx              INTEGER NOT NULL CHECK (idx >= 0),
  title            TEXT,
  duration_samples INTEGER NOT NULL DEFAULT 0 CHECK (duration_samples >= 0),
  start_frame      INTEGER NOT NULL DEFAULT 0 CHECK (start_frame >= 0),
  duration_frames  INTEGER NOT NULL DEFAULT 0 CHECK (duration_frames >= 0),
  audio_key        TEXT,
  words_json       TEXT,
  created_at       INTEGER NOT NULL,
  UNIQUE (spec_id, idx)
);
CREATE INDEX chapters_project_idx ON chapters (project_id, idx);

-- ── 任务（一类 worker 单元；一条任务一条 trace）────────────────────────────
CREATE TABLE jobs (
  id            TEXT    PRIMARY KEY,
  user_id       TEXT    NOT NULL REFERENCES users (id),
  project_id    TEXT    NOT NULL,
  spec_id       TEXT    REFERENCES specs (id) ON DELETE SET NULL,
  parent_job_id TEXT    REFERENCES jobs (id) ON DELETE SET NULL,
  kind          TEXT    NOT NULL
                        CHECK (kind IN ('ingest', 'tts', 'align', 'render', 'verify', 'export')),
  status        TEXT    NOT NULL DEFAULT 'queued'
                        CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'canceled')),
  attempt       INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  dedupe_key    TEXT,
  error_code    TEXT,
  error_message TEXT,
  input_json    TEXT,
  output_json   TEXT,
  trace_json    TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  started_at    INTEGER,
  finished_at   INTEGER
);
CREATE UNIQUE INDEX jobs_dedupe_uq ON jobs (dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX jobs_user_idx ON jobs (user_id, created_at);
CREATE INDEX jobs_status_idx ON jobs (status, created_at);
CREATE INDEX jobs_project_idx ON jobs (project_id, created_at);

-- ── 计费事件（唯一真相，只能追加；call_id 是幂等键）────────────────────────
-- credits_micro 是「本次移动的积分总量」（有符号）：llm 为负，refund/grant 为正，
-- platform 恒为 0。paid_micro / trial_micro 是其中来自「付费余额 / 试用券」的部分（无符号）。
-- 不透支由 credits.balance_micro 的 CHECK + 原子 UPDATE 保证，这里再保证账目自洽。
CREATE TABLE usage_events (
  id                  TEXT    PRIMARY KEY,
  call_id             TEXT    NOT NULL UNIQUE,
  user_id             TEXT    NOT NULL REFERENCES users (id),
  project_id          TEXT,
  job_id              TEXT    REFERENCES jobs (id) ON DELETE SET NULL,
  node                TEXT    NOT NULL,
  model               TEXT,
  reason              TEXT    NOT NULL
                              CHECK (reason IN ('llm', 'platform', 'refund', 'grant')),
  tokens_in           INTEGER NOT NULL DEFAULT 0 CHECK (tokens_in >= 0),
  tokens_out          INTEGER NOT NULL DEFAULT 0 CHECK (tokens_out >= 0),
  credits_micro       INTEGER NOT NULL
                              CHECK (typeof(credits_micro) = 'integer'),
  paid_micro          INTEGER NOT NULL DEFAULT 0
                              CHECK (typeof(paid_micro) = 'integer' AND paid_micro >= 0),
  trial_micro         INTEGER NOT NULL DEFAULT 0
                              CHECK (typeof(trial_micro) = 'integer' AND trial_micro >= 0),
  balance_after_micro INTEGER NOT NULL
                              CHECK (typeof(balance_after_micro) = 'integer' AND balance_after_micro >= 0),
  trial_after_micro   INTEGER NOT NULL DEFAULT 0
                              CHECK (typeof(trial_after_micro) = 'integer' AND trial_after_micro >= 0),
  platform_cost_micro INTEGER NOT NULL DEFAULT 0
                              CHECK (typeof(platform_cost_micro) = 'integer' AND platform_cost_micro >= 0),
  created_at          INTEGER NOT NULL,
  -- 每个 reason 的形态约束：平台重试永不扣费；扣费的 paid+trial 必须等于扣减额
  CHECK (reason <> 'platform' OR (credits_micro = 0 AND platform_cost_micro > 0)),
  CHECK (reason <> 'llm'      OR (credits_micro <= 0 AND platform_cost_micro = 0)),
  CHECK (reason <> 'refund'   OR (credits_micro > 0 AND platform_cost_micro = 0)),
  CHECK (reason <> 'grant'    OR (credits_micro > 0 AND platform_cost_micro = 0)),
  CHECK (
    credits_micro = CASE reason
      WHEN 'llm'      THEN -(paid_micro + trial_micro)
      WHEN 'platform' THEN 0
      ELSE paid_micro + trial_micro
    END
  )
);
CREATE INDEX usage_events_user_idx ON usage_events (user_id, created_at);
CREATE INDEX usage_events_job_idx ON usage_events (job_id);
CREATE INDEX usage_events_project_idx ON usage_events (project_id, created_at);

-- ── 资源用量（TTS / 对齐 / 渲染；v1 不计费，仅记账供上云折算）──────────────
CREATE TABLE compute_events (
  id          TEXT    PRIMARY KEY,
  user_id     TEXT    NOT NULL REFERENCES users (id),
  project_id  TEXT,
  job_id      TEXT    REFERENCES jobs (id) ON DELETE SET NULL,
  kind        TEXT    NOT NULL CHECK (kind IN ('tts', 'align', 'render')),
  node        TEXT,
  gpu_ms      INTEGER NOT NULL DEFAULT 0 CHECK (typeof(gpu_ms) = 'integer' AND gpu_ms >= 0),
  frames      INTEGER NOT NULL DEFAULT 0 CHECK (typeof(frames) = 'integer' AND frames >= 0),
  duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (typeof(duration_ms) = 'integer' AND duration_ms >= 0),
  meta_json   TEXT,
  created_at  INTEGER NOT NULL,
  CHECK (kind <> 'render' OR frames > 0)
);
CREATE INDEX compute_events_job_idx ON compute_events (job_id);
CREATE INDEX compute_events_user_idx ON compute_events (user_id, created_at);
