-- ============================================================================
-- ARTFCT Card-Intel Migration 0007:
--   Encrypted Third-Party API & Aliyun OSS Integration Settings
-- Strictly isolated inside `admin_ops` schema (zero impact on public.* / auth.*).
-- Secrets are encrypted at rest via AES-256-GCM (`v1:<iv>:<tag>:<ciphertext>`)
-- and never returned in plaintext to browsers or audit logs.
-- ============================================================================

CREATE TABLE IF NOT EXISTS admin_ops.integration_settings (
    setting_key      VARCHAR(64) PRIMARY KEY,
    category         VARCHAR(32) NOT NULL
                     CHECK (category IN ('oss', 'ebay', 'psa', 'catalog_api', 'media_cache')),
    is_secret        BOOLEAN NOT NULL DEFAULT FALSE,
    value_plain      TEXT,
    value_encrypted  TEXT,
    value_hint       VARCHAR(48),
    updated_by       VARCHAR(128) NOT NULL DEFAULT 'system',
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_integration_settings_category
    ON admin_ops.integration_settings (category);
