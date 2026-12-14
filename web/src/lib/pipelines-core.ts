import crypto from "node:crypto";

export type AlertSeverity = "P0" | "P1" | "P2";
export type AlertChannelType =
  | "custom_webhook"
  | "feishu"
  | "wecom"
  | "dingtalk"
  | "slack"
  | "telegram"
  | "discord";

export type PipelineRunStatus =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "approved"
  | "succeeded"
  | "partial"
  | "failed"
  | "cancelled"
  | "rolled_back";

export type SlaHealthState = "ok" | "warning" | "breached" | "never_run" | "paused";

export function maskSecretUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const pathParts = u.pathname.split("/").filter(Boolean);
    const maskedPath = pathParts
      .map((seg, idx) =>
        idx >= pathParts.length - 1 && seg.length > 8
          ? `${seg.slice(0, 4)}***${seg.slice(-4)}`
          : seg,
      )
      .join("/");
    const hasQuery = u.search.length > 1;
    return `${u.protocol}//${u.host}/${maskedPath}${hasQuery ? "?***" : ""}`;
  } catch {
    if (rawUrl.length <= 12) return "***";
    return `${rawUrl.slice(0, 8)}***${rawUrl.slice(-4)}`;
  }
}

export function generateCollectorToken(): {
  plainToken: string;
  tokenHash: string;
  tokenHint: string;
} {
  const raw = crypto.randomBytes(24).toString("hex");
  const plainToken = `ci_tok_${raw}`;
  const tokenHash = hashCollectorToken(plainToken);
  const tokenHint = `ci_tok_...${raw.slice(-6)}`;
  return { plainToken, tokenHash, tokenHint };
}

export function hashCollectorToken(plainToken: string): string {
  return crypto.createHash("sha256").update(plainToken.trim(), "utf8").digest("hex");
}

export function computeSlaStatus(params: {
  scheduleEnabled: boolean;
  circuitState: string;
  lastSuccessAt: string | null;
  slaFreshnessHours: number;
  nowMs?: number;
}): {
  state: SlaHealthState;
  ageHours: number | null;
  remainingHours: number | null;
} {
  if (params.circuitState === "open_paused") {
    return { state: "paused", ageHours: null, remainingHours: null };
  }
  if (!params.lastSuccessAt) {
    return {
      state: params.scheduleEnabled ? "never_run" : "ok",
      ageHours: null,
      remainingHours: null,
    };
  }
  const now = params.nowMs ?? Date.now();
  const lastMs = Date.parse(params.lastSuccessAt);
  if (Number.isNaN(lastMs)) {
    return { state: "never_run", ageHours: null, remainingHours: null };
  }
  const ageHours = Math.max(0, (now - lastMs) / 3_600_000);
  const remainingHours = params.slaFreshnessHours - ageHours;
  if (remainingHours <= 0) {
    return {
      state: "breached",
      ageHours: Number(ageHours.toFixed(1)),
      remainingHours: Number(remainingHours.toFixed(1)),
    };
  }
  if (remainingHours <= params.slaFreshnessHours * 0.2) {
    return {
      state: "warning",
      ageHours: Number(ageHours.toFixed(1)),
      remainingHours: Number(remainingHours.toFixed(1)),
    };
  }
  return {
    state: "ok",
    ageHours: Number(ageHours.toFixed(1)),
    remainingHours: Number(remainingHours.toFixed(1)),
  };
}

export function buildFeishuSignature(timestampSec: string, secret: string): string {
  const stringToSign = `${timestampSec}\n${secret}`;
  return crypto.createHmac("sha256", stringToSign).digest("base64");
}

export function buildWebhookPayload(params: {
  channelType: AlertChannelType;
  severity: AlertSeverity;
  category: string;
  title: string;
  message: string;
  sourceKey?: string | null;
  runId?: string | null;
  resolved?: boolean;
  signingSecret?: string | null;
  detail?: Record<string, unknown>;
  nowIso?: string;
}): Record<string, unknown> {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const statusLabel = params.resolved ? "已恢复 RESOLVED" : `告警 ${params.severity}`;
  const lines = [
    `- 状态：${statusLabel}`,
    `- 分类：\`${params.category}\``,
    params.sourceKey ? `- 数据源：\`${params.sourceKey}\`` : null,
    params.runId ? `- 批次 ID：\`${params.runId}\`` : null,
    `- 说明：${params.message}`,
    `- 时间：${nowIso}`,
  ].filter(Boolean);
  const mdBody = lines.join("\n");

  if (params.channelType === "feishu") {
    const color = params.resolved
      ? "green"
      : params.severity === "P0"
        ? "red"
        : params.severity === "P1"
          ? "orange"
          : "blue";
    const card: Record<string, unknown> = {
      msg_type: "interactive",
      card: {
        config: { wide_screen_mode: true },
        header: {
          template: color,
          title: {
            tag: "plain_text",
            content: `[ARTFCT 卡库] ${statusLabel} · ${params.title}`,
          },
        },
        elements: [{ tag: "div", text: { tag: "lark_md", content: mdBody } }],
      },
    };
    if (params.signingSecret) {
      const ts = String(Math.floor(Date.now() / 1000));
      card.timestamp = ts;
      card.sign = buildFeishuSignature(ts, params.signingSecret);
    }
    return card;
  }

  if (params.channelType === "wecom") {
    const color = params.resolved
      ? "info"
      : params.severity === "P2"
        ? "comment"
        : "warning";
    const content = [
      `### <font color="${color}">[ARTFCT 卡库] ${statusLabel}</font>`,
      `**${params.title}**`,
      `> 分类：\`${params.category}\``,
      params.sourceKey ? `> 数据源：\`${params.sourceKey}\`` : null,
      params.runId ? `> 批次：\`${params.runId}\`` : null,
      `> 说明：${params.message}`,
      `> 时间：${nowIso}`,
    ]
      .filter(Boolean)
      .join("\n");
    return { msgtype: "markdown", markdown: { content } };
  }

  if (params.channelType === "dingtalk") {
    return {
      msgtype: "markdown",
      markdown: {
        title: `[ARTFCT] ${statusLabel} · ${params.title}`,
        text: `### [ARTFCT 卡库] ${statusLabel} · ${params.title}\n\n${mdBody}`,
      },
    };
  }

  if (params.channelType === "slack") {
    return { text: `*[ARTFCT 卡库] ${statusLabel} · ${params.title}*\n${mdBody}` };
  }

  if (params.channelType === "discord") {
    return { content: `**[ARTFCT 卡库] ${statusLabel} · ${params.title}**\n${mdBody}` };
  }

  return {
    event: params.resolved ? "artfct.card_intel.alert.resolved" : "artfct.card_intel.alert.firing",
    severity: params.severity,
    resolved: Boolean(params.resolved),
    category: params.category,
    title: params.title,
    message: params.message,
    source_key: params.sourceKey ?? null,
    run_id: params.runId ?? null,
    detail: params.detail ?? {},
    timestamp: nowIso,
  };
}
