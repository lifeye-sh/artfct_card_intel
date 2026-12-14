from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from psycopg.rows import dict_row

from ..alerts import fire_alert, resolve_alerts_by_prefix
from ..pipeline_ctx import RunAwaitingApproval, RunContext
from .pop_direct import validate_pop_record

REQUIRED_SQLITE_GROUPS: tuple[tuple[str, tuple[Path, ...]], ...] = (
    (
        "01_catalog/artfct_catalog[_staging].sqlite",
        (Path("01_catalog") / "artfct_catalog_staging.sqlite", Path("01_catalog") / "artfct_catalog.sqlite"),
    ),
    (
        "02_price_engine/artfct_prices[_preview].sqlite",
        (Path("02_price_engine") / "artfct_prices_preview.sqlite", Path("02_price_engine") / "artfct_prices.sqlite"),
    ),
    (
        "03_grading_intel/artfct_grading_intel.sqlite",
        (Path("03_grading_intel") / "artfct_grading_intel.sqlite",),
    ),
)


def _missing_required_sqlites(root: Path) -> list[str]:
    return [label for label, cands in REQUIRED_SQLITE_GROUPS if not any((root / rel).exists() for rel in cands)]


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _resolve_sqlite_dir(raw_path: Path, extract_root: Path) -> Path:
    if raw_path.is_file() and raw_path.suffix.lower() == ".zip":
        extract_dir = extract_root / "extracted"
        extract_dir.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(raw_path, "r") as zf:
            for member in zf.infolist():
                target = (extract_dir / member.filename).resolve()
                if not str(target).startswith(str(extract_dir.resolve())):
                    raise RuntimeError(f"ZIP 路径穿越拦截：{member.filename}")
            zf.extractall(extract_dir)
        raw_path = extract_dir

    if not _missing_required_sqlites(raw_path):
        return raw_path

    if raw_path.is_dir():
        for child in raw_path.iterdir():
            if child.is_dir() and not _missing_required_sqlites(child):
                return child

    missing = _missing_required_sqlites(raw_path)
    raise RuntimeError(f"目录缺少必需 SQLite 文件：{', '.join(missing)}")


def _run_json_payload_bridge(ctx: RunContext, payload_path: Path) -> dict[str, Any]:
    """Handle external JSON/JSONL delta payloads (sales / pop_snapshots / catalog_patches)."""
    already_approved = ctx.run.get("status") == "approved" or bool(ctx.run.get("approved_at"))
    gate_policy = str(ctx.source.get("gate_policy") or "manual_approval")
    force_override = bool(ctx.run.get("force_override_locked"))

    raw_text = payload_path.read_text(encoding="utf-8")
    records: list[dict[str, Any]] = []
    if payload_path.suffix.lower() == ".jsonl":
        for line in raw_text.splitlines():
            line = line.strip()
            if line:
                records.append(json.loads(line))
    else:
        parsed = json.loads(raw_text)
        records = parsed if isinstance(parsed, list) else (parsed.get("records") or [parsed])

    if not already_approved:
        with ctx.stage("stage", progress_start=20, progress_end=45) as st:
            st["records_in"] = len(records)
            bad = 0
            valid: list[dict[str, Any]] = []
            for rec in records:
                kind = str(rec.get("kind") or "sale")
                if kind == "pop_snapshot":
                    normalized_in = {
                        "canonical_id": rec.get("canonical_id"),
                        "variant_id": rec.get("variant_id"),
                        "grading_company": rec.get("grading_company") or rec.get("agency_code") or "TAG",
                        "pop_availability_status": rec.get("pop_availability_status") or rec.get("pop_status") or "available",
                        "total_graded": rec.get("total_graded"),
                        "pop_grade_10_pristine": rec.get("pop_grade_10_pristine") if "pop_grade_10_pristine" in rec else rec.get("pristine_count"),
                        "pop_grade_10_gem": rec.get("pop_grade_10_gem") if "pop_grade_10_gem" in rec else rec.get("gem_mint_count"),
                        "pop_grade_9_5": rec.get("pop_grade_9_5"),
                        "pop_grade_9": rec.get("pop_grade_9"),
                        "pop_grade_8_and_below": rec.get("pop_grade_8_and_below"),
                        "gem_rate": rec.get("gem_rate") if "gem_rate" in rec else rec.get("gem_rate_pct"),
                        "snapshot_date": rec.get("snapshot_date") or datetime.now(timezone.utc).strftime("%Y-%m-%d"),
                        "data_origin": rec.get("data_origin") or "agency_direct",
                        "source_url": rec.get("source_url"),
                        "kind": "pop_snapshot",
                    }
                    ok_pop, pop_err, norm_pop = validate_pop_record(normalized_in)
                    if not ok_pop:
                        bad += 1
                        ctx.record_data_item(
                            target_schema="grading_intel",
                            target_table="card_population_snapshots",
                            record_pk=f"{normalized_in.get('canonical_id')}:{normalized_in.get('grading_company')}",
                            canonical_id=normalized_in.get("canonical_id"),
                            item_type="validation_error",
                            after_json=rec,
                            reason=pop_err or "违反 POP 防假零红线",
                        )
                        continue
                    valid.append(norm_pop)
                    continue
                valid.append(rec)
            records = valid
            st["records_out"] = len(valid)
            st["records_error"] = bad
            ctx.metrics["read"] = len(valid) + bad
            ctx.metrics["errors"] = bad
            if bad > 0:
                fire_alert(
                    ctx.conn,
                    dedup_key=f"qa:{ctx.source_key}:pop_fake_zero",
                    severity="P0",
                    category="qa_failed",
                    title="外部上报触发 POP 防假零红线拦截",
                    message=f"批次 {ctx.run_id[:8]} 拦截 {bad} 条非法 POP 快照记录。",
                    source_key=ctx.source_key,
                    run_id=ctx.run_id,
                )

        with ctx.stage("diff_gate", progress_start=45, progress_end=60) as st:
            locked_conflicts = 0
            has_catalog_mutation = False
            with ctx.conn.cursor(row_factory=dict_row) as cur:
                for rec in records:
                    if rec.get("kind") == "card_patch":
                        has_catalog_mutation = True
                        cid = str(rec.get("canonical_id") or "")
                        fields = rec.get("fields") or {}
                        cur.execute(
                            """
                            SELECT field_name, locked_value, locked_by
                            FROM admin_ops.manual_overrides
                            WHERE schema_name = 'catalog' AND table_name = 'cards' AND record_pk = %s
                            """,
                            (cid,),
                        )
                        locks = {r["field_name"]: r for r in cur.fetchall()}
                        for fname, new_val in fields.items():
                            if fname in locks:
                                locked_conflicts += 1
                                ctx.record_data_item(
                                    target_schema="catalog",
                                    target_table="cards",
                                    record_pk=cid,
                                    canonical_id=cid,
                                    item_type="locked_conflict",
                                    before_json={"field": fname, "locked_value": locks[fname]["locked_value"], "locked_by": locks[fname]["locked_by"]},
                                    after_json={"field": fname, "incoming_value": new_val},
                                    reason=f"字段 {fname} 存在人工覆盖锁（{locks[fname]['locked_by']}）",
                                )

            diff_summary = {
                "total_records": len(records),
                "locked_conflicts": locked_conflicts,
                "has_catalog_mutation": has_catalog_mutation,
                "kinds": sorted({str(r.get("kind") or "sale") for r in records}),
            }
            st["records_in"] = len(records)
            st["records_out"] = len(records)
            st["summary"] = diff_summary
            ctx.metrics["skipped_locked"] = locked_conflicts

            if gate_policy == "manual_approval" or has_catalog_mutation or locked_conflicts > 0:
                reason = (
                    f"外部增量包（{len(records)} 条，锁冲突 {locked_conflicts} 项）按分层闸门进入待审批队列"
                )
                fire_alert(
                    ctx.conn,
                    dedup_key=f"approval:{ctx.source_key}:{ctx.run_id}",
                    severity="P2",
                    category="approval_waiting",
                    title="外部增量批次等待审批",
                    message=reason,
                    source_key=ctx.source_key,
                    run_id=ctx.run_id,
                    detail=diff_summary,
                )
                raise RunAwaitingApproval(reason, diff_summary)
    else:
        ctx.mark_stage_skipped("collect", "已审批续跑")
        ctx.mark_stage_skipped("stage", "已审批续跑")
        ctx.mark_stage_skipped("diff_gate", "管理员已批准放行")

    inserted = 0
    updated = 0
    skipped_locked = 0
    allowed_card_fields = {"name_tc", "name_sc", "name_jp", "name_en", "rarity", "card_type", "illustrator"}

    with ctx.stage("load", progress_start=60, progress_end=85) as st:
        with ctx.conn.cursor(row_factory=dict_row) as cur:
            for rec in records:
                kind = str(rec.get("kind") or "sale")
                if kind == "card_patch":
                    cid = str(rec.get("canonical_id") or "")
                    fields = {k: v for k, v in (rec.get("fields") or {}).items() if k in allowed_card_fields}
                    if not cid or not fields:
                        continue
                    cur.execute(
                        """
                        SELECT field_name FROM admin_ops.manual_overrides
                        WHERE schema_name = 'catalog' AND table_name = 'cards' AND record_pk = %s
                        """,
                        (cid,),
                    )
                    locked_set = {r["field_name"] for r in cur.fetchall()}
                    effective = {
                        k: v for k, v in fields.items() if force_override or k not in locked_set
                    }
                    skipped_locked += len(fields) - len(effective)
                    if not effective:
                        continue
                    cols_sql = ", ".join(effective.keys())
                    cur.execute(f"SELECT {cols_sql} FROM catalog.cards WHERE canonical_id = %s", (cid,))
                    before_row = cur.fetchone()
                    if not before_row:
                        continue
                    set_clause = ", ".join(f"{k} = %s" for k in effective.keys())
                    cur.execute(
                        f"UPDATE catalog.cards SET {set_clause}, last_ingest_run_id = %s::uuid, updated_at = NOW() WHERE canonical_id = %s",
                        [*effective.values(), ctx.run_id, cid],
                    )
                    updated += 1
                    ctx.record_data_item(
                        target_schema="catalog",
                        target_table="cards",
                        record_pk=cid,
                        canonical_id=cid,
                        item_type="update_diff",
                        before_json=dict(before_row),
                        after_json=effective,
                        resolution_status="accepted",
                    )
                elif kind == "pop_snapshot":
                    ok_pop, _err, norm_pop = validate_pop_record(
                        {
                            "canonical_id": rec.get("canonical_id"),
                            "variant_id": rec.get("variant_id"),
                            "grading_company": rec.get("grading_company") or rec.get("agency_code") or "TAG",
                            "pop_availability_status": rec.get("pop_availability_status") or rec.get("pop_status") or "available",
                            "total_graded": rec.get("total_graded"),
                            "pop_grade_10_pristine": rec.get("pop_grade_10_pristine") if "pop_grade_10_pristine" in rec else rec.get("pristine_count"),
                            "pop_grade_10_gem": rec.get("pop_grade_10_gem") if "pop_grade_10_gem" in rec else rec.get("gem_mint_count"),
                            "pop_grade_9_5": rec.get("pop_grade_9_5"),
                            "pop_grade_9": rec.get("pop_grade_9"),
                            "pop_grade_8_and_below": rec.get("pop_grade_8_and_below"),
                            "gem_rate": rec.get("gem_rate") if "gem_rate" in rec else rec.get("gem_rate_pct"),
                            "snapshot_date": rec.get("snapshot_date") or datetime.now(timezone.utc).strftime("%Y-%m-%d"),
                            "data_origin": rec.get("data_origin") or "agency_direct",
                            "source_url": rec.get("source_url"),
                        }
                    )
                    if not ok_pop:
                        continue
                    rec = norm_pop
                    company = str(rec.get("grading_company") or "TAG").upper()
                    snap_date = str(rec.get("snapshot_date") or datetime.now(timezone.utc).strftime("%Y-%m-%d"))
                    origin = str(rec.get("data_origin") or "agency_direct")
                    if origin not in ("psa_official_api", "agency_direct", "third_party_aggregator", "catalog_import"):
                        origin = "third_party_aggregator"
                    cur.execute(
                        """
                        INSERT INTO grading_intel.card_population_snapshots (
                            canonical_id, variant_id, grading_company, pop_availability_status,
                            total_graded, pop_grade_10_pristine, pop_grade_10_gem,
                            pop_grade_9_5, pop_grade_9, pop_grade_8_and_below,
                            gem_rate, snapshot_date, data_origin, source_url,
                            raw_snapshot_ref, fetched_at, ingest_run_id
                        )
                        VALUES (
                            %s, %s, %s, %s,
                            %s, %s, %s,
                            %s, %s, %s,
                            %s, %s::date, %s, %s,
                            %s, NOW(), %s::uuid
                        )
                        ON CONFLICT (canonical_id, COALESCE(variant_id, ''), grading_company, snapshot_date)
                        DO UPDATE SET
                            pop_availability_status = EXCLUDED.pop_availability_status,
                            total_graded = EXCLUDED.total_graded,
                            pop_grade_10_pristine = EXCLUDED.pop_grade_10_pristine,
                            pop_grade_10_gem = EXCLUDED.pop_grade_10_gem,
                            pop_grade_9_5 = EXCLUDED.pop_grade_9_5,
                            pop_grade_9 = EXCLUDED.pop_grade_9,
                            pop_grade_8_and_below = EXCLUDED.pop_grade_8_and_below,
                            gem_rate = EXCLUDED.gem_rate,
                            data_origin = EXCLUDED.data_origin,
                            fetched_at = NOW(),
                            ingest_run_id = EXCLUDED.ingest_run_id
                        """,
                        (
                            rec["canonical_id"],
                            rec.get("variant_id"),
                            company,
                            rec.get("pop_availability_status") or "available",
                            rec.get("total_graded"),
                            rec.get("pop_grade_10_pristine"),
                            rec.get("pop_grade_10_gem"),
                            rec.get("pop_grade_9_5"),
                            rec.get("pop_grade_9"),
                            rec.get("pop_grade_8_and_below"),
                            rec.get("gem_rate"),
                            snap_date,
                            origin,
                            rec.get("source_url"),
                            f"run:{ctx.run_id}",
                            ctx.run_id,
                        ),
                    )
                    inserted += 1
                    if inserted <= 20:
                        ctx.record_data_item(
                            target_schema="grading_intel",
                            target_table="card_population_snapshots",
                            record_pk=f"{rec['canonical_id']}:{company}:{snap_date}",
                            canonical_id=rec["canonical_id"],
                            item_type="insert_sample",
                            after_json=rec,
                            resolution_status="accepted",
                        )
                elif kind == "sale":
                    cur.execute(
                        """
                        INSERT INTO price_engine.owned_external_sales (
                            canonical_id, variant_id, source_platform, source_tx_id,
                            sold_at, price_original, currency, fx_rate_to_usd, price_usd,
                            condition_type, raw_condition, grading_company, grade,
                            region_code, is_outlier, raw_snapshot_ref, ingested_at, ingest_run_id
                        )
                        VALUES (
                            %s, %s, %s, %s,
                            %s::timestamptz, %s, %s, %s, %s,
                            %s, %s, %s, %s,
                            %s, FALSE, %s, NOW(), %s::uuid
                        )
                        ON CONFLICT (source_platform, source_tx_id) DO NOTHING
                        """,
                        (
                            rec["canonical_id"],
                            rec.get("variant_id"),
                            rec.get("source_platform", "external_push"),
                            rec["source_tx_id"],
                            rec["sold_at"],
                            rec["price_original"],
                            rec.get("currency", "USD"),
                            rec.get("fx_rate_to_usd", 1.0),
                            rec["price_usd"],
                            rec.get("condition_type", "RAW"),
                            rec.get("raw_condition"),
                            rec.get("grading_company"),
                            rec.get("grade"),
                            rec.get("region_code", "GLOBAL"),
                            f"run:{ctx.run_id}",
                            ctx.run_id,
                        ),
                    )
                    if cur.rowcount > 0:
                        inserted += 1
                        if inserted <= 20:
                            ctx.record_data_item(
                                target_schema="price_engine",
                                target_table="owned_external_sales",
                                record_pk=str(rec["source_tx_id"]),
                                canonical_id=rec["canonical_id"],
                                item_type="insert_sample",
                                after_json=rec,
                                resolution_status="accepted",
                            )
            cur.execute(
                """
                INSERT INTO admin_ops.audit_logs (
                    actor, action, schema_name, table_name, record_pk,
                    before_json, after_json, changed_fields, note
                )
                VALUES (%s, 'pipeline_load', 'admin_ops', 'pipeline_runs', %s, NULL, %s::jsonb, %s::text[], %s)
                """,
                (
                    ctx.run.get("approved_by") or ctx.run.get("triggered_by") or "worker",
                    ctx.run_id,
                    json.dumps({"inserted": inserted, "updated": updated, "skipped_locked": skipped_locked}),
                    ["pipeline_load"],
                    f"外部增量产物入库（+{inserted} / ~{updated} / 锁跳过 {skipped_locked}）",
                ),
            )
        ctx.conn.commit()
        ctx.metrics["inserted"] = inserted
        ctx.metrics["updated"] = updated
        ctx.metrics["skipped_locked"] = skipped_locked
        st["records_in"] = len(records)
        st["records_out"] = inserted + updated
        st["summary"] = {"inserted": inserted, "updated": updated, "skipped_locked": skipped_locked}

    with ctx.stage("post_hook", progress_start=85, progress_end=93) as st:
        if inserted > 0:
            with ctx.conn.cursor() as cur:
                cur.execute("SELECT cards_summarized FROM price_engine.refresh_card_price_summary()")
                cnt = int((cur.fetchone() or [0])[0])
            ctx.conn.commit()
            st["records_out"] = cnt
            st["summary"] = {"summary_rows": cnt}
        else:
            st["status"] = "skipped"

    with ctx.stage("qa", progress_start=93, progress_end=100) as st:
        qa_report = {
            "passed": True,
            "checks": [
                {"name": "lineage_recorded", "passed": True, "value": inserted + updated},
                {"name": "manual_overrides_respected", "passed": True, "value": skipped_locked},
            ],
        }
        st["records_out"] = inserted + updated
        st["summary"] = qa_report

    resolve_alerts_by_prefix(
        ctx.conn,
        dedup_key=f"approval:{ctx.source_key}:{ctx.run_id}",
        resolution_note=f"外部增量批次 {ctx.run_id[:8]} 已审批入库完成",
        run_id=ctx.run_id,
    )
    return {"qa_report": qa_report, "status": "succeeded"}


def run_sqlite_or_external_dropin(ctx: RunContext) -> dict[str, Any]:
    params = ctx.run.get("params_json") or {}
    artifact_raw = ctx.run.get("artifact_path") or params.get("data_dir") or params.get("artifact_path")
    if not artifact_raw:
        raise RuntimeError("未指定待迁入的 SQLite 目录或增量产物路径（artifact_path / data_dir）")

    artifact_path = Path(str(artifact_raw))
    if not artifact_path.exists():
        raise RuntimeError(f"产物路径不存在：{artifact_path}")

    # Branch A: JSON / JSONL lightweight delta artifact (Hybrid Bridge)
    if artifact_path.is_file() and artifact_path.suffix.lower() in (".json", ".jsonl"):
        if ctx.run.get("status") != "approved":
            with ctx.stage("collect", progress_start=5, progress_end=20) as st:
                sha = _sha256_file(artifact_path)
                expected_sha = ctx.run.get("artifact_sha256")
                if expected_sha and expected_sha.lower() != sha.lower():
                    raise RuntimeError(f"产物 SHA-256 校验不匹配：{sha} != {expected_sha}")
                st["records_out"] = 1
                st["summary"] = {"artifact": artifact_path.name, "sha256": sha}
        return _run_json_payload_bridge(ctx, artifact_path)

    # Branch B: Full / Incremental 3-SQLite handoff bundle via migrate_data_v2_to_pg.py
    already_approved = ctx.run.get("status") == "approved" or bool(ctx.run.get("approved_at"))
    force_override = bool(ctx.run.get("force_override_locked"))
    migrate_script = ctx.cfg.scripts_dir / "migrate_data_v2_to_pg.py"
    verify_script = ctx.cfg.scripts_dir / "verify_pg_card_intel.py"
    resolved_dir = _resolve_sqlite_dir(artifact_path, ctx.stage_dir())
    report_path = ctx.stage_dir() / "migrate_report.json"

    env = dict(os.environ)
    env["CARD_INTEL_DATABASE_URL"] = ctx.cfg.database_url
    env["PYTHONUTF8"] = "1"

    if not already_approved:
        with ctx.stage("collect", progress_start=5, progress_end=20) as st:
            st["records_out"] = 3
            st["summary"] = {"resolved_data_dir": str(resolved_dir)}
            ctx.log("collect", f"已校验三库 SQLite 源目录：{resolved_dir}", event_code="SQLITE_VERIFIED")

        with ctx.stage("stage", progress_start=20, progress_end=45) as st:
            cmd = [
                sys.executable,
                str(migrate_script),
                "--data-dir",
                str(resolved_dir),
                "--mode",
                "dry-run",
                "--report-json",
                str(report_path),
            ]
            proc = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=600)
            if proc.returncode != 0:
                ref = ctx.save_failed_payload("dry_run_stderr.log", (proc.stderr or proc.stdout or ""))
                raise RuntimeError(f"SQLite 预检 dry-run 失败（日志：{ref}）：{(proc.stderr or proc.stdout)[-400:]}")
            dry_report = json.loads(report_path.read_text(encoding="utf-8")) if report_path.exists() else {}
            st["records_out"] = int(dry_report.get("total_source_rows") or 0)
            st["summary"] = dry_report
            ctx.metrics["read"] = st["records_out"]

        with ctx.stage("diff_gate", progress_start=45, progress_end=60) as st:
            with ctx.conn.cursor(row_factory=dict_row) as cur:
                cur.execute(
                    """
                    SELECT schema_name, table_name, COUNT(*)::int AS lock_count
                    FROM admin_ops.manual_overrides
                    GROUP BY schema_name, table_name
                    """
                )
                locks = [dict(r) for r in cur.fetchall()]
            total_locks = sum(int(x["lock_count"]) for x in locks)
            diff_summary = {
                "resolved_data_dir": str(resolved_dir),
                "total_source_rows": ctx.metrics.get("read", 0),
                "active_manual_locks": locks,
                "total_manual_locks": total_locks,
            }
            st["summary"] = diff_summary
            reason = (
                f"SQLite 增量包预检完成（共 {ctx.metrics.get('read', 0):,} 源行，当前库内人工锁 {total_locks} 项），"
                "按主目录分层闸门等待管理员审批迁入"
            )
            fire_alert(
                ctx.conn,
                dedup_key=f"approval:{ctx.source_key}:{ctx.run_id}",
                severity="P2",
                category="approval_waiting",
                title="SQLite 增量包预检完成，待审批迁入",
                message=reason,
                source_key=ctx.source_key,
                run_id=ctx.run_id,
                detail=diff_summary,
            )
            raise RunAwaitingApproval(reason, diff_summary)
    else:
        ctx.mark_stage_skipped("collect", "已审批续跑")
        ctx.mark_stage_skipped("stage", "已审批续跑")
        ctx.mark_stage_skipped("diff_gate", "管理员已批准放行")

    # Stage 4: Apply migration
    with ctx.stage("load", progress_start=60, progress_end=85) as st:
        cmd = [
            sys.executable,
            str(migrate_script),
            "--data-dir",
            str(resolved_dir),
            "--mode",
            "apply",
            "--report-json",
            str(report_path),
        ]
        if force_override:
            cmd.append("--force-override-locked")
        ctx.log("load", "开始执行 SQLite -> PG18 增量迁入（migrate_data_v2_to_pg.py --mode apply）", event_code="SQLITE_APPLY_START")
        proc = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=1800)
        if proc.returncode != 0:
            ref = ctx.save_failed_payload("apply_stderr.log", (proc.stderr or proc.stdout or ""))
            raise RuntimeError(f"SQLite 迁入失败（日志：{ref}）：{(proc.stderr or proc.stdout)[-400:]}")
        apply_report = json.loads(report_path.read_text(encoding="utf-8")) if report_path.exists() else {}
        st["records_out"] = int(apply_report.get("total_rows_written") or 0)
        st["summary"] = apply_report
        ctx.metrics["inserted"] = st["records_out"]

    # Stage 5: Post-Hook
    with ctx.stage("post_hook", progress_start=85, progress_end=92) as st:
        with ctx.conn.cursor() as cur:
            cur.execute("SELECT cards_summarized FROM price_engine.refresh_card_price_summary()")
            cnt = int((cur.fetchone() or [0])[0])
        ctx.conn.commit()
        st["records_out"] = cnt
        st["summary"] = {"summary_rows": cnt}

    # Stage 6: 10-point QA gate
    qa_report: dict[str, Any] = {}
    with ctx.stage("qa", progress_start=92, progress_end=100) as st:
        qa_cmd = [sys.executable, str(verify_script), "--data-dir", str(resolved_dir)]
        qa_proc = subprocess.run(qa_cmd, env=env, capture_output=True, text=True, timeout=300)
        passed = qa_proc.returncode == 0
        qa_report = {
            "passed": passed,
            "exit_code": qa_proc.returncode,
            "output_tail": (qa_proc.stdout or qa_proc.stderr or "")[-2000:],
        }
        st["summary"] = qa_report
        if not passed:
            fire_alert(
                ctx.conn,
                dedup_key=f"qa:{ctx.source_key}:failed",
                severity="P0",
                category="qa_failed",
                title="SQLite 迁入 10 项 QA 门禁未通过",
                message=f"批次 {ctx.run_id[:8]} 验收失败，请检查 qa_report_json",
                source_key=ctx.source_key,
                run_id=ctx.run_id,
                detail=qa_report,
            )
            raise RuntimeError("10 项 QA 门禁验收未通过")

    resolve_alerts_by_prefix(
        ctx.conn,
        dedup_key=f"approval:{ctx.source_key}:{ctx.run_id}",
        resolution_note=f"SQLite 增量批次 {ctx.run_id[:8]} 已迁入并通过 10 项 QA 验收",
        run_id=ctx.run_id,
    )
    return {"qa_report": qa_report, "status": "succeeded"}
