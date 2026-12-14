import "server-only";
import crypto from "node:crypto";
import { recordAuditLog } from "./audit";
import { dbQuery, withTransaction } from "./db";
import {
  buildWebhookPayload,
  computeSlaStatus,
  generateCollectorToken,
  hashCollectorToken,
  maskSecretUrl,
  type AlertChannelType,
  type AlertSeverity,
} from "./pipelines-core";

export interface PipelineSourceView {
  source_key: string;
  display_name: string;
  description: string | null;
  domain: string;
  execution_mode: string;
  schedule_enabled: boolean;
  schedule_type: string;
  run_time_hhmm: string | null;
  interval_minutes: number | null;
  timezone: string;
  gate_policy: string;
  rate_limit_rpm: number;
  concurrency_slot: string;
  sla_freshness_hours: number;
  breaker_config_json: Record<string, unknown>;
  source_config_json: Record<string, unknown>;
  checkpoint_json: Record<string, unknown>;
  collector_token_hint: string | null;
  consecutive_failures: number;
  circuit_state: string;
  circuit_opened_at: string | null;
  circuit_reason: string | null;
  last_run_id: string | null;
  last_run_status: string | null;
  last_run_at: string | null;
  last_success_at: string | null;
  next_run_at: string | null;
  updated_by: string;
  updated_at: string;
  sla: ReturnType<typeof computeSlaStatus>;
  recent_runs: Array<{ run_id: string; status: string; created_at: string }>;
}

export async function getPipelinesOverview() {
  const [workersRes, sourcesRes, recentRunsRes, statsRes, alertsRes, quotaRes] = await Promise.all([
    dbQuery<Record<string, unknown>>(`
      SELECT worker_id, hostname, pid, version, capabilities,
             max_concurrency, active_runs,
             CASE
               WHEN status = 'online' AND last_heartbeat_at < NOW() - INTERVAL '60 seconds' THEN 'offline'
               ELSE status
             END AS live_status,
             last_heartbeat_at::text, started_at::text
      FROM admin_ops.worker_nodes
      ORDER BY last_heartbeat_at DESC
    `),
    dbQuery<Record<string, unknown>>(`
      SELECT source_key, display_name, description, domain, execution_mode,
             schedule_enabled, schedule_type, run_time_hhmm, interval_minutes, timezone,
             gate_policy, rate_limit_rpm, concurrency_slot, sla_freshness_hours,
             breaker_config_json, source_config_json, checkpoint_json,
             collector_token_hint, consecutive_failures, circuit_state,
             circuit_opened_at::text, circuit_reason,
             last_run_id::text, last_run_status, last_run_at::text,
             last_success_at::text, next_run_at::text, updated_by, updated_at::text
      FROM admin_ops.pipeline_sources
      ORDER BY CASE domain WHEN 'fx' THEN 1 WHEN 'price' THEN 2 WHEN 'catalog' THEN 3 WHEN 'grading' THEN 4 ELSE 5 END, source_key
    `),
    dbQuery<{ source_key: string; run_id: string; status: string; created_at: string }>(`
      SELECT source_key, run_id::text, status, created_at::text
      FROM (
        SELECT source_key, run_id, status, created_at,
               ROW_NUMBER() OVER (PARTITION BY source_key ORDER BY created_at DESC) AS rn
        FROM admin_ops.pipeline_runs
      ) t
      WHERE rn <= 7
      ORDER BY source_key, created_at ASC
    `),
    dbQuery<Record<string, number>>(`
      SELECT
        COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')::int AS runs_24h,
        COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours' AND status IN ('succeeded', 'partial'))::int AS succeeded_24h,
        COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours' AND status = 'failed')::int AS failed_24h,
        COUNT(*) FILTER (WHERE status = 'running')::int AS running_now,
        COUNT(*) FILTER (WHERE status = 'queued')::int AS queued_now,
        COUNT(*) FILTER (WHERE status = 'awaiting_approval')::int AS awaiting_approval_now
      FROM admin_ops.pipeline_runs
    `),
    dbQuery<Record<string, number>>(`
      SELECT
        COUNT(*) FILTER (WHERE status = 'firing' AND severity = 'P0')::int AS firing_p0,
        COUNT(*) FILTER (WHERE status = 'firing' AND severity = 'P1')::int AS firing_p1,
        COUNT(*) FILTER (WHERE status = 'firing' AND severity = 'P2')::int AS firing_p2,
        COUNT(*) FILTER (WHERE status = 'firing')::int AS firing_total
      FROM admin_ops.alert_events
    `),
    dbQuery<Record<string, unknown>>(`
      SELECT quota_date_utc::text AS quota_date, provider AS api_provider,
             calls_used, daily_limit, updated_at::text AS last_call_at
      FROM grading_intel.api_quota_ledger
      ORDER BY quota_date_utc DESC, provider ASC
      LIMIT 12
    `).catch(() => ({ rows: [] as Record<string, unknown>[] })),
  ]);

  const recentBySource = new Map<string, Array<{ run_id: string; status: string; created_at: string }>>();
  for (const r of recentRunsRes.rows) {
    const arr = recentBySource.get(r.source_key) ?? [];
    arr.push({ run_id: r.run_id, status: r.status, created_at: r.created_at });
    recentBySource.set(r.source_key, arr);
  }

  const sources: PipelineSourceView[] = sourcesRes.rows.map((s) => {
    const skey = String(s.source_key);
    return {
      source_key: skey,
      display_name: String(s.display_name),
      description: (s.description as string | null) ?? null,
      domain: String(s.domain),
      execution_mode: String(s.execution_mode),
      schedule_enabled: Boolean(s.schedule_enabled),
      schedule_type: String(s.schedule_type),
      run_time_hhmm: (s.run_time_hhmm as string | null) ?? null,
      interval_minutes: s.interval_minutes != null ? Number(s.interval_minutes) : null,
      timezone: String(s.timezone ?? "Asia/Hong_Kong"),
      gate_policy: String(s.gate_policy),
      rate_limit_rpm: Number(s.rate_limit_rpm ?? 30),
      concurrency_slot: String(s.concurrency_slot ?? "network_api"),
      sla_freshness_hours: Number(s.sla_freshness_hours ?? 24),
      breaker_config_json: (s.breaker_config_json as Record<string, unknown>) ?? {},
      source_config_json: (s.source_config_json as Record<string, unknown>) ?? {},
      checkpoint_json: (s.checkpoint_json as Record<string, unknown>) ?? {},
      collector_token_hint: (s.collector_token_hint as string | null) ?? null,
      consecutive_failures: Number(s.consecutive_failures ?? 0),
      circuit_state: String(s.circuit_state ?? "closed"),
      circuit_opened_at: (s.circuit_opened_at as string | null) ?? null,
      circuit_reason: (s.circuit_reason as string | null) ?? null,
      last_run_id: (s.last_run_id as string | null) ?? null,
      last_run_status: (s.last_run_status as string | null) ?? null,
      last_run_at: (s.last_run_at as string | null) ?? null,
      last_success_at: (s.last_success_at as string | null) ?? null,
      next_run_at: (s.next_run_at as string | null) ?? null,
      updated_by: String(s.updated_by ?? "system"),
      updated_at: String(s.updated_at),
      sla: computeSlaStatus({
        scheduleEnabled: Boolean(s.schedule_enabled),
        circuitState: String(s.circuit_state ?? "closed"),
        lastSuccessAt: (s.last_success_at as string | null) ?? null,
        slaFreshnessHours: Number(s.sla_freshness_hours ?? 24),
      }),
      recent_runs: recentBySource.get(skey) ?? [],
    };
  });

  const stats = statsRes.rows[0] ?? {
    runs_24h: 0,
    succeeded_24h: 0,
    failed_24h: 0,
    running_now: 0,
    queued_now: 0,
    awaiting_approval_now: 0,
  };
  const alerts = alertsRes.rows[0] ?? { firing_p0: 0, firing_p1: 0, firing_p2: 0, firing_total: 0 };
  const onlineWorkers = workersRes.rows.filter((w) => w.live_status === "online").length;

  return {
    summary: {
      online_workers: onlineWorkers,
      total_workers: workersRes.rows.length,
      ...stats,
      success_rate_24h:
        stats.runs_24h > 0 ? Number(((stats.succeeded_24h / stats.runs_24h) * 100).toFixed(1)) : 100,
      ...alerts,
    },
    workers: workersRes.rows,
    sources,
    quotas: quotaRes.rows,
  };
}

export async function updatePipelineSource(
  sourceKey: string,
  patch: {
    schedule_enabled?: boolean;
    schedule_type?: string;
    run_time_hhmm?: string | null;
    interval_minutes?: number | null;
    timezone?: string;
    gate_policy?: string;
    rate_limit_rpm?: number;
    sla_freshness_hours?: number;
    breaker_config_json?: Record<string, unknown>;
    source_config_json?: Record<string, unknown>;
    reset_circuit?: boolean;
    reset_checkpoint?: boolean;
  },
  actor: string,
) {
  return withTransaction(async (client) => {
    const existingRes = await client.query<Record<string, unknown>>(
      `SELECT * FROM admin_ops.pipeline_sources WHERE source_key = $1`,
      [sourceKey],
    );
    const cur = existingRes.rows[0];
    if (!cur) throw new Error(`未找到数据源：${sourceKey}`);

    const scheduleEnabled =
      patch.schedule_enabled !== undefined ? Boolean(patch.schedule_enabled) : Boolean(cur.schedule_enabled);
    const scheduleType = patch.schedule_type ?? String(cur.schedule_type);
    const runTimeHhmm =
      patch.run_time_hhmm !== undefined ? patch.run_time_hhmm : (cur.run_time_hhmm as string | null);
    const intervalMinutes =
      patch.interval_minutes !== undefined
        ? patch.interval_minutes
        : (cur.interval_minutes as number | null);
    const timezone = patch.timezone ?? String(cur.timezone);
    const gatePolicy = patch.gate_policy ?? String(cur.gate_policy);
    const rateLimitRpm = Math.max(1, Number(patch.rate_limit_rpm ?? cur.rate_limit_rpm ?? 30));
    const slaHours = Math.max(1, Number(patch.sla_freshness_hours ?? cur.sla_freshness_hours ?? 24));
    const breakerCfg = patch.breaker_config_json ?? (cur.breaker_config_json as Record<string, unknown>);
    const sourceCfg = patch.source_config_json ?? (cur.source_config_json as Record<string, unknown>);

    await client.query(
      `
      UPDATE admin_ops.pipeline_sources
      SET schedule_enabled = $2,
          schedule_type = $3,
          run_time_hhmm = $4,
          interval_minutes = $5,
          timezone = $6,
          gate_policy = $7,
          rate_limit_rpm = $8,
          sla_freshness_hours = $9,
          breaker_config_json = $10::jsonb,
          source_config_json = $11::jsonb,
          circuit_state = CASE WHEN $12 THEN 'closed' ELSE circuit_state END,
          circuit_reason = CASE WHEN $12 THEN NULL ELSE circuit_reason END,
          consecutive_failures = CASE WHEN $12 THEN 0 ELSE consecutive_failures END,
          checkpoint_json = CASE WHEN $13 THEN '{}'::jsonb ELSE checkpoint_json END,
          updated_by = $14,
          updated_at = NOW()
      WHERE source_key = $1
      `,
      [
        sourceKey,
        scheduleEnabled,
        scheduleType,
        runTimeHhmm,
        intervalMinutes,
        timezone,
        gatePolicy,
        rateLimitRpm,
        slaHours,
        JSON.stringify(breakerCfg),
        JSON.stringify(sourceCfg),
        Boolean(patch.reset_circuit),
        Boolean(patch.reset_checkpoint),
        actor,
      ],
    );

    // Keep fx_sync_schedules bidirectionally synced for fx_official
    if (sourceKey === "fx_official") {
      await client.query(
        `
        UPDATE admin_ops.fx_sync_schedules
        SET enabled = $1,
            run_time_hhmm = COALESCE($2, run_time_hhmm),
            timezone = $3,
            source_provider = COALESCE($4, source_provider),
            auto_refresh_summary = COALESCE($5, auto_refresh_summary),
            updated_by = $6,
            updated_at = NOW()
        WHERE schedule_id = 1
        `,
        [
          scheduleEnabled,
          runTimeHhmm,
          timezone,
          typeof sourceCfg.source_provider === "string" ? sourceCfg.source_provider : null,
          typeof sourceCfg.auto_refresh_summary === "boolean"
            ? sourceCfg.auto_refresh_summary
            : null,
          actor,
        ],
      );
    }

    await recordAuditLog(client, {
      actor,
      action: "update",
      schemaName: "admin_ops",
      tableName: "pipeline_sources",
      recordPk: sourceKey,
      beforeJson: {
        schedule_enabled: cur.schedule_enabled,
        run_time_hhmm: cur.run_time_hhmm,
        gate_policy: cur.gate_policy,
        circuit_state: cur.circuit_state,
      },
      afterJson: {
        schedule_enabled: scheduleEnabled,
        run_time_hhmm: runTimeHhmm,
        gate_policy: gatePolicy,
        reset_circuit: Boolean(patch.reset_circuit),
      },
      changedFields: Object.keys(patch),
      note: patch.reset_circuit ? "解除熔断并更新调度配置" : "更新数据源调度/熔断配置",
    });
  });
}

export async function rotateSourceCollectorToken(sourceKey: string, actor: string) {
  const { plainToken, tokenHash, tokenHint } = generateCollectorToken();
  const res = await dbQuery(
    `
    UPDATE admin_ops.pipeline_sources
    SET collector_token_hash = $2,
        collector_token_hint = $3,
        updated_by = $4,
        updated_at = NOW()
    WHERE source_key = $1
    RETURNING source_key
    `,
    [sourceKey, tokenHash, tokenHint, actor],
  );
  if (res.rowCount === 0) throw new Error(`未找到数据源：${sourceKey}`);
  return { source_key: sourceKey, token: plainToken, token_hint: tokenHint };
}

export async function verifyCollectorToken(rawToken: string | null): Promise<{
  source_key: string;
} | null> {
  if (!rawToken || !rawToken.trim()) return null;
  const hash = hashCollectorToken(rawToken);
  const res = await dbQuery<{ source_key: string }>(
    `SELECT source_key FROM admin_ops.pipeline_sources WHERE collector_token_hash = $1 LIMIT 1`,
    [hash],
  );
  return res.rows[0] ?? null;
}

export async function enqueuePipelineRun(params: {
  sourceKey: string;
  triggerType: "manual" | "retry" | "external_push" | "watch_dir";
  triggeredBy: string;
  parentRunId?: string | null;
  paramsJson?: Record<string, unknown>;
  artifactPath?: string | null;
  artifactSha256?: string | null;
  inheritCheckpoint?: Record<string, unknown> | null;
  priority?: number;
}) {
  const runId = crypto.randomUUID();
  let checkpoint = params.inheritCheckpoint ?? null;
  if (!checkpoint) {
    const s = await dbQuery<{ checkpoint_json: Record<string, unknown> }>(
      `SELECT checkpoint_json FROM admin_ops.pipeline_sources WHERE source_key = $1`,
      [params.sourceKey],
    );
    if (s.rowCount === 0) throw new Error(`未找到数据源：${params.sourceKey}`);
    checkpoint = s.rows[0]?.checkpoint_json ?? {};
  }

  await dbQuery(
    `
    INSERT INTO admin_ops.pipeline_runs (
      run_id, source_key, trigger_type, triggered_by, parent_run_id,
      priority, status, current_stage, params_json, checkpoint_json,
      artifact_path, artifact_sha256
    )
    VALUES (
      $1::uuid, $2, $3, $4, $5::uuid,
      $6, 'queued', 'collect', $7::jsonb, $8::jsonb,
      $9, $10
    )
    `,
    [
      runId,
      params.sourceKey,
      params.triggerType,
      params.triggeredBy,
      params.parentRunId ?? null,
      params.priority ?? 60,
      JSON.stringify(params.paramsJson ?? {}),
      JSON.stringify(checkpoint ?? {}),
      params.artifactPath ?? null,
      params.artifactSha256 ?? null,
    ],
  );
  return runId;
}

export async function listPipelineRuns(filters: {
  sourceKey?: string;
  status?: string;
  triggerType?: string;
  limit: number;
  offset: number;
}) {
  const where: string[] = [];
  const args: unknown[] = [];
  if (filters.sourceKey) {
    args.push(filters.sourceKey);
    where.push(`r.source_key = $${args.length}`);
  }
  if (filters.status) {
    args.push(filters.status);
    where.push(`r.status = $${args.length}`);
  }
  if (filters.triggerType) {
    args.push(filters.triggerType);
    where.push(`r.trigger_type = $${args.length}`);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";

  const countRes = await dbQuery<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM admin_ops.pipeline_runs r ${whereSql}`,
    args,
  );
  args.push(filters.limit, filters.offset);
  const rowsRes = await dbQuery<Record<string, unknown>>(
    `
    SELECT r.run_id::text, r.source_key, s.display_name AS source_name, s.domain,
           r.trigger_type, r.triggered_by, r.parent_run_id::text, r.status,
           r.current_stage, r.cancel_requested, r.force_override_locked,
           r.worker_id, r.retry_count, r.progress_pct,
           r.params_json, r.metrics_json, r.diff_summary_json, r.qa_report_json,
           r.artifact_path, r.approval_reason, r.approved_by, r.approved_at::text,
           r.error_message, r.rolled_back_by, r.rolled_back_at::text,
           r.created_at::text, r.started_at::text, r.finished_at::text
    FROM admin_ops.pipeline_runs r
    JOIN admin_ops.pipeline_sources s ON s.source_key = r.source_key
    ${whereSql}
    ORDER BY r.created_at DESC
    LIMIT $${args.length - 1} OFFSET $${args.length}
    `,
    args,
  );
  return {
    total: countRes.rows[0]?.total ?? 0,
    items: rowsRes.rows,
  };
}

export async function getPipelineRunDetail(runId: string, logLevel?: string) {
  const [runRes, stagesRes, logsRes, itemsRes] = await Promise.all([
    dbQuery<Record<string, unknown>>(
      `
      SELECT r.run_id::text, r.source_key, s.display_name AS source_name, s.domain,
             s.gate_policy, r.trigger_type, r.triggered_by, r.parent_run_id::text,
             r.status, r.current_stage, r.cancel_requested, r.force_override_locked,
             r.worker_id, r.lease_expires_at::text, r.retry_count, r.progress_pct,
             r.params_json, r.metrics_json, r.checkpoint_json,
             r.diff_summary_json, r.qa_report_json, r.artifact_path, r.artifact_sha256,
             r.approval_reason, r.approved_by, r.approved_at::text,
             r.error_message, r.rolled_back_by, r.rolled_back_at::text,
             r.created_at::text, r.started_at::text, r.finished_at::text
      FROM admin_ops.pipeline_runs r
      JOIN admin_ops.pipeline_sources s ON s.source_key = r.source_key
      WHERE r.run_id = $1::uuid
      `,
      [runId],
    ),
    dbQuery<Record<string, unknown>>(
      `
      SELECT stage_id, stage_name, status, records_in, records_out, records_error,
             duration_ms, summary_json, started_at::text, finished_at::text
      FROM admin_ops.pipeline_run_stages
      WHERE run_id = $1::uuid
      ORDER BY CASE stage_name
        WHEN 'collect' THEN 1
        WHEN 'stage' THEN 2
        WHEN 'diff_gate' THEN 3
        WHEN 'load' THEN 4
        WHEN 'post_hook' THEN 5
        WHEN 'qa' THEN 6
        ELSE 7
      END
      `,
      [runId],
    ),
    dbQuery<Record<string, unknown>>(
      `
      SELECT log_id, stage_name, level, event_code, message, context_json, created_at::text
      FROM admin_ops.pipeline_run_logs
      WHERE run_id = $1::uuid
        ${logLevel && ["INFO", "WARN", "ERROR"].includes(logLevel) ? "AND level = $2" : ""}
      ORDER BY log_id DESC
      LIMIT 200
      `,
      logLevel && ["INFO", "WARN", "ERROR"].includes(logLevel) ? [runId, logLevel] : [runId],
    ),
    dbQuery<Record<string, unknown>>(
      `
      SELECT item_id, target_schema, target_table, record_pk, canonical_id,
             item_type, before_json, after_json, reason, resolution_status,
             resolved_by, resolved_at::text, raw_payload_ref, created_at::text
      FROM admin_ops.pipeline_data_items
      WHERE run_id = $1::uuid
      ORDER BY item_id DESC
      LIMIT 150
      `,
      [runId],
    ),
  ]);

  if (!runRes.rows[0]) return null;
  return {
    run: runRes.rows[0],
    stages: stagesRes.rows,
    logs: logsRes.rows.reverse(),
    items: itemsRes.rows,
  };
}

export async function approvePipelineRun(
  runId: string,
  actor: string,
  forceOverrideLocked: boolean,
) {
  return withTransaction(async (client) => {
    const res = await client.query<Record<string, unknown>>(
      `
      UPDATE admin_ops.pipeline_runs
      SET status = 'approved',
          force_override_locked = $2,
          approved_by = $3,
          approved_at = NOW()
      WHERE run_id = $1::uuid
        AND status = 'awaiting_approval'
      RETURNING run_id::text, source_key
      `,
      [runId, forceOverrideLocked, actor],
    );
    if (res.rowCount === 0) {
      throw new Error("仅 awaiting_approval 状态的批次可执行批准迁入");
    }
    await client.query(
      `
      INSERT INTO admin_ops.pipeline_run_logs (run_id, stage_name, level, event_code, message)
      VALUES ($1::uuid, 'diff_gate', 'INFO', 'RUN_APPROVED', $2)
      `,
      [
        runId,
        `管理员 ${actor} 已批准迁入（force_override_locked=${forceOverrideLocked}），交由 Worker 续跑 Stage 4-6`,
      ],
    );
    await recordAuditLog(client, {
      actor,
      action: "pipeline_approve",
      schemaName: "admin_ops",
      tableName: "pipeline_runs",
      recordPk: runId,
      beforeJson: { status: "awaiting_approval" },
      afterJson: { status: "approved", force_override_locked: forceOverrideLocked },
      changedFields: ["status", "approved_by", "force_override_locked"],
      note: "审批放行采集批次",
    });
    return res.rows[0];
  });
}

export async function rejectPipelineRun(runId: string, actor: string, note?: string) {
  const res = await dbQuery(
    `
    UPDATE admin_ops.pipeline_runs
    SET status = 'cancelled',
        error_message = $2,
        finished_at = NOW()
    WHERE run_id = $1::uuid
      AND status IN ('awaiting_approval', 'queued')
    RETURNING run_id::text
    `,
    [runId, note?.trim() || `管理员 ${actor} 驳回并丢弃暂存批次`],
  );
  if (res.rowCount === 0) throw new Error("仅待审批或排队中的批次可驳回");
  await dbQuery(
    `
    INSERT INTO admin_ops.pipeline_run_logs (run_id, stage_name, level, event_code, message)
    VALUES ($1::uuid, 'diff_gate', 'WARN', 'RUN_REJECTED', $2)
    `,
    [runId, note?.trim() || `管理员 ${actor} 驳回该批次`],
  );
}

export async function cancelPipelineRun(runId: string, actor: string) {
  const res = await dbQuery<{ status: string }>(
    `SELECT status FROM admin_ops.pipeline_runs WHERE run_id = $1::uuid`,
    [runId],
  );
  const st = res.rows[0]?.status;
  if (!st) throw new Error("批次不存在");
  if (st === "queued" || st === "awaiting_approval" || st === "approved") {
    await dbQuery(
      `
      UPDATE admin_ops.pipeline_runs
      SET status = 'cancelled',
          cancel_requested = TRUE,
          error_message = $2,
          finished_at = NOW()
      WHERE run_id = $1::uuid
      `,
      [runId, `管理员 ${actor} 取消任务`],
    );
    return { mode: "immediate_cancelled" };
  }
  if (st === "running") {
    await dbQuery(
      `UPDATE admin_ops.pipeline_runs SET cancel_requested = TRUE WHERE run_id = $1::uuid`,
      [runId],
    );
    await dbQuery(
      `
      INSERT INTO admin_ops.pipeline_run_logs (run_id, stage_name, level, event_code, message)
      VALUES ($1::uuid, 'collect', 'WARN', 'CANCEL_REQUESTED', $2)
      `,
      [runId, `管理员 ${actor} 下发优雅取消信号，等待 Worker 落盘断点后停止`],
    );
    return { mode: "cancel_signal_sent" };
  }
  throw new Error(`当前状态 (${st}) 不支持取消`);
}

export async function retryPipelineRunFromCheckpoint(runId: string, actor: string) {
  const prevRes = await dbQuery<Record<string, unknown>>(
    `
    SELECT source_key, params_json, checkpoint_json, artifact_path, artifact_sha256
    FROM admin_ops.pipeline_runs
    WHERE run_id = $1::uuid
    `,
    [runId],
  );
  const prev = prevRes.rows[0];
  if (!prev) throw new Error("原批次不存在");
  return enqueuePipelineRun({
    sourceKey: String(prev.source_key),
    triggerType: "retry",
    triggeredBy: actor,
    parentRunId: runId,
    paramsJson: (prev.params_json as Record<string, unknown>) ?? {},
    inheritCheckpoint: (prev.checkpoint_json as Record<string, unknown>) ?? {},
    artifactPath: (prev.artifact_path as string | null) ?? null,
    artifactSha256: (prev.artifact_sha256 as string | null) ?? null,
    priority: 75,
  });
}

export async function rollbackPipelineRun(runId: string, actor: string) {
  return withTransaction(async (client) => {
    const runRes = await client.query<Record<string, unknown>>(
      `
      SELECT run_id::text, source_key, status
      FROM admin_ops.pipeline_runs
      WHERE run_id = $1::uuid
      FOR UPDATE
      `,
      [runId],
    );
    const run = runRes.rows[0];
    if (!run) throw new Error("批次不存在");
    if (!["succeeded", "partial"].includes(String(run.status))) {
      throw new Error(`仅 succeeded / partial 状态批次可执行按批回滚（当前：${run.status}）`);
    }

    // 1. Delete append-only lineage rows tagged with ingest_run_id
    const delSales = await client.query(
      `DELETE FROM price_engine.owned_external_sales WHERE ingest_run_id = $1::uuid`,
      [runId],
    );
    const delCharts = await client.query(
      `DELETE FROM price_engine.owned_external_chart_history WHERE ingest_run_id = $1::uuid`,
      [runId],
    );
    const delLicensed = await client.query(
      `DELETE FROM price_engine.licensed_history_cache WHERE ingest_run_id = $1::uuid`,
      [runId],
    );
    const delPop = await client.query(
      `DELETE FROM grading_intel.card_population_snapshots WHERE ingest_run_id = $1::uuid`,
      [runId],
    );
    const delSnap = await client.query(
      `DELETE FROM catalog.market_snapshots WHERE ingest_run_id = $1::uuid`,
      [runId],
    );

    // 2. Restore overwrite-type rows recorded in pipeline_data_items (fx_daily_rates / catalog.cards)
    const itemsRes = await client.query<Record<string, unknown>>(
      `
      SELECT target_schema, target_table, record_pk, item_type, before_json, after_json
      FROM admin_ops.pipeline_data_items
      WHERE run_id = $1::uuid
        AND item_type IN ('update_diff', 'insert_sample')
      ORDER BY item_id DESC
      `,
      [runId],
    );

    let fxRestored = 0;
    let fxDeleted = 0;
    let cardsRestored = 0;
    let cardsDeleted = 0;
    let setsRestored = 0;
    let setsDeleted = 0;
    const allowedCardFields = new Set([
      "set_code",
      "name_tc",
      "name_sc",
      "name_jp",
      "name_en",
      "card_number",
      "sort_number",
      "rarity",
      "card_type",
      "illustrator",
      "image_path",
      "concept_id",
    ]);
    const allowedSetFields = new Set([
      "series_era",
      "set_name_primary",
      "set_name_jp",
      "set_name_en",
      "set_name_sc",
      "set_name_tc",
      "release_date",
      "release_year",
      "printed_total",
      "max_card_number",
      "release_group",
      "cover_image_path",
      "symbol_image_path",
    ]);

    for (const item of itemsRes.rows) {
      const target = `${item.target_schema}.${item.target_table}`;
      const before = item.before_json as Record<string, unknown> | null;
      const after = item.after_json as Record<string, unknown> | null;

      if (target === "price_engine.fx_daily_rates") {
        const [rateDate, baseCcy, quoteCcy] = String(item.record_pk).split(":");
        if (item.item_type === "update_diff" && before && before.rate) {
          await client.query(
            `
            UPDATE price_engine.fx_daily_rates
            SET rate = $4, source_code = COALESCE($5, source_code), captured_at = NOW()
            WHERE rate_date = $1::date AND base_currency = $2 AND quote_currency = $3
            `,
            [rateDate, baseCcy, quoteCcy || "HKD", before.rate, before.source_code ?? null],
          );
          fxRestored += 1;
        } else if (item.item_type === "insert_sample" && rateDate && baseCcy) {
          await client.query(
            `
            DELETE FROM price_engine.fx_daily_rates
            WHERE rate_date = $1::date AND base_currency = $2 AND quote_currency = $3
              AND last_ingest_run_id = $4::uuid
            `,
            [rateDate, baseCcy, quoteCcy || "HKD", runId],
          );
          fxDeleted += 1;
        }
      } else if (target === "catalog.cards") {
        if (item.item_type === "update_diff" && before && after) {
          const entries = Object.entries(before).filter(([k]) => allowedCardFields.has(k));
          if (entries.length > 0) {
            const sets = entries.map(([k], idx) => `${k} = $${idx + 2}`).join(", ");
            await client.query(
              `UPDATE catalog.cards SET ${sets}, updated_at = NOW() WHERE canonical_id = $1`,
              [String(item.record_pk), ...entries.map(([, v]) => v)],
            );
            cardsRestored += 1;
          }
        } else if (item.item_type === "insert_sample") {
          const d = await client.query(
            `DELETE FROM catalog.cards WHERE canonical_id = $1 AND last_ingest_run_id = $2::uuid`,
            [String(item.record_pk), runId],
          );
          cardsDeleted += d.rowCount ?? 0;
        }
      } else if (target === "catalog.sets") {
        if (item.item_type === "update_diff" && before && after) {
          const entries = Object.entries(before).filter(([k]) => allowedSetFields.has(k));
          if (entries.length > 0) {
            const sets = entries.map(([k], idx) => `${k} = $${idx + 2}`).join(", ");
            await client.query(
              `UPDATE catalog.sets SET ${sets}, updated_at = NOW() WHERE set_id = $1`,
              [String(item.record_pk), ...entries.map(([, v]) => v)],
            );
            setsRestored += 1;
          }
        } else if (item.item_type === "insert_sample") {
          const d = await client.query(
            `DELETE FROM catalog.sets WHERE set_id = $1 AND last_ingest_run_id = $2::uuid`,
            [String(item.record_pk), runId],
          );
          setsDeleted += d.rowCount ?? 0;
        }
      }
    }

    // 2B. Safety sweep for large catalog insert runs whose inserted cards/sets exceed pipeline_data_items cap
    const sweepCards = await client.query(
      `DELETE FROM catalog.cards WHERE last_ingest_run_id = $1::uuid`,
      [runId],
    );
    cardsDeleted += sweepCards.rowCount ?? 0;
    const sweepSets = await client.query(
      `DELETE FROM catalog.sets WHERE last_ingest_run_id = $1::uuid`,
      [runId],
    );
    setsDeleted += sweepSets.rowCount ?? 0;

    // 3. Refresh card_price_summary if pricing, fx, or catalog was touched
    const summaryNeedsRefresh =
      (delSales.rowCount ?? 0) > 0 ||
      (delCharts.rowCount ?? 0) > 0 ||
      (delLicensed.rowCount ?? 0) > 0 ||
      fxRestored > 0 ||
      fxDeleted > 0 ||
      cardsDeleted > 0 ||
      setsDeleted > 0;
    let refreshedSummary = 0;
    if (summaryNeedsRefresh) {
      const rf = await client.query<{ cards_summarized: string }>(
        `SELECT cards_summarized::text FROM price_engine.refresh_card_price_summary()`,
      );
      refreshedSummary = Number(rf.rows[0]?.cards_summarized ?? 0);
    }

    const rollbackSummary = {
      deleted_external_sales: delSales.rowCount ?? 0,
      deleted_chart_history: delCharts.rowCount ?? 0,
      deleted_licensed_cache: delLicensed.rowCount ?? 0,
      deleted_pop_snapshots: delPop.rowCount ?? 0,
      deleted_market_snapshots: delSnap.rowCount ?? 0,
      restored_fx_rates: fxRestored,
      deleted_fx_rates: fxDeleted,
      restored_cards: cardsRestored,
      deleted_cards: cardsDeleted,
      restored_sets: setsRestored,
      deleted_sets: setsDeleted,
      refreshed_card_price_summary: refreshedSummary,
    };

    await client.query(
      `
      UPDATE admin_ops.pipeline_runs
      SET status = 'rolled_back',
          rolled_back_by = $2,
          rolled_back_at = NOW(),
          metrics_json = metrics_json || jsonb_build_object('rollback_summary', $3::jsonb)
      WHERE run_id = $1::uuid
      `,
      [runId, actor, JSON.stringify(rollbackSummary)],
    );
    await client.query(
      `
      INSERT INTO admin_ops.pipeline_run_logs (run_id, stage_name, level, event_code, message, context_json)
      VALUES ($1::uuid, 'qa', 'WARN', 'RUN_ROLLED_BACK', $2, $3::jsonb)
      `,
      [runId, `管理员 ${actor} 已按批次执行一键回滚`, JSON.stringify(rollbackSummary)],
    );
    await recordAuditLog(client, {
      actor,
      action: "pipeline_rollback",
      schemaName: "admin_ops",
      tableName: "pipeline_runs",
      recordPk: runId,
      beforeJson: { status: run.status },
      afterJson: { status: "rolled_back", ...rollbackSummary },
      changedFields: ["status", "rolled_back_by", "rolled_back_at"],
      note: `按 run_id 一键回滚批次 (${run.source_key})`,
    });

    return rollbackSummary;
  });
}

export async function resolvePipelineDataItem(
  itemId: number,
  resolution: "accepted" | "rejected",
  actor: string,
) {
  return withTransaction(async (client) => {
    const res = await client.query<Record<string, unknown>>(
      `
      SELECT item_id, target_schema, target_table, record_pk, item_type
      FROM admin_ops.pipeline_data_items
      WHERE item_id = $1
      FOR UPDATE
      `,
      [itemId],
    );
    const item = res.rows[0];
    if (!item) throw new Error("数据样本记录不存在");

    // If accepting a quarantined outlier sale, unmark is_outlier so it counts in benchmarks
    if (
      item.item_type === "outlier_quarantine" &&
      item.target_schema === "price_engine" &&
      item.target_table === "owned_external_sales"
    ) {
      await client.query(
        `
        UPDATE price_engine.owned_external_sales
        SET is_outlier = $2
        WHERE source_tx_id = $1
        `,
        [String(item.record_pk), resolution !== "accepted"],
      );
    }

    await client.query(
      `
      UPDATE admin_ops.pipeline_data_items
      SET resolution_status = $2,
          resolved_by = $3,
          resolved_at = NOW()
      WHERE item_id = $1
      `,
      [itemId, resolution, actor],
    );
  });
}

export async function listAlertChannels() {
  const res = await dbQuery<Record<string, unknown>>(`
    SELECT channel_id, name, channel_type, endpoint_url,
           (signing_secret IS NOT NULL AND signing_secret <> '') AS has_secret,
           min_severity, cooldown_minutes, notify_on_resolve, enabled,
           last_test_status, last_test_at::text, last_test_message,
           updated_by, updated_at::text
    FROM admin_ops.alert_channels
    ORDER BY channel_id ASC
  `);
  return res.rows.map((r) => ({
    ...r,
    endpoint_url_masked: maskSecretUrl(String(r.endpoint_url ?? "")),
    endpoint_url: undefined,
  }));
}

export async function testAlertChannel(channelId: number) {
  const res = await dbQuery<Record<string, unknown>>(
    `
    SELECT channel_id, name, channel_type, endpoint_url, signing_secret, extra_headers_json
    FROM admin_ops.alert_channels
    WHERE channel_id = $1
    `,
    [channelId],
  );
  const ch = res.rows[0];
  if (!ch) throw new Error("告警通道不存在");

  const channelType = String(ch.channel_type) as AlertChannelType;
  const secret = (ch.signing_secret as string | null) ?? null;
  const payload = buildWebhookPayload({
    channelType,
    severity: "P2",
    category: "test",
    title: `告警通道连通性测试（${ch.name}）`,
    message: "这是一条来自 ARTFCT Card-Intel 采集与迁入监控中心的测试告警，收到即表示 Webhook 配置有效。",
    sourceKey: "system_test",
    signingSecret: secret,
  });

  const bodyStr = JSON.stringify(payload);
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "User-Agent": "ARTFCT-CardIntel-Web/1.0",
    ...((ch.extra_headers_json as Record<string, string>) ?? {}),
  };
  if (secret && channelType === "custom_webhook") {
    const sig = crypto.createHmac("sha256", secret).update(bodyStr, "utf8").digest("hex");
    headers["X-ARTFCT-Signature-256"] = `sha256=${sig}`;
  }

  let ok = false;
  let msg = "";
  try {
    const resp = await fetch(String(ch.endpoint_url), {
      method: "POST",
      headers,
      body: bodyStr,
      signal: AbortSignal.timeout(10_000),
    });
    const text = (await resp.text()).slice(0, 300);
    ok = resp.ok;
    msg = ok ? `HTTP ${resp.status} OK${text ? ` · ${text}` : ""}` : `HTTP ${resp.status}: ${text}`;
  } catch (err) {
    msg = err instanceof Error ? err.message : String(err);
  }

  await dbQuery(
    `
    UPDATE admin_ops.alert_channels
    SET last_test_status = $2,
        last_test_at = NOW(),
        last_test_message = $3
    WHERE channel_id = $1
    `,
    [channelId, ok ? "success" : "failed", msg.slice(0, 500)],
  );
  return { ok, message: msg };
}

export async function listAlertEvents(filters: {
  status?: string;
  severity?: string;
  limit: number;
  offset: number;
}) {
  const where: string[] = [];
  const args: unknown[] = [];
  if (filters.status) {
    args.push(filters.status);
    where.push(`status = $${args.length}`);
  }
  if (filters.severity) {
    args.push(filters.severity);
    where.push(`severity = $${args.length}`);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const cnt = await dbQuery<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM admin_ops.alert_events ${whereSql}`,
    args,
  );
  args.push(filters.limit, filters.offset);
  const rows = await dbQuery<Record<string, unknown>>(
    `
    SELECT alert_id, dedup_key, severity, source_key, run_id::text, category,
           title, message, detail_json, status, webhook_delivery_json,
           acknowledged_by, acknowledged_at::text, fired_at::text,
           last_notified_at::text, resolved_at::text
    FROM admin_ops.alert_events
    ${whereSql}
    ORDER BY fired_at DESC
    LIMIT $${args.length - 1} OFFSET $${args.length}
    `,
    args,
  );
  return { total: cnt.rows[0]?.total ?? 0, items: rows.rows };
}

export async function getCardLineage(canonicalId: string) {
  const [cardRes, salesRes, popRes, itemsRes] = await Promise.all([
    dbQuery<Record<string, unknown>>(
      `
      SELECT c.canonical_id, c.last_ingest_run_id::text AS card_run_id, c.updated_at::text,
             r.source_key AS card_run_source, r.finished_at::text AS card_run_finished_at,
             r.status AS card_run_status
      FROM catalog.cards c
      LEFT JOIN admin_ops.pipeline_runs r ON r.run_id = c.last_ingest_run_id
      WHERE c.canonical_id = $1
      `,
      [canonicalId],
    ),
    dbQuery<Record<string, unknown>>(
      `
      SELECT s.source_platform, s.ingest_run_id::text AS run_id,
             COUNT(*)::int AS rows_count, MAX(s.ingested_at)::text AS last_ingested_at,
             r.status AS run_status, r.source_key
      FROM price_engine.owned_external_sales s
      LEFT JOIN admin_ops.pipeline_runs r ON r.run_id = s.ingest_run_id
      WHERE s.canonical_id = $1
      GROUP BY s.source_platform, s.ingest_run_id, r.status, r.source_key
      ORDER BY MAX(s.ingested_at) DESC
      LIMIT 10
      `,
      [canonicalId],
    ),
    dbQuery<Record<string, unknown>>(
      `
      SELECT p.grading_company, p.data_origin, p.ingest_run_id::text AS run_id,
             MAX(p.fetched_at)::text AS last_fetched_at,
             r.status AS run_status, r.source_key
      FROM grading_intel.card_population_snapshots p
      LEFT JOIN admin_ops.pipeline_runs r ON r.run_id = p.ingest_run_id
      WHERE p.canonical_id = $1
      GROUP BY p.grading_company, p.data_origin, p.ingest_run_id, r.status, r.source_key
      ORDER BY MAX(p.fetched_at) DESC
      LIMIT 10
      `,
      [canonicalId],
    ),
    dbQuery<Record<string, unknown>>(
      `
      SELECT item_id, run_id::text, target_schema, target_table, item_type,
             reason, resolution_status, created_at::text
      FROM admin_ops.pipeline_data_items
      WHERE canonical_id = $1
      ORDER BY created_at DESC
      LIMIT 15
      `,
      [canonicalId],
    ),
  ]);

  return {
    canonical_id: canonicalId,
    card_record: cardRes.rows[0] ?? null,
    sales_lineage: salesRes.rows,
    pop_lineage: popRes.rows,
    recent_pipeline_events: itemsRes.rows,
  };
}
