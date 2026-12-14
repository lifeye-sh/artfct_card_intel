-- ============================================================================
-- ARTFCT Card Intelligence & Market Core — Frozen PostgreSQL 18 Schema (v2.0)
-- (Fully compatible with PostgreSQL 16+ / 18)
-- ============================================================================
-- Source baseline:
--   - handoff_2026-12-07_data_v2/01_catalog/schema.sql (v1.3.0, 9 tables)
--   - handoff_2026-12-07_data_v2/02_price_engine/price_schema.sql (4-layer, 8 tables)
--   - handoff_2026-12-07_data_v2/03_grading_intel/grading_intel_schema.sql (v2.1, 5 tables)
--   + 5 Catalog-Fit Patches (release_group, cover/symbol image paths, card_type,
--     taxonomy tables, fx_daily_rates, optional POP grades_json)
--   + Operational schema (`ocr_ops`) for OCR telemetry and ingestion audit logs.
--
-- Isolation guarantee:
--   - Strictly scoped to `catalog`, `price_engine`, `grading_intel`, `ocr_ops`.
--   - Zero mutations to `public.*` or `auth.*`.
--   - Clean rollback:
--       DROP SCHEMA IF EXISTS ocr_ops, grading_intel, price_engine, catalog CASCADE;
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE SCHEMA IF NOT EXISTS catalog;
CREATE SCHEMA IF NOT EXISTS price_engine;
CREATE SCHEMA IF NOT EXISTS grading_intel;
CREATE SCHEMA IF NOT EXISTS ocr_ops;

-- ============================================================================
-- SCHEMA 1: catalog (Static Card Master v1.3.0 + Catalog-Fit Patches)
-- ============================================================================

CREATE TABLE IF NOT EXISTS catalog.games (
    game_code       VARCHAR(16) PRIMARY KEY,
    game_name       VARCHAR(128) NOT NULL,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS catalog.rarities (
    rarity_id       VARCHAR(64) PRIMARY KEY,
    game_code       VARCHAR(16) NOT NULL REFERENCES catalog.games(game_code),
    rarity_code     VARCHAR(32) NOT NULL,
    rarity_name_tc  TEXT,
    rarity_name_en  TEXT,
    display_order   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS catalog.sets (
    set_id                  VARCHAR(64) PRIMARY KEY,
    game_code               VARCHAR(16) NOT NULL REFERENCES catalog.games(game_code),
    language                VARCHAR(8) NOT NULL CHECK (language IN ('JP', 'EN', 'SC', 'TC')),
    language_priority_rank  SMALLINT NOT NULL CHECK (language_priority_rank IN (1, 2, 3)),
    set_code                VARCHAR(64) NOT NULL,
    series_era              VARCHAR(128),
    set_name_primary        TEXT,
    set_name_jp             TEXT,
    set_name_en             TEXT,
    set_name_sc             TEXT,
    set_name_tc             TEXT,
    release_date            DATE,
    release_year            INTEGER,
    printed_total           INTEGER,
    max_card_number         INTEGER,
    card_count              INTEGER NOT NULL DEFAULT 0,
    -- Patch 1: Catalog classification & OSS set artwork paths
    release_group           VARCHAR(32)
                            CHECK (release_group IS NULL OR release_group IN ('expansion', 'deck', 'promo', 'special')),
    cover_image_path        TEXT,
    symbol_image_path       TEXT,
    updated_at              TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS catalog.cards (
    canonical_id            VARCHAR(64) PRIMARY KEY,
    game_code               VARCHAR(16) NOT NULL REFERENCES catalog.games(game_code),
    set_id                  VARCHAR(64) NOT NULL REFERENCES catalog.sets(set_id),
    language                VARCHAR(8) NOT NULL CHECK (language IN ('JP', 'EN', 'SC', 'TC')),
    language_priority_rank  SMALLINT NOT NULL CHECK (language_priority_rank IN (1, 2, 3)),
    set_code                VARCHAR(64),
    name_jp                 TEXT,
    name_en                 TEXT,
    name_sc                 TEXT,
    name_tc                 TEXT,
    card_number             VARCHAR(64),
    sort_number             INTEGER,
    rarity                  VARCHAR(32),
    -- Patch 2: Card type for Catalog filter panel (e.g. Pokemon/Trainer/Energy, Leader/Character/Event/Stage)
    card_type               VARCHAR(32),
    illustrator             TEXT,
    image_path              TEXT,
    concept_id              VARCHAR(64),
    catalog_origin          VARCHAR(32) NOT NULL DEFAULT 'OFFICIAL_CATALOG'
                            CHECK (catalog_origin IN ('OFFICIAL_CATALOG', 'SELLER_CUSTOM')),
    updated_at              TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS catalog.card_variants (
    variant_canonical_id    VARCHAR(64) PRIMARY KEY,
    base_canonical_id       VARCHAR(64) NOT NULL REFERENCES catalog.cards(canonical_id) ON DELETE CASCADE,
    variant_label           VARCHAR(128),
    variant_name            TEXT,
    finish                  VARCHAR(64),
    print_edition           VARCHAR(64),
    image_path              TEXT,
    updated_at              TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS catalog.search_aliases (
    alias_id                VARCHAR(64) PRIMARY KEY,
    game_code               VARCHAR(16) NOT NULL REFERENCES catalog.games(game_code),
    target_type             VARCHAR(32) NOT NULL CHECK (target_type IN ('CARD', 'SPECIES_HK_LEGACY', 'TRAINER_ALIAS')),
    canonical_id            VARCHAR(64) REFERENCES catalog.cards(canonical_id) ON DELETE CASCADE,
    national_dex            INTEGER,
    alias_text              TEXT NOT NULL,
    alias_norm              TEXT NOT NULL,
    alias_type              VARCHAR(32) NOT NULL,
    language                VARCHAR(8)
);

-- Cold-card reference snapshot fallback (249,593 rows from 01_catalog)
CREATE TABLE IF NOT EXISTS catalog.market_snapshots (
    snapshot_id             VARCHAR(64) PRIMARY KEY,
    canonical_id            VARCHAR(64) NOT NULL,
    base_canonical_id       VARCHAR(64) NOT NULL REFERENCES catalog.cards(canonical_id) ON DELETE CASCADE,
    variant_canonical_id    VARCHAR(64) REFERENCES catalog.card_variants(variant_canonical_id) ON DELETE CASCADE,
    is_variant              BOOLEAN NOT NULL DEFAULT FALSE,
    condition_type          VARCHAR(16) NOT NULL CHECK (condition_type IN ('RAW', 'GRADED')),
    grader                  VARCHAR(16) CHECK (grader IS NULL OR grader IN ('PSA', 'BGS', 'CGC', 'TAG', 'ACE', 'ARS', 'GEA')),
    grade                   VARCHAR(32),
    price_type              VARCHAR(64) NOT NULL,
    amount                  NUMERIC(14, 4) NOT NULL CHECK (amount > 0),
    currency                VARCHAR(8) NOT NULL,
    market_region           VARCHAR(16) CHECK (market_region IS NULL OR market_region IN ('EAST', 'WEST', 'GLOBAL')),
    market_channel          VARCHAR(32) NOT NULL,
    as_of_date              DATE NOT NULL,
    captured_at             TIMESTAMPTZ NOT NULL
);

-- Preserved v1.3.0 table for backwards compatibility (runtime sales live in price_engine.*)
CREATE TABLE IF NOT EXISTS catalog.sold_transactions (
    transaction_id          VARCHAR(64) PRIMARY KEY,
    canonical_id            VARCHAR(64) NOT NULL REFERENCES catalog.cards(canonical_id) ON DELETE CASCADE,
    variant_canonical_id    VARCHAR(64) REFERENCES catalog.card_variants(variant_canonical_id) ON DELETE CASCADE,
    grader                  VARCHAR(16) CHECK (grader IS NULL OR grader IN ('PSA', 'BGS', 'CGC', 'TAG', 'ACE', 'ARS', 'GEA')),
    grade                   VARCHAR(32),
    sold_price              NUMERIC(14, 4) NOT NULL CHECK (sold_price > 0),
    currency                VARCHAR(8) NOT NULL,
    sold_at                 TIMESTAMPTZ NOT NULL,
    market_channel          VARCHAR(32) NOT NULL,
    is_verified             BOOLEAN NOT NULL DEFAULT FALSE,
    region_code             VARCHAR(8) CHECK (region_code IS NULL OR region_code IN ('HK', 'SG', 'MY', 'TH', 'TW', 'JP', 'KR', 'CN', 'US', 'EU', 'GLOBAL')),
    is_outlier              BOOLEAN NOT NULL DEFAULT FALSE,
    verification_tier       VARCHAR(32) NOT NULL DEFAULT 'unverified'
                            CHECK (verification_tier IN ('platform_verified', 'partner_verified', 'unverified'))
);

-- Preserved v1.3.0 table (primary POP source of truth is grading_intel.card_population_snapshots)
CREATE TABLE IF NOT EXISTS catalog.grading_population (
    pop_record_id           VARCHAR(64) PRIMARY KEY,
    canonical_id            VARCHAR(64) NOT NULL REFERENCES catalog.cards(canonical_id) ON DELETE CASCADE,
    grader                  VARCHAR(16) NOT NULL CHECK (grader IN ('PSA', 'BGS', 'CGC', 'TAG', 'ACE', 'ARS', 'GEA')),
    total_pop               INTEGER,
    gem_rate                NUMERIC(8, 4),
    pop_as_of               TEXT,
    grades_json             JSONB NOT NULL,
    updated_at              TIMESTAMPTZ NOT NULL
);

-- Patch 3: Canonical taxonomy tables seeded from release_manifest.json + optional editorial notes
CREATE TABLE IF NOT EXISTS catalog.taxonomy_series_eras (
    game_code               VARCHAR(16) NOT NULL REFERENCES catalog.games(game_code),
    era_key                 VARCHAR(128) NOT NULL,
    display_en              TEXT NOT NULL,
    display_tc              TEXT NOT NULL,
    display_order           INTEGER NOT NULL,
    PRIMARY KEY (game_code, era_key)
);

CREATE TABLE IF NOT EXISTS catalog.taxonomy_variant_labels (
    label_en                VARCHAR(128) PRIMARY KEY,
    label_tc                TEXT NOT NULL,
    display_order           INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS catalog.card_editorial_notes (
    canonical_id            VARCHAR(64) PRIMARY KEY REFERENCES catalog.cards(canonical_id) ON DELETE CASCADE,
    note_tc                 TEXT,
    note_en                 TEXT,
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Catalog indexes (funnel + pg_trgm fuzzy alias/name search)
CREATE INDEX IF NOT EXISTS idx_cat_rarities_game ON catalog.rarities (game_code, display_order);
CREATE INDEX IF NOT EXISTS idx_cat_sets_lang_release ON catalog.sets (game_code, language, release_date DESC);
CREATE INDEX IF NOT EXISTS idx_cat_sets_era_group ON catalog.sets (game_code, language, series_era, release_group);
CREATE INDEX IF NOT EXISTS idx_cat_sets_code ON catalog.sets (game_code, language, set_code);
CREATE INDEX IF NOT EXISTS idx_cat_cards_set_sort ON catalog.cards (set_id, sort_number, card_number);
CREATE INDEX IF NOT EXISTS idx_cat_cards_lang_set_num ON catalog.cards (game_code, language, set_code, card_number);
CREATE INDEX IF NOT EXISTS idx_cat_cards_concept ON catalog.cards (concept_id) WHERE concept_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cat_cards_type ON catalog.cards (set_id, card_type) WHERE card_type IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cat_cards_name_en_trgm ON catalog.cards USING GIN (LOWER(name_en) gin_trgm_ops) WHERE name_en IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cat_cards_name_jp_trgm ON catalog.cards USING GIN (LOWER(name_jp) gin_trgm_ops) WHERE name_jp IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cat_cards_name_tc_trgm ON catalog.cards USING GIN (LOWER(name_tc) gin_trgm_ops) WHERE name_tc IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cat_variants_base ON catalog.card_variants (base_canonical_id);
CREATE INDEX IF NOT EXISTS idx_cat_aliases_norm ON catalog.search_aliases (game_code, alias_norm);
CREATE INDEX IF NOT EXISTS idx_cat_aliases_norm_trgm ON catalog.search_aliases USING GIN (LOWER(alias_norm) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_cat_aliases_card ON catalog.search_aliases (canonical_id) WHERE canonical_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cat_market_card ON catalog.market_snapshots (base_canonical_id, condition_type, grader, grade);
CREATE INDEX IF NOT EXISTS idx_cat_market_asof ON catalog.market_snapshots (base_canonical_id, as_of_date DESC);
CREATE INDEX IF NOT EXISTS idx_cat_market_cid ON catalog.market_snapshots (canonical_id);
CREATE INDEX IF NOT EXISTS idx_cat_sold_tx_card ON catalog.sold_transactions (canonical_id, sold_at DESC);
CREATE INDEX IF NOT EXISTS idx_cat_sold_tx_variant ON catalog.sold_transactions (variant_canonical_id, sold_at DESC) WHERE variant_canonical_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cat_sold_tx_region ON catalog.sold_transactions (region_code, sold_at DESC);
CREATE INDEX IF NOT EXISTS idx_cat_sold_tx_public_index ON catalog.sold_transactions (canonical_id, region_code, sold_at DESC) WHERE is_outlier = FALSE;
CREATE INDEX IF NOT EXISTS idx_cat_sold_tx_tier ON catalog.sold_transactions (verification_tier, sold_at DESC);
CREATE INDEX IF NOT EXISTS idx_cat_pop_card ON catalog.grading_population (canonical_id, grader);


-- ============================================================================
-- SCHEMA 2: price_engine (4-Layer Multi-Year Price & Regional Index Engine)
-- ============================================================================

-- Layer 2: External platform mapping & tiered refresh scheduling
CREATE TABLE IF NOT EXISTS price_engine.external_card_mappings (
    mapping_id              BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    canonical_id            VARCHAR(64) NOT NULL REFERENCES catalog.cards(canonical_id) ON DELETE CASCADE,
    variant_id              VARCHAR(64),
    source_platform         VARCHAR(64) NOT NULL,
    external_item_id        TEXT,
    external_query_rule     TEXT,
    language_code           VARCHAR(8) NOT NULL
                            CHECK (language_code IN ('JP', 'EN', 'SC', 'TC', 'KR', 'OTHER')),
    condition_scope         VARCHAR(16) NOT NULL DEFAULT 'ALL'
                            CHECK (condition_scope IN ('ALL', 'RAW', 'GRADED')),
    grading_company         VARCHAR(16)
                            CHECK (grading_company IS NULL OR grading_company IN ('PSA', 'BGS', 'CGC', 'TAG', 'ACE', 'ARS', 'GEA')),
    grade                   VARCHAR(32),
    match_confidence        NUMERIC(5, 4) NOT NULL DEFAULT 0.0
                            CHECK (match_confidence >= 0.0 AND match_confidence <= 1.0),
    review_status           VARCHAR(32) NOT NULL DEFAULT 'pending_review'
                            CHECK (review_status IN ('pending', 'pending_review', 'auto_verified', 'human_verified', 'rejected')),
    refresh_tier            VARCHAR(16) NOT NULL DEFAULT 'standard'
                            CHECK (refresh_tier IN ('hot', 'standard', 'cold', 'archived')),
    last_synced_at          TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pe_ecm_canonical_variant ON price_engine.external_card_mappings (canonical_id, variant_id);
CREATE INDEX IF NOT EXISTS idx_pe_ecm_platform_item ON price_engine.external_card_mappings (source_platform, external_item_id);
CREATE INDEX IF NOT EXISTS idx_pe_ecm_refresh_schedule ON price_engine.external_card_mappings (refresh_tier, review_status, last_synced_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pe_ecm_card_platform_scope
    ON price_engine.external_card_mappings (
        canonical_id,
        COALESCE(variant_id, ''),
        source_platform,
        condition_scope,
        COALESCE(grading_company, ''),
        COALESCE(grade, '')
    );

-- Layer 3C Registry: HK & SEA partner card shops, cubicle shops, and distributors
CREATE TABLE IF NOT EXISTS price_engine.partner_stores (
    store_id                VARCHAR(64) PRIMARY KEY,
    store_name              TEXT NOT NULL,
    store_type              VARCHAR(32) NOT NULL
                            CHECK (store_type IN ('card_shop', 'cubicle_shop', 'distributor', 'other')),
    region_code             VARCHAR(16) NOT NULL
                            CHECK (region_code IN ('HK', 'MY', 'TH', 'ID', 'VN', 'TW', 'OTHER')),
    district                TEXT,
    ingestion_method        VARCHAR(32) NOT NULL
                            CHECK (ingestion_method IN ('quick_log', 'csv_upload', 'pos_api', 'o2o_merchant')),
    trust_weight            NUMERIC(6, 3) NOT NULL DEFAULT 1.0 CHECK (trust_weight > 0.0),
    status                  VARCHAR(16) NOT NULL DEFAULT 'active'
                            CHECK (status IN ('active', 'paused', 'revoked')),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pe_partner_stores_region_status ON price_engine.partner_stores (region_code, status);

-- Layer 3A (Licensed Zone — cleanly purgeable by source_provider)
CREATE TABLE IF NOT EXISTS price_engine.licensed_history_cache (
    history_id              BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    canonical_id            VARCHAR(64) NOT NULL REFERENCES catalog.cards(canonical_id) ON DELETE CASCADE,
    variant_id              VARCHAR(64),
    source_provider         VARCHAR(64) NOT NULL,
    price_date              DATE NOT NULL,
    condition_type          VARCHAR(16) NOT NULL CHECK (condition_type IN ('RAW', 'GRADED')),
    grading_company         VARCHAR(16)
                            CHECK (grading_company IS NULL OR grading_company IN ('PSA', 'BGS', 'CGC', 'TAG', 'ACE', 'ARS', 'GEA')),
    grade                   VARCHAR(32),
    currency                VARCHAR(8) NOT NULL,
    price_value             NUMERIC(14, 4) NOT NULL CHECK (price_value > 0),
    raw_snapshot_ref        TEXT,
    ingested_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pe_lhc_provider ON price_engine.licensed_history_cache (source_provider);
CREATE INDEX IF NOT EXISTS idx_pe_lhc_card_date ON price_engine.licensed_history_cache (canonical_id, variant_id, price_date);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pe_lhc_provider_card_date
    ON price_engine.licensed_history_cache (
        source_provider,
        canonical_id,
        COALESCE(variant_id, ''),
        price_date,
        condition_type,
        COALESCE(grading_company, ''),
        COALESCE(grade, ''),
        currency
    );

-- Layer 3B (Owned External Zone — single-transaction external sales)
CREATE TABLE IF NOT EXISTS price_engine.owned_external_sales (
    sale_id                 BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    canonical_id            VARCHAR(64) NOT NULL REFERENCES catalog.cards(canonical_id) ON DELETE CASCADE,
    variant_id              VARCHAR(64),
    source_platform         VARCHAR(64) NOT NULL,
    source_tx_id            TEXT NOT NULL,
    sold_at                 TIMESTAMPTZ NOT NULL,
    price_original          NUMERIC(14, 4) NOT NULL CHECK (price_original > 0),
    currency                VARCHAR(8) NOT NULL,
    fx_rate_to_usd          NUMERIC(14, 6) NOT NULL CHECK (fx_rate_to_usd > 0),
    price_usd               NUMERIC(14, 4) NOT NULL CHECK (price_usd > 0),
    condition_type          VARCHAR(16) NOT NULL CHECK (condition_type IN ('RAW', 'GRADED')),
    raw_condition           VARCHAR(32),
    grading_company         VARCHAR(16)
                            CHECK (grading_company IS NULL OR grading_company IN ('PSA', 'BGS', 'CGC', 'TAG', 'ACE', 'ARS', 'GEA')),
    grade                   VARCHAR(32),
    region_code             VARCHAR(16) NOT NULL
                            CHECK (region_code IN ('HK', 'MY', 'TH', 'ID', 'VN', 'TW', 'JP', 'US', 'GLOBAL')),
    is_outlier              BOOLEAN NOT NULL DEFAULT FALSE,
    raw_snapshot_ref        TEXT,
    ingested_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (source_platform, source_tx_id)
);

CREATE INDEX IF NOT EXISTS idx_pe_oes_card_sold_at ON price_engine.owned_external_sales (canonical_id, variant_id, sold_at DESC);
CREATE INDEX IF NOT EXISTS idx_pe_oes_region_date ON price_engine.owned_external_sales (region_code, sold_at DESC);
CREATE INDEX IF NOT EXISTS idx_pe_oes_clean ON price_engine.owned_external_sales (canonical_id, condition_type, grading_company, grade, sold_at DESC) WHERE is_outlier = FALSE;

-- Layer 3B (Owned External Chart Zone — multi-year daily chart points)
CREATE TABLE IF NOT EXISTS price_engine.owned_external_chart_history (
    chart_id                BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    canonical_id            VARCHAR(64) NOT NULL REFERENCES catalog.cards(canonical_id) ON DELETE CASCADE,
    variant_id              VARCHAR(64),
    source_platform         VARCHAR(64) NOT NULL,
    condition_type          VARCHAR(16) NOT NULL CHECK (condition_type IN ('RAW', 'GRADED')),
    grading_company         VARCHAR(16)
                            CHECK (grading_company IS NULL OR grading_company IN ('PSA', 'BGS', 'CGC', 'TAG', 'ACE', 'ARS', 'GEA')),
    grade                   VARCHAR(32),
    price_date              DATE NOT NULL,
    price_jpy               NUMERIC(14, 4) NOT NULL CHECK (price_jpy > 0),
    price_usd               NUMERIC(14, 4) NOT NULL CHECK (price_usd > 0),
    raw_snapshot_ref        TEXT,
    fetched_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pe_oech_card_platform_cond_date
    ON price_engine.owned_external_chart_history (
        canonical_id,
        COALESCE(variant_id, ''),
        source_platform,
        condition_type,
        COALESCE(grading_company, ''),
        COALESCE(grade, ''),
        price_date
    );
CREATE INDEX IF NOT EXISTS idx_pe_oech_card_date ON price_engine.owned_external_chart_history (canonical_id, variant_id, price_date DESC);
CREATE INDEX IF NOT EXISTS idx_pe_oech_platform_date ON price_engine.owned_external_chart_history (source_platform, price_date DESC);

-- Layer 3C (Partner Moat Zone — HK & SEA physical shop transactions)
CREATE TABLE IF NOT EXISTS price_engine.partner_store_sales (
    partner_sale_id         BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    canonical_id            VARCHAR(64) NOT NULL REFERENCES catalog.cards(canonical_id) ON DELETE CASCADE,
    variant_id              VARCHAR(64),
    partner_store_id        VARCHAR(64) NOT NULL REFERENCES price_engine.partner_stores(store_id) ON DELETE RESTRICT,
    store_tx_ref            TEXT NOT NULL,
    channel                 VARCHAR(32) NOT NULL
                            CHECK (channel IN ('quick_log', 'csv_upload', 'pos_api', 'o2o_merchant')),
    sold_at                 TIMESTAMPTZ NOT NULL,
    price_original          NUMERIC(14, 4) NOT NULL CHECK (price_original > 0),
    currency                VARCHAR(8) NOT NULL,
    fx_rate_to_usd          NUMERIC(14, 6) NOT NULL CHECK (fx_rate_to_usd > 0),
    price_usd               NUMERIC(14, 4) NOT NULL CHECK (price_usd > 0),
    condition_type          VARCHAR(16) NOT NULL CHECK (condition_type IN ('RAW', 'GRADED')),
    raw_condition           VARCHAR(32),
    grading_company         VARCHAR(16)
                            CHECK (grading_company IS NULL OR grading_company IN ('PSA', 'BGS', 'CGC', 'TAG', 'ACE', 'ARS', 'GEA')),
    grade                   VARCHAR(32),
    region_code             VARCHAR(16) NOT NULL
                            CHECK (region_code IN ('HK', 'MY', 'TH', 'ID', 'VN', 'TW', 'OTHER')),
    is_outlier              BOOLEAN NOT NULL DEFAULT FALSE,
    verification_tier       VARCHAR(32) NOT NULL DEFAULT 'partner_verified'
                            CHECK (verification_tier IN ('partner_verified', 'unverified', 'disputed')),
    raw_snapshot_ref        TEXT,
    ingested_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (partner_store_id, store_tx_ref)
);

CREATE INDEX IF NOT EXISTS idx_pe_pss_card_sold_at ON price_engine.partner_store_sales (canonical_id, variant_id, sold_at DESC);
CREATE INDEX IF NOT EXISTS idx_pe_pss_store_sold_at ON price_engine.partner_store_sales (partner_store_id, sold_at DESC);
CREATE INDEX IF NOT EXISTS idx_pe_pss_region_date ON price_engine.partner_store_sales (region_code, sold_at DESC);

-- Layer 3D (ARTFCT Core Platform Zone — verified in-app completed transactions)
CREATE TABLE IF NOT EXISTS price_engine.owned_artfct_sales (
    artfct_sale_id          BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    canonical_id            VARCHAR(64) NOT NULL REFERENCES catalog.cards(canonical_id) ON DELETE CASCADE,
    variant_id              VARCHAR(64),
    order_id                VARCHAR(64) NOT NULL UNIQUE,
    sold_at                 TIMESTAMPTZ NOT NULL,
    price_original          NUMERIC(14, 4) NOT NULL CHECK (price_original > 0),
    currency                VARCHAR(8) NOT NULL,
    fx_rate_to_usd          NUMERIC(14, 6) NOT NULL CHECK (fx_rate_to_usd > 0),
    price_usd               NUMERIC(14, 4) NOT NULL CHECK (price_usd > 0),
    condition_type          VARCHAR(16) NOT NULL CHECK (condition_type IN ('RAW', 'GRADED')),
    raw_condition           VARCHAR(32),
    grading_company         VARCHAR(16)
                            CHECK (grading_company IS NULL OR grading_company IN ('PSA', 'BGS', 'CGC', 'TAG', 'ACE', 'ARS', 'GEA')),
    grade                   VARCHAR(32),
    region_code             VARCHAR(16) NOT NULL
                            CHECK (region_code IN ('HK', 'MY', 'TH', 'ID', 'VN', 'TW', 'JP', 'US', 'GLOBAL', 'OTHER')),
    is_outlier              BOOLEAN NOT NULL DEFAULT FALSE,
    verification_tier       VARCHAR(32) NOT NULL DEFAULT 'platform_verified'
                            CHECK (verification_tier IN ('platform_verified', 'partner_verified', 'unverified')),
    raw_snapshot_ref        TEXT,
    ingested_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pe_oas_card_sold_at ON price_engine.owned_artfct_sales (canonical_id, variant_id, sold_at DESC);
CREATE INDEX IF NOT EXISTS idx_pe_oas_region_date ON price_engine.owned_artfct_sales (region_code, sold_at DESC);

-- Layer 4 (Presentation & Regional Index Layer — 6-track daily rollups)
CREATE TABLE IF NOT EXISTS price_engine.daily_price_rollups (
    rollup_id                   BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    canonical_id                VARCHAR(64) NOT NULL REFERENCES catalog.cards(canonical_id) ON DELETE CASCADE,
    variant_id                  VARCHAR(64),
    price_date                  DATE NOT NULL,
    source_type                 VARCHAR(32) NOT NULL
                                CHECK (source_type IN (
                                    'vendor_history',
                                    'external_chart',
                                    'external_live',
                                    'partner_store_index',
                                    'artfct_platform',
                                    'blended_index'
                                )),
    region_code                 VARCHAR(16) NOT NULL,
    condition_type              VARCHAR(16) NOT NULL CHECK (condition_type IN ('RAW', 'GRADED')),
    grading_company             VARCHAR(16),
    grade                       VARCHAR(32),
    currency                    VARCHAR(8) NOT NULL,
    median_price                NUMERIC(14, 4) NOT NULL CHECK (median_price > 0),
    avg_price                   NUMERIC(14, 4) NOT NULL CHECK (avg_price > 0),
    low_price                   NUMERIC(14, 4) NOT NULL CHECK (low_price > 0),
    high_price                  NUMERIC(14, 4) NOT NULL CHECK (high_price > 0),
    sales_volume                INTEGER NOT NULL CHECK (sales_volume > 0),
    contributing_stores_count   INTEGER NOT NULL DEFAULT 0 CHECK (contributing_stores_count >= 0),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pe_dpr_key
    ON price_engine.daily_price_rollups (
        canonical_id,
        COALESCE(variant_id, ''),
        price_date,
        source_type,
        region_code,
        condition_type,
        COALESCE(grading_company, ''),
        COALESCE(grade, ''),
        currency
    );
CREATE INDEX IF NOT EXISTS idx_pe_dpr_card_date ON price_engine.daily_price_rollups (canonical_id, variant_id, price_date DESC);
CREATE INDEX IF NOT EXISTS idx_pe_dpr_card_scope ON price_engine.daily_price_rollups (canonical_id, condition_type, grading_company, grade, source_type, price_date DESC);
CREATE INDEX IF NOT EXISTS idx_pe_dpr_source_region_date ON price_engine.daily_price_rollups (source_type, region_code, price_date DESC);

-- Patch 4: Daily FX rates table (replaces hardcoded rates for HKD display conversion)
CREATE TABLE IF NOT EXISTS price_engine.fx_daily_rates (
    rate_date                   DATE NOT NULL,
    base_currency               VARCHAR(8) NOT NULL,
    quote_currency              VARCHAR(8) NOT NULL DEFAULT 'HKD',
    rate                        NUMERIC(14, 6) NOT NULL CHECK (rate > 0),
    source_code                 VARCHAR(32) NOT NULL,
    captured_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (rate_date, base_currency, quote_currency)
);

CREATE INDEX IF NOT EXISTS idx_pe_fx_latest ON price_engine.fx_daily_rates (base_currency, quote_currency, rate_date DESC);


-- ============================================================================
-- SCHEMA 3: grading_intel (7-Agency Grading Standards & POP Report v2.1)
-- ============================================================================

CREATE TABLE IF NOT EXISTS grading_intel.grading_agency_standards (
    standard_id                     BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    grading_company                 VARCHAR(16) NOT NULL
                                    CHECK (grading_company IN ('PSA', 'BGS', 'CGC', 'TAG', 'ACE', 'ARS', 'GEA')),
    grade_code                      VARCHAR(32) NOT NULL,
    grade_label                     TEXT NOT NULL,
    numeric_rank                    NUMERIC(6, 2) NOT NULL,
    scale_system                    VARCHAR(32) NOT NULL
                                    CHECK (scale_system IN ('10_point', '10_point_half', '1000_point', 'ars_10_plus', '11_point')),
    score_min                       INTEGER CHECK (score_min IS NULL OR (score_min >= 0 AND score_min <= 1000)),
    score_max                       INTEGER CHECK (score_max IS NULL OR (score_max >= 0 AND score_max <= 1000)),
    front_lr_max_ratio              NUMERIC(5, 2) CHECK (front_lr_max_ratio IS NULL OR (front_lr_max_ratio >= 50.0 AND front_lr_max_ratio <= 100.0)),
    front_tb_max_ratio              NUMERIC(5, 2) CHECK (front_tb_max_ratio IS NULL OR (front_tb_max_ratio >= 50.0 AND front_tb_max_ratio <= 100.0)),
    front_secondary_axis_max_ratio  NUMERIC(5, 2) CHECK (front_secondary_axis_max_ratio IS NULL OR (front_secondary_axis_max_ratio >= 50.0 AND front_secondary_axis_max_ratio <= 100.0)),
    back_centering_max_ratio        NUMERIC(5, 2) CHECK (back_centering_max_ratio IS NULL OR (back_centering_max_ratio >= 50.0 AND back_centering_max_ratio <= 100.0)),
    corners_tolerance               TEXT NOT NULL,
    edges_tolerance                 TEXT NOT NULL,
    surface_tolerance               TEXT NOT NULL,
    subgrade_cap_rule               TEXT,
    centering_weight_policy         VARCHAR(32) NOT NULL DEFAULT 'strict'
                                    CHECK (centering_weight_policy IN ('strict', 'balanced', 'extreme_miscut_only')),
    official_pop_public             BOOLEAN NOT NULL,
    rule_confidence                 VARCHAR(16) NOT NULL DEFAULT 'official'
                                    CHECK (rule_confidence IN ('official', 'estimated')),
    notes                           TEXT,
    updated_at                      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (grading_company, grade_code),
    CHECK (score_min IS NULL OR score_max IS NULL OR score_min <= score_max)
);

CREATE INDEX IF NOT EXISTS idx_gi_gas_company_rank ON grading_intel.grading_agency_standards (grading_company, numeric_rank DESC);

CREATE TABLE IF NOT EXISTS grading_intel.external_pop_mappings (
    mapping_id          BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    canonical_id        VARCHAR(64) NOT NULL REFERENCES catalog.cards(canonical_id) ON DELETE CASCADE,
    variant_id          VARCHAR(64),
    grading_company     VARCHAR(16) NOT NULL
                        CHECK (grading_company IN ('PSA', 'BGS', 'CGC', 'TAG', 'ACE', 'ARS', 'GEA')),
    mapping_scope       VARCHAR(32) NOT NULL DEFAULT 'card'
                        CHECK (mapping_scope IN ('set', 'card', 'official_unreleased')),
    external_set_id     TEXT,
    external_card_id    TEXT,
    pop_url             TEXT,
    mapping_status      VARCHAR(32) NOT NULL DEFAULT 'pending'
                        CHECK (mapping_status IN (
                            'pending',
                            'auto_verified',
                            'human_verified',
                            'official_unreleased',
                            'blocked',
                            'not_found',
                            'rejected'
                        )),
    match_confidence    NUMERIC(5, 4) NOT NULL DEFAULT 0.0
                        CHECK (match_confidence >= 0.0 AND match_confidence <= 1.0),
    notes               TEXT,
    last_synced_at      TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_gi_epm_card_company
    ON grading_intel.external_pop_mappings (canonical_id, COALESCE(variant_id, ''), grading_company);
CREATE INDEX IF NOT EXISTS idx_gi_epm_company_status_synced
    ON grading_intel.external_pop_mappings (grading_company, mapping_status, last_synced_at);
CREATE INDEX IF NOT EXISTS idx_gi_epm_external_ids
    ON grading_intel.external_pop_mappings (grading_company, external_set_id, external_card_id);

CREATE TABLE IF NOT EXISTS grading_intel.card_population_snapshots (
    snapshot_id              BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    canonical_id             VARCHAR(64) NOT NULL REFERENCES catalog.cards(canonical_id) ON DELETE CASCADE,
    variant_id               VARCHAR(64),
    grading_company          VARCHAR(16) NOT NULL
                             CHECK (grading_company IN ('PSA', 'BGS', 'CGC', 'TAG', 'ACE', 'ARS', 'GEA')),
    pop_availability_status  VARCHAR(32) NOT NULL
                             CHECK (pop_availability_status IN ('available', 'official_unreleased', 'pending')),
    total_graded             INTEGER CHECK (total_graded IS NULL OR total_graded >= 0),
    pop_grade_10_pristine    INTEGER CHECK (pop_grade_10_pristine IS NULL OR pop_grade_10_pristine >= 0),
    pop_grade_10_gem         INTEGER CHECK (pop_grade_10_gem IS NULL OR pop_grade_10_gem >= 0),
    pop_grade_9_5            INTEGER CHECK (pop_grade_9_5 IS NULL OR pop_grade_9_5 >= 0),
    pop_grade_9              INTEGER CHECK (pop_grade_9 IS NULL OR pop_grade_9 >= 0),
    pop_grade_8_and_below    INTEGER CHECK (pop_grade_8_and_below IS NULL OR pop_grade_8_and_below >= 0),
    gem_rate                 NUMERIC(8, 6) CHECK (gem_rate IS NULL OR (gem_rate >= 0.0 AND gem_rate <= 1.0)),
    -- Patch 5: Optional full per-grade distribution JSONB (for PSA 11 / BGS 21 / CGC 21 detail views)
    grades_json              JSONB,
    snapshot_date            DATE NOT NULL,
    data_origin              VARCHAR(32) NOT NULL DEFAULT 'agency_direct'
                             CHECK (data_origin IN (
                                 'psa_official_api',
                                 'agency_direct',
                                 'third_party_aggregator',
                                 'catalog_import'
                             )),
    external_spec_id         TEXT,
    source_url               TEXT,
    raw_snapshot_ref         TEXT,
    fetched_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- Universal anti-zero guard
    CONSTRAINT chk_gi_cps_anti_zero CHECK (
        pop_availability_status = 'available'
        OR (
            pop_availability_status IN ('official_unreleased', 'pending')
            AND total_graded IS NULL
            AND pop_grade_10_pristine IS NULL
            AND pop_grade_10_gem IS NULL
            AND pop_grade_9_5 IS NULL
            AND pop_grade_9 IS NULL
            AND pop_grade_8_and_below IS NULL
            AND gem_rate IS NULL
        )
    ),
    -- Sanity guard: top-tier pristine + gem sum cannot exceed total_graded
    CONSTRAINT chk_gi_cps_top_le_total CHECK (
        total_graded IS NULL
        OR (COALESCE(pop_grade_10_pristine, 0) + COALESCE(pop_grade_10_gem, 0) <= total_graded)
    ),
    -- Zero total_graded cannot carry a numeric gem_rate
    CONSTRAINT chk_gi_cps_zero_total_no_gem_rate CHECK (
        total_graded IS NULL OR total_graded > 0 OR gem_rate IS NULL
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_gi_cps_card_company_date
    ON grading_intel.card_population_snapshots (canonical_id, COALESCE(variant_id, ''), grading_company, snapshot_date);
CREATE INDEX IF NOT EXISTS idx_gi_cps_company_status_date
    ON grading_intel.card_population_snapshots (grading_company, pop_availability_status, snapshot_date DESC);
CREATE INDEX IF NOT EXISTS idx_gi_cps_canonical_company
    ON grading_intel.card_population_snapshots (canonical_id, variant_id, grading_company, snapshot_date DESC);
CREATE INDEX IF NOT EXISTS idx_gi_cps_origin_spec
    ON grading_intel.card_population_snapshots (grading_company, data_origin, external_spec_id);

CREATE TABLE IF NOT EXISTS grading_intel.psa_refresh_queue (
    queue_id          BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    canonical_id      VARCHAR(64) NOT NULL REFERENCES catalog.cards(canonical_id) ON DELETE CASCADE,
    variant_id        VARCHAR(64),
    cert_number       VARCHAR(64),
    psa_spec_id       VARCHAR(64),
    priority_score    NUMERIC(10, 4) NOT NULL DEFAULT 0.0,
    last_refreshed_at TIMESTAMPTZ,
    status            VARCHAR(32) NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'refreshed', 'needs_identifier', 'skipped', 'failed')),
    source_hint       TEXT,
    last_error        TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_gi_prq_card
    ON grading_intel.psa_refresh_queue (canonical_id, COALESCE(variant_id, ''));
CREATE INDEX IF NOT EXISTS idx_gi_prq_status_priority
    ON grading_intel.psa_refresh_queue (status, priority_score DESC, last_refreshed_at ASC);
CREATE INDEX IF NOT EXISTS idx_gi_prq_spec_id ON grading_intel.psa_refresh_queue (psa_spec_id);
CREATE INDEX IF NOT EXISTS idx_gi_prq_cert_number ON grading_intel.psa_refresh_queue (cert_number);

CREATE TABLE IF NOT EXISTS grading_intel.api_quota_ledger (
    ledger_id       BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    provider        VARCHAR(64) NOT NULL,
    quota_date_utc  DATE NOT NULL,
    calls_used      INTEGER NOT NULL DEFAULT 0 CHECK (calls_used >= 0),
    daily_limit     INTEGER NOT NULL DEFAULT 100 CHECK (daily_limit >= 0),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (provider, quota_date_utc)
);

CREATE INDEX IF NOT EXISTS idx_gi_aql_provider_date ON grading_intel.api_quota_ledger (provider, quota_date_utc DESC);


-- ============================================================================
-- SCHEMA 4: ocr_ops (OCR Telemetry & Data Ingestion Audit)
-- ============================================================================

CREATE TABLE IF NOT EXISTS ocr_ops.ocr_recognition_logs (
    recognition_id          UUID PRIMARY KEY,
    caller_service          VARCHAR(32) NOT NULL,
    user_id_hash            VARCHAR(64),
    batch_job_id            UUID,
    provider_model          VARCHAR(128),
    fallback_chain_used     JSONB NOT NULL DEFAULT '[]'::jsonb,
    status                  VARCHAR(16) NOT NULL CHECK (status IN ('matched', 'uncertain', 'failed', 'fallback')),
    confidence              NUMERIC(4, 3),
    matched_canonical_id    VARCHAR(64) REFERENCES catalog.cards(canonical_id) ON DELETE SET NULL,
    user_confirmed_id       VARCHAR(64) REFERENCES catalog.cards(canonical_id) ON DELETE SET NULL,
    latency_ms              INTEGER NOT NULL CHECK (latency_ms >= 0),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ops_ocr_created ON ocr_ops.ocr_recognition_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ops_ocr_batch ON ocr_ops.ocr_recognition_logs (batch_job_id) WHERE batch_job_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS ocr_ops.ingest_runs (
    run_id          UUID PRIMARY KEY,
    job_type        VARCHAR(32) NOT NULL,
    status          VARCHAR(16) NOT NULL CHECK (status IN ('running', 'succeeded', 'partial', 'failed')),
    records_read    BIGINT NOT NULL DEFAULT 0,
    records_written BIGINT NOT NULL DEFAULT 0,
    records_skipped BIGINT NOT NULL DEFAULT 0,
    details_json    JSONB,
    error_summary   TEXT,
    started_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at     TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ops_ingest_started ON ocr_ops.ingest_runs (job_type, started_at DESC);
