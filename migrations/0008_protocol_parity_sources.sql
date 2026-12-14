-- ============================================================================
-- ARTFCT Card-Intel Migration 0008:
--   3-SQLite Upstream Protocol Parity Sources & Licensed Cache Lineage
--   1. Add nullable ingest_run_id to price_engine.licensed_history_cache
--   2. Update catalog_slabx_incremental default feed_url & snkrdunk chart config
--   3. Register pop_gemtracker_path_a (PSA + BGS Path A aggregator)
--   4. Register price_justtcg_licensed (JustTCG licensed transition cache)
-- Strictly isolated inside `admin_ops` + nullable lineage column on `price_engine`.
-- ============================================================================

ALTER TABLE price_engine.licensed_history_cache
    ADD COLUMN IF NOT EXISTS ingest_run_id UUID;

CREATE INDEX IF NOT EXISTS idx_pe_lhc_ingest_run
    ON price_engine.licensed_history_cache (ingest_run_id)
    WHERE ingest_run_id IS NOT NULL;

-- Align catalog_slabx_incremental default feed_url with real upstream https://slabx.xyz/api/sets
UPDATE admin_ops.pipeline_sources
SET source_config_json = jsonb_set(
        jsonb_set(
            COALESCE(source_config_json, '{}'::jsonb),
            '{feed_url}',
            '"https://slabx.xyz/api/sets"'::jsonb,
            TRUE
        ),
        '{max_sets_per_run}',
        '15'::jsonb,
        TRUE
    ),
    updated_at = NOW()
WHERE source_key = 'catalog_slabx_incremental'
  AND COALESCE(source_config_json->>'feed_url', '') = '';

-- Enable SNKRDUNK multi-year daily chart collection (/sales-chart/used) by default
UPDATE admin_ops.pipeline_sources
SET source_config_json = COALESCE(source_config_json, '{}'::jsonb)
        || jsonb_build_object(
            'collect_chart', TRUE,
            'chart_range', 'all',
            'chart_option_ids', jsonb_build_array(18, 22)
        ),
    updated_at = NOW()
WHERE source_key = 'price_snkrdunk_daily';

-- Register new managed sources matching the 3-SQLite real upstream origins
INSERT INTO admin_ops.pipeline_sources (
    source_key, display_name, description, domain, execution_mode,
    schedule_enabled, schedule_type, run_time_hhmm, interval_minutes, timezone,
    gate_policy, rate_limit_rpm, concurrency_slot, sla_freshness_hours,
    breaker_config_json, source_config_json, updated_by
)
VALUES
(
    'pop_gemtracker_path_a',
    'GemTracker Path A（PSA / BGS 整盒聚合 POP 同步）',
    '对应原始 Path A 通道（gemtracker.co 整盒优先 + 单卡兜底），按盒复用 RSC 载荷同步 PSA 与 BGS 存世量分布，写入 card_population_snapshots (third_party_aggregator)，内置防假零红线、24h 去重与 403/429 合规熔断。',
    'grading',
    'managed_worker',
    TRUE,
    'interval_min',
    NULL,
    10080,
    'Asia/Hong_Kong',
    'auto_with_breaker',
    15,
    'network_api',
    192,
    jsonb_build_object(
        'volume_drop_pct', 40,
        'max_http_403_429', 3,
        'max_consecutive_failures', 3,
        'payload_ttl_days', 14
    ),
    jsonb_build_object(
        'companies', jsonb_build_array('PSA', 'BGS'),
        'batch_limit', 120,
        'skip_recent_hours', 24,
        'request_delay_ms', 1200,
        'timeout_sec', 18
    ),
    'system_seed_p4_parity'
),
(
    'price_justtcg_licensed',
    'JustTCG 租用过渡区行情缓存（可合规一键清空）',
    '使用 /settings 配置的 JUSTTCG_API_KEY 拉取 external_card_mappings (justtcg) 30天走势写入隔离表 price_engine.licensed_history_cache (source_provider=justtcg)，支持按批回滚及 params.action=purge_licensed_cache 合规一键清空。',
    'price',
    'managed_worker',
    FALSE,
    'daily_time',
    '05:30',
    NULL,
    'Asia/Hong_Kong',
    'auto_with_breaker',
    9,
    'network_api',
    48,
    jsonb_build_object(
        'max_http_403_429', 3,
        'max_consecutive_failures', 3,
        'payload_ttl_days', 14
    ),
    jsonb_build_object(
        'batch_limit', 50,
        'chunk_size', 10,
        'price_history_duration', '30d',
        'request_delay_ms', 6500,
        'timeout_sec', 20,
        'auto_refresh_summary', TRUE
    ),
    'system_seed_p4_parity'
)
ON CONFLICT (source_key) DO NOTHING;

-- Backfill last_success_at from existing real snapshots / licensed cache
UPDATE admin_ops.pipeline_sources ps
SET last_success_at = sub.max_fetched
FROM (
    SELECT MAX(fetched_at) AS max_fetched
    FROM grading_intel.card_population_snapshots
    WHERE grading_company IN ('PSA', 'BGS')
      AND data_origin = 'third_party_aggregator'
) sub
WHERE ps.source_key = 'pop_gemtracker_path_a'
  AND ps.last_success_at IS NULL
  AND sub.max_fetched IS NOT NULL;

UPDATE admin_ops.pipeline_sources ps
SET last_success_at = sub.max_ingested
FROM (
    SELECT MAX(ingested_at) AS max_ingested
    FROM price_engine.licensed_history_cache
    WHERE source_provider = 'justtcg'
) sub
WHERE ps.source_key = 'price_justtcg_licensed'
  AND ps.last_success_at IS NULL
  AND sub.max_ingested IS NOT NULL;
