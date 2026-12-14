-- ============================================================================
-- ARTFCT Card-Intel Migration 0003: Daily Scheduled Official FX Auto-Sync
-- Strictly isolated inside `admin_ops` schema (zero impact on public.*)
-- ============================================================================

CREATE TABLE IF NOT EXISTS admin_ops.fx_sync_schedules (
    schedule_id          SMALLINT PRIMARY KEY DEFAULT 1 CHECK (schedule_id = 1),
    enabled              BOOLEAN NOT NULL DEFAULT TRUE,
    run_time_hhmm        VARCHAR(5) NOT NULL DEFAULT '09:30'
                         CHECK (run_time_hhmm ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'),
    timezone             VARCHAR(64) NOT NULL DEFAULT 'Asia/Hong_Kong',
    source_provider      VARCHAR(32) NOT NULL DEFAULT 'auto'
                         CHECK (source_provider IN ('auto', 'hkma', 'ecb_frankfurter', 'open_er')),
    currencies           TEXT[] NOT NULL DEFAULT ARRAY['USD','JPY','TWD','CNY','EUR','GBP','HKD'],
    auto_refresh_summary BOOLEAN NOT NULL DEFAULT TRUE,
    last_run_at          TIMESTAMPTZ,
    last_run_local_date  VARCHAR(10),
    last_run_status      VARCHAR(24),
    last_run_source      VARCHAR(64),
    last_run_message     TEXT,
    updated_by           VARCHAR(64) NOT NULL DEFAULT 'system',
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO admin_ops.fx_sync_schedules (
    schedule_id, enabled, run_time_hhmm, timezone, source_provider,
    currencies, auto_refresh_summary, updated_by
)
VALUES (
    1, TRUE, '09:30', 'Asia/Hong_Kong', 'auto',
    ARRAY['USD','JPY','TWD','CNY','EUR','GBP','HKD'], TRUE, 'system_seed'
)
ON CONFLICT (schedule_id) DO NOTHING;
