from __future__ import annotations

import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS_DIR))

import migrate_data_v2_to_pg as mig  # noqa: E402


class TestCardIntelMigration(unittest.TestCase):
    def test_frozen_ddl_contains_all_schemas_tables_and_catalog_patches(self) -> None:
        ddl = mig.DEFAULT_DDL_PATH.read_text(encoding="utf-8")
        for schema in ("catalog", "price_engine", "grading_intel", "ocr_ops"):
            self.assertIn(f"CREATE SCHEMA IF NOT EXISTS {schema};", ddl)
        self.assertNotIn("ALTER TABLE public.", ddl)
        self.assertNotIn("CREATE TABLE public.", ddl)

        for spec in mig.TABLE_COPY_SPECS:
            self.assertIn(f"CREATE TABLE IF NOT EXISTS {spec.pg_table}", ddl)
        for extra_table in (
            "catalog.taxonomy_series_eras",
            "catalog.taxonomy_variant_labels",
            "catalog.card_editorial_notes",
            "price_engine.fx_daily_rates",
            "ocr_ops.ocr_recognition_logs",
            "ocr_ops.ingest_runs",
        ):
            self.assertIn(f"CREATE TABLE IF NOT EXISTS {extra_table}", ddl)

        for token in (
            "release_group",
            "cover_image_path",
            "symbol_image_path",
            "card_type",
            "grades_json",
            "chk_gi_cps_anti_zero",
            "chk_gi_cps_top_le_total",
            "chk_gi_cps_zero_total_no_gem_rate",
            "pg_trgm",
        ):
            self.assertIn(token, ddl)

    def test_derive_release_group_rules(self) -> None:
        self.assertEqual(mig.derive_release_group("OPCG", "OP-05", "Booster Pack (OP)"), "expansion")
        self.assertEqual(mig.derive_release_group("OPCG", "ST-10", "Starter Deck (ST)"), "deck")
        self.assertEqual(mig.derive_release_group("OPCG", "EB-01", "Extra Booster (EB)"), "special")
        self.assertEqual(mig.derive_release_group("OPCG", "PRB-01", "Premium Booster (PRB)"), "special")
        self.assertEqual(mig.derive_release_group("OPCG", "OP-PR", "Promo & Special"), "promo")
        self.assertEqual(mig.derive_release_group("OPCG", "P-001", "Promo & Special"), "promo")

        self.assertEqual(mig.derive_release_group("PTCG", "SV2a", "Scarlet & Violet", "Pokemon Card 151"), "special")
        self.assertEqual(mig.derive_release_group("PTCG", "SV-P", "Scarlet & Violet", "SV-P Promos"), "promo")
        self.assertEqual(mig.derive_release_group("PTCG", "SV1S", "Scarlet & Violet", "Scarlet ex"), "expansion")
        self.assertEqual(mig.derive_release_group("PTCG", "SVD", "Scarlet & Violet", "ex Starter Deck"), "deck")

    def test_eight_brand_and_classic_deck_classification_and_quarantine(self) -> None:
        self.assertEqual(mig.derive_release_group("PTCG", "CLF", "Scarlet & Violet", "Trading Card Game Classic"), "deck")
        self.assertEqual(mig.derive_release_group("PTCG", "svB", "Scarlet & Violet", "頂級訓練家收藏箱ex"), "deck")
        self.assertEqual(mig.derive_release_group("PTCG", "svHK", "Scarlet & Violet", "起始組合 古代故勒頓ex"), "deck")
        self.assertEqual(mig.derive_release_group("PTCG", "SVE", "Scarlet & Violet", "Basic Energies"), "promo")
        self.assertEqual(mig.derive_release_group("YGO", "TTD01", "Tactical-Try", "Tactical-Try Deck"), "deck")
        self.assertEqual(mig.derive_release_group("LOR", "TFC", "Disney Lorcana Sets", "The First Chapter"), "expansion")
        exact_map, _ = mig.build_oss_set_cover_index(
            ["media_cache/sets/ptcg/jp/m2a.webp", "media_cache/sets/ptcg/jp/sv2a.webp"],
            key_prefix="media_cache",
        )
        self.assertNotIn(("PTCG", "JP", "m2a"), exact_map)
        self.assertIn(("PTCG", "JP", "sv2a"), exact_map)

    def test_oss_set_cover_matching_is_exact_and_normalized(self) -> None:
        keys = [
            "media_cache/sets/opcg/en/eb01.webp",
            "media_cache/sets/ptcg/jp/sv2a.webp",
            "media_cache/sets/ptcg/tc/ac1a.webp",
            "media_cache/cards/ptcg/jp/SV2a/ARTFCT-PTCG-JP-SV2A-1.webp",
        ]
        exact_map, norm_map = mig.build_oss_set_cover_index(keys, key_prefix="media_cache")
        self.assertEqual(
            mig.match_set_cover_path("OPCG", "EN", "OPCG-EN-EB01", "EB-01", exact_map, norm_map),
            "sets/opcg/en/eb01.webp",
        )
        self.assertEqual(
            mig.match_set_cover_path("PTCG", "JP", "PTCG-JP-SV2A", "SV2a", exact_map, norm_map),
            "sets/ptcg/jp/sv2a.webp",
        )
        self.assertIsNone(
            mig.match_set_cover_path("PTCG", "JP", "PTCG-JP-MISSING", "MISSING", exact_map, norm_map)
        )

    def test_boolean_and_empty_normalization(self) -> None:
        self.assertIs(mig.normalize_bool(1), True)
        self.assertIs(mig.normalize_bool(0), False)
        self.assertIs(mig.normalize_bool("true"), True)
        self.assertIsNone(mig.normalize_bool(None))
        self.assertIsNone(mig.normalize_empty_to_null("   "))
        self.assertEqual(mig.normalize_empty_to_null("2026-12-07"), "2026-12-07")

    def test_preflight_dry_run_detects_pass_and_orphans_on_synthetic_dbs(self) -> None:
        with tempfile.TemporaryDirectory(prefix="artfct-card-intel-test-") as tmp:
            root = Path(tmp)
            (root / "01_catalog").mkdir()
            (root / "02_price_engine").mkdir()
            (root / "03_grading_intel").mkdir()

            c1 = sqlite3.connect(root / "01_catalog" / "artfct_catalog.sqlite")
            c1.executescript(
                """
                CREATE TABLE games (game_code TEXT, game_name TEXT, is_active INTEGER, created_at TEXT);
                CREATE TABLE rarities (rarity_id TEXT, game_code TEXT, rarity_code TEXT, rarity_name_tc TEXT, rarity_name_en TEXT, display_order INTEGER);
                CREATE TABLE sets (set_id TEXT, game_code TEXT, language TEXT, language_priority_rank INTEGER, set_code TEXT, series_era TEXT, set_name_primary TEXT, set_name_jp TEXT, set_name_en TEXT, set_name_sc TEXT, set_name_tc TEXT, release_date TEXT, release_year INTEGER, printed_total INTEGER, max_card_number INTEGER, card_count INTEGER, updated_at TEXT);
                CREATE TABLE cards (canonical_id TEXT, game_code TEXT, set_id TEXT, language TEXT, language_priority_rank INTEGER, set_code TEXT, name_jp TEXT, name_en TEXT, name_sc TEXT, name_tc TEXT, card_number TEXT, sort_number INTEGER, rarity TEXT, illustrator TEXT, image_path TEXT, concept_id TEXT, catalog_origin TEXT, updated_at TEXT);
                CREATE TABLE card_variants (variant_canonical_id TEXT, base_canonical_id TEXT, variant_label TEXT, variant_name TEXT, finish TEXT, print_edition TEXT, image_path TEXT, updated_at TEXT);
                CREATE TABLE search_aliases (alias_id TEXT, game_code TEXT, target_type TEXT, canonical_id TEXT, national_dex INTEGER, alias_text TEXT, alias_norm TEXT, alias_type TEXT, language TEXT);
                CREATE TABLE market_snapshots (snapshot_id TEXT, canonical_id TEXT, base_canonical_id TEXT, variant_canonical_id TEXT, is_variant INTEGER, condition_type TEXT, grader TEXT, grade TEXT, price_type TEXT, amount REAL, currency TEXT, market_region TEXT, market_channel TEXT, as_of_date TEXT, captured_at TEXT);
                CREATE TABLE sold_transactions (transaction_id TEXT, canonical_id TEXT, variant_canonical_id TEXT, grader TEXT, grade TEXT, sold_price REAL, currency TEXT, sold_at TEXT, market_channel TEXT, is_verified INTEGER, region_code TEXT, is_outlier INTEGER, verification_tier TEXT);
                CREATE TABLE grading_population (pop_record_id TEXT, canonical_id TEXT, grader TEXT, total_pop INTEGER, gem_rate REAL, pop_as_of TEXT, grades_json TEXT, updated_at TEXT);
                INSERT INTO games VALUES ('PTCG', 'Pokemon TCG', 1, '2026-12-07T00:00:00Z');
                INSERT INTO sets VALUES ('PTCG-JP-SV2A', 'PTCG', 'JP', 1, 'SV2a', 'Scarlet & Violet', '151', '151', '151', NULL, NULL, '2023-06-16', 2023, 165, 210, 1, '2026-12-07T00:00:00Z');
                INSERT INTO cards VALUES ('CID-1', 'PTCG', 'PTCG-JP-SV2A', 'JP', 1, 'SV2a', 'ピカチュウ', 'Pikachu', NULL, NULL, '173/165', 173, 'AR', 'Artist', 'cards/ptcg/jp/SV2a/CID-1.webp', NULL, 'OFFICIAL_CATALOG', '2026-12-07T00:00:00Z');
                """
            )
            c1.close()

            (root / "01_catalog" / "release_manifest.json").write_text(
                json.dumps({
                    "taxonomy": {
                        "series_era": {"PTCG": [{"display_en": "Scarlet & Violet", "display_tc": "朱紫", "display_order": 1}]},
                        "variant_labels": [{"label_en": "Master Ball Pattern", "label_tc": "大師球閃"}],
                    }
                }),
                encoding="utf-8",
            )

            c2 = sqlite3.connect(root / "02_price_engine" / "artfct_prices.sqlite")
            c2.executescript(
                """
                CREATE TABLE external_card_mappings (mapping_id INTEGER, canonical_id TEXT, variant_id TEXT, source_platform TEXT, external_item_id TEXT, external_query_rule TEXT, language_code TEXT, condition_scope TEXT, grading_company TEXT, grade TEXT, match_confidence REAL, review_status TEXT, refresh_tier TEXT, last_synced_at TEXT, created_at TEXT, updated_at TEXT);
                CREATE TABLE partner_stores (store_id TEXT, store_name TEXT, store_type TEXT, region_code TEXT, district TEXT, ingestion_method TEXT, trust_weight REAL, status TEXT, created_at TEXT);
                CREATE TABLE licensed_history_cache (history_id INTEGER, canonical_id TEXT, variant_id TEXT, source_provider TEXT, price_date TEXT, condition_type TEXT, grading_company TEXT, grade TEXT, currency TEXT, price_value REAL, raw_snapshot_ref TEXT, ingested_at TEXT);
                CREATE TABLE owned_external_sales (sale_id INTEGER, canonical_id TEXT, variant_id TEXT, source_platform TEXT, source_tx_id TEXT, sold_at TEXT, price_original REAL, currency TEXT, fx_rate_to_usd REAL, price_usd REAL, condition_type TEXT, raw_condition TEXT, grading_company TEXT, grade TEXT, region_code TEXT, is_outlier INTEGER, raw_snapshot_ref TEXT, ingested_at TEXT);
                CREATE TABLE owned_external_chart_history (chart_id INTEGER, canonical_id TEXT, variant_id TEXT, source_platform TEXT, condition_type TEXT, grading_company TEXT, grade TEXT, price_date TEXT, price_jpy REAL, price_usd REAL, raw_snapshot_ref TEXT, fetched_at TEXT);
                CREATE TABLE partner_store_sales (partner_sale_id INTEGER, canonical_id TEXT, variant_id TEXT, partner_store_id TEXT, store_tx_ref TEXT, channel TEXT, sold_at TEXT, price_original REAL, currency TEXT, fx_rate_to_usd REAL, price_usd REAL, condition_type TEXT, raw_condition TEXT, grading_company TEXT, grade TEXT, region_code TEXT, is_outlier INTEGER, verification_tier TEXT, raw_snapshot_ref TEXT, ingested_at TEXT);
                CREATE TABLE owned_artfct_sales (artfct_sale_id INTEGER, canonical_id TEXT, variant_id TEXT, order_id TEXT, sold_at TEXT, price_original REAL, currency TEXT, fx_rate_to_usd REAL, price_usd REAL, condition_type TEXT, raw_condition TEXT, grading_company TEXT, grade TEXT, region_code TEXT, is_outlier INTEGER, verification_tier TEXT, raw_snapshot_ref TEXT, ingested_at TEXT);
                CREATE TABLE daily_price_rollups (rollup_id INTEGER, canonical_id TEXT, variant_id TEXT, price_date TEXT, source_type TEXT, region_code TEXT, condition_type TEXT, grading_company TEXT, grade TEXT, currency TEXT, median_price REAL, avg_price REAL, low_price REAL, high_price REAL, sales_volume INTEGER, contributing_stores_count INTEGER, updated_at TEXT);
                INSERT INTO daily_price_rollups VALUES (1, 'CID-1', NULL, '2026-12-07', 'blended_index', 'JP', 'RAW', NULL, NULL, 'USD', 20.0, 20.0, 19.0, 21.0, 5, 0, '2026-12-07T00:00:00Z');
                """
            )
            c2.close()

            c3 = sqlite3.connect(root / "03_grading_intel" / "artfct_grading_intel.sqlite")
            c3.executescript(
                """
                CREATE TABLE grading_agency_standards (standard_id INTEGER, grading_company TEXT, grade_code TEXT, grade_label TEXT, numeric_rank REAL, scale_system TEXT, score_min INTEGER, score_max INTEGER, front_lr_max_ratio REAL, front_tb_max_ratio REAL, front_secondary_axis_max_ratio REAL, back_centering_max_ratio REAL, corners_tolerance TEXT, edges_tolerance TEXT, surface_tolerance TEXT, subgrade_cap_rule TEXT, centering_weight_policy TEXT, official_pop_public INTEGER, rule_confidence TEXT, notes TEXT, updated_at TEXT);
                CREATE TABLE external_pop_mappings (mapping_id INTEGER, canonical_id TEXT, variant_id TEXT, grading_company TEXT, mapping_scope TEXT, external_set_id TEXT, external_card_id TEXT, pop_url TEXT, mapping_status TEXT, match_confidence REAL, notes TEXT, last_synced_at TEXT, created_at TEXT, updated_at TEXT);
                CREATE TABLE card_population_snapshots (snapshot_id INTEGER, canonical_id TEXT, variant_id TEXT, grading_company TEXT, pop_availability_status TEXT, total_graded INTEGER, pop_grade_10_pristine INTEGER, pop_grade_10_gem INTEGER, pop_grade_9_5 INTEGER, pop_grade_9 INTEGER, pop_grade_8_and_below INTEGER, gem_rate REAL, snapshot_date TEXT, data_origin TEXT, external_spec_id TEXT, source_url TEXT, raw_snapshot_ref TEXT, fetched_at TEXT);
                CREATE TABLE psa_refresh_queue (queue_id INTEGER, canonical_id TEXT, variant_id TEXT, cert_number TEXT, psa_spec_id TEXT, priority_score REAL, last_refreshed_at TEXT, status TEXT, source_hint TEXT, last_error TEXT, created_at TEXT, updated_at TEXT);
                CREATE TABLE api_quota_ledger (ledger_id INTEGER, provider TEXT, quota_date_utc TEXT, calls_used INTEGER, daily_limit INTEGER, updated_at TEXT);
                INSERT INTO card_population_snapshots VALUES (1, 'CID-1', NULL, 'ARS', 'official_unreleased', NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2026-12-07', 'agency_direct', NULL, NULL, NULL, '2026-12-07T00:00:00Z');
                """
            )
            c3.close()

            report = mig.run_preflight_audit(root, skip_oss=True)
            self.assertEqual(report["status"], "PASS")
            self.assertEqual(report["derived_release_groups"], {"special": 1})
            self.assertEqual(report["taxonomy_counts"], {"taxonomy_series_eras": 1, "taxonomy_variant_labels": 1})

            c2_mut = sqlite3.connect(root / "02_price_engine" / "artfct_prices.sqlite")
            c2_mut.execute(
                "INSERT INTO daily_price_rollups VALUES (2, 'ORPHAN-999', NULL, '2026-12-07', 'blended_index', 'JP', 'RAW', NULL, NULL, 'USD', 10.0, 10.0, 10.0, 10.0, 1, 0, '2026-12-07T00:00:00Z')"
            )
            c2_mut.commit()
            c2_mut.close()
            fail_report = mig.run_preflight_audit(root, skip_oss=True)
            self.assertEqual(fail_report["status"], "FAIL")
            self.assertEqual(fail_report["orphan_checks"]["price_engine.daily_price_rollups"], 1)

    def test_v2_1_and_v2_6_migration_sql_contract_tokens(self) -> None:
        files = mig.list_migration_sql_files(mig.DEFAULT_MIGRATIONS_DIR)
        names = [p.name for p in files]
        self.assertEqual(names, sorted(names))
        self.assertIn("0001_card_intel_v2_baseline.sql", names)
        self.assertIn("0002_card_intel_app_v2_and_admin_ops.sql", names)
        self.assertIn("0011_sealed_8brands_and_price_trust.sql", names)
        v21_sql = next(p for p in files if p.name.startswith("0002_")).read_text(encoding="utf-8")
        for token in (
            "CREATE SCHEMA IF NOT EXISTS telemetry;",
            "CREATE SCHEMA IF NOT EXISTS admin_ops;",
            "ADD COLUMN IF NOT EXISTS cover_type",
            "ADD COLUMN IF NOT EXISTS flagship_priority",
            "ADD COLUMN IF NOT EXISTS local_image_count",
            "ADD COLUMN IF NOT EXISTS priced_card_count",
            "catalog.community_slang_entries",
            "price_engine.card_price_summary",
            "price_engine.refresh_card_price_summary()",
            "UPPER(base_currency)",
            "UPPER(quote_currency) = 'HKD'",
            "grading_intel.agency_fee_schedules",
            "telemetry.search_correction_events",
            "telemetry.telemetry_events",
            "admin_ops.audit_logs",
            "admin_ops.manual_overrides",
            "admin_ops.import_jobs",
        ):
            self.assertIn(token, v21_sql)

        v26_sql = next(p for p in files if p.name.startswith("0011_")).read_text(encoding="utf-8")
        for token in (
            "catalog.sealed_products",
            "catalog.sealed_box_contents",
            "catalog.sealed_product_aliases",
            "catalog.sealed_barcodes",
            "price_engine.sealed_market_prices",
            "freshness_status",
            "catalog_market_index",
            "catalog.v_missing_tc_titles",
            "'LOR'",
            "'RFB'",
            "'MTG'",
            "'WS'",
            "'UA'",
        ):
            self.assertIn(token, v26_sql)

    def test_flagship_priority_and_community_slang_loader(self) -> None:
        self.assertEqual(mig.derive_flagship_priority("SV2a"), 100)
        self.assertEqual(mig.derive_flagship_priority("OP-05"), 60)
        self.assertEqual(mig.derive_flagship_priority("OP05"), 60)
        self.assertEqual(mig.derive_flagship_priority("SV1S"), 0)

        with tempfile.TemporaryDirectory(prefix="artfct-slang-test-") as tmp:
            slang_file = Path(tmp) / "community_slang.json"
            slang_file.write_text(
                json.dumps({
                    "version": "1.0.0",
                    "entries": [
                        {
                            "id": "ptcg-van-gogh-pikachu",
                            "game": "PTCG",
                            "category": "card_slang",
                            "canonicalName": "Pikachu with Grey Felt Hat",
                            "displayHint": "灰帽比卡超",
                            "slang": ["梵高皮", "灰帽比卡超"],
                            "targetQueries": ["Pikachu with Grey Felt Hat"],
                            "targetSetCodes": ["SVP"],
                            "targetCardNumbers": ["085"],
                            "canonicalIds": ["CID-1"],
                        }
                    ],
                }),
                encoding="utf-8",
            )
            entries = mig.load_community_slang_entries(slang_file)
            self.assertEqual(len(entries), 1)
            self.assertEqual(entries[0]["slang_id"], "ptcg-van-gogh-pikachu")
            self.assertEqual(entries[0]["slang_terms"], ["梵高皮", "灰帽比卡超"])

    def test_incremental_merge_sql_protects_manual_overrides_and_pg_extensions(self) -> None:
        sets_spec = next(s for s in mig.TABLE_COPY_SPECS if s.pg_table == "catalog.sets")
        protected_sql = mig.build_incremental_merge_sql(
            sets_spec, "pg_temp.stg_catalog_sets", force_override_locked=False
        )
        self.assertIn("ON CONFLICT (set_id) DO UPDATE SET", protected_sql)
        self.assertIn("admin_ops.manual_overrides mo", protected_sql)
        self.assertIn("COALESCE(EXCLUDED.cover_image_path, catalog.sets.cover_image_path)", protected_sql)
        self.assertIn("COALESCE(NULLIF(EXCLUDED.flagship_priority, 0), catalog.sets.flagship_priority)", protected_sql)

        forced_sql = mig.build_incremental_merge_sql(
            sets_spec, "pg_temp.stg_catalog_sets", force_override_locked=True
        )
        self.assertNotIn("admin_ops.manual_overrides", forced_sql)
        self.assertIn("COALESCE(EXCLUDED.cover_image_path, catalog.sets.cover_image_path)", forced_sql)

    def test_incremental_diff_calculator_respects_locks_and_force_override(self) -> None:
        existing = {
            "SET-1": {"set_name_tc": "人工校正名稱", "cover_image_path": "sets/ptcg/jp/sv2a.webp", "card_count": 165},
            "SET-2": {"set_name_tc": "舊名稱", "cover_image_path": None, "card_count": 100},
        }
        incoming = {
            "SET-1": {"set_name_tc": "SQLite 舊名稱", "cover_image_path": None, "card_count": 165},
            "SET-2": {"set_name_tc": "新名稱", "cover_image_path": None, "card_count": 100},
            "SET-3": {"set_name_tc": "全新系列", "cover_image_path": None, "card_count": 50},
        }
        locks = {"SET-1": {"set_name_tc"}}

        diff_protected = mig.compute_incremental_table_diff(
            existing,
            incoming,
            compare_cols=("set_name_tc", "cover_image_path", "card_count"),
            locked_fields_by_pk=locks,
            preserve_null_cols=frozenset({"cover_image_path"}),
            force_override_locked=False,
        )
        self.assertEqual(diff_protected["inserts"], 1)
        self.assertEqual(diff_protected["updates"], 1)
        self.assertEqual(diff_protected["unchanged"], 1)
        self.assertEqual(diff_protected["locked_field_skips"], 1)
        self.assertEqual(diff_protected["sample_locked_conflicts"][0]["record_pk"], "SET-1")

        diff_forced = mig.compute_incremental_table_diff(
            existing,
            incoming,
            compare_cols=("set_name_tc", "cover_image_path", "card_count"),
            locked_fields_by_pk=locks,
            preserve_null_cols=frozenset({"cover_image_path"}),
            force_override_locked=True,
        )
        self.assertEqual(diff_forced["inserts"], 1)
        self.assertEqual(diff_forced["updates"], 2)
        self.assertEqual(diff_forced["locked_field_skips"], 0)


if __name__ == "__main__":
    unittest.main()
