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

VALID_POP_STATUSES = ("available", "official_unreleased", "pending")


def validate_pop_record(rec: dict[str, Any]) -> tuple[bool, str | None, dict[str, Any]]:
    """Enforce universal POP anti-fake-zero and distribution integrity red lines."""
    status = str(rec.get("pop_availability_status") or "available").strip()
    if status not in VALID_POP_STATUSES:
        return False, f"非法 pop_availability_status: {status}", rec

    numeric_keys = (
        "total_graded",
        "pop_grade_10_pristine",
        "pop_grade_10_gem",
        "pop_grade_9_5",
        "pop_grade_9",
        "pop_grade_8_and_below",
        "gem_rate",
    )

    if status != "available":
        for k in numeric_keys:
            if rec.get(k) is not None:
                return (
                    False,
                    f"违反防假零红线：status={status} 时字段 {k} 必须为 NULL（禁止伪造 0）",
                    rec,
                )
        normalized = dict(rec)
        normalized["pop_availability_status"] = status
        return True, None, normalized

    # status == 'available'
    def _to_int_or_none(v: Any) -> int | None:
        if v is None or v == "":
            return None
        iv = int(v)
        if iv < 0:
            raise ValueError("negative pop count")
        return iv

    try:
        total_graded = _to_int_or_none(rec.get("total_graded"))
        p10_pristine = _to_int_or_none(rec.get("pop_grade_10_pristine"))
        p10_gem = _to_int_or_none(rec.get("pop_grade_10_gem"))
        p9_5 = _to_int_or_none(rec.get("pop_grade_9_5"))
        p9 = _to_int_or_none(rec.get("pop_grade_9"))
        p8_below = _to_int_or_none(rec.get("pop_grade_8_and_below"))
    except (TypeError, ValueError) as exc:
        return False, f"POP 数值解析非法: {exc}", rec

    top_sum = (p10_pristine or 0) + (p10_gem or 0)
    if total_graded is not None and top_sum > total_graded:
        return (
            False,
            f"违反拓扑一致性：pristine({p10_pristine or 0}) + gem({p10_gem or 0}) > total_graded({total_graded})",
            rec,
        )

    raw_gem_rate = rec.get("gem_rate")
    gem_rate: float | None = None
    if total_graded == 0:
        if raw_gem_rate is not None:
            return False, "违反防假零红线：total_graded = 0 时 gem_rate 必须为 NULL", rec
        gem_rate = None
    elif total_graded is not None and total_graded > 0:
        if raw_gem_rate is not None:
            gem_rate = round(float(raw_gem_rate), 6)
            if gem_rate < 0.0 or gem_rate > 1.0:
                return False, f"gem_rate 超出 [0, 1] 范围：{gem_rate}", rec
        else:
            gem_rate = round(min(1.0, max(0.0, top_sum / total_graded)), 6)

    normalized = dict(rec)
    normalized.update(
        {
            "pop_availability_status": "available",
            "total_graded": total_graded,
            "pop_grade_10_pristine": p10_pristine,
            "pop_grade_10_gem": p10_gem,
            "pop_grade_9_5": p9_5,
            "pop_grade_9": p9,
            "pop_grade_8_and_below": p8_below,
            "gem_rate": gem_rate,
        }
    )
    return True, None, normalized


def _http_get_text(url: str, *, accept: str = "application/json", timeout_sec: int = 15) -> tuple[int, str, str]:
    req = urllib.request.Request(
        url,
        headers={
            "Accept": accept,
            "User-Agent": "Mozilla/5.0 (compatible; ARTFCTCardIntel/1.0; +https://artfct.app)",
            "Accept-Language": "en-US,ja;q=0.9",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            return int(resp.getcode() or 200), resp.read().decode("utf-8", errors="ignore"), ""
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read(512).decode("utf-8", errors="ignore")
        except Exception:
            pass
        return int(exc.code), "", body or str(exc.reason)
    except Exception as exc:
        return 0, "", str(exc)


CGC_TOP_KEYS = {
    "population_Perfect10",
    "population_Pristine10",
    "population_GemMint10",
    "population_9_5",
    "population_9_0",
}

GEA_BRAND_ID_MAP = {
    "PKM": "1",
    "PTCG": "1",
    "OP": "2",
    "OPCG": "2",
}


def _safe_int(val: Any) -> int:
    try:
        if val is None or val == "":
            return 0
        return max(0, int(str(val).replace(",", "").strip()))
    except (TypeError, ValueError):
        return 0


def _parse_cgc_item(
    matched: dict[str, Any],
    m: dict[str, Any],
    url: str,
    target_id: str,
) -> dict[str, Any]:
    # Official CCG-OPS schema uses population_Perfect10 / population_Pristine10 / population_GemMint10 / population_9_5 / population_9_0 / population_8_5 ...
    has_ccg_fields = any(
        k.startswith("population_") and k != "populationID" for k in matched.keys()
    )
    if has_ccg_fields:
        perfect10 = _safe_int(matched.get("population_Perfect10"))
        pristine10 = _safe_int(matched.get("population_Pristine10"))
        pristine = perfect10 + pristine10
        gem = _safe_int(matched.get("population_GemMint10"))
        g95 = _safe_int(matched.get("population_9_5"))
        g9 = _safe_int(matched.get("population_9_0"))

        below = 0
        grades_snapshot: dict[str, int] = {
            "Perfect10": perfect10,
            "Pristine10": pristine10,
            "GemMint10": gem,
            "9.5": g95,
            "9.0": g9,
        }
        for k, v in matched.items():
            if not k.startswith("population_") or k == "populationID" or k in CGC_TOP_KEYS:
                continue
            cnt = _safe_int(v)
            if cnt > 0:
                grades_snapshot[k.replace("population_", "")] = cnt
                below += cnt

        computed_total = pristine + gem + g95 + g9 + below
        explicit_total = _safe_int(matched.get("totalGraded") or matched.get("total"))
        total = max(computed_total, explicit_total)
        below = max(0, total - pristine - gem - g95 - g9)
        return {
            "canonical_id": m["canonical_id"],
            "variant_id": m.get("variant_id"),
            "grading_company": "CGC",
            "pop_availability_status": "available",
            "total_graded": total,
            "pop_grade_10_pristine": pristine,
            "pop_grade_10_gem": gem,
            "pop_grade_9_5": g95,
            "pop_grade_9": g9,
            "pop_grade_8_and_below": below,
            "grades_json": grades_snapshot,
            "external_spec_id": target_id or str(matched.get("populationID") or "") or None,
            "source_url": url,
        }

    # Backwards-compatible normalized schema fallback
    grades = matched.get("grades") if isinstance(matched.get("grades"), dict) else matched
    pristine = _safe_int(grades.get("pristine10") or grades.get("grade10Pristine") or grades.get("10P"))
    gem = _safe_int(grades.get("gemMint10") or grades.get("grade10GemMint") or grades.get("10"))
    g95 = _safe_int(grades.get("mintPlus95") or grades.get("grade95") or grades.get("9.5"))
    g9 = _safe_int(grades.get("mint9") or grades.get("grade9") or grades.get("9"))
    total = _safe_int(matched.get("totalGraded") or matched.get("total")) or (pristine + gem + g95 + g9)
    below = max(0, total - pristine - gem - g95 - g9)
    return {
        "canonical_id": m["canonical_id"],
        "variant_id": m.get("variant_id"),
        "grading_company": "CGC",
        "pop_availability_status": "available",
        "total_graded": total,
        "pop_grade_10_pristine": pristine,
        "pop_grade_10_gem": gem,
        "pop_grade_9_5": g95,
        "pop_grade_9": g9,
        "pop_grade_8_and_below": below,
        "grades_json": grades if isinstance(grades, dict) else None,
        "external_spec_id": target_id or None,
        "source_url": url,
    }


def _fetch_cgc_mapping(
    m: dict[str, Any],
    timeout_sec: int,
    cache: dict[str, Any] | None = None,
) -> tuple[int, dict[str, Any] | None, str]:
    url = str(m.get("pop_url") or "").strip()
    if not url:
        return 404, None, "missing pop_url"
    target_id = str(m.get("external_card_id") or "").strip()

    # Reuse per-set page cache across mappings in the same researchGroupID
    cache_key = f"cgc_url:{url}"
    items_by_id: dict[str, dict[str, Any]] | None = None
    raw_items: list[dict[str, Any]] = []
    if cache is not None and cache_key in cache:
        items_by_id, raw_items = cache[cache_key]
    else:
        status, body, err = _http_get_text(url, accept="application/json", timeout_sec=timeout_sec)
        if status != 200:
            return status, None, err
        try:
            data = json.loads(body)
        except Exception as exc:
            return 502, None, f"invalid CGC JSON: {exc}"

        if isinstance(data, dict):
            raw_items = (
                data.get("Items")
                or data.get("items")
                or data.get("data")
                or data.get("cards")
                or []
            )
            total_pages = int(data.get("TotalPages") or data.get("totalPages") or 1)
            # Fetch additional pages if target not on page 1 (bounded to 12 pages per set)
            if target_id and total_pages > 1 and "page=" in url:
                found_on_p1 = any(
                    str(it.get("populationID") or it.get("cardID") or it.get("id") or "") == target_id
                    for it in raw_items
                    if isinstance(it, dict)
                )
                if not found_on_p1:
                    parsed_u = urllib.parse.urlparse(url)
                    qs = urllib.parse.parse_qs(parsed_u.query)
                    for pg in range(2, min(total_pages, 12) + 1):
                        qs["page"] = [str(pg)]
                        next_u = urllib.parse.urlunparse(
                            parsed_u._replace(query=urllib.parse.urlencode(qs, doseq=True))
                        )
                        p_st, p_body, _ = _http_get_text(next_u, accept="application/json", timeout_sec=timeout_sec)
                        if p_st != 200:
                            break
                        try:
                            p_data = json.loads(p_body)
                            p_items = (
                                p_data.get("Items")
                                or p_data.get("items")
                                or p_data.get("data")
                                or []
                            ) if isinstance(p_data, dict) else []
                            if not p_items:
                                break
                            raw_items.extend(p_items)
                        except Exception:
                            break
        elif isinstance(data, list):
            raw_items = data

        items_by_id = {}
        for it in raw_items:
            if not isinstance(it, dict):
                continue
            for id_key in ("populationID", "cardID", "id", "collectibleId"):
                cid = str(it.get(id_key) or "").strip()
                if cid:
                    items_by_id[cid] = it
        if cache is not None:
            cache[cache_key] = (items_by_id, raw_items)

    matched = items_by_id.get(target_id) if (items_by_id and target_id) else None
    if matched is None and len(raw_items) == 1 and isinstance(raw_items[0], dict):
        matched = raw_items[0]
    if not matched:
        return 404, None, f"CGC populationID {target_id} not found in response ({len(raw_items)} items)"

    return 200, _parse_cgc_item(matched, m, url, target_id), ""


def _fetch_ars_mapping(
    m: dict[str, Any],
    timeout_sec: int,
    cache: dict[str, Any] | None = None,
) -> tuple[int, dict[str, Any] | None, str]:
    url = str(m.get("pop_url") or "").strip()
    if not url:
        return 404, None, "missing pop_url"
    status, html, err = _http_get_text(url, accept="text/html,application/xhtml+xml", timeout_sec=timeout_sec)
    if status != 200:
        return status, None, err

    # Primary parser: official ARS DOM `<div class="grade-entry" data-grade="10+"><span>Grade 10+</span><span>0（0）</span></div>`
    grade_entries: dict[str, int] = {}
    for gm in re.finditer(
        r'class="grade-entry"[^>]*data-grade="([^"]+)"[^>]*>.*?<span[^>]*>[^<]*</span>\s*<span[^>]*>\s*([0-9,]+)',
        html,
        re.IGNORECASE | re.DOTALL,
    ):
        gkey = gm.group(1).strip()
        grade_entries[gkey] = _safe_int(gm.group(2))

    total_dom_match = re.search(
        r"(?:鑑定総数|TOTAL\s+GRADING)(?:&nbsp;|\s)*([0-9,]+)",
        html,
        re.IGNORECASE,
    )

    if grade_entries:
        g10p = grade_entries.get("10+", 0)
        g10 = grade_entries.get("10", 0)
        g9 = grade_entries.get("9", 0)
        sum_entries = sum(grade_entries.values())
        total = _safe_int(total_dom_match.group(1)) if total_dom_match else sum_entries
        if total < (g10p + g10 + g9):
            total = sum_entries
        below = max(0, total - g10p - g10 - g9)
        return 200, {
            "canonical_id": m["canonical_id"],
            "variant_id": m.get("variant_id"),
            "grading_company": "ARS",
            "pop_availability_status": "available",
            "total_graded": total,
            "pop_grade_10_pristine": g10p,
            "pop_grade_10_gem": g10,
            "pop_grade_9_5": None,
            "pop_grade_9": g9,
            "pop_grade_8_and_below": below,
            "grades_json": grade_entries,
            "external_spec_id": str(m.get("external_card_id") or "") or None,
            "source_url": url,
        }, ""

    # Fallback parser for simplified English HTML fixtures
    def _extract(label_regex: str) -> int:
        match = re.search(label_regex + r"[^0-9]{0,80}([0-9,]+)", html, re.IGNORECASE | re.DOTALL)
        return _safe_int(match.group(1)) if match else 0

    g10p = _extract(r"Grade\s*10\+")
    g10 = _extract(r"Grade\s*10(?!\+)")
    g9 = _extract(r"Grade\s*9(?!\.)")
    g8 = _extract(r"Grade\s*8")
    total_match = re.search(r"(?:Total|合計|総数)[^0-9]{0,60}([0-9,]+)", html, re.IGNORECASE)
    total = _safe_int(total_match.group(1)) if total_match else (g10p + g10 + g9 + g8)
    if total == 0 and "grade-table" not in html and "Grade" not in html:
        return 502, None, "ARS HTML structure unrecognized"

    below = max(0, total - g10p - g10 - g9)
    return 200, {
        "canonical_id": m["canonical_id"],
        "variant_id": m.get("variant_id"),
        "grading_company": "ARS",
        "pop_availability_status": "available",
        "total_graded": total,
        "pop_grade_10_pristine": g10p,
        "pop_grade_10_gem": g10,
        "pop_grade_9_5": None,
        "pop_grade_9": g9,
        "pop_grade_8_and_below": below,
        "grades_json": {"10+": g10p, "10": g10, "9": g9, "8_and_below": below},
        "external_spec_id": str(m.get("external_card_id") or "") or None,
        "source_url": url,
    }, ""


def _resolve_gea_brand_id(m: dict[str, Any]) -> str:
    url = str(m.get("pop_url") or "")
    parsed = urllib.parse.urlparse(url)
    qs = urllib.parse.parse_qs(parsed.query)
    brand_code = (qs.get("brand") or [""])[0].strip().upper()
    if brand_code in GEA_BRAND_ID_MAP:
        return GEA_BRAND_ID_MAP[brand_code]
    cid = str(m.get("canonical_id") or "").upper()
    if "-OPCG-" in cid:
        return "2"
    return "1"


def _fetch_gea_set_items(
    brand_id: str,
    set_id: str,
    timeout_sec: int,
) -> tuple[int, dict[str, dict[str, Any]], str]:
    """Fetch all GEA cardPopReports items for a (brand_id, set_id) via grading11 Vendure cachedData API."""
    by_id: dict[str, dict[str, Any]] = {}
    take = 100
    skip = 0
    for _ in range(25):  # safety cap 2,500 cards per set
        params = {
            "q.query:s": "cardPopReports-query",
            "q.metadata.skip:n": str(skip),
            "q.metadata.take:n": str(take),
            "q.metadata.filter.brandId:s": str(brand_id),
            "q.metadata.filter.searchText:s": "",
            "q.metadata.filter.elements.0.field:s": "set",
            "q.metadata.filter.elements.0.value:s": str(set_id),
        }
        api_url = "https://grading11.com/api/vendure/cachedData?" + urllib.parse.urlencode(params)
        status, body, err = _http_get_text(api_url, accept="application/json", timeout_sec=timeout_sec)
        if status != 200:
            if skip == 0:
                return status, {}, err
            break
        try:
            payload = json.loads(body)
        except Exception as exc:
            return 502, {}, f"GEA JSON decode failed: {exc}"
        items = ((payload.get("cardPopReports") or {}).get("items") or []) if isinstance(payload, dict) else []
        if not items:
            break
        for it in items:
            if isinstance(it, dict):
                cid = str(it.get("id") or (it.get("card") or {}).get("id") or "").strip()
                if cid:
                    by_id[cid] = it
        if len(items) < take:
            break
        skip += take
    return 200, by_id, ""


def _parse_gea_vendure_item(
    item: dict[str, Any],
    m: dict[str, Any],
    card_id: str,
    url: str,
) -> dict[str, Any]:
    report = item.get("cardPopReport") or {}
    grade_list = report.get("totalGradeCount") or []
    grades_map: dict[str, int] = {}
    for entry in grade_list:
        if isinstance(entry, dict):
            for gk, gv in entry.items():
                grades_map[str(gk).strip()] = grades_map.get(str(gk).strip(), 0) + _safe_int(gv)

    p10p = 0
    p10 = 0
    p95 = 0
    p9 = 0
    below = 0
    for gk, cnt in grades_map.items():
        norm = gk.upper().replace(" ", "")
        if norm in ("10+", "10P", "10PRISTINE", "10BLACK", "11", "11.0"):
            p10p += cnt
        elif norm in ("10", "10.0", "10GEM", "10GEMMINT"):
            p10 += cnt
        elif norm in ("9.5", "9_5"):
            p95 += cnt
        elif norm in ("9", "9.0"):
            p9 += cnt
        else:
            below += cnt

    total_sum = p10p + p10 + p95 + p9 + below
    explicit_total = _safe_int(report.get("totalCount"))
    total = max(total_sum, explicit_total)
    below = max(0, total - p10p - p10 - p95 - p9)
    return {
        "canonical_id": m["canonical_id"],
        "variant_id": m.get("variant_id"),
        "grading_company": "GEA",
        "pop_availability_status": "available",
        "total_graded": total,
        "pop_grade_10_pristine": p10p,
        "pop_grade_10_gem": p10,
        "pop_grade_9_5": p95,
        "pop_grade_9": p9,
        "pop_grade_8_and_below": below,
        "grades_json": grades_map,
        "external_spec_id": card_id or None,
        "source_url": url,
    }


def _fetch_gea_mapping(
    m: dict[str, Any],
    timeout_sec: int,
    cache: dict[str, Any] | None = None,
) -> tuple[int, dict[str, Any] | None, str]:
    url = str(m.get("pop_url") or "https://grading11.com/popreport").strip()
    card_id = str(m.get("external_card_id") or "").strip()
    set_id = str(m.get("external_set_id") or "").strip()

    # Primary path: official grading11 Vendure cachedData JSON API keyed by (brandId, setId)
    if set_id and card_id and "grading11.com" in url:
        brand_id = _resolve_gea_brand_id(m)
        cache_key = f"gea_set:{brand_id}:{set_id}"
        if cache is not None and cache_key in cache:
            status, by_id, err = cache[cache_key]
        else:
            status, by_id, err = _fetch_gea_set_items(brand_id, set_id, timeout_sec)
            if cache is not None and status == 200:
                cache[cache_key] = (status, by_id, err)
        if status != 200:
            return status, None, err
        matched = by_id.get(card_id)
        if not matched:
            return 404, None, f"GEA card_id {card_id} not found in set {set_id} ({len(by_id)} items)"
        return 200, _parse_gea_vendure_item(matched, m, card_id, url), ""

    # Fallback path: direct JSON endpoint (for custom/test feeds)
    if not url:
        return 404, None, "missing pop_url"
    status, body, err = _http_get_text(url, accept="application/json", timeout_sec=timeout_sec)
    if status != 200:
        return status, None, err
    try:
        parsed = json.loads(body)
        rows = parsed.get("data") or parsed.get("items") or (parsed if isinstance(parsed, list) else [])
        for r in rows:
            if isinstance(r, dict) and str(r.get("id") or r.get("cardId") or "") == card_id:
                p10p = _safe_int(r.get("grade10Plus") or r.get("pristine"))
                p10 = _safe_int(r.get("grade10") or r.get("gem"))
                p95 = _safe_int(r.get("grade95"))
                p9 = _safe_int(r.get("grade9"))
                total = _safe_int(r.get("total")) or (p10p + p10 + p95 + p9)
                return 200, {
                    "canonical_id": m["canonical_id"],
                    "variant_id": m.get("variant_id"),
                    "grading_company": "GEA",
                    "pop_availability_status": "available",
                    "total_graded": total,
                    "pop_grade_10_pristine": p10p,
                    "pop_grade_10_gem": p10,
                    "pop_grade_9_5": p95,
                    "pop_grade_9": p9,
                    "pop_grade_8_and_below": max(0, total - p10p - p10 - p95 - p9),
                    "external_spec_id": card_id or None,
                    "source_url": url,
                }, ""
        return 404, None, f"GEA card_id {card_id} not matched"
    except Exception:
        return 502, None, "GEA endpoint returned non-JSON payload (expected grading11 set_id/card_id or JSON feed)"


FETCHER_BY_AGENCY = {
    "CGC": _fetch_cgc_mapping,
    "ARS": _fetch_ars_mapping,
    "GEA": _fetch_gea_mapping,
}


def _open_pop_circuit(ctx: RunContext, company: str, reason: str, detail: dict[str, Any]) -> None:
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
        title=f"{company} 官方直连 POP 触发 403/429 合规熔断",
        message=reason,
        source_key=ctx.source_key,
        run_id=ctx.run_id,
        detail=detail,
    )


def run_pop_direct(ctx: RunContext, company: str) -> dict[str, Any]:
    src_cfg = ctx.source.get("source_config_json") or {}
    breaker_cfg = ctx.source.get("breaker_config_json") or {}
    params = ctx.run.get("params_json") or {}

    batch_limit = int(params.get("batch_limit") or src_cfg.get("batch_limit") or 60)
    delay_ms = int(params.get("request_delay_ms") or src_cfg.get("request_delay_ms") or 1000)
    timeout_sec = int(src_cfg.get("timeout_sec") or 15)
    max_403_429 = int(breaker_cfg.get("max_http_403_429", 3))
    volume_drop_pct = float(breaker_cfg.get("volume_drop_pct", 40.0))

    already_approved = ctx.run.get("status") == "approved" or bool(ctx.run.get("approved_at"))
    stage_file = ctx.stage_dir() / f"pop_{company.lower()}_staged.json"
    snapshot_date = str(params.get("snapshot_date") or datetime.now(timezone.utc).strftime("%Y-%m-%d"))

    raw_records: list[dict[str, Any]] = []
    valid_records: list[dict[str, Any]] = []
    affected_mapping_ids: list[int] = []
    http_block_count = 0

    if already_approved and stage_file.exists():
        saved = json.loads(stage_file.read_text(encoding="utf-8"))
        valid_records = saved.get("records") or []
        affected_mapping_ids = saved.get("mapping_ids") or []
        ctx.mark_stage_skipped("collect", "已审批续跑，复用暂存 POP 快照")
        ctx.mark_stage_skipped("stage", "已审批续跑，跳过校验")
        ctx.mark_stage_skipped("diff_gate", "管理员已批准放行")
    else:
        # Stage 1: Collect
        with ctx.stage("collect", progress_start=5, progress_end=35) as st:
            inline_records = params.get("records")
            payload_file = params.get("payload_file") or ctx.run.get("artifact_path")
            if isinstance(inline_records, list):
                raw_records = list(inline_records)
                st["records_in"] = len(raw_records)
                st["records_out"] = len(raw_records)
                ctx.log("collect", f"从参数载入 {len(raw_records)} 条 {company} POP 记录", event_code="POP_INLINE_LOAD")
            elif payload_file and Path(str(payload_file)).exists():
                parsed = json.loads(Path(str(payload_file)).read_text(encoding="utf-8"))
                raw_records = parsed if isinstance(parsed, list) else (parsed.get("records") or [])
                st["records_in"] = len(raw_records)
                st["records_out"] = len(raw_records)
                ctx.log("collect", f"从产物文件载入 {len(raw_records)} 条 {company} POP 记录", event_code="POP_FILE_LOAD")
            else:
                fetcher = FETCHER_BY_AGENCY[company]
                last_mapping_id = int(ctx.checkpoint.get("last_mapping_id") or 0)
                set_code_filter = (params.get("set_code") or "").strip()
                skip_recent_hours = int(
                    params.get("skip_recent_hours")
                    if params.get("skip_recent_hours") is not None
                    else src_cfg.get("skip_recent_hours", 24)
                )
                recent_clause = (
                    f"AND (m.last_synced_at IS NULL OR m.last_synced_at < NOW() - INTERVAL '{max(0, skip_recent_hours)} hours')"
                    if skip_recent_hours > 0
                    else ""
                )
                with ctx.conn.cursor(row_factory=dict_row) as cur:
                    if set_code_filter:
                        cur.execute(
                            f"""
                            SELECT m.mapping_id, m.canonical_id, m.variant_id,
                                   m.external_set_id, m.external_card_id, m.pop_url
                            FROM grading_intel.external_pop_mappings m
                            JOIN catalog.cards c ON c.canonical_id = m.canonical_id
                            JOIN catalog.sets s ON s.set_id = c.set_id
                            WHERE m.grading_company = %s
                              AND m.mapping_status IN ('auto_verified', 'human_verified')
                              AND m.pop_url IS NOT NULL
                              AND LOWER(s.set_code) = LOWER(%s)
                              {recent_clause}
                            ORDER BY m.external_set_id ASC NULLS LAST, m.last_synced_at ASC NULLS FIRST, m.mapping_id ASC
                            LIMIT %s
                            """,
                            (company, set_code_filter, batch_limit),
                        )
                    else:
                        cur.execute(
                            f"""
                            SELECT m.mapping_id, m.canonical_id, m.variant_id,
                                   m.external_set_id, m.external_card_id, m.pop_url
                            FROM grading_intel.external_pop_mappings m
                            WHERE m.grading_company = %s
                              AND m.mapping_status IN ('auto_verified', 'human_verified')
                              AND m.pop_url IS NOT NULL
                              AND m.mapping_id > %s
                              {recent_clause}
                            ORDER BY m.external_set_id ASC NULLS LAST, m.last_synced_at ASC NULLS FIRST, m.mapping_id ASC
                            LIMIT %s
                            """,
                            (company, last_mapping_id, batch_limit),
                        )
                    mappings = cur.fetchall()

                st["records_in"] = len(mappings)
                ctx.log(
                    "collect",
                    f"开始直连拉取 {company} POP（{len(mappings)} 条映射，cursor>{last_mapping_id}，skip_recent={skip_recent_hours}h）",
                    event_code="POP_COLLECT_START",
                )

                response_cache: dict[str, Any] = {}
                for idx, m in enumerate(mappings, start=1):
                    ctx.renew_lease_and_check_cancel(progress_pct=5 + int(idx / max(1, len(mappings)) * 28))
                    cache_len_before = len(response_cache)
                    code, rec, err = fetcher(dict(m), timeout_sec, response_cache)
                    made_http_call = (len(response_cache) > cache_len_before) or (company == "ARS")
                    if code in (403, 429):
                        http_block_count += 1
                        ctx.metrics["http_403_429"] = http_block_count
                        ref = ctx.save_failed_payload(f"{company.lower()}_{m['mapping_id']}_http{code}.txt", err)
                        ctx.log(
                            "collect",
                            f"{company} 返回 HTTP {code}（累计 {http_block_count}/{max_403_429}），执行合规退避",
                            level="WARN",
                            event_code="HTTP_403_429",
                            context={"mapping_id": m["mapping_id"], "status": code, "payload_ref": ref},
                        )
                        ctx.save_checkpoint({"last_mapping_id": int(m["mapping_id"])}, persist_to_source=True)
                        if http_block_count >= max_403_429:
                            reason = (
                                f"{company} 连续收到 {http_block_count} 次 HTTP 403/429，"
                                "按合规红线熔断暂停（严禁绕过反爬），已保留最后有效快照与游标断点"
                            )
                            _open_pop_circuit(ctx, company, reason, {"http_403_429": http_block_count})
                            raise RuntimeError(reason)
                        time.sleep(min(15.0, (delay_ms / 1000.0) * (2 ** http_block_count)))
                        continue

                    if code != 200 or rec is None:
                        st["records_error"] += 1
                        ref = ctx.save_failed_payload(f"{company.lower()}_{m['mapping_id']}_err.txt", err or f"code={code}")
                        ctx.record_data_item(
                            target_schema="grading_intel",
                            target_table="card_population_snapshots",
                            record_pk=f"{m['canonical_id']}:{company}",
                            canonical_id=m["canonical_id"],
                            item_type="validation_error",
                            reason=f"{company} 拉取异常 HTTP {code}: {err[:160]}",
                            raw_payload_ref=ref,
                        )
                    else:
                        raw_records.append(rec)
                        affected_mapping_ids.append(int(m["mapping_id"]))
                        ctx.save_checkpoint({"last_mapping_id": int(m["mapping_id"])}, persist_to_source=False)

                    if made_http_call and idx < len(mappings) and delay_ms > 0:
                        time.sleep(delay_ms / 1000.0)

                if len(mappings) < batch_limit:
                    ctx.save_checkpoint({"last_mapping_id": 0}, persist_to_source=True)
                st["records_out"] = len(raw_records)
                st["summary"] = {
                    "company": company,
                    "mappings_checked": len(mappings),
                    "pop_fetched": len(raw_records),
                    "http_403_429": http_block_count,
                }
            ctx.metrics["read"] = len(raw_records)

        # Stage 2: Stage & Anti-Fake-Zero Gate
        with ctx.stage("stage", progress_start=35, progress_end=52) as st:
            st["records_in"] = len(raw_records)
            anti_zero_violations = 0
            for raw in raw_records:
                rec = dict(raw)
                rec["grading_company"] = company
                cid = str(rec.get("canonical_id") or "").strip()
                if not cid:
                    st["records_error"] += 1
                    continue
                ok, reason, normalized = validate_pop_record(rec)
                if not ok:
                    anti_zero_violations += 1
                    st["records_error"] += 1
                    ctx.record_data_item(
                        target_schema="grading_intel",
                        target_table="card_population_snapshots",
                        record_pk=f"{cid}:{company}:{snapshot_date}",
                        canonical_id=cid,
                        item_type="validation_error",
                        after_json=rec,
                        reason=reason or "防假零红线校验失败",
                    )
                    continue
                valid_records.append(normalized)

            ctx.metrics["anti_zero_blocked"] = anti_zero_violations
            st["records_out"] = len(valid_records)
            st["summary"] = {
                "valid_records": len(valid_records),
                "anti_zero_blocked": anti_zero_violations,
            }
            if anti_zero_violations > 0:
                fire_alert(
                    ctx.conn,
                    dedup_key=f"qa:{ctx.source_key}:anti_zero",
                    severity="P0",
                    category="qa_failed",
                    title=f"{company} POP 触发防假零红线拦截（{anti_zero_violations} 条）",
                    message=f"批次 {ctx.run_id[:8]} 拦截 {anti_zero_violations} 条违反防假零/拓扑约束的 POP 记录，已隔离禁止入库。",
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
                json.dumps(
                    {"records": valid_records, "mapping_ids": affected_mapping_ids},
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            diff_summary = {
                "company": company,
                "snapshot_date": snapshot_date,
                "valid_records": len(valid_records),
                "anti_zero_blocked": ctx.metrics.get("anti_zero_blocked", 0),
                "historical_7run_avg": round(avg_hist, 1),
                "volume_drop_pct": round(drop_pct, 1),
            }
            st["records_in"] = len(valid_records)
            st["records_out"] = len(valid_records)
            st["summary"] = diff_summary

            if avg_hist >= 10 and drop_pct > volume_drop_pct and not already_approved:
                reason = (
                    f"{company} POP 有效采集量骤降 {drop_pct:.1f}%（本次 {len(valid_records)} vs 近7次均值 {avg_hist:.1f}），"
                    "已拦截进入待审批队列"
                )
                fire_alert(
                    ctx.conn,
                    dedup_key=f"breaker:{ctx.source_key}:volume_drop",
                    severity="P1",
                    category="circuit_breaker",
                    title=f"{company} POP 采集量骤降熔断",
                    message=reason,
                    source_key=ctx.source_key,
                    run_id=ctx.run_id,
                    detail=diff_summary,
                )
                raise RunAwaitingApproval(reason, diff_summary)

    # Stage 4: Load with agency_direct + ingest_run_id lineage
    inserted = 0
    updated = 0
    with ctx.stage("load", progress_start=66, progress_end=86) as st:
        with ctx.conn.cursor(row_factory=dict_row) as cur:
            for rec in valid_records:
                cur.execute(
                    """
                    SELECT snapshot_id, pop_availability_status, total_graded,
                           pop_grade_10_pristine, pop_grade_10_gem, pop_grade_9_5,
                           pop_grade_9, pop_grade_8_and_below, gem_rate::float AS gem_rate
                    FROM grading_intel.card_population_snapshots
                    WHERE canonical_id = %s
                      AND COALESCE(variant_id, '') = COALESCE(%s, '')
                      AND grading_company = %s
                      AND snapshot_date = %s::date
                    """,
                    (rec["canonical_id"], rec.get("variant_id"), company, snapshot_date),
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
                        %s, %s::jsonb, %s::date, 'agency_direct',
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
                        data_origin = 'agency_direct',
                        external_spec_id = COALESCE(EXCLUDED.external_spec_id, grading_intel.card_population_snapshots.external_spec_id),
                        source_url = COALESCE(EXCLUDED.source_url, grading_intel.card_population_snapshots.source_url),
                        raw_snapshot_ref = EXCLUDED.raw_snapshot_ref,
                        fetched_at = NOW(),
                        ingest_run_id = EXCLUDED.ingest_run_id
                    """,
                    (
                        rec["canonical_id"],
                        rec.get("variant_id"),
                        company,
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
                pk = f"{rec['canonical_id']}:{company}:{snapshot_date}"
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
                    json.dumps({"company": company, "inserted": inserted, "updated": updated}),
                    ["card_population_snapshots", "ingest_run_id"],
                    f"{company} 官方直连 POP 入库（+{inserted} / ~{updated}）",
                ),
            )
        ctx.conn.commit()
        ctx.metrics["inserted"] = inserted
        ctx.metrics["updated"] = updated
        st["records_in"] = len(valid_records)
        st["records_out"] = inserted + updated
        st["summary"] = {"inserted": inserted, "updated": updated}
        ctx.log("load", f"{company} 官方直连 POP 已事务入库（+{inserted} 新增 / ~{updated} 更新）", event_code="POP_LOAD_OK")

    # Stage 5: Post-Hook
    with ctx.stage("post_hook", progress_start=86, progress_end=93) as st:
        with ctx.conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                """
                SELECT COUNT(DISTINCT canonical_id)::int AS cards_covered
                FROM grading_intel.card_population_snapshots
                WHERE grading_company = %s AND pop_availability_status = 'available'
                """,
                (company,),
            )
            cov = int((cur.fetchone() or {}).get("cards_covered") or 0)
        st["records_out"] = cov
        st["summary"] = {"company": company, "total_cards_covered": cov}

    # Stage 6: QA (anti-fake-zero + lineage check)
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
            raise RuntimeError(f"{company} POP QA 门禁失败：{qa_report}")
        ctx.log("qa", f"{company} POP 防假零与血缘 QA 门禁通过（{run_rows} 行）", event_code="POP_QA_PASS")

    resolve_alerts_by_prefix(
        ctx.conn,
        dedup_key=f"sla:{ctx.source_key}",
        resolution_note=f"{company} POP 批次 {ctx.run_id[:8]} 已成功同步",
        run_id=ctx.run_id,
    )
    resolve_alerts_by_prefix(
        ctx.conn,
        dedup_key=f"http_403_429:{ctx.source_key}",
        resolution_note=f"{company} POP 批次 {ctx.run_id[:8]} 已恢复正常采集",
        run_id=ctx.run_id,
    )
    return {"qa_report": qa_report, "status": "succeeded"}


def run_pop_cgc(ctx: RunContext) -> dict[str, Any]:
    return run_pop_direct(ctx, "CGC")


def run_pop_ars(ctx: RunContext) -> dict[str, Any]:
    return run_pop_direct(ctx, "ARS")


def run_pop_gea(ctx: RunContext) -> dict[str, Any]:
    return run_pop_direct(ctx, "GEA")
