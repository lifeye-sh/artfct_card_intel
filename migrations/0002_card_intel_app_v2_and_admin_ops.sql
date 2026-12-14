-- ============================================================================
-- ARTFCT Card Intelligence — App v2 Alignment, Telemetry & Admin Ops (v2.1)
-- Target Engine: PostgreSQL 18 (compatible with 16+)
-- ============================================================================
-- Additive forward-only migration on top of `0001_card_intel_v2_baseline.sql`:
--   1. `catalog.sets` App v2 columns: `cover_type`, `flagship_priority`,
--      `local_image_count`, `priced_card_count`
--   2. `catalog.community_slang_entries`: hot-updatable HK/TW slang dictionary
--   3. `price_engine.card_price_summary` + `refresh_card_price_summary()`:
--      materialized read model for Catalog default `sort=price_desc` & dual prices
--   4. `grading_intel.agency_fee_schedules`: 7-agency HK grading EV fee schedules
--   5. `telemetry` isolated schema (04.4 Data Flywheel, 30-90d TTL separated)
--   6. `admin_ops` isolated schema (`audit_logs`, `manual_overrides`, `import_jobs`)
--
-- Clean rollback (additive layer only):
--   DROP SCHEMA IF EXISTS admin_ops, telemetry CASCADE;
--   DROP TABLE IF EXISTS grading_intel.agency_fee_schedules;
--   DROP FUNCTION IF EXISTS price_engine.refresh_card_price_summary();
--   DROP TABLE IF EXISTS price_engine.card_price_summary;
--   DROP TABLE IF EXISTS catalog.community_slang_entries;
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS telemetry;
CREATE SCHEMA IF NOT EXISTS admin_ops;

-- ----------------------------------------------------------------------------
-- 1. `catalog.sets` App v2 CatalogBrowser extensions
-- ----------------------------------------------------------------------------

ALTER TABLE catalog.sets
    ADD COLUMN IF NOT EXISTS cover_type VARCHAR(16)
        CHECK (cover_type IS NULL OR cover_type IN ('pack', 'card-art')),
    ADD COLUMN IF NOT EXISTS flagship_priority INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS local_image_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS priced_card_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_sets_app_v2_rank
    ON catalog.sets (
        game_code,
        language,
        flagship_priority DESC,
        priced_card_count DESC,
        local_image_count DESC,
        release_date DESC NULLS LAST
    );

-- ----------------------------------------------------------------------------
-- 2. `catalog.community_slang_entries` (Hot-updatable HK/TW slang dictionary)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS catalog.community_slang_entries (
    slang_id            VARCHAR(128) PRIMARY KEY,
    game_code           VARCHAR(16) NOT NULL REFERENCES catalog.games(game_code),
    category            VARCHAR(32) NOT NULL
                        CHECK (category IN ('card_slang', 'hk_tw_synonym', 'character_slang', 'set_slang')),
    canonical_name      TEXT NOT NULL,
    display_hint        TEXT,
    slang_terms         TEXT[] NOT NULL DEFAULT '{}',
    target_queries      TEXT[] NOT NULL DEFAULT '{}',
    target_set_codes    TEXT[] NOT NULL DEFAULT '{}',
    target_card_numbers TEXT[] NOT NULL DEFAULT '{}',
    canonical_ids       TEXT[] NOT NULL DEFAULT '{}',
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    source              VARCHAR(32) NOT NULL DEFAULT 'seed_json',
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_slang_game_active
    ON catalog.community_slang_entries (game_code, is_active, category);
CREATE INDEX IF NOT EXISTS idx_slang_terms_gin
    ON catalog.community_slang_entries USING GIN (slang_terms);
CREATE INDEX IF NOT EXISTS idx_slang_canonical_ids_gin
    ON catalog.community_slang_entries USING GIN (canonical_ids);

-- ----------------------------------------------------------------------------
-- 3. `price_engine.card_price_summary` (Read model for Catalog price sorting)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS price_engine.card_price_summary (
    canonical_id        VARCHAR(64) PRIMARY KEY REFERENCES catalog.cards(canonical_id) ON DELETE CASCADE,
    set_id              VARCHAR(64) NOT NULL REFERENCES catalog.sets(set_id) ON DELETE CASCADE,
    game_code           VARCHAR(16) NOT NULL,
    language            VARCHAR(8) NOT NULL,
    raw_nm_hkd          NUMERIC(14,2),
    psa10_hkd           NUMERIC(14,2),
    psa9_hkd            NUMERIC(14,2),
    primary_graded_label VARCHAR(32),
    primary_graded_hkd  NUMERIC(14,2),
    reference_price_hkd NUMERIC(14,2),
    data_source_mode    VARCHAR(32) NOT NULL DEFAULT 'unavailable'
                        CHECK (data_source_mode IN ('real_owned', 'hybrid', 'catalog_snapshot', 'unavailable')),
    provenance_label    TEXT,
    as_of_date          DATE,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cps_set_price_desc
    ON price_engine.card_price_summary (set_id, reference_price_hkd DESC NULLS LAST, canonical_id);
CREATE INDEX IF NOT EXISTS idx_cps_set_price_asc
    ON price_engine.card_price_summary (set_id, reference_price_hkd ASC NULLS LAST, canonical_id);
CREATE INDEX IF NOT EXISTS idx_cps_game_lang
    ON price_engine.card_price_summary (game_code, language);

CREATE OR REPLACE FUNCTION price_engine.refresh_card_price_summary()
RETURNS TABLE (
    cards_summarized BIGINT,
    sets_updated BIGINT
)
LANGUAGE plpgsql
AS $$
DECLARE
    v_cards BIGINT := 0;
    v_sets  BIGINT := 0;
BEGIN
    WITH fx_latest AS (
        SELECT DISTINCT ON (UPPER(base_currency))
            UPPER(base_currency) AS currency_code,
            rate AS rate_to_hkd
        FROM price_engine.fx_daily_rates
        WHERE UPPER(quote_currency) = 'HKD'
        ORDER BY UPPER(base_currency), rate_date DESC
    ),
    fx_map AS (
        SELECT currency_code, rate_to_hkd FROM fx_latest
        UNION ALL
        SELECT v.currency_code, v.rate_to_hkd
        FROM (VALUES
            ('HKD', 1.000000::NUMERIC),
            ('USD', 7.800000::NUMERIC),
            ('JPY', 0.052000::NUMERIC),
            ('TWD', 0.240000::NUMERIC),
            ('CNY', 1.080000::NUMERIC),
            ('EUR', 8.450000::NUMERIC),
            ('GBP', 9.850000::NUMERIC)
        ) AS v(currency_code, rate_to_hkd)
        WHERE NOT EXISTS (SELECT 1 FROM fx_latest f WHERE f.currency_code = v.currency_code)
    ),
    rollup_latest AS (
        SELECT DISTINCT ON (r.canonical_id, UPPER(r.condition_type), UPPER(COALESCE(r.grading_company, '')), UPPER(COALESCE(r.grade, '')))
            r.canonical_id,
            UPPER(r.condition_type) AS condition_type,
            UPPER(COALESCE(r.grading_company, '')) AS grading_company,
            UPPER(COALESCE(r.grade, '')) AS grade,
            ROUND(r.median_price * COALESCE(fx.rate_to_hkd, 7.800000), 2) AS price_hkd,
            r.price_date AS as_of_date
        FROM price_engine.daily_price_rollups r
        LEFT JOIN fx_map fx ON fx.currency_code = UPPER(r.currency)
        WHERE r.median_price IS NOT NULL AND r.median_price > 0
        ORDER BY
            r.canonical_id,
            UPPER(r.condition_type),
            UPPER(COALESCE(r.grading_company, '')),
            UPPER(COALESCE(r.grade, '')),
            r.price_date DESC,
            r.sales_volume DESC
    ),
    rollup_pivoted AS (
        SELECT
            canonical_id,
            MAX(price_hkd) FILTER (WHERE condition_type = 'RAW') AS raw_nm_hkd,
            MAX(price_hkd) FILTER (WHERE condition_type = 'GRADED' AND grading_company = 'PSA' AND grade IN ('10', 'PSA 10')) AS psa10_hkd,
            MAX(price_hkd) FILTER (WHERE condition_type = 'GRADED' AND grading_company = 'PSA' AND grade IN ('9', 'PSA 9')) AS psa9_hkd,
            MAX(as_of_date) AS as_of_date
        FROM rollup_latest
        GROUP BY canonical_id
    ),
    snap_latest AS (
        SELECT DISTINCT ON (m.canonical_id, UPPER(COALESCE(m.condition_type, 'RAW')), UPPER(COALESCE(m.grader, '')), UPPER(COALESCE(m.grade, '')))
            m.canonical_id,
            UPPER(COALESCE(m.condition_type, 'RAW')) AS condition_type,
            UPPER(COALESCE(m.grader, '')) AS grader,
            UPPER(COALESCE(m.grade, '')) AS grade,
            ROUND(m.amount * COALESCE(fx.rate_to_hkd, 7.800000), 2) AS price_hkd,
            m.as_of_date
        FROM catalog.market_snapshots m
        LEFT JOIN fx_map fx ON fx.currency_code = UPPER(m.currency)
        WHERE m.amount IS NOT NULL AND m.amount > 0
        ORDER BY
            m.canonical_id,
            UPPER(COALESCE(m.condition_type, 'RAW')),
            UPPER(COALESCE(m.grader, '')),
            UPPER(COALESCE(m.grade, '')),
            m.as_of_date DESC NULLS LAST,
            m.snapshot_id DESC
    ),
    snap_pivoted AS (
        SELECT
            canonical_id,
            MAX(price_hkd) FILTER (WHERE condition_type = 'RAW') AS raw_nm_hkd,
            MAX(price_hkd) FILTER (WHERE condition_type = 'GRADED' AND grader = 'PSA' AND grade IN ('10', 'PSA 10')) AS psa10_hkd,
            MAX(price_hkd) FILTER (WHERE condition_type = 'GRADED' AND grader = 'PSA' AND grade IN ('9', 'PSA 9')) AS psa9_hkd,
            MAX(as_of_date) AS as_of_date
        FROM snap_latest
        GROUP BY canonical_id
    ),
    merged AS (
        SELECT
            c.canonical_id,
            c.set_id,
            c.game_code,
            c.language,
            COALESCE(rp.raw_nm_hkd, sp.raw_nm_hkd) AS raw_nm_hkd,
            COALESCE(rp.psa10_hkd, sp.psa10_hkd) AS psa10_hkd,
            COALESCE(rp.psa9_hkd, sp.psa9_hkd) AS psa9_hkd,
            CASE
                WHEN COALESCE(rp.psa10_hkd, sp.psa10_hkd) IS NOT NULL THEN 'PSA 10'
                WHEN COALESCE(rp.psa9_hkd, sp.psa9_hkd) IS NOT NULL THEN 'PSA 9'
                ELSE NULL
            END AS primary_graded_label,
            COALESCE(rp.psa10_hkd, sp.psa10_hkd, rp.psa9_hkd, sp.psa9_hkd) AS primary_graded_hkd,
            COALESCE(rp.psa10_hkd, sp.psa10_hkd, rp.raw_nm_hkd, sp.raw_nm_hkd, rp.psa9_hkd, sp.psa9_hkd) AS reference_price_hkd,
            CASE
                WHEN rp.canonical_id IS NOT NULL AND sp.canonical_id IS NOT NULL THEN 'hybrid'
                WHEN rp.canonical_id IS NOT NULL THEN 'real_owned'
                WHEN sp.canonical_id IS NOT NULL THEN 'catalog_snapshot'
                ELSE 'unavailable'
            END AS data_source_mode,
            CASE
                WHEN rp.canonical_id IS NOT NULL THEN 'ARTFCT Price Engine Rollups'
                WHEN sp.canonical_id IS NOT NULL THEN 'Catalog Market Snapshots'
                ELSE NULL
            END AS provenance_label,
            COALESCE(rp.as_of_date, sp.as_of_date) AS as_of_date
        FROM catalog.cards c
        LEFT JOIN rollup_pivoted rp ON rp.canonical_id = c.canonical_id
        LEFT JOIN snap_pivoted sp ON sp.canonical_id = c.canonical_id
    )
    INSERT INTO price_engine.card_price_summary (
        canonical_id, set_id, game_code, language,
        raw_nm_hkd, psa10_hkd, psa9_hkd,
        primary_graded_label, primary_graded_hkd, reference_price_hkd,
        data_source_mode, provenance_label, as_of_date, updated_at
    )
    SELECT
        canonical_id, set_id, game_code, language,
        raw_nm_hkd, psa10_hkd, psa9_hkd,
        primary_graded_label, primary_graded_hkd, reference_price_hkd,
        data_source_mode, provenance_label, as_of_date, NOW()
    FROM merged
    ON CONFLICT (canonical_id) DO UPDATE SET
        set_id               = EXCLUDED.set_id,
        game_code            = EXCLUDED.game_code,
        language             = EXCLUDED.language,
        raw_nm_hkd           = EXCLUDED.raw_nm_hkd,
        psa10_hkd            = EXCLUDED.psa10_hkd,
        psa9_hkd             = EXCLUDED.psa9_hkd,
        primary_graded_label = EXCLUDED.primary_graded_label,
        primary_graded_hkd   = EXCLUDED.primary_graded_hkd,
        reference_price_hkd  = EXCLUDED.reference_price_hkd,
        data_source_mode     = EXCLUDED.data_source_mode,
        provenance_label     = EXCLUDED.provenance_label,
        as_of_date           = EXCLUDED.as_of_date,
        updated_at           = NOW();

    GET DIAGNOSTICS v_cards = ROW_COUNT;

    WITH set_stats AS (
        SELECT
            c.set_id,
            COUNT(*) FILTER (WHERE c.image_path IS NOT NULL AND c.image_path <> '') AS img_cnt,
            COUNT(*) FILTER (WHERE cps.reference_price_hkd IS NOT NULL AND cps.reference_price_hkd > 0) AS priced_cnt
        FROM catalog.cards c
        LEFT JOIN price_engine.card_price_summary cps ON cps.canonical_id = c.canonical_id
        GROUP BY c.set_id
    )
    UPDATE catalog.sets s
    SET
        local_image_count = COALESCE(st.img_cnt, 0),
        priced_card_count = COALESCE(st.priced_cnt, 0)
    FROM set_stats st
    WHERE s.set_id = st.set_id;

    GET DIAGNOSTICS v_sets = ROW_COUNT;

    RETURN QUERY SELECT v_cards, v_sets;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. `grading_intel.agency_fee_schedules` (7-agency HK grading EV fee matrix)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS grading_intel.agency_fee_schedules (
    grading_company         VARCHAR(16) PRIMARY KEY
                            CHECK (grading_company IN ('PSA', 'BGS', 'CGC', 'TAG', 'ACE', 'ARS', 'GEA')),
    base_fee_hkd            NUMERIC(10,2) NOT NULL CHECK (base_fee_hkd >= 0),
    shipping_insurance_hkd  NUMERIC(10,2) NOT NULL CHECK (shipping_insurance_hkd >= 0),
    declared_value_tiers_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    partner_discount_hkd    NUMERIC(10,2) NOT NULL DEFAULT 0,
    turnaround_label        VARCHAR(64) NOT NULL,
    is_estimated            BOOLEAN NOT NULL DEFAULT FALSE,
    notes                   TEXT,
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 5. `telemetry` Isolated Schema (04.4 Data Flywheel, 30-90d TTL)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS telemetry.search_correction_events (
    event_id            BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    raw_query           TEXT NOT NULL,
    suggested_query     TEXT,
    confidence          VARCHAR(16) NOT NULL DEFAULT 'unknown'
                        CHECK (confidence IN ('high', 'medium', 'low', 'unknown')),
    action              VARCHAR(48) NOT NULL
                        CHECK (action IN ('auto_routed', 'clicked_result_after_suggestion', 'reverted_to_raw', 'manual_retype')),
    corrected_query     TEXT,
    selected_target_id  VARCHAR(128),
    is_zero_result      BOOLEAN NOT NULL DEFAULT FALSE,
    ui_lang             VARCHAR(16),
    promoted_to_slang_id VARCHAR(128) REFERENCES catalog.community_slang_entries(slang_id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_tel_sc_created ON telemetry.search_correction_events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tel_sc_raw_query ON telemetry.search_correction_events (LOWER(raw_query));
CREATE INDEX IF NOT EXISTS idx_tel_sc_zero ON telemetry.search_correction_events (is_zero_result, created_at DESC)
    WHERE is_zero_result = TRUE;

CREATE TABLE IF NOT EXISTS telemetry.telemetry_events (
    event_id        UUID PRIMARY KEY,
    ts_utc          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    session_id      VARCHAR(128),
    actor_role      VARCHAR(16) NOT NULL DEFAULT 'user' CHECK (actor_role IN ('user', 'merchant', 'admin')),
    region_code     VARCHAR(16),
    app_lang        VARCHAR(16),
    event_type      VARCHAR(64) NOT NULL,
    canonical_id    VARCHAR(64),
    payload_json    JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_tel_events_type_ts ON telemetry.telemetry_events (event_type, ts_utc DESC);
CREATE INDEX IF NOT EXISTS idx_tel_events_card_ts ON telemetry.telemetry_events (canonical_id, ts_utc DESC)
    WHERE canonical_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 6. `admin_ops` Isolated Schema (Audit Rollback, Field Locks & Migration Jobs)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS admin_ops.audit_logs (
    log_id              BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    actor               VARCHAR(128) NOT NULL,
    action              VARCHAR(32) NOT NULL
                        CHECK (action IN (
                            'create', 'update', 'delete', 'batch_update',
                            'rollback', 'media_upload', 'import_apply', 'slang_promote'
                        )),
    schema_name         VARCHAR(64) NOT NULL,
    table_name          VARCHAR(64) NOT NULL,
    record_pk           TEXT NOT NULL,
    before_json         JSONB,
    after_json          JSONB,
    changed_fields      TEXT[] NOT NULL DEFAULT '{}',
    note                TEXT,
    reverted_by_log_id  BIGINT REFERENCES admin_ops.audit_logs(log_id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON admin_ops.audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_target ON admin_ops.audit_logs (schema_name, table_name, record_pk, created_at DESC);

CREATE TABLE IF NOT EXISTS admin_ops.manual_overrides (
    schema_name     VARCHAR(64) NOT NULL,
    table_name      VARCHAR(64) NOT NULL,
    record_pk       TEXT NOT NULL,
    field_name      VARCHAR(64) NOT NULL,
    locked_value    JSONB,
    locked_by       VARCHAR(128) NOT NULL,
    locked_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    lock_reason     TEXT,
    PRIMARY KEY (schema_name, table_name, record_pk, field_name)
);

CREATE INDEX IF NOT EXISTS idx_manual_overrides_table
    ON admin_ops.manual_overrides (schema_name, table_name);

CREATE TABLE IF NOT EXISTS admin_ops.import_jobs (
    job_id                  UUID PRIMARY KEY,
    mode                    VARCHAR(32) NOT NULL
                            CHECK (mode IN ('dry-run', 'full', 'incremental-preview', 'incremental-apply')),
    source_type             VARCHAR(16) NOT NULL CHECK (source_type IN ('path', 'upload')),
    source_path             TEXT NOT NULL,
    oss_enabled             BOOLEAN NOT NULL DEFAULT FALSE,
    force_override_locked   BOOLEAN NOT NULL DEFAULT FALSE,
    status                  VARCHAR(24) NOT NULL
                            CHECK (status IN ('pending', 'preflight_ready', 'running', 'succeeded', 'failed')),
    preflight_json          JSONB,
    diff_summary_json       JSONB,
    progress_json           JSONB,
    log_tail                TEXT,
    verification_json       JSONB,
    error_message           TEXT,
    created_by              VARCHAR(128) NOT NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at             TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_import_jobs_created ON admin_ops.import_jobs (created_at DESC);
