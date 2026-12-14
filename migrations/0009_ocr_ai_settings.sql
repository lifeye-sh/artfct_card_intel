-- ============================================================================
-- ARTFCT Card-Intel Migration 0009:
--   Extend admin_ops.integration_settings to support `ocr_ai` category
--   for centralized encrypted management of OpenRouter / Gemini Vision keys
--   and model routing used by `/api/v1/ocr/recognize`.
-- Strictly isolated inside `admin_ops` schema.
-- ============================================================================

DO $$
DECLARE
    c_name TEXT;
BEGIN
    FOR c_name IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'admin_ops.integration_settings'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%category%'
    LOOP
        EXECUTE format('ALTER TABLE admin_ops.integration_settings DROP CONSTRAINT %I', c_name);
    END LOOP;
END $$;

ALTER TABLE admin_ops.integration_settings
    ADD CONSTRAINT integration_settings_category_check
    CHECK (category IN ('oss', 'ebay', 'psa', 'catalog_api', 'media_cache', 'ocr_ai'));
