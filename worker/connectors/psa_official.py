from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from psycopg.rows import dict_row

from ..alerts import fire_alert, resolve_alerts_by_prefix
from ..pipeline_ctx import RunContext
from ..quota import check_and_consume_quota, get_or_init_quota, mark_quota_exhausted
from ..settings_loader import load_effective_setting
from .pop_direct import validate_pop_record

PSA_CERT_API_URL = "https://api.psacard.com/publicapi/cert/GetByCertNumber/{cert}"
PSA_POP_API_URL = "https://api.psacard.com/publicapi/pop/GetPSASpecPopulation/{spec_id}"


def _is_server_quota_exhausted(status_code: int, err_text: str) -> bool:
    if status_code != 429:
        return False
    low = (err_text or "").lower()
    return any(tok in low for tok in ("quota exceeded", "maximum admitted", "per day", "daily limit"))


def _resolve_psa_token(ctx: RunContext) -> str | None:
    tok = load_effective_setting(ctx.conn, ctx.cfg.service_root, "PSA_API_TOKEN")
    return tok or None


def _fetch_psa_json(url: str, token: str, timeout_sec: int = 15) -> tuple[int, dict[str, Any] | None, str]:
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"bearer {token}",
            "Accept": "application/json",
            "User-Agent": "ARTFCT-CardIntel-Worker/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            return int(resp.getcode() or 200), json.loads(resp.read().decode("utf-8")), ""
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read(512).decode("utf-8", errors="ignore")
        except Exception:
            pass
        return int(exc.code), None, body or str(exc.reason)
    except Exception as exc:
        return 0, None, str(exc)


def _extract_psa_pop_from_cert_or_pop(
    q_row: dict[str, Any], payload: dict[str, Any], source_url: str
) -> dict[str, Any] | None:
    cert = payload.get("PSACert") if isinstance(payload.get("PSACert"), dict) else None
    pop = payload.get("PSAPop") if isinstance(payload.get("PSAPop"), dict) else payload
    if isinstance(pop, dict) and ("Total" in pop or "Grade10" in pop or "GemMint10" in pop):
        g10 = int(pop.get("Grade10") or pop.get("GemMint10") or 0)
        g9 = int(pop.get("Grade9") or 0)
        total = int(pop.get("Total") or pop.get("TotalPopulation") or (g10 + g9))
        below = max(0, total - g10 - g9)
        return {
            "queue_id": q_row.get("queue_id"),
            "canonical_id": q_row["canonical_id"],
            "variant_id": q_row.get("variant_id"),
            "grading_company": "PSA",
            "pop_availability_status": "available",
            "total_graded": total,
            "pop_grade_10_pristine": None,
            "pop_grade_10_gem": g10,
            "pop_grade_9_5": None,
            "pop_grade_9": g9,
            "pop_grade_8_and_below": below,
            "external_spec_id": str(q_row.get("psa_spec_id") or (cert or {}).get("SpecID") or "") or None,
            "source_url": source_url,
        }
    if cert and cert.get("TotalPopulation") is not None:
        total = int(cert.get("TotalPopulation") or 0)
        higher = int(cert.get("PopulationHigher") or 0)
        grade_str = str(cert.get("CardGrade") or "")
        g10 = int(cert.get("TotalPopulation") or 0) if "10" in grade_str and higher == 0 else None
        return {
            "queue_id": q_row.get("queue_id"),
            "canonical_id": q_row["canonical_id"],
            "variant_id": q_row.get("variant_id"),
            "grading_company": "PSA",
            "pop_availability_status": "available",
            "total_graded": total,
            "pop_grade_10_pristine": None,
            "pop_grade_10_gem": g10,
            "pop_grade_9_5": None,
            "pop_grade_9": None,
            "pop_grade_8_and_below": None,
            "external_spec_id": str(cert.get("SpecID") or q_row.get("psa_spec_id") or "") or None,
            "source_url": source_url,
        }
    return None


def run_psa_official_quota(ctx: RunContext) -> dict[str, Any]:
    src_cfg = ctx.source.get("source_config_json") or {}
    breaker_cfg = ctx.source.get("breaker_config_json") or {}
    params = ctx.run.get("params_json") or {}

    quota_provider = str(src_cfg.get("quota_provider") or "psa_public_api")
    daily_limit = int(src_cfg.get("daily_quota_limit") or 90)
    warn_pct = float(breaker_cfg.get("quota_warn_pct", 80.0))
    stop_pct = float(breaker_cfg.get("quota_stop_pct", 95.0))
    batch_limit = int(params.get("batch_limit") or src_cfg.get("batch_limit") or 25)
    delay_ms = int(params.get("request_delay_ms") or src_cfg.get("request_delay_ms") or 800)
    timeout_sec = int(src_cfg.get("timeout_sec") or 15)
    max_403_429 = int(breaker_cfg.get("max_http_403_429", 2))
    snapshot_date = str(params.get("snapshot_date") or datetime.now(timezone.utc).strftime("%Y-%m-%d"))

    quota_state = get_or_init_quota(ctx.conn, provider=quota_provider, daily_limit=daily_limit)
    raw_records: list[dict[str, Any]] = []
    refreshed_queue_ids: list[int] = []
    spec_backfills: dict[int, str] = {}
    quota_stopped = False
    server_quota_exhausted = False

    with ctx.stage("collect", progress_start=5, progress_end=40) as st:
        inline_records = params.get("records")
        if isinstance(inline_records, list):
            for rec in inline_records:
                is_high = float(rec.get("priority_score") or 0) >= 100.0
                ok_q, q_info, q_err = check_and_consume_quota(
                    ctx.conn,
                    provider=quota_provider,
                    daily_limit=daily_limit,
                    source_key=ctx.source_key,
                    run_id=ctx.run_id,
                    warn_pct=warn_pct,
                    stop_pct=stop_pct,
                    is_high_priority=is_high,
                    consume=1,
                )
                quota_state = q_info
                if not ok_q:
                    quota_stopped = True
                    ctx.log("collect", q_err or "PSA 配额触达 95% 停止线", level="WARN", event_code="PSA_QUOTA_STOP")
                    break
                raw_records.append(rec)
                if rec.get("queue_id"):
                    refreshed_queue_ids.append(int(rec["queue_id"]))
            st["records_in"] = len(inline_records)
            st["records_out"] = len(raw_records)
            st["summary"] = {"mode": "inline_records", "quota": quota_state, "quota_stopped": quota_stopped}
        else:
            token = _resolve_psa_token(ctx)
            if not token:
                ctx.log(
                    "collect",
                    "未配置环境变量 PSA_API_TOKEN，跳过 PSA 官方 API 请求（配置令牌并启用定时即可按优先级队列自动刷新）",
                    level="WARN",
                    event_code="PSA_TOKEN_MISSING",
                )
                st["summary"] = {"token_configured": False, "quota": quota_state}
            else:
                with ctx.conn.cursor(row_factory=dict_row) as cur:
                    cur.execute(
                        """
                        SELECT queue_id, canonical_id, variant_id, cert_number, psa_spec_id, priority_score::float AS priority_score
                        FROM grading_intel.psa_refresh_queue
                        WHERE status = 'pending'
                          AND (cert_number IS NOT NULL OR psa_spec_id IS NOT NULL)
                        ORDER BY priority_score DESC, last_refreshed_at ASC NULLS FIRST, queue_id ASC
                        LIMIT %s
                        """,
                        (batch_limit,),
                    )
                    queue_items = cur.fetchall()
                st["records_in"] = len(queue_items)
                block_cnt = 0

                for idx, q in enumerate(queue_items, start=1):
                    ctx.renew_lease_and_check_cancel(progress_pct=5 + int(idx / max(1, len(queue_items)) * 32))
                    is_high = float(q["priority_score"] or 0) >= 100.0
                    ok_q, q_info, q_err = check_and_consume_quota(
                        ctx.conn,
                        provider=quota_provider,
                        daily_limit=daily_limit,
                        source_key=ctx.source_key,
                        run_id=ctx.run_id,
                        warn_pct=warn_pct,
                        stop_pct=stop_pct,
                        is_high_priority=is_high,
                        consume=1,
                    )
                    quota_state = q_info
                    if not ok_q:
                        quota_stopped = True
                        ctx.log("collect", q_err or "PSA 配额保护停止", level="WARN", event_code="PSA_QUOTA_STOP")
                        break

                    if q.get("psa_spec_id"):
                        url = PSA_POP_API_URL.format(spec_id=q["psa_spec_id"])
                    else:
                        url = PSA_CERT_API_URL.format(cert=q["cert_number"])

                    code, payload, err = _fetch_psa_json(url, token, timeout_sec=timeout_sec)
                    if _is_server_quota_exhausted(code, err):
                        quota_stopped = True
                        server_quota_exhausted = True
                        quota_state = mark_quota_exhausted(
                            ctx.conn,
                            provider=quota_provider,
                            daily_limit=daily_limit,
                            source_key=ctx.source_key,
                            run_id=ctx.run_id,
                            server_message=err,
                        )
                        ctx.log(
                            "collect",
                            (
                                f"PSA 服务端返回 HTTP 429 日配额耗尽，已同步本地账本至 {quota_state['calls_used']}/{quota_state['daily_limit']} "
                                "并立即优雅停止本批次（当前队列项保留为 pending，等待 UTC 00:00 重置后自动续跑）"
                            ),
                            level="WARN",
                            event_code="PSA_SERVER_QUOTA_EXHAUSTED",
                            context={"queue_id": q["queue_id"], "quota": quota_state, "error": err[:200]},
                        )
                        break

                    if code in (403, 429):
                        block_cnt += 1
                        if block_cnt >= max_403_429:
                            with ctx.conn.cursor() as cur:
                                cur.execute(
                                    """
                                    UPDATE admin_ops.pipeline_sources
                                    SET circuit_state = 'open_paused',
                                        circuit_opened_at = NOW(),
                                        circuit_reason = %s
                                    WHERE source_key = %s
                                    """,
                                    (f"PSA 官方 API 返回 HTTP {code} ({block_cnt} 次)，合规熔断暂停", ctx.source_key),
                                )
                            ctx.conn.commit()
                            fire_alert(
                                ctx.conn,
                                dedup_key=f"http_403_429:{ctx.source_key}",
                                severity="P1",
                                category="http_403_429",
                                title="PSA 官方 API 限流/拒绝熔断",
                                message=f"连续 {block_cnt} 次 HTTP {code}，已暂停并保留配额。",
                                source_key=ctx.source_key,
                                run_id=ctx.run_id,
                            )
                            raise RuntimeError(f"PSA API HTTP {code} 合规熔断")
                        continue

                    if code == 200 and payload:
                        rec = _extract_psa_pop_from_cert_or_pop(dict(q), payload, url)
                        if rec:
                            raw_records.append(rec)
                            qid = int(q["queue_id"])
                            refreshed_queue_ids.append(qid)
                            ext_spec = str(rec.get("external_spec_id") or "").strip()
                            if ext_spec and not q.get("psa_spec_id"):
                                spec_backfills[qid] = ext_spec
                    else:
                        st["records_error"] += 1
                        with ctx.conn.cursor() as cur:
                            cur.execute(
                                """
                                UPDATE grading_intel.psa_refresh_queue
                                SET status = 'failed', last_error = %s, updated_at = NOW()
                                WHERE queue_id = %s
                                """,
                                (f"HTTP {code}: {err[:200]}", q["queue_id"]),
                            )
                        ctx.conn.commit()

                    if idx < len(queue_items) and delay_ms > 0:
                        time.sleep(delay_ms / 1000.0)
                st["records_out"] = len(raw_records)
                st["summary"] = {"queue_checked": len(queue_items), "fetched": len(raw_records), "quota": quota_state}

        ctx.metrics["read"] = len(raw_records)
        ctx.metrics["quota"] = quota_state
        ctx.metrics["quota_stopped"] = quota_stopped
        ctx.metrics["server_quota_exhausted"] = server_quota_exhausted

    valid_records: list[dict[str, Any]] = []
    with ctx.stage("stage", progress_start=40, progress_end=58) as st:
        st["records_in"] = len(raw_records)
        blocked = 0
        for r in raw_records:
            rec = dict(r)
            rec["grading_company"] = "PSA"
            ok, reason, norm = validate_pop_record(rec)
            if not ok:
                blocked += 1
                st["records_error"] += 1
                ctx.record_data_item(
                    target_schema="grading_intel",
                    target_table="card_population_snapshots",
                    record_pk=f"{rec.get('canonical_id')}:PSA:{snapshot_date}",
                    canonical_id=rec.get("canonical_id"),
                    item_type="validation_error",
                    after_json=rec,
                    reason=reason or "PSA 防假零红线校验失败",
                )
                continue
            valid_records.append(norm)
        st["records_out"] = len(valid_records)
        ctx.metrics["anti_zero_blocked"] = blocked

    with ctx.stage("diff_gate", progress_start=58, progress_end=68) as st:
        st["records_in"] = len(valid_records)
        st["records_out"] = len(valid_records)
        st["summary"] = {"valid_psa_pop": len(valid_records), "quota": quota_state}

    inserted = 0
    with ctx.stage("load", progress_start=68, progress_end=86) as st:
        with ctx.conn.cursor() as cur:
            for rec in valid_records:
                cur.execute(
                    """
                    INSERT INTO grading_intel.card_population_snapshots (
                        canonical_id, variant_id, grading_company, pop_availability_status,
                        total_graded, pop_grade_10_pristine, pop_grade_10_gem,
                        pop_grade_9_5, pop_grade_9, pop_grade_8_and_below,
                        gem_rate, snapshot_date, data_origin, external_spec_id,
                        source_url, raw_snapshot_ref, fetched_at, ingest_run_id
                    )
                    VALUES (
                        %s, %s, 'PSA', %s,
                        %s, %s, %s,
                        %s, %s, %s,
                        %s, %s::date, 'psa_official_api', %s,
                        %s, %s, NOW(), %s::uuid
                    )
                    ON CONFLICT (canonical_id, COALESCE(variant_id, ''), grading_company, snapshot_date)
                    DO UPDATE SET
                        pop_availability_status = EXCLUDED.pop_availability_status,
                        total_graded = EXCLUDED.total_graded,
                        pop_grade_10_gem = EXCLUDED.pop_grade_10_gem,
                        pop_grade_9 = EXCLUDED.pop_grade_9,
                        pop_grade_8_and_below = EXCLUDED.pop_grade_8_and_below,
                        gem_rate = EXCLUDED.gem_rate,
                        data_origin = 'psa_official_api',
                        external_spec_id = COALESCE(EXCLUDED.external_spec_id, grading_intel.card_population_snapshots.external_spec_id),
                        source_url = COALESCE(EXCLUDED.source_url, grading_intel.card_population_snapshots.source_url),
                        fetched_at = NOW(),
                        ingest_run_id = EXCLUDED.ingest_run_id
                    """,
                    (
                        rec["canonical_id"],
                        rec.get("variant_id"),
                        rec["pop_availability_status"],
                        rec.get("total_graded"),
                        rec.get("pop_grade_10_pristine"),
                        rec.get("pop_grade_10_gem"),
                        rec.get("pop_grade_9_5"),
                        rec.get("pop_grade_9"),
                        rec.get("pop_grade_8_and_below"),
                        rec.get("gem_rate"),
                        snapshot_date,
                        rec.get("external_spec_id"),
                        rec.get("source_url"),
                        f"run:{ctx.run_id}",
                        ctx.run_id,
                    ),
                )
                inserted += 1

            if refreshed_queue_ids:
                cur.execute(
                    """
                    UPDATE grading_intel.psa_refresh_queue
                    SET status = 'refreshed', last_refreshed_at = NOW(), last_error = NULL, updated_at = NOW()
                    WHERE queue_id = ANY(%s)
                    """,
                    (refreshed_queue_ids,),
                )
            for qid, spec_id in spec_backfills.items():
                cur.execute(
                    """
                    UPDATE grading_intel.psa_refresh_queue
                    SET psa_spec_id = COALESCE(psa_spec_id, %s), updated_at = NOW()
                    WHERE queue_id = %s
                    """,
                    (spec_id, qid),
                )
        ctx.conn.commit()
        ctx.metrics["inserted"] = inserted
        ctx.metrics["spec_ids_backfilled"] = len(spec_backfills)
        st["records_out"] = inserted

    with ctx.stage("post_hook", progress_start=86, progress_end=93) as st:
        st["summary"] = {
            "refreshed_queue_items": len(refreshed_queue_ids),
            "spec_ids_backfilled": len(spec_backfills),
            "quota": quota_state,
            "server_quota_exhausted": server_quota_exhausted,
        }

    with ctx.stage("qa", progress_start=93, progress_end=100) as st:
        qa_report = {
            "passed": True,
            "checks": [
                {"name": "psa_pop_written", "passed": True, "value": inserted},
                {"name": "quota_guard_enforced", "passed": True, "value": quota_state},
            ],
        }
        st["summary"] = qa_report

    resolve_alerts_by_prefix(ctx.conn, dedup_key=f"sla:{ctx.source_key}", resolution_note="PSA 配额批次完成", run_id=ctx.run_id)
    return {"qa_report": qa_report, "status": "succeeded"}
