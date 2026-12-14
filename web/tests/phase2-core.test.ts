import { describe, expect, it } from "vitest";
import { createSessionToken, verifySessionToken } from "@/lib/session-token";
import {
  buildRollbackPlan,
  diffRecordFields,
  resolveAuditableTable,
} from "@/lib/audit-core";

describe("Phase 2 session-token HMAC auth", () => {
  const secret = "test-secret-key-at-least-32-chars-long";

  it("issues and verifies a valid admin session token", async () => {
    const now = 1_765_000_000;
    const token = await createSessionToken("admin", secret, now);
    const verified = await verifySessionToken(token, secret, now + 60);
    expect(verified).not.toBeNull();
    expect(verified?.sub).toBe("admin");
    expect(verified?.role).toBe("admin");
  });

  it("rejects tampered, wrong-secret, or expired tokens", async () => {
    const now = 1_765_000_000;
    const token = await createSessionToken("admin", secret, now);
    const tampered = `${token.slice(0, -4)}XXXX`;

    expect(await verifySessionToken(tampered, secret, now + 10)).toBeNull();
    expect(await verifySessionToken(token, "wrong-secret-key-at-least-32-chars", now + 10)).toBeNull();
    expect(await verifySessionToken(token, secret, now + 60 * 60 * 24)).toBeNull();
    expect(await verifySessionToken("not-a-valid-token", secret, now + 10)).toBeNull();
  });
});

describe("Phase 2 audit-core allowlist, diffing, and rollback plans", () => {
  it("resolves governed card-intel tables and rejects public/auth tables", () => {
    expect(resolveAuditableTable("catalog", "sets")?.pkColumn).toBe("set_id");
    expect(resolveAuditableTable("catalog", "cards")?.pkColumn).toBe("canonical_id");
    expect(resolveAuditableTable("catalog", "community_slang_entries")?.pkColumn).toBe("slang_id");
    expect(resolveAuditableTable("grading_intel", "agency_fee_schedules")?.pkColumn).toBe("grading_company");

    expect(resolveAuditableTable("public", "users")).toBeNull();
    expect(resolveAuditableTable("auth", "users")).toBeNull();
    expect(resolveAuditableTable("catalog", "sets; DROP TABLE cards")).toBeNull();
  });

  it("computes sorted changed fields while ignoring updated_at", () => {
    const before = {
      set_id: "PTCG-JP-SV2A",
      set_name_tc: "寶可夢 151",
      flagship_priority: 0,
      updated_at: "2026-12-07T00:00:00Z",
    };
    const after = {
      set_id: "PTCG-JP-SV2A",
      set_name_tc: "寶可夢卡牌 151",
      flagship_priority: 100,
      updated_at: "2026-12-08T12:00:00Z",
    };
    expect(diffRecordFields(before, after)).toEqual(["flagship_priority", "set_name_tc"]);
  });

  it("builds safe restore_fields rollback plan and blocks double rollback", () => {
    const plan = buildRollbackPlan({
      action: "update",
      schemaName: "catalog",
      tableName: "sets",
      recordPk: "PTCG-JP-SV2A",
      beforeJson: {
        set_id: "PTCG-JP-SV2A",
        set_name_tc: "舊名稱",
        flagship_priority: 0,
        non_editable_col: "should_not_restore",
      },
      changedFields: ["set_name_tc", "flagship_priority", "non_editable_col"],
      revertedByLogId: null,
    });
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.strategy).toBe("restore_fields");
      expect(plan.restorePatch).toEqual({
        set_name_tc: "舊名稱",
        flagship_priority: 0,
      });
    }

    const alreadyReverted = buildRollbackPlan({
      action: "update",
      schemaName: "catalog",
      tableName: "sets",
      recordPk: "PTCG-JP-SV2A",
      beforeJson: { set_name_tc: "舊名稱" },
      changedFields: ["set_name_tc"],
      revertedByLogId: 42,
    });
    expect(alreadyReverted.ok).toBe(false);

    const unsupported = buildRollbackPlan({
      action: "import_apply",
      schemaName: "catalog",
      tableName: "sets",
      recordPk: "PTCG-JP-SV2A",
      beforeJson: { set_name_tc: "舊名稱" },
      changedFields: ["set_name_tc"],
      revertedByLogId: null,
    });
    expect(unsupported.ok).toBe(false);
  });
});
