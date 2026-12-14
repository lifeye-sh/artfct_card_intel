import { describe, expect, it } from "vitest";
import {
  buildFeishuSignature,
  buildWebhookPayload,
  computeSlaStatus,
  generateCollectorToken,
  hashCollectorToken,
  maskSecretUrl,
} from "../src/lib/pipelines-core";

describe("pipelines-core", () => {
  it("masks webhook URL tokens and query parameters", () => {
    expect(maskSecretUrl("https://open.feishu.cn/open-apis/bot/v2/hook/1234567890abcdef?key=secret")).toBe(
      "https://open.feishu.cn/open-apis/bot/v2/hook/1234***cdef?***",
    );
  });

  it("generates collector tokens with deterministic SHA-256 hash", () => {
    const t = generateCollectorToken();
    expect(t.plainToken.startsWith("ci_tok_")).toBe(true);
    expect(t.tokenHint.startsWith("ci_tok_...")).toBe(true);
    expect(hashCollectorToken(t.plainToken)).toBe(t.tokenHash);
    expect(t.tokenHash).toHaveLength(64);
  });

  it("computes SLA status accurately (ok / warning / breached / paused)", () => {
    const now = Date.parse("2026-12-08T12:00:00.000Z");
    expect(
      computeSlaStatus({
        scheduleEnabled: true,
        circuitState: "open_paused",
        lastSuccessAt: "2026-12-08T11:00:00.000Z",
        slaFreshnessHours: 24,
        nowMs: now,
      }).state,
    ).toBe("paused");

    expect(
      computeSlaStatus({
        scheduleEnabled: true,
        circuitState: "closed",
        lastSuccessAt: "2026-12-08T00:00:00.000Z",
        slaFreshnessHours: 24,
        nowMs: now,
      }).state,
    ).toBe("ok");

    expect(
      computeSlaStatus({
        scheduleEnabled: true,
        circuitState: "closed",
        lastSuccessAt: "2026-12-07T14:00:00.000Z",
        slaFreshnessHours: 24,
        nowMs: now,
      }).state,
    ).toBe("warning");

    expect(
      computeSlaStatus({
        scheduleEnabled: true,
        circuitState: "closed",
        lastSuccessAt: "2026-12-07T08:00:00.000Z",
        slaFreshnessHours: 24,
        nowMs: now,
      }).state,
    ).toBe("breached");
  });

  it("builds generic JSON, Feishu signed card, and WeCom markdown payloads", () => {
    const generic = buildWebhookPayload({
      channelType: "custom_webhook",
      severity: "P0",
      category: "qa_failed",
      title: "QA 门禁失败",
      message: "检测到孤儿记录",
      sourceKey: "price_snkrdunk_daily",
      runId: "run-123",
    });
    expect(generic.event).toBe("artfct.card_intel.alert.firing");
    expect(generic.severity).toBe("P0");

    const feishu = buildWebhookPayload({
      channelType: "feishu",
      severity: "P1",
      category: "http_403_429",
      title: "403 熔断",
      message: "合规退避",
      signingSecret: "demo-secret",
    });
    expect(feishu.msg_type).toBe("interactive");
    expect(typeof feishu.sign).toBe("string");
    expect(feishu.sign).toBe(buildFeishuSignature(String(feishu.timestamp), "demo-secret"));

    const wecom = buildWebhookPayload({
      channelType: "wecom",
      severity: "P2",
      category: "approval_waiting",
      title: "待审批",
      message: "SQLite 增量包已到达",
      resolved: true,
    });
    expect(wecom.msgtype).toBe("markdown");
    expect(String((wecom.markdown as { content: string }).content)).toContain("已恢复 RESOLVED");
  });
});
