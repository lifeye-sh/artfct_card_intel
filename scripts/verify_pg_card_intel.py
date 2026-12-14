#!/usr/bin/env python3
"""
Standalone read-only PostgreSQL 18 10-Point QA Verification Gate for `services/card-intel`.
Compares live PostgreSQL tables against optional `data_v2` SQLite baseline counts, verifies
0-orphan cross-schema integrity, anti-zero POP guards, sequence sync, image path hygiene,
6 isolated schemas, `card_price_summary` materialization, and 7-agency HK fee schedules.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from migrate_data_v2_to_pg import (
    get_active_copy_specs,
    open_sqlite_ro,
    resolve_handoff_sqlite_paths,
    verify_pg_state,
)


def load_expected_counts(data_dir: Path) -> dict[str, int]:
    paths = resolve_handoff_sqlite_paths(data_dir)
    has_sealed = paths["sealed_catalog"].is_file()
    conns = {
        "catalog": open_sqlite_ro(paths["catalog"]),
        "price_engine": open_sqlite_ro(paths["price_engine"]),
        "grading_intel": open_sqlite_ro(paths["grading_intel"]),
    }
    if has_sealed:
        conns["sealed_catalog"] = open_sqlite_ro(paths["sealed_catalog"])
    try:
        return {
            spec.pg_table: int(
                conns[spec.db_key].execute(f'SELECT COUNT(*) FROM "{spec.sqlite_table}"').fetchone()[0]
            )
            for spec in get_active_copy_specs(has_sealed)
        }
    finally:
        for conn in conns.values():
            conn.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify PostgreSQL card-intel schemas & 0-orphan integrity")
    parser.add_argument("--database-url", default=os.environ.get("CARD_INTEL_DATABASE_URL", ""))
    parser.add_argument("--data-dir", default="", help="Optional path to data_v2 for exact row-count parity check")
    args = parser.parse_args()

    if not args.database_url.strip():
        print("ERROR: --database-url or CARD_INTEL_DATABASE_URL is required", file=sys.stderr)
        return 2

    import psycopg

    expected = load_expected_counts(Path(args.data_dir)) if args.data_dir else None
    with psycopg.connect(args.database_url.strip(), autocommit=True) as pg:
        with pg.cursor() as cur:
            report = verify_pg_state(cur, expected_counts=expected)

    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["overall_status"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
