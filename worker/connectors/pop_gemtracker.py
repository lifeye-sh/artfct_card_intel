from __future__ import annotations

import json
import re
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
from .pop_direct import validate_pop_record

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"


def _http_get_html(url: str, timeout_sec: int = 18) -> tuple[int, str, str]:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": UA,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            return int(resp.getcode() or 200), resp.read().decode("utf-8", errors="replace"), ""
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read(512).decode("utf-8", errors="ignore")
        except Exception:
            pass
        return int(exc.code), "", body or str(exc.reason)
    except Exception as exc:
        return 0, "", str(exc)


def _decode_rsc_stream(html: str) -> str:
    """Concatenate and JSON-unescape Next.js App Router self.__next_f.push([1, ...]) chunks."""
    chunks = re.findall(r'self\.__next_f\.push\(\[1,"(.*?)"\]\)', html, re.S)
    parts: list[str] = []
    for ch in chunks:
        try:
            parts.append(json.loads('"' + ch + '"'))
        except Exception:
            parts.append(ch)
    return "".join(parts)


def _derive_set_pop_url(pop_url: str, external_set_id: str | None, company: str) -> str | None:
    """Convert a card-level gemtracker URL into its set-level population report URL to reuse 1 request per set."""
    if not pop_url or not external_set_id or "gemtracker.co" not in pop_url:
        return None
    slug = company.lower()
    if f"/card/{slug}/population-report" in pop_url:
        return pop_url
    idx = pop_url.find("/item/card/")
    if idx == -1:
        return None
    base_prefix = pop_url[:idx].rstrip("/")
    return f"{base_prefix}/{external_set_id}/card/{slug}/population-report"


def _parse_gemtracker_card_ids(external_card_id: str | None, pop_url: str) -> tuple[str | None, str | None]:
    """Return (item_id, version_item_id) from external_card_id='gemtracker:<item>:<version>' or URL."""
    raw = str(external_card_id or "").strip()
    if raw.startswith("gemtracker:"):
        parts = raw.split(":")
        if len(parts) >= 3:
            return parts[1], parts[2]
    parsed = urllib.parse.urlparse(pop_url or "")
    qs = urllib.parse.parse_qs(parsed.query)
    version_id = (qs.get("version") or [None])[0]
    m_item = re.search(r"/item/card/[^/]+/(\d+)/", parsed.path)
    item_id = m_item.group(1) if m_item else None
    return item_id, version_id


def _normalize_grade_map(raw_pop: dict[str, Any]) -> dict[str, int]:
    """Normalize GemTracker population keys (e.g. '9__nq__na' -> '9', '10B' -> '10B') to integer counts."""
    out: dict[str, int] = {}
    for k, v in raw_pop.items():
        try:
            cnt = int(v)
        except (TypeError, ValueError):
            continue
        if cnt < 0:
            continue
        base_k = str(k).split("__", 1)[0].strip().upper()
        out[base_k] = out.get(base_k, 0) + cnt
    return out


def _build_snapshot_from_grades(
    grades: dict[str, int],
    *,
    company: str,
    m: dict[str, Any],
    source_url: str,
) -> dict[str, Any]:
    """Map GemTracker grade counts to ARTFCT schema matching 03_grading_intel SQLite parity."""
    if company == "BGS":
        # Verified against PG18 BGS snapshots:
        # 10B / 10BL -> pop_grade_10_pristine; 10 -> pop_grade_10_gem; 9.5 -> pop_grade_9_5; 9 -> pop_grade_9
        p10_pristine = grades.get("10B", 0) + grades.get("10BL", 0) + grades.get("10 BLACK", 0)
        p10_gem = grades.get("10", 0) + grades.get("10.0", 0) + grades.get("10P", 0)
        p9_5 = grades.get("9.5", 0)
        p9 = grades.get("9", 0) + grades.get("9.0", 0)
        top_keys = {"10B", "10BL", "10 BLACK", "10", "10.0", "10P", "9.5", "9", "9.0"}
        below = sum(cnt for k, cnt in grades.items() if k not in top_keys)
        total = p10_pristine + p10_gem + p9_5 + p9 + below
        return {
            "canonical_id": m["canonical_id"],
            "variant_id": m.get("variant_id"),
            "grading_company": "BGS",
            "pop_availability_status": "available",
            "total_graded": total,
            "pop_grade_10_pristine": p10_pristine,
            "pop_grade_10_gem": p10_gem,
            "pop_grade_9_5": p9_5,
            "pop_grade_9": p9,
            "pop_grade_8_and_below": below,
            "grades_json": grades,
            "external_spec_id": str(m.get("external_card_id") or "") or None,
            "source_url": source_url,
        }

    # PSA parity: 10_pristine=0, 10_gem=10, 9_5=0, 9=9, remaining=8_and_below
    p10_pristine = 0
    p10_gem = grades.get("10", 0) + grades.get("10.0", 0)
    p9_5 = 0
    p9 = grades.get("9", 0) + grades.get("9.0", 0)
    top_keys = {"10", "10.0", "9", "9.0"}
    below = sum(cnt for k, cnt in grades.items() if k not in top_keys)
    total = p10_gem + p9 + below
    return {
        "canonical_id": m["canonical_id"],
        "variant_id": m.get("variant_id"),
        "grading_company": "PSA",
        "pop_availability_status": "available",
        "total_graded": total,
        "pop_grade_10_pristine": p10_pristine,
        "pop_grade_10_gem": p10_gem,
        "pop_grade_9_5": p9_5,
        "pop_grade_9": p9,
        "pop_grade_8_and_below": below,
        "grades_json": grades,
        "external_spec_id": str(m.get("external_card_id") or "") or None,
        "source_url": source_url,
    }


def _extract_set_rows(rsc_text: str) -> dict[str, dict[str, int]]:
    """Parse set-level GemTracker RSC payload into {version_item_id: grade_map} and {'item:'+item_id: grade_map}."""
    idx_map: dict[str, dict[str, int]] = {}
    marker = '"rows":['
    pos = rsc_text.find(marker)
    if pos == -1:
        return idx_map
    decoder = json.JSONDecoder()
    try:
        rows, _ = decoder.raw_decode(rsc_text, pos + len('"rows":'))
    except Exception:
        return idx_map
    if not isinstance(rows, list):
        return idx_map
    for row in rows:
        if not isinstance(row, dict):
            continue
        vid = str(row.get("version_item_id") or "").strip()
        iid = str(row.get("item_id") or "").strip()
        # Prefer base clean slice (qualifier=false, auto=false, special=false) when present
        pop_obj: dict[str, Any] | None = None
        slices = row.get("slices")
        if isinstance(slices, list):
            for sl in slices:
                if not isinstance(sl, dict):
                    continue
                dims = sl.get("dims") or {}
                if (
                    isinstance(dims, dict)
                    and not dims.get("qualifier")
                    and not dims.get("auto")
                    and not dims.get("special")
                    and isinstance(sl.get("populations"), dict)
                ):
                    pop_obj = sl["populations"]
                    break
        if pop_obj is None and isinstance(row.get("populations"), dict):
            pop_obj = row["populations"]
        if not pop_obj:
            continue
        norm = _normalize_grade_map(pop_obj)
        if vid:
            idx_map[f"v:{vid}"] = norm
        if iid and f"i:{iid}" not in idx_map:
            idx_map[f"i:{iid}"] = norm
    return idx_map


def _extract_card_page_grades(rsc_text: str, company: str) -> dict[str, int] | None:
    """Fallback parser for card-level universal-population-report?version=... RSC populationsByCode."""
    # BGS blocks contain '9.5' and '10B'; PSA blocks contain 'AUTH' and lack '9.5'/'10B'
    decoder = json.JSONDecoder()
    candidates: list[dict[str, int]] = []
    for m in re.finditer(r'"populationsByCode"\s*:\s*\{', rsc_text):
        brace_pos = rsc_text.find("{", m.start())
        try:
            obj, _ = decoder.raw_decode(rsc_text, brace_pos)
        except Exception:
            continue
        if not isinstance(obj, dict):
            continue
        keys_upper = {str(k).upper() for k in obj.keys()}
        is_bgs = "10B" in keys_upper or "9.5" in keys_upper
        if company == "BGS" and is_bgs:
            candidates.append(_normalize_grade_map(obj))
        elif company == "PSA" and (not is_bgs) and "10" in keys_upper:
            candidates.append(_normalize_grade_map(obj))
    if not candidates:
        return None
    # Prefer the block with highest total count (matches primary regular version)
    candidates.sort(key=lambda g: sum(g.values()), reverse=True)
    return candidates[0]


def _fetch_gemtracker_mapping(
    m: dict[str, Any],
    timeout_sec: int,
    cache: dict[str, Any],
) -> tuple[int, dict[str, Any] | None, str, bool]:
    """Fetch a PSA/BGS mapping via set-level GemTracker cache first, falling back to card page."""
    company = str(m["grading_company"]).upper()
    pop_url = str(m.get("pop_url") or "").strip()
    ext_set_id = str(m.get("external_set_id") or "").strip() or None
    item_id, version_id = _parse_gemtracker_card_ids(m.get("external_card_id"), pop_url)
    set_url = _derive_set_pop_url(pop_url, ext_set_id, company)
    made_http = False

    if set_url:
        ckey = f"gt_set:{company}:{set_url}"
        if ckey in cache:
            st_code, rows_map, err = cache[ckey]
        else:
            st_code, html, err = _http_get_html(set_url, timeout_sec=timeout_sec)
            made_http = True
            if st_code == 200:
                rows_map = _extract_set_rows(_decode_rsc_stream(html))
                cache[ckey] = (200, rows_map, "")
            else:
                rows_map = {}
                if st_code in (403, 429):
                    return st_code, None, err, True
                cache[ckey] = (st_code, {}, err)

        if st_code == 200 and rows_map:
            grades = None
            if version_id and f"v:{version_id}" in rows_map:
                grades = rows_map[f"v:{version_id}"]
            elif item_id and f"i:{item_id}" in rows_map:
                grades = rows_map[f"i:{item_id}"]
            if grades is not None:
                return (
                    200,
                    _build_snapshot_from_grades(grades, company=company, m=m, source_url=set_url),
                    "",
                    made_http,
                )

    # Fallback: card-level universal-population-report page
    if not pop_url:
        return 404, None, "missing gemtracker pop_url", made_http
    st_code, html, err = _http_get_html(pop_url, timeout_sec=timeout_sec)
    made_http = True
    if st_code != 200:
        return st_code, None, err, True
    grades = _extract_card_page_grades(_decode_rsc_stream(html), company)
    if grades is None:
        return 404, None, f"GemTracker {company} populationsByCode not found in page", True
    return (
        200,
        _build_snapshot_from_grades(grades, company=company, m=m, source_url=set_url or pop_url),
        "",
        True,
    )


def _open_gt_circuit(ctx: RunContext, reason: str, detail: dict[str, Any]) -> None:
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
        title="GemTracker Path A 触发 403/429 合规熔断",
        message=reason,
        source_key=ctx.source_key,
        run_id=ctx.run_id,
        detail=detail,
    )


def run_pop_gemtracker_path_a(ctx: RunContext) -> dict[str, Any]:
    src_cfg = ctx.source.get("source_config_json") or {}
    breaker_cfg = ctx.source.get("breaker_config_json") or {}
    params = ctx.run.get("params_json") or {}

    companies = [
        str(c).upper()
        for c in (params.get("companies") or src_cfg.get("companies") or ["PSA", "BGS"])
        if str(c).upper() in ("PSA", "BGS")
    ] or ["PSA", "BGS"]
    batch_limit = int(params.get("batch_limit") or src_cfg.get("batch_limit") or 120)
    skip_recent_hours = int(
        params.get("skip_recent_hours")
        if params.get("skip_recent_hours") is not None
        else src_cfg.get("skip_recent_hours", 24)
    )
    delay_ms = int(params.get("request_delay_ms") or src_cfg.get("request_delay_ms") or 1200)
    timeout_sec = int(src_cfg.get("timeout_sec") or 18)
    max_403_429 = int(breaker_cfg.get("max_http_403_429", 3))
    volume_drop_pct = float(breaker_cfg.get("volume_drop_pct", 40.0))

    already_approved = ctx.run.get("status") == "approved" or bool(ctx.run.get("approved_at"))
    stage_file = ctx.stage_dir() / "pop_gemtracker_staged.json"
    snapshot_date = str(params.get("snapshot_date") or datetime.now(timezone.utc).strftime("%Y-%m-%d"))

    raw_records: list[dict[str, Any]] = []
    valid_records: list[dict[str, Any]] = []
    affected_mapping_ids: list[int] = []
    http_block_count = 0

    if already_approved and stage_file.exists():
        saved = json.loads(stage_file.read_text(encoding="utf-8"))
        valid_records = saved.get("records") or []
        affected_mapping_ids = saved.get("mapping_ids") or []
        ctx.mark_stage_skipped("collect", "已审批续跑，复用暂存 GemTracker 快照")
        ctx.mark_stage_skipped("stage", "已审批续跑，跳过校验")
        ctx.mark_stage_skipped("diff_gate", "管理员已批准放行")
    else:
        with ctx.stage("collect", progress_start=5, progress_end=35) as st:
            inline_records = params.get("records")
            payload_file = params.get("payload_file") or ctx.run.get("artifact_path")
            if isinstance(inline_records, list):
                raw_records = list(inline_records)
                st["records_in"] = len(raw_records)
                st["records_out"] = len(raw_records)
                ctx.log("collect", f"从参数载入 {len(raw_records)} 条 GemTracker 记录", event_code="GT_INLINE_LOAD")
            elif payload_file and Path(str(payload_file)).exists():
                parsed = json.loads(Path(str(payload_file)).read_text(encoding="utf-8"))
                raw_records = parsed if isinstance(parsed, list) else (parsed.get("records") or [])
                st["records_in"] = len(raw_records)
                st["records_out"] = len(raw_records)
                ctx.log("collect", f"从产物文件载入 {len(raw_records)} 条 GemTracker 记录", event_code="GT_FILE_LOAD")
            else:
                last_mapping_id = int(ctx.checkpoint.get("last_mapping_id") or 0)
                set_code_filter = (params.get("set_code") or "").strip()
                recent_clause = (
                    f"AND (m.last_synced_at IS NULL OR m.last_synced_at < NOW() - INTERVAL '{max(0, skip_recent_hours)} hours')"
                    if skip_recent_hours > 0
                    else ""
                )
                with ctx.conn.cursor(row_factory=dict_row) as cur:
                    if set_code_filter:
                        cur.execute(
                            f"""
                            SELECT m.mapping_id, m.canonical_id, m.variant_id, m.grading_company,
                                   m.external_set_id, m.external_card_id, m.pop_url
                            FROM grading_intel.external_pop_mappings m
                            JOIN catalog.cards c ON c.canonical_id = m.canonical_id
                            JOIN catalog.sets s ON s.set_id = c.set_id
                            WHERE m.grading_company = ANY(%s)
                              AND m.mapping_status IN ('auto_verified', 'human_verified')
                              AND m.pop_url LIKE 'https://gemtracker.co%%'
                              AND LOWER(s.set_code) = LOWER(%s)
                              {recent_clause}
                            ORDER BY m.grading_company ASC, m.external_set_id ASC NULLS LAST, m.mapping_id ASC
                            LIMIT %s
                            """,
                            (companies, set_code_filter, batch_limit),
                        )
                    else:
                        cur.execute(
                            f"""
                            SELECT m.mapping_id, m.canonical_id, m.variant_id, m.grading_company,
                                   m.external_set_id, m.external_card_id, m.pop_url
                            FROM grading_intel.external_pop_mappings m
                            WHERE m.grading_company = ANY(%s)
                              AND m.mapping_status IN ('auto_verified', 'human_verified')
                              AND m.pop_url LIKE 'https://gemtracker.co%%'
                              AND m.mapping_id > %s
                              {recent_clause}
                            ORDER BY m.grading_company ASC, m.external_set_id ASC NULLS LAST, m.mapping_id ASC
                            LIMIT %s
                            """,
                            (companies, last_mapping_id, batch_limit),
                        )
                    mappings = cur.fetchall()

                st["records_in"] = len(mappings)
                ctx.log(
                    "collect",
                    f"开始 GemTracker Path A 同步（companies={companies}, {len(mappings)} 条映射，按盒复用缓存，cursor>{last_mapping_id}）",
                    event_code="GT_COLLECT_START",
                )

                set_cache: dict[str, Any] = {}
                http_calls = 0
                for idx, m in enumerate(mappings, start=1):
                    ctx.renew_lease_and_check_cancel(progress_pct=5 + int(idx / max(1, len(mappings)) * 28))
                    code, rec, err, made_http = _fetch_gemtracker_mapping(dict(m), timeout_sec, set_cache)
                    if made_http:
                        http_calls += 1
                    if code in (403, 429):
                        http_block_count += 1
                        ctx.metrics["http_403_429"] = http_block_count
                        ref = ctx.save_failed_payload(f"gt_{m['mapping_id']}_http{code}.txt", err)
                        ctx.save_checkpoint({"last_mapping_id": int(m["mapping_id"])}, persist_to_source=True)
                        if http_block_count >= max_403_429:
                            reason = f"GemTracker 连续返回 {http_block_count} 次 HTTP {code}，按合规红线熔断暂停"
                            _open_gt_circuit(ctx, reason, {"http_403_429": http_block_count, "payload_ref": ref})
                            raise RuntimeError(reason)
                        time.sleep(min(15.0, (delay_ms / 1000.0) * (2 ** http_block_count)))
                        continue

                    if code != 200 or rec is None:
                        st["records_error"] += 1
                        ref = ctx.save_failed_payload(f"gt_{m['mapping_id']}_err.txt", err or f"code={code}")
                        ctx.record_data_item(
                            target_schema="grading_intel",
                            target_table="card_population_snapshots",
                            record_pk=f"{m['canonical_id']}:{m['grading_company']}",
                            canonical_id=m["canonical_id"],
                            item_type="validation_error",
                            reason=f"GemTracker 拉取失败 HTTP {code}: {err[:160]}",
                            raw_payload_ref=ref,
                        )
                    else:
                        raw_records.append(rec)
                        affected_mapping_ids.append(int(m["mapping_id"]))
                        ctx.save_checkpoint({"last_mapping_id": int(m["mapping_id"])}, persist_to_source=False)

                    if made_http and idx < len(mappings) and delay_ms > 0:
                        time.sleep(delay_ms / 1000.0)

                if len(mappings) < batch_limit:
                    ctx.save_checkpoint({"last_mapping_id": 0}, persist_to_source=True)
                st["records_out"] = len(raw_records)
                st["summary"] = {
                    "companies": companies,
                    "mappings_checked": len(mappings),
                    "pop_fetched": len(raw_records),
                    "http_calls": http_calls,
                    "set_pages_cached": len(set_cache),
                    "http_403_429": http_block_count,
                }
            ctx.metrics["read"] = len(raw_records)

        # Stage 2: Stage & Anti-Fake-Zero Gate
        with ctx.stage("stage", progress_start=35, progress_end=52) as st:
            st["records_in"] = len(raw_records)
            anti_zero_violations = 0
            for raw in raw_records:
                rec = dict(raw)
                cid = str(rec.get("canonical_id") or "").strip()
                comp = str(rec.get("grading_company") or "").upper()
                if not cid or comp not in ("PSA", "BGS"):
                    st["records_error"] += 1
                    continue
                rec["grading_company"] = comp
                ok, reason, normalized = validate_pop_record(rec)
                if not ok:
                    anti_zero_violations += 1
                    st["records_error"] += 1
                    ctx.record_data_item(
                        target_schema="grading_intel",
                        target_table="card_population_snapshots",
                        record_pk=f"{cid}:{comp}:{snapshot_date}",
                        canonical_id=cid,
                        item_type="validation_error",
                        after_json=rec,
                        reason=reason or "防假零红线校验失败",
                    )
                    continue
                valid_records.append(normalized)

            ctx.metrics["anti_zero_blocked"] = anti_zero_violations
            st["records_out"] = len(valid_records)
            st["summary"] = {"valid_records": len(valid_records), "anti_zero_blocked": anti_zero_violations}
            if anti_zero_violations > 0:
                fire_alert(
                    ctx.conn,
                    dedup_key=f"qa:{ctx.source_key}:anti_zero",
                    severity="P0",
                    category="qa_failed",
                    title=f"GemTracker POP 触发防假零拦截（{anti_zero_violations} 条）",
                    message=f"批次 {ctx.run_id[:8]} 拦截 {anti_zero_violations} 条违规 POP 记录。",
                    source_key=ctx.source_key,
                    run_id=ctx.run_id,
                    detail={"anti_zero_blocked": anti_zero_violations},
                )

        # Stage 3: Diff & Volume Drop Gate
        with ctx.stage("diff_gate", progress_start=52, progress_end=66) as st:
            with ctx.conn.cursor(row_factory=dict_row) as cur:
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
            drop_pct = ((avg_hist - len(valid_records)) / avg_hist * 100.0) if avg_hist > 0 else 0.0
            stage_file.write_text(
                json.dumps({"records": valid_records, "mapping_ids": affected_mapping_ids}, ensure_ascii=False),
                encoding="utf-8",
            )
            diff_summary = {
                "companies": companies,
                "snapshot_date": snapshot_date,
                "valid_records": len(valid_records),
                "historical_7run_avg": round(avg_hist, 1),
                "volume_drop_pct": round(drop_pct, 1),
            }
            st["records_in"] = len(valid_records)
            st["records_out"] = len(valid_records)
            st["summary"] = diff_summary
            if avg_hist >= 10 and drop_pct > volume_drop_pct and not already_approved:
                reason = f"GemTracker POP 采集量骤降 {drop_pct:.1f}%，已转入待审批队列"
                raise RunAwaitingApproval(reason, diff_summary)

    # Stage 4: Load with data_origin='third_party_aggregator' + ingest_run_id
    inserted = 0
    updated = 0
    by_company: dict[str, int] = {}
    with ctx.stage("load", progress_start=66, progress_end=86) as st:
        with ctx.conn.cursor(row_factory=dict_row) as cur:
            for rec in valid_records:
                comp = rec["grading_company"]
                cur.execute(
                    """
                    SELECT snapshot_id, total_graded, pop_grade_10_pristine, pop_grade_10_gem,
                           pop_grade_9_5, pop_grade_9, pop_grade_8_and_below, gem_rate::float AS gem_rate
                    FROM grading_intel.card_population_snapshots
                    WHERE canonical_id = %s
                      AND COALESCE(variant_id, '') = COALESCE(%s, '')
                      AND grading_company = %s
                      AND snapshot_date = %s::date
                    """,
                    (rec["canonical_id"], rec.get("variant_id"), comp, snapshot_date),
                )
                before_row = cur.fetchone()
                cur.execute(
                    """
                    INSERT INTO grading_intel.card_population_snapshots (
                        canonical_id, variant_id, grading_company, pop_availability_status,
                        total_graded, pop_grade_10_pristine, pop_grade_10_gem,
                        pop_grade_9_5, pop_grade_9, pop_grade_8_and_below,
                        gem_rate, grades_json, snapshot_date, data_origin,
                        external_spec_id, source_url, raw_snapshot_ref, fetched_at, ingest_run_id
                    )
                    VALUES (
                        %s, %s, %s, %s,
                        %s, %s, %s,
                        %s, %s, %s,
                        %s, %s::jsonb, %s::date, 'third_party_aggregator',
                        %s, %s, %s, NOW(), %s::uuid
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
                        grades_json = COALESCE(EXCLUDED.grades_json, grading_intel.card_population_snapshots.grades_json),
                        data_origin = 'third_party_aggregator',
                        external_spec_id = COALESCE(EXCLUDED.external_spec_id, grading_intel.card_population_snapshots.external_spec_id),
                        source_url = COALESCE(EXCLUDED.source_url, grading_intel.card_population_snapshots.source_url),
                        raw_snapshot_ref = EXCLUDED.raw_snapshot_ref,
                        fetched_at = NOW(),
                        ingest_run_id = EXCLUDED.ingest_run_id
                    """,
                    (
                        rec["canonical_id"],
                        rec.get("variant_id"),
                        comp,
                        rec["pop_availability_status"],
                        rec.get("total_graded"),
                        rec.get("pop_grade_10_pristine"),
                        rec.get("pop_grade_10_gem"),
                        rec.get("pop_grade_9_5"),
                        rec.get("pop_grade_9"),
                        rec.get("pop_grade_8_and_below"),
                        rec.get("gem_rate"),
                        json.dumps(rec["grades_json"], ensure_ascii=False) if rec.get("grades_json") is not None else None,
                        snapshot_date,
                        rec.get("external_spec_id"),
                        rec.get("source_url"),
                        f"run:{ctx.run_id}",
                        ctx.run_id,
                    ),
                )
                by_company[comp] = by_company.get(comp, 0) + 1
                pk = f"{rec['canonical_id']}:{comp}:{snapshot_date}"
                if before_row:
                    updated += 1
                    if updated <= 20:
                        ctx.record_data_item(
                            target_schema="grading_intel",
                            target_table="card_population_snapshots",
                            record_pk=pk,
                            canonical_id=rec["canonical_id"],
                            item_type="update_diff",
                            before_json=dict(before_row),
                            after_json=rec,
                            resolution_status="accepted",
                        )
                else:
                    inserted += 1
                    if inserted <= 20:
                        ctx.record_data_item(
                            target_schema="grading_intel",
                            target_table="card_population_snapshots",
                            record_pk=pk,
                            canonical_id=rec["canonical_id"],
                            item_type="insert_sample",
                            after_json=rec,
                            resolution_status="accepted",
                        )

            if affected_mapping_ids:
                cur.execute(
                    """
                    UPDATE grading_intel.external_pop_mappings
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
                VALUES (%s, 'pipeline_load', 'grading_intel', 'card_population_snapshots', %s, NULL, %s::jsonb, %s::text[], %s)
                """,
                (
                    ctx.run.get("triggered_by") or "worker",
                    ctx.run_id,
                    json.dumps({"by_company": by_company, "inserted": inserted, "updated": updated}),
                    ["card_population_snapshots", "ingest_run_id"],
                    f"GemTracker Path A POP 入库（+{inserted} / ~{updated}，分布 {by_company}）",
                ),
            )
        ctx.conn.commit()
        ctx.metrics["inserted"] = inserted
        ctx.metrics["updated"] = updated
        ctx.metrics["by_company"] = by_company
        st["records_in"] = len(valid_records)
        st["records_out"] = inserted + updated
        st["summary"] = {"inserted": inserted, "updated": updated, "by_company": by_company}
        ctx.log("load", f"GemTracker Path A POP 入库完成（+{inserted} / ~{updated}）", event_code="GT_LOAD_OK")

    # Stage 5: Post-Hook
    with ctx.stage("post_hook", progress_start=86, progress_end=93) as st:
        with ctx.conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                """
                SELECT grading_company, COUNT(DISTINCT canonical_id)::int AS cnt
                FROM grading_intel.card_population_snapshots
                WHERE grading_company IN ('PSA', 'BGS')
                  AND pop_availability_status = 'available'
                GROUP BY grading_company
                """
            )
            cov = {r["grading_company"]: int(r["cnt"]) for r in cur.fetchall()}
        st["records_out"] = sum(cov.values())
        st["summary"] = {"coverage_by_company": cov}

    # Stage 6: QA
    with ctx.stage("qa", progress_start=93, progress_end=100) as st:
        with ctx.conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                """
                SELECT
                    COUNT(*)::int AS run_rows,
                    COUNT(*) FILTER (
                        WHERE pop_availability_status <> 'available'
                          AND (total_graded IS NOT NULL OR gem_rate IS NOT NULL)
                    )::int AS fake_zero_rows,
                    COUNT(*) FILTER (
                        WHERE total_graded IS NOT NULL
                          AND (COALESCE(pop_grade_10_pristine, 0) + COALESCE(pop_grade_10_gem, 0) > total_graded)
                    )::int AS topology_bad_rows
                FROM grading_intel.card_population_snapshots
                WHERE ingest_run_id = %s::uuid
                """,
                (ctx.run_id,),
            )
            q = cur.fetchone()
        run_rows = int(q["run_rows"]) if q else 0
        fake_zero = int(q["fake_zero_rows"]) if q else 0
        topo_bad = int(q["topology_bad_rows"]) if q else 0
        passed = fake_zero == 0 and topo_bad == 0
        qa_report = {
            "passed": passed,
            "checks": [
                {"name": "lineage_rows_written", "passed": True, "value": run_rows},
                {"name": "anti_fake_zero_clean", "passed": fake_zero == 0, "value": fake_zero},
                {"name": "top_grades_le_total", "passed": topo_bad == 0, "value": topo_bad},
            ],
        }
        st["records_in"] = run_rows
        st["records_out"] = run_rows if passed else 0
        st["summary"] = qa_report
        if not passed:
            raise RuntimeError(f"GemTracker Path A QA 门禁失败：{qa_report}")

    resolve_alerts_by_prefix(
        ctx.conn,
        dedup_key=f"sla:{ctx.source_key}",
        resolution_note=f"GemTracker Path A 批次 {ctx.run_id[:8]} 已成功同步",
        run_id=ctx.run_id,
    )
    resolve_alerts_by_prefix(
        ctx.conn,
        dedup_key=f"http_403_429:{ctx.source_key}",
        resolution_note=f"GemTracker Path A 批次 {ctx.run_id[:8]} 已恢复正常采集",
        run_id=ctx.run_id,
    )
    return {"qa_report": qa_report, "status": "succeeded"}
