#!/usr/bin/env python3
"""
One-Command Local Desktop `artfct-card-db` -> `artfct-card-intel` PostgreSQL 18 Sync & Redline Verifier.

Safely maps the locked/purified Desktop `artfct-card-db` directory layout:
  - 07_catalog_staging/artfct_catalog_staging.sqlite      -> 01_catalog/artfct_catalog.sqlite
  - artfct-catalog-release/release_manifest.json          -> 01_catalog/release_manifest.json
  - 05_price_engine/staging/artfct_prices_preview.sqlite  -> 02_price_engine/artfct_prices.sqlite (Purified!)
  - 06_grading_intel/artfct_grading_intel.sqlite          -> 03_grading_intel/artfct_grading_intel.sqlite
  - 08_sealed_catalog/artfct_sealed_catalog.sqlite        -> 04_sealed_catalog/artfct_sealed_catalog.sqlite
  - media_cache                                           -> media_cache
without moving or mutating any source files, applies pending migrations (`0001..0011`),
streams all 27 tables + `community_slang.json`, materializes 3-Tier Price Trust summaries,
and runs end-to-end collector redline checks on PostgreSQL 18.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
SERVICE_ROOT = SCRIPT_DIR.parent
sys.path.insert(0, str(SCRIPT_DIR))

import migrate_data_v2_to_pg as mig  # noqa: E402

DEFAULT_DESKTOP_DB_ROOT = Path(os.environ.get("CARD_INTEL_DESKTOP_DB_ROOT", "") or ".")
DEFAULT_SLANG_JSON = Path(os.environ.get("CARD_INTEL_SLANG_JSON", "")) if os.environ.get("CARD_INTEL_SLANG_JSON") else Path("")


def build_readonly_symlink_tree(staging_root: Path, db_root: Path) -> Path:
    for sub in ("01_catalog", "02_price_engine", "03_grading_intel", "04_sealed_catalog"):
        (staging_root / sub).mkdir(parents=True, exist_ok=True)

    mappings = [
        (db_root / "07_catalog_staging" / "artfct_catalog_staging.sqlite", staging_root / "01_catalog" / "artfct_catalog.sqlite"),
        (db_root / "artfct-catalog-release" / "release_manifest.json", staging_root / "01_catalog" / "release_manifest.json"),
        (db_root / "05_price_engine" / "staging" / "artfct_prices_preview.sqlite", staging_root / "02_price_engine" / "artfct_prices.sqlite"),
        (db_root / "06_grading_intel" / "artfct_grading_intel.sqlite", staging_root / "03_grading_intel" / "artfct_grading_intel.sqlite"),
        (db_root / "08_sealed_catalog" / "artfct_sealed_catalog.sqlite", staging_root / "04_sealed_catalog" / "artfct_sealed_catalog.sqlite"),
        (db_root / "media_cache", staging_root / "media_cache"),
    ]
    for src, dst in mappings:
        if not src.exists():
            raise FileNotFoundError(f"Missing expected source asset: {src}")
        if dst.exists() or dst.is_symlink():
            dst.unlink()
        dst.symlink_to(src)
    return staging_root


def run_live_pg18_collector_redline_audit(database_url: str) -> dict[str, object]:
    import psycopg

    with psycopg.connect(database_url) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT game_code, COUNT(*) FROM catalog.sets GROUP BY game_code ORDER BY game_code")
            sets_by_brand = {str(k): int(v) for k, v in cur.fetchall()}
            assert len(sets_by_brand) == 8, f"Expected all 8 brands in catalog.sets, got {sets_by_brand}"

            cur.execute(
                """
                SELECT set_code, release_group, cover_image_path, set_name_tc
                FROM catalog.sets
                WHERE game_code = 'PTCG' AND language = 'JP'
                  AND UPPER(set_code) IN ('CLF','CLL','CLV','SVB','SVHK','SVHM','SVG','SVF')
                ORDER BY set_code
                """
            )
            deck_rows = cur.fetchall()
            must_have_physical_box = {"SVB", "SVHK", "SVHM", "SVG", "SVF"}
            for sc, rg, cov, _stc in deck_rows:
                sc_up = str(sc).upper()
                assert rg == "deck", f"{sc} expected release_group='deck', got {rg}"
                if sc_up in must_have_physical_box:
                    assert cov and not str(cov).startswith("cards/"), f"{sc} expected physical box cover, got {cov}"
                else:
                    assert cov is None or not str(cov).startswith("cards/"), f"{sc} leaked card crop cover: {cov}"

            cur.execute(
                """
                SELECT c.card_number, COALESCE(c.name_tc, c.name_jp), c.rarity,
                       s.reference_price_hkd::float, s.freshness_status
                FROM catalog.cards c
                JOIN price_engine.card_price_summary s ON s.canonical_id = c.canonical_id
                WHERE c.set_id = 'PTCG-JP-SV2A'
                ORDER BY s.reference_price_hkd DESC NULLS LAST
                LIMIT 5
                """
            )
            sv2a_top5 = [
                {"num": r[0], "name": r[1], "rarity": r[2], "hkd": r[3], "freshness": r[4]}
                for r in cur.fetchall()
            ]
            assert len(sv2a_top5) == 5 and all(
                item["rarity"] in ("SAR", "SR", "UR", "AR") for item in sv2a_top5
            ), f"SV2a top-5 polluted: {sv2a_top5}"

            cur.execute(
                """
                SELECT c.card_number, s.raw_nm_hkd::float, s.psa10_hkd::float, s.reference_price_hkd::float
                FROM catalog.cards c
                JOIN price_engine.card_price_summary s ON s.canonical_id = c.canonical_id
                WHERE c.set_id = 'PTCG-JP-SV2A' AND c.card_number IN ('152/165', '025/165')
                """
            )
            sv2a_spot = {str(r[0]): {"raw": r[1], "psa10": r[2], "ref": r[3]} for r in cur.fetchall()}
            assert (sv2a_spot["152/165"]["ref"] or 0) < 500, f"SV2a 152/165 Energy Sticker polluted: {sv2a_spot['152/165']}"
            assert (sv2a_spot["025/165"]["ref"] or 0) < 800, f"SV2a 025/165 Base Pikachu MasterBall bleed: {sv2a_spot['025/165']}"

            cur.execute(
                """
                SELECT raw_nm_hkd::float, psa10_hkd::float, freshness_status
                FROM price_engine.card_price_summary
                WHERE canonical_id = 'ARTFCT-PTCG-JP-M6A-1BD93CC2E793'
                """
            )
            m6a = cur.fetchone()
            assert m6a is not None and m6a[1] is None, f"M6a 125/103 dummy PSA 10 leaked: {m6a}"

            cur.execute("SELECT COUNT(*) FROM catalog.sealed_products")
            sealed_cnt = int(cur.fetchone()[0])
            assert sealed_cnt >= 864, f"Expected >= 864 sealed products, got {sealed_cnt}"

            cur.execute(
                "SELECT sealed_canonical_id, image_path FROM catalog.sealed_products WHERE name_tc LIKE '%見返美人%' LIMIT 1"
            )
            stamp = cur.fetchone()
            assert stamp is not None and (
                stamp[1] is None or str(stamp[1]).startswith("sealed/")
            ), f"Stamp Box image invalid: {stamp}"

            cur.execute("SELECT COUNT(*) FROM catalog.cards WHERE name_tc IS NOT NULL AND BTRIM(name_tc) <> ''")
            cards_with_tc = int(cur.fetchone()[0])

            cur.execute(
                "SELECT entity_type, issue_type, COUNT(*) FROM catalog.v_missing_tc_titles GROUP BY 1, 2 ORDER BY 1, 2"
            )
            tc_gov = [{"entity": r[0], "issue": r[1], "count": int(r[2])} for r in cur.fetchall()]
            assert len(tc_gov) == 0, f"Expected 0 missing TC titles in v_missing_tc_titles, got {tc_gov}"

            return {
                "status": "ALL_COLLECTOR_REDLINES_PASSED",
                "sets_by_8_brands": sets_by_brand,
                "sv2a_top5_by_price_desc": sv2a_top5,
                "sv2a_152_and_025_clean": sv2a_spot,
                "m6a_125_103_greninja": {"raw_hkd": m6a[0], "psa10_hkd": m6a[1], "freshness": m6a[2]},
                "sealed_products_total": sealed_cnt,
                "stamp_box_verified": {"id": stamp[0], "image_path": stamp[1]},
                "cards_with_zh_hk_name_tc": cards_with_tc,
                "tc_governance_queue": tc_gov,
            }


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync purified Desktop artfct-card-db into PG18 & verify redlines")
    parser.add_argument("--db-root", default=str(DEFAULT_DESKTOP_DB_ROOT))
    parser.add_argument("--slang-json", default=str(DEFAULT_SLANG_JSON))
    parser.add_argument("--mode", choices=["dry-run", "apply", "incremental-apply", "audit-only"], default="apply")
    parser.add_argument("--truncate", action="store_true", help="Truncate before full apply")
    parser.add_argument("--database-url", default="")
    args = parser.parse_args()

    if args.mode == "audit-only":
        import apply_migrations
        db_url = apply_migrations.resolve_database_url(args.database_url or None, SERVICE_ROOT)
        redline_report = run_live_pg18_collector_redline_audit(db_url)
        print(json.dumps(redline_report, ensure_ascii=False, indent=2))
        return 0

    db_root = Path(args.db_root)
    slang_path = Path(args.slang_json) if args.slang_json and Path(args.slang_json).is_file() else None
    migrations_dir = SERVICE_ROOT / "migrations"

    with tempfile.TemporaryDirectory(prefix="artfct-pg18-ro-sync-") as tmp_dir:
        ro_dir = build_readonly_symlink_tree(Path(tmp_dir), db_root)
        if args.mode == "dry-run":
            rc = mig.main([
                "--mode", "dry-run",
                "--data-dir", str(ro_dir),
                "--media-dir", str(db_root / "media_cache"),
                "--skip-oss",
                *(["--slang-json", str(slang_path)] if slang_path else []),
            ])
            return rc

        import apply_migrations
        db_url = apply_migrations.resolve_database_url(args.database_url or None, SERVICE_ROOT)
        apply_migrations.wait_for_postgres(db_url, 20)
        apply_migrations.run_migrations(db_url, migrations_dir, dry_run=False)

        mig_args = [
            "--mode", args.mode,
            "--data-dir", str(ro_dir),
            "--media-dir", str(db_root / "media_cache"),
            "--database-url", db_url,
            "--skip-oss",
            *(["--truncate"] if args.truncate and args.mode == "apply" else []),
            *(["--slang-json", str(slang_path)] if slang_path else []),
        ]
        rc = mig.main(mig_args)
        if rc != 0:
            return rc

        redline_report = run_live_pg18_collector_redline_audit(db_url)
        print("=== LIVE PG18 COLLECTOR REDLINE AUDIT ===")
        print(json.dumps(redline_report, ensure_ascii=False, indent=2))
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
