#!/usr/bin/env python3
"""
ARTFCT Card Intelligence (data_v2 + 04_sealed_catalog + 8-brand) -> PostgreSQL 18 Streaming & Incremental Migration Tool.

Features:
  - Read-only inspection of all 3 core SQLite DBs (`01_catalog`, `02_price_engine`, `03_grading_intel`)
    plus optional 4th Sealed Box DB (`04_sealed_catalog/artfct_sealed_catalog.sqlite`) across all 8 TCG brands
    (`PTCG, OPCG, YGO, LOR, RFB, MTG, WS, UA`).
  - Safe `--mode dry-run` (default) performing pre-flight validation, 0-orphan cross-DB integrity checks,
    anti-zero POP checks, deterministic `sets.release_group` & `flagship_priority` derivation,
    quarantined physical pack/3D-box/sealed-catalog set cover resolution (`--media-dir` or OSS),
    cross-lingual `zh-HK` (`name_tc`) auto-backfill counting, and `community_slang.json` validation.
  - High-speed `--mode apply` using `psycopg` v3 `COPY ... FROM STDIN`, ordered multi-file migrations
    (`migrations/*.sql`), 3-Tier Price Trust `card_price_summary` materialization, 7-agency HK grading fee
    seed, sequence sync, and automatic post-import QA gates.
  - Incremental modes (`--mode incremental-preview` and `--mode incremental-apply`) with field-level
    override protection (`admin_ops.manual_overrides`).
  - Strictly redacts all credentials and connection strings in logs and reports.
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import hmac
import json
import os
import re
import sqlite3
import struct
import subprocess
import sys
import time
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Sequence

# ----------------------------------------------------------------------------
# Constants & Table Specs
# ----------------------------------------------------------------------------

SERVICE_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_MIGRATIONS_DIR = SERVICE_ROOT / "migrations"
DEFAULT_DDL_PATH = DEFAULT_MIGRATIONS_DIR / "0001_card_intel_v2_baseline.sql"

ALL_EIGHT_CANONICAL_GAMES: tuple[tuple[str, str], ...] = (
    ("PTCG", "Pokemon TCG"),
    ("OPCG", "One Piece Card Game"),
    ("YGO", "Yu-Gi-Oh! OCG/TCG"),
    ("LOR", "Disney Lorcana"),
    ("RFB", "Riftbound"),
    ("MTG", "Magic: The Gathering"),
    ("WS", "Weiss Schwarz"),
    ("UA", "Union Arena"),
)

FLAGSHIP_SET_PRIORITY: dict[str, int] = {
    "SV2A": 100,
    "SV8A": 90,
    "SV4A": 80,
    "S6A": 70,
    "M6A": 68,
    "M2A": 65,
    "OP-05": 60,
    "OP05": 60,
    "OP-09": 50,
    "OP09": 50,
    "OP-01": 40,
    "OP01": 40,
}

# Verified bad / card-back / ad-banner / wrong-set duplicate set media files to quarantine permanently
QUARANTINED_SET_MEDIA_RELPATHS: frozenset[str] = frozenset({
    "sets/ptcg/tc/s-p.webp",
    "sets/ptcg/tc/smp-t.webp",
    "sets/ptcg/tc/sp-t.webp",
    "sets/ptcg/tc/sv-p.webp",
    "sets/ptcg/tc/svp-a.webp",
    "sets/ptcg/jp/m2a.webp",
    "sets/ptcg/jp/scrap14.webp",
    "sets/ptcg/jp/champroad.webp",
    "sets/ptcg/jp/svam.webp",
    "sets/ptcg/en/rum.webp",
    "sets/ptcg/en/hif-2.webp",
    "sets/ptcg/en/si-en.webp",
    "sets/ptcg/en/swsh09tg.webp",
    "sets/ptcg/en/svp.webp",
    "sets/ptcg/en/sve.webp",
    "sets/ptcg/en/mee.webp",
    "sets/ptcg/en/mep.webp",
    "sets/opcg/jp/op17.webp",
    "sets/opcg/jp/op-pr.webp",
})

_AD_BANNER_FILENAME_RE = re.compile(r"_(?:pre|re|ann)\.(?:webp|png|jpg|jpeg)$", re.IGNORECASE)
_PROMO_UMBRELLA_SET_RE = re.compile(
    r"^(?:SV-?P|S-?P|SM-?P|XY-?P|BW-?P|DP-?P|L-?P|PCG-?P|ADV-?P|P-?PROMO|PROMO|OP-?PR|OP-?LTD|SWSHP|SMP|SVP|MEP)$",
    re.IGNORECASE,
)
_PLACEHOLDER_TC_RE = re.compile(r"(?:寶可夢|宝可梦)系列\s*\(|官方構築牌組\s*\(")

DEFAULT_AGENCY_FEE_SCHEDULES: tuple[tuple[Any, ...], ...] = (
    ("PSA", "185.00", "65.00", "[]", "0.00", "45–65 日", False, "HK partner submission baseline (~HK$250 total)"),
    ("BGS", "220.00", "65.00", "[]", "0.00", "45–60 日", False, "HK partner submission baseline (~HK$285 total)"),
    ("CGC", "150.00", "60.00", "[]", "0.00", "30–45 日", False, "HK partner submission baseline (~HK$210 total)"),
    ("TAG", "180.00", "60.00", "[]", "0.00", "25–40 日", False, "HK partner submission baseline (~HK$240 total)"),
    ("ACE", "165.00", "60.00", "[]", "0.00", "35–50 日", False, "HK partner submission baseline (~HK$225 total)"),
    ("ARS", "260.00", "65.00", "[]", "0.00", "40–60 日", False, "JP/HK submission baseline (~HK$325 total)"),
    ("GEA", "110.00", "50.00", "[]", "0.00", "20–35 日", True, "Estimated HK baseline (~HK$160 total); calibrate with live partner quote"),
)

PRESERVE_IF_INCOMING_NULL_COLS: dict[str, frozenset[str]] = {
    "catalog.sets": frozenset({"cover_image_path", "cover_type", "symbol_image_path"}),
    "catalog.cards": frozenset({"card_type", "name_tc"}),
    "grading_intel.card_population_snapshots": frozenset({"grades_json"}),
}

PRESERVE_IF_INCOMING_ZERO_COLS: dict[str, frozenset[str]] = {
    "catalog.sets": frozenset({"flagship_priority"}),
}

DEFAULT_FX_RATES_TO_HKD: dict[str, tuple[str, str]] = {
    "HKD": ("1.000000", "bootstrap_seed"),
    "USD": ("7.800000", "bootstrap_seed"),
    "JPY": ("0.052000", "bootstrap_seed"),
    "TWD": ("0.240000", "bootstrap_seed"),
    "CNY": ("1.080000", "bootstrap_seed"),
    "EUR": ("8.450000", "bootstrap_seed"),
    "GBP": ("9.850000", "bootstrap_seed"),
}

IDENTITY_TABLES: list[tuple[str, str]] = [
    ("price_engine.external_card_mappings", "mapping_id"),
    ("price_engine.licensed_history_cache", "history_id"),
    ("price_engine.owned_external_sales", "sale_id"),
    ("price_engine.owned_external_chart_history", "chart_id"),
    ("price_engine.partner_store_sales", "partner_sale_id"),
    ("price_engine.owned_artfct_sales", "artfct_sale_id"),
    ("price_engine.daily_price_rollups", "rollup_id"),
    ("grading_intel.grading_agency_standards", "standard_id"),
    ("grading_intel.external_pop_mappings", "mapping_id"),
    ("grading_intel.card_population_snapshots", "snapshot_id"),
    ("grading_intel.psa_refresh_queue", "queue_id"),
    ("grading_intel.api_quota_ledger", "ledger_id"),
]


@dataclass(frozen=True)
class TableCopySpec:
    db_key: str  # "catalog" | "price_engine" | "grading_intel" | "sealed_catalog"
    sqlite_table: str
    pg_table: str
    pg_columns: tuple[str, ...]
    sqlite_select: str
    bool_cols: tuple[str, ...] = ()
    empty_to_null_cols: tuple[str, ...] = ()


TABLE_COPY_SPECS: tuple[TableCopySpec, ...] = (
    # ---- 01_catalog (9 tables) ----
    TableCopySpec(
        db_key="catalog",
        sqlite_table="games",
        pg_table="catalog.games",
        pg_columns=("game_code", "game_name", "is_active", "created_at"),
        sqlite_select="SELECT game_code, game_name, is_active, created_at FROM games",
        bool_cols=("is_active",),
    ),
    TableCopySpec(
        db_key="catalog",
        sqlite_table="rarities",
        pg_table="catalog.rarities",
        pg_columns=("rarity_id", "game_code", "rarity_code", "rarity_name_tc", "rarity_name_en", "display_order"),
        sqlite_select="SELECT rarity_id, game_code, rarity_code, rarity_name_tc, rarity_name_en, display_order FROM rarities",
    ),
    TableCopySpec(
        db_key="catalog",
        sqlite_table="sets",
        pg_table="catalog.sets",
        pg_columns=(
            "set_id", "game_code", "language", "language_priority_rank", "set_code",
            "series_era", "set_name_primary", "set_name_jp", "set_name_en", "set_name_sc",
            "set_name_tc", "release_date", "release_year", "printed_total",
            "max_card_number", "card_count", "release_group", "cover_image_path",
            "cover_type", "symbol_image_path", "flagship_priority", "updated_at",
        ),
        sqlite_select=(
            "SELECT set_id, game_code, language, language_priority_rank, set_code, "
            "series_era, set_name_primary, set_name_jp, set_name_en, set_name_sc, "
            "set_name_tc, release_date, release_year, printed_total, "
            "max_card_number, card_count, updated_at FROM sets"
        ),
        empty_to_null_cols=("series_era", "release_date"),
    ),
    TableCopySpec(
        db_key="catalog",
        sqlite_table="cards",
        pg_table="catalog.cards",
        pg_columns=(
            "canonical_id", "game_code", "set_id", "language", "language_priority_rank",
            "set_code", "name_jp", "name_en", "name_sc", "name_tc", "card_number",
            "sort_number", "rarity", "card_type", "illustrator", "image_path",
            "concept_id", "catalog_origin", "updated_at",
        ),
        sqlite_select=(
            "SELECT canonical_id, game_code, set_id, language, language_priority_rank, "
            "set_code, name_jp, name_en, name_sc, name_tc, card_number, "
            "sort_number, rarity, NULL AS card_type, illustrator, image_path, "
            "concept_id, catalog_origin, updated_at FROM cards"
        ),
    ),
    TableCopySpec(
        db_key="catalog",
        sqlite_table="card_variants",
        pg_table="catalog.card_variants",
        pg_columns=(
            "variant_canonical_id", "base_canonical_id", "variant_label", "variant_name",
            "finish", "print_edition", "image_path", "updated_at",
        ),
        sqlite_select=(
            "SELECT variant_canonical_id, base_canonical_id, variant_label, variant_name, "
            "finish, print_edition, image_path, updated_at FROM card_variants"
        ),
    ),
    TableCopySpec(
        db_key="catalog",
        sqlite_table="search_aliases",
        pg_table="catalog.search_aliases",
        pg_columns=(
            "alias_id", "game_code", "target_type", "canonical_id", "national_dex",
            "alias_text", "alias_norm", "alias_type", "language",
        ),
        sqlite_select=(
            "SELECT alias_id, game_code, target_type, canonical_id, national_dex, "
            "alias_text, alias_norm, alias_type, language FROM search_aliases"
        ),
    ),
    TableCopySpec(
        db_key="catalog",
        sqlite_table="market_snapshots",
        pg_table="catalog.market_snapshots",
        pg_columns=(
            "snapshot_id", "canonical_id", "base_canonical_id", "variant_canonical_id",
            "is_variant", "condition_type", "grader", "grade", "price_type", "amount",
            "currency", "market_region", "market_channel", "as_of_date", "captured_at",
        ),
        sqlite_select=(
            "SELECT snapshot_id, canonical_id, base_canonical_id, variant_canonical_id, "
            "is_variant, condition_type, grader, grade, price_type, amount, "
            "currency, market_region, market_channel, as_of_date, captured_at FROM market_snapshots"
        ),
        bool_cols=("is_variant",),
    ),
    TableCopySpec(
        db_key="catalog",
        sqlite_table="sold_transactions",
        pg_table="catalog.sold_transactions",
        pg_columns=(
            "transaction_id", "canonical_id", "variant_canonical_id", "grader", "grade",
            "sold_price", "currency", "sold_at", "market_channel", "is_verified",
            "region_code", "is_outlier", "verification_tier",
        ),
        sqlite_select=(
            "SELECT transaction_id, canonical_id, variant_canonical_id, grader, grade, "
            "sold_price, currency, sold_at, market_channel, is_verified, "
            "region_code, is_outlier, verification_tier FROM sold_transactions"
        ),
        bool_cols=("is_verified", "is_outlier"),
    ),
    TableCopySpec(
        db_key="catalog",
        sqlite_table="grading_population",
        pg_table="catalog.grading_population",
        pg_columns=(
            "pop_record_id", "canonical_id", "grader", "total_pop", "gem_rate",
            "pop_as_of", "grades_json", "updated_at",
        ),
        sqlite_select=(
            "SELECT pop_record_id, canonical_id, grader, total_pop, gem_rate, "
            "pop_as_of, grades_json, updated_at FROM grading_population"
        ),
    ),
    # ---- 02_price_engine (8 tables) ----
    TableCopySpec(
        db_key="price_engine",
        sqlite_table="external_card_mappings",
        pg_table="price_engine.external_card_mappings",
        pg_columns=(
            "mapping_id", "canonical_id", "variant_id", "source_platform", "external_item_id",
            "external_query_rule", "language_code", "condition_scope", "grading_company",
            "grade", "match_confidence", "review_status", "refresh_tier", "last_synced_at",
            "created_at", "updated_at",
        ),
        sqlite_select=(
            "SELECT mapping_id, canonical_id, variant_id, source_platform, external_item_id, "
            "external_query_rule, language_code, condition_scope, grading_company, "
            "grade, match_confidence, review_status, refresh_tier, last_synced_at, "
            "created_at, updated_at FROM external_card_mappings"
        ),
        empty_to_null_cols=("last_synced_at",),
    ),
    TableCopySpec(
        db_key="price_engine",
        sqlite_table="partner_stores",
        pg_table="price_engine.partner_stores",
        pg_columns=(
            "store_id", "store_name", "store_type", "region_code", "district",
            "ingestion_method", "trust_weight", "status", "created_at",
        ),
        sqlite_select=(
            "SELECT store_id, store_name, store_type, region_code, district, "
            "ingestion_method, trust_weight, status, created_at FROM partner_stores"
        ),
    ),
    TableCopySpec(
        db_key="price_engine",
        sqlite_table="licensed_history_cache",
        pg_table="price_engine.licensed_history_cache",
        pg_columns=(
            "history_id", "canonical_id", "variant_id", "source_provider", "price_date",
            "condition_type", "grading_company", "grade", "currency", "price_value",
            "raw_snapshot_ref", "ingested_at",
        ),
        sqlite_select=(
            "SELECT history_id, canonical_id, variant_id, source_provider, price_date, "
            "condition_type, grading_company, grade, currency, price_value, "
            "raw_snapshot_ref, ingested_at FROM licensed_history_cache"
        ),
    ),
    TableCopySpec(
        db_key="price_engine",
        sqlite_table="owned_external_sales",
        pg_table="price_engine.owned_external_sales",
        pg_columns=(
            "sale_id", "canonical_id", "variant_id", "source_platform", "source_tx_id",
            "sold_at", "price_original", "currency", "fx_rate_to_usd", "price_usd",
            "condition_type", "raw_condition", "grading_company", "grade", "region_code",
            "is_outlier", "raw_snapshot_ref", "ingested_at",
        ),
        sqlite_select=(
            "SELECT sale_id, canonical_id, variant_id, source_platform, source_tx_id, "
            "sold_at, price_original, currency, fx_rate_to_usd, price_usd, "
            "condition_type, raw_condition, grading_company, grade, region_code, "
            "is_outlier, raw_snapshot_ref, ingested_at FROM owned_external_sales"
        ),
        bool_cols=("is_outlier",),
    ),
    TableCopySpec(
        db_key="price_engine",
        sqlite_table="owned_external_chart_history",
        pg_table="price_engine.owned_external_chart_history",
        pg_columns=(
            "chart_id", "canonical_id", "variant_id", "source_platform", "condition_type",
            "grading_company", "grade", "price_date", "price_jpy", "price_usd",
            "raw_snapshot_ref", "fetched_at",
        ),
        sqlite_select=(
            "SELECT chart_id, canonical_id, variant_id, source_platform, condition_type, "
            "grading_company, grade, price_date, price_jpy, price_usd, "
            "raw_snapshot_ref, fetched_at FROM owned_external_chart_history"
        ),
    ),
    TableCopySpec(
        db_key="price_engine",
        sqlite_table="partner_store_sales",
        pg_table="price_engine.partner_store_sales",
        pg_columns=(
            "partner_sale_id", "canonical_id", "variant_id", "partner_store_id", "store_tx_ref",
            "channel", "sold_at", "price_original", "currency", "fx_rate_to_usd", "price_usd",
            "condition_type", "raw_condition", "grading_company", "grade", "region_code",
            "is_outlier", "verification_tier", "raw_snapshot_ref", "ingested_at",
        ),
        sqlite_select=(
            "SELECT partner_sale_id, canonical_id, variant_id, partner_store_id, store_tx_ref, "
            "channel, sold_at, price_original, currency, fx_rate_to_usd, price_usd, "
            "condition_type, raw_condition, grading_company, grade, region_code, "
            "is_outlier, verification_tier, raw_snapshot_ref, ingested_at FROM partner_store_sales"
        ),
        bool_cols=("is_outlier",),
    ),
    TableCopySpec(
        db_key="price_engine",
        sqlite_table="owned_artfct_sales",
        pg_table="price_engine.owned_artfct_sales",
        pg_columns=(
            "artfct_sale_id", "canonical_id", "variant_id", "order_id", "sold_at",
            "price_original", "currency", "fx_rate_to_usd", "price_usd", "condition_type",
            "raw_condition", "grading_company", "grade", "region_code", "is_outlier",
            "verification_tier", "raw_snapshot_ref", "ingested_at",
        ),
        sqlite_select=(
            "SELECT artfct_sale_id, canonical_id, variant_id, order_id, sold_at, "
            "price_original, currency, fx_rate_to_usd, price_usd, condition_type, "
            "raw_condition, grading_company, grade, region_code, is_outlier, "
            "verification_tier, raw_snapshot_ref, ingested_at FROM owned_artfct_sales"
        ),
        bool_cols=("is_outlier",),
    ),
    TableCopySpec(
        db_key="price_engine",
        sqlite_table="daily_price_rollups",
        pg_table="price_engine.daily_price_rollups",
        pg_columns=(
            "rollup_id", "canonical_id", "variant_id", "price_date", "source_type",
            "region_code", "condition_type", "grading_company", "grade", "currency",
            "median_price", "avg_price", "low_price", "high_price", "sales_volume",
            "contributing_stores_count", "updated_at",
        ),
        sqlite_select=(
            "SELECT rollup_id, canonical_id, variant_id, price_date, source_type, "
            "region_code, condition_type, grading_company, grade, currency, "
            "median_price, avg_price, low_price, high_price, sales_volume, "
            "contributing_stores_count, updated_at FROM daily_price_rollups"
        ),
    ),
    # ---- 03_grading_intel (5 tables) ----
    TableCopySpec(
        db_key="grading_intel",
        sqlite_table="grading_agency_standards",
        pg_table="grading_intel.grading_agency_standards",
        pg_columns=(
            "standard_id", "grading_company", "grade_code", "grade_label", "numeric_rank",
            "scale_system", "score_min", "score_max", "front_lr_max_ratio",
            "front_tb_max_ratio", "front_secondary_axis_max_ratio", "back_centering_max_ratio",
            "corners_tolerance", "edges_tolerance", "surface_tolerance", "subgrade_cap_rule",
            "centering_weight_policy", "official_pop_public", "rule_confidence", "notes",
            "updated_at",
        ),
        sqlite_select=(
            "SELECT standard_id, grading_company, grade_code, grade_label, numeric_rank, "
            "scale_system, score_min, score_max, front_lr_max_ratio, "
            "front_tb_max_ratio, front_secondary_axis_max_ratio, back_centering_max_ratio, "
            "corners_tolerance, edges_tolerance, surface_tolerance, subgrade_cap_rule, "
            "centering_weight_policy, official_pop_public, rule_confidence, notes, "
            "updated_at FROM grading_agency_standards"
        ),
        bool_cols=("official_pop_public",),
    ),
    TableCopySpec(
        db_key="grading_intel",
        sqlite_table="external_pop_mappings",
        pg_table="grading_intel.external_pop_mappings",
        pg_columns=(
            "mapping_id", "canonical_id", "variant_id", "grading_company", "mapping_scope",
            "external_set_id", "external_card_id", "pop_url", "mapping_status",
            "match_confidence", "notes", "last_synced_at", "created_at", "updated_at",
        ),
        sqlite_select=(
            "SELECT mapping_id, canonical_id, variant_id, grading_company, mapping_scope, "
            "external_set_id, external_card_id, pop_url, mapping_status, "
            "match_confidence, notes, last_synced_at, created_at, updated_at "
            "FROM external_pop_mappings"
        ),
        empty_to_null_cols=("last_synced_at",),
    ),
    TableCopySpec(
        db_key="grading_intel",
        sqlite_table="card_population_snapshots",
        pg_table="grading_intel.card_population_snapshots",
        pg_columns=(
            "snapshot_id", "canonical_id", "variant_id", "grading_company",
            "pop_availability_status", "total_graded", "pop_grade_10_pristine",
            "pop_grade_10_gem", "pop_grade_9_5", "pop_grade_9", "pop_grade_8_and_below",
            "gem_rate", "grades_json", "snapshot_date", "data_origin", "external_spec_id",
            "source_url", "raw_snapshot_ref", "fetched_at",
        ),
        sqlite_select=(
            "SELECT snapshot_id, canonical_id, variant_id, grading_company, "
            "pop_availability_status, total_graded, pop_grade_10_pristine, "
            "pop_grade_10_gem, pop_grade_9_5, pop_grade_9, pop_grade_8_and_below, "
            "gem_rate, snapshot_date, data_origin, external_spec_id, "
            "source_url, raw_snapshot_ref, fetched_at FROM card_population_snapshots"
        ),
    ),
    TableCopySpec(
        db_key="grading_intel",
        sqlite_table="psa_refresh_queue",
        pg_table="grading_intel.psa_refresh_queue",
        pg_columns=(
            "queue_id", "canonical_id", "variant_id", "cert_number", "psa_spec_id",
            "priority_score", "last_refreshed_at", "status", "source_hint", "last_error",
            "created_at", "updated_at",
        ),
        sqlite_select=(
            "SELECT queue_id, canonical_id, variant_id, cert_number, psa_spec_id, "
            "priority_score, last_refreshed_at, status, source_hint, last_error, "
            "created_at, updated_at FROM psa_refresh_queue"
        ),
        empty_to_null_cols=("last_refreshed_at",),
    ),
    TableCopySpec(
        db_key="grading_intel",
        sqlite_table="api_quota_ledger",
        pg_table="grading_intel.api_quota_ledger",
        pg_columns=(
            "ledger_id", "provider", "quota_date_utc", "calls_used", "daily_limit", "updated_at",
        ),
        sqlite_select=(
            "SELECT ledger_id, provider, quota_date_utc, calls_used, daily_limit, updated_at "
            "FROM api_quota_ledger"
        ),
    ),
)

SEALED_TABLE_COPY_SPECS: tuple[TableCopySpec, ...] = (
    TableCopySpec(
        db_key="sealed_catalog",
        sqlite_table="sealed_products",
        pg_table="catalog.sealed_products",
        pg_columns=(
            "sealed_canonical_id", "game_code", "language", "product_category",
            "set_id", "set_code", "series_era", "name_jp", "name_en", "name_sc",
            "name_tc", "release_date", "release_year", "msrp_currency", "msrp_amount",
            "packs_count", "promo_cards_count", "shrink_wrap_standard", "image_path",
            "ocr_visual_tokens_json", "catalog_origin", "updated_at",
        ),
        sqlite_select=(
            "SELECT sealed_canonical_id, game_code, language, product_category, "
            "set_id, set_code, series_era, name_jp, name_en, name_sc, "
            "name_tc, release_date, release_year, msrp_currency, msrp_amount, "
            "packs_count, promo_cards_count, shrink_wrap_standard, image_path, "
            "ocr_visual_tokens_json, catalog_origin, updated_at FROM sealed_products"
        ),
        empty_to_null_cols=("set_id", "name_jp", "release_date", "msrp_currency", "image_path"),
    ),
    TableCopySpec(
        db_key="sealed_catalog",
        sqlite_table="sealed_box_contents",
        pg_table="catalog.sealed_box_contents",
        pg_columns=(
            "content_id", "sealed_canonical_id", "slot_type", "card_canonical_id",
            "card_number_hint", "item_label_tc", "item_label_sc", "item_label_en",
            "item_label_jp", "quantity",
        ),
        sqlite_select=(
            "SELECT content_id, sealed_canonical_id, slot_type, card_canonical_id, "
            "card_number_hint, item_label_tc, item_label_sc, item_label_en, "
            "item_label_jp, quantity FROM sealed_box_contents"
        ),
        empty_to_null_cols=("card_canonical_id", "card_number_hint", "item_label_jp"),
    ),
    TableCopySpec(
        db_key="sealed_catalog",
        sqlite_table="sealed_product_aliases",
        pg_table="catalog.sealed_product_aliases",
        pg_columns=(
            "alias_id", "sealed_canonical_id", "game_code", "language",
            "alias_type", "alias_text", "alias_norm",
        ),
        sqlite_select=(
            "SELECT alias_id, sealed_canonical_id, game_code, language, "
            "alias_type, alias_text, alias_norm FROM sealed_product_aliases"
        ),
    ),
    TableCopySpec(
        db_key="sealed_catalog",
        sqlite_table="sealed_barcodes",
        pg_table="catalog.sealed_barcodes",
        pg_columns=(
            "barcode", "symbology", "sealed_canonical_id", "verification_tier", "updated_at",
        ),
        sqlite_select=(
            "SELECT barcode, symbology, sealed_canonical_id, verification_tier, updated_at "
            "FROM sealed_barcodes"
        ),
    ),
    TableCopySpec(
        db_key="sealed_catalog",
        sqlite_table="sealed_market_prices",
        pg_table="price_engine.sealed_market_prices",
        pg_columns=(
            "price_id", "sealed_canonical_id", "price_date", "currency",
            "market_price_usd", "low_30d_usd", "high_30d_usd",
            "history_points_count", "source_track", "updated_at",
        ),
        sqlite_select=(
            "SELECT price_id, sealed_canonical_id, price_date, currency, "
            "market_price_usd, low_30d_usd, high_30d_usd, "
            "history_points_count, source_track, updated_at FROM sealed_market_prices"
        ),
    ),
)


# ----------------------------------------------------------------------------
# Pure Transformation Helpers (Unit-Tested)
# ----------------------------------------------------------------------------

_OPCG_DECK_RE = re.compile(r"^(?:ST|SD|FS)[-_]?\d+", re.IGNORECASE)
_OPCG_SPECIAL_RE = re.compile(r"^(?:EB|PRB|LT)[-_]?\d+", re.IGNORECASE)
_OPCG_PROMO_RE = re.compile(r"(?:^P(?:[-_]|\d|$)|PROMO|^OP[-_]?(?:PR|LTD|DD|RP)|ANN|CS\d|CHAMPION)", re.IGNORECASE)

_PTCG_PROMO_RE = re.compile(
    r"(?:PROMO|^SVP$|^SWSHP$|^SMP$|^XYP$|^BWP$|^HSP$|^DPP$|^NP$|^MEP$|^SVE$|^MEE$|[-_]P$|^P[-_]|^POP\d|^MCD|^PRIZE|GYM)",
    re.IGNORECASE,
)
_PTCG_DECK_RE = re.compile(
    r"(?:STARTER|DECK|BUILD|BATTLE\s*ACADEMY|TRAINER\s*BOX|CLASSIC|"
    r"^CLF$|^CLL$|^CLV$|^SVB$|^SGG$|^S8A-G$|^WCS23$|^BGS$|^BEGINNING-SET$|^TTBB|^CS4\.1C$|^CS[OJI]C$|^CSZC$|^CSMP|"
    r"^BA\d|^VSD|^SVD|^SVF|^SVG|^SVM|^SVK|^SVI$|^SVC$|^SVEL|^SVEM|^SVA[LMW]|^SVH[KM]|^SVJ[LP]|^SVLN|"
    r"^MB[DG]$|^MC$|^MP1$|^SI$|^SD$|^SF$|^SH$|^SK$|^SL$|^SP$|構築|起始|牌組|卡組|收藏箱|禮盒)",
    re.IGNORECASE,
)
_PTCG_SPECIAL_RE = re.compile(
    r"(?:^SV\d+A$|^S\d+[AB]$|^SM\d+[AB+]$|^SV\d+\.5$|^M\d+A$|151|CEL25|^CLB$|^SHF$|^PAF$|^PRE$|^SFA$|^CRZ$|^CP\d|HIGH\s*CLASS|ANNIVERSARY|SPECIAL|COLLECTION)",
    re.IGNORECASE,
)

_OTHER_BRAND_DECK_RE = re.compile(
    r"(?:^(?:SD|ST|TTD|TD|STR|SFD)[-_]?\d*|STARTER|STRUCTURE|TACTICAL|TRIAL\s*DECK|COMMANDER\s*DECK|構築|起始|牌組)",
    re.IGNORECASE,
)
_OTHER_BRAND_PROMO_RE = re.compile(
    r"(?:PROMO|^PR$|[-_]PR$|TOURNAMENT|CHAMPION|特典|紀念)",
    re.IGNORECASE,
)


def derive_release_group(
    game_code: str,
    set_code: str | None,
    series_era: str | None,
    set_name_primary: str | None = None,
) -> str:
    """Deterministically classifies a set into `expansion` | `deck` | `promo` | `special` across all 8 brands."""
    game = (game_code or "").strip().upper()
    code = (set_code or "").strip()
    era = (series_era or "").strip()
    name = (set_name_primary or "").strip()
    combined = f"{code} {name}"

    if game == "OPCG":
        era_low = era.lower()
        if "starter" in era_low or _OPCG_DECK_RE.search(code):
            return "deck"
        if "extra booster" in era_low or "premium booster" in era_low or _OPCG_SPECIAL_RE.search(code):
            return "special"
        if "promo" in era_low or _OPCG_PROMO_RE.search(code):
            return "promo"
        return "expansion"

    if game in ("YGO", "LOR", "RFB", "MTG", "WS", "UA"):
        if _OTHER_BRAND_PROMO_RE.search(code) or _OTHER_BRAND_PROMO_RE.search(name):
            return "promo"
        if _OTHER_BRAND_DECK_RE.search(code) or _OTHER_BRAND_DECK_RE.search(name):
            return "deck"
        return "expansion"

    # PTCG rules (note: Deck/Box check before Special so Classic CLF/CLL/CLV & Trainer Box svB go to `deck`)
    if _PTCG_PROMO_RE.search(code) or "promo" in name.lower():
        return "promo"
    if _PTCG_DECK_RE.search(code) or _PTCG_DECK_RE.search(name):
        return "deck"
    if _PTCG_SPECIAL_RE.search(code) or _PTCG_SPECIAL_RE.search(combined):
        return "special"
    return "expansion"


def derive_flagship_priority(set_code: str | None) -> int:
    """Returns deterministic flagship sort weight for CatalogBrowser (0 = standard)."""
    upper = (set_code or "").strip().upper()
    if not upper:
        return 0
    if upper in FLAGSHIP_SET_PRIORITY:
        return FLAGSHIP_SET_PRIORITY[upper]
    alnum = re.sub(r"[^A-Z0-9]", "", upper)
    return FLAGSHIP_SET_PRIORITY.get(alnum, 0)


def read_image_dims_fast(file_path: Path) -> tuple[int, int] | None:
    """Fast header-only PNG / WebP / JPEG dimension inspector."""
    try:
        buf = file_path.read_bytes()[:64]
        if len(buf) < 30:
            return None
        if buf[:4] == b"\x89PNG":
            w, h = struct.unpack(">II", buf[16:24])
            return (w, h) if w > 0 and h > 0 else None
        if buf[:4] == b"RIFF" and buf[8:12] == b"WEBP":
            chunk = buf[12:16]
            if chunk == b"VP8 ":
                w = struct.unpack("<H", buf[26:28])[0] & 0x3FFF
                h = struct.unpack("<H", buf[28:30])[0] & 0x3FFF
                return (w, h) if w > 0 and h > 0 else None
            if chunk == b"VP8L":
                bits = struct.unpack("<I", buf[21:25])[0]
                w = (bits & 0x3FFF) + 1
                h = ((bits >> 14) & 0x3FFF) + 1
                return (w, h) if w > 0 and h > 0 else None
            if chunk == b"VP8X":
                w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
                h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
                return (w, h) if w > 0 and h > 0 else None
        full = file_path.read_bytes()[:65536]
        if len(full) > 4 and full[0] == 0xFF and full[1] == 0xD8:
            offset = 2
            while offset + 9 < len(full):
                if full[offset] != 0xFF:
                    offset += 1
                    continue
                marker = full[offset + 1]
                if marker in (0xC0, 0xC1, 0xC2, 0xC3):
                    h, w = struct.unpack(">HH", full[offset + 5 : offset + 9])
                    return (w, h) if w > 0 and h > 0 else None
                if marker in (0xD8, 0xD9):
                    offset += 2
                    continue
                seg_len = struct.unpack(">H", buf[offset + 2 : offset + 4] if offset + 4 <= len(buf) else full[offset + 2 : offset + 4])[0]
                if seg_len < 2:
                    break
                offset += 2 + seg_len
    except Exception:
        return None
    return None


def is_valid_physical_set_cover_file(file_path: Path, rel_path: str) -> bool:
    """Blocks text logos (`ratio > 2.10` or `<240px`), 53,642-byte card backs, ad banners, and quarantined duplicates."""
    norm_rel = rel_path.strip().lstrip("/").lower()
    if norm_rel in QUARANTINED_SET_MEDIA_RELPATHS:
        return False
    if _AD_BANNER_FILENAME_RE.search(file_path.name):
        return False
    try:
        st = file_path.stat()
    except OSError:
        return False
    if st.st_size < 512 or st.st_size == 53642:
        return False
    dims = read_image_dims_fast(file_path)
    if not dims:
        return False
    w, h = dims
    if w < 240 or h < 240:
        return False
    return (w / h) <= 2.10


def build_local_media_set_cover_map(
    media_dir: Path,
    sets_rows: Sequence[tuple[Any, ...]],
    sealed_conn: sqlite3.Connection | None = None,
) -> tuple[dict[str, str], dict[str, int]]:
    """
    Resolves verified physical pack / 3D-box covers from local `media_cache/{sets,pack_covers}`
    and bridges missing sets from `04_sealed_catalog` (`sealed/...`) without single-card fallbacks.
    """
    exact_map: dict[tuple[str, str, str], str] = {}
    norm_map: dict[tuple[str, str, str], str] = {}
    valid_files = 0
    quarantined_files = 0

    for root_sub in ("sets", "pack_covers"):
        sub_dir = media_dir / root_sub
        if not sub_dir.is_dir():
            continue
        for fp in sorted(sub_dir.rglob("*")):
            if not fp.is_file() or fp.suffix.lower() not in (".webp", ".png", ".jpg", ".jpeg"):
                continue
            rel = fp.relative_to(media_dir).as_posix()
            parts = rel.split("/")
            if len(parts) != 4:
                continue
            if not is_valid_physical_set_cover_file(fp, rel):
                quarantined_files += 1
                continue
            valid_files += 1
            _, game, lang, filename = parts
            stem = os.path.splitext(filename)[0].lower()
            if not stem:
                continue
            g_up, l_up = game.upper(), lang.upper()
            exact_map.setdefault((g_up, l_up, stem), rel)
            alnum = re.sub(r"[^a-z0-9]", "", stem)
            if alnum:
                norm_map.setdefault((g_up, l_up, alnum), rel)

    # Bridge verified physical box covers from 04_sealed_catalog when available
    sealed_by_set_id: dict[str, str] = {}
    sealed_by_code: dict[tuple[str, str, str], str] = {}
    if sealed_conn is not None:
        cat_rank = {"BOOSTER_BOX": 1, "DECK_GIFT_SET": 2, "ETB_UPC": 3, "SPECIAL_BOX": 4, "BLISTER_COLLECTION": 5}
        rows = sealed_conn.execute(
            """
            SELECT game_code, language, set_id, set_code, product_category, image_path
            FROM sealed_products
            WHERE image_path IS NOT NULL AND TRIM(image_path) != ''
            """
        ).fetchall()
        rows_sorted = sorted(rows, key=lambda r: cat_rank.get(str(r[4] or ""), 9))
        for g, l, sid, scode, _pcat, img_rel in rows_sorted:
            rel_clean = str(img_rel).strip().lstrip("/")
            if not rel_clean.startswith("sealed/"):
                continue
            fp = media_dir / rel_clean
            if not fp.is_file():
                continue
            scode_str = str(scode or "").strip()
            if _PROMO_UMBRELLA_SET_RE.match(scode_str):
                continue
            if sid and str(sid).strip():
                sealed_by_set_id.setdefault(str(sid).strip(), rel_clean)
            if scode_str:
                g_up, l_up = str(g).upper(), str(l).upper()
                sealed_by_code.setdefault((g_up, l_up, scode_str.upper()), rel_clean)
                alnum = re.sub(r"[^A-Z0-9]", "", scode_str.upper())
                if alnum:
                    sealed_by_code.setdefault((g_up, l_up, alnum), rel_clean)

    cover_map: dict[str, str] = {}
    bridged_from_sealed = 0
    for row in sets_rows:
        set_id, g, l, sc = str(row[0]), str(row[1]), str(row[2]), str(row[3] or "")
        matched = match_set_cover_path(g, l, set_id, sc, exact_map, norm_map)
        if matched:
            cover_map[set_id] = matched
            continue
        if not _PROMO_UMBRELLA_SET_RE.match(sc.strip()):
            alnum_up = re.sub(r"[^A-Z0-9]", "", sc.strip().upper())
            bridged = (
                sealed_by_set_id.get(set_id)
                or sealed_by_code.get((g.upper(), l.upper(), sc.strip().upper()))
                or (sealed_by_code.get((g.upper(), l.upper(), alnum_up)) if alnum_up else None)
            )
            if bridged:
                cover_map[set_id] = bridged
                bridged_from_sealed += 1

    stats = {
        "valid_physical_files": valid_files,
        "quarantined_or_logo_files_blocked": quarantined_files,
        "matched_sets_total": len(cover_map),
        "bridged_from_sealed_catalog": bridged_from_sealed,
    }
    return cover_map, stats


def build_cross_lingual_card_tc_map(
    catalog_conn: sqlite3.Connection,
) -> tuple[dict[str, str], dict[tuple[str, str], str], dict[tuple[str, str], str]]:
    """
    Builds exact cross-lingual `zh-HK` (`name_tc`) lookup maps from existing TC/HK cards:
      - by_concept[concept_id] -> name_tc
      - by_game_en[(game_code, lower_name_en)] -> name_tc
      - by_game_jp[(game_code, name_jp)] -> name_tc
    """
    by_concept: dict[str, str] = {}
    by_game_en: dict[tuple[str, str], str] = {}
    by_game_jp: dict[tuple[str, str], str] = {}

    for g, nen, njp, ntc, cid_concept in catalog_conn.execute(
        """
        SELECT game_code, name_en, name_jp, name_tc, concept_id
        FROM cards
        WHERE name_tc IS NOT NULL AND TRIM(name_tc) != ''
        """
    ):
        tc_clean = str(ntc).strip()
        if not tc_clean or _PLACEHOLDER_TC_RE.search(tc_clean):
            continue
        # Skip pure ASCII strings pretending to be TC translations
        if tc_clean.isascii():
            continue
        g_up = str(g or "").upper()
        if cid_concept and str(cid_concept).strip():
            by_concept.setdefault(str(cid_concept).strip(), tc_clean)
        if nen and str(nen).strip():
            by_game_en.setdefault((g_up, str(nen).strip().lower()), tc_clean)
        if njp and str(njp).strip():
            by_game_jp.setdefault((g_up, str(njp).strip()), tc_clean)

    return by_concept, by_game_en, by_game_jp


_ALLOWED_SLANG_CATEGORIES = frozenset({"card_slang", "hk_tw_synonym", "character_slang", "set_slang"})


def load_community_slang_entries(slang_path: Path) -> list[dict[str, Any]]:
    """Loads and validates `community_slang.json` entries for `catalog.community_slang_entries`."""
    data = json.loads(slang_path.read_text(encoding="utf-8"))
    raw_entries = data.get("entries") if isinstance(data, dict) else data
    if not isinstance(raw_entries, list):
        raise ValueError(f"Invalid community_slang JSON structure in {slang_path}")

    parsed: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for item in raw_entries:
        if not isinstance(item, dict):
            continue
        slang_id = str(item.get("id") or "").strip()
        game_code = str(item.get("game") or "").strip().upper()
        category = str(item.get("category") or "card_slang").strip()
        canonical_name = str(item.get("canonicalName") or "").strip()
        if not slang_id or not game_code or not canonical_name or slang_id in seen_ids:
            continue
        if category not in _ALLOWED_SLANG_CATEGORIES:
            category = "card_slang"
        seen_ids.add(slang_id)
        parsed.append({
            "slang_id": slang_id,
            "game_code": game_code,
            "category": category,
            "canonical_name": canonical_name,
            "display_hint": normalize_empty_to_null(item.get("displayHint")),
            "slang_terms": [str(s).strip() for s in (item.get("slang") or []) if str(s).strip()],
            "target_queries": [str(s).strip() for s in (item.get("targetQueries") or []) if str(s).strip()],
            "target_set_codes": [str(s).strip() for s in (item.get("targetSetCodes") or []) if str(s).strip()],
            "target_card_numbers": [str(s).strip() for s in (item.get("targetCardNumbers") or []) if str(s).strip()],
            "canonical_ids": [str(s).strip() for s in (item.get("canonicalIds") or []) if str(s).strip()],
        })
    return parsed


def list_migration_sql_files(
    migrations_dir: Path,
    explicit_ddl_path: Path | None = None,
) -> list[Path]:
    """Returns ordered SQL migration files to apply (`0001...sql`, `0002...sql`, ...)."""
    if explicit_ddl_path is not None:
        if not explicit_ddl_path.is_file():
            raise FileNotFoundError(f"DDL file not found: {explicit_ddl_path}")
        return [explicit_ddl_path]
    if not migrations_dir.is_dir():
        raise FileNotFoundError(f"Migrations directory not found: {migrations_dir}")
    files = sorted(p for p in migrations_dir.glob("*.sql") if p.is_file())
    if not files:
        raise FileNotFoundError(f"No .sql migration files found in {migrations_dir}")
    return files


def build_incremental_merge_sql(
    spec: TableCopySpec,
    staging_table: str,
    force_override_locked: bool = False,
) -> str:
    schema_name, table_name = spec.pg_table.split(".", 1)
    pk_col = spec.pg_columns[0]
    col_list = ", ".join(spec.pg_columns)
    non_pk_cols = spec.pg_columns[1:]
    preserve_null = PRESERVE_IF_INCOMING_NULL_COLS.get(spec.pg_table, frozenset())
    preserve_zero = PRESERVE_IF_INCOMING_ZERO_COLS.get(spec.pg_table, frozenset())

    assignments: list[str] = []
    for col in non_pk_cols:
        if col in preserve_null:
            incoming_expr = f"COALESCE(EXCLUDED.{col}, {spec.pg_table}.{col})"
        elif col in preserve_zero:
            incoming_expr = f"COALESCE(NULLIF(EXCLUDED.{col}, 0), {spec.pg_table}.{col})"
        else:
            incoming_expr = f"EXCLUDED.{col}"

        if force_override_locked:
            assignments.append(f"{col} = {incoming_expr}")
        else:
            lock_check = (
                f"EXISTS (SELECT 1 FROM admin_ops.manual_overrides mo "
                f"WHERE mo.schema_name = '{schema_name}' "
                f"AND mo.table_name = '{table_name}' "
                f"AND mo.record_pk = ({spec.pg_table}.{pk_col})::text "
                f"AND mo.field_name = '{col}')"
            )
            assignments.append(
                f"{col} = CASE WHEN {lock_check} THEN {spec.pg_table}.{col} ELSE {incoming_expr} END"
            )

    set_clause = ",\n    ".join(assignments)
    return (
        f"INSERT INTO {spec.pg_table} ({col_list})\n"
        f"SELECT {col_list} FROM {staging_table}\n"
        f"ON CONFLICT ({pk_col}) DO UPDATE SET\n"
        f"    {set_clause};"
    )


def compute_incremental_table_diff(
    existing_rows: dict[str, dict[str, Any]],
    incoming_rows: dict[str, dict[str, Any]],
    compare_cols: Sequence[str],
    locked_fields_by_pk: dict[str, set[str]],
    preserve_null_cols: frozenset[str] = frozenset(),
    preserve_zero_cols: frozenset[str] = frozenset(),
    force_override_locked: bool = False,
    sample_limit: int = 25,
) -> dict[str, Any]:
    inserts = 0
    updates = 0
    unchanged = 0
    locked_field_skips = 0
    locked_row_conflicts = 0
    sample_conflicts: list[dict[str, Any]] = []

    for pk, inc in incoming_rows.items():
        if pk not in existing_rows:
            inserts += 1
            continue
        cur = existing_rows[pk]
        locked = locked_fields_by_pk.get(pk, set())
        row_will_update = False
        row_has_locked_conflict = False

        for col in compare_cols:
            old_val = cur.get(col)
            new_val = inc.get(col)
            if col in preserve_null_cols and new_val is None:
                effective_new = old_val
            elif col in preserve_zero_cols and (new_val == 0 or new_val is None):
                effective_new = old_val
            else:
                effective_new = new_val

            if effective_new == old_val:
                continue

            if (not force_override_locked) and (col in locked):
                locked_field_skips += 1
                row_has_locked_conflict = True
                if len(sample_conflicts) < sample_limit:
                    sample_conflicts.append({
                        "record_pk": pk,
                        "field_name": col,
                        "locked_value": old_val,
                        "incoming_value": effective_new,
                    })
            else:
                row_will_update = True

        if row_has_locked_conflict:
            locked_row_conflicts += 1
        if row_will_update:
            updates += 1
        else:
            unchanged += 1

    return {
        "inserts": inserts,
        "updates": updates,
        "unchanged": unchanged,
        "locked_row_conflicts": locked_row_conflicts,
        "locked_field_skips": locked_field_skips,
        "sample_locked_conflicts": sample_conflicts,
    }


def normalize_bool(value: Any) -> bool | None:
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(int(value))
    text = str(value).strip().lower()
    if text in ("1", "true", "t", "yes"):
        return True
    if text in ("0", "false", "f", "no"):
        return False
    return None


def normalize_empty_to_null(value: Any) -> Any:
    if value is None:
        return None
    if isinstance(value, str) and not value.strip():
        return None
    return value


def build_oss_set_cover_index(
    oss_keys: Iterable[str],
    key_prefix: str = "media_cache",
) -> tuple[dict[tuple[str, str, str], str], dict[tuple[str, str, str], str]]:
    clean_prefix = key_prefix.strip().strip("/")
    prefix_with_slash = f"{clean_prefix}/" if clean_prefix else ""
    exact_map: dict[tuple[str, str, str], str] = {}
    norm_map: dict[tuple[str, str, str], str] = {}

    for raw_key in oss_keys:
        rel = raw_key.lstrip("/")
        if prefix_with_slash and rel.startswith(prefix_with_slash):
            rel = rel[len(prefix_with_slash):]
        if rel.lower() in QUARANTINED_SET_MEDIA_RELPATHS:
            continue
        parts = rel.split("/")
        if len(parts) != 4 or parts[0].lower() not in ("sets", "pack_covers"):
            continue
        _, game, lang, filename = parts
        if _AD_BANNER_FILENAME_RE.search(filename):
            continue
        stem = os.path.splitext(filename)[0].lower()
        if not stem:
            continue
        key_exact = (game.upper(), lang.upper(), stem)
        exact_map[key_exact] = rel
        alnum = re.sub(r"[^a-z0-9]", "", stem)
        if alnum:
            norm_map.setdefault((game.upper(), lang.upper(), alnum), rel)
    return exact_map, norm_map


def match_set_cover_path(
    game_code: str,
    language: str,
    set_id: str,
    set_code: str,
    exact_map: dict[tuple[str, str, str], str],
    norm_map: dict[tuple[str, str, str], str],
) -> str | None:
    g = game_code.upper()
    l = language.upper()
    code_low = (set_code or "").strip().lower()
    suffix_low = set_id.split("-", 2)[-1].lower() if "-" in set_id else code_low
    code_alnum = re.sub(r"[^a-z0-9]", "", code_low)

    return (
        exact_map.get((g, l, code_low))
        or exact_map.get((g, l, suffix_low))
        or (norm_map.get((g, l, code_alnum)) if code_alnum else None)
    )


def extract_taxonomy_from_manifest(
    manifest_path: Path,
) -> tuple[list[tuple[str, str, str, str, int]], list[tuple[str, str, int]]]:
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    taxonomy = data.get("taxonomy") or {}
    eras_out: list[tuple[str, str, str, str, int]] = []
    for game_code, entries in (taxonomy.get("series_era") or {}).items():
        for entry in entries:
            en = str(entry["display_en"]).strip()
            tc = str(entry["display_tc"]).strip()
            order = int(entry["display_order"])
            eras_out.append((str(game_code).upper(), en, en, tc, order))

    variants_out: list[tuple[str, str, int]] = []
    for idx, entry in enumerate(taxonomy.get("variant_labels") or []):
        en = str(entry["label_en"]).strip()
        tc = str(entry["label_tc"]).strip()
        variants_out.append((en, tc, idx))
    return eras_out, variants_out


# ----------------------------------------------------------------------------
# Aliyun OSS V4 ListObjectsV2 (Zero Dependencies, Secrets Redacted)
# ----------------------------------------------------------------------------

def load_dotenv_file(env_file: Path) -> dict[str, str]:
    parsed: dict[str, str] = {}
    if not env_file.is_file():
        return parsed
    for line in env_file.read_text(encoding="utf-8").splitlines():
        s = line.strip()
        if not s or s.startswith("#") or "=" not in s:
            continue
        k, v = s.split("=", 1)
        parsed[k.strip()] = v.strip().strip('"').strip("'")
    return parsed


def _rfc3986_encode(val: str) -> str:
    return urllib.parse.quote(val, safe="-_.~")


def _hmac_sha256(key: bytes | str, data: str) -> bytes:
    key_bytes = key if isinstance(key, bytes) else key.encode("utf-8")
    return hmac.new(key_bytes, data.encode("utf-8"), hashlib.sha256).digest()


def list_oss_set_cover_keys(env: dict[str, str]) -> list[str]:
    bucket = (env.get("ALIYUN_OSS_BUCKET") or "").strip()
    region = (env.get("ALIYUN_OSS_REGION") or "").strip().lower()
    region = re.sub(r"^https?://", "", region)
    region = re.sub(r"\.aliyuncs\.com.*$", "", region)
    region = region.removeprefix("oss-")
    ak = (env.get("ALIYUN_OSS_ACCESS_KEY_ID") or "").strip()
    sk = (env.get("ALIYUN_OSS_ACCESS_KEY_SECRET") or "").strip()
    sts_token = (env.get("ALIYUN_OSS_SECURITY_TOKEN") or "").strip()
    key_prefix = (env.get("ALIYUN_OSS_KEY_PREFIX") or "").strip().strip("/")

    if not (bucket and region and ak and sk):
        return []

    host = f"{bucket}.oss-{region}.aliyuncs.com"
    origin = f"https://{host}"
    list_prefix = f"{key_prefix}/sets/" if key_prefix else "sets/"

    all_keys: list[str] = []
    token: str | None = None
    for _ in range(30):
        now = datetime.datetime.now(datetime.timezone.utc)
        ds = now.strftime("%Y%m%d")
        iso = now.strftime("%Y%m%dT%H%M%SZ")
        scope = f"{ds}/{region}/oss/aliyun_v4_request"
        entries: list[tuple[str, str]] = [
            ("list-type", "2"),
            ("max-keys", "1000"),
            ("prefix", list_prefix),
            ("x-oss-additional-headers", "host"),
            ("x-oss-credential", f"{ak}/{scope}"),
            ("x-oss-date", iso),
            ("x-oss-expires", "300"),
            ("x-oss-signature-version", "OSS4-HMAC-SHA256"),
        ]
        if sts_token:
            entries.append(("x-oss-security-token", sts_token))
        if token:
            entries.append(("continuation-token", token))
        entries.sort(key=lambda item: item[0])

        cqs = "&".join(f"{_rfc3986_encode(k)}={_rfc3986_encode(v)}" for k, v in entries)
        canonical_req = "\n".join([
            "GET",
            f"/{_rfc3986_encode(bucket)}/",
            cqs,
            f"host:{host}\n",
            "host",
            "UNSIGNED-PAYLOAD",
        ])
        string_to_sign = "\n".join([
            "OSS4-HMAC-SHA256",
            iso,
            scope,
            hashlib.sha256(canonical_req.encode("utf-8")).hexdigest(),
        ])
        k_date = _hmac_sha256(f"aliyun_v4{sk}", ds)
        k_region = _hmac_sha256(k_date, region)
        k_service = _hmac_sha256(k_region, "oss")
        k_signing = _hmac_sha256(k_service, "aliyun_v4_request")
        signature = hmac.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
        url = f"{origin}/?{cqs}&x-oss-signature={signature}"

        xml = _fetch_xml(url)
        if "<Error>" in xml:
            code = re.search(r"<Code>([^<]+)</Code>", xml)
            raise RuntimeError(f"OSS ListObjectsV2 failed: {code.group(1) if code else 'UnknownError'}")
        all_keys.extend(re.findall(r"<Key>([^<]+)</Key>", xml))
        next_match = re.search(r"<NextContinuationToken>([^<]+)</NextContinuationToken>", xml)
        if not next_match:
            break
        token = next_match.group(1)
    return all_keys


def _fetch_xml(url: str) -> str:
    try:
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.read().decode("utf-8")
    except Exception:
        return subprocess.check_output(
            ["curl", "-sS", "--max-time", "20", url],
            text=True,
            encoding="utf-8",
        )


# ----------------------------------------------------------------------------
# SQLite Pre-Flight Audit & Cross-DB Integrity Gate
# ----------------------------------------------------------------------------

def open_sqlite_ro(path: Path) -> sqlite3.Connection:
    if not path.is_file():
        raise FileNotFoundError(f"Required SQLite database not found: {path}")
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        conn.execute("SELECT 1 FROM sqlite_master LIMIT 1").fetchone()
        return conn
    except sqlite3.OperationalError:
        conn.close()
        return sqlite3.connect(f"file:{path}?mode=ro&immutable=1", uri=True)


def resolve_handoff_sqlite_paths(data_dir: Path) -> dict[str, Path]:
    """Resolves `data_v3` (`staging`/`preview`) or `data_v2` SQLite paths + optional 4th sealed DB."""
    def _pick(subdir: str, candidates: tuple[str, ...]) -> Path:
        for name in candidates:
            p = data_dir / subdir / name
            if p.is_file():
                return p
        return data_dir / subdir / candidates[0]

    return {
        "catalog": _pick("01_catalog", ("artfct_catalog_staging.sqlite", "artfct_catalog.sqlite")),
        "price_engine": _pick("02_price_engine", ("artfct_prices_preview.sqlite", "artfct_prices.sqlite")),
        "grading_intel": _pick("03_grading_intel", ("artfct_grading_intel.sqlite",)),
        "sealed_catalog": _pick("04_sealed_catalog", ("artfct_sealed_catalog.sqlite",)),
    }


def get_active_copy_specs(has_sealed_db: bool) -> tuple[TableCopySpec, ...]:
    if has_sealed_db:
        return TABLE_COPY_SPECS + SEALED_TABLE_COPY_SPECS
    return TABLE_COPY_SPECS


def run_preflight_audit(
    data_dir: Path,
    oss_env: dict[str, str] | None = None,
    skip_oss: bool = False,
    slang_json_path: Path | None = None,
    media_dir: Path | None = None,
) -> dict[str, Any]:
    """
    Runs read-only integrity, row-count, 0-orphan, anti-zero POP, release_group,
    flagship_priority, taxonomy, community_slang, optional `04_sealed_catalog`,
    and local `media_cache` / OSS `sets/` cover matching checks.
    """
    db_paths = resolve_handoff_sqlite_paths(data_dir)
    catalog_db = db_paths["catalog"]
    price_db = db_paths["price_engine"]
    grading_db = db_paths["grading_intel"]
    sealed_db = db_paths["sealed_catalog"]
    manifest_path = data_dir / "01_catalog" / "release_manifest.json"
    effective_media_dir = media_dir if (media_dir and media_dir.is_dir()) else (
        (data_dir / "media_cache") if (data_dir / "media_cache").is_dir() else None
    )

    has_sealed = sealed_db.is_file()
    conns: dict[str, sqlite3.Connection] = {
        "catalog": open_sqlite_ro(catalog_db),
        "price_engine": open_sqlite_ro(price_db),
        "grading_intel": open_sqlite_ro(grading_db),
    }
    if has_sealed:
        conns["sealed_catalog"] = open_sqlite_ro(sealed_db)

    active_specs = get_active_copy_specs(has_sealed)

    try:
        quick_checks: dict[str, str] = {}
        for key, conn in conns.items():
            try:
                quick_checks[key] = str(conn.execute("PRAGMA quick_check").fetchone()[0])
            except sqlite3.DatabaseError as exc:
                raise sqlite3.DatabaseError(f"{key} (sqlite {sqlite3.sqlite_version}): {exc}") from exc

        table_counts: dict[str, int] = {}
        for spec in active_specs:
            cnt = conns[spec.db_key].execute(f'SELECT COUNT(*) FROM "{spec.sqlite_table}"').fetchone()[0]
            table_counts[spec.pg_table] = int(cnt)

        # Cross-DB 0-orphan checks against catalog.cards
        catalog_cids = {r[0] for r in conns["catalog"].execute("SELECT canonical_id FROM cards")}
        orphan_checks: dict[str, int] = {}
        for db_key, tbl in (
            ("price_engine", "external_card_mappings"),
            ("price_engine", "licensed_history_cache"),
            ("price_engine", "owned_external_sales"),
            ("price_engine", "owned_external_chart_history"),
            ("price_engine", "partner_store_sales"),
            ("price_engine", "owned_artfct_sales"),
            ("price_engine", "daily_price_rollups"),
            ("grading_intel", "external_pop_mappings"),
            ("grading_intel", "card_population_snapshots"),
            ("grading_intel", "psa_refresh_queue"),
        ):
            cids = {r[0] for r in conns[db_key].execute(f'SELECT DISTINCT canonical_id FROM "{tbl}"')}
            orphan_checks[f"{db_key}.{tbl}"] = len(cids - catalog_cids)

        if has_sealed:
            sealed_card_refs = {
                r[0]
                for r in conns["sealed_catalog"].execute(
                    "SELECT DISTINCT card_canonical_id FROM sealed_box_contents WHERE card_canonical_id IS NOT NULL AND TRIM(card_canonical_id) != ''"
                )
            }
            orphan_checks["sealed_catalog.sealed_box_contents"] = len(sealed_card_refs - catalog_cids)

        # Anti-zero POP check
        anti_zero_violations = int(
            conns["grading_intel"].execute(
                """
                SELECT COUNT(*) FROM card_population_snapshots
                WHERE pop_availability_status != 'available'
                  AND (
                    total_graded IS NOT NULL OR pop_grade_10_pristine IS NOT NULL OR
                    pop_grade_10_gem IS NOT NULL OR pop_grade_9_5 IS NOT NULL OR
                    pop_grade_9 IS NOT NULL OR pop_grade_8_and_below IS NOT NULL OR
                    gem_rate IS NOT NULL
                  )
                """
            ).fetchone()[0]
        )

        # Sanitization check on image_path
        http_img_cards = int(
            conns["catalog"].execute("SELECT COUNT(*) FROM cards WHERE image_path LIKE 'http%'").fetchone()[0]
        )
        http_img_variants = int(
            conns["catalog"].execute("SELECT COUNT(*) FROM card_variants WHERE image_path LIKE 'http%'").fetchone()[0]
        )
        http_img_sealed = (
            int(conns["sealed_catalog"].execute("SELECT COUNT(*) FROM sealed_products WHERE image_path LIKE 'http%'").fetchone()[0])
            if has_sealed
            else 0
        )

        # Release group & flagship priority derivation preview
        rg_counts: dict[str, int] = {}
        flagship_sets = 0
        sets_rows = conns["catalog"].execute(
            "SELECT set_id, game_code, language, set_code, series_era, set_name_primary FROM sets"
        ).fetchall()
        for set_id, g, l, sc, era, name in sets_rows:
            rg = derive_release_group(g, sc, era, name)
            rg_counts[rg] = rg_counts.get(rg, 0) + 1
            if derive_flagship_priority(sc) > 0:
                flagship_sets += 1

        # Taxonomy extraction
        eras_rows, var_label_rows = (
            extract_taxonomy_from_manifest(manifest_path) if manifest_path.is_file() else ([], [])
        )

        # Optional community_slang.json seed validation
        slang_entries: list[dict[str, Any]] = []
        slang_summary: dict[str, Any] = {"enabled": False, "entries": 0, "total_terms": 0}
        if slang_json_path is not None and slang_json_path.is_file():
            slang_entries = load_community_slang_entries(slang_json_path)
            slang_summary = {
                "enabled": True,
                "entries": len(slang_entries),
                "total_terms": sum(len(e["slang_terms"]) for e in slang_entries),
            }

        # Set cover matching: prefer verified local `media_cache` + `04_sealed_catalog` bridge, then optional OSS
        set_cover_map: dict[str, str] = {}
        local_cover_summary: dict[str, Any] = {"enabled": False}
        if effective_media_dir is not None:
            set_cover_map, cov_stats = build_local_media_set_cover_map(
                effective_media_dir,
                sets_rows,
                conns.get("sealed_catalog"),
            )
            local_cover_summary = {"enabled": True, "media_dir": str(effective_media_dir), **cov_stats}

        oss_summary: dict[str, Any] = {
            "enabled": False,
            "oss_files": 0,
            "matched_sets": len(set_cover_map),
            "missing_sets": len(sets_rows) - len(set_cover_map),
        }
        if not skip_oss and oss_env:
            key_prefix = (oss_env.get("ALIYUN_OSS_KEY_PREFIX") or "").strip().strip("/")
            oss_keys = list_oss_set_cover_keys(oss_env)
            if oss_keys:
                exact_map, norm_map = build_oss_set_cover_index(oss_keys, key_prefix=key_prefix)
                missing_by_gl: dict[str, int] = {}
                for set_id, g, l, sc, _, _ in sets_rows:
                    if set_id in set_cover_map:
                        continue
                    matched = match_set_cover_path(g, l, set_id, sc, exact_map, norm_map)
                    if matched:
                        set_cover_map[set_id] = matched
                    else:
                        gl_key = f"{g}/{l}"
                        missing_by_gl[gl_key] = missing_by_gl.get(gl_key, 0) + 1
                oss_summary = {
                    "enabled": True,
                    "oss_files": len(oss_keys),
                    "matched_sets": len(set_cover_map),
                    "total_sets": len(sets_rows),
                    "missing_sets": len(sets_rows) - len(set_cover_map),
                    "missing_by_game_lang": dict(sorted(missing_by_gl.items())),
                }

        # When local media_cache is not mounted (e.g. OSS-only server), still bridge
        # verified `sealed/...` physical box covers from `04_sealed_catalog` for any remaining sets.
        if effective_media_dir is None and conns.get("sealed_catalog") is not None:
            cat_rank = {"BOOSTER_BOX": 1, "DECK_GIFT_SET": 2, "ETB_UPC": 3, "SPECIAL_BOX": 4, "BLISTER_COLLECTION": 5}
            s_rows = conns["sealed_catalog"].execute(
                """
                SELECT game_code, language, set_id, set_code, product_category, image_path
                FROM sealed_products
                WHERE image_path IS NOT NULL AND TRIM(image_path) != ''
                """
            ).fetchall()
            s_sorted = sorted(s_rows, key=lambda r: cat_rank.get(str(r[4] or ""), 9))
            sealed_by_sid: dict[str, str] = {}
            sealed_by_code: dict[tuple[str, str, str], str] = {}
            for g, l, sid, scode, _pcat, img_rel in s_sorted:
                rel_clean = str(img_rel).strip().lstrip("/")
                if not rel_clean.startswith("sealed/"):
                    continue
                scode_str = str(scode or "").strip()
                if _PROMO_UMBRELLA_SET_RE.match(scode_str):
                    continue
                if sid and str(sid).strip():
                    sealed_by_sid.setdefault(str(sid).strip(), rel_clean)
                if scode_str:
                    g_up, l_up = str(g).upper(), str(l).upper()
                    sealed_by_code.setdefault((g_up, l_up, scode_str.upper()), rel_clean)
                    alnum = re.sub(r"[^A-Z0-9]", "", scode_str.upper())
                    if alnum:
                        sealed_by_code.setdefault((g_up, l_up, alnum), rel_clean)
            bridged_oss = 0
            for set_id, g, l, sc, _, _ in sets_rows:
                if set_id in set_cover_map or _PROMO_UMBRELLA_SET_RE.match(str(sc or "").strip()):
                    continue
                sc_up = str(sc or "").strip().upper()
                alnum_up = re.sub(r"[^A-Z0-9]", "", sc_up)
                bridged = (
                    sealed_by_sid.get(str(set_id))
                    or sealed_by_code.get((str(g).upper(), str(l).upper(), sc_up))
                    or (sealed_by_code.get((str(g).upper(), str(l).upper(), alnum_up)) if alnum_up else None)
                )
                if bridged:
                    set_cover_map[str(set_id)] = bridged
                    bridged_oss += 1
            if bridged_oss > 0:
                oss_summary["bridged_from_sealed_catalog"] = bridged_oss
                oss_summary["matched_sets"] = len(set_cover_map)
                oss_summary["missing_sets"] = len(sets_rows) - len(set_cover_map)

        all_ok = (
            all(v == "ok" for v in quick_checks.values())
            and all(v == 0 for v in orphan_checks.values())
            and anti_zero_violations == 0
            and http_img_cards == 0
            and http_img_variants == 0
            and http_img_sealed == 0
        )

        return {
            "status": "PASS" if all_ok else "FAIL",
            "has_sealed_catalog": has_sealed,
            "sqlite_quick_check": quick_checks,
            "table_counts": table_counts,
            "total_source_rows": sum(table_counts.values()),
            "orphan_checks": orphan_checks,
            "anti_zero_violations": anti_zero_violations,
            "http_image_path_leaks": {
                "cards": http_img_cards,
                "card_variants": http_img_variants,
                "sealed_products": http_img_sealed,
            },
            "derived_release_groups": dict(sorted(rg_counts.items())),
            "flagship_sets_ranked": flagship_sets,
            "taxonomy_counts": {
                "taxonomy_series_eras": len(eras_rows),
                "taxonomy_variant_labels": len(var_label_rows),
            },
            "community_slang_seed": slang_summary,
            "agency_fee_schedules_seed": len(DEFAULT_AGENCY_FEE_SCHEDULES),
            "fx_seed_count": len(DEFAULT_FX_RATES_TO_HKD),
            "local_media_set_covers": local_cover_summary,
            "oss_set_covers": oss_summary,
            "_set_cover_map": set_cover_map,
            "_slang_entries": slang_entries,
        }
    finally:
        for conn in conns.values():
            conn.close()


# ----------------------------------------------------------------------------
# Streaming PostgreSQL Apply, Incremental Merge & Post-Import QA Gates
# ----------------------------------------------------------------------------

def _ensure_eight_canonical_games(cur: Any) -> None:
    for code, name in ALL_EIGHT_CANONICAL_GAMES:
        cur.execute(
            """
            INSERT INTO catalog.games (game_code, game_name, is_active, created_at)
            VALUES (%s, %s, TRUE, NOW())
            ON CONFLICT (game_code) DO UPDATE SET
                game_name = EXCLUDED.game_name,
                is_active = TRUE
            """,
            (code, name),
        )


def _iter_transformed_rows(
    spec: TableCopySpec,
    conns_ro: dict[str, sqlite3.Connection],
    set_cover_map: dict[str, str],
    catalog_pop_json_by_cid_grader: dict[tuple[str, str], str],
    tc_maps: tuple[dict[str, str], dict[tuple[str, str], str], dict[tuple[str, str], str]] | None = None,
    batch_size: int = 10_000,
) -> Iterable[list[Any]]:
    bool_idx = {spec.pg_columns.index(c) for c in spec.bool_cols}
    null_idx = {spec.pg_columns.index(c) for c in spec.empty_to_null_cols}
    by_concept, by_game_en, by_game_jp = tc_maps if tc_maps is not None else ({}, {}, {})

    src_cur = conns_ro[spec.db_key].execute(spec.sqlite_select)
    while True:
        chunk = src_cur.fetchmany(batch_size)
        if not chunk:
            break
        for row in chunk:
            if spec.pg_table == "catalog.sets":
                set_id, g, l, lpr, sc, era, sp, sjp, sen, ssc, stc, rd, ry, pt, mcn, cc, upd = row
                rg = derive_release_group(g, sc, era, sp)
                cov = set_cover_map.get(set_id)
                cov_type = "pack" if cov else None
                flagship = derive_flagship_priority(sc)
                stc_clean = normalize_empty_to_null(stc)
                if isinstance(stc_clean, str) and _PLACEHOLDER_TC_RE.search(stc_clean):
                    stc_clean = None
                yield [
                    set_id, g, l, lpr, sc,
                    normalize_empty_to_null(era), sp, sjp, sen, ssc, stc_clean,
                    normalize_empty_to_null(rd), ry, pt, mcn, cc,
                    rg, cov, cov_type, None, flagship, upd,
                ]
            elif spec.pg_table == "catalog.cards":
                (
                    cid, g, sid, l, lpr, sc, njp, nen, nsc, ntc,
                    cnum, snum, rar, ctype, illus, img, concept_id, origin, upd,
                ) = row
                ntc_clean = normalize_empty_to_null(ntc)
                if ntc_clean is None:
                    g_up = str(g or "").upper()
                    c_key = str(concept_id or "").strip()
                    en_key = str(nen or "").strip().lower()
                    jp_key = str(njp or "").strip()
                    ntc_clean = (
                        (by_concept.get(c_key) if c_key else None)
                        or (by_game_en.get((g_up, en_key)) if en_key else None)
                        or (by_game_jp.get((g_up, jp_key)) if jp_key else None)
                    )
                yield [
                    cid, g, sid, l, lpr, sc,
                    normalize_empty_to_null(njp),
                    normalize_empty_to_null(nen),
                    normalize_empty_to_null(nsc),
                    ntc_clean,
                    cnum, snum, rar, ctype, illus,
                    normalize_empty_to_null(img),
                    normalize_empty_to_null(concept_id),
                    origin, upd,
                ]
            elif spec.pg_table == "grading_intel.card_population_snapshots":
                (
                    sid, cid, vid, gc, status, tot, p10p, p10g, p95, p9, p8,
                    gr, sdate, dorigin, spec_id, surl, rref, fetched,
                ) = row
                gjson = (
                    catalog_pop_json_by_cid_grader.get((str(cid), str(gc)))
                    if dorigin == "catalog_import"
                    else None
                )
                yield [
                    sid, cid, vid, gc, status, tot, p10p, p10g, p95, p9, p8,
                    gr, gjson, sdate, dorigin, spec_id, surl, rref, fetched,
                ]
            else:
                out_row = list(row)
                for i in bool_idx:
                    out_row[i] = normalize_bool(out_row[i])
                for i in null_idx:
                    out_row[i] = normalize_empty_to_null(out_row[i])
                yield out_row


def _seed_reference_and_app_v2_tables(
    cur: Any,
    eras_rows: list[tuple[Any, ...]],
    var_label_rows: list[tuple[Any, ...]],
    slang_entries: list[dict[str, Any]],
) -> dict[str, int]:
    counts = {
        "taxonomy_series_eras": 0,
        "taxonomy_variant_labels": 0,
        "fx_daily_rates": 0,
        "agency_fee_schedules": 0,
        "community_slang_entries": 0,
    }

    _ensure_eight_canonical_games(cur)

    for row in eras_rows:
        cur.execute(
            """
            INSERT INTO catalog.taxonomy_series_eras (game_code, era_key, display_en, display_tc, display_order)
            VALUES (%s, %s, %s, %s, %s)
            ON CONFLICT (game_code, era_key) DO UPDATE SET
                display_en = EXCLUDED.display_en,
                display_tc = EXCLUDED.display_tc,
                display_order = EXCLUDED.display_order
            """,
            row,
        )
        counts["taxonomy_series_eras"] += 1

    for row in var_label_rows:
        cur.execute(
            """
            INSERT INTO catalog.taxonomy_variant_labels (label_en, label_tc, display_order)
            VALUES (%s, %s, %s)
            ON CONFLICT (label_en) DO UPDATE SET
                label_tc = EXCLUDED.label_tc,
                display_order = EXCLUDED.display_order
            """,
            row,
        )
        counts["taxonomy_variant_labels"] += 1

    fx_date = datetime.date(2026, 12, 11)
    for ccy, (rate_str, src) in DEFAULT_FX_RATES_TO_HKD.items():
        cur.execute(
            """
            INSERT INTO price_engine.fx_daily_rates (rate_date, base_currency, quote_currency, rate, source_code)
            VALUES (%s, %s, 'HKD', %s, %s)
            ON CONFLICT (rate_date, base_currency, quote_currency) DO NOTHING
            """,
            (fx_date, ccy, rate_str, src),
        )
        counts["fx_daily_rates"] += 1

    for fee_row in DEFAULT_AGENCY_FEE_SCHEDULES:
        cur.execute(
            """
            INSERT INTO grading_intel.agency_fee_schedules (
                grading_company, base_fee_hkd, shipping_insurance_hkd,
                declared_value_tiers_json, partner_discount_hkd,
                turnaround_label, is_estimated, notes
            )
            VALUES (%s, %s, %s, %s::jsonb, %s, %s, %s, %s)
            ON CONFLICT (grading_company) DO NOTHING
            """,
            fee_row,
        )
        counts["agency_fee_schedules"] += 1

    for entry in slang_entries:
        cur.execute(
            """
            INSERT INTO catalog.community_slang_entries (
                slang_id, game_code, category, canonical_name, display_hint,
                slang_terms, target_queries, target_set_codes,
                target_card_numbers, canonical_ids, is_active, source
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, TRUE, 'seed_json')
            ON CONFLICT (slang_id) DO NOTHING
            """,
            (
                entry["slang_id"],
                entry["game_code"],
                entry["category"],
                entry["canonical_name"],
                entry["display_hint"],
                entry["slang_terms"],
                entry["target_queries"],
                entry["target_set_codes"],
                entry["target_card_numbers"],
                entry["canonical_ids"],
            ),
        )
        counts["community_slang_entries"] += 1

    return counts


def _sync_identity_sequences(cur: Any) -> None:
    for tbl, pk_col in IDENTITY_TABLES:
        cur.execute(
            f"""
            SELECT setval(
                pg_get_serial_sequence(%s, %s),
                COALESCE((SELECT MAX({pk_col}) FROM {tbl}), 1),
                (SELECT COUNT(*) > 0 FROM {tbl})
            )
            """,
            (tbl, pk_col),
        )


def _update_import_job_row(
    database_url: str,
    job_id: str | None,
    *,
    status: str | None = None,
    preflight_json: dict[str, Any] | None = None,
    diff_summary_json: dict[str, Any] | None = None,
    progress_json: dict[str, Any] | None = None,
    log_tail: str | None = None,
    verification_json: dict[str, Any] | None = None,
    error_message: str | None = None,
    mark_finished: bool = False,
) -> None:
    if not job_id:
        return
    import psycopg

    sets: list[str] = []
    params: list[Any] = []
    if status is not None:
        sets.append("status = %s")
        params.append(status)
    if preflight_json is not None:
        sets.append("preflight_json = %s::jsonb")
        params.append(json.dumps(preflight_json, ensure_ascii=False))
    if diff_summary_json is not None:
        sets.append("diff_summary_json = %s::jsonb")
        params.append(json.dumps(diff_summary_json, ensure_ascii=False))
    if progress_json is not None:
        sets.append("progress_json = %s::jsonb")
        params.append(json.dumps(progress_json, ensure_ascii=False))
    if log_tail is not None:
        sets.append("log_tail = %s")
        params.append(log_tail[-8000:])
    if verification_json is not None:
        sets.append("verification_json = %s::jsonb")
        params.append(json.dumps(verification_json, ensure_ascii=False))
    if error_message is not None:
        sets.append("error_message = %s")
        params.append(error_message[:2000])
    if mark_finished:
        sets.append("finished_at = NOW()")
    if not sets:
        return
    params.append(job_id)
    with psycopg.connect(database_url, autocommit=True) as conn:
        with conn.cursor() as cur:
            cur.execute(f"UPDATE admin_ops.import_jobs SET {', '.join(sets)} WHERE job_id = %s", params)


def _apply_migration_sql_files(cur: Any, migration_files: list[Path]) -> None:
    for sql_file in migration_files:
        cur.execute(sql_file.read_text(encoding="utf-8"))


def apply_migration_to_pg(
    database_url: str,
    data_dir: Path,
    migration_files: list[Path],
    preflight: dict[str, Any],
    truncate_first: bool = False,
    batch_size: int = 10_000,
    job_id: str | None = None,
) -> dict[str, Any]:
    import psycopg

    run_id = str(uuid.uuid4())
    started = time.time()
    set_cover_map: dict[str, str] = preflight.get("_set_cover_map") or {}
    slang_entries: list[dict[str, Any]] = preflight.get("_slang_entries") or []
    has_sealed = bool(preflight.get("has_sealed_catalog"))
    active_specs = get_active_copy_specs(has_sealed)

    manifest_path = data_dir / "01_catalog" / "release_manifest.json"
    eras_rows, var_label_rows = (
        extract_taxonomy_from_manifest(manifest_path) if manifest_path.is_file() else ([], [])
    )

    db_paths = resolve_handoff_sqlite_paths(data_dir)
    conns_ro: dict[str, sqlite3.Connection] = {
        "catalog": open_sqlite_ro(db_paths["catalog"]),
        "price_engine": open_sqlite_ro(db_paths["price_engine"]),
        "grading_intel": open_sqlite_ro(db_paths["grading_intel"]),
    }
    if has_sealed:
        conns_ro["sealed_catalog"] = open_sqlite_ro(db_paths["sealed_catalog"])

    tc_maps = build_cross_lingual_card_tc_map(conns_ro["catalog"])

    catalog_pop_json_by_cid_grader: dict[tuple[str, str], str] = {}
    for cid, grader, gjson in conns_ro["catalog"].execute(
        "SELECT canonical_id, grader, grades_json FROM grading_population WHERE grades_json IS NOT NULL"
    ):
        catalog_pop_json_by_cid_grader[(str(cid), str(grader))] = str(gjson)

    total_written = 0
    logs: list[str] = []
    try:
        with psycopg.connect(database_url, autocommit=False) as pg:
            with pg.cursor() as cur:
                _apply_migration_sql_files(cur, migration_files)

                cur.execute(
                    """
                    INSERT INTO ocr_ops.ingest_runs (run_id, job_type, status, records_read)
                    VALUES (%s, 'DATA_V2_PG_MIGRATION', 'running', %s)
                    """,
                    (run_id, preflight["total_source_rows"]),
                )

                if truncate_first:
                    sealed_truncate_prefix = (
                        """
                        price_engine.sealed_market_prices,
                        catalog.sealed_barcodes,
                        catalog.sealed_product_aliases,
                        catalog.sealed_box_contents,
                        catalog.sealed_products,
                        """
                        if has_sealed
                        else ""
                    )
                    cur.execute(
                        f"""
                        TRUNCATE TABLE
                            {sealed_truncate_prefix}
                            grading_intel.api_quota_ledger,
                            grading_intel.psa_refresh_queue,
                            grading_intel.card_population_snapshots,
                            grading_intel.external_pop_mappings,
                            grading_intel.grading_agency_standards,
                            price_engine.card_price_summary,
                            price_engine.fx_daily_rates,
                            price_engine.daily_price_rollups,
                            price_engine.owned_artfct_sales,
                            price_engine.partner_store_sales,
                            price_engine.owned_external_chart_history,
                            price_engine.owned_external_sales,
                            price_engine.licensed_history_cache,
                            price_engine.partner_stores,
                            price_engine.external_card_mappings,
                            catalog.card_editorial_notes,
                            catalog.taxonomy_variant_labels,
                            catalog.taxonomy_series_eras,
                            catalog.grading_population,
                            catalog.sold_transactions,
                            catalog.market_snapshots,
                            catalog.search_aliases,
                            catalog.card_variants,
                            catalog.cards,
                            catalog.sets,
                            catalog.rarities,
                            catalog.games
                        RESTART IDENTITY CASCADE
                        """
                    )

                for idx, spec in enumerate(active_specs, start=1):
                    col_list = ", ".join(spec.pg_columns)
                    written_tbl = 0
                    with cur.copy(f"COPY {spec.pg_table} ({col_list}) FROM STDIN") as copy:
                        for out_row in _iter_transformed_rows(
                            spec, conns_ro, set_cover_map, catalog_pop_json_by_cid_grader, tc_maps, batch_size
                        ):
                            copy.write_row(out_row)
                            written_tbl += 1
                    # Guarantee all 8 canonical games exist in catalog.games immediately after games table copy
                    if spec.pg_table == "catalog.games":
                        _ensure_eight_canonical_games(cur)
                    total_written += written_tbl
                    logs.append(f"[{idx}/{len(active_specs)}] COPY {spec.pg_table}: {written_tbl} rows")
                    if job_id:
                        _update_import_job_row(
                            database_url,
                            job_id,
                            status="running",
                            progress_json={"step": idx, "total_steps": len(active_specs) + 2, "table": spec.pg_table, "rows_written": total_written},
                            log_tail="\n".join(logs),
                        )

                seed_counts = _seed_reference_and_app_v2_tables(cur, eras_rows, var_label_rows, slang_entries)
                total_written += sum(seed_counts.values())

                cur.execute("SELECT cards_summarized, sets_updated FROM price_engine.refresh_card_price_summary()")
                summary_cards, summary_sets = cur.fetchone()
                logs.append(f"[refresh] card_price_summary={summary_cards} cards, sets_updated={summary_sets}")

                _sync_identity_sequences(cur)

                qa_report = verify_pg_state(cur, expected_counts=preflight["table_counts"], check_sealed=has_sealed)
                final_status = "succeeded" if qa_report["overall_status"] == "PASS" else "failed"
                cur.execute(
                    """
                    UPDATE ocr_ops.ingest_runs
                    SET status = %s,
                        records_written = %s,
                        details_json = %s::jsonb,
                        finished_at = NOW()
                    WHERE run_id = %s
                    """,
                    (final_status, total_written, json.dumps(qa_report, ensure_ascii=False), run_id),
                )
            pg.commit()
    finally:
        for conn in conns_ro.values():
            conn.close()

    if job_id:
        _update_import_job_row(
            database_url,
            job_id,
            status="succeeded" if qa_report["overall_status"] == "PASS" else "failed",
            progress_json={"step": len(active_specs) + 2, "total_steps": len(active_specs) + 2, "rows_written": total_written},
            log_tail="\n".join(logs),
            verification_json=qa_report,
            mark_finished=True,
        )

    return {
        "run_id": run_id,
        "elapsed_seconds": round(time.time() - started, 2),
        "records_written": total_written,
        "seed_counts": seed_counts,
        "price_summary_refresh": {"cards_summarized": int(summary_cards), "sets_updated": int(summary_sets)},
        "qa_report": qa_report,
    }


def run_incremental_migration_to_pg(
    database_url: str,
    data_dir: Path,
    migration_files: list[Path],
    preflight: dict[str, Any],
    *,
    preview_only: bool = True,
    force_override_locked: bool = False,
    batch_size: int = 10_000,
    job_id: str | None = None,
) -> dict[str, Any]:
    import psycopg

    run_id = str(uuid.uuid4())
    started = time.time()
    set_cover_map: dict[str, str] = preflight.get("_set_cover_map") or {}
    slang_entries: list[dict[str, Any]] = preflight.get("_slang_entries") or []
    has_sealed = bool(preflight.get("has_sealed_catalog"))
    active_specs = get_active_copy_specs(has_sealed)

    manifest_path = data_dir / "01_catalog" / "release_manifest.json"
    eras_rows, var_label_rows = (
        extract_taxonomy_from_manifest(manifest_path) if manifest_path.is_file() else ([], [])
    )

    db_paths = resolve_handoff_sqlite_paths(data_dir)
    conns_ro: dict[str, sqlite3.Connection] = {
        "catalog": open_sqlite_ro(db_paths["catalog"]),
        "price_engine": open_sqlite_ro(db_paths["price_engine"]),
        "grading_intel": open_sqlite_ro(db_paths["grading_intel"]),
    }
    if has_sealed:
        conns_ro["sealed_catalog"] = open_sqlite_ro(db_paths["sealed_catalog"])

    tc_maps = build_cross_lingual_card_tc_map(conns_ro["catalog"])

    catalog_pop_json_by_cid_grader: dict[tuple[str, str], str] = {}
    for cid, grader, gjson in conns_ro["catalog"].execute(
        "SELECT canonical_id, grader, grades_json FROM grading_population WHERE grades_json IS NOT NULL"
    ):
        catalog_pop_json_by_cid_grader[(str(cid), str(grader))] = str(gjson)

    diff_summary: dict[str, dict[str, Any]] = {}
    logs: list[str] = []
    qa_report: dict[str, Any] | None = None
    summary_cards = 0
    summary_sets = 0

    try:
        with psycopg.connect(database_url, autocommit=False) as pg:
            with pg.cursor() as cur:
                if not preview_only:
                    _apply_migration_sql_files(cur, migration_files)
                    _ensure_eight_canonical_games(cur)
                    cur.execute(
                        """
                        INSERT INTO ocr_ops.ingest_runs (run_id, job_type, status, records_read)
                        VALUES (%s, 'DATA_V2_INCREMENTAL_SYNC', 'running', %s)
                        """,
                        (run_id, preflight["total_source_rows"]),
                    )

                for idx, spec in enumerate(active_specs, start=1):
                    schema_name, table_name = spec.pg_table.split(".", 1)
                    pk_col = spec.pg_columns[0]
                    col_list = ", ".join(spec.pg_columns)
                    staging_tbl = f"pg_temp.stg_{schema_name}_{table_name}"

                    cur.execute(f"DROP TABLE IF EXISTS {staging_tbl}")
                    cur.execute(f"CREATE TEMP TABLE {staging_tbl} (LIKE {spec.pg_table} INCLUDING DEFAULTS) ON COMMIT DROP")

                    staged_rows = 0
                    with cur.copy(f"COPY {staging_tbl} ({col_list}) FROM STDIN") as copy:
                        for out_row in _iter_transformed_rows(
                            spec, conns_ro, set_cover_map, catalog_pop_json_by_cid_grader, tc_maps, batch_size
                        ):
                            copy.write_row(out_row)
                            staged_rows += 1

                    cur.execute(
                        f"""
                        SELECT
                            COUNT(*) FILTER (WHERE t.{pk_col} IS NULL) AS inserts,
                            COUNT(*) FILTER (WHERE t.{pk_col} IS NOT NULL) AS matched_existing
                        FROM {staging_tbl} s
                        LEFT JOIN {spec.pg_table} t ON t.{pk_col} = s.{pk_col}
                        """
                    )
                    ins_cnt, matched_cnt = cur.fetchone()

                    cur.execute(
                        f"""
                        SELECT COUNT(DISTINCT (mo.record_pk, mo.field_name))
                        FROM admin_ops.manual_overrides mo
                        INNER JOIN {staging_tbl} s ON (s.{pk_col})::text = mo.record_pk
                        WHERE mo.schema_name = %s AND mo.table_name = %s
                        """,
                        (schema_name, table_name),
                    )
                    locked_fields_touched = int(cur.fetchone()[0])

                    sample_locked: list[dict[str, Any]] = []
                    if locked_fields_touched > 0:
                        cur.execute(
                            f"""
                            SELECT mo.record_pk, mo.field_name, mo.locked_value, mo.locked_by, mo.locked_at
                            FROM admin_ops.manual_overrides mo
                            INNER JOIN {staging_tbl} s ON (s.{pk_col})::text = mo.record_pk
                            WHERE mo.schema_name = %s AND mo.table_name = %s
                            ORDER BY mo.locked_at DESC
                            LIMIT 20
                            """,
                            (schema_name, table_name),
                        )
                        sample_locked = [
                            {
                                "record_pk": r[0],
                                "field_name": r[1],
                                "locked_value": r[2],
                                "locked_by": r[3],
                                "locked_at": r[4].isoformat() if r[4] else None,
                            }
                            for r in cur.fetchall()
                        ]

                    diff_summary[spec.pg_table] = {
                        "incoming_rows": staged_rows,
                        "inserts": int(ins_cnt),
                        "existing_matched": int(matched_cnt),
                        "locked_fields_protected": 0 if force_override_locked else locked_fields_touched,
                        "locked_fields_forced": locked_fields_touched if force_override_locked else 0,
                        "sample_locked_overrides": sample_locked,
                    }

                    if not preview_only and staged_rows > 0:
                        merge_sql = build_incremental_merge_sql(
                            spec, staging_tbl, force_override_locked=force_override_locked
                        )
                        cur.execute(merge_sql)

                    logs.append(
                        f"[{idx}/{len(active_specs)}] {spec.pg_table}: incoming={staged_rows}, inserts={ins_cnt}, matched={matched_cnt}, locked_fields={locked_fields_touched}"
                    )
                    if job_id:
                        _update_import_job_row(
                            database_url,
                            job_id,
                            status="running",
                            progress_json={"step": idx, "total_steps": len(active_specs) + 2, "table": spec.pg_table},
                            log_tail="\n".join(logs),
                        )

                if preview_only:
                    pg.rollback()
                else:
                    _seed_reference_and_app_v2_tables(cur, eras_rows, var_label_rows, slang_entries)
                    cur.execute("SELECT cards_summarized, sets_updated FROM price_engine.refresh_card_price_summary()")
                    summary_cards, summary_sets = cur.fetchone()
                    _sync_identity_sequences(cur)
                    qa_report = verify_pg_state(cur, expected_counts=None, check_sealed=has_sealed)
                    final_status = "succeeded" if qa_report["overall_status"] == "PASS" else "failed"
                    cur.execute(
                        """
                        UPDATE ocr_ops.ingest_runs
                        SET status = %s,
                            records_written = %s,
                            details_json = %s::jsonb,
                            finished_at = NOW()
                        WHERE run_id = %s
                        """,
                        (
                            final_status,
                            sum(v["incoming_rows"] for v in diff_summary.values()),
                            json.dumps({"diff_summary": diff_summary, "qa_report": qa_report}, ensure_ascii=False),
                            run_id,
                        ),
                    )
                    pg.commit()
    finally:
        for conn in conns_ro.values():
            conn.close()

    if job_id:
        if preview_only:
            _update_import_job_row(
                database_url,
                job_id,
                status="preflight_ready",
                diff_summary_json=diff_summary,
                log_tail="\n".join(logs),
            )
        else:
            _update_import_job_row(
                database_url,
                job_id,
                status="succeeded" if (qa_report and qa_report["overall_status"] == "PASS") else "failed",
                diff_summary_json=diff_summary,
                log_tail="\n".join(logs),
                verification_json=qa_report,
                mark_finished=True,
            )

    return {
        "run_id": run_id,
        "preview_only": preview_only,
        "force_override_locked": force_override_locked,
        "elapsed_seconds": round(time.time() - started, 2),
        "diff_summary": diff_summary,
        "price_summary_refresh": None if preview_only else {"cards_summarized": int(summary_cards), "sets_updated": int(summary_sets)},
        "qa_report": qa_report,
    }


def verify_pg_state(
    cur: Any,
    expected_counts: dict[str, int] | None = None,
    check_sealed: bool = False,
) -> dict[str, Any]:
    """Executes the PostgreSQL 18 QA verification gate across core + sealed + 8-brand + price trust invariants."""
    checks: list[dict[str, Any]] = []
    specs_to_check = get_active_copy_specs(check_sealed)

    # Gate 1: Row counts across all core (+ sealed) tables
    pg_counts: dict[str, int] = {}
    mismatches: dict[str, dict[str, int]] = {}
    for spec in specs_to_check:
        cur.execute(f"SELECT COUNT(*) FROM {spec.pg_table}")
        actual = int(cur.fetchone()[0])
        pg_counts[spec.pg_table] = actual
        if expected_counts is not None and spec.pg_table in expected_counts:
            exp = expected_counts[spec.pg_table]
            if spec.pg_table == "catalog.games":
                # catalog.games is always ensured >= 8 canonical brands
                if actual < exp:
                    mismatches[spec.pg_table] = {"expected": exp, "actual": actual}
            elif actual != exp:
                mismatches[spec.pg_table] = {"expected": exp, "actual": actual}
    checks.append({
        "gate": "1_row_count_parity_22_tables",
        "passed": len(mismatches) == 0,
        "details": {"mismatches": mismatches, "total_rows": sum(pg_counts.values()), "tables_checked": len(specs_to_check)},
    })

    # Gate 2: Zero cross-schema orphan canonical_id
    orphan_tables = (
        "price_engine.external_card_mappings",
        "price_engine.licensed_history_cache",
        "price_engine.owned_external_sales",
        "price_engine.owned_external_chart_history",
        "price_engine.partner_store_sales",
        "price_engine.owned_artfct_sales",
        "price_engine.daily_price_rollups",
        "grading_intel.external_pop_mappings",
        "grading_intel.card_population_snapshots",
        "grading_intel.psa_refresh_queue",
    )
    orphans: dict[str, int] = {}
    for tbl in orphan_tables:
        cur.execute(
            f"""
            SELECT COUNT(*) FROM {tbl} t
            LEFT JOIN catalog.cards c ON c.canonical_id = t.canonical_id
            WHERE c.canonical_id IS NULL
            """
        )
        orphans[tbl] = int(cur.fetchone()[0])
    if check_sealed:
        cur.execute(
            """
            SELECT COUNT(*) FROM catalog.sealed_box_contents sc
            LEFT JOIN catalog.cards c ON c.canonical_id = sc.card_canonical_id
            WHERE sc.card_canonical_id IS NOT NULL AND c.canonical_id IS NULL
            """
        )
        orphans["catalog.sealed_box_contents"] = int(cur.fetchone()[0])
    checks.append({
        "gate": "2_zero_cross_schema_orphans",
        "passed": all(v == 0 for v in orphans.values()),
        "details": orphans,
    })

    # Gate 3: Universal anti-zero POP check
    cur.execute(
        """
        SELECT COUNT(*) FROM grading_intel.card_population_snapshots
        WHERE pop_availability_status != 'available'
          AND (
            total_graded IS NOT NULL OR pop_grade_10_pristine IS NOT NULL OR
            pop_grade_10_gem IS NOT NULL OR pop_grade_9_5 IS NOT NULL OR
            pop_grade_9 IS NOT NULL OR pop_grade_8_and_below IS NOT NULL OR
            gem_rate IS NOT NULL
          )
        """
    )
    pop_violations = int(cur.fetchone()[0])
    checks.append({
        "gate": "3_anti_zero_pop_guard",
        "passed": pop_violations == 0,
        "details": {"violations": pop_violations},
    })

    # Gate 4: 8 brands, Taxonomy & FX seed tables populated
    cur.execute("SELECT COUNT(*) FROM catalog.games WHERE is_active = TRUE")
    games_cnt = int(cur.fetchone()[0])
    cur.execute("SELECT COUNT(*) FROM catalog.taxonomy_series_eras")
    era_cnt = int(cur.fetchone()[0])
    cur.execute("SELECT COUNT(*) FROM catalog.taxonomy_variant_labels")
    var_cnt = int(cur.fetchone()[0])
    cur.execute("SELECT COUNT(*) FROM price_engine.fx_daily_rates")
    fx_cnt = int(cur.fetchone()[0])
    checks.append({
        "gate": "4_taxonomy_and_fx_seeded",
        "passed": games_cnt >= 8 and era_cnt > 0 and var_cnt > 0 and fx_cnt >= 3,
        "details": {
            "active_games": games_cnt,
            "taxonomy_series_eras": era_cnt,
            "taxonomy_variant_labels": var_cnt,
            "fx_daily_rates": fx_cnt,
        },
    })

    # Gate 5: Sets release_group & cover_image_path backfill
    cur.execute("SELECT COUNT(*) FROM catalog.sets WHERE release_group IS NOT NULL")
    rg_filled = int(cur.fetchone()[0])
    cur.execute("SELECT COUNT(*) FROM catalog.sets WHERE cover_image_path IS NOT NULL")
    cov_filled = int(cur.fetchone()[0])
    cur.execute("SELECT COUNT(*) FROM catalog.sets")
    sets_total = int(cur.fetchone()[0])
    checks.append({
        "gate": "5_sets_release_group_and_cover_backfill",
        "passed": rg_filled == sets_total and sets_total > 0,
        "details": {"sets_total": sets_total, "release_group_filled": rg_filled, "cover_image_path_filled": cov_filled},
    })

    # Gate 6: IDENTITY sequence watermark >= MAX(pk)
    seq_bad: dict[str, dict[str, int]] = {}
    for tbl, pk_col in IDENTITY_TABLES:
        cur.execute(f"SELECT COALESCE(MAX({pk_col}), 0) FROM {tbl}")
        max_pk = int(cur.fetchone()[0])
        cur.execute(
            "SELECT last_value FROM pg_sequences WHERE schemaname = %s AND sequencename = split_part(pg_get_serial_sequence(%s, %s), '.', 2)",
            (tbl.split(".")[0], tbl, pk_col),
        )
        seq_row = cur.fetchone()
        last_val = int(seq_row[0]) if seq_row and seq_row[0] is not None else 0
        if max_pk > 0 and last_val < max_pk:
            seq_bad[tbl] = {"max_pk": max_pk, "last_value": last_val}
    checks.append({
        "gate": "6_identity_sequences_synced",
        "passed": len(seq_bad) == 0,
        "details": {"out_of_sync": seq_bad},
    })

    # Gate 7: Catalog image_path sanitization (zero external http URLs)
    cur.execute("SELECT COUNT(*) FROM catalog.cards WHERE image_path LIKE 'http%'")
    http_cards = int(cur.fetchone()[0])
    cur.execute("SELECT COUNT(*) FROM catalog.card_variants WHERE image_path LIKE 'http%'")
    http_vars = int(cur.fetchone()[0])
    cur.execute("SELECT COUNT(*) FROM catalog.sets WHERE cover_image_path LIKE 'http%'")
    http_sets = int(cur.fetchone()[0])
    checks.append({
        "gate": "7_catalog_image_paths_sanitized",
        "passed": http_cards == 0 and http_vars == 0 and http_sets == 0,
        "details": {"cards": http_cards, "card_variants": http_vars, "sets": http_sets},
    })

    # Gate 8: Schema isolation check (all 6 isolated schemas exist)
    cur.execute(
        """
        SELECT schema_name FROM information_schema.schemata
        WHERE schema_name IN ('admin_ops', 'catalog', 'grading_intel', 'ocr_ops', 'price_engine', 'telemetry')
        ORDER BY schema_name
        """
    )
    schemas = [r[0] for r in cur.fetchall()]
    checks.append({
        "gate": "8_six_isolated_schemas_present",
        "passed": schemas == ["admin_ops", "catalog", "grading_intel", "ocr_ops", "price_engine", "telemetry"],
        "details": {"schemas": schemas},
    })

    # Gate 9: App v2 card_price_summary read model & zero catalog_snapshot pollution
    cur.execute("SELECT COUNT(*) FROM price_engine.card_price_summary")
    summary_cnt = int(cur.fetchone()[0])
    cur.execute("SELECT COUNT(*) FROM price_engine.card_price_summary WHERE data_source_mode = 'catalog_snapshot'")
    polluted_snap_cnt = int(cur.fetchone()[0])
    cur.execute("SELECT COUNT(*) FROM catalog.cards")
    cards_cnt = int(cur.fetchone()[0])
    checks.append({
        "gate": "9_card_price_summary_materialized",
        "passed": summary_cnt == cards_cnt and cards_cnt > 0 and polluted_snap_cnt == 0,
        "details": {
            "card_price_summary_rows": summary_cnt,
            "catalog_cards_rows": cards_cnt,
            "polluted_catalog_snapshot_rows": polluted_snap_cnt,
        },
    })

    # Gate 10: 7-agency HK fee schedules & community slang table present
    cur.execute("SELECT COUNT(*) FROM grading_intel.agency_fee_schedules")
    fee_cnt = int(cur.fetchone()[0])
    cur.execute("SELECT COUNT(*) FROM catalog.community_slang_entries")
    slang_cnt = int(cur.fetchone()[0])
    checks.append({
        "gate": "10_app_v2_fee_schedules_and_slang_ready",
        "passed": fee_cnt == 7,
        "details": {"agency_fee_schedules": fee_cnt, "community_slang_entries": slang_cnt},
    })

    passed = sum(1 for c in checks if c["passed"])
    return {
        "overall_status": "PASS" if passed == len(checks) else "FAIL",
        "passed_gates": passed,
        "total_gates": len(checks),
        "checks": checks,
    }


# ----------------------------------------------------------------------------
# CLI Entrypoint
# ----------------------------------------------------------------------------

def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="ARTFCT data_v2 (3+1 SQLite DBs) -> PostgreSQL 18 full & incremental migration tool"
    )
    parser.add_argument(
        "--mode",
        choices=["dry-run", "apply", "incremental-preview", "incremental-apply"],
        default="dry-run",
    )
    parser.add_argument("--data-dir", required=True, help="Path to handoff data_v2 directory")
    parser.add_argument("--media-dir", default="", help="Optional path to local media_cache directory for verified pack/3D-box set covers")
    parser.add_argument("--migrations-dir", default=str(DEFAULT_MIGRATIONS_DIR), help="Directory containing ordered *.sql migrations")
    parser.add_argument("--ddl-path", default="", help="Optional single SQL file override (legacy flag)")
    parser.add_argument("--slang-json", default="", help="Optional path to community_slang.json seed file")
    parser.add_argument("--database-url", default=os.environ.get("CARD_INTEL_DATABASE_URL", ""))
    parser.add_argument("--oss-env-file", default="", help="Optional .env.local path for read-only OSS sets/ matching")
    parser.add_argument("--skip-oss", action="store_true", help="Skip live Aliyun OSS sets/ listing")
    parser.add_argument("--truncate", action="store_true", help="Truncate card-intel tables before full apply")
    parser.add_argument("--force-override-locked", action="store_true", help="Allow incremental-apply to overwrite manually locked fields")
    parser.add_argument("--job-id", default="", help="Optional admin_ops.import_jobs UUID for live progress updates")
    parser.add_argument("--report-out", default="", help="Optional path to write sanitized JSON report")
    args = parser.parse_args(argv)

    data_dir = Path(args.data_dir)
    media_dir = Path(args.media_dir) if args.media_dir.strip() else None
    explicit_ddl = Path(args.ddl_path) if args.ddl_path.strip() else None
    try:
        migration_files = list_migration_sql_files(Path(args.migrations_dir), explicit_ddl_path=explicit_ddl)
    except FileNotFoundError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    slang_path = Path(args.slang_json) if args.slang_json.strip() else None
    oss_env: dict[str, str] = dict(os.environ)
    if args.oss_env_file:
        oss_env.update(load_dotenv_file(Path(args.oss_env_file)))

    preflight = run_preflight_audit(
        data_dir=data_dir,
        oss_env=oss_env,
        skip_oss=args.skip_oss,
        slang_json_path=slang_path,
        media_dir=media_dir,
    )
    sanitized_preflight = {k: v for k, v in preflight.items() if not k.startswith("_")}
    job_id = args.job_id.strip() or None

    output: dict[str, Any] = {
        "mode": args.mode,
        "migration_files": [str(p) for p in migration_files],
        "preflight": sanitized_preflight,
    }

    if preflight["status"] != "PASS":
        if job_id and args.database_url.strip():
            _update_import_job_row(
                args.database_url.strip(),
                job_id,
                status="failed",
                preflight_json=sanitized_preflight,
                error_message="SQLite preflight integrity gate failed",
                mark_finished=True,
            )
        print(json.dumps(output, ensure_ascii=False, indent=2))
        return 1

    if args.mode in ("apply", "incremental-preview", "incremental-apply"):
        if not args.database_url.strip():
            print(f"ERROR: --mode {args.mode} requires --database-url or CARD_INTEL_DATABASE_URL", file=sys.stderr)
            return 2
        if job_id:
            _update_import_job_row(
                args.database_url.strip(),
                job_id,
                status="running",
                preflight_json=sanitized_preflight,
            )

    if args.mode == "apply":
        apply_res = apply_migration_to_pg(
            database_url=args.database_url.strip(),
            data_dir=data_dir,
            migration_files=migration_files,
            preflight=preflight,
            truncate_first=args.truncate,
            job_id=job_id,
        )
        output["apply"] = apply_res
        exit_code = 0 if apply_res["qa_report"]["overall_status"] == "PASS" else 1
    elif args.mode in ("incremental-preview", "incremental-apply"):
        inc_res = run_incremental_migration_to_pg(
            database_url=args.database_url.strip(),
            data_dir=data_dir,
            migration_files=migration_files,
            preflight=preflight,
            preview_only=(args.mode == "incremental-preview"),
            force_override_locked=args.force_override_locked,
            job_id=job_id,
        )
        output["incremental"] = inc_res
        exit_code = 0 if (args.mode == "incremental-preview" or (inc_res["qa_report"] and inc_res["qa_report"]["overall_status"] == "PASS")) else 1
    else:
        exit_code = 0

    rendered = json.dumps(output, ensure_ascii=False, indent=2)
    if args.report_out:
        Path(args.report_out).write_text(rendered, encoding="utf-8")
    print(rendered)
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
