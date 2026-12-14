import { NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/auth";
import { dbQuery } from "@/lib/db";
import {
  listIntegrationSettingsForUi,
  saveIntegrationSettings,
  testIntegrationConnection,
} from "@/lib/integration-settings";
import { INTEGRATION_SETTING_DEFS } from "@/lib/integration-settings-core";
import {
  getOcrCircuitStatus,
  listOllamaInstalledModels,
  recognizeCardFromCatalogService,
  resetOcrCircuitBreakers,
  type OcrRuntimeOverrides,
} from "@/lib/ocr-recognize";
import {
  DEFAULT_OCR_SYSTEM_PROMPT,
  DEFAULT_OCR_USER_PROMPT,
  DEFAULT_OLLAMA_BASE_URL,
  DEFAULT_OLLAMA_KEEP_ALIVE,
  DEFAULT_OPENROUTER_BASE_URL,
  DEFAULT_OPENROUTER_VISION_MODELS,
  type RecognizeCardHints,
} from "@/lib/ocr-recognize-core";

export const runtime = "nodejs";

const OCR_AI_KEYS = new Set(
  INTEGRATION_SETTING_DEFS.filter((d) => d.category === "ocr_ai").map((d) => d.key),
);

function buildDefaultsPayload() {
  return {
    primaryProvider: "openrouter_first",
    openRouterBaseUrl: DEFAULT_OPENROUTER_BASE_URL,
    openRouterVisionModel: DEFAULT_OPENROUTER_VISION_MODELS[0],
    openRouterFallbackModels: DEFAULT_OPENROUTER_VISION_MODELS.slice(1).join(", "),
    geminiVisionModel: "gemini-2.5-flash",
    ollamaBaseUrl: DEFAULT_OLLAMA_BASE_URL,
    ollamaVisionModel: "",
    ollamaKeepAlive: DEFAULT_OLLAMA_KEEP_ALIVE,
    temperature: "0.1",
    maxTokens: "768",
    timeoutMs: "12000",
    cooldownMinutes: "10",
    minCatalogConfidence: "0.45",
    systemPrompt: DEFAULT_OCR_SYSTEM_PROMPT,
    userPrompt: DEFAULT_OCR_USER_PROMPT,
    extraRules: "",
  };
}

async function fetchOcrAiAuditHistory() {
  const keys = Array.from(OCR_AI_KEYS);
  const res = await dbQuery<{
    log_id: string;
    actor: string;
    changed_fields: string[] | null;
    after_json: Record<string, unknown> | null;
    note: string | null;
    created_at: string;
  }>(
    `
    SELECT log_id::text, actor, changed_fields, after_json, note, created_at::text
    FROM admin_ops.audit_logs
    WHERE schema_name = 'admin_ops'
      AND table_name = 'integration_settings'
      AND changed_fields && $1::text[]
    ORDER BY created_at DESC
    LIMIT 15
    `,
    [keys],
  ).catch(() => ({ rows: [] }));

  return res.rows;
}

export async function GET() {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  try {
    const [allItems, history] = await Promise.all([
      listIntegrationSettingsForUi(),
      fetchOcrAiAuditHistory(),
    ]);
    const items = allItems.filter((it) => it.category === "ocr_ai");

    return NextResponse.json(
      {
        ok: true,
        items,
        defaults: buildDefaultsPayload(),
        circuits: getOcrCircuitStatus(),
        history,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "读取 AI 识卡配置失败" },
      { status: 500 },
    );
  }
}

function validateOcrAiValues(values: Record<string, string | null | undefined>): string | null {
  const checkNum = (key: string, min: number, max: number, label: string) => {
    const raw = values[key];
    if (raw === undefined || raw === null || String(raw).trim() === "") return null;
    const n = Number(String(raw).trim());
    if (!Number.isFinite(n) || n < min || n > max) {
      return `${label} (${key}) 必须在 ${min} ~ ${max} 之间`;
    }
    return null;
  };

  if (values.OCR_PRIMARY_PROVIDER !== undefined && values.OCR_PRIMARY_PROVIDER !== null) {
    const p = String(values.OCR_PRIMARY_PROVIDER).trim();
    if (
      p &&
      !["openrouter_first", "gemini_first", "ollama_first", "openrouter_only", "gemini_only", "ollama_only"].includes(p)
    ) {
      return "无效的首选视觉路由策略 (OCR_PRIMARY_PROVIDER)";
    }
  }
  if (values.OPENROUTER_BASE_URL !== undefined && values.OPENROUTER_BASE_URL !== null) {
    const u = String(values.OPENROUTER_BASE_URL).trim();
    if (u && !/^https?:\/\/.+/i.test(u)) {
      return "OpenRouter / 兼容网关地址必须以 http:// 或 https:// 开头";
    }
  }
  if (values.OLLAMA_BASE_URL !== undefined && values.OLLAMA_BASE_URL !== null) {
    const u = String(values.OLLAMA_BASE_URL).trim();
    if (u && !/^https?:\/\/.+/i.test(u)) {
      return "Ollama 服务地址必须以 http:// 或 https:// 开头";
    }
  }

  return (
    checkNum("OCR_TEMPERATURE", 0, 1, "推理温度") ??
    checkNum("OCR_MAX_TOKENS", 128, 2048, "最大输出 Token") ??
    checkNum("OCR_TIMEOUT_MS", 3000, 120000, "单次推理超时") ??
    checkNum("OCR_COOLDOWN_MINUTES", 1, 60, "异常熔断冷却时长") ??
    checkNum("OCR_MIN_CATALOG_CONFIDENCE", 0, 1, "候选补全最低置信度")
  );
}

export async function PATCH(request: Request) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  try {
    const body = (await request.json()) as {
      values?: Record<string, string | null | undefined>;
      clearKeys?: string[];
    };

    const filteredValues: Record<string, string | null | undefined> = {};
    for (const [k, v] of Object.entries(body.values ?? {})) {
      if (OCR_AI_KEYS.has(k)) {
        filteredValues[k] = v;
      }
    }
    const filteredClearKeys = Array.isArray(body.clearKeys)
      ? body.clearKeys.filter((k) => OCR_AI_KEYS.has(k))
      : [];

    const validationError = validateOcrAiValues(filteredValues);
    if (validationError) {
      return NextResponse.json({ ok: false, error: validationError }, { status: 400 });
    }

    const saved = await saveIntegrationSettings({
      values: filteredValues,
      clearKeys: filteredClearKeys,
      actor: auth.session.actor,
    });

    // Clear any stale circuit-breaker cooldowns immediately after admin updates config
    resetOcrCircuitBreakers();

    const [allItems, history] = await Promise.all([
      listIntegrationSettingsForUi(),
      fetchOcrAiAuditHistory(),
    ]);

    return NextResponse.json(
      {
        ok: true,
        ...saved,
        items: allItems.filter((it) => it.category === "ocr_ai"),
        circuits: getOcrCircuitStatus(),
        history,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "保存 AI 识卡配置失败" },
      { status: 400 },
    );
  }
}

export async function POST(request: Request) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  try {
    const body = (await request.json()) as {
      action?: "test_connection" | "reset_circuit" | "sandbox_test" | "list_ollama_models";
      baseUrl?: string;
      frontImage?: string;
      backImage?: string;
      hints?: RecognizeCardHints;
      page?: number;
      pageSize?: number;
      overrides?: OcrRuntimeOverrides;
    };

    if (body.action === "list_ollama_models") {
      const list = await listOllamaInstalledModels(body.baseUrl);
      return NextResponse.json(list, {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      });
    }

    if (body.action === "test_connection") {
      const result = await testIntegrationConnection("ocr_ai");
      return NextResponse.json(
        { ok: result.ok, result, circuits: getOcrCircuitStatus() },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (body.action === "reset_circuit") {
      resetOcrCircuitBreakers();
      return NextResponse.json(
        { ok: true, message: "已重置 OpenRouter、Gemini 与 Ollama 熔断冷却状态", circuits: getOcrCircuitStatus() },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (body.action === "sandbox_test") {
      const result = await recognizeCardFromCatalogService(
        {
          requestId: `sandbox-${Date.now()}`,
          callerService: "admin-sandbox",
          frontImage: body.frontImage,
          backImage: body.backImage,
          hints: body.hints,
          page: body.page,
          pageSize: body.pageSize,
        },
        {
          ...(body.overrides ?? {}),
          includePromptPreview: true,
        },
      );
      return NextResponse.json(
        { ok: true, result, circuits: getOcrCircuitStatus() },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    return NextResponse.json({ ok: false, error: "不支持的操作类型" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "执行操作失败" },
      { status: 500 },
    );
  }
}
