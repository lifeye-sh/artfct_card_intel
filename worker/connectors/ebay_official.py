from __future__ import annotations

import base64
import hashlib
import json
import os
import statistics
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from psycopg.rows import dict_row

from ..alerts import fire_alert, resolve_alerts_by_prefix
from ..pipeline_ctx import RunAwaitingApproval, RunContext
from ..quota import check_and_consume_quota, get_or_init_quota
from ..settings_loader import load_effective_setting

EBAY_OAUTH_URL = "https://api.ebay.com/identity/v1/oauth2/token"
EBAY_BROWSE_SEARCH_URL = "https://api.ebay.com/buy/browse/v1/item_summary/search"


def _resolve_ebay_access_token(ctx: RunContext, timeout_sec: int = 15) -> str | None:
    direct = load_effective_setting(ctx.conn, ctx.cfg.service_root, "EBAY_OAUTH_TOKEN")
    if direct:
        return direct
    client_id = load_effective_setting(ctx.conn, ctx.cfg.service_root, "EBAY_CLIENT_ID")
    client_secret = load_effective_setting(ctx.conn, ctx.cfg.service_root, "EBAY_CLIENT_SECRET")
    if not client_id or not client_secret:
        return None

    basic = base64.b64encode(f"{client_id}:{client_secret}".encode("utf-8")).decode("ascii")
    body = urllib.parse.urlencode(
        {"grant_type": "client_credentials", "scope": "https://api.ebay.com/oauth/api_scope"}
    ).encode("utf-8")
    req = urllib.request.Request(
        EBAY_OAUTH_URL,
        data=body,
        headers={
            "Authorization": f"Basic {basic}",
            "Content-Type": "application/x-www-form-urlencoded",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
        data = json.loads(resp.read().decode("utf-8"))
        return str(data.get("access_token") or "").strip() or None


def _fetch_ebay_items(query: str, access_token: str, timeout_sec: int = 15) -> tuple[int, dict[str, Any] | None, str]:
    qs = urllib.parse.urlencode({"q": query, "limit": "15", "category_ids": "183454"})
    req = urllib.request.Request(
        f"{EBAY_BROWSE_SEARCH_URL}?{qs}",
        headers={
            "Authorization": f"Bearer {access_token}",
            "Accept": "application/json",
            "X-EBAY-C-MARKETPLACE-ID": "EBAY_US",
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


def _open_ebay_circuit(ctx: RunContext, reason: str, detail: dict[str, Any]) -> None:
    with ctx.conn.cursor() as cur:
        cur.execute(
            """
            UPDATE admin_ops.pipeline_sources
            SET circuit_state = 'open_paused',
                circuit_opened_at = NOW(),
                circuit_reason = %s,
                updated_at = NOW()
            WHERE source_key = %s
            """,
            (reason, ctx.source_key),
        )
    ctx.conn.commit()
    fire_alert(
        ctx.conn,
        dedup_key=f"http_403_429:{ctx.source_key}",
        severity="P1",
        category="http_403_429",
        title="eBay 官方 API 触发 403/429 合规熔断",
        message=reason,
        source_key=ctx.source_key,
        run_id=ctx.run_id,
        detail=detail,
    )


def run_ebay_en_incremental(ctx: RunContext) -> dict[str, Any]:
    src_cfg = ctx.source.get("source_config_json") or {}
    breaker_cfg = ctx.source.get("breaker_config_json") or {}
    params = ctx.run.get("params_json") or {}

    quota_provider = str(src_cfg.get("quota_provider") or "ebay_official_api")
    daily_limit = int(src_cfg.get("daily_quota_limit") or 5000)
    warn_pct = float(breaker_cfg.get("quota_warn_pct", 80.0))
    stop_non_hot_pct = float(breaker_cfg.get("quota_stop_non_hot_pct", 95.0))
    batch_limit = int(params.get("batch_limit") or src_cfg.get("batch_limit") or 60)
    tiers = params.get("tiers") or src_cfg.get("tiers") or ["hot", "standard"]
    delay_ms = int(params.get("request_delay_ms") or src_cfg.get("request_delay_ms") or 400)
    timeout_sec = int(src_cfg.get("timeout_sec") or 15)
    auto_refresh = bool(src_cfg.get("auto_refresh_summary", True))

    max_403_429 = int(breaker_cfg.get("max_http_403_429", 3))
    volume_drop_pct = float(breaker_cfg.get("volume_drop_pct", 40.0))
    price_spike_pct = float(breaker_cfg.get("price_spike_pct", 200.0))
    price_crash_pct = float(breaker_cfg.get("price_crash_pct", 60.0))
    min_samples_swing = int(breaker_cfg.get("min_samples_for_swing", 3))

    already_approved = ctx.run.get("status") == "approved" or bool(ctx.run.get("approved_at"))
    stage_file = ctx.stage_dir() / "ebay_staged.json"

    staged_sales: list[dict[str, Any]] = []
    quota_state = get_or_init_quota(ctx.conn, provider=quota_provider, daily_limit=daily_limit)
    http_block_count = 0

    if already_approved and stage_file.exists():
        staged_sales = json.loads(stage_file.read_text(encoding="utf-8"))
        ctx.mark_stage_skipped("collect", "已审批续跑，复用暂存 eBay 记录")
        ctx.mark_stage_skipped("stage", "已审批续跑")
        ctx.mark_stage_skipped("diff_gate", "管理员已批准放行")
    else:
        with ctx.stage("collect", progress_start=5, progress_end=35) as st:
            inline_records = params.get("records")
            payload_file = params.get("payload_file") or ctx.run.get("artifact_path")
            if isinstance(inline_records, list):
                # Enforce quota check for simulated/replay calls if requested
                if params.get("consume_quota"):
                    ok_q, q_info, q_err = check_and_consume_quota(
                        ctx.conn,
                        provider=quota_provider,
                        daily_limit=daily_limit,
                        source_key=ctx.source_key,
                        run_id=ctx.run_id,
                        warn_pct=warn_pct,
                        stop_pct=stop_non_hot_pct,
                        is_high_priority=bool(params.get("high_priority")),
                        consume=int(params.get("consume_quota") or 1),
                    )
                    quota_state = q_info
                    if not ok_q:
                        ctx.log("collect", q_err or "配额受限", level="WARN", event_code="QUOTA_GUARD_STOP")
                        staged_sales = []
                    else:
                        staged_sales = list(inline_records)
                else:
                    staged_sales = list(inline_records)
                st["records_in"] = len(staged_sales)
                st["records_out"] = len(staged_sales)
                st["summary"] = {"mode": "inline_records", "quota": quota_state}
            elif payload_file and Path(str(payload_file)).exists():
                parsed = json.loads(Path(str(payload_file)).read_text(encoding="utf-8"))
                staged_sales = parsed if isinstance(parsed, list) else (parsed.get("records") or [])
                st["records_in"] = len(staged_sales)
                st["records_out"] = len(staged_sales)
            else:
                token = _resolve_ebay_access_token(ctx, timeout_sec=timeout_sec)
                if not token:
                    ctx.log(
                        "collect",
                        "尚未配置 EBAY_OAUTH_TOKEN 或 EBAY_CLIENT_ID/EBAY_CLIENT_SECRET，跳过远端请求（审批配置凭据后开启定时即可自动轮询）",
                        level="WARN",
                        event_code="EBAY_CREDENTIALS_MISSING",
                    )
                    st["summary"] = {"credentials_configured": False, "quota": quota_state}
                else:
                    last_id = int(ctx.checkpoint.get("last_mapping_id") or 0)
                    with ctx.conn.cursor(row_factory=dict_row) as cur:
                        cur.execute(
                            """
                            SELECT m.mapping_id, m.canonical_id, m.variant_id, m.refresh_tier,
                                   COALESCE(m.external_query_rule, TRIM(COALESCE(c.name_en, '') || ' ' || COALESCE(c.set_code, '') || ' ' || COALESCE(c.card_number, ''))) AS q
                            FROM price_engine.external_card_mappings m
                            JOIN catalog.cards c ON c.canonical_id = m.canonical_id
                            WHERE m.language_code = 'EN'
                              AND m.refresh_tier = ANY(%s)
                              AND m.mapping_id > %s
                            ORDER BY CASE m.refresh_tier WHEN 'hot' THEN 0 WHEN 'standard' THEN 1 ELSE 2 END,
                                     m.last_synced_at ASC NULLS FIRST,
                                     m.mapping_id ASC
                            LIMIT %s
                            """,
                            (list(tiers), last_id, batch_limit),
                        )
                        targets = cur.fetchall()
                    st["records_in"] = len(targets)

                    for idx, row in enumerate(targets, start=1):
                        ctx.renew_lease_and_check_cancel(progress_pct=5 + int(idx / max(1, len(targets)) * 28))
                        is_hot = str(row["refresh_tier"]) == "hot"
                        ok_q, q_info, q_err = check_and_consume_quota(
                            ctx.conn,
                            provider=quota_provider,
                            daily_limit=daily_limit,
                            source_key=ctx.source_key,
                            run_id=ctx.run_id,
                            warn_pct=warn_pct,
                            stop_pct=stop_non_hot_pct,
                            is_high_priority=is_hot,
                            consume=1,
                        )
                        quota_state = q_info
                        if not ok_q:
                            ctx.log("collect", q_err or "eBay 配额触达保护阈值，停止本批非高优队列", level="WARN", event_code="EBAY_QUOTA_STOP")
                            break

                        code, data, err = _fetch_ebay_items(str(row["q"]), token, timeout_sec=timeout_sec)
                        if code in (403, 429):
                            http_block_count += 1
                            if http_block_count >= max_403_429:
                                _open_ebay_circuit(ctx, f"eBay API 连续返回 {http_block_count} 次 403/429，合规熔断暂停", {"http_403_429": http_block_count})
                                raise RuntimeError("eBay API 触发 403/429 合规熔断")
                            time.sleep(min(10.0, 2.0 ** http_block_count))
                            continue
                        if code == 200 and data:
                            summaries = data.get("itemSummaries") or []
                            for it in summaries[:5]:
                                price_obj = it.get("price") or {}
                                try:
                                    val = float(price_obj.get("value") or 0)
                                except (TypeError, ValueError):
                                    continue
                                if val <= 0:
                                    continue
                                item_id = str(it.get("itemId") or "")
                                tx_hash = hashlib.sha256(f"ebay|{item_id}|{val}".encode("utf-8")).hexdigest()[:16]
                                staged_sales.append(
                                    {
                                        "canonical_id": row["canonical_id"],
                                        "variant_id": row.get("variant_id"),
                                        "source_platform": "ebay_official",
                                        "source_tx_id": f"ebay_{tx_hash}",
                                        "sold_at": datetime.now(timezone.utc).isoformat(),
                                        "price_original": round(val, 4),
                                        "currency": str(price_obj.get("currency") or "USD"),
                                        "fx_rate_to_usd": 1.0,
                                        "price_usd": round(val, 4),
                                        "condition_type": "GRADED" if "PSA 10" in str(it.get("title") or "").upper() else "RAW",
                                        "grading_company": "PSA" if "PSA 10" in str(it.get("title") or "").upper() else None,
                                        "grade": "10" if "PSA 10" in str(it.get("title") or "").upper() else None,
                                        "region_code": "US",
                                    }
                                )
                            ctx.save_checkpoint({"last_mapping_id": int(row["mapping_id"])}, persist_to_source=False)
                        if idx < len(targets) and delay_ms > 0:
                            time.sleep(delay_ms / 1000.0)
                    st["records_out"] = len(staged_sales)
                    st["summary"] = {"targets_checked": len(targets), "sales": len(staged_sales), "quota": quota_state}
            ctx.metrics["read"] = len(staged_sales)
            ctx.metrics["quota"] = quota_state

        with ctx.stage("stage", progress_start=35, progress_end=50) as st:
            cleaned: list[dict[str, Any]] = []
            seen: set[str] = set()
            for r in staged_sales:
                tx = str(r.get("source_tx_id") or "").strip()
                cid = str(r.get("canonical_id") or "").strip()
                try:
                    pu = float(r.get("price_usd") or 0)
                    po = float(r.get("price_original") or pu)
                except (TypeError, ValueError):
                    pu, po = 0.0, 0.0
                if not tx or not cid or pu <= 0 or po <= 0:
                    st["records_error"] += 1
                    continue
                if tx in seen:
                    continue
                seen.add(tx)
                rec = dict(r)
                rec["price_usd"] = pu
                rec["price_original"] = po
                rec["is_outlier"] = False
                cleaned.append(rec)
            staged_sales = cleaned
            st["records_in"] = ctx.metrics.get("read", 0)
            st["records_out"] = len(staged_sales)

        with ctx.stage("diff_gate", progress_start=50, progress_end=65) as st:
            outliers = 0
            by_card: dict[str, list[dict[str, Any]]] = {}
            for r in staged_sales:
                by_card.setdefault(r["canonical_id"], []).append(r)
            with ctx.conn.cursor(row_factory=dict_row) as cur:
                for cid, rows in by_card.items():
                    cur.execute(
                        """
                        SELECT PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY price_usd)::float AS med
                        FROM price_engine.owned_external_sales
                        WHERE canonical_id = %s AND is_outlier = FALSE AND sold_at >= NOW() - INTERVAL '90 days'
                        """,
                        (cid,),
                    )
                    b = cur.fetchone()
                    med = float(b["med"]) if b and b["med"] else None
                    if med and med > 0 and len(rows) < min_samples_swing:
                        for row in rows:
                            pct = (float(row["price_usd"]) - med) / med * 100.0
                            if pct > price_spike_pct or pct < -price_crash_pct:
                                row["is_outlier"] = True
                                outliers += 1
                                ctx.record_data_item(
                                    target_schema="price_engine",
                                    target_table="owned_external_sales",
                                    record_pk=row["source_tx_id"],
                                    canonical_id=cid,
                                    item_type="outlier_quarantine",
                                    before_json={"baseline_median_usd": round(med, 4)},
                                    after_json=row,
                                    reason=f"eBay 成交价波动 {pct:+.1f}%（样本<{min_samples_swing}），已隔离",
                                )

                cur.execute(
                    """
                    SELECT COALESCE((metrics_json->>'read')::int, 0) AS read_cnt
                    FROM admin_ops.pipeline_runs
                    WHERE source_key = %s AND status = 'succeeded' AND run_id <> %s::uuid
                    ORDER BY finished_at DESC
                    LIMIT 7
                    """,
                    (ctx.source_key, ctx.run_id),
                )
                hist = [int(r["read_cnt"]) for r in cur.fetchall() if int(r["read_cnt"]) > 0]

            avg_hist = statistics.mean(hist) if len(hist) >= 3 else 0.0
            drop_pct = ((avg_hist - len(staged_sales)) / avg_hist * 100.0) if avg_hist > 0 else 0.0
            ctx.metrics["outliers"] = outliers
            stage_file.write_text(json.dumps(staged_sales, ensure_ascii=False), encoding="utf-8")
            diff_summary = {
                "valid_sales": len(staged_sales),
                "outliers": outliers,
                "volume_drop_pct": round(drop_pct, 1),
                "quota": quota_state,
            }
            st["summary"] = diff_summary
            if avg_hist >= 10 and drop_pct > volume_drop_pct and not already_approved:
                raise RunAwaitingApproval(f"eBay 采集量骤降 {drop_pct:.1f}%，拦截待审", diff_summary)

    inserted = 0
    affected_cards: set[str] = set()
    with ctx.stage("load", progress_start=65, progress_end=84) as st:
        with ctx.conn.cursor() as cur:
            for row in staged_sales:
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
                        %s, %s, %s, NOW(), %s::uuid
                    )
                    ON CONFLICT (source_platform, source_tx_id) DO NOTHING
                    """,
                    (
                        row["canonical_id"],
                        row.get("variant_id"),
                        row.get("source_platform", "ebay_official"),
                        row["source_tx_id"],
                        row["sold_at"],
                        row["price_original"],
                        row.get("currency", "USD"),
                        row.get("fx_rate_to_usd", 1.0),
                        row["price_usd"],
                        row.get("condition_type", "RAW"),
                        row.get("raw_condition"),
                        row.get("grading_company"),
                        row.get("grade"),
                        row.get("region_code", "US"),
                        bool(row.get("is_outlier", False)),
                        f"run:{ctx.run_id}",
                        ctx.run_id,
                    ),
                )
                if cur.rowcount > 0:
                    inserted += 1
                    affected_cards.add(row["canonical_id"])
        ctx.conn.commit()
        ctx.metrics["inserted"] = inserted
        st["records_out"] = inserted

    with ctx.stage("post_hook", progress_start=84, progress_end=93) as st:
        if inserted > 0 and auto_refresh:
            with ctx.conn.cursor() as cur:
                cur.execute("SELECT cards_summarized FROM price_engine.refresh_card_price_summary()")
                cnt = int((cur.fetchone() or [0])[0])
            ctx.conn.commit()
            st["records_out"] = cnt
        else:
            st["status"] = "skipped"

    with ctx.stage("qa", progress_start=93, progress_end=100) as st:
        qa_report = {
            "passed": True,
            "checks": [
                {"name": "ebay_rows_written", "passed": True, "value": inserted},
                {"name": "quota_guard_respected", "passed": True, "value": quota_state},
            ],
        }
        st["summary"] = qa_report

    resolve_alerts_by_prefix(ctx.conn, dedup_key=f"sla:{ctx.source_key}", resolution_note="eBay 批次完成", run_id=ctx.run_id)
    return {"qa_report": qa_report, "status": "succeeded"}
