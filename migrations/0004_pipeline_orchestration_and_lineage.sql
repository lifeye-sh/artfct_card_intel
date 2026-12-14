-- ============================================================================
-- ARTFCT Card-Intel Migration 0004:
--   Pipeline Orchestration, 6-Stage Monitoring, Run Lineage & Alerting
-- Strictly isolated inside `admin_ops` schema + nullable lineage columns on
-- card-intel business tables (zero impact on public.* / auth.*).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Extend admin_ops.audit_logs action CHECK constraint safely
-- ----------------------------------------------------------------------------
DO $$
DECLARE
    c_name TEXT;
BEGIN
    SELECT conname INTO c_name
    FROM pg_constraint
    WHERE conrelid = 'admin_ops.audit_logs'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%action%';
    IF c_name IS NOT NULL THEN
        EXECUTE format('ALTER TABLE admin_ops.audit_logs DROP CONSTRAINT %I', c_name);
    END IF;
    ALTER TABLE admin_ops.audit_logs
        ADD CONSTRAINT audit_logs_action_check
        CHECK (action IN (
            'create', 'update', 'delete', 'batch_update',
            'rollback', 'media_upload', 'import_apply', 'slang_promote',
            'pipeline_load', 'pipeline_rollback', 'pipeline_approve'
        ));
END $$;

-- ----------------------------------------------------------------------------
-- 2. Pipeline Sources & Schedule Definitions
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admin_ops.pipeline_sources (
    source_key            VARCHAR(64) PRIMARY KEY,
    display_name          TEXT NOT NULL,
    description           TEXT,
    domain                VARCHAR(24) NOT NULL
                          CHECK (domain IN ('catalog', 'price', 'grading', 'fx', 'media')),
    execution_mode        VARCHAR(24) NOT NULL
                          CHECK (execution_mode IN ('managed_worker', 'external_push', 'watch_dir')),
    schedule_enabled      BOOLEAN NOT NULL DEFAULT TRUE,
    schedule_type         VARCHAR(16) NOT NULL DEFAULT 'daily_time'
                          CHECK (schedule_type IN ('daily_time', 'interval_min', 'manual_only')),
    run_time_hhmm         VARCHAR(5)
                          CHECK (run_time_hhmm IS NULL OR run_time_hhmm ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'),
    interval_minutes      INTEGER
                          CHECK (interval_minutes IS NULL OR interval_minutes >= 5),
    timezone              VARCHAR(64) NOT NULL DEFAULT 'Asia/Hong_Kong',
    gate_policy           VARCHAR(24) NOT NULL DEFAULT 'auto_with_breaker'
                          CHECK (gate_policy IN ('auto_with_breaker', 'manual_approval')),
    rate_limit_rpm        INTEGER NOT NULL DEFAULT 30 CHECK (rate_limit_rpm > 0),
    concurrency_slot      VARCHAR(32) NOT NULL DEFAULT 'network_api',
    sla_freshness_hours   INTEGER NOT NULL DEFAULT 24 CHECK (sla_freshness_hours > 0),
    breaker_config_json   JSONB NOT NULL DEFAULT '{}'::jsonb,
    source_config_json    JSONB NOT NULL DEFAULT '{}'::jsonb,
    checkpoint_json       JSONB NOT NULL DEFAULT '{}'::jsonb,
    collector_token_hash  TEXT,
    collector_token_hint  VARCHAR(24),
    consecutive_failures  INTEGER NOT NULL DEFAULT 0,
    circuit_state         VARCHAR(24) NOT NULL DEFAULT 'closed'
                          CHECK (circuit_state IN ('closed', 'open_paused', 'degraded')),
    circuit_opened_at     TIMESTAMPTZ,
    circuit_reason        TEXT,
    last_run_id           UUID,
    last_run_status       VARCHAR(24),
    last_run_at           TIMESTAMPTZ,
    last_success_at       TIMESTAMPTZ,
    next_run_at           TIMESTAMPTZ,
    updated_by            VARCHAR(64) NOT NULL DEFAULT 'system',
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 3. Pipeline Runs (Persistent Queue, Leases, Checkpoints, Approval & Rollback)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admin_ops.pipeline_runs (
    run_id                UUID PRIMARY KEY,
    source_key            VARCHAR(64) NOT NULL REFERENCES admin_ops.pipeline_sources(source_key) ON DELETE CASCADE,
    trigger_type          VARCHAR(24) NOT NULL
                          CHECK (trigger_type IN ('scheduled', 'manual', 'external_push', 'watch_dir', 'retry')),
    scheduled_slot        VARCHAR(64),
    triggered_by          VARCHAR(128) NOT NULL DEFAULT 'system',
    parent_run_id         UUID REFERENCES admin_ops.pipeline_runs(run_id),
    priority              SMALLINT NOT NULL DEFAULT 50,
    status                VARCHAR(24) NOT NULL
                          CHECK (status IN (
                              'queued', 'running', 'awaiting_approval', 'approved',
                              'succeeded', 'partial', 'failed', 'cancelled', 'rolled_back'
                          )),
    current_stage         VARCHAR(24) NOT NULL DEFAULT 'collect'
                          CHECK (current_stage IN ('collect', 'stage', 'diff_gate', 'load', 'post_hook', 'qa')),
    cancel_requested      BOOLEAN NOT NULL DEFAULT FALSE,
    force_override_locked BOOLEAN NOT NULL DEFAULT FALSE,
    worker_id             VARCHAR(128),
    lease_expires_at      TIMESTAMPTZ,
    retry_count           INTEGER NOT NULL DEFAULT 0,
    progress_pct          SMALLINT NOT NULL DEFAULT 0 CHECK (progress_pct >= 0 AND progress_pct <= 100),
    params_json           JSONB NOT NULL DEFAULT '{}'::jsonb,
    metrics_json          JSONB NOT NULL DEFAULT '{}'::jsonb,
    checkpoint_json       JSONB NOT NULL DEFAULT '{}'::jsonb,
    diff_summary_json     JSONB,
    qa_report_json        JSONB,
    artifact_path         TEXT,
    artifact_sha256       VARCHAR(64),
    approval_reason       TEXT,
    approved_by           VARCHAR(128),
    approved_at           TIMESTAMPTZ,
    error_message         TEXT,
    rollback_run_id       UUID,
    rolled_back_by        VARCHAR(128),
    rolled_back_at        TIMESTAMPTZ,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at            TIMESTAMPTZ,
    finished_at           TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_pipeline_runs_queue
    ON admin_ops.pipeline_runs (status, priority DESC, created_at ASC)
    WHERE status IN ('queued', 'approved');
CREATE INDEX IF NOT EXISTS idx_pipeline_runs_lease
    ON admin_ops.pipeline_runs (lease_expires_at)
    WHERE status = 'running';
CREATE INDEX IF NOT EXISTS idx_pipeline_runs_source_created
    ON admin_ops.pipeline_runs (source_key, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pipeline_runs_created
    ON admin_ops.pipeline_runs (created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pipeline_runs_scheduled_slot
    ON admin_ops.pipeline_runs (source_key, scheduled_slot)
    WHERE scheduled_slot IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 4. 6-Stage Execution Details & Real-Time Structured Logs
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admin_ops.pipeline_run_stages (
    stage_id              BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    run_id                UUID NOT NULL REFERENCES admin_ops.pipeline_runs(run_id) ON DELETE CASCADE,
    stage_name            VARCHAR(24) NOT NULL
                          CHECK (stage_name IN ('collect', 'stage', 'diff_gate', 'load', 'post_hook', 'qa')),
    status                VARCHAR(24) NOT NULL
                          CHECK (status IN ('pending', 'running', 'succeeded', 'warning', 'awaiting_approval', 'failed', 'skipped')),
    records_in            INTEGER NOT NULL DEFAULT 0,
    records_out           INTEGER NOT NULL DEFAULT 0,
    records_error         INTEGER NOT NULL DEFAULT 0,
    duration_ms           INTEGER,
    summary_json          JSONB NOT NULL DEFAULT '{}'::jsonb,
    started_at            TIMESTAMPTZ,
    finished_at           TIMESTAMPTZ,
    UNIQUE (run_id, stage_name)
);

CREATE INDEX IF NOT EXISTS idx_pipeline_run_stages_run
    ON admin_ops.pipeline_run_stages (run_id, stage_id);

CREATE TABLE IF NOT EXISTS admin_ops.pipeline_run_logs (
    log_id                BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    run_id                UUID NOT NULL REFERENCES admin_ops.pipeline_runs(run_id) ON DELETE CASCADE,
    stage_name            VARCHAR(24) NOT NULL DEFAULT 'collect',
    level                 VARCHAR(8) NOT NULL DEFAULT 'INFO'
                          CHECK (level IN ('INFO', 'WARN', 'ERROR')),
    event_code            VARCHAR(64) NOT NULL DEFAULT 'LOG',
    message               TEXT NOT NULL,
    context_json          JSONB,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pipeline_run_logs_run_id
    ON admin_ops.pipeline_run_logs (run_id, log_id DESC);
CREATE INDEX IF NOT EXISTS idx_pipeline_run_logs_created_ttl
    ON admin_ops.pipeline_run_logs (created_at);

-- ----------------------------------------------------------------------------
-- 5. Batch Data Samples, Lock Conflicts, Outlier Quarantine & Validation Errors
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admin_ops.pipeline_data_items (
    item_id               BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    run_id                UUID NOT NULL REFERENCES admin_ops.pipeline_runs(run_id) ON DELETE CASCADE,
    target_schema         VARCHAR(64) NOT NULL,
    target_table          VARCHAR(64) NOT NULL,
    record_pk             TEXT NOT NULL,
    canonical_id          VARCHAR(64),
    item_type             VARCHAR(32) NOT NULL
                          CHECK (item_type IN (
                              'insert_sample', 'update_diff', 'locked_conflict',
                              'outlier_quarantine', 'validation_error'
                          )),
    before_json           JSONB,
    after_json            JSONB,
    reason                TEXT,
    resolution_status     VARCHAR(24) NOT NULL DEFAULT 'pending'
                          CHECK (resolution_status IN ('pending', 'accepted', 'rejected', 'fixed')),
    resolved_by           VARCHAR(128),
    resolved_at           TIMESTAMPTZ,
    raw_payload_ref       TEXT,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pipeline_data_items_run_type
    ON admin_ops.pipeline_data_items (run_id, item_type, item_id DESC);
CREATE INDEX IF NOT EXISTS idx_pipeline_data_items_card
    ON admin_ops.pipeline_data_items (canonical_id, created_at DESC)
    WHERE canonical_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pipeline_data_items_pending
    ON admin_ops.pipeline_data_items (item_type, resolution_status, created_at DESC)
    WHERE resolution_status = 'pending';

-- ----------------------------------------------------------------------------
-- 6. Standalone Worker Heartbeats & Concurrency Registry
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admin_ops.worker_nodes (
    worker_id             VARCHAR(128) PRIMARY KEY,
    hostname              VARCHAR(128) NOT NULL,
    pid                   INTEGER NOT NULL,
    version               VARCHAR(32) NOT NULL DEFAULT '1.0.0',
    capabilities          TEXT[] NOT NULL DEFAULT ARRAY['fx', 'snkrdunk', 'sqlite_dropin', 'external_bridge'],
    max_concurrency       INTEGER NOT NULL DEFAULT 3,
    active_runs           INTEGER NOT NULL DEFAULT 0,
    status                VARCHAR(24) NOT NULL DEFAULT 'online'
                          CHECK (status IN ('online', 'draining', 'offline')),
    meta_json             JSONB NOT NULL DEFAULT '{}'::jsonb,
    last_heartbeat_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 7. Alert Channels (Generic JSON / Feishu / WeCom / etc.) & Alert Events
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admin_ops.alert_channels (
    channel_id            BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    name                  TEXT NOT NULL,
    channel_type          VARCHAR(24) NOT NULL
                          CHECK (channel_type IN (
                              'custom_webhook', 'feishu', 'wecom',
                              'dingtalk', 'slack', 'telegram', 'discord'
                          )),
    endpoint_url          TEXT NOT NULL,
    signing_secret        TEXT,
    min_severity          VARCHAR(8) NOT NULL DEFAULT 'P1'
                          CHECK (min_severity IN ('P0', 'P1', 'P2')),
    cooldown_minutes      INTEGER NOT NULL DEFAULT 60 CHECK (cooldown_minutes >= 0),
    notify_on_resolve     BOOLEAN NOT NULL DEFAULT TRUE,
    enabled               BOOLEAN NOT NULL DEFAULT TRUE,
    extra_headers_json    JSONB NOT NULL DEFAULT '{}'::jsonb,
    last_test_status      VARCHAR(24),
    last_test_at          TIMESTAMPTZ,
    last_test_message     TEXT,
    updated_by            VARCHAR(64) NOT NULL DEFAULT 'system',
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS admin_ops.alert_events (
    alert_id              BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    dedup_key             VARCHAR(160) NOT NULL,
    severity              VARCHAR(8) NOT NULL CHECK (severity IN ('P0', 'P1', 'P2')),
    source_key            VARCHAR(64),
    run_id                UUID,
    category              VARCHAR(32) NOT NULL
                          CHECK (category IN (
                              'sla_breach', 'http_403_429', 'quota_low',
                              'circuit_breaker', 'qa_failed', 'worker_lost',
                              'approval_waiting', 'run_failed', 'outlier_spike', 'test'
                          )),
    title                 TEXT NOT NULL,
    message               TEXT NOT NULL,
    detail_json           JSONB NOT NULL DEFAULT '{}'::jsonb,
    status                VARCHAR(16) NOT NULL DEFAULT 'firing'
                          CHECK (status IN ('firing', 'acknowledged', 'resolved')),
    webhook_delivery_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    acknowledged_by       VARCHAR(128),
    acknowledged_at       TIMESTAMPTZ,
    fired_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_notified_at      TIMESTAMPTZ,
    resolved_at           TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_alert_events_status_fired
    ON admin_ops.alert_events (status, fired_at DESC);
CREATE INDEX IF NOT EXISTS idx_alert_events_dedup_firing
    ON admin_ops.alert_events (dedup_key, fired_at DESC)
    WHERE status IN ('firing', 'acknowledged');

-- ----------------------------------------------------------------------------
-- 8. Nullable Run-Lineage Columns on Core Business Tables (Zero-Downtime)
-- ----------------------------------------------------------------------------
ALTER TABLE price_engine.owned_external_sales
    ADD COLUMN IF NOT EXISTS ingest_run_id UUID;
CREATE INDEX IF NOT EXISTS idx_pe_oes_ingest_run
    ON price_engine.owned_external_sales (ingest_run_id)
    WHERE ingest_run_id IS NOT NULL;

ALTER TABLE price_engine.owned_external_chart_history
    ADD COLUMN IF NOT EXISTS ingest_run_id UUID;
CREATE INDEX IF NOT EXISTS idx_pe_oech_ingest_run
    ON price_engine.owned_external_chart_history (ingest_run_id)
    WHERE ingest_run_id IS NOT NULL;

ALTER TABLE grading_intel.card_population_snapshots
    ADD COLUMN IF NOT EXISTS ingest_run_id UUID;
CREATE INDEX IF NOT EXISTS idx_gi_cps_ingest_run
    ON grading_intel.card_population_snapshots (ingest_run_id)
    WHERE ingest_run_id IS NOT NULL;

ALTER TABLE catalog.market_snapshots
    ADD COLUMN IF NOT EXISTS ingest_run_id UUID;
CREATE INDEX IF NOT EXISTS idx_cat_ms_ingest_run
    ON catalog.market_snapshots (ingest_run_id)
    WHERE ingest_run_id IS NOT NULL;

ALTER TABLE catalog.sets
    ADD COLUMN IF NOT EXISTS last_ingest_run_id UUID;
ALTER TABLE catalog.cards
    ADD COLUMN IF NOT EXISTS last_ingest_run_id UUID;
ALTER TABLE catalog.card_variants
    ADD COLUMN IF NOT EXISTS last_ingest_run_id UUID;
ALTER TABLE catalog.search_aliases
    ADD COLUMN IF NOT EXISTS last_ingest_run_id UUID;
ALTER TABLE price_engine.fx_daily_rates
    ADD COLUMN IF NOT EXISTS last_ingest_run_id UUID;

-- ----------------------------------------------------------------------------
-- 9. Seed Phase-1 Pipeline Sources (Synced with existing fx_sync_schedules)
-- ----------------------------------------------------------------------------
INSERT INTO admin_ops.pipeline_sources (
    source_key, display_name, description, domain, execution_mode,
    schedule_enabled, schedule_type, run_time_hhmm, interval_minutes, timezone,
    gate_policy, rate_limit_rpm, concurrency_slot, sla_freshness_hours,
    breaker_config_json, source_config_json, updated_by
)
VALUES
(
    'fx_official',
    '官方每日汇率同步 (HKMA / ECB / Open ER)',
    '定时拉取 HKMA、ECB Frankfurter 与 Open ER-API 官方汇率写入 fx_daily_rates，并按需刷新 card_price_summary。',
    'fx',
    'managed_worker',
    COALESCE((SELECT enabled FROM admin_ops.fx_sync_schedules WHERE schedule_id = 1), TRUE),
    'daily_time',
    COALESCE((SELECT run_time_hhmm FROM admin_ops.fx_sync_schedules WHERE schedule_id = 1), '09:30'),
    NULL,
    COALESCE((SELECT timezone FROM admin_ops.fx_sync_schedules WHERE schedule_id = 1), 'Asia/Hong_Kong'),
    'auto_with_breaker',
    10,
    'network_api',
    26,
    jsonb_build_object(
        'max_consecutive_failures', 3,
        'max_rate_swing_pct', 15,
        'log_ttl_days', 30
    ),
    jsonb_build_object(
        'source_provider', COALESCE((SELECT source_provider FROM admin_ops.fx_sync_schedules WHERE schedule_id = 1), 'auto'),
        'auto_refresh_summary', COALESCE((SELECT auto_refresh_summary FROM admin_ops.fx_sync_schedules WHERE schedule_id = 1), TRUE)
    ),
    'system_seed'
),
(
    'price_snkrdunk_daily',
    'SNKRDUNK 日频增量行情采集',
    '基于 external_card_mappings 按刷新层级拉取 SNKRDUNK 最新公开成交与走势，经离群熔断后增量写入 owned_external_sales / chart_history 并刷新汇总；遇 403/429 严格合规退避。',
    'price',
    'managed_worker',
    TRUE,
    'daily_time',
    '03:30',
    NULL,
    'Asia/Hong_Kong',
    'auto_with_breaker',
    20,
    'network_api',
    24,
    jsonb_build_object(
        'volume_drop_pct', 40,
        'price_spike_pct', 200,
        'price_crash_pct', 60,
        'min_samples_for_swing', 3,
        'max_http_403_429', 3,
        'max_consecutive_failures', 3,
        'payload_ttl_days', 14
    ),
    jsonb_build_object(
        'tiers', jsonb_build_array('hot', 'standard'),
        'batch_limit', 120,
        'request_delay_ms', 1200,
        'timeout_sec', 15,
        'auto_refresh_summary', TRUE
    ),
    'system_seed'
),
(
    'sqlite_handoff_dropin',
    'SQLite 增量包监听与迁入 (Drop-in / 手动)',
    '监听投递目录（.ready 校验清单）或接收控台手动提交的 SQLite 三库目录/ZIP 增量包，经 Staging 与人工覆盖锁 Diff 审核后迁入 PG18 并执行 10 项 QA 验收。',
    'catalog',
    'watch_dir',
    TRUE,
    'interval_min',
    NULL,
    15,
    'Asia/Hong_Kong',
    'manual_approval',
    60,
    'sqlite_heavy_load',
    168,
    jsonb_build_object(
        'volume_drop_pct', 40,
        'max_locked_conflicts_auto', 0,
        'payload_ttl_days', 30
    ),
    jsonb_build_object(
        'watch_subdir', 'sqlite_handoff_dropin',
        'require_qa_pass', TRUE
    ),
    'system_seed'
),
(
    'external_collector_push',
    '外部重型采集器上报网关 (Hybrid Bridge)',
    '接收独立机器/离线脚本（全量目录、kado.hk 离线 HTML、TAG Playwright 等）的注册、心跳、指标与增量产物推送，自动衔接 6 阶段监控、审批与血缘入库。',
    'catalog',
    'external_push',
    FALSE,
    'manual_only',
    NULL,
    NULL,
    'Asia/Hong_Kong',
    'manual_approval',
    60,
    'sqlite_heavy_load',
    168,
    jsonb_build_object(
        'volume_drop_pct', 40,
        'heartbeat_timeout_sec', 180,
        'payload_ttl_days', 14
    ),
    jsonb_build_object(
        'accepts_artifacts', jsonb_build_array('jsonl', 'json', 'zip', 'sqlite')
    ),
    'system_seed'
)
ON CONFLICT (source_key) DO NOTHING;

-- Sync existing fx_sync_schedules last_run metadata if already executed
UPDATE admin_ops.pipeline_sources ps
SET
    last_run_at     = f.last_run_at,
    last_run_status = CASE WHEN f.last_run_status = 'success' THEN 'succeeded' ELSE f.last_run_status END,
    last_success_at = CASE WHEN f.last_run_status = 'success' THEN f.last_run_at ELSE ps.last_success_at END
FROM admin_ops.fx_sync_schedules f
WHERE ps.source_key = 'fx_official'
  AND f.schedule_id = 1
  AND f.last_run_at IS NOT NULL
  AND ps.last_run_at IS NULL;
