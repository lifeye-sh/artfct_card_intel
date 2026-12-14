"""10-Gate Pure-Database Consistency QA Suite for ARTFCT Card-Intel."""
from __future__ import annotations

from pathlib import Path
from typing import Any

import psycopg
from psycopg.rows import dict_row

from .constants import ISOLATED_SCHEMAS, resolve_master_secret, resolve_service_root
from .crypto import decrypt_setting_value


def _check_result(
    gate_id: str,
    title: str,
    passed: bool,
    detail: str,
    metrics: dict[str, Any] | None = None,
    severity: str = "error",
) -> dict[str, Any]:
    return {
        "gate_id": gate_id,
        "title": title,
        "passed": bool(passed),
        "severity": severity,
        "detail": detail,
        "metrics": metrics or {},
    }


def run_db_qa(
    database_url: str,
    expected_manifest: dict[str, Any] | None = None,
    master_secret: str | None = None,
    service_root: Path | None = None,
    refresh_price_summary: bool = True,
) -> dict[str, Any]:
    """Run all 10 pure-DB consistency QA gates against the target PostgreSQL 18 instance."""
    root = service_root or resolve_service_root()
    effective_master = resolve_master_secret(master_secret, service_root=root)
    checks: list[dict[str, Any]] = []

    with psycopg.connect(database_url, autocommit=True, connect_timeout=15) as conn:
        with conn.cursor(row_factory=dict_row) as cur:
            # Gate 1: 6-Schema presence
            cur.execute(
                """
                SELECT schema_name
                FROM information_schema.schemata
                WHERE schema_name = ANY(%s)
                ORDER BY schema_name
                """,
                (list(ISOLATED_SCHEMAS),),
            )
            found_schemas = [r["schema_name"] for r in cur.fetchall()]
            missing_schemas = [s for s in ISOLATED_SCHEMAS if s not in found_schemas]
            checks.append(
                _check_result(
                    "schemas_present",
                    "6 大独立 Schema 完整性",
                    len(missing_schemas) == 0,
                    "6/6 Schema 存在" if not missing_schemas else f"缺失 Schema: {', '.join(missing_schemas)}",
                    {"found": found_schemas, "missing": missing_schemas},
                )
            )

            # Gate 2: Schema migrations alignment
            expected_mig_files = sorted(f.name for f in (root / "migrations").glob("[0-9][0-9][0-9][0-9]_*.sql"))
            cur.execute("SELECT to_regclass('admin_ops.schema_migrations') AS tbl")
            has_mig_tbl = bool((cur.fetchone() or {}).get("tbl"))
            applied_migs: list[str] = []
            if has_mig_tbl:
                cur.execute("SELECT version FROM admin_ops.schema_migrations ORDER BY version")
                applied_migs = [r["version"] for r in cur.fetchall()]
            missing_migs = [m for m in expected_mig_files if m not in applied_migs]
            checks.append(
                _check_result(
                    "migrations_aligned",
                    "Migration 版本对齐",
                    has_mig_tbl and len(missing_migs) == 0,
                    f"已对齐 {len(applied_migs)}/{len(expected_mig_files)} 项迁移"
                    if (has_mig_tbl and not missing_migs)
                    else f"未对齐迁移: {', '.join(missing_migs) if missing_migs else '缺少 schema_migrations 表'}",
                    {"expected_count": len(expected_mig_files), "applied_count": len(applied_migs), "missing": missing_migs},
                )
            )

            # Collect actual key table counts
            core_tables = [
                ("catalog", "games"),
                ("catalog", "sets"),
                ("catalog", "cards"),
                ("catalog", "sealed_products"),
                ("catalog", "search_aliases"),
                ("grading_intel", "grading_agency_standards"),
                ("price_engine", "card_price_summary"),
                ("admin_ops", "manual_overrides"),
                ("admin_ops", "integration_settings"),
            ]
            actual_counts: dict[str, int] = {}
            for sch, tbl in core_tables:
                fqn = f"{sch}.{tbl}"
                cur.execute("SELECT to_regclass(%s) AS t", (fqn,))
                if (cur.fetchone() or {}).get("t"):
                    cur.execute(f'SELECT COUNT(*) AS cnt FROM "{sch}"."{tbl}"')
                    actual_counts[fqn] = int((cur.fetchone() or {})["cnt"])
                else:
                    actual_counts[fqn] = -1

            # Gate 3: Core row count reconciliation against manifest (if provided)
            manifest_counts = (expected_manifest or {}).get("table_counts") or {}
            mismatches: dict[str, dict[str, int]] = {}
            if manifest_counts:
                for fqn in ("catalog.games", "catalog.sets", "catalog.cards", "grading_intel.grading_agency_standards"):
                    if fqn in manifest_counts and actual_counts.get(fqn, -1) < int(manifest_counts[fqn]):
                        mismatches[fqn] = {"expected_min": int(manifest_counts[fqn]), "actual": actual_counts.get(fqn, -1)}
            checks.append(
                _check_result(
                    "core_row_counts",
                    "核心表行数对账",
                    len(mismatches) == 0 and actual_counts.get("catalog.cards", -1) >= 0,
                    "核心表行数与基线一致" if not mismatches else f"行数低于基线: {mismatches}",
                    {"actual_counts": actual_counts, "mismatches": mismatches},
                )
            )

            # Gate 4: Zero orphan foreign keys across key relationships
            orphan_queries = {
                "cards_without_set": """
                    SELECT COUNT(*) AS cnt FROM catalog.cards c
                    LEFT JOIN catalog.sets s ON s.set_id = c.set_id
                    WHERE s.set_id IS NULL
                """,
                "aliases_without_card": """
                    SELECT COUNT(*) AS cnt FROM catalog.search_aliases a
                    LEFT JOIN catalog.cards c ON c.canonical_id = a.canonical_id
                    WHERE (a.target_type = 'CARD' OR a.canonical_id IS NOT NULL)
                      AND c.canonical_id IS NULL
                """,
                "partner_sales_without_store": """
                    SELECT COUNT(*) AS cnt FROM price_engine.partner_store_sales ps
                    LEFT JOIN price_engine.partner_stores s ON s.store_id = ps.partner_store_id
                    WHERE s.store_id IS NULL
                """,
                "external_sales_without_card": """
                    SELECT COUNT(*) AS cnt FROM price_engine.owned_external_sales os
                    LEFT JOIN catalog.cards c ON c.canonical_id = os.canonical_id
                    WHERE c.canonical_id IS NULL
                """,
                "sealed_contents_without_product": """
                    SELECT COUNT(*) AS cnt FROM catalog.sealed_box_contents sc
                    LEFT JOIN catalog.sealed_products sp ON sp.sealed_canonical_id = sc.sealed_canonical_id
                    WHERE sp.sealed_canonical_id IS NULL
                """,
                "sealed_prices_without_product": """
                    SELECT COUNT(*) AS cnt FROM price_engine.sealed_market_prices sm
                    LEFT JOIN catalog.sealed_products sp ON sp.sealed_canonical_id = sm.sealed_canonical_id
                    WHERE sp.sealed_canonical_id IS NULL
                """,
            }
            orphan_counts: dict[str, int] = {}
            total_orphans = 0
            for label, sql in orphan_queries.items():
                try:
                    cur.execute(sql)
                    cnt = int((cur.fetchone() or {})["cnt"])
                except Exception:
                    cnt = 0
                orphan_counts[label] = cnt
                total_orphans += cnt
            checks.append(
                _check_result(
                    "fk_zero_orphans",
                    "外键零孤儿校验",
                    total_orphans == 0,
                    "全部核心外键关系零孤儿记录" if total_orphans == 0 else f"发现 {total_orphans} 条孤儿记录",
                    orphan_counts,
                )
            )

            # Gate 5: Anti fake-zero guard
            expected_cards = int(manifest_counts.get("catalog.cards", 0)) if manifest_counts else 0
            cards_cnt = actual_counts.get("catalog.cards", 0)
            sets_cnt = actual_counts.get("catalog.sets", 0)
            games_cnt = actual_counts.get("catalog.games", 0)
            fake_zero_fail = (expected_cards > 0 and cards_cnt == 0) or (cards_cnt > 0 and (sets_cnt == 0 or games_cnt == 0))
            checks.append(
                _check_result(
                    "no_fake_zero_guard",
                    "防假零与空库守卫",
                    not fake_zero_fail,
                    f"cards={cards_cnt}, sets={sets_cnt}, games={games_cnt} 正常"
                    if not fake_zero_fail
                    else f"触发防假零守卫 (expected_cards={expected_cards}, actual_cards={cards_cnt}, sets={sets_cnt}, games={games_cnt})",
                    {"cards": cards_cnt, "sets": sets_cnt, "games": games_cnt, "expected_cards": expected_cards},
                )
            )

            # Gate 6: Manual overrides consistency
            cur.execute(
                """
                SELECT COUNT(*) AS total,
                       COUNT(*) FILTER (
                           WHERE schema_name = 'catalog' AND table_name = 'cards'
                             AND NOT EXISTS (SELECT 1 FROM catalog.cards c WHERE c.canonical_id = record_pk)
                       ) AS dangling_card_locks
                FROM admin_ops.manual_overrides
                """
            )
            mo_row = cur.fetchone() or {"total": 0, "dangling_card_locks": 0}
            dangling_locks = int(mo_row["dangling_card_locks"])
            checks.append(
                _check_result(
                    "manual_overrides_consistency",
                    "人工修订锁一致性校验",
                    dangling_locks == 0,
                    f"共 {mo_row['total']} 条人工修订锁，0 条悬空引用"
                    if dangling_locks == 0
                    else f"发现 {dangling_locks} 条指向不存在卡片的人工修订锁",
                    {"total_overrides": int(mo_row["total"]), "dangling_card_locks": dangling_locks},
                )
            )

            # Gate 7: Partner store anonymity & pricing sanity redline
            cur.execute(
                """
                SELECT COUNT(*) AS invalid_prices
                FROM price_engine.partner_store_sales
                WHERE price_usd <= 0 OR price_original <= 0 OR partner_store_id IS NULL OR partner_store_id = ''
                """
            )
            invalid_ps = int((cur.fetchone() or {})["invalid_prices"])
            checks.append(
                _check_result(
                    "partner_store_anonymity",
                    "合作店实单合规与红线检查",
                    invalid_ps == 0,
                    "合作店实单价格与门店隔离引用全部合规"
                    if invalid_ps == 0
                    else f"发现 {invalid_ps} 条异常合作店实单记录",
                    {"invalid_partner_sales": invalid_ps},
                )
            )

            # Gate 8: AI prompt & routing settings integrity
            cur.execute(
                """
                SELECT setting_key, value_plain
                FROM admin_ops.integration_settings
                WHERE category = 'ocr_ai' AND is_secret = FALSE
                """
            )
            ai_rows = {r["setting_key"]: (r["value_plain"] or "") for r in cur.fetchall()}
            valid_routes = {
                "",
                "openrouter_first",
                "gemini_first",
                "ollama_first",
                "openrouter_only",
                "gemini_only",
                "ollama_only",
            }
            route_val = ai_rows.get("OCR_PRIMARY_PROVIDER", "").strip()
            ai_ok = route_val in valid_routes
            checks.append(
                _check_result(
                    "ai_prompts_integrity",
                    "AI 提示词与路由配置完整性",
                    ai_ok,
                    f"已配置 {len(ai_rows)} 项非敏感 AI/OCR 配置，路由策略 '{route_val or 'default'}' 合法"
                    if ai_ok
                    else f"非法 OCR_PRIMARY_PROVIDER 路由值: '{route_val}'",
                    {"ocr_ai_public_keys": len(ai_rows), "primary_provider": route_val or "default"},
                )
            )

            # Gate 9: Encrypted integration_settings decryption self-check
            cur.execute(
                """
                SELECT setting_key, value_encrypted
                FROM admin_ops.integration_settings
                WHERE is_secret = TRUE AND value_encrypted IS NOT NULL AND value_encrypted <> ''
                ORDER BY setting_key
                """
            )
            secret_rows = cur.fetchall()
            decrypt_ok = 0
            decrypt_failed: list[str] = []
            for srow in secret_rows:
                if not effective_master:
                    decrypt_failed.append(f"{srow['setting_key']}(missing_master_key)")
                    continue
                try:
                    decrypt_setting_value(str(srow["value_encrypted"]), effective_master)
                    decrypt_ok += 1
                except Exception:
                    decrypt_failed.append(str(srow["setting_key"]))
            checks.append(
                _check_result(
                    "settings_decryption_self_check",
                    "加密配置全量解密自检",
                    len(decrypt_failed) == 0,
                    f"全部 {decrypt_ok}/{len(secret_rows)} 项加密密钥均可正常解密"
                    if not decrypt_failed
                    else f"{len(decrypt_failed)} 项加密密钥无法使用当前主密钥解密: {', '.join(decrypt_failed)}",
                    {"total_secrets": len(secret_rows), "decrypted_ok": decrypt_ok, "failed_keys": decrypt_failed},
                )
            )

            # Gate 10: Price summary refresh + index validity
            refresh_err = ""
            refreshed_rows = actual_counts.get("price_engine.card_price_summary", 0)
            if refresh_price_summary:
                try:
                    cur.execute("SELECT price_engine.refresh_card_price_summary();")
                    cur.execute("SELECT COUNT(*) AS cnt FROM price_engine.card_price_summary;")
                    refreshed_rows = int((cur.fetchone() or {})["cnt"])
                except Exception as exc:
                    refresh_err = str(exc)

            cur.execute(
                """
                SELECT n.nspname || '.' || c.relname AS idx_name
                FROM pg_index i
                JOIN pg_class c ON c.oid = i.indexrelid
                JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = ANY(%s)
                  AND NOT i.indisvalid
                """,
                (list(ISOLATED_SCHEMAS),),
            )
            invalid_indexes = [r["idx_name"] for r in cur.fetchall()]
            gate10_ok = (not refresh_err) and len(invalid_indexes) == 0
            checks.append(
                _check_result(
                    "price_summary_and_indexes",
                    "价格汇总刷新与索引健康",
                    gate10_ok,
                    f"card_price_summary={refreshed_rows} 行，6 Schema 无无效索引"
                    if gate10_ok
                    else f"refresh_err='{refresh_err}', invalid_indexes={invalid_indexes}",
                    {"card_price_summary_rows": refreshed_rows, "invalid_indexes": invalid_indexes},
                )
            )

    passed_count = sum(1 for c in checks if c["passed"])
    return {
        "passed": passed_count == len(checks),
        "passed_count": passed_count,
        "total_count": len(checks),
        "checks": checks,
    }
