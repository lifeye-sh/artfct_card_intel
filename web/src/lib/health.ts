import "server-only";
import { dbQuery, formatDbErrorMessage, isDatabaseConfigured } from "./db";

export interface DataHealthSnapshot {
  dbConfigured: boolean;
  dbConnected: boolean;
  dbVersion: string | null;
  dbError: string | null;
  schemasPresent: string[];
  counts: {
    games: number;
    sets: number;
    cards: number;
    cardVariants: number;
    searchAliases: number;
    slangEntries: number;
    externalSales: number;
    dailyRollups: number;
    priceSummaryCards: number;
    priceSummaryPriced: number;
    popSnapshots: number;
    agencyFees: number;
    psaQueuePending: number;
    activeOverrides: number;
    totalAuditLogs: number;
  };
  gaps: {
    missingSetCovers: number;
    missingSetCoversByGameLang: Array<{ gameCode: string; language: string; count: number }>;
    missingCardImages: number;
    emptyShellSets: number;
    priceSummaryLastUpdated: string | null;
  };
  psaQuotaToday: {
    callsUsed: number;
    dailyLimit: number;
    quotaDateUtc: string | null;
  } | null;
  topZeroResultQueries: Array<{
    rawQuery: string;
    hits: number;
    lastSeen: string;
  }>;
  recentImportJobs: Array<{
    jobId: string;
    mode: string;
    sourceType: string;
    status: string;
    createdBy: string;
    createdAt: string;
    finishedAt: string | null;
  }>;
  recentAuditLogs: Array<{
    logId: number;
    actor: string;
    action: string;
    target: string;
    changedFields: string[];
    revertedByLogId: number | null;
    createdAt: string;
  }>;
}

const EMPTY_COUNTS: DataHealthSnapshot["counts"] = {
  games: 0,
  sets: 0,
  cards: 0,
  cardVariants: 0,
  searchAliases: 0,
  slangEntries: 0,
  externalSales: 0,
  dailyRollups: 0,
  priceSummaryCards: 0,
  priceSummaryPriced: 0,
  popSnapshots: 0,
  agencyFees: 0,
  psaQueuePending: 0,
  activeOverrides: 0,
  totalAuditLogs: 0,
};

export async function getDataHealthSnapshot(): Promise<DataHealthSnapshot> {
  if (!isDatabaseConfigured()) {
    return {
      dbConfigured: false,
      dbConnected: false,
      dbVersion: null,
      dbError: "未配置 CARD_INTEL_DATABASE_URL，请复制 .env.local.example 并配置 PostgreSQL 18 连接串。",
      schemasPresent: [],
      counts: EMPTY_COUNTS,
      gaps: {
        missingSetCovers: 0,
        missingSetCoversByGameLang: [],
        missingCardImages: 0,
        emptyShellSets: 0,
        priceSummaryLastUpdated: null,
      },
      psaQuotaToday: null,
      topZeroResultQueries: [],
      recentImportJobs: [],
      recentAuditLogs: [],
    };
  }

  try {
    const [verRes, schemaRes] = await Promise.all([
      dbQuery<{ version: string }>("SELECT version()"),
      dbQuery<{ schema_name: string }>(
        `
        SELECT schema_name FROM information_schema.schemata
        WHERE schema_name IN ('admin_ops', 'catalog', 'grading_intel', 'ocr_ops', 'price_engine', 'telemetry')
        ORDER BY schema_name
        `,
      ),
    ]);

    const schemasPresent = schemaRes.rows.map((r) => r.schema_name);
    const hasAllSchemas = schemasPresent.length === 6;

    if (!hasAllSchemas) {
      return {
        dbConfigured: true,
        dbConnected: true,
        dbVersion: verRes.rows[0]?.version ?? null,
        dbError: `已连接 PostgreSQL，但检测到仅存在 ${schemasPresent.length}/6 个隔离 Schema（${schemasPresent.join(", ") || "无"}）。请先执行 0001 与 0002 迁移脚本。`,
        schemasPresent,
        counts: EMPTY_COUNTS,
        gaps: {
          missingSetCovers: 0,
          missingSetCoversByGameLang: [],
          missingCardImages: 0,
          emptyShellSets: 0,
          priceSummaryLastUpdated: null,
        },
        psaQuotaToday: null,
        topZeroResultQueries: [],
        recentImportJobs: [],
        recentAuditLogs: [],
      };
    }

    const [
      countsRes,
      missingCovRes,
      quotaRes,
      zeroQueryRes,
      jobsRes,
      auditRes,
    ] = await Promise.all([
      dbQuery<Record<string, string | null>>(`
        SELECT
          (SELECT COUNT(*) FROM catalog.games) AS games,
          (SELECT COUNT(*) FROM catalog.sets) AS sets,
          (SELECT COUNT(*) FROM catalog.cards) AS cards,
          (SELECT COUNT(*) FROM catalog.card_variants) AS card_variants,
          (SELECT COUNT(*) FROM catalog.search_aliases) AS search_aliases,
          (SELECT COUNT(*) FROM catalog.community_slang_entries WHERE is_active = TRUE) AS slang_entries,
          (SELECT COUNT(*) FROM price_engine.owned_external_sales) AS external_sales,
          (SELECT COUNT(*) FROM price_engine.daily_price_rollups) AS daily_rollups,
          (SELECT COUNT(*) FROM price_engine.card_price_summary) AS price_summary_cards,
          (SELECT COUNT(*) FROM price_engine.card_price_summary WHERE reference_price_hkd IS NOT NULL AND reference_price_hkd > 0) AS price_summary_priced,
          (SELECT MAX(updated_at)::text FROM price_engine.card_price_summary) AS price_summary_last_updated,
          (SELECT COUNT(*) FROM grading_intel.card_population_snapshots) AS pop_snapshots,
          (SELECT COUNT(*) FROM grading_intel.agency_fee_schedules) AS agency_fees,
          (SELECT COUNT(*) FROM grading_intel.psa_refresh_queue WHERE status IN ('pending', 'queued', 'retry')) AS psa_queue_pending,
          (SELECT COUNT(*) FROM admin_ops.manual_overrides) AS active_overrides,
          (SELECT COUNT(*) FROM admin_ops.audit_logs) AS total_audit_logs,
          (SELECT COUNT(*) FROM catalog.sets WHERE cover_image_path IS NULL OR cover_image_path = '') AS missing_set_covers,
          (SELECT COUNT(*) FROM catalog.cards WHERE image_path IS NULL OR image_path = '') AS missing_card_images,
          (SELECT COUNT(*) FROM catalog.sets WHERE card_count = 0) AS empty_shell_sets
      `),
      dbQuery<{ game_code: string; language: string; cnt: string }>(`
        SELECT game_code, language, COUNT(*) AS cnt
        FROM catalog.sets
        WHERE cover_image_path IS NULL OR cover_image_path = ''
        GROUP BY game_code, language
        ORDER BY COUNT(*) DESC, game_code, language
      `),
      dbQuery<{ calls_used: string; daily_limit: string; quota_date_utc: string }>(`
        SELECT calls_used, daily_limit, quota_date_utc::text
        FROM grading_intel.api_quota_ledger
        ORDER BY quota_date_utc DESC, updated_at DESC
        LIMIT 1
      `),
      dbQuery<{ raw_query: string; hits: string; last_seen: string }>(`
        SELECT raw_query, COUNT(*) AS hits, MAX(created_at)::text AS last_seen
        FROM telemetry.search_correction_events
        WHERE is_zero_result = TRUE AND promoted_to_slang_id IS NULL
        GROUP BY raw_query
        ORDER BY COUNT(*) DESC, MAX(created_at) DESC
        LIMIT 10
      `),
      dbQuery<{
        job_id: string;
        mode: string;
        source_type: string;
        status: string;
        created_by: string;
        created_at: string;
        finished_at: string | null;
      }>(`
        SELECT job_id::text, mode, source_type, status, created_by, created_at::text, finished_at::text
        FROM admin_ops.import_jobs
        ORDER BY created_at DESC
        LIMIT 5
      `),
      dbQuery<{
        log_id: string;
        actor: string;
        action: string;
        schema_name: string;
        table_name: string;
        record_pk: string;
        changed_fields: string[];
        reverted_by_log_id: string | null;
        created_at: string;
      }>(`
        SELECT log_id, actor, action, schema_name, table_name, record_pk,
               changed_fields, reverted_by_log_id, created_at::text
        FROM admin_ops.audit_logs
        ORDER BY log_id DESC
        LIMIT 10
      `),
    ]);

    const row = countsRes.rows[0] ?? {};
    const num = (k: string) => Number(row[k] ?? 0);

    return {
      dbConfigured: true,
      dbConnected: true,
      dbVersion: verRes.rows[0]?.version ?? null,
      dbError: null,
      schemasPresent,
      counts: {
        games: num("games"),
        sets: num("sets"),
        cards: num("cards"),
        cardVariants: num("card_variants"),
        searchAliases: num("search_aliases"),
        slangEntries: num("slang_entries"),
        externalSales: num("external_sales"),
        dailyRollups: num("daily_rollups"),
        priceSummaryCards: num("price_summary_cards"),
        priceSummaryPriced: num("price_summary_priced"),
        popSnapshots: num("pop_snapshots"),
        agencyFees: num("agency_fees"),
        psaQueuePending: num("psa_queue_pending"),
        activeOverrides: num("active_overrides"),
        totalAuditLogs: num("total_audit_logs"),
      },
      gaps: {
        missingSetCovers: num("missing_set_covers"),
        missingSetCoversByGameLang: missingCovRes.rows.map((r) => ({
          gameCode: r.game_code,
          language: r.language,
          count: Number(r.cnt),
        })),
        missingCardImages: num("missing_card_images"),
        emptyShellSets: num("empty_shell_sets"),
        priceSummaryLastUpdated: row.price_summary_last_updated ?? null,
      },
      psaQuotaToday: quotaRes.rows[0]
        ? {
            callsUsed: Number(quotaRes.rows[0].calls_used),
            dailyLimit: Number(quotaRes.rows[0].daily_limit),
            quotaDateUtc: quotaRes.rows[0].quota_date_utc,
          }
        : null,
      topZeroResultQueries: zeroQueryRes.rows.map((r) => ({
        rawQuery: r.raw_query,
        hits: Number(r.hits),
        lastSeen: r.last_seen,
      })),
      recentImportJobs: jobsRes.rows.map((r) => ({
        jobId: r.job_id,
        mode: r.mode,
        sourceType: r.source_type,
        status: r.status,
        createdBy: r.created_by,
        createdAt: r.created_at,
        finishedAt: r.finished_at,
      })),
      recentAuditLogs: auditRes.rows.map((r) => ({
        logId: Number(r.log_id),
        actor: r.actor,
        action: r.action,
        target: `${r.schema_name}.${r.table_name}(${r.record_pk})`,
        changedFields: r.changed_fields ?? [],
        revertedByLogId: r.reverted_by_log_id != null ? Number(r.reverted_by_log_id) : null,
        createdAt: r.created_at,
      })),
    };
  } catch (error) {
    return {
      dbConfigured: true,
      dbConnected: false,
      dbVersion: null,
      dbError: formatDbErrorMessage(error),
      schemasPresent: [],
      counts: EMPTY_COUNTS,
      gaps: {
        missingSetCovers: 0,
        missingSetCoversByGameLang: [],
        missingCardImages: 0,
        emptyShellSets: 0,
        priceSummaryLastUpdated: null,
      },
      psaQuotaToday: null,
      topZeroResultQueries: [],
      recentImportJobs: [],
      recentAuditLogs: [],
    };
  }
}
