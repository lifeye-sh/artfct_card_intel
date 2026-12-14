import "server-only";
import { recordAuditLog } from "./audit";
import { dbQuery, withTransaction } from "./db";
import {
  decryptSecretValue,
  encryptSecretValue,
  INTEGRATION_DEF_BY_KEY,
  INTEGRATION_SETTING_DEFS,
  maskSecretHint,
  type IntegrationCategory,
} from "./integration-settings-core";
import { resolveSessionSecret } from "./session-token";

interface RuntimeSettingsCache {
  loaded: boolean;
  loadedAt: number;
  dbValues: Map<string, string>;
  dbMeta: Map<string, { hint: string | null; updatedBy: string; updatedAt: string }>;
}

const globalForSettings = globalThis as unknown as {
  __cardIntelIntegrationSettings?: RuntimeSettingsCache;
};

function getCache(): RuntimeSettingsCache {
  if (!globalForSettings.__cardIntelIntegrationSettings) {
    globalForSettings.__cardIntelIntegrationSettings = {
      loaded: false,
      loadedAt: 0,
      dbValues: new Map(),
      dbMeta: new Map(),
    };
  }
  return globalForSettings.__cardIntelIntegrationSettings;
}

function getMasterKeySource(): string {
  return (
    (process.env.CARD_INTEL_SETTINGS_MASTER_KEY ?? "").trim() ||
    (resolveSessionSecret() ?? "")
  );
}

export async function ensureIntegrationSettingsLoaded(force = false): Promise<void> {
  const cache = getCache();
  const ageMs = Date.now() - cache.loadedAt;
  if (!force && cache.loaded && ageMs < 30_000) {
    return;
  }
  try {
    const res = await dbQuery<{
      setting_key: string;
      is_secret: boolean;
      value_plain: string | null;
      value_encrypted: string | null;
      value_hint: string | null;
      updated_by: string;
      updated_at: string;
    }>(`
      SELECT setting_key, is_secret, value_plain, value_encrypted, value_hint,
             updated_by, updated_at::text
      FROM admin_ops.integration_settings
    `);

    const master = getMasterKeySource();
    const nextValues = new Map<string, string>();
    const nextMeta = new Map<string, { hint: string | null; updatedBy: string; updatedAt: string }>();

    for (const row of res.rows) {
      if (!INTEGRATION_DEF_BY_KEY.has(row.setting_key)) continue;
      let resolved = "";
      if (row.is_secret) {
        if (row.value_encrypted && master) {
          try {
            resolved = decryptSecretValue(row.value_encrypted, master);
          } catch {
            resolved = "";
          }
        }
      } else {
        resolved = (row.value_plain ?? "").trim();
      }
      if (resolved) {
        nextValues.set(row.setting_key, resolved);
      }
      nextMeta.set(row.setting_key, {
        hint: row.value_hint,
        updatedBy: row.updated_by,
        updatedAt: row.updated_at,
      });
    }

    cache.dbValues = nextValues;
    cache.dbMeta = nextMeta;
    cache.loaded = true;
    cache.loadedAt = Date.now();
  } catch {
    // Table may not exist yet during early bootstrap; fallback silently to process.env
  }
}

export function getEffectiveSettingSync(key: string): string {
  const cache = getCache();
  const fromDb = cache.dbValues.get(key);
  if (fromDb !== undefined && fromDb.trim() !== "") {
    return fromDb.trim();
  }
  return (process.env[key] ?? "").trim();
}

export async function getEffectiveSetting(key: string): Promise<string> {
  await ensureIntegrationSettingsLoaded();
  return getEffectiveSettingSync(key);
}

export interface IntegrationSettingUiItem {
  key: string;
  category: IntegrationCategory;
  label: string;
  description: string;
  isSecret: boolean;
  placeholder: string;
  source: "db" | "env" | "unset";
  /** Plaintext value ONLY for non-secret settings; ALWAYS null for secrets. */
  value: string | null;
  hint: string | null;
  configured: boolean;
  updatedBy: string | null;
  updatedAt: string | null;
}

export async function listIntegrationSettingsForUi(): Promise<IntegrationSettingUiItem[]> {
  await ensureIntegrationSettingsLoaded(true);
  const cache = getCache();

  return INTEGRATION_SETTING_DEFS.map((def) => {
    const dbVal = cache.dbValues.get(def.key);
    const envVal = (process.env[def.key] ?? "").trim();
    const meta = cache.dbMeta.get(def.key);

    if (dbVal) {
      return {
        key: def.key,
        category: def.category,
        label: def.label,
        description: def.description,
        isSecret: def.isSecret,
        placeholder: def.placeholder,
        source: "db",
        value: def.isSecret ? null : dbVal,
        hint: def.isSecret ? (meta?.hint ?? maskSecretHint(dbVal)) : dbVal,
        configured: true,
        updatedBy: meta?.updatedBy ?? null,
        updatedAt: meta?.updatedAt ?? null,
      };
    }

    if (envVal) {
      return {
        key: def.key,
        category: def.category,
        label: def.label,
        description: def.description,
        isSecret: def.isSecret,
        placeholder: def.placeholder,
        source: "env",
        value: def.isSecret ? null : envVal,
        hint: def.isSecret ? maskSecretHint(envVal) : envVal,
        configured: true,
        updatedBy: ".env.local",
        updatedAt: null,
      };
    }

    return {
      key: def.key,
      category: def.category,
      label: def.label,
      description: def.description,
      isSecret: def.isSecret,
      placeholder: def.placeholder,
      source: "unset",
      value: def.isSecret ? null : (def.defaultValue ?? ""),
      hint: null,
      configured: false,
      updatedBy: null,
      updatedAt: null,
    };
  });
}

export async function saveIntegrationSettings(params: {
  values: Record<string, string | null | undefined>;
  clearKeys?: string[];
  actor: string;
}): Promise<{ savedKeys: string[]; clearedKeys: string[] }> {
  const master = getMasterKeySource();
  const savedKeys: string[] = [];
  const clearedKeys: string[] = [];
  const auditAfter: Record<string, string> = {};

  await withTransaction(async (client) => {
    for (const rawKey of params.clearKeys ?? []) {
      const def = INTEGRATION_DEF_BY_KEY.get(rawKey);
      if (!def) continue;
      await client.query(
        `DELETE FROM admin_ops.integration_settings WHERE setting_key = $1`,
        [def.key],
      );
      clearedKeys.push(def.key);
      auditAfter[def.key] = "<CLEARED_DB_OVERRIDE>";
    }

    for (const [rawKey, rawVal] of Object.entries(params.values ?? {})) {
      const def = INTEGRATION_DEF_BY_KEY.get(rawKey);
      if (!def) continue;
      if (rawVal === undefined || rawVal === null) continue;
      const trimmed = String(rawVal).trim();

      // For secret fields, empty string means "keep existing unchanged"
      if (def.isSecret && !trimmed) continue;

      if (!def.isSecret && !trimmed) {
        await client.query(
          `DELETE FROM admin_ops.integration_settings WHERE setting_key = $1`,
          [def.key],
        );
        clearedKeys.push(def.key);
        auditAfter[def.key] = "<CLEARED>";
        continue;
      }

      if (def.isSecret) {
        const encrypted = encryptSecretValue(trimmed, master);
        const hint = maskSecretHint(trimmed);
        await client.query(
          `
          INSERT INTO admin_ops.integration_settings (
            setting_key, category, is_secret, value_plain, value_encrypted, value_hint, updated_by, updated_at
          )
          VALUES ($1, $2, TRUE, NULL, $3, $4, $5, NOW())
          ON CONFLICT (setting_key) DO UPDATE SET
            value_plain = NULL,
            value_encrypted = EXCLUDED.value_encrypted,
            value_hint = EXCLUDED.value_hint,
            updated_by = EXCLUDED.updated_by,
            updated_at = NOW()
          `,
          [def.key, def.category, encrypted, hint, params.actor],
        );
        savedKeys.push(def.key);
        auditAfter[def.key] = `***REDACTED*** (${hint})`;
      } else {
        await client.query(
          `
          INSERT INTO admin_ops.integration_settings (
            setting_key, category, is_secret, value_plain, value_encrypted, value_hint, updated_by, updated_at
          )
          VALUES ($1, $2, FALSE, $3, NULL, $4, $5, NOW())
          ON CONFLICT (setting_key) DO UPDATE SET
            value_plain = EXCLUDED.value_plain,
            value_encrypted = NULL,
            value_hint = EXCLUDED.value_hint,
            updated_by = EXCLUDED.updated_by,
            updated_at = NOW()
          `,
          [def.key, def.category, trimmed, trimmed.slice(0, 48), params.actor],
        );
        savedKeys.push(def.key);
        auditAfter[def.key] = trimmed;

        // Sync SLABX_FEED_URL into pipeline_sources for immediate worker visibility
        if (def.key === "SLABX_FEED_URL") {
          await client
            .query(
              `
              UPDATE admin_ops.pipeline_sources
              SET source_config_json = source_config_json || jsonb_build_object('feed_url', $1::text),
                  updated_by = $2,
                  updated_at = NOW()
              WHERE source_key = 'catalog_slabx_incremental'
              `,
              [trimmed, params.actor],
            )
            .catch(() => undefined);
        }
      }
    }

    if (savedKeys.length > 0 || clearedKeys.length > 0) {
      await recordAuditLog(client, {
        actor: params.actor,
        action: "update",
        schemaName: "admin_ops",
        tableName: "integration_settings",
        recordPk: "integration_settings",
        beforeJson: null,
        afterJson: auditAfter,
        changedFields: [...savedKeys, ...clearedKeys],
        note: `更新第三方 API / OSS 集成配置（保存 ${savedKeys.length} 项，清除 ${clearedKeys.length} 项；密钥已加密脱敏）`,
      });
    }
  });

  await ensureIntegrationSettingsLoaded(true);
  return { savedKeys, clearedKeys };
}

export async function testIntegrationConnection(
  target: "oss" | "ebay" | "psa" | "catalog_api" | "ocr_ai",
): Promise<{ ok: boolean; status?: number; message: string; latencyMs: number }> {
  await ensureIntegrationSettingsLoaded(true);
  const started = Date.now();

  if (target === "oss") {
    const { buildOssPresignedGetUrl, getOssConfig } = await import("./oss");
    const cfg = getOssConfig();
    if (!cfg) {
      return {
        ok: false,
        message: "OSS 参数不完整（需 Endpoint、Bucket、Region、AccessKey ID、AccessKey Secret）",
        latencyMs: Date.now() - started,
      };
    }
    // Try signing a real known cover_image_path from DB for an authentic private-bucket V4 test
    const sample = await dbQuery<{ cover_image_path: string }>(
      `SELECT cover_image_path FROM catalog.sets WHERE cover_image_path IS NOT NULL AND cover_image_path <> '' LIMIT 1`,
    ).catch(() => ({ rows: [] as Array<{ cover_image_path: string }> }));
    const samplePath = sample.rows[0]?.cover_image_path;

    if (samplePath) {
      try {
        const signed = buildOssPresignedGetUrl(cfg, samplePath, 120);
        // Must use GET to match the OSS4-HMAC-SHA256 canonical verb ("GET") in buildOssPresignedGetUrl;
        // Range: bytes=0-0 minimizes payload while still returning real XML error <Code> on 403/404.
        const res = await fetch(signed, {
          method: "GET",
          headers: { Range: "bytes=0-0" },
          signal: AbortSignal.timeout(10_000),
        });
        const latencyMs = Date.now() - started;
        if (res.ok || res.status === 206) {
          await res.body?.cancel().catch(() => {});
          return {
            ok: true,
            status: res.status,
            message: `OSS V4 签名校验通过（桶 ${cfg.bucket} / 区域 ${cfg.region}，实测对象 ${samplePath} 返回 HTTP ${res.status}）`,
            latencyMs,
          };
        }
        const errBody = await res.text().catch(() => "");
        const ossCode = errBody.match(/<Code>([^<]+)<\/Code>/)?.[1] ?? "";
        const ossMsg = errBody.match(/<Message>([^<]+)<\/Message>/)?.[1] ?? "";
        const detail = ossCode ? ` [${ossCode}${ossMsg ? `: ${ossMsg.slice(0, 120)}` : ""}]` : "";
        return {
          ok: false,
          status: res.status,
          message: `OSS V4 签名返回 HTTP ${res.status}${detail}（请核对 AK/SK、Region=${cfg.region}、Prefix=${cfg.keyPrefix} 与桶权限）`,
          latencyMs,
        };
      } catch (err) {
        return {
          ok: false,
          message: `连接 OSS 失败：${err instanceof Error ? err.message : String(err)}`,
          latencyMs: Date.now() - started,
        };
      }
    }

    return {
      ok: true,
      message: `OSS 参数已完整加载（桶 ${cfg.bucket} / 区域 ${cfg.region}），库内暂无样本对象路径可供抽检`,
      latencyMs: Date.now() - started,
    };
  }

  if (target === "ebay") {
    const directToken = getEffectiveSettingSync("EBAY_OAUTH_TOKEN");
    const clientId = getEffectiveSettingSync("EBAY_CLIENT_ID");
    const clientSecret = getEffectiveSettingSync("EBAY_CLIENT_SECRET");
    if (!directToken && (!clientId || !clientSecret)) {
      return {
        ok: false,
        message: "尚未配置 EBAY_OAUTH_TOKEN 或 EBAY_CLIENT_ID + EBAY_CLIENT_SECRET",
        latencyMs: Date.now() - started,
      };
    }
    try {
      if (directToken) {
        const res = await fetch(
          "https://api.ebay.com/buy/browse/v1/item_summary/search?q=pokemon&limit=1",
          {
            headers: {
              Authorization: `Bearer ${directToken}`,
              "X-EBAY-C-MARKETPLACE-ID": "EBAY_US",
            },
            signal: AbortSignal.timeout(10_000),
          },
        );
        return {
          ok: res.ok,
          status: res.status,
          message: res.ok
            ? "eBay Bearer Token 连通性验证通过（Browse API HTTP 200）"
            : `eBay Browse API 返回 HTTP ${res.status}（Token 可能已过期或权限不足）`,
          latencyMs: Date.now() - started,
        };
      }
      const basic = Buffer.from(`${clientId}:${clientSecret}`, "utf8").toString("base64");
      const res = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
        method: "POST",
        headers: {
          Authorization: `Basic ${basic}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "grant_type=client_credentials&scope=https%3A%2F%2Fapi.ebay.com%2Foauth%2Fapi_scope",
        signal: AbortSignal.timeout(10_000),
      });
      return {
        ok: res.ok,
        status: res.status,
        message: res.ok
          ? "eBay OAuth Client Credentials 鉴权成功（已验证可签发 Access Token）"
          : `eBay OAuth 鉴权失败 HTTP ${res.status}（请核对 Client ID 与 Client Secret）`,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      return {
        ok: false,
        message: `连接 eBay API 失败：${err instanceof Error ? err.message : String(err)}`,
        latencyMs: Date.now() - started,
      };
    }
  }

  if (target === "psa") {
    const token = getEffectiveSettingSync("PSA_API_TOKEN");
    if (!token) {
      return {
        ok: false,
        message: "尚未配置 PSA_API_TOKEN",
        latencyMs: Date.now() - started,
      };
    }
    try {
      const res = await fetch("https://api.psacard.com/publicapi/cert/GetByCertNumber/79758554", {
        headers: {
          Authorization: `bearer ${token}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(10_000),
      });
      return {
        ok: res.ok,
        status: res.status,
        message: res.ok
          ? "PSA Public API Token 验证通过（HTTP 200）"
          : `PSA Public API 返回 HTTP ${res.status}（请检查 Token 有效性或当日配额）`,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      return {
        ok: false,
        message: `连接 PSA API 失败：${err instanceof Error ? err.message : String(err)}`,
        latencyMs: Date.now() - started,
      };
    }
  }

  if (target === "ocr_ai") {
    const openRouterKey = getEffectiveSettingSync("OPENROUTER_API_KEY");
    const geminiKey = getEffectiveSettingSync("GEMINI_API_KEY");
    const geminiModel = getEffectiveSettingSync("GEMINI_VISION_MODEL") || "gemini-2.5-flash";
    const ollamaBaseUrl = getEffectiveSettingSync("OLLAMA_BASE_URL") || "http://127.0.0.1:11434";
    const ollamaModel = getEffectiveSettingSync("OLLAMA_VISION_MODEL");
    const ollamaApiKey = getEffectiveSettingSync("OLLAMA_API_KEY");
    const primaryProvider = getEffectiveSettingSync("OCR_PRIMARY_PROVIDER") || "openrouter_first";
    const shouldCheckOllama = Boolean(ollamaModel) || primaryProvider.startsWith("ollama");

    if (!openRouterKey && !geminiKey && !shouldCheckOllama) {
      return {
        ok: false,
        message: "尚未配置 OpenRouter / Gemini 密钥或 Ollama 视觉模型（至少配置其中一项即可启用卡库视觉识卡）",
        latencyMs: Date.now() - started,
      };
    }

    const parts: string[] = [];
    let anyOk = false;
    let lastStatus: number | undefined;

    if (openRouterKey) {
      const baseUrl = getEffectiveSettingSync("OPENROUTER_BASE_URL") || "https://openrouter.ai/api/v1/chat/completions";
      const isDefaultOpenRouter = baseUrl.includes("openrouter.ai");
      const probeUrl = isDefaultOpenRouter
        ? "https://openrouter.ai/api/v1/auth/key"
        : baseUrl.replace(/\/chat\/completions\/?$/i, "/models");
      try {
        const res = await fetch(probeUrl, {
          headers: { Authorization: `Bearer ${openRouterKey}` },
          signal: AbortSignal.timeout(10_000),
        });
        lastStatus = res.status;
        if (res.ok) {
          anyOk = true;
          parts.push(
            isDefaultOpenRouter
              ? "OpenRouter Key 鉴权通过 (HTTP 200)"
              : `兼容视觉网关鉴权通过 (HTTP 200 · ${probeUrl})`,
          );
        } else {
          parts.push(`OpenRouter/兼容网关返回 HTTP ${res.status}`);
        }
      } catch (err) {
        parts.push(`OpenRouter/兼容网关连接失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (geminiKey) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}?key=${encodeURIComponent(geminiKey)}`,
          { signal: AbortSignal.timeout(10_000) },
        );
        lastStatus = res.status;
        if (res.ok) {
          anyOk = true;
          parts.push(`Gemini (${geminiModel}) 鉴权通过 (HTTP 200)`);
        } else {
          parts.push(`Gemini (${geminiModel}) 返回 HTTP ${res.status}`);
        }
      } catch (err) {
        parts.push(`Gemini 连接失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (shouldCheckOllama) {
      const cleanedRoot = ollamaBaseUrl
        .trim()
        .replace(/\/+$/, "")
        .replace(/\/api\/(chat|tags|generate)$/i, "")
        .replace(/\/v1(\/chat\/completions)?$/i, "");
      const tagsUrl = `${cleanedRoot}/api/tags`;
      try {
        const headers: Record<string, string> = { Accept: "application/json" };
        if (ollamaApiKey) headers.Authorization = `Bearer ${ollamaApiKey}`;
        const res = await fetch(tagsUrl, { headers, signal: AbortSignal.timeout(8_000) });
        lastStatus = res.status;
        if (res.ok) {
          const payload = (await res.json()) as { models?: Array<{ name?: string }> };
          const names = (payload.models ?? []).map((m) => (m.name ?? "").trim()).filter(Boolean);
          const hasTarget = ollamaModel
            ? names.some((n) => n === ollamaModel || n === `${ollamaModel}:latest`)
            : false;
          if (!ollamaModel) {
            anyOk = true;
            parts.push(`Ollama 服务连通 (HTTP 200，已安装 ${names.length} 个模型，但尚未指定 OLLAMA_VISION_MODEL)`);
          } else if (hasTarget) {
            anyOk = true;
            parts.push(`Ollama 连通且模型「${ollamaModel}」已就绪 (共 ${names.length} 个模型)`);
          } else {
            parts.push(
              `Ollama 服务连通 (HTTP 200，共 ${names.length} 个模型)，但未找到「${ollamaModel}」（请先 ollama pull ${ollamaModel}）`,
            );
          }
        } else {
          parts.push(`Ollama (${tagsUrl}) 返回 HTTP ${res.status}`);
        }
      } catch (err) {
        parts.push(`Ollama (${tagsUrl}) 连接失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return {
      ok: anyOk,
      status: lastStatus,
      message: parts.join("；"),
      latencyMs: Date.now() - started,
    };
  }

  // catalog_api (slabx feed)
  const feedUrl = getEffectiveSettingSync("SLABX_FEED_URL");
  const apiKey = getEffectiveSettingSync("SLABX_API_KEY");
  if (!feedUrl) {
    return {
      ok: false,
      message: "尚未配置 SLABX_FEED_URL",
      latencyMs: Date.now() - started,
    };
  }
  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const res = await fetch(feedUrl, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    return {
      ok: res.ok,
      status: res.status,
      message: res.ok
        ? `slabx Feed URL 连通性正常（HTTP ${res.status}）`
        : `slabx Feed URL 返回 HTTP ${res.status}`,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    return {
      ok: false,
      message: `连接 slabx Feed 失败：${err instanceof Error ? err.message : String(err)}`,
      latencyMs: Date.now() - started,
    };
  }
}
