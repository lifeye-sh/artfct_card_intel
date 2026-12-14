from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

import psycopg
from psycopg.rows import dict_row

from .alerts import fire_alert


def get_or_init_quota(
    conn: psycopg.Connection,
    *,
    provider: str,
    daily_limit: int,
) -> dict[str, Any]:
    today_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """
            INSERT INTO grading_intel.api_quota_ledger (provider, quota_date_utc, calls_used, daily_limit, updated_at)
            VALUES (%s, %s::date, 0, %s, NOW())
            ON CONFLICT (provider, quota_date_utc) DO NOTHING
            """,
            (provider, today_utc, max(1, int(daily_limit))),
        )
        cur.execute(
            """
            SELECT ledger_id, provider, quota_date_utc::text AS quota_date_utc,
                   calls_used, daily_limit
            FROM grading_intel.api_quota_ledger
            WHERE provider = %s AND quota_date_utc = %s::date
            """,
            (provider, today_utc),
        )
        row = cur.fetchone()
    conn.commit()
    return dict(row)


def check_and_consume_quota(
    conn: psycopg.Connection,
    *,
    provider: str,
    daily_limit: int,
    source_key: str,
    run_id: str,
    warn_pct: float = 80.0,
    stop_pct: float = 95.0,
    is_high_priority: bool = False,
    consume: int = 1,
) -> tuple[bool, dict[str, Any], str | None]:
    """Check 80%/95% quota thresholds, emit P2/P1 alerts, and reserve quota atomically."""
    today_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """
            INSERT INTO grading_intel.api_quota_ledger (provider, quota_date_utc, calls_used, daily_limit, updated_at)
            VALUES (%s, %s::date, 0, %s, NOW())
            ON CONFLICT (provider, quota_date_utc) DO NOTHING
            """,
            (provider, today_utc, max(1, int(daily_limit))),
        )
        cur.execute(
            """
            SELECT ledger_id, calls_used, daily_limit
            FROM grading_intel.api_quota_ledger
            WHERE provider = %s AND quota_date_utc = %s::date
            FOR UPDATE
            """,
            (provider, today_utc),
        )
        row = cur.fetchone()
        used = int(row["calls_used"])
        limit = max(1, int(row["daily_limit"]))
        pct_now = used / limit * 100.0

        if used + consume > limit:
            conn.commit()
            reason = f"{provider} 日配额已耗尽 ({used}/{limit})，停止请求"
            fire_alert(
                conn,
                dedup_key=f"quota:{provider}:exhausted:{today_utc}",
                severity="P1",
                category="quota_low",
                title=f"API 日配额耗尽 ({provider})",
                message=reason,
                source_key=source_key,
                run_id=run_id,
                detail={"provider": provider, "calls_used": used, "daily_limit": limit},
            )
            return False, {"calls_used": used, "daily_limit": limit, "pct": round(pct_now, 1)}, reason

        if pct_now >= stop_pct and not is_high_priority:
            conn.commit()
            reason = (
                f"{provider} 日配额已达 {pct_now:.1f}% ({used}/{limit} >= {stop_pct:.0f}%)，"
                "已暂停非高优队列并保留应急配额"
            )
            fire_alert(
                conn,
                dedup_key=f"quota:{provider}:95pct:{today_utc}",
                severity="P1",
                category="quota_low",
                title=f"API 配额触达 95% 保护线 ({provider})",
                message=reason,
                source_key=source_key,
                run_id=run_id,
                detail={"provider": provider, "calls_used": used, "daily_limit": limit, "pct": round(pct_now, 1)},
            )
            return False, {"calls_used": used, "daily_limit": limit, "pct": round(pct_now, 1)}, reason

        new_used = used + consume
        new_pct = new_used / limit * 100.0
        cur.execute(
            """
            UPDATE grading_intel.api_quota_ledger
            SET calls_used = %s, updated_at = NOW()
            WHERE ledger_id = %s
            """,
            (new_used, row["ledger_id"]),
        )
    conn.commit()

    if new_pct >= stop_pct:
        fire_alert(
            conn,
            dedup_key=f"quota:{provider}:95pct:{today_utc}",
            severity="P1",
            category="quota_low",
            title=f"API 配额触达 {stop_pct:.0f}% 保护线 ({provider})",
            message=f"{provider} 今日已使用 {new_used}/{limit} ({new_pct:.1f}%)，非高优队列将自动停止。",
            source_key=source_key,
            run_id=run_id,
            detail={"provider": provider, "calls_used": new_used, "daily_limit": limit, "pct": round(new_pct, 1)},
        )
    elif new_pct >= warn_pct:
        fire_alert(
            conn,
            dedup_key=f"quota:{provider}:80pct:{today_utc}",
            severity="P2",
            category="quota_low",
            title=f"API 配额达到 {warn_pct:.0f}% 预警线 ({provider})",
            message=f"{provider} 今日已使用 {new_used}/{limit} ({new_pct:.1f}%)。",
            source_key=source_key,
            run_id=run_id,
            detail={"provider": provider, "calls_used": new_used, "daily_limit": limit, "pct": round(new_pct, 1)},
        )

    return True, {"calls_used": new_used, "daily_limit": limit, "pct": round(new_pct, 1)}, None


def mark_quota_exhausted(
    conn: psycopg.Connection,
    *,
    provider: str,
    daily_limit: int,
    source_key: str,
    run_id: str,
    server_message: str = "",
) -> dict[str, Any]:
    """Immediately sync local quota ledger to 100% exhausted when upstream returns daily-quota 429."""
    today_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    limit_val = max(1, int(daily_limit))
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """
            INSERT INTO grading_intel.api_quota_ledger (provider, quota_date_utc, calls_used, daily_limit, updated_at)
            VALUES (%s, %s::date, %s, %s, NOW())
            ON CONFLICT (provider, quota_date_utc) DO UPDATE SET
                calls_used = GREATEST(grading_intel.api_quota_ledger.calls_used, grading_intel.api_quota_ledger.daily_limit),
                updated_at = NOW()
            RETURNING calls_used, daily_limit
            """,
            (provider, today_utc, limit_val, limit_val),
        )
        row = cur.fetchone()
    conn.commit()
    used = int(row["calls_used"]) if row else limit_val
    limit = max(1, int(row["daily_limit"])) if row else limit_val
    state = {
        "calls_used": used,
        "daily_limit": limit,
        "pct": round(used / limit * 100.0, 1),
        "server_synced": True,
    }
    fire_alert(
        conn,
        dedup_key=f"quota:{provider}:exhausted:{today_utc}",
        severity="P1",
        category="quota_low",
        title=f"API 服务端日配额已耗尽 ({provider})",
        message=(
            f"上游返回日配额耗尽（{server_message[:180] or 'HTTP 429 quota exceeded'}），"
            f"已将本地配额账本同步为 {used}/{limit} 并优雅停止本批次（UTC 00:00 重置后自动恢复）。"
        ),
        source_key=source_key,
        run_id=run_id,
        detail={**state, "server_message": server_message[:200]},
    )
    return state
