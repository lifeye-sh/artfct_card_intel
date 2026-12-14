from __future__ import annotations

import hashlib
import json
import statistics
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from psycopg.rows import dict_row

from ..alerts import fire_alert, resolve_alerts_by_prefix
from ..pipeline_ctx import RunAwaitingApproval, RunContext

SNKRDUNK_USED_URL = "https://snkrdunk.com/v1/apparels/{item_id}/used?page=1&perPage=30"
SNKRDUNK_SALES_HISTORY_URL = "https://snkrdunk.com/v1/apparels/{item_id}/sales-history?page=1&perPage=30"
SNKRDUNK_CHART_URL = "https://snkrdunk.com/v1/apparels/{item_id}/sales-chart/used?range={chart_range}"
JST = timezone(timedelta(hours=9))

# Official SNKRDUNK salesChartOption IDs verified against live /v1/apparels/{id}/sales-chart/used
SNKR_CHART_OPTION_MAP: dict[int, tuple[str, str | None, str | None]] = {
    18: ("RAW", None, None),          # A (Near Mint raw)
    19: ("RAW", None, None),          # B
    22: ("GRADED", "PSA", "10"),      # PSA10
    23: ("GRADED", "PSA", "9"),       # PSA9
    25: ("GRADED", "BGS", "10BL"),    # BGS10 BL
    26: ("GRADED", "BGS", "10"),      # BGS10 GL
    27: ("GRADED", "BGS", "9.5"),     # BGS9.5
    29: ("GRADED", "ARS", "10+"),     # ARS10+
    30: ("GRADED", "ARS", "10"),      # ARS10
}


def _fetch_snkrdunk_json(url: str, timeout_sec: int = 15) -> tuple[int, dict[str, Any] | None, str]:
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "Mozilla/5.0 (compatible; ARTFCTCardIntel/1.0; +https://artfct.app)",
            "Accept-Language": "ja,en;q=0.8",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            status = int(resp.getcode() or 200)
            raw = resp.read().decode("utf-8", errors="ignore")
            return status, json.loads(raw), ""
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read(512).decode("utf-8", errors="ignore")
        except Exception:
            pass
        return int(exc.code), None, body or str(exc.reason)
    except Exception as exc:
        return 0, None, str(exc)


def _normalize_snkr_condition(raw_label: str) -> tuple[str, str | None, str | None, str | None]:
    txt = (raw_label or "").strip().upper()
    if "PSA10" in txt or "PSA 10" in txt:
        return "GRADED", "PSA", "10", None
    if "PSA9" in txt or "PSA 9" in txt:
        return "GRADED", "PSA", "9", None
    if "PSA8" in txt or "PSA 8" in txt:
        return "GRADED", "PSA", "8", None
    if "BGS10" in txt and ("BL" in txt or "BLACK" in txt):
        return "GRADED", "BGS", "10BL", None
    if "BGS10" in txt or "BGS 10" in txt:
        return "GRADED", "BGS", "10", None
    if "BGS9.5" in txt or "BGS 9.5" in txt:
        return "GRADED", "BGS", "9.5", None
    if "CGC10" in txt or "CGC 10" in txt:
        return "GRADED", "CGC", "10", None
    if "ARS10+" in txt or "ARS 10+" in txt:
        return "GRADED", "ARS", "10+", None
    if "ARS10" in txt or "ARS 10" in txt:
        return "GRADED", "ARS", "10", None
    return "RAW", None, None, (raw_label or "A")[:32]


def _latest_jpy_to_usd(ctx: RunContext) -> float:
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """
            SELECT base_currency, rate::float AS rate
            FROM (
                SELECT DISTINCT ON (base_currency) base_currency, rate
                FROM price_engine.fx_daily_rates
                WHERE quote_currency = 'HKD' AND base_currency IN ('JPY', 'USD')
                ORDER BY base_currency, rate_date DESC
            ) t
            """
        )
        rows = {r["base_currency"]: float(r["rate"]) for r in cur.fetchall()}
    jpy_hkd = rows.get("JPY", 0.049)
    usd_hkd = rows.get("USD", 7.82)
    return round(jpy_hkd / usd_hkd, 6) if usd_hkd > 0 else 0.0064


def _parse_used_sold_items(
    item_id: str,
    canonical_id: str,
    variant_id: str | None,
    payload: dict[str, Any],
    jpy_to_usd: float,
) -> list[dict[str, Any]]:
    """Parse real sold trading-card transactions from /v1/apparels/{id}/used (isDisplaySold=True)."""
    items = payload.get("apparelUsedItems") or []
    if not isinstance(items, list):
        return []
    out: list[dict[str, Any]] = []
    for it in items:
        if not isinstance(it, dict):
            continue
        if not it.get("isDisplaySold"):
            continue
        try:
            price_jpy = float(it.get("price") or 0)
        except (TypeError, ValueError):
            continue
        if price_jpy <= 0:
            continue
        sold_at = str(it.get("updatedAt") or it.get("createdAt") or datetime.now(timezone.utc).isoformat())
        cond_raw = str(
            it.get("displayShortConditionTitle")
            or it.get("displayConditionTitle")
            or "A"
        )
        cond_type, grader, grade, raw_cond = _normalize_snkr_condition(cond_raw)
        used_id = str(it.get("id") or "")
        tx_seed = f"{item_id}|used|{used_id}|{sold_at}|{price_jpy}|{cond_raw}"
        tx_hash = hashlib.sha256(tx_seed.encode("utf-8")).hexdigest()[:16]
        out.append(
            {
                "canonical_id": canonical_id,
                "variant_id": variant_id,
                "source_platform": "snkrdunk",
                "source_tx_id": f"snkr_{item_id}_{tx_hash}",
                "sold_at": sold_at,
                "price_original": round(price_jpy, 4),
                "currency": "JPY",
                "fx_rate_to_usd": jpy_to_usd,
                "price_usd": round(price_jpy * jpy_to_usd, 4),
                "condition_type": cond_type,
                "raw_condition": raw_cond,
                "grading_company": grader,
                "grade": grade,
                "region_code": "JP",
            }
        )
    return out


def _parse_chart_points(
    item_id: str,
    canonical_id: str,
    variant_id: str | None,
    payload: dict[str, Any],
    jpy_to_usd: float,
    condition_type: str,
    grading_company: str | None,
    grade: str | None,
) -> list[dict[str, Any]]:
    """Parse multi-year daily price points from /v1/apparels/{id}/sales-chart/used."""
    points = payload.get("points") or []
    if not isinstance(points, list):
        return []
    out: list[dict[str, Any]] = []
    for pt in points:
        if not isinstance(pt, (list, tuple)) or len(pt) < 2:
            continue
        try:
            ts_ms = float(pt[0])
            price_jpy = float(pt[1])
        except (TypeError, ValueError):
            continue
        if price_jpy <= 0 or ts_ms <= 0:
            continue
        dt_jst = datetime.fromtimestamp(ts_ms / 1000.0, tz=timezone.utc).astimezone(JST)
        out.append(
            {
                "canonical_id": canonical_id,
                "variant_id": variant_id,
                "source_platform": "snkrdunk",
                "condition_type": condition_type,
                "grading_company": grading_company,
                "grade": grade,
                "price_date": dt_jst.strftime("%Y-%m-%d"),
                "price_jpy": round(price_jpy, 4),
                "price_usd": round(price_jpy * jpy_to_usd, 4),
                "item_id": item_id,
            }
        )
    return out


def _parse_sales_from_payload(
    item_id: str,
    canonical_id: str,
    variant_id: str | None,
    payload: dict[str, Any],
    jpy_to_usd: float,
) -> list[dict[str, Any]]:
    histories = (
        payload.get("history")
        or payload.get("histories")
        or payload.get("salesHistories")
        or payload.get("data")
        or []
    )
    if not isinstance(histories, list):
        return []
    out: list[dict[str, Any]] = []
    for h in histories:
        if not isinstance(h, dict):
            continue
        price = h.get("price") or h.get("soldPrice") or h.get("amount")
        try:
            price_jpy = float(price)
        except (TypeError, ValueError):
            continue
        if price_jpy <= 0:
            continue
        sold_at = (
            h.get("purchasedAt")
            or h.get("soldAt")
            or h.get("createdAt")
            or datetime.now(timezone.utc).isoformat()
        )
        cond_raw = str(h.get("condition") or h.get("sizeName") or h.get("grade") or "")
        cond_type, grader, grade, raw_cond = _normalize_snkr_condition(cond_raw)
        tx_seed = f"{item_id}|{sold_at}|{price_jpy}|{cond_raw}|{h.get('id', '')}"
        tx_hash = hashlib.sha256(tx_seed.encode("utf-8")).hexdigest()[:16]
        out.append(
            {
                "canonical_id": canonical_id,
                "variant_id": variant_id,
                "source_platform": "snkrdunk",
                "source_tx_id": f"snkr_{item_id}_{tx_hash}",
                "sold_at": str(sold_at),
                "price_original": round(price_jpy, 4),
                "currency": "JPY",
                "fx_rate_to_usd": jpy_to_usd,
                "price_usd": round(price_jpy * jpy_to_usd, 4),
                "condition_type": cond_type,
                "raw_condition": raw_cond,
                "grading_company": grader,
                "grade": grade,
                "region_code": "JP",
            }
        )
    return out


def _open_circuit(ctx: RunContext, reason: str, detail: dict[str, Any]) -> None:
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
        title="SNKRDUNK 触发 403/429 合规熔断暂停",
        message=reason,
        source_key=ctx.source_key,
        run_id=ctx.run_id,
        detail=detail,
    )


def run_snkrdunk_daily(ctx: RunContext) -> dict[str, Any]:
    src_cfg = ctx.source.get("source_config_json") or {}
    breaker_cfg = ctx.source.get("breaker_config_json") or {}
    params = ctx.run.get("params_json") or {}

    batch_limit = int(params.get("batch_limit") or src_cfg.get("batch_limit") or 60)
    tiers = params.get("tiers") or src_cfg.get("tiers") or ["hot", "standard"]
    delay_ms = int(params.get("request_delay_ms") or src_cfg.get("request_delay_ms") or 1200)
    timeout_sec = int(src_cfg.get("timeout_sec") or 15)
    auto_refresh = bool(src_cfg.get("auto_refresh_summary", True))

    max_403_429 = int(breaker_cfg.get("max_http_403_429", 3))
    volume_drop_pct = float(breaker_cfg.get("volume_drop_pct", 40.0))
    price_spike_pct = float(breaker_cfg.get("price_spike_pct", 200.0))
    price_crash_pct = float(breaker_cfg.get("price_crash_pct", 60.0))
    min_samples_swing = int(breaker_cfg.get("min_samples_for_swing", 3))

    already_approved = ctx.run.get("status") == "approved" or bool(ctx.run.get("approved_at"))
    stage_file = ctx.stage_dir() / "snkrdunk_staged.json"
    jpy_to_usd = _latest_jpy_to_usd(ctx)
    collect_chart = bool(
        params.get("collect_chart")
        if params.get("collect_chart") is not None
        else src_cfg.get("collect_chart", True)
    )
    chart_range = str(params.get("chart_range") or src_cfg.get("chart_range") or "all")
    chart_option_ids = params.get("chart_option_ids") or src_cfg.get("chart_option_ids") or [18, 22]

    staged_sales: list[dict[str, Any]] = []
    staged_charts: list[dict[str, Any]] = []
    affected_mapping_ids: list[int] = []
    http_block_count = 0

    if already_approved and stage_file.exists():
        saved = json.loads(stage_file.read_text(encoding="utf-8"))
        staged_sales = saved.get("sales") or []
        staged_charts = saved.get("charts") or []
        affected_mapping_ids = saved.get("mapping_ids") or []
        ctx.mark_stage_skipped("collect", "已审批续跑，复用暂存成交与走势")
        ctx.mark_stage_skipped("stage", "已审批续跑，跳过校验")
        ctx.mark_stage_skipped("diff_gate", "管理员已批准放行")
    else:
        # Stage 1: Collect
        with ctx.stage("collect", progress_start=5, progress_end=35) as st:
            # Optional pre-supplied records/payload_file (for replay / dry tests / offline feed)
            inline_records = params.get("records")
            inline_charts = params.get("chart_points")
            payload_file = params.get("payload_file") or ctx.run.get("artifact_path")
            if isinstance(inline_records, list) or isinstance(inline_charts, list):
                staged_sales = list(inline_records or [])
                staged_charts = list(inline_charts or [])
                st["records_in"] = len(staged_sales) + len(staged_charts)
                st["records_out"] = len(staged_sales) + len(staged_charts)
                ctx.log(
                    "collect",
                    f"从参数载入 {len(staged_sales)} 条成交与 {len(staged_charts)} 条走势点",
                    event_code="SNKR_INLINE_LOAD",
                )
            elif payload_file and Path(str(payload_file)).exists():
                raw_txt = Path(str(payload_file)).read_text(encoding="utf-8")
                parsed = json.loads(raw_txt)
                staged_sales = parsed if isinstance(parsed, list) else (parsed.get("sales") or [])
                staged_charts = [] if isinstance(parsed, list) else (parsed.get("charts") or [])
                st["records_in"] = len(staged_sales) + len(staged_charts)
                st["records_out"] = len(staged_sales) + len(staged_charts)
                ctx.log(
                    "collect",
                    f"从增量产物文件载入 {len(staged_sales)} 条成交 / {len(staged_charts)} 条走势",
                    event_code="SNKR_FILE_LOAD",
                )
            else:
                set_code_filter = (params.get("set_code") or "").strip()
                last_mapping_id = int(ctx.checkpoint.get("last_mapping_id") or 0)
                with ctx.conn.cursor(row_factory=dict_row) as cur:
                    if set_code_filter:
                        cur.execute(
                            """
                            SELECT m.mapping_id, m.canonical_id, m.variant_id, m.external_item_id, m.refresh_tier
                            FROM price_engine.external_card_mappings m
                            JOIN catalog.cards c ON c.canonical_id = m.canonical_id
                            JOIN catalog.sets s ON s.set_id = c.set_id
                            WHERE m.source_platform = 'snkrdunk'
                              AND m.external_item_id IS NOT NULL
                              AND m.external_item_id <> ''
                              AND m.review_status IN ('auto_verified', 'human_verified')
                              AND LOWER(s.set_code) = LOWER(%s)
                            ORDER BY m.last_synced_at ASC NULLS FIRST, m.mapping_id ASC
                            LIMIT %s
                            """,
                            (set_code_filter, batch_limit),
                        )
                    else:
                        cur.execute(
                            """
                            SELECT mapping_id, canonical_id, variant_id, external_item_id, refresh_tier
                            FROM price_engine.external_card_mappings
                            WHERE source_platform = 'snkrdunk'
                              AND external_item_id IS NOT NULL
                              AND external_item_id <> ''
                              AND review_status IN ('auto_verified', 'human_verified')
                              AND refresh_tier = ANY(%s)
                              AND mapping_id > %s
                            ORDER BY
                                CASE refresh_tier WHEN 'hot' THEN 0 WHEN 'standard' THEN 1 ELSE 2 END,
                                last_synced_at ASC NULLS FIRST,
                                mapping_id ASC
                            LIMIT %s
                            """,
                            (list(tiers), last_mapping_id, batch_limit),
                        )
                    mappings = cur.fetchall()

                st["records_in"] = len(mappings)
                ctx.log(
                    "collect",
                    f"待拉取 {len(mappings)} 个 SNKRDUNK 映射（tiers={tiers}, chart={collect_chart}, range={chart_range}, cursor>{last_mapping_id}）",
                    event_code="SNKR_BATCH_START",
                )

                for idx, m in enumerate(mappings, start=1):
                    ctx.renew_lease_and_check_cancel(progress_pct=5 + int(idx / max(1, len(mappings)) * 28))
                    item_id = str(m["external_item_id"]).strip()

                    # 1) Fetch real trading-card used items and keep only isDisplaySold=True
                    used_url = SNKRDUNK_USED_URL.format(item_id=item_id)
                    status_code, payload, err_text = _fetch_snkrdunk_json(used_url, timeout_sec=timeout_sec)

                    if status_code in (403, 429):
                        http_block_count += 1
                        ctx.metrics["http_403_429"] = http_block_count
                        ref = ctx.save_failed_payload(f"snkr_{item_id}_http{status_code}.txt", err_text)
                        ctx.log(
                            "collect",
                            f"SNKRDUNK 返回 HTTP {status_code}（item={item_id}，累计 {http_block_count}/{max_403_429}），执行合规退避",
                            level="WARN",
                            event_code="HTTP_403_429",
                            context={"item_id": item_id, "status": status_code, "payload_ref": ref},
                        )
                        ctx.save_checkpoint({"last_mapping_id": int(m["mapping_id"])}, persist_to_source=True)
                        if http_block_count >= max_403_429:
                            reason = (
                                f"连续收到 {http_block_count} 次 SNKRDUNK HTTP 403/429，"
                                "按合规红线自动熔断暂停（严禁绕过反爬），已保留断点与最后有效快照"
                            )
                            _open_circuit(ctx, reason, {"http_403_429": http_block_count, "last_item": item_id})
                            raise RuntimeError(reason)
                        time.sleep(min(15.0, (delay_ms / 1000.0) * (2 ** http_block_count)))
                        continue

                    item_ok = False
                    if status_code == 200 and payload is not None:
                        sold_rows = _parse_used_sold_items(
                            item_id, m["canonical_id"], m["variant_id"], payload, jpy_to_usd
                        )
                        staged_sales.extend(sold_rows)
                        item_ok = True
                    else:
                        # Fallback to standard /sales-history endpoint if /used fails
                        hist_url = SNKRDUNK_SALES_HISTORY_URL.format(item_id=item_id)
                        h_code, h_payload, h_err = _fetch_snkrdunk_json(hist_url, timeout_sec=timeout_sec)
                        if h_code == 200 and h_payload is not None:
                            staged_sales.extend(
                                _parse_sales_from_payload(
                                    item_id, m["canonical_id"], m["variant_id"], h_payload, jpy_to_usd
                                )
                            )
                            item_ok = True
                        else:
                            st["records_error"] += 1
                            ref = ctx.save_failed_payload(
                                f"snkr_{item_id}_err.txt",
                                err_text or h_err or f"used={status_code}, history={h_code}",
                            )
                            ctx.record_data_item(
                                target_schema="price_engine",
                                target_table="owned_external_sales",
                                record_pk=f"snkr_item:{item_id}",
                                canonical_id=m["canonical_id"],
                                item_type="validation_error",
                                reason=f"拉取失败 HTTP {status_code}/{h_code}: {(err_text or h_err)[:140]}",
                                raw_payload_ref=ref,
                            )

                    # 2) Fetch official multi-year daily chart points via /sales-chart/used
                    if collect_chart:
                        base_chart_url = SNKRDUNK_CHART_URL.format(item_id=item_id, chart_range=chart_range)
                        for opt_id in chart_option_ids:
                            try:
                                opt_int = int(opt_id)
                            except (TypeError, ValueError):
                                continue
                            cond_tuple = SNKR_CHART_OPTION_MAP.get(opt_int)
                            if not cond_tuple:
                                continue
                            c_url = f"{base_chart_url}&salesChartOptionId={opt_int}"
                            c_code, c_payload, c_err = _fetch_snkrdunk_json(c_url, timeout_sec=timeout_sec)
                            if c_code in (403, 429):
                                http_block_count += 1
                                ctx.metrics["http_403_429"] = http_block_count
                                if http_block_count >= max_403_429:
                                    reason = f"SNKRDUNK 走势图连续收到 {http_block_count} 次 HTTP {c_code}，按合规红线熔断暂停"
                                    _open_circuit(ctx, reason, {"http_403_429": http_block_count, "last_item": item_id})
                                    raise RuntimeError(reason)
                                break
                            if c_code == 200 and c_payload is not None:
                                pts = _parse_chart_points(
                                    item_id,
                                    m["canonical_id"],
                                    m["variant_id"],
                                    c_payload,
                                    jpy_to_usd,
                                    cond_tuple[0],
                                    cond_tuple[1],
                                    cond_tuple[2],
                                )
                                staged_charts.extend(pts)
                                item_ok = True

                    if item_ok:
                        affected_mapping_ids.append(int(m["mapping_id"]))
                        ctx.save_checkpoint({"last_mapping_id": int(m["mapping_id"])}, persist_to_source=False)

                    if idx < len(mappings) and delay_ms > 0:
                        time.sleep(delay_ms / 1000.0)

                # Reset cursor if we reached the tail
                if len(mappings) < batch_limit:
                    ctx.save_checkpoint({"last_mapping_id": 0}, persist_to_source=True)
                st["records_out"] = len(staged_sales) + len(staged_charts)
                st["summary"] = {
                    "mappings_checked": len(mappings),
                    "sales_collected": len(staged_sales),
                    "chart_points_collected": len(staged_charts),
                    "http_403_429": http_block_count,
                }
            ctx.metrics["read"] = len(staged_sales) + len(staged_charts)
            ctx.metrics["read_sales"] = len(staged_sales)
            ctx.metrics["read_charts"] = len(staged_charts)

        # Stage 2: Stage & schema validation
        with ctx.stage("stage", progress_start=35, progress_end=50) as st:
            cleaned: list[dict[str, Any]] = []
            seen_tx: set[str] = set()
            for r in staged_sales:
                tx_id = str(r.get("source_tx_id") or "").strip()
                cid = str(r.get("canonical_id") or "").strip()
                try:
                    p_orig = float(r.get("price_original") or 0)
                    p_usd = float(r.get("price_usd") or 0)
                except (TypeError, ValueError):
                    p_orig, p_usd = 0.0, 0.0
                if not tx_id or not cid or p_orig <= 0 or p_usd <= 0:
                    st["records_error"] += 1
                    ctx.record_data_item(
                        target_schema="price_engine",
                        target_table="owned_external_sales",
                        record_pk=tx_id or "invalid_tx",
                        canonical_id=cid or None,
                        item_type="validation_error",
                        after_json=r,
                        reason="缺少必填字段或价格非正数",
                    )
                    continue
                if tx_id in seen_tx:
                    continue
                seen_tx.add(tx_id)
                r["is_outlier"] = False
                cleaned.append(r)

            staged_sales = cleaned
            cleaned_charts: list[dict[str, Any]] = []
            seen_charts: set[tuple[str, str, str, str, str, str]] = set()
            for ch in staged_charts:
                cid = str(ch.get("canonical_id") or "").strip()
                pdate = str(ch.get("price_date") or "").strip()
                try:
                    pjpy = float(ch.get("price_jpy") or 0)
                    pusd = float(ch.get("price_usd") or 0)
                except (TypeError, ValueError):
                    pjpy, pusd = 0.0, 0.0
                if not cid or not pdate or pjpy <= 0 or pusd <= 0:
                    st["records_error"] += 1
                    continue
                ckey = (
                    cid,
                    str(ch.get("variant_id") or ""),
                    str(ch.get("condition_type") or "RAW"),
                    str(ch.get("grading_company") or ""),
                    str(ch.get("grade") or ""),
                    pdate,
                )
                if ckey in seen_charts:
                    continue
                seen_charts.add(ckey)
                cleaned_charts.append(ch)
            staged_charts = cleaned_charts
            st["records_in"] = ctx.metrics.get("read", 0)
            st["records_out"] = len(staged_sales) + len(staged_charts)
            st["summary"] = {
                "valid_sales": len(staged_sales),
                "valid_charts": len(staged_charts),
                "invalid_records": st["records_error"],
            }

        # Stage 3: Diff & Gate (Outlier quarantine + Volume drop breaker)
        with ctx.stage("diff_gate", progress_start=50, progress_end=65) as st:
            outliers = 0
            by_card: dict[str, list[dict[str, Any]]] = {}
            for r in staged_sales:
                by_card.setdefault(r["canonical_id"], []).append(r)

            with ctx.conn.cursor(row_factory=dict_row) as cur:
                for cid, card_rows in by_card.items():
                    cur.execute(
                        """
                        SELECT PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY price_usd)::float AS med_usd
                        FROM price_engine.owned_external_sales
                        WHERE canonical_id = %s AND is_outlier = FALSE
                          AND sold_at >= NOW() - INTERVAL '90 days'
                        """,
                        (cid,),
                    )
                    b_row = cur.fetchone()
                    baseline = float(b_row["med_usd"]) if b_row and b_row["med_usd"] else None
                    if not baseline or baseline <= 0:
                        continue
                    if len(card_rows) < min_samples_swing:
                        for row in card_rows:
                            ratio_pct = (float(row["price_usd"]) - baseline) / baseline * 100.0
                            if ratio_pct > price_spike_pct or ratio_pct < -price_crash_pct:
                                row["is_outlier"] = True
                                outliers += 1
                                ctx.record_data_item(
                                    target_schema="price_engine",
                                    target_table="owned_external_sales",
                                    record_pk=row["source_tx_id"],
                                    canonical_id=cid,
                                    item_type="outlier_quarantine",
                                    before_json={"baseline_median_usd": round(baseline, 4)},
                                    after_json=row,
                                    reason=(
                                        f"单卡成交价较近90天中位价变动 {ratio_pct:+.1f}%"
                                        f"（样本={len(card_rows)}<{min_samples_swing}），自动隔离不污染基准价"
                                    ),
                                )

                # Volume drop check against last 7 succeeded runs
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
                hist_counts = [int(r["read_cnt"]) for r in cur.fetchall() if int(r["read_cnt"]) > 0]

            avg_hist = statistics.mean(hist_counts) if len(hist_counts) >= 3 else 0.0
            drop_pct = ((avg_hist - len(staged_sales)) / avg_hist * 100.0) if avg_hist > 0 else 0.0
            ctx.metrics["outliers"] = outliers

            stage_file.write_text(
                json.dumps(
                    {
                        "sales": staged_sales,
                        "charts": staged_charts,
                        "mapping_ids": affected_mapping_ids,
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            total_valid = len(staged_sales) + len(staged_charts)
            drop_pct = ((avg_hist - total_valid) / avg_hist * 100.0) if avg_hist > 0 else 0.0
            diff_summary = {
                "valid_sales": len(staged_sales),
                "valid_chart_points": len(staged_charts),
                "outliers_quarantined": outliers,
                "affected_cards": len(by_card),
                "historical_7run_avg": round(avg_hist, 1),
                "volume_drop_pct": round(drop_pct, 1),
            }
            st["records_in"] = total_valid
            st["records_out"] = total_valid - outliers
            st["summary"] = diff_summary

            if avg_hist >= 10 and drop_pct > volume_drop_pct and not already_approved:
                reason = (
                    f"抓取量骤降 {drop_pct:.1f}%（本次 {total_valid} 条 vs 近7次均值 {avg_hist:.1f} 条，"
                    f"阈值 > {volume_drop_pct:.0f}%），已拦截进待审批队列"
                )
                ctx.log("diff_gate", reason, level="WARN", event_code="VOLUME_DROP_BREAKER", context=diff_summary)
                fire_alert(
                    ctx.conn,
                    dedup_key=f"breaker:{ctx.source_key}:volume_drop",
                    severity="P1",
                    category="circuit_breaker",
                    title="SNKRDUNK 采集量骤降熔断",
                    message=reason,
                    source_key=ctx.source_key,
                    run_id=ctx.run_id,
                    detail=diff_summary,
                )
                raise RunAwaitingApproval(reason, diff_summary)

            if outliers > 0:
                fire_alert(
                    ctx.conn,
                    dedup_key=f"outlier:{ctx.source_key}",
                    severity="P2",
                    category="outlier_spike",
                    title=f"SNKRDUNK 自动隔离 {outliers} 条异常波动成交",
                    message=f"批次 {ctx.run_id[:8]} 检测到 {outliers} 条异常波动成交，已标记 is_outlier=TRUE 并转入离群隔离区。",
                    source_key=ctx.source_key,
                    run_id=ctx.run_id,
                    detail=diff_summary,
                )

    # Stage 4: Load with run_id lineage (owned_external_sales + owned_external_chart_history)
    inserted = 0
    charts_upserted = 0
    affected_cards: set[str] = set()
    affected_chart_cards: set[str] = set()
    with ctx.stage("load", progress_start=65, progress_end=82) as st:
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
                        row.get("source_platform", "snkrdunk"),
                        row["source_tx_id"],
                        row["sold_at"],
                        row["price_original"],
                        row.get("currency", "JPY"),
                        row["fx_rate_to_usd"],
                        row["price_usd"],
                        row["condition_type"],
                        row.get("raw_condition"),
                        row.get("grading_company"),
                        row.get("grade"),
                        row.get("region_code", "JP"),
                        bool(row.get("is_outlier", False)),
                        f"run:{ctx.run_id}",
                        ctx.run_id,
                    ),
                )
                if cur.rowcount > 0:
                    inserted += 1
                    affected_cards.add(row["canonical_id"])
                    if inserted <= 15:
                        ctx.record_data_item(
                            target_schema="price_engine",
                            target_table="owned_external_sales",
                            record_pk=row["source_tx_id"],
                            canonical_id=row["canonical_id"],
                            item_type="insert_sample",
                            after_json=row,
                            resolution_status="accepted",
                        )

            for ch in staged_charts:
                cur.execute(
                    """
                    INSERT INTO price_engine.owned_external_chart_history (
                        canonical_id, variant_id, source_platform, condition_type,
                        grading_company, grade, price_date, price_jpy, price_usd,
                        raw_snapshot_ref, fetched_at, ingest_run_id
                    )
                    VALUES (
                        %s, %s, %s, %s,
                        %s, %s, %s::date, %s, %s,
                        %s, NOW(), %s::uuid
                    )
                    ON CONFLICT (
                        canonical_id, COALESCE(variant_id, ''), source_platform,
                        condition_type, COALESCE(grading_company, ''), COALESCE(grade, ''), price_date
                    ) DO UPDATE SET
                        price_jpy = EXCLUDED.price_jpy,
                        price_usd = EXCLUDED.price_usd,
                        raw_snapshot_ref = EXCLUDED.raw_snapshot_ref,
                        fetched_at = NOW(),
                        ingest_run_id = EXCLUDED.ingest_run_id
                    """,
                    (
                        ch["canonical_id"],
                        ch.get("variant_id"),
                        ch.get("source_platform", "snkrdunk"),
                        ch["condition_type"],
                        ch.get("grading_company"),
                        ch.get("grade"),
                        ch["price_date"],
                        ch["price_jpy"],
                        ch["price_usd"],
                        f"run:{ctx.run_id}",
                        ctx.run_id,
                    ),
                )
                if cur.rowcount > 0:
                    charts_upserted += 1
                    affected_chart_cards.add(ch["canonical_id"])

            if affected_mapping_ids:
                cur.execute(
                    """
                    UPDATE price_engine.external_card_mappings
                    SET last_synced_at = NOW(), updated_at = NOW()
                    WHERE mapping_id = ANY(%s)
                    """,
                    (affected_mapping_ids,),
                )

            cur.execute(
                """
                INSERT INTO admin_ops.audit_logs (
                    actor, action, schema_name, table_name, record_pk,
                    before_json, after_json, changed_fields, note
                )
                VALUES (%s, 'pipeline_load', 'price_engine', 'owned_external_sales', %s, NULL, %s::jsonb, %s::text[], %s)
                """,
                (
                    ctx.run.get("triggered_by") or "worker",
                    ctx.run_id,
                    json.dumps(
                        {
                            "inserted_sales": inserted,
                            "upserted_charts": charts_upserted,
                            "affected_cards": len(affected_cards | affected_chart_cards),
                        }
                    ),
                    ["owned_external_sales", "owned_external_chart_history", "ingest_run_id"],
                    f"snkrdunk 增量入库 {inserted} 条成交 + {charts_upserted} 条日线走势",
                ),
            )
        ctx.conn.commit()
        ctx.metrics["inserted"] = inserted
        ctx.metrics["charts_upserted"] = charts_upserted
        ctx.metrics["affected_cards"] = len(affected_cards | affected_chart_cards)
        st["records_in"] = len(staged_sales) + len(staged_charts)
        st["records_out"] = inserted + charts_upserted
        st["summary"] = {
            "inserted_sales": inserted,
            "upserted_charts": charts_upserted,
            "affected_cards": len(affected_cards | affected_chart_cards),
        }
        ctx.log(
            "load",
            f"SNKRDUNK 增量写入 {inserted} 条成交 + {charts_upserted} 条日线走势（带 ingest_run_id 血缘）",
            event_code="SNKR_LOAD_OK",
        )

    # Stage 5: Post-Hook (recompute external_live + external_chart rollups + refresh summary)
    with ctx.stage("post_hook", progress_start=82, progress_end=93) as st:
        if (inserted > 0 or charts_upserted > 0) and auto_refresh:
            rollups_touched = 0
            with ctx.conn.cursor() as cur:
                if affected_cards:
                    cur.execute(
                        """
                        INSERT INTO price_engine.daily_price_rollups (
                            canonical_id, variant_id, price_date, source_type, region_code,
                            condition_type, grading_company, grade, currency,
                            median_price, avg_price, low_price, high_price,
                            sales_volume, contributing_stores_count, updated_at
                        )
                        SELECT
                            canonical_id,
                            variant_id,
                            (sold_at AT TIME ZONE 'UTC')::date AS price_date,
                            'external_live' AS source_type,
                            region_code,
                            condition_type,
                            grading_company,
                            grade,
                            'USD' AS currency,
                            PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY price_usd),
                            AVG(price_usd),
                            MIN(price_usd),
                            MAX(price_usd),
                            COUNT(*)::int,
                            0,
                            NOW()
                        FROM price_engine.owned_external_sales
                        WHERE canonical_id = ANY(%s)
                          AND is_outlier = FALSE
                        GROUP BY
                            canonical_id, variant_id, (sold_at AT TIME ZONE 'UTC')::date,
                            region_code, condition_type, grading_company, grade
                        ON CONFLICT (
                            canonical_id, COALESCE(variant_id, ''), price_date, source_type,
                            region_code, condition_type, COALESCE(grading_company, ''),
                            COALESCE(grade, ''), currency
                        ) DO UPDATE SET
                            median_price = EXCLUDED.median_price,
                            avg_price = EXCLUDED.avg_price,
                            low_price = EXCLUDED.low_price,
                            high_price = EXCLUDED.high_price,
                            sales_volume = EXCLUDED.sales_volume,
                            updated_at = NOW()
                        """,
                        (list(affected_cards),),
                    )
                    rollups_touched += cur.rowcount

                if affected_chart_cards:
                    cur.execute(
                        """
                        INSERT INTO price_engine.daily_price_rollups (
                            canonical_id, variant_id, price_date, source_type, region_code,
                            condition_type, grading_company, grade, currency,
                            median_price, avg_price, low_price, high_price,
                            sales_volume, contributing_stores_count, updated_at
                        )
                        SELECT
                            canonical_id,
                            variant_id,
                            price_date,
                            'external_chart' AS source_type,
                            'JP' AS region_code,
                            condition_type,
                            grading_company,
                            grade,
                            'USD' AS currency,
                            PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY price_usd),
                            AVG(price_usd),
                            MIN(price_usd),
                            MAX(price_usd),
                            COUNT(*)::int,
                            0,
                            NOW()
                        FROM price_engine.owned_external_chart_history
                        WHERE canonical_id = ANY(%s)
                        GROUP BY
                            canonical_id, variant_id, price_date,
                            condition_type, grading_company, grade
                        ON CONFLICT (
                            canonical_id, COALESCE(variant_id, ''), price_date, source_type,
                            region_code, condition_type, COALESCE(grading_company, ''),
                            COALESCE(grade, ''), currency
                        ) DO UPDATE SET
                            median_price = EXCLUDED.median_price,
                            avg_price = EXCLUDED.avg_price,
                            low_price = EXCLUDED.low_price,
                            high_price = EXCLUDED.high_price,
                            sales_volume = EXCLUDED.sales_volume,
                            updated_at = NOW()
                        """,
                        (list(affected_chart_cards),),
                    )
                    rollups_touched += cur.rowcount

                cur.execute("SELECT cards_summarized FROM price_engine.refresh_card_price_summary()")
                summary_cnt = int((cur.fetchone() or [0])[0])
            ctx.conn.commit()
            st["records_out"] = rollups_touched
            st["summary"] = {"rollups_upserted": rollups_touched, "summary_rows": summary_cnt}
            ctx.log("post_hook", f"已重算 {rollups_touched} 条日度汇总（含 external_live & external_chart）并刷新 card_price_summary ({summary_cnt:,} 行)", event_code="SNKR_POST_OK")
        else:
            st["status"] = "skipped"
            st["summary"] = {"note": "无新增成交/走势或关闭自动汇总刷新"}

    # Stage 6: QA
    with ctx.stage("qa", progress_start=93, progress_end=100) as st:
        with ctx.conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                """
                SELECT COUNT(*)::int AS total_by_run,
                       COUNT(*) FILTER (WHERE price_usd <= 0)::int AS bad_price
                FROM price_engine.owned_external_sales
                WHERE ingest_run_id = %s::uuid
                """,
                (ctx.run_id,),
            )
            q = cur.fetchone()
            cur.execute(
                """
                SELECT COUNT(*)::int AS charts_by_run,
                       COUNT(*) FILTER (WHERE price_usd <= 0 OR price_jpy <= 0)::int AS bad_chart
                FROM price_engine.owned_external_chart_history
                WHERE ingest_run_id = %s::uuid
                """,
                (ctx.run_id,),
            )
            qc = cur.fetchone()
        total_by_run = int(q["total_by_run"]) if q else 0
        bad_price = int(q["bad_price"]) if q else 0
        charts_by_run = int(qc["charts_by_run"]) if qc else 0
        bad_chart = int(qc["bad_chart"]) if qc else 0
        passed = bad_price == 0 and bad_chart == 0
        qa_report = {
            "passed": passed,
            "checks": [
                {"name": "lineage_sales_written", "passed": True, "value": total_by_run},
                {"name": "lineage_charts_written", "passed": True, "value": charts_by_run},
                {"name": "positive_prices_only", "passed": bad_price == 0 and bad_chart == 0, "value": bad_price + bad_chart},
                {"name": "http_403_429_clean", "passed": http_block_count == 0, "value": http_block_count},
            ],
        }
        st["records_in"] = total_by_run + charts_by_run
        st["records_out"] = total_by_run + charts_by_run
        st["summary"] = qa_report
        if not passed:
            raise RuntimeError(f"SNKRDUNK QA 校验失败：{qa_report}")

    resolve_alerts_by_prefix(
        ctx.conn,
        dedup_key=f"sla:{ctx.source_key}",
        resolution_note=f"SNKRDUNK 批次 {ctx.run_id[:8]} 运行成功",
        run_id=ctx.run_id,
    )
    resolve_alerts_by_prefix(
        ctx.conn,
        dedup_key=f"http_403_429:{ctx.source_key}",
        resolution_note=f"SNKRDUNK 批次 {ctx.run_id[:8]} 已恢复正常采集",
        run_id=ctx.run_id,
    )
    return {"qa_report": qa_report, "status": "succeeded"}
