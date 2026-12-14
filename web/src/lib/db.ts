import "server-only";
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

export class DbNotConfiguredError extends Error {
  constructor() {
    super("未配置 CARD_INTEL_DATABASE_URL，请先启动 PostgreSQL 18 并配置环境变量");
    this.name = "DbNotConfiguredError";
  }
}

const globalForPg = globalThis as typeof globalThis & {
  __cardIntelPgPool?: Pool;
  __cardIntelPgUrl?: string;
};

export function getDatabaseUrl(): string {
  return (process.env.CARD_INTEL_DATABASE_URL ?? "").trim();
}

export function isDatabaseConfigured(): boolean {
  return getDatabaseUrl().length > 0;
}

export function getPgPool(): Pool {
  const url = getDatabaseUrl();
  if (!url) {
    throw new DbNotConfiguredError();
  }
  if (globalForPg.__cardIntelPgPool && globalForPg.__cardIntelPgUrl === url) {
    return globalForPg.__cardIntelPgPool;
  }
  const pool = new Pool({
    connectionString: url,
    max: 15,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  globalForPg.__cardIntelPgPool = pool;
  globalForPg.__cardIntelPgUrl = url;
  return pool;
}

export async function dbQuery<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<QueryResult<T>> {
  const pool = getPgPool();
  return pool.query<T>(text, params);
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const pool = getPgPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export function formatDbErrorMessage(error: unknown): string {
  if (error instanceof DbNotConfiguredError) {
    return error.message;
  }
  if (error instanceof Error) {
    // Strip credentials if any connection URI ever leaked into driver message
    return error.message.replace(/postgresql:\/\/[^@\s]+@/gi, "postgresql://***:***@");
  }
  return "数据库查询失败";
}
