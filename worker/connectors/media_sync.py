from __future__ import annotations

import json
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from psycopg.rows import dict_row

from ..alerts import resolve_alerts_by_prefix
from ..pipeline_ctx import RunContext


def _warm_single_url(url: str, timeout_sec: int = 10) -> tuple[bool, str, int]:
    started = time.monotonic()
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "ARTFCT-CardIntel-CacheWarmer/1.0"},
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            _ = resp.read()
            layer = resp.headers.get("X-ARTFCT-Image-Cache") or "ok"
            ms = int((time.monotonic() - started) * 1000)
            return 200 <= resp.getcode() < 300, layer, ms
    except Exception as exc:
        ms = int((time.monotonic() - started) * 1000)
        return False, f"err:{str(exc)[:80]}", ms


def run_media_oss_sync_and_warm(ctx: RunContext) -> dict[str, Any]:
    src_cfg = ctx.source.get("source_config_json") or {}
    params = ctx.run.get("params_json") or {}

    dropin_subdir = str(src_cfg.get("dropin_subdir") or "media_oss_sync_and_warm")
    warm_sets_limit = int(params.get("warm_set_covers_limit") or src_cfg.get("warm_set_covers_limit") or 24)
    warm_cards_limit = int(params.get("warm_card_images_limit") or src_cfg.get("warm_card_images_limit") or 36)
    warm_web_base = str(params.get("warm_web_base") or src_cfg.get("warm_web_base") or "http://127.0.0.1:3100").rstrip("/")
    warm_app_base = str(params.get("warm_app_base") or src_cfg.get("warm_app_base") or "http://127.0.0.1:3000").rstrip("/")
    timeout_sec = int(src_cfg.get("timeout_sec") or 12)

    media_dropin = ctx.cfg.dropin_dir / dropin_subdir
    media_dropin.mkdir(parents=True, exist_ok=True)

    missing_sets_cnt = 0
    missing_cards_cnt = 0
    dropin_files: list[Path] = []
    warm_paths: list[str] = []

    # Stage 1: Collect missing stats, drop-in image files, and hot paths to prewarm
    with ctx.stage("collect", progress_start=5, progress_end=25) as st:
        dropin_files = [
            p
            for p in sorted(media_dropin.iterdir())
            if p.is_file() and p.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp")
        ]
        with ctx.conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                """
                SELECT COUNT(*) FILTER (WHERE cover_image_path IS NULL OR cover_image_path = '')::int AS missing_covers
                FROM catalog.sets
                """
            )
            missing_sets_cnt = int((cur.fetchone() or {}).get("missing_covers") or 0)
            cur.execute(
                """
                SELECT COUNT(*) FILTER (WHERE image_path IS NULL OR image_path = '')::int AS missing_cards
                FROM catalog.cards
                """
            )
            missing_cards_cnt = int((cur.fetchone() or {}).get("missing_cards") or 0)

            # High-priority set covers (flagship / latest release)
            cur.execute(
                """
                SELECT cover_image_path
                FROM catalog.sets
                WHERE cover_image_path IS NOT NULL AND cover_image_path <> ''
                ORDER BY COALESCE(flagship_priority, 0) DESC, release_year DESC NULLS LAST, card_count DESC
                LIMIT %s
                """,
                (warm_sets_limit,),
            )
            cover_paths = [str(r["cover_image_path"]) for r in cur.fetchall()]

            # High-priority card artworks (top priced cards)
            cur.execute(
                """
                SELECT c.image_path
                FROM catalog.cards c
                LEFT JOIN price_engine.card_price_summary s ON s.canonical_id = c.canonical_id
                WHERE c.image_path IS NOT NULL AND c.image_path <> ''
                ORDER BY COALESCE(s.reference_price_hkd, s.primary_graded_hkd, s.raw_nm_hkd, 0) DESC
                LIMIT %s
                """,
                (warm_cards_limit,),
            )
            card_paths = [str(r["image_path"]) for r in cur.fetchall()]

        # Deduplicate while keeping order
        seen: set[str] = set()
        for p in cover_paths + card_paths:
            if p not in seen:
                seen.add(p)
                warm_paths.append(p)

        st["records_in"] = len(dropin_files) + len(warm_paths)
        st["records_out"] = len(warm_paths)
        st["summary"] = {
            "missing_set_covers_total": missing_sets_cnt,
            "missing_card_images_total": missing_cards_cnt,
            "dropin_images_found": len(dropin_files),
            "warm_targets_selected": len(warm_paths),
        }
        ctx.metrics["read"] = len(warm_paths)
        ctx.metrics["missing_set_covers_total"] = missing_sets_cnt
        ctx.metrics["missing_card_images_total"] = missing_cards_cnt
        ctx.log(
            "collect",
            f"媒体巡检：库内缺封面 {missing_sets_cnt} 套 / 缺卡图 {missing_cards_cnt} 张；发现待补投递图 {len(dropin_files)} 张，选定 {len(warm_paths)} 张热门图预热双端缓存",
            event_code="MEDIA_SCAN_OK",
        )

    # Stage 2 & 3: Match drop-in files against missing set_code / canonical_id
    matched_dropins: list[dict[str, Any]] = []
    with ctx.stage("stage", progress_start=25, progress_end=40) as st:
        if dropin_files:
            with ctx.conn.cursor(row_factory=dict_row) as cur:
                for f in dropin_files:
                    stem = f.stem.strip()
                    cur.execute(
                        """
                        SELECT set_id, set_code FROM catalog.sets
                        WHERE LOWER(set_code) = LOWER(%s) OR LOWER(set_id) = LOWER(%s)
                        LIMIT 1
                        """,
                        (stem, stem),
                    )
                    s_hit = cur.fetchone()
                    if s_hit:
                        matched_dropins.append({"file": f, "target_type": "set_cover", "target_id": s_hit["set_id"]})
                        continue
                    cur.execute(
                        "SELECT canonical_id FROM catalog.cards WHERE LOWER(canonical_id) = LOWER(%s) LIMIT 1",
                        (stem,),
                    )
                    c_hit = cur.fetchone()
                    if c_hit:
                        matched_dropins.append({"file": f, "target_type": "card", "target_id": c_hit["canonical_id"]})
        st["records_in"] = len(dropin_files)
        st["records_out"] = len(matched_dropins)
        st["summary"] = {"matched_dropin_files": len(matched_dropins)}

    with ctx.stage("diff_gate", progress_start=40, progress_end=50) as st:
        st["records_in"] = len(matched_dropins) + len(warm_paths)
        st["records_out"] = len(matched_dropins) + len(warm_paths)
        st["summary"] = {"dropin_ready": len(matched_dropins), "warm_ready": len(warm_paths)}

    # Stage 4: Record any matched drop-in files (Note: actual OSS upload uses admin /media or configured OSS pipeline)
    with ctx.stage("load", progress_start=50, progress_end=60) as st:
        if matched_dropins:
            for m in matched_dropins:
                ctx.record_data_item(
                    target_schema="catalog",
                    target_table="sets" if m["target_type"] == "set_cover" else "cards",
                    record_pk=str(m["target_id"]),
                    canonical_id=str(m["target_id"]) if m["target_type"] == "card" else None,
                    item_type="insert_sample",
                    after_json={"file": m["file"].name, "target_type": m["target_type"]},
                    reason="本地投递图已自动匹配目标主键，可经 /media 批量转 WebP 上传 OSS",
                    resolution_status="pending",
                )
        st["records_out"] = len(matched_dropins)
        st["summary"] = {"matched_for_media_upload": len(matched_dropins)}

    # Stage 5: Post-Hook — Prewarm Web (:3100) and App (:3000) 4-tier local image caches
    web_ok = 0
    web_fail = 0
    app_ok = 0
    app_fail = 0
    layer_counts: dict[str, int] = {}
    latencies: list[int] = []

    with ctx.stage("post_hook", progress_start=60, progress_end=92) as st:
        total_w = max(1, len(warm_paths))
        for idx, rel_path in enumerate(warm_paths, start=1):
            ctx.renew_lease_and_check_cancel(progress_pct=60 + int(idx / total_w * 30))
            q_path = urllib.parse.quote(rel_path, safe="")

            ok_w, layer_w, ms_w = _warm_single_url(f"{warm_web_base}/api/v1/image?path={q_path}", timeout_sec=timeout_sec)
            if ok_w:
                web_ok += 1
                latencies.append(ms_w)
                layer_counts[f"web:{layer_w}"] = layer_counts.get(f"web:{layer_w}", 0) + 1
            else:
                web_fail += 1

            if warm_app_base:
                ok_a, layer_a, ms_a = _warm_single_url(
                    f"{warm_app_base}/api/catalog/image?path={q_path}", timeout_sec=timeout_sec
                )
                if ok_a:
                    app_ok += 1
                    layer_counts[f"app:{layer_a.split(';')[0]}"] = layer_counts.get(f"app:{layer_a.split(';')[0]}", 0) + 1
                else:
                    app_fail += 1

        avg_ms = int(sum(latencies) / len(latencies)) if latencies else 0
        warm_summary = {
            "targets": len(warm_paths),
            "web_warmed": web_ok,
            "web_failed": web_fail,
            "app_warmed": app_ok,
            "app_failed": app_fail,
            "avg_web_ms": avg_ms,
            "cache_layers": layer_counts,
        }
        ctx.metrics["warm_summary"] = warm_summary
        ctx.metrics["inserted"] = web_ok + app_ok
        st["records_in"] = len(warm_paths)
        st["records_out"] = web_ok
        st["records_error"] = web_fail
        st["summary"] = warm_summary
        ctx.log(
            "post_hook",
            f"双端 4 级图片缓存预热完成：Web {web_ok}/{len(warm_paths)}（均耗 {avg_ms}ms），App {app_ok}/{len(warm_paths)}",
            event_code="MEDIA_CACHE_WARMED",
            context=warm_summary,
        )

    # Stage 6: QA
    with ctx.stage("qa", progress_start=92, progress_end=100) as st:
        passed = len(warm_paths) == 0 or web_ok > 0
        qa_report = {
            "passed": passed,
            "checks": [
                {"name": "web_cache_warmed", "passed": passed, "value": f"{web_ok}/{len(warm_paths)}"},
                {"name": "app_cache_warmed", "passed": True, "value": f"{app_ok}/{len(warm_paths)}"},
                {"name": "missing_covers_tracked", "passed": True, "value": missing_sets_cnt},
            ],
        }
        st["summary"] = qa_report
        if not passed:
            raise RuntimeError(f"媒体缓存预热 QA 未通过（Web 成功 0/{len(warm_paths)}）")

    resolve_alerts_by_prefix(ctx.conn, dedup_key=f"sla:{ctx.source_key}", resolution_note="媒体巡检与缓存预热完成", run_id=ctx.run_id)
    return {"qa_report": qa_report, "status": "succeeded"}
