-- ============================================================================
-- ARTFCT Card Intelligence — Sealed Catalog, 8-Brand Unlock & 3-Tier Price Trust (v2.6)
-- Migration: 0011_sealed_8brands_and_price_trust.sql
-- Target Engine: PostgreSQL 18 (idempotent, forward-only)
-- ============================================================================
-- Closes all 5 Handoff Architecture Gaps + Hidden Price/Variant Bleed Gaps:
--   1. Unlocks all 8 TCG brands in `catalog.games` & `catalog.taxonomy_series_eras`
--      (`PTCG, OPCG, YGO, LOR, RFB, MTG, WS, UA`).
--   2. Adds Factory-Sealed Box Catalog tables (`catalog.sealed_products`,
--      `catalog.sealed_box_contents`, `catalog.sealed_product_aliases`,
--      `catalog.sealed_barcodes`, `price_engine.sealed_market_prices`).
--   3. Upgrades `price_engine.card_price_summary` & `refresh_card_price_summary()`
--      to enforce ARTFCT's 3-Tier Price Trust Policy:
--        - Base-card isolation (`variant_id IS NULL OR variant_id = ''`) so Master Ball
--          or parallel craft variants NEVER bleed into base-card summary prices;
--        - 30-day freshness cutoff (`freshness_status` `'fresh' | 'stale'`);
--        - Eliminates polluted `catalog.market_snapshots`, `blended_index`, single-point
--          `catalog_market_index`, and `<2` store `partner_store_index` leaks;
--        - Cross-grade outlier sanity check.
--   4. Creates `catalog.v_missing_tc_titles` governance queue view for `zh-HK` titles.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Seed / Unlock All 8 Canonical TCG Brands & Era Taxonomies
-- ----------------------------------------------------------------------------

INSERT INTO catalog.games (game_code, game_name, is_active, created_at)
VALUES
    ('PTCG', 'Pokemon TCG', TRUE, NOW()),
    ('OPCG', 'One Piece Card Game', TRUE, NOW()),
    ('YGO',  'Yu-Gi-Oh! OCG/TCG', TRUE, NOW()),
    ('LOR',  'Disney Lorcana', TRUE, NOW()),
    ('RFB',  'Riftbound', TRUE, NOW()),
    ('MTG',  'Magic: The Gathering', TRUE, NOW()),
    ('WS',   'Weiss Schwarz', TRUE, NOW()),
    ('UA',   'Union Arena', TRUE, NOW())
ON CONFLICT (game_code) DO UPDATE SET
    game_name = EXCLUDED.game_name,
    is_active = TRUE;

INSERT INTO catalog.taxonomy_series_eras (game_code, era_key, display_en, display_tc, display_order)
VALUES
    ('PTCG', 'Mega Evolution', 'Mega Evolution', 'MEGA 世代', 0),
    ('PTCG', 'Scarlet & Violet', 'Scarlet & Violet', '朱紫世代', 1),
    ('PTCG', 'Sword & Shield', 'Sword & Shield', '劍盾世代', 2),
    ('PTCG', 'Sun & Moon', 'Sun & Moon', '日月世代', 3),
    ('PTCG', 'XY', 'XY', 'XY 世代', 4),
    ('PTCG', 'Black & White', 'Black & White', '黑白世代', 5),
    ('OPCG', 'Booster Pack (OP)', 'Booster Pack (OP)', '補充包 (OP)', 1),
    ('OPCG', 'Extra Booster (EB)', 'Extra Booster (EB)', '額外補充包 (EB)', 2),
    ('OPCG', 'Premium Booster (PRB)', 'Premium Booster (PRB)', '高級補充包 (PRB)', 3),
    ('OPCG', 'Starter Deck (ST)', 'Starter Deck (ST)', '起始牌組 (ST)', 4),
    ('OPCG', 'Promo & Special', 'Promo & Special', '特典與紀念卡', 5),
    ('YGO',  'Core Booster', 'Core Booster', '核心補充包', 1),
    ('YGO',  'Tactical-Try & Structure', 'Tactical-Try & Structure', '戰術與構築牌組', 2),
    ('YGO',  'Quarter Century & Special', 'Quarter Century & Special', '25週年與特別包', 3),
    ('LOR',  'Disney Lorcana Sets', 'Disney Lorcana Sets', '洛卡納主系列', 1),
    ('RFB',  'Riftbound Origins', 'Riftbound Origins', '符文戰場起源系列', 1),
    ('MTG',  'Universes Beyond & Standard', 'Universes Beyond & Standard', '無疆新宇宙與標準系列', 1),
    ('WS',   'Weiss Schwarz Releases', 'Weiss Schwarz Releases', '黑白雙翼系列', 1),
    ('UA',   'Union Arena Releases', 'Union Arena Releases', 'Union Arena 系列', 1)
ON CONFLICT (game_code, era_key) DO UPDATE SET
    display_en    = EXCLUDED.display_en,
    display_tc    = EXCLUDED.display_tc,
    display_order = EXCLUDED.display_order;

-- ----------------------------------------------------------------------------
-- 2. Factory-Sealed Box & Special Gift Box Domain (`08_sealed_catalog` parity)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS catalog.sealed_products (
    sealed_canonical_id     VARCHAR(96) PRIMARY KEY CHECK (sealed_canonical_id LIKE 'ARTFCT-SLD-%'),
    game_code               VARCHAR(16) NOT NULL REFERENCES catalog.games(game_code),
    language                VARCHAR(8) NOT NULL CHECK (language IN ('JP', 'EN', 'TC', 'SC')),
    product_category        VARCHAR(32) NOT NULL CHECK (
                                product_category IN (
                                    'SPECIAL_BOX',
                                    'BOOSTER_BOX',
                                    'ETB_UPC',
                                    'DECK_GIFT_SET',
                                    'BLISTER_COLLECTION'
                                )
                            ),
    set_id                  VARCHAR(64),
    set_code                VARCHAR(64) NOT NULL,
    series_era              VARCHAR(128) NOT NULL,
    name_jp                 TEXT,
    name_en                 TEXT NOT NULL,
    name_sc                 TEXT NOT NULL,
    name_tc                 TEXT NOT NULL,
    release_date            DATE,
    release_year            INTEGER NOT NULL,
    msrp_currency           VARCHAR(8),
    msrp_amount             NUMERIC(14, 2),
    packs_count             INTEGER,
    promo_cards_count       INTEGER NOT NULL DEFAULT 0,
    shrink_wrap_standard    VARCHAR(32) NOT NULL DEFAULT 'FACTORY_SHRINK' CHECK (
                                shrink_wrap_standard IN (
                                    'FACTORY_SHRINK',
                                    'PULL_STRIP_SHRINK',
                                    'TAPE_SEALED',
                                    'BLISTER_CARDED',
                                    'OUTER_SLEEVE_SEALED'
                                )
                            ),
    image_path              TEXT,
    ocr_visual_tokens_json  JSONB NOT NULL DEFAULT '[]'::jsonb,
    catalog_origin          VARCHAR(32) NOT NULL DEFAULT 'OFFICIAL_SEALED_CATALOG',
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cat_sealed_game_lang_cat
    ON catalog.sealed_products (game_code, language, product_category);
CREATE INDEX IF NOT EXISTS idx_cat_sealed_release_date
    ON catalog.sealed_products (release_date DESC NULLS LAST, release_year DESC);
CREATE INDEX IF NOT EXISTS idx_cat_sealed_set_code
    ON catalog.sealed_products (game_code, language, UPPER(set_code));
CREATE INDEX IF NOT EXISTS idx_cat_sealed_name_tc_trgm
    ON catalog.sealed_products USING GIN (LOWER(name_tc) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_cat_sealed_name_en_trgm
    ON catalog.sealed_products USING GIN (LOWER(name_en) gin_trgm_ops);

CREATE TABLE IF NOT EXISTS catalog.sealed_box_contents (
    content_id              VARCHAR(96) PRIMARY KEY,
    sealed_canonical_id     VARCHAR(96) NOT NULL REFERENCES catalog.sealed_products(sealed_canonical_id) ON DELETE CASCADE,
    slot_type               VARCHAR(32) NOT NULL CHECK (slot_type IN ('PROMO_CARD', 'BOOSTER_PACK', 'DECK', 'ACCESSORY')),
    card_canonical_id       VARCHAR(64),
    card_number_hint        VARCHAR(64),
    item_label_tc           TEXT NOT NULL,
    item_label_sc           TEXT NOT NULL,
    item_label_en           TEXT NOT NULL,
    item_label_jp           TEXT,
    quantity                INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0)
);

CREATE INDEX IF NOT EXISTS idx_cat_sealed_contents_box
    ON catalog.sealed_box_contents (sealed_canonical_id);
CREATE INDEX IF NOT EXISTS idx_cat_sealed_contents_card
    ON catalog.sealed_box_contents (card_canonical_id)
    WHERE card_canonical_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS catalog.sealed_product_aliases (
    alias_id                VARCHAR(96) PRIMARY KEY CHECK (alias_id LIKE 'ARTFCT-SALS-%'),
    sealed_canonical_id     VARCHAR(96) NOT NULL REFERENCES catalog.sealed_products(sealed_canonical_id) ON DELETE CASCADE,
    game_code               VARCHAR(16) NOT NULL REFERENCES catalog.games(game_code),
    language                VARCHAR(8) NOT NULL,
    alias_type              VARCHAR(32) NOT NULL CHECK (
                                alias_type IN ('NAME_TC', 'NAME_SC', 'NAME_EN', 'NAME_JP', 'HK_COLLOQUIAL', 'OCR_SURFACE')
                            ),
    alias_text              TEXT NOT NULL,
    alias_norm              TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cat_sealed_aliases_box
    ON catalog.sealed_product_aliases (sealed_canonical_id);
CREATE INDEX IF NOT EXISTS idx_cat_sealed_aliases_norm
    ON catalog.sealed_product_aliases (game_code, alias_norm);
CREATE INDEX IF NOT EXISTS idx_cat_sealed_aliases_norm_trgm
    ON catalog.sealed_product_aliases USING GIN (LOWER(alias_norm) gin_trgm_ops);

CREATE TABLE IF NOT EXISTS catalog.sealed_barcodes (
    barcode                 VARCHAR(32) PRIMARY KEY,
    symbology               VARCHAR(16) NOT NULL CHECK (symbology IN ('EAN13', 'UPCA', 'EAN8')),
    sealed_canonical_id     VARCHAR(96) NOT NULL REFERENCES catalog.sealed_products(sealed_canonical_id) ON DELETE CASCADE,
    verification_tier       VARCHAR(32) NOT NULL CHECK (verification_tier IN ('OFFICIAL_PACKAGING', 'RETAIL_REGISTRY')),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cat_sealed_barcodes_box
    ON catalog.sealed_barcodes (sealed_canonical_id);

CREATE TABLE IF NOT EXISTS price_engine.sealed_market_prices (
    price_id                VARCHAR(96) PRIMARY KEY,
    sealed_canonical_id     VARCHAR(96) NOT NULL REFERENCES catalog.sealed_products(sealed_canonical_id) ON DELETE CASCADE,
    price_date              DATE NOT NULL,
    currency                VARCHAR(8) NOT NULL DEFAULT 'USD',
    market_price_usd        NUMERIC(14, 4) NOT NULL CHECK (market_price_usd > 0),
    low_30d_usd             NUMERIC(14, 4),
    high_30d_usd            NUMERIC(14, 4),
    history_points_count    INTEGER NOT NULL DEFAULT 1,
    source_track            VARCHAR(32) NOT NULL CHECK (source_track IN ('verified_market_snapshot', 'msrp_reference')),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (sealed_canonical_id, price_date, source_track)
);

CREATE INDEX IF NOT EXISTS idx_pe_sealed_prices_box_date
    ON price_engine.sealed_market_prices (sealed_canonical_id, price_date DESC);

-- ----------------------------------------------------------------------------
-- 3. 3-Tier Price Trust Policy on `price_engine.card_price_summary`
-- ----------------------------------------------------------------------------

ALTER TABLE price_engine.card_price_summary
    ADD COLUMN IF NOT EXISTS freshness_status VARCHAR(16)
        CHECK (freshness_status IS NULL OR freshness_status IN ('fresh', 'stale')),
    ADD COLUMN IF NOT EXISTS stale_raw_nm_hkd NUMERIC(14, 2),
    ADD COLUMN IF NOT EXISTS stale_psa10_hkd NUMERIC(14, 2),
    ADD COLUMN IF NOT EXISTS stale_psa9_hkd NUMERIC(14, 2),
    ADD COLUMN IF NOT EXISTS stale_as_of_date DATE;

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
    v_fresh_cutoff DATE := (CURRENT_DATE - INTERVAL '30 days')::DATE;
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
    -- Multi-day licensed history tiers (strictly excluding single-point catalog_market_index)
    valid_vendor_tiers AS (
        SELECT
            l.canonical_id,
            UPPER(l.condition_type) AS condition_type,
            UPPER(COALESCE(l.grading_company, '')) AS grading_company,
            UPPER(COALESCE(l.grade, '')) AS grade
        FROM price_engine.licensed_history_cache l
        WHERE (l.variant_id IS NULL OR l.variant_id = '')
          AND LOWER(COALESCE(l.source_provider, '')) <> 'catalog_market_index'
          AND l.price_value > 0
        GROUP BY
            l.canonical_id,
            UPPER(l.condition_type),
            UPPER(COALESCE(l.grading_company, '')),
            UPPER(COALESCE(l.grade, ''))
        HAVING COUNT(DISTINCT l.price_date) >= 2
    ),
    -- Verified base-card rollups ONLY (zero variant bleed, zero blended_index, zero k<2 partner_store_index, zero market_snapshots)
    verified_rollups AS (
        SELECT
            r.canonical_id,
            UPPER(r.condition_type) AS condition_type,
            UPPER(COALESCE(r.grading_company, '')) AS grading_company,
            UPPER(COALESCE(r.grade, '')) AS grade,
            r.source_type,
            ROUND(r.median_price * COALESCE(fx.rate_to_hkd, 7.800000), 2) AS price_hkd,
            r.price_date AS as_of_date,
            r.sales_volume,
            CASE
                WHEN r.source_type = 'artfct_platform' THEN 1
                WHEN r.source_type = 'partner_store_index' THEN 2
                WHEN r.source_type = 'external_live' THEN 3
                WHEN r.source_type = 'external_chart' THEN 4
                ELSE 5
            END AS source_rank
        FROM price_engine.daily_price_rollups r
        LEFT JOIN fx_map fx ON fx.currency_code = UPPER(r.currency)
        WHERE (r.variant_id IS NULL OR r.variant_id = '')
          AND r.median_price IS NOT NULL
          AND r.median_price > 0
          AND (
              r.source_type IN ('artfct_platform', 'external_live', 'external_chart')
              OR (r.source_type = 'partner_store_index' AND COALESCE(r.contributing_stores_count, 0) >= 2)
              OR (
                  r.source_type = 'vendor_history'
                  AND EXISTS (
                      SELECT 1 FROM valid_vendor_tiers vt
                      WHERE vt.canonical_id = r.canonical_id
                        AND vt.condition_type = UPPER(r.condition_type)
                        AND vt.grading_company = UPPER(COALESCE(r.grading_company, ''))
                        AND vt.grade = UPPER(COALESCE(r.grade, ''))
                  )
              )
          )
    ),
    fresh_latest AS (
        SELECT DISTINCT ON (canonical_id, condition_type, grading_company, grade)
            canonical_id, condition_type, grading_company, grade,
            price_hkd, as_of_date, sales_volume
        FROM verified_rollups
        WHERE as_of_date >= v_fresh_cutoff
        ORDER BY canonical_id, condition_type, grading_company, grade,
                 as_of_date DESC, source_rank ASC, sales_volume DESC
    ),
    fresh_pivoted_raw AS (
        SELECT
            canonical_id,
            MAX(price_hkd) FILTER (WHERE condition_type = 'RAW') AS raw_nm_hkd,
            MAX(price_hkd) FILTER (WHERE condition_type = 'GRADED' AND grading_company = 'PSA' AND grade IN ('10', 'PSA 10')) AS psa10_hkd,
            MAX(sales_volume) FILTER (WHERE condition_type = 'GRADED' AND grading_company = 'PSA' AND grade IN ('10', 'PSA 10')) AS psa10_vol,
            MAX(price_hkd) FILTER (WHERE condition_type = 'GRADED' AND grading_company = 'PSA' AND grade IN ('9', 'PSA 9')) AS psa9_hkd,
            MAX(as_of_date) AS as_of_date
        FROM fresh_latest
        GROUP BY canonical_id
    ),
    -- Cross-grade outlier sanity check on fresh headline prices
    fresh_pivoted AS (
        SELECT
            canonical_id,
            raw_nm_hkd,
            CASE
                WHEN psa10_hkd IS NOT NULL AND raw_nm_hkd IS NOT NULL
                     AND raw_nm_hkd < 200 AND psa10_hkd > raw_nm_hkd * 35
                     AND COALESCE(psa10_vol, 0) <= 1
                THEN NULL
                ELSE psa10_hkd
            END AS psa10_hkd,
            CASE
                WHEN psa9_hkd IS NOT NULL AND psa10_hkd IS NOT NULL
                     AND psa9_hkd > psa10_hkd * 1.35
                THEN NULL
                ELSE psa9_hkd
            END AS psa9_hkd,
            as_of_date
        FROM fresh_pivoted_raw
    ),
    stale_latest AS (
        SELECT DISTINCT ON (canonical_id, condition_type, grading_company, grade)
            canonical_id, condition_type, grading_company, grade,
            price_hkd, as_of_date
        FROM verified_rollups
        WHERE as_of_date < v_fresh_cutoff
        ORDER BY canonical_id, condition_type, grading_company, grade,
                 as_of_date DESC, source_rank ASC, sales_volume DESC
    ),
    stale_pivoted AS (
        SELECT
            canonical_id,
            MAX(price_hkd) FILTER (WHERE condition_type = 'RAW') AS stale_raw_nm_hkd,
            MAX(price_hkd) FILTER (WHERE condition_type = 'GRADED' AND grading_company = 'PSA' AND grade IN ('10', 'PSA 10')) AS stale_psa10_hkd,
            MAX(price_hkd) FILTER (WHERE condition_type = 'GRADED' AND grading_company = 'PSA' AND grade IN ('9', 'PSA 9')) AS stale_psa9_hkd,
            MAX(as_of_date) AS stale_as_of_date
        FROM stale_latest
        GROUP BY canonical_id
    ),
    merged AS (
        SELECT
            c.canonical_id,
            c.set_id,
            c.game_code,
            c.language,
            fp.raw_nm_hkd,
            fp.psa10_hkd,
            fp.psa9_hkd,
            CASE
                WHEN fp.psa10_hkd IS NOT NULL THEN 'PSA 10'
                WHEN fp.psa9_hkd IS NOT NULL THEN 'PSA 9'
                ELSE NULL
            END AS primary_graded_label,
            COALESCE(fp.psa10_hkd, fp.psa9_hkd) AS primary_graded_hkd,
            COALESCE(fp.psa10_hkd, fp.raw_nm_hkd, fp.psa9_hkd) AS reference_price_hkd,
            CASE
                WHEN COALESCE(fp.psa10_hkd, fp.raw_nm_hkd, fp.psa9_hkd) IS NOT NULL THEN 'real_owned'
                ELSE 'unavailable'
            END AS data_source_mode,
            CASE
                WHEN COALESCE(fp.psa10_hkd, fp.raw_nm_hkd, fp.psa9_hkd) IS NOT NULL THEN 'ARTFCT Verified Fresh Rollups (<=30d)'
                WHEN COALESCE(sp.stale_psa10_hkd, sp.stale_raw_nm_hkd, sp.stale_psa9_hkd) IS NOT NULL THEN 'ARTFCT Historical Rollups (>30d)'
                ELSE NULL
            END AS provenance_label,
            COALESCE(fp.as_of_date, sp.stale_as_of_date) AS as_of_date,
            CASE
                WHEN COALESCE(fp.psa10_hkd, fp.raw_nm_hkd, fp.psa9_hkd) IS NOT NULL THEN 'fresh'
                WHEN COALESCE(sp.stale_psa10_hkd, sp.stale_raw_nm_hkd, sp.stale_psa9_hkd) IS NOT NULL THEN 'stale'
                ELSE NULL
            END AS freshness_status,
            sp.stale_raw_nm_hkd,
            sp.stale_psa10_hkd,
            sp.stale_psa9_hkd,
            sp.stale_as_of_date
        FROM catalog.cards c
        LEFT JOIN fresh_pivoted fp ON fp.canonical_id = c.canonical_id
        LEFT JOIN stale_pivoted sp ON sp.canonical_id = c.canonical_id
    )
    INSERT INTO price_engine.card_price_summary (
        canonical_id, set_id, game_code, language,
        raw_nm_hkd, psa10_hkd, psa9_hkd,
        primary_graded_label, primary_graded_hkd, reference_price_hkd,
        data_source_mode, provenance_label, as_of_date,
        freshness_status, stale_raw_nm_hkd, stale_psa10_hkd, stale_psa9_hkd, stale_as_of_date,
        updated_at
    )
    SELECT
        canonical_id, set_id, game_code, language,
        raw_nm_hkd, psa10_hkd, psa9_hkd,
        primary_graded_label, primary_graded_hkd, reference_price_hkd,
        data_source_mode, provenance_label, as_of_date,
        freshness_status, stale_raw_nm_hkd, stale_psa10_hkd, stale_psa9_hkd, stale_as_of_date,
        NOW()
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
        freshness_status     = EXCLUDED.freshness_status,
        stale_raw_nm_hkd     = EXCLUDED.stale_raw_nm_hkd,
        stale_psa10_hkd      = EXCLUDED.stale_psa10_hkd,
        stale_psa9_hkd       = EXCLUDED.stale_psa9_hkd,
        stale_as_of_date     = EXCLUDED.stale_as_of_date,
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
-- 4. Cross-Lingual `zh-HK` (`name_tc` / `set_name_tc`) Governance View
-- ----------------------------------------------------------------------------

CREATE OR REPLACE VIEW catalog.v_missing_tc_titles AS
SELECT
    'SET'::VARCHAR(16) AS entity_type,
    s.set_id AS entity_id,
    s.game_code,
    s.language,
    s.set_code,
    COALESCE(s.set_name_jp, s.set_name_en, s.set_name_primary) AS source_title,
    s.set_name_tc AS current_tc_title,
    CASE
        WHEN s.set_name_tc IS NULL OR BTRIM(s.set_name_tc) = '' THEN 'missing_tc'
        WHEN s.set_name_tc LIKE '%寶可夢系列 (%' OR s.set_name_tc LIKE '%官方構築牌組 (%' THEN 'placeholder_tc'
        ELSE 'ascii_untranslated_tc'
    END AS issue_type
FROM catalog.sets s
WHERE s.set_name_tc IS NULL
   OR BTRIM(s.set_name_tc) = ''
   OR s.set_name_tc LIKE '%寶可夢系列 (%'
   OR s.set_name_tc LIKE '%官方構築牌組 (%'
   OR (s.language <> 'EN' AND s.set_name_tc ~ '^[\x00-\x7F]+$')
UNION ALL
SELECT
    'SEALED'::VARCHAR(16) AS entity_type,
    sp.sealed_canonical_id AS entity_id,
    sp.game_code,
    sp.language,
    sp.set_code,
    COALESCE(sp.name_jp, sp.name_en) AS source_title,
    sp.name_tc AS current_tc_title,
    CASE
        WHEN sp.name_tc IS NULL OR BTRIM(sp.name_tc) = '' THEN 'missing_tc'
        WHEN sp.name_tc LIKE '%寶可夢系列 (%' OR sp.name_tc LIKE '%官方構築牌組 (%' THEN 'placeholder_tc'
        ELSE 'ascii_untranslated_tc'
    END AS issue_type
FROM catalog.sealed_products sp
WHERE sp.name_tc IS NULL
   OR BTRIM(sp.name_tc) = ''
   OR sp.name_tc LIKE '%寶可夢系列 (%'
   OR sp.name_tc LIKE '%官方構築牌組 (%'
   OR (sp.language <> 'EN' AND sp.name_tc ~ '^[\x00-\x7F]+$')
UNION ALL
SELECT
    'CARD'::VARCHAR(16) AS entity_type,
    c.canonical_id AS entity_id,
    c.game_code,
    c.language,
    COALESCE(c.set_code, '') AS set_code,
    COALESCE(c.name_jp, c.name_en, c.name_sc) AS source_title,
    c.name_tc AS current_tc_title,
    'missing_tc' AS issue_type
FROM catalog.cards c
WHERE c.name_tc IS NULL OR BTRIM(c.name_tc) = '';
