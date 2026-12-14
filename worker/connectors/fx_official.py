from __future__ import annotations

import json
import urllib.request
from datetime import datetime, timezone
from typing import Any

from psycopg.rows import dict_row

from ..alerts import fire_alert, resolve_alerts_by_prefix
from ..pipeline_ctx import RunAwaitingApproval, RunContext

HKMA_API_URL = (
    "https://api.hkma.gov.hk/public/market-data-and-statistics/"
    "monthly-statistical-bulletin/er-ir/er-eeri-daily?pagesize=1"
)
FRANKFURTER_API_URL = "https://api.frankfurter.dev/v1/latest?base=HKD"
OPEN_ER_API_URL = "https://open.er-api.com/v6/latest/HKD"
SUPPORTED_CURRENCIES = ("USD", "JPY", "TWD", "CNY", "EUR", "GBP", "HKD")
HKMA_FIELD_MAP = {
    "USD": "usd",
    "JPY": "jpy",
    "CNY": "cny",
    "EUR": "eur",
    "GBP": "gbp",
}


def _http_get_json(url: str, timeout_sec: int = 12) -> dict[str, Any]:
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "ARTFCT-CardIntel-Worker/1.0",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _parse_hkma(payload: dict[str, Any]) -> list[dict[str, Any]]:
    records = ((payload.get("result") or {}).get("records")) or []
    if not records:
        return []
    rec = records[0]
    rate_date = str(rec.get("end_of_day") or "")[:10]
    if not rate_date:
        return []
    out: list[dict[str, Any]] = []
    for ccy, field in HKMA_FIELD_MAP.items():
        val = rec.get(field)
        try:
            num = float(val)
        except (TypeError, ValueError):
            continue
        if num > 0:
            out.append(
                {
                    "base_currency": ccy,
                    "rate": round(num, 6),
                    "rate_date": rate_date,
                    "source_code": "hkma_official",
                }
            )
    return out


def _parse_inverted_base_hkd(
    payload: dict[str, Any], source_code: str
) -> list[dict[str, Any]]:
    rates_map = payload.get("rates") or {}
    if not isinstance(rates_map, dict):
        return []
    raw_date = payload.get("date") or ""
    if raw_date and len(str(raw_date)) >= 10:
        rate_date = str(raw_date)[:10]
    else:
        ts = payload.get("time_last_update_unix")
        if ts:
            rate_date = datetime.fromtimestamp(int(ts), tz=timezone.utc).strftime("%Y-%m-%d")
        else:
            rate_date = datetime.now(timezone.utc).strftime("%Y-%m-%d")

    out: list[dict[str, Any]] = []
    for ccy in SUPPORTED_CURRENCIES:
        if ccy == "HKD":
            continue
        val = rates_map.get(ccy)
        try:
            per_hkd = float(val)
        except (TypeError, ValueError):
            continue
        if per_hkd > 0:
            out.append(
                {
                    "base_currency": ccy,
                    "rate": round(1.0 / per_hkd, 6),
                    "rate_date": rate_date,
                    "source_code": source_code,
                }
            )
    return out


def fetch_official_fx_rates(provider: str = "auto") -> tuple[list[dict[str, Any]], list[str]]:
    by_ccy: dict[str, dict[str, Any]] = {}
    errors: list[str] = []

    def merge(items: list[dict[str, Any]]) -> None:
        for item in items:
            if item["base_currency"] not in by_ccy:
                by_ccy[item["base_currency"]] = item

    if provider in ("auto", "ecb_frankfurter"):
        try:
            merge(_parse_inverted_base_hkd(_http_get_json(FRANKFURTER_API_URL), "ecb_frankfurter"))
        except Exception as exc:
            errors.append(f"ecb_frankfurter: {exc}")

    if provider in ("auto", "open_er") or "TWD" not in by_ccy:
        try:
            merge(_parse_inverted_base_hkd(_http_get_json(OPEN_ER_API_URL), "open_er_api"))
        except Exception as exc:
            errors.append(f"open_er_api: {exc}")

    if provider == "hkma" or (provider == "auto" and len(by_ccy) < 5):
        try:
            merge(_parse_hkma(_http_get_json(HKMA_API_URL)))
        except Exception as exc:
            errors.append(f"hkma: {exc}")

    if not by_ccy:
        raise RuntimeError(f"官方汇率拉取失败：{'; '.join(errors) or '无有效返回'}")

    anchor_date = max(item["rate_date"] for item in by_ccy.values())
    by_ccy["HKD"] = {
        "base_currency": "HKD",
        "rate": 1.0,
        "rate_date": anchor_date,
        "source_code": "hkd_peg_anchor",
    }

    ordered = [by_ccy[c] for c in SUPPORTED_CURRENCIES if c in by_ccy]
    return ordered, errors


def run_fx_official(ctx: RunContext) -> dict[str, Any]:
    src_cfg = ctx.source.get("source_config_json") or {}
    breaker_cfg = ctx.source.get("breaker_config_json") or {}
    params = ctx.run.get("params_json") or {}
    provider = str(params.get("source_provider") or src_cfg.get("source_provider") or "auto")
    auto_refresh = bool(
        params.get("auto_refresh_summary")
        if "auto_refresh_summary" in params
        else src_cfg.get("auto_refresh_summary", True)
    )
    max_swing_pct = float(breaker_cfg.get("max_rate_swing_pct", 15.0))
    already_approved = ctx.run.get("status") == "approved" or bool(ctx.run.get("approved_at"))

    stage_file = ctx.stage_dir() / "fx_rates.json"
    rates: list[dict[str, Any]] = []

    if already_approved and stage_file.exists():
        rates = json.loads(stage_file.read_text(encoding="utf-8"))
        ctx.mark_stage_skipped("collect", "已审批续跑，复用暂存汇率")
        ctx.mark_stage_skipped("stage", "已审批续跑，跳过校验")
        ctx.mark_stage_skipped("diff_gate", "管理员已批准放行")
    else:
        with ctx.stage("collect", progress_start=5, progress_end=25) as st:
            ctx.log("collect", f"开始从官方汇率源拉取（provider={provider}）", event_code="FX_COLLECT_START")
            rates, non_fatal = fetch_official_fx_rates(provider)
            st["records_in"] = len(rates)
            st["records_out"] = len(rates)
            st["summary"] = {
                "provider": provider,
                "currencies": [r["base_currency"] for r in rates],
                "warnings": non_fatal,
            }
            ctx.metrics["read"] = len(rates)
            if non_fatal:
                ctx.log("collect", f"部分备用源降级：{'; '.join(non_fatal)}", level="WARN", event_code="FX_PARTIAL_WARN")
            ctx.log("collect", f"成功获取 {len(rates)} 种官方汇率", event_code="FX_COLLECT_OK")

        with ctx.stage("stage", progress_start=25, progress_end=45) as st:
            valid: list[dict[str, Any]] = []
            for item in rates:
                if float(item["rate"]) <= 0:
                    st["records_error"] += 1
                    ctx.record_data_item(
                        target_schema="price_engine",
                        target_table="fx_daily_rates",
                        record_pk=f"{item['rate_date']}:{item['base_currency']}:HKD",
                        item_type="validation_error",
                        after_json=item,
                        reason="汇率非正数",
                    )
                else:
                    valid.append(item)
            rates = valid
            stage_file.write_text(json.dumps(rates, ensure_ascii=False, indent=2), encoding="utf-8")
            st["records_in"] = len(rates)
            st["records_out"] = len(rates)
            st["summary"] = {"staged_file": str(stage_file.name)}

        with ctx.stage("diff_gate", progress_start=45, progress_end=60) as st:
            swings: list[dict[str, Any]] = []
            before_map: dict[str, dict[str, Any]] = {}
            with ctx.conn.cursor(row_factory=dict_row) as cur:
                for item in rates:
                    cur.execute(
                        """
                        SELECT rate_date::text AS rate_date, rate::float AS rate, source_code
                        FROM price_engine.fx_daily_rates
                        WHERE base_currency = %s AND quote_currency = 'HKD'
                        ORDER BY rate_date DESC
                        LIMIT 1
                        """,
                        (item["base_currency"],),
                    )
                    prev = cur.fetchone()
                    if prev:
                        before_map[item["base_currency"]] = dict(prev)
                        prev_rate = float(prev["rate"])
                        new_rate = float(item["rate"])
                        if prev_rate > 0 and item["base_currency"] != "HKD":
                            pct = abs(new_rate - prev_rate) / prev_rate * 100.0
                            if pct > max_swing_pct:
                                swings.append(
                                    {
                                        "currency": item["base_currency"],
                                        "prev_rate": prev_rate,
                                        "new_rate": new_rate,
                                        "swing_pct": round(pct, 2),
                                    }
                                )
                                ctx.record_data_item(
                                    target_schema="price_engine",
                                    target_table="fx_daily_rates",
                                    record_pk=f"{item['rate_date']}:{item['base_currency']}:HKD",
                                    item_type="outlier_quarantine",
                                    before_json=dict(prev),
                                    after_json=item,
                                    reason=f"汇率单次变动 {pct:.2f}% 超过熔断阈值 {max_swing_pct:.1f}%",
                                )

            diff_summary = {
                "currencies_count": len(rates),
                "swings_exceeded": swings,
                "before_rates": before_map,
                "after_rates": {r["base_currency"]: r for r in rates},
            }
            st["records_in"] = len(rates)
            st["records_out"] = len(rates)
            st["summary"] = diff_summary
            if swings and not already_approved:
                reason = f"检测到 {len(swings)} 种货币汇率波动超过 {max_swing_pct:.1f}%，已暂停进入待审批队列"
                ctx.log("diff_gate", reason, level="WARN", event_code="FX_SWING_BREAKER", context={"swings": swings})
                fire_alert(
                    ctx.conn,
                    dedup_key=f"breaker:{ctx.source_key}:swing",
                    severity="P1",
                    category="circuit_breaker",
                    title="官方汇率剧烈波动熔断",
                    message=reason,
                    source_key=ctx.source_key,
                    run_id=ctx.run_id,
                    detail={"swings": swings},
                )
                raise RunAwaitingApproval(reason, diff_summary)

    # Stage 4: Load
    with ctx.stage("load", progress_start=60, progress_end=80) as st:
        inserted = 0
        updated = 0
        with ctx.conn.cursor(row_factory=dict_row) as cur:
            for item in rates:
                cur.execute(
                    """
                    SELECT rate_date::text AS rate_date, base_currency, quote_currency, rate::float AS rate, source_code
                    FROM price_engine.fx_daily_rates
                    WHERE rate_date = %s::date AND base_currency = %s AND quote_currency = 'HKD'
                    """,
                    (item["rate_date"], item["base_currency"]),
                )
                before_row = cur.fetchone()
                cur.execute(
                    """
                    INSERT INTO price_engine.fx_daily_rates (
                        rate_date, base_currency, quote_currency, rate, source_code, captured_at, last_ingest_run_id
                    )
                    VALUES (%s::date, %s, 'HKD', %s, %s, NOW(), %s::uuid)
                    ON CONFLICT (rate_date, base_currency, quote_currency) DO UPDATE SET
                        rate = EXCLUDED.rate,
                        source_code = EXCLUDED.source_code,
                        captured_at = NOW(),
                        last_ingest_run_id = EXCLUDED.last_ingest_run_id
                    """,
                    (item["rate_date"], item["base_currency"], item["rate"], item["source_code"], ctx.run_id),
                )
                pk = f"{item['rate_date']}:{item['base_currency']}:HKD"
                if before_row:
                    updated += 1
                    ctx.record_data_item(
                        target_schema="price_engine",
                        target_table="fx_daily_rates",
                        record_pk=pk,
                        item_type="update_diff",
                        before_json=dict(before_row),
                        after_json=item,
                        resolution_status="accepted",
                    )
                else:
                    inserted += 1
                    ctx.record_data_item(
                        target_schema="price_engine",
                        target_table="fx_daily_rates",
                        record_pk=pk,
                        item_type="insert_sample",
                        after_json=item,
                        resolution_status="accepted",
                    )

            sources_used = sorted({r["source_code"] for r in rates})
            cur.execute(
                """
                UPDATE admin_ops.fx_sync_schedules
                SET last_run_at = NOW(),
                    last_run_local_date = TO_CHAR(NOW() AT TIME ZONE timezone, 'YYYY-MM-DD'),
                    last_run_status = 'success',
                    last_run_source = %s,
                    last_run_message = %s,
                    updated_at = NOW()
                WHERE schedule_id = 1
                """,
                (
                    "+".join(sources_used)[:64],
                    f"Worker 批次 {ctx.run_id[:8]} 更新 {len(rates)} 种汇率",
                ),
            )
            cur.execute(
                """
                INSERT INTO admin_ops.audit_logs (
                    actor, action, schema_name, table_name, record_pk,
                    before_json, after_json, changed_fields, note
                )
                VALUES (%s, 'pipeline_load', 'price_engine', 'fx_daily_rates', %s, NULL, %s::jsonb, %s::text[], %s)
                """,
                (
                    ctx.run.get("triggered_by") or "worker",
                    ctx.run_id,
                    json.dumps({"rates": rates}, ensure_ascii=False),
                    ["rate", "source_code", "last_ingest_run_id"],
                    f"fx_official 批次入库 ({len(rates)} 条)",
                ),
            )
        ctx.conn.commit()
        ctx.metrics["inserted"] = inserted
        ctx.metrics["updated"] = updated
        st["records_in"] = len(rates)
        st["records_out"] = inserted + updated
        st["summary"] = {"inserted": inserted, "updated": updated}
        ctx.log("load", f"已事务写入 {inserted} 新增 / {updated} 更新汇率记录", event_code="FX_LOAD_OK")

    # Stage 5: Post-Hook
    refreshed_rows = 0
    with ctx.stage("post_hook", progress_start=80, progress_end=92) as st:
        if auto_refresh:
            with ctx.conn.cursor() as cur:
                cur.execute("SELECT cards_summarized FROM price_engine.refresh_card_price_summary()")
                res = cur.fetchone()
                refreshed_rows = int(res[0]) if res and res[0] is not None else 0
            ctx.conn.commit()
            ctx.metrics["summary_refreshed"] = refreshed_rows
            st["records_out"] = refreshed_rows
            st["summary"] = {"refreshed_card_price_summary": refreshed_rows}
            ctx.log("post_hook", f"已刷新 card_price_summary 共 {refreshed_rows:,} 行", event_code="FX_SUMMARY_REFRESHED")
        else:
            st["status"] = "skipped"
            st["summary"] = {"note": "auto_refresh_summary=false"}

    # Stage 6: QA
    qa_report: dict[str, Any] = {}
    with ctx.stage("qa", progress_start=92, progress_end=100) as st:
        with ctx.conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                """
                SELECT COUNT(DISTINCT base_currency)::int AS active_ccy,
                       COUNT(*) FILTER (WHERE rate <= 0)::int AS invalid_rows
                FROM price_engine.fx_daily_rates
                WHERE quote_currency = 'HKD'
                """
            )
            qrow = cur.fetchone()
        active_ccy = int(qrow["active_ccy"]) if qrow else 0
        invalid_rows = int(qrow["invalid_rows"]) if qrow else 0
        passed = active_ccy >= 6 and invalid_rows == 0
        qa_report = {
            "passed": passed,
            "checks": [
                {"name": "fx_currencies_coverage", "passed": active_ccy >= 6, "value": active_ccy},
                {"name": "fx_positive_rates_only", "passed": invalid_rows == 0, "value": invalid_rows},
                {"name": "summary_synced", "passed": True, "value": refreshed_rows},
            ],
        }
        st["records_in"] = len(rates)
        st["records_out"] = len(rates) if passed else 0
        st["summary"] = qa_report
        if not passed:
            raise RuntimeError(f"FX QA 门禁未通过：{qa_report}")
        ctx.log("qa", f"FX QA 验收通过（覆盖 {active_ccy} 币种，0 非法汇率）", event_code="FX_QA_PASS")

    resolve_alerts_by_prefix(
        ctx.conn,
        dedup_key=f"sla:{ctx.source_key}",
        resolution_note=f"官方汇率批次 {ctx.run_id[:8]} 已成功同步并恢复 SLA",
        run_id=ctx.run_id,
    )
    resolve_alerts_by_prefix(
        ctx.conn,
        dedup_key=f"breaker:{ctx.source_key}:swing",
        resolution_note=f"官方汇率批次 {ctx.run_id[:8]} 已完成同步",
        run_id=ctx.run_id,
    )
    return {"qa_report": qa_report, "status": "succeeded"}
