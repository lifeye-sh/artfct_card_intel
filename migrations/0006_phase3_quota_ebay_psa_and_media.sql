-- ============================================================================
-- ARTFCT Card-Intel Migration 0006:
--   Phase 3 Managed Sources (eBay Official Tiered API, PSA Quota-Driven API,
--   and OSS Media Auto-Sync & 4-Tier Cache Prewarming)
-- Strictly isolated inside `admin_ops` schema (zero impact on public.* / auth.*).
-- ============================================================================

INSERT INTO admin_ops.pipeline_sources (
    source_key, display_name, description, domain, execution_mode,
    schedule_enabled, schedule_type, run_time_hhmm, interval_minutes, timezone,
    gate_policy, rate_limit_rpm, concurrency_slot, sla_freshness_hours,
    breaker_config_json, source_config_json, updated_by
)
VALUES
(
    'price_ebay_en_incremental',
    'eBay 官方 API 英文卡分层增量行情',
    '按 hot/standard/cold 层级轮询英文卡行情（需配置 EBAY_OAUTH_TOKEN 或 EBAY_CLIENT_ID/SECRET），内置日配额 80%/95% 守卫、离群熔断与 ingest_run_id 血缘入库。',
    'price',
    'managed_worker',
    FALSE,
    'daily_time',
    '05:00',
    NULL,
    'Asia/Hong_Kong',
    'auto_with_breaker',
    30,
    'network_api',
    24,
    jsonb_build_object(
        'volume_drop_pct', 40,
        'price_spike_pct', 200,
        'price_crash_pct', 60,
        'min_samples_for_swing', 3,
        'max_http_403_429', 3,
        'max_consecutive_failures', 3,
        'quota_warn_pct', 80,
        'quota_stop_non_hot_pct', 95
    ),
    jsonb_build_object(
        'quota_provider', 'ebay_official_api',
        'daily_quota_limit', 5000,
        'tiers', jsonb_build_array('hot', 'standard'),
        'batch_limit', 80,
        'request_delay_ms', 400,
        'timeout_sec', 15,
        'auto_refresh_summary', TRUE
    ),
    'system_seed_p3'
),
(
    'pop_psa_official_quota',
    'PSA 官方 API 配额驱动 POP 刷新',
    '按 grading_intel.psa_refresh_queue 优先级与 api_quota_ledger (psa_public_api) 日配额精准调度（80% P2 预警、95% 保留应急配额），强制防假零门禁与 psa_official_api 血缘写入。',
    'grading',
    'managed_worker',
    FALSE,
    'daily_time',
    '06:00',
    NULL,
    'Asia/Hong_Kong',
    'auto_with_breaker',
    15,
    'network_api',
    48,
    jsonb_build_object(
        'max_http_403_429', 2,
        'max_consecutive_failures', 3,
        'quota_warn_pct', 80,
        'quota_stop_pct', 95
    ),
    jsonb_build_object(
        'quota_provider', 'psa_public_api',
        'daily_quota_limit', 90,
        'batch_limit', 25,
        'request_delay_ms', 800,
        'timeout_sec', 15
    ),
    'system_seed_p3'
),
(
    'media_oss_sync_and_warm',
    'OSS 缺图自动补齐与双端 4 级缓存预热',
    '扫描 .dropin/media_oss_sync_and_warm 自动按文件名转 WebP 上传 OSS 并加锁，同时预热 Web (:3100) 与 App (:3000) 双端热门系列封面与卡图 4 级本地缓存。',
    'media',
    'managed_worker',
    TRUE,
    'interval_min',
    NULL,
    360,
    'Asia/Hong_Kong',
    'auto_with_breaker',
    60,
    'network_api',
    24,
    jsonb_build_object(
        'max_consecutive_failures', 3
    ),
    jsonb_build_object(
        'dropin_subdir', 'media_oss_sync_and_warm',
        'warm_set_covers_limit', 24,
        'warm_card_images_limit', 36,
        'warm_web_base', 'http://127.0.0.1:3100',
        'warm_app_base', 'http://127.0.0.1:3000',
        'timeout_sec', 12
    ),
    'system_seed_p3'
)
ON CONFLICT (source_key) DO NOTHING;
