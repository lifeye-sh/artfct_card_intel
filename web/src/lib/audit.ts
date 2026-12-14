import "server-only";
import type { PoolClient } from "pg";
import { dbQuery, withTransaction } from "./db";
import {
  buildRollbackPlan,
  diffRecordFields,
  resolveAuditableTable,
  type AuditAction,
} from "./audit-core";

export interface AuditLogRow {
  log_id: number;
  actor: string;
  action: AuditAction;
  schema_name: string;
  table_name: string;
  record_pk: string;
  before_json: Record<string, unknown> | null;
  after_json: Record<string, unknown> | null;
  changed_fields: string[];
  note: string | null;
  reverted_by_log_id: number | null;
  created_at: string;
}

export interface ManualOverrideRow {
  schema_name: string;
  table_name: string;
  record_pk: string;
  field_name: string;
  locked_value: unknown;
  locked_by: string;
  locked_at: string;
  lock_reason: string | null;
}

export async function recordAuditLog(
  client: PoolClient,
  params: {
    actor: string;
    action: AuditAction;
    schemaName: string;
    tableName: string;
    recordPk: string;
    beforeJson: Record<string, unknown> | null;
    afterJson: Record<string, unknown> | null;
    changedFields: string[];
    note?: string | null;
  },
): Promise<number> {
  const res = await client.query<{ log_id: string }>(
    `
    INSERT INTO admin_ops.audit_logs (
      actor, action, schema_name, table_name, record_pk,
      before_json, after_json, changed_fields, note
    )
    VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::text[], $9)
    RETURNING log_id
    `,
    [
      params.actor,
      params.action,
      params.schemaName,
      params.tableName,
      params.recordPk,
      params.beforeJson ? JSON.stringify(params.beforeJson) : null,
      params.afterJson ? JSON.stringify(params.afterJson) : null,
      params.changedFields,
      params.note ?? null,
    ],
  );
  return Number(res.rows[0].log_id);
}

export async function upsertManualOverrides(
  client: PoolClient,
  params: {
    schemaName: string;
    tableName: string;
    recordPk: string;
    fields: Record<string, unknown>;
    actor: string;
    reason?: string;
  },
): Promise<number> {
  const entries = Object.entries(params.fields);
  if (entries.length === 0) return 0;
  for (const [fieldName, value] of entries) {
    await client.query(
      `
      INSERT INTO admin_ops.manual_overrides (
        schema_name, table_name, record_pk, field_name, locked_value, locked_by, lock_reason, locked_at
      )
      VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, NOW())
      ON CONFLICT (schema_name, table_name, record_pk, field_name) DO UPDATE SET
        locked_value = EXCLUDED.locked_value,
        locked_by    = EXCLUDED.locked_by,
        lock_reason  = EXCLUDED.lock_reason,
        locked_at    = NOW()
      `,
      [
        params.schemaName,
        params.tableName,
        params.recordPk,
        fieldName,
        JSON.stringify(value ?? null),
        params.actor,
        params.reason ?? "admin_manual_edit",
      ],
    );
  }
  return entries.length;
}

export async function auditedUpdateRecord(params: {
  actor: string;
  schemaName: string;
  tableName: string;
  pkValue: string | number;
  patch: Record<string, unknown>;
  action?: AuditAction;
  lockFields?: boolean;
  lockReason?: string;
  note?: string;
}): Promise<{
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  changedFields: string[];
  auditLogId: number | null;
  lockedCount: number;
}> {
  const config = resolveAuditableTable(params.schemaName, params.tableName);
  if (!config) {
    throw new Error(`表 ${params.schemaName}.${params.tableName} 不在允许编辑白名单内`);
  }
  const editable = new Set(config.editableColumns);
  const lockable = new Set(config.lockableColumns);
  const sanitizedEntries = Object.entries(params.patch).filter(([k]) => editable.has(k));
  if (sanitizedEntries.length === 0) {
    throw new Error("未提供任何允许修改的有效字段");
  }

  return withTransaction(async (client) => {
    const fqTable = `${config.schema}.${config.table}`;
    const existingRes = await client.query<Record<string, unknown>>(
      `SELECT * FROM ${fqTable} WHERE ${config.pkColumn} = $1 FOR UPDATE`,
      [params.pkValue],
    );
    if (existingRes.rowCount === 0) {
      throw new Error(`未找到目标记录 ${fqTable}(${config.pkColumn}=${String(params.pkValue)})`);
    }
    const before = existingRes.rows[0];

    const setClauses: string[] = [];
    const values: unknown[] = [];
    sanitizedEntries.forEach(([col, val], index) => {
      setClauses.push(`${col} = $${index + 1}`);
      values.push(val);
    });
    if ("updated_at" in before) {
      setClauses.push("updated_at = NOW()");
    }
    values.push(params.pkValue);

    const updatedRes = await client.query<Record<string, unknown>>(
      `UPDATE ${fqTable} SET ${setClauses.join(", ")} WHERE ${config.pkColumn} = $${values.length} RETURNING *`,
      values,
    );
    const after = updatedRes.rows[0];
    const changedFields = diffRecordFields(before, after);
    if (changedFields.length === 0) {
      return { before, after, changedFields: [], auditLogId: null, lockedCount: 0 };
    }

    const auditLogId = await recordAuditLog(client, {
      actor: params.actor,
      action: params.action ?? "update",
      schemaName: config.schema,
      tableName: config.table,
      recordPk: String(params.pkValue),
      beforeJson: before,
      afterJson: after,
      changedFields,
      note: params.note,
    });

    let lockedCount = 0;
    if (params.lockFields !== false) {
      const toLock: Record<string, unknown> = {};
      for (const f of changedFields) {
        if (lockable.has(f)) {
          toLock[f] = after[f];
        }
      }
      lockedCount = await upsertManualOverrides(client, {
        schemaName: config.schema,
        tableName: config.table,
        recordPk: String(params.pkValue),
        fields: toLock,
        actor: params.actor,
        reason: params.lockReason ?? params.action ?? "admin_manual_edit",
      });
    }

    return { before, after, changedFields, auditLogId, lockedCount };
  });
}

export async function rollbackAuditLogById(params: {
  logId: number;
  actor: string;
  note?: string;
}): Promise<{ rollbackLogId: number; target: string; restoredFields: string[] }> {
  return withTransaction(async (client) => {
    const logRes = await client.query<AuditLogRow>(
      `SELECT * FROM admin_ops.audit_logs WHERE log_id = $1 FOR UPDATE`,
      [params.logId],
    );
    if (logRes.rowCount === 0) {
      throw new Error(`未找到审计日志 #${params.logId}`);
    }
    const log = logRes.rows[0];
    const plan = buildRollbackPlan({
      action: log.action,
      schemaName: log.schema_name,
      tableName: log.table_name,
      recordPk: log.record_pk,
      beforeJson: log.before_json,
      changedFields: log.changed_fields ?? [],
      revertedByLogId: log.reverted_by_log_id ? Number(log.reverted_by_log_id) : null,
    });
    if (!plan.ok) {
      throw new Error(plan.error);
    }

    const { config, strategy, restorePatch } = plan;
    const fqTable = `${config.schema}.${config.table}`;
    let beforeRollback: Record<string, unknown> | null = null;
    let afterRollback: Record<string, unknown> | null = null;
    const restoredFields = Object.keys(restorePatch);

    if (strategy === "restore_fields") {
      const curRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM ${fqTable} WHERE (${config.pkColumn})::text = $1 FOR UPDATE`,
        [log.record_pk],
      );
      if (curRes.rowCount === 0) {
        throw new Error(`原目标记录 ${fqTable}(${log.record_pk}) 已被删除，无法按字段回滚`);
      }
      beforeRollback = curRes.rows[0];

      const entries = Object.entries(restorePatch);
      const setSql = entries.map(([col], i) => `${col} = $${i + 1}`);
      if ("updated_at" in beforeRollback) {
        setSql.push("updated_at = NOW()");
      }
      const vals = entries.map(([, v]) => v);
      vals.push(log.record_pk);

      const updRes = await client.query<Record<string, unknown>>(
        `UPDATE ${fqTable} SET ${setSql.join(", ")} WHERE (${config.pkColumn})::text = $${vals.length} RETURNING *`,
        vals,
      );
      afterRollback = updRes.rows[0];
    } else if (strategy === "delete_created") {
      const delRes = await client.query<Record<string, unknown>>(
        `DELETE FROM ${fqTable} WHERE (${config.pkColumn})::text = $1 RETURNING *`,
        [log.record_pk],
      );
      beforeRollback = delRes.rows[0] ?? null;
      afterRollback = null;
    } else if (strategy === "reinsert_deleted") {
      const cols = Object.keys(restorePatch);
      const placeholders = cols.map((_, i) => `$${i + 1}`);
      const insRes = await client.query<Record<string, unknown>>(
        `INSERT INTO ${fqTable} (${cols.join(", ")}) VALUES (${placeholders.join(", ")}) RETURNING *`,
        cols.map((c) => restorePatch[c]),
      );
      beforeRollback = null;
      afterRollback = insRes.rows[0] ?? null;
    }

    const rollbackLogId = await recordAuditLog(client, {
      actor: params.actor,
      action: "rollback",
      schemaName: log.schema_name,
      tableName: log.table_name,
      recordPk: log.record_pk,
      beforeJson: beforeRollback,
      afterJson: afterRollback,
      changedFields: restoredFields,
      note: params.note ?? `回滚审计日志 #${params.logId}`,
    });

    await client.query(
      `UPDATE admin_ops.audit_logs SET reverted_by_log_id = $1 WHERE log_id = $2`,
      [rollbackLogId, params.logId],
    );

    return {
      rollbackLogId,
      target: `${fqTable}(${log.record_pk})`,
      restoredFields,
    };
  });
}

export async function listAuditLogs(params: {
  action?: string;
  table?: string;
  recordPk?: string;
  limit?: number;
  offset?: number;
}): Promise<{ items: AuditLogRow[]; total: number }> {
  const where: string[] = [];
  const values: unknown[] = [];

  if (params.action?.trim()) {
    values.push(params.action.trim());
    where.push(`action = $${values.length}`);
  }
  if (params.table?.trim()) {
    values.push(`%${params.table.trim()}%`);
    where.push(`(schema_name || '.' || table_name) ILIKE $${values.length}`);
  }
  if (params.recordPk?.trim()) {
    values.push(`%${params.recordPk.trim()}%`);
    where.push(`record_pk ILIKE $${values.length}`);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const limit = Math.min(Math.max(params.limit ?? 50, 1), 200);
  const offset = Math.max(params.offset ?? 0, 0);

  const countRes = await dbQuery<{ cnt: string }>(
    `SELECT COUNT(*) AS cnt FROM admin_ops.audit_logs ${whereSql}`,
    values,
  );
  const rowsRes = await dbQuery<AuditLogRow>(
    `
    SELECT log_id, actor, action, schema_name, table_name, record_pk,
           before_json, after_json, changed_fields, note, reverted_by_log_id, created_at
    FROM admin_ops.audit_logs
    ${whereSql}
    ORDER BY log_id DESC
    LIMIT $${values.length + 1} OFFSET $${values.length + 2}
    `,
    [...values, limit, offset],
  );

  return {
    items: rowsRes.rows.map((r) => ({
      ...r,
      log_id: Number(r.log_id),
      reverted_by_log_id: r.reverted_by_log_id != null ? Number(r.reverted_by_log_id) : null,
    })),
    total: Number(countRes.rows[0]?.cnt ?? 0),
  };
}

export async function listManualOverrides(params: {
  table?: string;
  recordPk?: string;
  fieldName?: string;
  limit?: number;
  offset?: number;
}): Promise<{ items: ManualOverrideRow[]; total: number }> {
  const where: string[] = [];
  const values: unknown[] = [];

  if (params.table?.trim()) {
    values.push(`%${params.table.trim()}%`);
    where.push(`(schema_name || '.' || table_name) ILIKE $${values.length}`);
  }
  if (params.recordPk?.trim()) {
    values.push(`%${params.recordPk.trim()}%`);
    where.push(`record_pk ILIKE $${values.length}`);
  }
  if (params.fieldName?.trim()) {
    values.push(`%${params.fieldName.trim()}%`);
    where.push(`field_name ILIKE $${values.length}`);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const limit = Math.min(Math.max(params.limit ?? 50, 1), 300);
  const offset = Math.max(params.offset ?? 0, 0);

  const countRes = await dbQuery<{ cnt: string }>(
    `SELECT COUNT(*) AS cnt FROM admin_ops.manual_overrides ${whereSql}`,
    values,
  );
  const rowsRes = await dbQuery<ManualOverrideRow>(
    `
    SELECT schema_name, table_name, record_pk, field_name, locked_value, locked_by, locked_at, lock_reason
    FROM admin_ops.manual_overrides
    ${whereSql}
    ORDER BY locked_at DESC
    LIMIT $${values.length + 1} OFFSET $${values.length + 2}
    `,
    [...values, limit, offset],
  );

  return {
    items: rowsRes.rows,
    total: Number(countRes.rows[0]?.cnt ?? 0),
  };
}

export async function unlockManualOverrides(
  targets: Array<{ schemaName: string; tableName: string; recordPk: string; fieldName: string }>,
): Promise<number> {
  if (targets.length === 0) return 0;
  return withTransaction(async (client) => {
    let deleted = 0;
    for (const t of targets) {
      const res = await client.query(
        `
        DELETE FROM admin_ops.manual_overrides
        WHERE schema_name = $1 AND table_name = $2 AND record_pk = $3 AND field_name = $4
        `,
        [t.schemaName, t.tableName, t.recordPk, t.fieldName],
      );
      deleted += res.rowCount ?? 0;
    }
    return deleted;
  });
}
