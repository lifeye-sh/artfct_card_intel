-- ============================================================================
-- ARTFCT Card-Intel Migration 0013:
--   1. Factory-Sealed Box Audit Columns on `ocr_ops.ocr_recognition_logs`
--      (`matched_sealed_id`, `user_confirmed_sealed_id`) so 872 factory-sealed
--      SKUs (`ARTFCT-SLD-*`) are first-class citizens in OCR logging & human
--      review / alias flywheels without violating `catalog.cards` foreign keys.
--   2. Source Schedule Guardrail on `admin_ops.pipeline_sources`:
--      Keeps unapproved official quota sources (`price_ebay_en_incremental`,
--      `pop_psa_official_quota`) explicitly `schedule_enabled = FALSE` until
--      API credentials/quotas are formally activated, preventing false SLA alerts.
-- Target Engine: PostgreSQL 18 (idempotent, forward-only)
-- ============================================================================

ALTER TABLE ocr_ops.ocr_recognition_logs
    ADD COLUMN IF NOT EXISTS matched_sealed_id VARCHAR(96)
        REFERENCES catalog.sealed_products(sealed_canonical_id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS user_confirmed_sealed_id VARCHAR(96)
        REFERENCES catalog.sealed_products(sealed_canonical_id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_ops_ocr_matched_sealed
    ON ocr_ops.ocr_recognition_logs (matched_sealed_id)
    WHERE matched_sealed_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ops_ocr_confirmed_sealed
    ON ocr_ops.ocr_recognition_logs (user_confirmed_sealed_id)
    WHERE user_confirmed_sealed_id IS NOT NULL;

UPDATE admin_ops.pipeline_sources
SET schedule_enabled = FALSE,
    updated_at = NOW(),
    updated_by = 'migration_0013_source_guard'
WHERE source_key IN ('price_ebay_en_incremental', 'pop_psa_official_quota')
  AND schedule_enabled = TRUE;
