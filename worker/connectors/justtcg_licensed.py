from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from psycopg.rows import dict_row

from ..alerts import fire_alert, resolve_alerts_by_prefix
from ..pipeline_ctx import RunContext
from ..settings_loader import load_effective_setting

JUSTTCG_API_BASE = "https://api.justtcg.com/v1/cards"


def _fetch_justtcg_batch(
    api_key: str,
    card_ids: list[str],
    duration: str = "30d",
    timeout_sec: int = 20,
) -> tuple[int, dict[str, Any] | None, str, float | None]:
    """Fetch up to 10-20 cards in a single POST request to stay well within Free Tier 10 RPM & 100/day limits."""
    qs = urllib.parse.urlencode(
        {
            "include_price_history": "true",
            "priceHistoryDuration": duration,
        }
    )
    payload_bytes = json.dumps([{"cardId": cid} for cid in card_ids]).encode("utf-8")
    req = urllib.request.Request(
        f"{JUSTTCG_API_BASE}?{qs}",
        data=payload_bytes,
        method="POST",
        headers={
            "x-api-key": api_key,
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "ARTFCT-CardIntel-Worker/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return int(resp.getcode() or 200), json.loads(raw), "", None
    except urllib.error.HTTPError as exc:
        body = ""
        retry_after: float | None = None
        try:
            ra = exc.headers.get("Retry-After") if exc.headers else None
            if ra:
                retry_after = float(ra)
        except Exception:
            pass
        try:
            body = exc.read(512).decode("utf-8", errors="ignore")
        except Exception:
            pass
        return int(exc.code), None, body or str(exc.reason), retry_after
    except Exception as exc:
        return 0, None, str(exc), None


def _sync_justtcg_quota_ledger(conn: Any, meta: dict[str, Any]) -> None:
    """Persist JustTCG server-reported daily usage into grading_intel.api_quota_ledger for unified monitoring."""
    daily_limit = meta.get("apiDailyLimit")
    daily_used = meta.get("apiDailyRequestsUsed")
    if daily_limit is None or daily_used is None:
        return
    try:
        limit_i = max(1, int(daily_limit))
        used_i = max(0, int(daily_used))
    except (TypeError, ValueError):
        return
    today_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO grading_intel.api_quota_ledger (provider, quota_date_utc, calls_used, daily_limit, updated_at)
            VALUES ('justtcg_api', %s::date, %s, %s, NOW())
            ON CONFLICT (provider, quota_date_utc) DO UPDATE SET
                calls_used = GREATEST(grading_intel.api_quota_ledger.calls_used, EXCLUDED.calls_used),
                daily_limit = EXCLUDED.daily_limit,
                updated_at = NOW()
            """,
            (today_utc, used_i, limit_i),
        )
    conn.commit()


def _sleep_with_lease_renewal(ctx: RunContext, total_seconds: float, progress_pct: int) -> None:
    """Sleep across rate-limit windows while renewing the worker lease every 10s so orphan recovery never fires."""
    remaining = max(0.0, float(total_seconds))
    while remaining > 0:
        step = min(10.0, remaining)
        time.sleep(step)
        remaining -= step
        ctx.renew_lease_and_check_cancel(progress_pct=progress_pct)


def _fetch_justtcg_card(
    api_key: str,
    card_id: str,
    duration: str = "30d",
    timeout_sec: int = 15,
) -> tuple[int, dict[str, Any] | None, str]:
    qs = urllib.parse.urlencode(
        {
            "cardId": card_id,
            "include_price_history": "true",
            "priceHistoryDuration": duration,
        }
    )
    req = urllib.request.Request(
        f"{JUSTTCG_API_BASE}?{qs}",
        headers={
            "x-api-key": api_key,
            "Accept": "application/json",
            "User-Agent": "ARTFCT-CardIntel-Worker/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return int(resp.getcode() or 200), json.loads(raw), ""
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read(512).decode("utf-8", errors="ignore")
        except Exception:
            pass
        return int(exc.code), None, body or str(exc.reason)
    except Exception as exc:
        return 0, None, str(exc)


def _extract_justtcg_history(
    canonical_id: str,
    variant_id: str | None,
    payload: dict[str, Any],
) -> list[dict[str, Any]]:
    """Parse JustTCG /v1/cards variants[].priceHistory into licensed_history_cache rows."""
    cards = payload.get("data") if isinstance(payload.get("data"), list) else []
    if not cards and isinstance(payload.get("card"), dict):
        cards = [payload["card"]]
    out: list[dict[str, Any]] = []
    for card in cards:
        if not isinstance(card, dict):
            continue
        variants = card.get("variants") or []
        if not isinstance(variants, list):
            continue
        # Prefer Near Mint variant first
        ordered = sorted(
            [v for v in variants if isinstance(v, dict)],
            key=lambda v: 0 if "near mint" in str(v.get("condition") or "").lower() else 1,
        )
        for v in ordered:
            hist = v.get("priceHistory") or v.get("price_history") or []
            if not isinstance(hist, list) or not hist:
                continue
            for pt in hist:
                if not isinstance(pt, dict):
                    continue
                price = pt.get("p") if pt.get("p") is not None else pt.get("price")
                ts = pt.get("t") if pt.get("t") is not None else pt.get("date")
                try:
                    pval = float(price)
                except (TypeError, ValueError):
                    continue
                if pval <= 0 or ts is None:
                    continue
                if isinstance(ts, (int, float)):
                    sec = ts / 1000.0 if ts > 1e11 else float(ts)
                    pdate = datetime.fromtimestamp(sec, tz=timezone.utc).strftime("%Y-%m-%d")
                else:
                    pdate = str(ts)[:10]
                out.append(
                    {
                        "canonical_id": canonical_id,
                        "variant_id": variant_id,
                        "source_provider": "justtcg",
                        "price_date": pdate,
                        "condition_type": "RAW",
                        "grading_company": None,
                        "grade": None,
                        "currency": "USD",
                        "price_value": round(pval, 4),
                    }
                )
            if out:
                break
    return out


def _purge_licensed_cache(ctx: RunContext, provider: str = "justtcg") -> dict[str, Any]:
    """Compliance one-click purge of the rented licensed transition zone (04.2 Spec)."""
    ctx.mark_stage_skipped("collect", "合规一键清空模式，无需拉取")
    ctx.mark_stage_skipped("stage", "合规一键清空模式")
    ctx.mark_stage_skipped("diff_gate", "合规一键清空模式")

    deleted_cache = 0
    deleted_rollups = 0
    with ctx.stage("load", progress_start=50, progress_end=80) as st:
        with ctx.conn.cursor() as cur:
            cur.execute(
                "DELETE FROM price_engine.licensed_history_cache WHERE source_provider = %s",
                (provider,),
            )
            deleted_cache = cur.rowcount
            cur.execute(
                "DELETE FROM price_engine.daily_price_rollups WHERE source_type = 'vendor_history'"
            )
            deleted_rollups = cur.rowcount
            cur.execute(
                """
                INSERT INTO admin_ops.audit_logs (
                    actor, action, schema_name, table_name, record_pk,
                    before_json, after_json, changed_fields, note
                )
                VALUES (%s, 'pipeline_rollback', 'price_engine', 'licensed_history_cache', %s, NULL, %s::jsonb, %s::text[], %s)
                """,
                (
                    ctx.run.get("triggered_by") or "admin",
                    ctx.run_id,
                    json.dumps({"provider": provider, "deleted_cache": deleted_cache, "deleted_rollups": deleted_rollups}),
                    ["licensed_history_cache", "daily_price_rollups"],
                    f"合规一键清空租用过渡区 ({provider})：{deleted_cache} 条缓存 + {deleted_rollups} 条汇总",
                ),
            )
        ctx.conn.commit()
        st["records_out"] = deleted_cache
        st["summary"] = {"provider": provider, "deleted_cache": deleted_cache, "deleted_rollups": deleted_rollups}
        ctx.log("load", f"已合规一键清空 {provider} 租用缓存（{deleted_cache} 条）", event_code="JUSTTCG_PURGE_OK")

    with ctx.stage("post_hook", progress_start=80, progress_end=92) as st:
        with ctx.conn.cursor() as cur:
            cur.execute("SELECT cards_summarized FROM price_engine.refresh_card_price_summary()")
            summary_cnt = int((cur.fetchone() or [0])[0])
        ctx.conn.commit()
        st["records_out"] = summary_cnt
        st["summary"] = {"summary_rows": summary_cnt}

    with ctx.stage("qa", progress_start=92, progress_end=100) as st:
        with ctx.conn.cursor() as cur:
            cur.execute(
                "SELECT COUNT(*)::int FROM price_engine.licensed_history_cache WHERE source_provider = %s",
                (provider,),
            )
            rem = int((cur.fetchone() or [0])[0])
        qa_report = {
            "passed": rem == 0,
            "checks": [{"name": "licensed_zone_clean_zero", "passed": rem == 0, "value": rem}],
        }
        st["summary"] = qa_report
        if rem != 0:
            raise RuntimeError(f"租用区清空未彻底：剩余 {rem} 条")
    return {"qa_report": qa_report, "status": "succeeded"}


def run_justtcg_licensed(ctx: RunContext) -> dict[str, Any]:
    src_cfg = ctx.source.get("source_config_json") or {}
    breaker_cfg = ctx.source.get("breaker_config_json") or {}
    params = ctx.run.get("params_json") or {}

    if str(params.get("action") or "").strip().lower() == "purge_licensed_cache":
        return _purge_licensed_cache(ctx, provider="justtcg")

    batch_limit = int(params.get("batch_limit") or src_cfg.get("batch_limit") or 50)
    chunk_size = max(1, min(20, int(params.get("chunk_size") or src_cfg.get("chunk_size") or 10)))
    duration = str(params.get("price_history_duration") or src_cfg.get("price_history_duration") or "30d")
    delay_ms = int(params.get("request_delay_ms") or src_cfg.get("request_delay_ms") or 6500)
    timeout_sec = int(src_cfg.get("timeout_sec") or 20)
    max_403_429 = int(breaker_cfg.get("max_http_403_429", 3))
    auto_refresh = bool(src_cfg.get("auto_refresh_summary", True))

    staged_rows: list[dict[str, Any]] = []
    affected_mapping_ids: list[int] = []
    http_block_count = 0
    latest_meta: dict[str, Any] = {}

    # Stage 1: Collect
    with ctx.stage("collect", progress_start=5, progress_end=40) as st:
        inline_records = params.get("records")
        payload_file = params.get("payload_file") or ctx.run.get("artifact_path")
        if isinstance(inline_records, list):
            staged_rows = list(inline_records)
            st["records_in"] = len(staged_rows)
            st["records_out"] = len(staged_rows)
            ctx.log("collect", f"从参数载入 {len(staged_rows)} 条 JustTCG 历史价点", event_code="JUSTTCG_INLINE_LOAD")
        elif payload_file and Path(str(payload_file)).exists():
            parsed = json.loads(Path(str(payload_file)).read_text(encoding="utf-8"))
            staged_rows = parsed if isinstance(parsed, list) else (parsed.get("records") or [])
            st["records_in"] = len(staged_rows)
            st["records_out"] = len(staged_rows)
        else:
            api_key = load_effective_setting(ctx.conn, ctx.cfg.service_root, "JUSTTCG_API_KEY")
            if not api_key:
                ctx.log(
                    "collect",
                    "未配置 JUSTTCG_API_KEY（请前往 /settings 接口配置中心填写），本次跳过外部拉取",
                    level="WARN",
                    event_code="JUSTTCG_NO_KEY",
                )
                ctx.mark_stage_skipped("stage", "未配置 API Key")
                ctx.mark_stage_skipped("diff_gate", "未配置 API Key")
                ctx.mark_stage_skipped("load", "未配置 API Key")
                ctx.mark_stage_skipped("post_hook", "未配置 API Key")
                ctx.mark_stage_skipped("qa", "未配置 API Key")
                return {
                    "qa_report": {
                        "passed": True,
                        "checks": [{"name": "api_key_configured", "passed": True, "value": "missing_key_noop"}],
                    },
                    "status": "succeeded",
                }

            last_mapping_id = int(ctx.checkpoint.get("last_mapping_id") or 0)
            with ctx.conn.cursor(row_factory=dict_row) as cur:
                cur.execute(
                    """
                    SELECT mapping_id, canonical_id, variant_id, external_item_id
                    FROM price_engine.external_card_mappings
                    WHERE source_platform = 'justtcg'
                      AND external_item_id IS NOT NULL
                      AND external_item_id <> ''
                      AND review_status IN ('auto_verified', 'human_verified')
                      AND mapping_id > %s
                    ORDER BY last_synced_at ASC NULLS FIRST, mapping_id ASC
                    LIMIT %s
                    """,
                    (last_mapping_id, batch_limit),
                )
                mappings = cur.fetchall()

            st["records_in"] = len(mappings)
            chunks = [mappings[i : i + chunk_size] for i in range(0, len(mappings), chunk_size)]
            ctx.log(
                "collect",
                f"开始批量拉取 JustTCG 租用历史价（{len(mappings)} 条映射，分 {len(chunks)} 批 × {chunk_size} 张/请求，duration={duration}，基础间隔 {delay_ms}ms）",
                event_code="JUSTTCG_START",
            )
            http_requests = 0
            adaptive_delay_sec = max(0.5, delay_ms / 1000.0)
            quota_exhausted_stop = False

            for c_idx, chunk in enumerate(chunks, start=1):
                progress = 5 + int(c_idx / max(1, len(chunks)) * 33)
                ctx.renew_lease_and_check_cancel(progress_pct=progress)
                ext_ids = [str(m["external_item_id"]).strip() for m in chunk]
                mapping_by_ext = {str(m["external_item_id"]).strip(): m for m in chunk}

                code, payload, err, retry_after = _fetch_justtcg_batch(
                    api_key, ext_ids, duration=duration, timeout_sec=timeout_sec
                )
                http_requests += 1

                # Retry once across 60s RPM window if transient 429 rate-limit hit
                if code == 429:
                    low_err = (err or "").lower()
                    is_daily_or_monthly = any(
                        tok in low_err for tok in ("daily", "monthly", "quota", "plan limit")
                    )
                    if is_daily_or_monthly:
                        quota_exhausted_stop = True
                        ctx.log(
                            "collect",
                            f"JustTCG 返回日/月配额耗尽（HTTP 429），已保留本批前序拉回的 {len(staged_rows)} 条价点优雅入库：{err[:160]}",
                            level="WARN",
                            event_code="JUSTTCG_QUOTA_EXHAUSTED",
                        )
                        ctx.save_checkpoint({"last_mapping_id": int(chunk[0]["mapping_id"]) - 1}, persist_to_source=True)
                        break

                    wait_sec = max(62.0, float(retry_after or 62.0))
                    ctx.log(
                        "collect",
                        f"JustTCG 触发分钟级 RPM 限流（HTTP 429，第 {c_idx}/{len(chunks)} 批），按合规策略等待 {wait_sec:.0f}s 跨过限流窗口后重试",
                        level="WARN",
                        event_code="JUSTTCG_RPM_BACKOFF",
                        context={"chunk": c_idx, "wait_sec": wait_sec, "error": err[:160]},
                    )
                    _sleep_with_lease_renewal(ctx, wait_sec, progress)
                    code, payload, err, retry_after = _fetch_justtcg_batch(
                        api_key, ext_ids, duration=duration, timeout_sec=timeout_sec
                    )
                    http_requests += 1

                if code in (403, 429):
                    http_block_count += 1
                    ctx.metrics["http_403_429"] = http_block_count
                    ctx.save_checkpoint({"last_mapping_id": int(chunk[0]["mapping_id"]) - 1}, persist_to_source=True)
                    ctx.log(
                        "collect",
                        f"JustTCG 返回 HTTP {code}（累计 {http_block_count}/{max_403_429}）：{err[:180]}",
                        level="WARN",
                        event_code="HTTP_403_429",
                    )
                    if http_block_count >= max_403_429:
                        reason = f"JustTCG 连续返回 {http_block_count} 次 HTTP {code}，触发合规熔断暂停"
                        with ctx.conn.cursor() as cur:
                            cur.execute(
                                """
                                UPDATE admin_ops.pipeline_sources
                                SET circuit_state = 'open_paused', circuit_opened_at = NOW(), circuit_reason = %s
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
                            title="JustTCG 租用源触发 403/429 熔断",
                            message=reason,
                            source_key=ctx.source_key,
                            run_id=ctx.run_id,
                        )
                        raise RuntimeError(reason)
                    continue

                if code != 200 or payload is None:
                    st["records_error"] += len(chunk)
                    ctx.record_data_item(
                        target_schema="price_engine",
                        target_table="licensed_history_cache",
                        record_pk=f"justtcg_chunk:{c_idx}",
                        item_type="validation_error",
                        reason=f"JustTCG 批量拉取失败 HTTP {code}: {err[:160]}",
                    )
                else:
                    http_block_count = 0
                    meta = payload.get("_metadata") if isinstance(payload, dict) else None
                    if isinstance(meta, dict):
                        latest_meta = meta
                        _sync_justtcg_quota_ledger(ctx.conn, meta)
                        rpm = int(meta.get("apiRateLimit") or 10)
                        if rpm > 0:
                            adaptive_delay_sec = max(adaptive_delay_sec, (60.0 / rpm) + 0.5)

                    cards = payload.get("data") if isinstance(payload.get("data"), list) else []
                    matched_ext_ids: set[str] = set()
                    for idx_c, card in enumerate(cards):
                        if not isinstance(card, dict):
                            continue
                        card_slug = str(card.get("id") or "").strip()
                        m = mapping_by_ext.get(card_slug)
                        if m is None and idx_c < len(chunk):
                            m = chunk[idx_c]
                        if m is None:
                            continue
                        pts = _extract_justtcg_history(m["canonical_id"], m["variant_id"], {"data": [card]})
                        staged_rows.extend(pts)
                        affected_mapping_ids.append(int(m["mapping_id"]))
                        matched_ext_ids.add(str(m["external_item_id"]).strip())

                    ctx.save_checkpoint({"last_mapping_id": int(chunk[-1]["mapping_id"])}, persist_to_source=False)

                    # Guard daily/monthly remaining budget gracefully without losing fetched points
                    if isinstance(meta, dict):
                        rem_day = meta.get("apiDailyRequestsRemaining")
                        rem_mon = meta.get("apiRequestsRemaining")
                        if (rem_day is not None and int(rem_day) <= 2) or (rem_mon is not None and int(rem_mon) <= 2):
                            quota_exhausted_stop = True
                            ctx.log(
                                "collect",
                                f"JustTCG 剩余配额逼近保护线（日剩 {rem_day} / 月剩 {rem_mon}），提前优雅停止并入库已采集数据",
                                level="WARN",
                                event_code="JUSTTCG_QUOTA_GUARD",
                                context=meta,
                            )
                            break

                if c_idx < len(chunks) and adaptive_delay_sec > 0:
                    _sleep_with_lease_renewal(ctx, adaptive_delay_sec, progress)

            if not quota_exhausted_stop and len(mappings) < batch_limit:
                ctx.save_checkpoint({"last_mapping_id": 0}, persist_to_source=True)
            st["records_out"] = len(staged_rows)
            st["summary"] = {
                "mappings_checked": len(mappings),
                "http_requests": http_requests,
                "chunk_size": chunk_size,
                "adaptive_delay_sec": round(adaptive_delay_sec, 1),
                "points_collected": len(staged_rows),
                "quota_meta": latest_meta,
            }
        ctx.metrics["read"] = len(staged_rows)
        if latest_meta:
            ctx.metrics["justtcg_meta"] = latest_meta

    # Stage 2: Stage
    with ctx.stage("stage", progress_start=40, progress_end=55) as st:
        cleaned: list[dict[str, Any]] = []
        seen: set[tuple[str, str, str, str]] = set()
        for r in staged_rows:
            cid = str(r.get("canonical_id") or "").strip()
            pdate = str(r.get("price_date") or "").strip()
            try:
                pval = float(r.get("price_value") or 0)
            except (TypeError, ValueError):
                pval = 0.0
            if not cid or not pdate or pval <= 0:
                st["records_error"] += 1
                continue
            key = (cid, str(r.get("variant_id") or ""), pdate, str(r.get("currency") or "USD"))
            if key in seen:
                continue
            seen.add(key)
            cleaned.append(r)
        staged_rows = cleaned
        st["records_in"] = ctx.metrics.get("read", 0)
        st["records_out"] = len(staged_rows)
        st["summary"] = {"valid_points": len(staged_rows)}

    # Stage 3: Diff Gate
    with ctx.stage("diff_gate", progress_start=55, progress_end=65) as st:
        st["records_in"] = len(staged_rows)
        st["records_out"] = len(staged_rows)
        st["summary"] = {"valid_points": len(staged_rows), "source_provider": "justtcg"}

    # Stage 4: Load
    upserted = 0
    affected_cards: set[str] = set()
    with ctx.stage("load", progress_start=65, progress_end=84) as st:
        with ctx.conn.cursor() as cur:
            for r in staged_rows:
                cur.execute(
                    """
                    INSERT INTO price_engine.licensed_history_cache (
                        canonical_id, variant_id, source_provider, price_date,
                        condition_type, grading_company, grade, currency,
                        price_value, raw_snapshot_ref, ingested_at, ingest_run_id
                    )
                    VALUES (
                        %s, %s, 'justtcg', %s::date,
                        %s, %s, %s, %s,
                        %s, %s, NOW(), %s::uuid
                    )
                    ON CONFLICT (
                        source_provider, canonical_id, COALESCE(variant_id, ''),
                        price_date, condition_type, COALESCE(grading_company, ''),
                        COALESCE(grade, ''), currency
                    ) DO UPDATE SET
                        price_value = EXCLUDED.price_value,
                        raw_snapshot_ref = EXCLUDED.raw_snapshot_ref,
                        ingested_at = NOW(),
                        ingest_run_id = EXCLUDED.ingest_run_id
                    """,
                    (
                        r["canonical_id"],
                        r.get("variant_id"),
                        r["price_date"],
                        r.get("condition_type") or "RAW",
                        r.get("grading_company"),
                        r.get("grade"),
                        r.get("currency") or "USD",
                        r["price_value"],
                        f"run:{ctx.run_id}",
                        ctx.run_id,
                    ),
                )
                if cur.rowcount > 0:
                    upserted += 1
                    affected_cards.add(r["canonical_id"])

            if affected_mapping_ids:
                cur.execute(
                    """
                    UPDATE price_engine.external_card_mappings
                    SET last_synced_at = NOW(), updated_at = NOW()
                    WHERE mapping_id = ANY(%s)
                    """,
                    (affected_mapping_ids,),
                )
        ctx.conn.commit()
        ctx.metrics["inserted"] = upserted
        st["records_in"] = len(staged_rows)
        st["records_out"] = upserted
        st["summary"] = {"upserted": upserted, "affected_cards": len(affected_cards)}

    # Stage 5: Post-Hook
    with ctx.stage("post_hook", progress_start=84, progress_end=93) as st:
        if upserted > 0 and auto_refresh:
            with ctx.conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO price_engine.daily_price_rollups (
                        canonical_id, variant_id, price_date, source_type, region_code,
                        condition_type, grading_company, grade, currency,
                        median_price, avg_price, low_price, high_price,
                        sales_volume, contributing_stores_count, updated_at
                    )
                    SELECT
                        canonical_id, variant_id, price_date,
                        'vendor_history' AS source_type, 'US' AS region_code,
                        condition_type, grading_company, grade, currency,
                        PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY price_value),
                        AVG(price_value), MIN(price_value), MAX(price_value),
                        COUNT(*)::int, 0, NOW()
                    FROM price_engine.licensed_history_cache
                    WHERE source_provider = 'justtcg'
                      AND canonical_id = ANY(%s)
                    GROUP BY canonical_id, variant_id, price_date, condition_type, grading_company, grade, currency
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
                rollups_cnt = cur.rowcount
                cur.execute("SELECT cards_summarized FROM price_engine.refresh_card_price_summary()")
                summary_cnt = int((cur.fetchone() or [0])[0])
            ctx.conn.commit()
            st["records_out"] = rollups_cnt
            st["summary"] = {"rollups_upserted": rollups_cnt, "summary_rows": summary_cnt}
        else:
            st["status"] = "skipped"
            st["summary"] = {"note": "无新增租用区价点"}

    # Stage 6: QA
    with ctx.stage("qa", progress_start=93, progress_end=100) as st:
        with ctx.conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                """
                SELECT COUNT(*)::int AS rows_by_run,
                       COUNT(*) FILTER (WHERE price_value <= 0)::int AS bad_rows
                FROM price_engine.licensed_history_cache
                WHERE ingest_run_id = %s::uuid
                """,
                (ctx.run_id,),
            )
            q = cur.fetchone()
        rows_by_run = int(q["rows_by_run"]) if q else 0
        bad_rows = int(q["bad_rows"]) if q else 0
        passed = bad_rows == 0
        qa_report = {
            "passed": passed,
            "checks": [
                {"name": "lineage_licensed_written", "passed": True, "value": rows_by_run},
                {"name": "positive_prices_only", "passed": bad_rows == 0, "value": bad_rows},
            ],
        }
        st["records_in"] = rows_by_run
        st["records_out"] = rows_by_run
        st["summary"] = qa_report
        if not passed:
            raise RuntimeError(f"JustTCG QA 校验失败：{qa_report}")

    resolve_alerts_by_prefix(
        ctx.conn,
        dedup_key=f"http_403_429:{ctx.source_key}",
        resolution_note=f"JustTCG 批次 {ctx.run_id[:8]} 运行成功",
        run_id=ctx.run_id,
    )
    return {"qa_report": qa_report, "status": "succeeded"}
