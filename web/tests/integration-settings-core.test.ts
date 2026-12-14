import { describe, expect, it } from "vitest";
import {
  decryptSecretValue,
  encryptSecretValue,
  INTEGRATION_DEF_BY_KEY,
  maskSecretHint,
} from "../src/lib/integration-settings-core";

describe("integration-settings-core", () => {
  it("encrypts and decrypts secrets with AES-256-GCM and rejects tampered ciphertext", () => {
    const secret = "LTAI5tDemoAccessKeySecret987654321";
    const master = "unit-test-master-secret";
    const encrypted = encryptSecretValue(secret, master);

    expect(encrypted.startsWith("v1:")).toBe(true);
    expect(encrypted).not.toContain(secret);
    expect(decryptSecretValue(encrypted, master)).toBe(secret);

    // Wrong master key must fail auth tag verification
    expect(() => decryptSecretValue(encrypted, "wrong-master")).toThrow();

    // Tampered payload must fail auth tag verification
    const parts = encrypted.split(":");
    parts[3] = Buffer.from("tampered").toString("base64");
    expect(() => decryptSecretValue(parts.join(":"), master)).toThrow();
  });

  it("masks secrets without leaking full value", () => {
    expect(maskSecretHint("short")).toBe("*** (5 chars)");
    expect(maskSecretHint("LTAI5t9988776655ABCD")).toBe("LTAI***ABCD");
  });

  it("enforces managed whitelist with proper secret flags", () => {
    expect(INTEGRATION_DEF_BY_KEY.get("ALIYUN_OSS_ACCESS_KEY_SECRET")?.isSecret).toBe(true);
    expect(INTEGRATION_DEF_BY_KEY.get("PSA_API_TOKEN")?.isSecret).toBe(true);
    expect(INTEGRATION_DEF_BY_KEY.get("EBAY_CLIENT_SECRET")?.isSecret).toBe(true);
    expect(INTEGRATION_DEF_BY_KEY.get("ALIYUN_OSS_BUCKET")?.isSecret).toBe(false);
    expect(INTEGRATION_DEF_BY_KEY.get("CARD_INTEL_DATABASE_URL")).toBeUndefined();
  });
});
