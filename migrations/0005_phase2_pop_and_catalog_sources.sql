-- ============================================================================
-- ARTFCT Card-Intel Migration 0005:
--   Phase 2 Managed Sources (Direct POP: CGC / ARS / GEA + Catalog: slabx)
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
    'pop_cgc',
    'CGC 官方直连 POP 周频增量采集',
    '基于 external_pop_mappings 按批次请求 CGC 官方研究 API，内置防假零红线校验与 403/429 合规熔断，写入 card_population_snapshots (agency_direct) 并打 ingest_run_id 血缘。',
    'grading',
    'managed_worker',
    TRUE,
    'interval_min',
    NULL,
    10080,
    'Asia/Hong_Kong',
    'auto_with_breaker',
    20,
    'network_api',
    192,
    jsonb_build_object(
        'volume_drop_pct', 40,
        'max_http_403_429', 3,
        'max_consecutive_failures', 3,
        'payload_ttl_days', 14
    ),
    jsonb_build_object(
        'grading_company', 'CGC',
        'batch_limit', 100,
        'request_delay_ms', 900,
        'timeout_sec', 15
    ),
    'system_seed_p2'
),
(
    'pop_ars',
    'ARS 官方直连 POP 周频增量采集',
    '基于 external_pop_mappings 请求 ARS 官方评级详情页提取 Grade 10+ / 10 / 9 / <=8 分布，严格执行防假零门禁与 403/429 合规退避。',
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
        'grading_company', 'ARS',
        'batch_limit', 60,
        'request_delay_ms', 1200,
        'timeout_sec', 15
    ),
    'system_seed_p2'
),
(
    'pop_gea',
    'GEA 官方直连 POP 周频增量采集',
    '基于 external_pop_mappings 增量拉取 GEA (grading11.com) 官方 POP 分布，执行防假零校验、403/429 合规退避与血缘入库。',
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
        'grading_company', 'GEA',
        'batch_limit', 60,
        'request_delay_ms', 1200,
        'timeout_sec', 15
    ),
    'system_seed_p2'
),
(
    'catalog_slabx_incremental',
    'slabx 主目录增量发现与审批入库',
    '发现新系列与新卡增量（支持远程目录源 URL 或增量 JSON 清单），强制进入待审批队列展示新增/变更 Diff 与人工覆盖锁冲突，审批入库后自动同步缺图/缺封面至 /media 队列。',
    'catalog',
    'managed_worker',
    FALSE,
    'daily_time',
    '04:30',
    NULL,
    'Asia/Hong_Kong',
    'manual_approval',
    20,
    'sqlite_heavy_load',
    72,
    jsonb_build_object(
        'max_locked_conflicts_auto', 0,
        'max_consecutive_failures', 3,
        'payload_ttl_days', 30
    ),
    jsonb_build_object(
        'feed_url', '',
        'games', jsonb_build_array('PTCG', 'OPCG'),
        'languages', jsonb_build_array('JP', 'EN', 'TC', 'SC'),
        'timeout_sec', 20
    ),
    'system_seed_p2'
)
ON CONFLICT (source_key) DO NOTHING;

-- Backfill initial last_success_at from existing real agency_direct POP snapshots
UPDATE admin_ops.pipeline_sources ps
SET last_success_at = sub.max_fetched
FROM (
    SELECT grading_company, MAX(fetched_at) AS max_fetched
    FROM grading_intel.card_population_snapshots
    WHERE grading_company IN ('CGC', 'ARS', 'GEA')
      AND data_origin = 'agency_direct'
    GROUP BY grading_company
) sub
WHERE ps.source_key = 'pop_' || LOWER(sub.grading_company)
  AND ps.last_success_at IS NULL
  AND sub.max_fetched IS NOT NULL;
