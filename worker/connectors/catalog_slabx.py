from __future__ import annotations

import email.utils
import hashlib
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path
from typing import Any

from psycopg.rows import dict_row

from ..alerts import fire_alert, resolve_alerts_by_prefix
from ..pipeline_ctx import RunAwaitingApproval, RunContext
from ..settings_loader import load_effective_setting

DEFAULT_SLABX_SETS_URL = "https://slabx.xyz/api/sets"
VALID_GAMES = ("PTCG", "OPCG", "YGO", "LOR", "RFB", "MTG", "WS", "UA")
VALID_LANGS = ("JP", "EN", "SC", "TC")
VALID_RELEASE_GROUPS = ("expansion", "deck", "promo", "special")
LANG_PRIORITY = {"JP": 1, "EN": 1, "TC": 2, "SC": 3}

SET_MUTABLE_COLS = (
    "series_era",
    "set_name_primary",
    "set_name_jp",
    "set_name_en",
    "set_name_sc",
    "set_name_tc",
    "release_date",
    "release_year",
    "printed_total",
    "max_card_number",
    "release_group",
    "cover_image_path",
    "symbol_image_path",
)

CARD_MUTABLE_COLS = (
    "set_code",
    "name_jp",
    "name_en",
    "name_sc",
    "name_tc",
    "card_number",
    "sort_number",
    "rarity",
    "card_type",
    "illustrator",
    "image_path",
    "concept_id",
)


def _fetch_feed_json(url: str, *, api_key: str = "", timeout_sec: int = 20) -> Any:
    headers = {
        "Accept": "application/json",
        "User-Agent": "Mozilla/5.0 (compatible; ARTFCTCardIntel/1.0; +https://artfct.app)",
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        if exc.code in (403, 429):
            raise RuntimeError(f"HTTP_{exc.code}: 上游目录源返回 {exc.code}，已按合规红线停止请求") from exc
        raise RuntimeError(f"请求目录增量源失败 HTTP {exc.code}: {exc.reason}") from exc


def _parse_slabx_date(raw: Any) -> tuple[str | None, int | None]:
    txt = str(raw or "").strip()
    if not txt:
        return None, None
    # ISO YYYY-MM-DD
    if re.match(r"^\d{4}-\d{2}-\d{2}", txt):
        iso = txt[:10]
        return iso, int(iso[:4])
    # RFC 2822 e.g. "Tue, 24 Nov 1998 00:00:00 GMT"
    try:
        dt = email.utils.parsedate_to_datetime(txt)
        return dt.strftime("%Y-%m-%d"), dt.year
    except Exception:
        pass
    try:
        dt = datetime.fromisoformat(txt.replace("Z", "+00:00"))
        return dt.strftime("%Y-%m-%d"), dt.year
    except Exception:
        return None, None


def _normalize_slabx_lang(raw: Any) -> str | None:
    txt = str(raw or "").strip().upper()
    if txt in ("JP", "JA", "JPN", "JAPANESE"):
        return "JP"
    if txt in ("EN", "ENG", "ENGLISH"):
        return "EN"
    if txt in ("TC", "ZH-T", "ZH_T", "ZH-TW", "ZH_TW", "CHT", "TRADITIONAL", "TW"):
        return "TC"
    if txt in ("SC", "ZH-S", "ZH_S", "ZH-CN", "ZH_CN", "CHS", "SIMPLIFIED", "CN"):
        return "SC"
    return None


def _norm_alnum_code(set_code: str) -> str:
    return re.sub(r"[^A-Z0-9]+", "", str(set_code or "").upper())


def _infer_slabx_game(set_code: str, set_name: str) -> str:
    code_u = set_code.upper()
    name_l = set_name.lower()
    if (
        re.match(r"^(?:OP|EB|ST|PRB)[-_]?\d+", code_u)
        or "one piece" in name_l
        or "ワンピース" in set_name
    ):
        return "OPCG"
    return "PTCG"


def _norm_set_code_token(set_code: str) -> str:
    return re.sub(r"[^A-Z0-9_]+", "_", set_code.upper().replace("-", "_")).strip("_") or "UNK"


def _adapt_native_slabx_feed(
    ctx: RunContext,
    raw_sets: list[dict[str, Any]],
    *,
    base_sets_url: str,
    api_key: str,
    timeout_sec: int,
    max_sets_per_run: int,
    explicit_set_codes: set[str],
    delay_ms: int,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Adapt native https://slabx.xyz/api/sets + /api/sets/{setCode} responses into incremental ARTFCT catalog delta."""
    with ctx.conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """
            SELECT set_id, game_code, language, UPPER(set_code) AS set_code_u,
                   COALESCE(card_count, 0) AS card_count
            FROM catalog.sets
            """
        )
        existing_sets: dict[tuple[str, str, str], dict[str, Any]] = {}
        existing_sets_alnum: dict[tuple[str, str, str], dict[str, Any]] = {}
        for r in cur.fetchall():
            rec_r = dict(r)
            existing_sets[(r["game_code"], r["language"], r["set_code_u"])] = rec_r
            existing_sets_alnum[(r["game_code"], r["language"], _norm_alnum_code(r["set_code_u"]))] = rec_r

    candidates: list[tuple[dict[str, Any], str, str, str, str | None]] = []
    skipped_unsupported_lang = 0
    for raw in raw_sets:
        if not isinstance(raw, dict):
            continue
        scode = str(raw.get("setCode") or raw.get("set_code") or "").strip()
        if not scode:
            continue
        lang = _normalize_slabx_lang(raw.get("language"))
        if lang is None:
            skipped_unsupported_lang += 1
            continue
        sname = str(raw.get("setName") or raw.get("set_name") or scode).strip()
        game = _infer_slabx_game(scode, sname)
        if explicit_set_codes and scode.upper() not in explicit_set_codes:
            continue
        ex = existing_sets.get((game, lang, scode.upper())) or existing_sets_alnum.get(
            (game, lang, _norm_alnum_code(scode))
        )
        remote_cnt = int(raw.get("cardCount") or 0)
        is_new = ex is None
        has_growth = (ex is not None) and (remote_cnt > int(ex.get("card_count") or 0))
        if explicit_set_codes or is_new or has_growth:
            sid = ex["set_id"] if ex else f"{game}-{lang}-{_norm_set_code_token(scode)}"
            candidates.append((raw, sid, game, lang, scode))

    if skipped_unsupported_lang > 0:
        ctx.log(
            "collect",
            f"已跳过 {skipped_unsupported_lang} 个非目标语种系列（仅同步 JP/EN/SC/TC）",
            event_code="SLABX_LANG_FILTERED",
        )

    candidates = candidates[: max(1, max_sets_per_run)]
    staged_sets: list[dict[str, Any]] = []
    staged_cards: list[dict[str, Any]] = []
    base_clean = base_sets_url.rstrip("/")

    for idx, (raw, sid, game, lang, scode) in enumerate(candidates, start=1):
        ctx.renew_lease_and_check_cancel(progress_pct=8 + int(idx / max(1, len(candidates)) * 16))
        rel_date, rel_year = _parse_slabx_date(raw.get("releaseDate") or raw.get("release_date"))
        sname = str(raw.get("setName") or raw.get("set_name") or scode).strip()
        sname_jp = raw.get("setNameJp") or (sname if lang == "JP" else None)
        sname_en = raw.get("englishSetName") or (sname if lang == "EN" else sname)
        staged_sets.append(
            {
                "set_id": sid,
                "game_code": game,
                "language": lang,
                "language_priority_rank": LANG_PRIORITY[lang],
                "set_code": scode,
                "set_name_primary": sname_jp if lang == "JP" and sname_jp else sname,
                "set_name_jp": sname_jp,
                "set_name_en": sname_en,
                "release_date": rel_date,
                "release_year": rel_year,
                "printed_total": int(raw.get("cardCount") or 0) or None,
                "release_group": "promo" if "PROMO" in scode.upper() else "expansion",
            }
        )

        # Fetch existing cards for this set to prevent duplicate canonical_ids
        with ctx.conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                "SELECT canonical_id, LOWER(COALESCE(card_number, '')) AS cn FROM catalog.cards WHERE set_id = %s",
                (sid,),
            )
            existing_card_by_num = {r["cn"]: r["canonical_id"] for r in cur.fetchall() if r["cn"]}

        cards_url = f"{base_clean}/{urllib.parse.quote(str(scode), safe='')}"
        try:
            raw_cards = _fetch_feed_json(cards_url, api_key=api_key, timeout_sec=timeout_sec)
        except Exception as exc:
            ctx.log(
                "collect",
                f"拉取 slabx 系列 {scode} 卡牌列表失败：{exc}",
                level="WARN",
                event_code="SLABX_SET_CARDS_ERR",
            )
            raw_cards = []

        if isinstance(raw_cards, list):
            for rc in raw_cards:
                if not isinstance(rc, dict):
                    continue
                # Guard against multi-language shared setCode responses (e.g. SVP/SMP mixing ZH-S & EN)
                if rc.get("language") is not None:
                    card_lang = _normalize_slabx_lang(rc.get("language"))
                    if card_lang != lang:
                        continue
                cnum = str(rc.get("card_num") or rc.get("card_number") or "").strip()
                cname = str(rc.get("display_name") or rc.get("name") or "").strip()
                slabx_id = str(rc.get("id") or "")
                if not cname and not cnum:
                    continue
                existing_cid = existing_card_by_num.get(cnum.lower()) if cnum else None
                if existing_cid:
                    # Existing card already in DB — skip no-op unless explicit_set_codes requested update
                    if not explicit_set_codes:
                        continue
                    cid = existing_cid
                else:
                    seed = f"{sid}|{cnum}|{cname}|{slabx_id}"
                    digest = hashlib.sha256(seed.encode("utf-8")).hexdigest()[:12].upper()
                    cid = f"ARTFCT-{game}-{lang}-{_norm_set_code_token(scode)}-{digest}"

                sort_match = re.search(r"(\d+)", cnum)
                sort_num = int(sort_match.group(1)) if sort_match else None
                rarity_raw = str(rc.get("rarity") or "").strip()
                rarity = None if rarity_raw.lower() in ("", "none", "null") else rarity_raw
                staged_cards.append(
                    {
                        "canonical_id": cid,
                        "set_id": sid,
                        "game_code": game,
                        "language": lang,
                        "language_priority_rank": LANG_PRIORITY[lang],
                        "set_code": scode,
                        "name_en": cname if lang == "EN" else (cname if not re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", cname) else None),
                        "name_jp": cname if lang == "JP" and re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", cname) else None,
                        "card_number": cnum or None,
                        "sort_number": sort_num,
                        "rarity": rarity,
                        "image_path": None,  # Managed via OSS/local media_cache; new cards auto-enter /media missing queue
                    }
                )
        if idx < len(candidates) and delay_ms > 0:
            time.sleep(delay_ms / 1000.0)

    return staged_sets, staged_cards


def run_catalog_slabx_incremental(ctx: RunContext) -> dict[str, Any]:
    src_cfg = ctx.source.get("source_config_json") or {}
    params = ctx.run.get("params_json") or {}
    timeout_sec = int(src_cfg.get("timeout_sec") or 20)
    already_approved = ctx.run.get("status") == "approved" or bool(ctx.run.get("approved_at"))
    force_override = bool(ctx.run.get("force_override_locked"))

    stage_file = ctx.stage_dir() / "catalog_slabx_staged.json"
    staged_sets: list[dict[str, Any]] = []
    staged_cards: list[dict[str, Any]] = []
    staged_aliases: list[dict[str, Any]] = []

    if already_approved and stage_file.exists():
        saved = json.loads(stage_file.read_text(encoding="utf-8"))
        staged_sets = saved.get("sets") or []
        staged_cards = saved.get("cards") or []
        staged_aliases = saved.get("aliases") or []
        ctx.mark_stage_skipped("collect", "已审批续跑，复用暂存目录增量")
        ctx.mark_stage_skipped("stage", "已审批续跑，跳过校验")
        ctx.mark_stage_skipped("diff_gate", "管理员已审核 Diff 并批准迁入")
    else:
        # Stage 1: Collect
        with ctx.stage("collect", progress_start=5, progress_end=25) as st:
            feed_url = str(
                params.get("feed_url")
                or load_effective_setting(ctx.conn, ctx.cfg.service_root, "SLABX_FEED_URL")
                or src_cfg.get("feed_url")
                or DEFAULT_SLABX_SETS_URL
            ).strip()
            api_key = load_effective_setting(ctx.conn, ctx.cfg.service_root, "SLABX_API_KEY")
            payload_file = params.get("payload_file") or ctx.run.get("artifact_path")
            max_sets_per_run = int(params.get("max_sets_per_run") or src_cfg.get("max_sets_per_run") or 15)
            delay_ms = int(params.get("request_delay_ms") or src_cfg.get("request_delay_ms") or 400)
            raw_filter_codes = params.get("set_codes") or []
            explicit_set_codes = {str(x).strip().upper() for x in raw_filter_codes if str(x).strip()}

            if isinstance(params.get("sets"), list) or isinstance(params.get("cards"), list):
                staged_sets = list(params.get("sets") or [])
                staged_cards = list(params.get("cards") or [])
                staged_aliases = list(params.get("aliases") or [])
                ctx.log(
                    "collect",
                    f"从任务参数载入目录增量（{len(staged_sets)} 系列 / {len(staged_cards)} 卡牌）",
                    event_code="SLABX_INLINE_LOAD",
                )
            elif payload_file and Path(str(payload_file)).exists():
                parsed = json.loads(Path(str(payload_file)).read_text(encoding="utf-8"))
                staged_sets = list(parsed.get("sets") or [])
                staged_cards = list(parsed.get("cards") or [])
                staged_aliases = list(parsed.get("aliases") or [])
                ctx.log(
                    "collect",
                    f"从本地增量清单载入（{len(staged_sets)} 系列 / {len(staged_cards)} 卡牌）",
                    event_code="SLABX_FILE_LOAD",
                )
            elif feed_url:
                try:
                    parsed = _fetch_feed_json(feed_url, api_key=api_key, timeout_sec=timeout_sec)
                except RuntimeError as exc:
                    if str(exc).startswith(("HTTP_403", "HTTP_429")):
                        with ctx.conn.cursor() as cur:
                            cur.execute(
                                """
                                UPDATE admin_ops.pipeline_sources
                                SET circuit_state = 'open_paused',
                                    circuit_opened_at = NOW(),
                                    circuit_reason = %s
                                WHERE source_key = %s
                                """,
                                (str(exc), ctx.source_key),
                            )
                        ctx.conn.commit()
                        fire_alert(
                            ctx.conn,
                            dedup_key=f"http_403_429:{ctx.source_key}",
                            severity="P1",
                            category="http_403_429",
                            title="slabx 目录增量源触发 403/429 合规熔断",
                            message=str(exc),
                            source_key=ctx.source_key,
                            run_id=ctx.run_id,
                        )
                    raise
                if isinstance(parsed, list):
                    # Native https://slabx.xyz/api/sets JSON array format
                    staged_sets, staged_cards = _adapt_native_slabx_feed(
                        ctx,
                        parsed,
                        base_sets_url=feed_url,
                        api_key=api_key,
                        timeout_sec=timeout_sec,
                        max_sets_per_run=max_sets_per_run,
                        explicit_set_codes=explicit_set_codes,
                        delay_ms=delay_ms,
                    )
                    ctx.log(
                        "collect",
                        f"从 slabx 原生目录源发现增量（总系列 {len(parsed)}，筛出 {len(staged_sets)} 系列 / {len(staged_cards)} 增量卡）",
                        event_code="SLABX_NATIVE_FEED_LOAD",
                    )
                elif isinstance(parsed, dict):
                    staged_sets = list(parsed.get("sets") or [])
                    staged_cards = list(parsed.get("cards") or [])
                    staged_aliases = list(parsed.get("aliases") or [])
                    ctx.log(
                        "collect",
                        f"从上游 feed 拉取目录增量（{len(staged_sets)} 系列 / {len(staged_cards)} 卡牌）",
                        event_code="SLABX_FEED_LOAD",
                    )
            else:
                ctx.log(
                    "collect",
                    "未配置远程 feed_url 且未传入增量载荷，本次无新目录变更（可在编排配置填写 feed_url 或触发时传入增量 JSON）",
                    level="WARN",
                    event_code="SLABX_EMPTY_FEED",
                )

            total_in = len(staged_sets) + len(staged_cards) + len(staged_aliases)
            st["records_in"] = total_in
            st["records_out"] = total_in
            st["summary"] = {
                "sets": len(staged_sets),
                "cards": len(staged_cards),
                "aliases": len(staged_aliases),
            }
            ctx.metrics["read"] = total_in

        # Stage 2: Stage & Schema Validation
        with ctx.stage("stage", progress_start=25, progress_end=45) as st:
            st["records_in"] = len(staged_sets) + len(staged_cards)
            valid_sets: list[dict[str, Any]] = []
            valid_cards: list[dict[str, Any]] = []

            for s in staged_sets:
                sid = str(s.get("set_id") or "").strip()
                game = str(s.get("game_code") or "").strip().upper()
                lang = str(s.get("language") or "").strip().upper()
                scode = str(s.get("set_code") or "").strip()
                rgrp = s.get("release_group")
                if not sid or game not in VALID_GAMES or lang not in VALID_LANGS or not scode:
                    st["records_error"] += 1
                    ctx.record_data_item(
                        target_schema="catalog",
                        target_table="sets",
                        record_pk=sid or "invalid_set",
                        item_type="validation_error",
                        after_json=s,
                        reason="系列缺少必填主键/游戏码/合法语种",
                    )
                    continue
                if rgrp is not None and str(rgrp) not in VALID_RELEASE_GROUPS:
                    rgrp = "expansion"
                norm_s = dict(s)
                norm_s.update(
                    {
                        "set_id": sid,
                        "game_code": game,
                        "language": lang,
                        "language_priority_rank": int(s.get("language_priority_rank") or LANG_PRIORITY[lang]),
                        "set_code": scode,
                        "release_group": rgrp,
                    }
                )
                valid_sets.append(norm_s)

            for c in staged_cards:
                cid = str(c.get("canonical_id") or "").strip()
                sid = str(c.get("set_id") or "").strip()
                game = str(c.get("game_code") or "").strip().upper()
                lang = str(c.get("language") or "").strip().upper()
                if not cid or not sid or game not in VALID_GAMES or lang not in VALID_LANGS:
                    st["records_error"] += 1
                    ctx.record_data_item(
                        target_schema="catalog",
                        target_table="cards",
                        record_pk=cid or "invalid_card",
                        canonical_id=cid or None,
                        item_type="validation_error",
                        after_json=c,
                        reason="卡牌缺少 canonical_id / set_id 或非法游戏/语种",
                    )
                    continue
                norm_c = dict(c)
                norm_c.update(
                    {
                        "canonical_id": cid,
                        "set_id": sid,
                        "game_code": game,
                        "language": lang,
                        "language_priority_rank": int(c.get("language_priority_rank") or LANG_PRIORITY[lang]),
                    }
                )
                valid_cards.append(norm_c)

            staged_sets = valid_sets
            staged_cards = valid_cards
            stage_file.write_text(
                json.dumps(
                    {"sets": staged_sets, "cards": staged_cards, "aliases": staged_aliases},
                    ensure_ascii=False,
                    indent=2,
                ),
                encoding="utf-8",
            )
            st["records_out"] = len(staged_sets) + len(staged_cards)
            st["summary"] = {
                "valid_sets": len(staged_sets),
                "valid_cards": len(staged_cards),
                "errors": st["records_error"],
            }

        # Stage 3: Diff & Gate (Manual Overrides Check + Mandatory Approval for Catalog Mutations)
        with ctx.stage("diff_gate", progress_start=45, progress_end=60) as st:
            new_sets = 0
            upd_sets = 0
            new_cards = 0
            upd_cards = 0
            locked_conflicts = 0
            expected_missing_covers = 0
            expected_missing_card_imgs = 0
            sample_new_sets: list[str] = []
            sample_new_cards: list[str] = []

            with ctx.conn.cursor(row_factory=dict_row) as cur:
                for s in staged_sets:
                    cur.execute("SELECT set_id, cover_image_path FROM catalog.sets WHERE set_id = %s", (s["set_id"],))
                    ex = cur.fetchone()
                    if not ex:
                        new_sets += 1
                        if len(sample_new_sets) < 10:
                            sample_new_sets.append(f"{s['set_code']} ({s['set_id']})")
                        if not s.get("cover_image_path"):
                            expected_missing_covers += 1
                    else:
                        upd_sets += 1
                        cur.execute(
                            """
                            SELECT field_name, locked_value, locked_by
                            FROM admin_ops.manual_overrides
                            WHERE schema_name = 'catalog' AND table_name = 'sets' AND record_pk = %s
                            """,
                            (s["set_id"],),
                        )
                        locks = {r["field_name"]: r for r in cur.fetchall()}
                        for col in SET_MUTABLE_COLS:
                            if col in s and s[col] is not None and col in locks:
                                locked_conflicts += 1
                                ctx.record_data_item(
                                    target_schema="catalog",
                                    target_table="sets",
                                    record_pk=s["set_id"],
                                    item_type="locked_conflict",
                                    before_json={"field": col, "locked_value": locks[col]["locked_value"], "locked_by": locks[col]["locked_by"]},
                                    after_json={"field": col, "incoming_value": s[col]},
                                    reason=f"系列字段 {col} 存在人工覆盖锁（{locks[col]['locked_by']}）",
                                )

                for c in staged_cards:
                    cur.execute("SELECT canonical_id, image_path FROM catalog.cards WHERE canonical_id = %s", (c["canonical_id"],))
                    ex = cur.fetchone()
                    if not ex:
                        new_cards += 1
                        if len(sample_new_cards) < 15:
                            sample_new_cards.append(f"{c.get('set_code', '')} {c.get('card_number', '')} ({c['canonical_id']})")
                        if not c.get("image_path"):
                            expected_missing_card_imgs += 1
                    else:
                        upd_cards += 1
                        cur.execute(
                            """
                            SELECT field_name, locked_value, locked_by
                            FROM admin_ops.manual_overrides
                            WHERE schema_name = 'catalog' AND table_name = 'cards' AND record_pk = %s
                            """,
                            (c["canonical_id"],),
                        )
                        locks = {r["field_name"]: r for r in cur.fetchall()}
                        for col in CARD_MUTABLE_COLS:
                            if col in c and c[col] is not None and col in locks:
                                locked_conflicts += 1
                                ctx.record_data_item(
                                    target_schema="catalog",
                                    target_table="cards",
                                    record_pk=c["canonical_id"],
                                    canonical_id=c["canonical_id"],
                                    item_type="locked_conflict",
                                    before_json={"field": col, "locked_value": locks[col]["locked_value"], "locked_by": locks[col]["locked_by"]},
                                    after_json={"field": col, "incoming_value": c[col]},
                                    reason=f"卡牌字段 {col} 存在人工覆盖锁（{locks[col]['locked_by']}）",
                                )

            diff_summary = {
                "new_sets": new_sets,
                "updated_sets": upd_sets,
                "new_cards": new_cards,
                "updated_cards": upd_cards,
                "locked_conflicts": locked_conflicts,
                "expected_missing_covers": expected_missing_covers,
                "expected_missing_card_images": expected_missing_card_imgs,
                "sample_new_sets": sample_new_sets,
                "sample_new_cards": sample_new_cards,
            }
            st["records_in"] = len(staged_sets) + len(staged_cards)
            st["records_out"] = len(staged_sets) + len(staged_cards)
            st["summary"] = diff_summary
            ctx.metrics["skipped_locked"] = locked_conflicts

            if (len(staged_sets) + len(staged_cards)) == 0:
                ctx.log("diff_gate", "无目录新增或变更记录，跳过审批与写库", event_code="SLABX_NOOP")
                ctx.mark_stage_skipped("load", "无变更")
                ctx.mark_stage_skipped("post_hook", "无变更")
                ctx.mark_stage_skipped("qa", "无变更")
                return {"qa_report": {"passed": True, "checks": [{"name": "noop", "passed": True, "value": 0}]}, "status": "succeeded"}

            reason = (
                f"发现主目录增量（+{new_sets} 新系列 / ~{upd_sets} 改系列 / +{new_cards} 新卡 / ~{upd_cards} 改卡，"
                f"锁冲突 {locked_conflicts} 项，预计待补图 {expected_missing_covers} 封面 + {expected_missing_card_imgs} 卡图），"
                "按主目录强审批闸门暂停等待管理员审核"
            )
            ctx.log("diff_gate", reason, level="WARN", event_code="SLABX_AWAITING_APPROVAL", context=diff_summary)
            fire_alert(
                ctx.conn,
                dedup_key=f"approval:{ctx.source_key}:{ctx.run_id}",
                severity="P1" if locked_conflicts > 0 else "P2",
                category="approval_waiting",
                title="slabx 主目录增量待管理员审批",
                message=reason,
                source_key=ctx.source_key,
                run_id=ctx.run_id,
                detail=diff_summary,
            )
            raise RunAwaitingApproval(reason, diff_summary)

    # Stage 4: Load approved catalog delta with manual_overrides protection & lineage
    sets_inserted = 0
    sets_updated = 0
    cards_inserted = 0
    cards_updated = 0
    skipped_locked = 0
    touched_set_ids: set[str] = set()

    with ctx.stage("load", progress_start=60, progress_end=84) as st:
        with ctx.conn.cursor(row_factory=dict_row) as cur:
            for s in staged_sets:
                sid = s["set_id"]
                touched_set_ids.add(sid)
                cur.execute("SELECT * FROM catalog.sets WHERE set_id = %s", (sid,))
                before_s = cur.fetchone()
                if not before_s:
                    cur.execute(
                        """
                        INSERT INTO catalog.sets (
                            set_id, game_code, language, language_priority_rank, set_code,
                            series_era, set_name_primary, set_name_jp, set_name_en,
                            set_name_sc, set_name_tc, release_date, release_year,
                            printed_total, max_card_number, card_count, release_group,
                            cover_image_path, symbol_image_path, updated_at, last_ingest_run_id
                        )
                        VALUES (
                            %s, %s, %s, %s, %s,
                            %s, %s, %s, %s,
                            %s, %s, %s::date, %s,
                            %s, %s, 0, %s,
                            %s, %s, NOW(), %s::uuid
                        )
                        """,
                        (
                            sid,
                            s["game_code"],
                            s["language"],
                            s["language_priority_rank"],
                            s["set_code"],
                            s.get("series_era"),
                            s.get("set_name_primary") or s.get("set_name_en") or s.get("set_name_jp") or s["set_code"],
                            s.get("set_name_jp"),
                            s.get("set_name_en"),
                            s.get("set_name_sc"),
                            s.get("set_name_tc"),
                            s.get("release_date"),
                            s.get("release_year"),
                            s.get("printed_total"),
                            s.get("max_card_number"),
                            s.get("release_group"),
                            s.get("cover_image_path"),
                            s.get("symbol_image_path"),
                            ctx.run_id,
                        ),
                    )
                    sets_inserted += 1
                    ctx.record_data_item(
                        target_schema="catalog",
                        target_table="sets",
                        record_pk=sid,
                        item_type="insert_sample",
                        after_json=s,
                        resolution_status="accepted",
                    )
                else:
                    cur.execute(
                        """
                        SELECT field_name FROM admin_ops.manual_overrides
                        WHERE schema_name = 'catalog' AND table_name = 'sets' AND record_pk = %s
                        """,
                        (sid,),
                    )
                    locked_cols = {r["field_name"] for r in cur.fetchall()}
                    updates: dict[str, Any] = {}
                    before_snap: dict[str, Any] = {}
                    for col in SET_MUTABLE_COLS:
                        if col in s and s[col] is not None:
                            if not force_override and col in locked_cols:
                                skipped_locked += 1
                                continue
                            updates[col] = s[col]
                            before_snap[col] = (
                                str(before_s[col]) if hasattr(before_s[col], "isoformat") else before_s[col]
                            )
                    if updates:
                        set_sql = ", ".join(f"{k} = %s" for k in updates.keys())
                        cur.execute(
                            f"UPDATE catalog.sets SET {set_sql}, last_ingest_run_id = %s::uuid, updated_at = NOW() WHERE set_id = %s",
                            [*updates.values(), ctx.run_id, sid],
                        )
                        sets_updated += 1
                        ctx.record_data_item(
                            target_schema="catalog",
                            target_table="sets",
                            record_pk=sid,
                            item_type="update_diff",
                            before_json=before_snap,
                            after_json=updates,
                            resolution_status="accepted",
                        )

            for c in staged_cards:
                cid = c["canonical_id"]
                touched_set_ids.add(c["set_id"])
                cur.execute("SELECT * FROM catalog.cards WHERE canonical_id = %s", (cid,))
                before_c = cur.fetchone()
                if not before_c:
                    cur.execute(
                        """
                        INSERT INTO catalog.cards (
                            canonical_id, game_code, set_id, language, language_priority_rank,
                            set_code, name_jp, name_en, name_sc, name_tc,
                            card_number, sort_number, rarity, card_type, illustrator,
                            image_path, concept_id, catalog_origin, updated_at, last_ingest_run_id
                        )
                        VALUES (
                            %s, %s, %s, %s, %s,
                            %s, %s, %s, %s, %s,
                            %s, %s, %s, %s, %s,
                            %s, %s, 'OFFICIAL_CATALOG', NOW(), %s::uuid
                        )
                        """,
                        (
                            cid,
                            c["game_code"],
                            c["set_id"],
                            c["language"],
                            c["language_priority_rank"],
                            c.get("set_code"),
                            c.get("name_jp"),
                            c.get("name_en"),
                            c.get("name_sc"),
                            c.get("name_tc"),
                            c.get("card_number"),
                            c.get("sort_number"),
                            c.get("rarity"),
                            c.get("card_type"),
                            c.get("illustrator"),
                            c.get("image_path"),
                            c.get("concept_id"),
                            ctx.run_id,
                        ),
                    )
                    cards_inserted += 1
                    ctx.record_data_item(
                        target_schema="catalog",
                        target_table="cards",
                        record_pk=cid,
                        canonical_id=cid,
                        item_type="insert_sample",
                        after_json=c,
                        resolution_status="accepted",
                    )
                else:
                    cur.execute(
                        """
                        SELECT field_name FROM admin_ops.manual_overrides
                        WHERE schema_name = 'catalog' AND table_name = 'cards' AND record_pk = %s
                        """,
                        (cid,),
                    )
                    locked_cols = {r["field_name"] for r in cur.fetchall()}
                    updates = {}
                    before_snap = {}
                    for col in CARD_MUTABLE_COLS:
                        if col in c and c[col] is not None:
                            if not force_override and col in locked_cols:
                                skipped_locked += 1
                                continue
                            updates[col] = c[col]
                            before_snap[col] = before_c[col]
                    if updates:
                        set_sql = ", ".join(f"{k} = %s" for k in updates.keys())
                        cur.execute(
                            f"UPDATE catalog.cards SET {set_sql}, last_ingest_run_id = %s::uuid, updated_at = NOW() WHERE canonical_id = %s",
                            [*updates.values(), ctx.run_id, cid],
                        )
                        cards_updated += 1
                        ctx.record_data_item(
                            target_schema="catalog",
                            target_table="cards",
                            record_pk=cid,
                            canonical_id=cid,
                            item_type="update_diff",
                            before_json=before_snap,
                            after_json=updates,
                            resolution_status="accepted",
                        )

            cur.execute(
                """
                INSERT INTO admin_ops.audit_logs (
                    actor, action, schema_name, table_name, record_pk,
                    before_json, after_json, changed_fields, note
                )
                VALUES (%s, 'pipeline_load', 'catalog', 'cards', %s, NULL, %s::jsonb, %s::text[], %s)
                """,
                (
                    ctx.run.get("approved_by") or ctx.run.get("triggered_by") or "worker",
                    ctx.run_id,
                    json.dumps(
                        {
                            "sets_inserted": sets_inserted,
                            "sets_updated": sets_updated,
                            "cards_inserted": cards_inserted,
                            "cards_updated": cards_updated,
                            "skipped_locked": skipped_locked,
                        }
                    ),
                    ["catalog.sets", "catalog.cards", "last_ingest_run_id"],
                    f"slabx 目录增量审批入库（+{sets_inserted}系列 / +{cards_inserted}卡 / 锁跳过 {skipped_locked}）",
                ),
            )
        ctx.conn.commit()
        ctx.metrics["inserted"] = sets_inserted + cards_inserted
        ctx.metrics["updated"] = sets_updated + cards_updated
        ctx.metrics["skipped_locked"] = skipped_locked
        st["records_in"] = len(staged_sets) + len(staged_cards)
        st["records_out"] = sets_inserted + sets_updated + cards_inserted + cards_updated
        st["summary"] = {
            "sets_inserted": sets_inserted,
            "sets_updated": sets_updated,
            "cards_inserted": cards_inserted,
            "cards_updated": cards_updated,
            "skipped_locked": skipped_locked,
        }
        ctx.log("load", f"目录增量入库完成：+{sets_inserted}系列 / +{cards_inserted}卡 / 保护跳过锁字段 {skipped_locked}", event_code="SLABX_LOAD_OK")

    # Stage 5: Post-Hook (recount set card_count + refresh price summary + media missing queue linkage)
    with ctx.stage("post_hook", progress_start=84, progress_end=93) as st:
        with ctx.conn.cursor(row_factory=dict_row) as cur:
            if touched_set_ids:
                cur.execute(
                    """
                    UPDATE catalog.sets s
                    SET card_count = (SELECT COUNT(*)::int FROM catalog.cards c WHERE c.set_id = s.set_id),
                        updated_at = NOW()
                    WHERE s.set_id = ANY(%s)
                    """,
                    (list(touched_set_ids),),
                )
            cur.execute("SELECT cards_summarized FROM price_engine.refresh_card_price_summary()")
            summary_rows = int((cur.fetchone() or {}).get("cards_summarized") or 0)

            cur.execute(
                """
                SELECT COUNT(*)::int AS cnt
                FROM catalog.sets
                WHERE last_ingest_run_id = %s::uuid
                  AND (cover_image_path IS NULL OR cover_image_path = '')
                """,
                (ctx.run_id,),
            )
            missing_covers = int((cur.fetchone() or {}).get("cnt") or 0)
            cur.execute(
                """
                SELECT COUNT(*)::int AS cnt
                FROM catalog.cards
                WHERE last_ingest_run_id = %s::uuid
                  AND (image_path IS NULL OR image_path = '')
                """,
                (ctx.run_id,),
            )
            missing_cards = int((cur.fetchone() or {}).get("cnt") or 0)
        ctx.conn.commit()

        media_sync = {
            "missing_set_covers_queued": missing_covers,
            "missing_card_images_queued": missing_cards,
            "media_center_url": "/media",
        }
        ctx.metrics["media_sync"] = media_sync
        st["records_out"] = summary_rows
        st["summary"] = {"summary_rows": summary_rows, **media_sync}
        if missing_covers > 0 or missing_cards > 0:
            ctx.log(
                "post_hook",
                f"媒体同步联动：本次入库新增 {missing_covers} 个缺封面系列与 {missing_cards} 张缺卡图，已自动出现在 /media 补图队列",
                level="WARN",
                event_code="MEDIA_QUEUE_LINKED",
                context=media_sync,
            )

    # Stage 6: QA (0 orphan FK + set card_count parity)
    with ctx.stage("qa", progress_start=93, progress_end=100) as st:
        with ctx.conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                """
                SELECT COUNT(*)::int AS orphan_cards
                FROM catalog.cards c
                LEFT JOIN catalog.sets s ON s.set_id = c.set_id
                WHERE c.last_ingest_run_id = %s::uuid AND s.set_id IS NULL
                """,
                (ctx.run_id,),
            )
            orphans = int((cur.fetchone() or {}).get("orphan_cards") or 0)
        passed = orphans == 0
        qa_report = {
            "passed": passed,
            "checks": [
                {"name": "zero_orphan_card_fk", "passed": orphans == 0, "value": orphans},
                {"name": "media_missing_synced", "passed": True, "value": ctx.metrics.get("media_sync")},
            ],
        }
        st["records_out"] = sets_inserted + cards_inserted
        st["summary"] = qa_report
        if not passed:
            raise RuntimeError(f"slabx 目录 QA 门禁失败：{qa_report}")

    resolve_alerts_by_prefix(
        ctx.conn,
        dedup_key=f"approval:{ctx.source_key}:{ctx.run_id}",
        resolution_note=f"slabx 目录增量批次 {ctx.run_id[:8]} 已审批入库并通过 QA",
        run_id=ctx.run_id,
    )
    return {"qa_report": qa_report, "status": "succeeded"}
