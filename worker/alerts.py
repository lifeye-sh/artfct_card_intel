from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from typing import Any

import psycopg
from psycopg.rows import dict_row

SEVERITY_RANK = {"P0": 0, "P1": 1, "P2": 2}


def _severity_allows(channel_min: str, event_severity: str) -> bool:
    return SEVERITY_RANK.get(event_severity, 2) <= SEVERITY_RANK.get(channel_min, 1)


def _feishu_sign(timestamp_sec: str, secret: str) -> str:
    string_to_sign = f"{timestamp_sec}\n{secret}".encode("utf-8")
    hmac_code = hmac.new(string_to_sign, digestmod=hashlib.sha256).digest()
    return base64.b64encode(hmac_code).decode("utf-8")


def build_webhook_payload(
    channel_type: str,
    *,
    severity: str,
    category: str,
    title: str,
    message: str,
    source_key: str | None = None,
    run_id: str | None = None,
    resolved: bool = False,
    detail: dict[str, Any] | None = None,
    signing_secret: str | None = None,
) -> dict[str, Any]:
    now_iso = datetime.now(timezone.utc).isoformat()
    status_label = "已恢复 RESOLVED" if resolved else f"告警 {severity}"
    detail_lines = [
        f"- 状态：{status_label}",
        f"- 分类：`{category}`",
    ]
    if source_key:
        detail_lines.append(f"- 数据源：`{source_key}`")
    if run_id:
        detail_lines.append(f"- 批次 ID：`{run_id}`")
    detail_lines.append(f"- 详情：{message}")
    detail_lines.append(f"- 时间：{now_iso}")
    md_body = "\n".join(detail_lines)

    if channel_type == "feishu":
        template_color = "green" if resolved else ("red" if severity == "P0" else "orange" if severity == "P1" else "blue")
        payload: dict[str, Any] = {
            "msg_type": "interactive",
            "card": {
                "config": {"wide_screen_mode": True},
                "header": {
                    "template": template_color,
                    "title": {"tag": "plain_text", "content": f"[ARTFCT 卡库] {status_label} · {title}"},
                },
                "elements": [
                    {"tag": "div", "text": {"tag": "lark_md", "content": md_body}},
                ],
            },
        }
        if signing_secret:
            ts = str(int(time.time()))
            payload["timestamp"] = ts
            payload["sign"] = _feishu_sign(ts, signing_secret)
        return payload

    if channel_type == "wecom":
        color_tag = "info" if resolved else ("warning" if severity in ("P0", "P1") else "comment")
        wecom_md = (
            f"### <font color=\"{color_tag}\">[ARTFCT 卡库] {status_label}</font>\n"
            f"**{title}**\n"
            f"> 分类：`{category}`\n"
            + (f"> 数据源：`{source_key}`\n" if source_key else "")
            + (f"> 批次：`{run_id}`\n" if run_id else "")
            + f"> 说明：{message}\n"
            + f"> 时间：{now_iso}"
        )
        return {"msgtype": "markdown", "markdown": {"content": wecom_md}}

    if channel_type == "dingtalk":
        return {
            "msgtype": "markdown",
            "markdown": {
                "title": f"[ARTFCT] {status_label} · {title}",
                "text": f"### [ARTFCT 卡库] {status_label} · {title}\n\n{md_body}",
            },
        }

    if channel_type == "slack":
        return {"text": f"*[ARTFCT 卡库] {status_label} · {title}*\n{md_body}"}

    if channel_type == "discord":
        return {"content": f"**[ARTFCT 卡库] {status_label} · {title}**\n{md_body}"}

    # Generic JSON Webhook (custom_webhook & fallback)
    return {
        "event": "artfct.card_intel.alert.resolved" if resolved else "artfct.card_intel.alert.firing",
        "severity": severity,
        "resolved": resolved,
        "category": category,
        "title": title,
        "message": message,
        "source_key": source_key,
        "run_id": run_id,
        "detail": detail or {},
        "timestamp": now_iso,
    }


def send_webhook_request(
    *,
    endpoint_url: str,
    channel_type: str,
    payload: dict[str, Any],
    signing_secret: str | None = None,
    extra_headers: dict[str, str] | None = None,
    timeout_sec: int = 10,
) -> dict[str, Any]:
    raw_body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    headers = {
        "Content-Type": "application/json; charset=utf-8",
        "User-Agent": "ARTFCT-CardIntel-Worker/1.0",
    }
    if extra_headers:
        for k, v in extra_headers.items():
            if k and v is not None:
                headers[str(k)] = str(v)

    if signing_secret and channel_type == "custom_webhook":
        sig = hmac.new(signing_secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
        headers["X-ARTFCT-Signature-256"] = f"sha256={sig}"

    req = urllib.request.Request(endpoint_url, data=raw_body, headers=headers, method="POST")
    started = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            status = int(resp.getcode() or 200)
            body_preview = resp.read(512).decode("utf-8", errors="ignore")
            return {
                "ok": 200 <= status < 300,
                "status": status,
                "latency_ms": int((time.monotonic() - started) * 1000),
                "response_preview": body_preview,
            }
    except urllib.error.HTTPError as exc:
        body_preview = ""
        try:
            body_preview = exc.read(512).decode("utf-8", errors="ignore")
        except Exception:
            pass
        return {
            "ok": False,
            "status": exc.code,
            "latency_ms": int((time.monotonic() - started) * 1000),
            "error": f"HTTP {exc.code}: {body_preview or exc.reason}",
        }
    except Exception as exc:
        return {
            "ok": False,
            "status": 0,
            "latency_ms": int((time.monotonic() - started) * 1000),
            "error": str(exc),
        }


def dispatch_to_channels(
    conn: psycopg.Connection,
    *,
    severity: str,
    category: str,
    title: str,
    message: str,
    source_key: str | None = None,
    run_id: str | None = None,
    resolved: bool = False,
    detail: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """
            SELECT channel_id, name, channel_type, endpoint_url, signing_secret,
                   min_severity, notify_on_resolve, extra_headers_json
            FROM admin_ops.alert_channels
            WHERE enabled = TRUE
            ORDER BY channel_id ASC
            """
        )
        channels = cur.fetchall()

    deliveries: list[dict[str, Any]] = []
    for ch in channels:
        if not _severity_allows(ch["min_severity"], severity):
            continue
        if resolved and not ch["notify_on_resolve"]:
            continue
        payload = build_webhook_payload(
            ch["channel_type"],
            severity=severity,
            category=category,
            title=title,
            message=message,
            source_key=source_key,
            run_id=run_id,
            resolved=resolved,
            detail=detail,
            signing_secret=ch["signing_secret"],
        )
        res = send_webhook_request(
            endpoint_url=ch["endpoint_url"],
            channel_type=ch["channel_type"],
            payload=payload,
            signing_secret=ch["signing_secret"],
            extra_headers=ch["extra_headers_json"] if isinstance(ch["extra_headers_json"], dict) else None,
        )
        deliveries.append(
            {
                "channel_id": ch["channel_id"],
                "channel_name": ch["name"],
                "channel_type": ch["channel_type"],
                "resolved": resolved,
                "sent_at": datetime.now(timezone.utc).isoformat(),
                **res,
            }
        )
    return deliveries


def fire_alert(
    conn: psycopg.Connection,
    *,
    dedup_key: str,
    severity: str,
    category: str,
    title: str,
    message: str,
    source_key: str | None = None,
    run_id: str | None = None,
    detail: dict[str, Any] | None = None,
    cooldown_minutes: int = 60,
) -> int:
    """Create or deduplicate an alert event and push webhooks outside cooldown window."""
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """
            SELECT alert_id, last_notified_at, webhook_delivery_json
            FROM admin_ops.alert_events
            WHERE dedup_key = %s
              AND status IN ('firing', 'acknowledged')
            ORDER BY fired_at DESC
            LIMIT 1
            """,
            (dedup_key,),
        )
        existing = cur.fetchone()

        if existing:
            should_notify = False
            if existing["last_notified_at"] is None:
                should_notify = True
            else:
                age_sec = (datetime.now(timezone.utc) - existing["last_notified_at"]).total_seconds()
                should_notify = age_sec >= max(0, cooldown_minutes) * 60

            deliveries = list(existing["webhook_delivery_json"] or [])
            if should_notify:
                deliveries.extend(
                    dispatch_to_channels(
                        conn,
                        severity=severity,
                        category=category,
                        title=title,
                        message=message,
                        source_key=source_key,
                        run_id=run_id,
                        resolved=False,
                        detail=detail,
                    )
                )
                cur.execute(
                    """
                    UPDATE admin_ops.alert_events
                    SET severity = %s,
                        title = %s,
                        message = %s,
                        run_id = COALESCE(%s::uuid, run_id),
                        detail_json = %s::jsonb,
                        webhook_delivery_json = %s::jsonb,
                        last_notified_at = NOW()
                    WHERE alert_id = %s
                    """,
                    (
                        severity,
                        title,
                        message,
                        run_id,
                        json.dumps(detail or {}, ensure_ascii=False),
                        json.dumps(deliveries[-20:], ensure_ascii=False),
                        existing["alert_id"],
                    ),
                )
            else:
                cur.execute(
                    """
                    UPDATE admin_ops.alert_events
                    SET message = %s,
                        detail_json = %s::jsonb
                    WHERE alert_id = %s
                    """,
                    (
                        message,
                        json.dumps(detail or {}, ensure_ascii=False),
                        existing["alert_id"],
                    ),
                )
            conn.commit()
            return int(existing["alert_id"])

        deliveries = dispatch_to_channels(
            conn,
            severity=severity,
            category=category,
            title=title,
            message=message,
            source_key=source_key,
            run_id=run_id,
            resolved=False,
            detail=detail,
        )
        cur.execute(
            """
            INSERT INTO admin_ops.alert_events (
                dedup_key, severity, source_key, run_id, category,
                title, message, detail_json, status, webhook_delivery_json,
                fired_at, last_notified_at
            )
            VALUES (%s, %s, %s, %s::uuid, %s, %s, %s, %s::jsonb, 'firing', %s::jsonb, NOW(), NOW())
            RETURNING alert_id
            """,
            (
                dedup_key,
                severity,
                source_key,
                run_id,
                category,
                title,
                message,
                json.dumps(detail or {}, ensure_ascii=False),
                json.dumps(deliveries, ensure_ascii=False),
            ),
        )
        alert_id = int(cur.fetchone()["alert_id"])
        conn.commit()
        return alert_id


def resolve_alerts_by_prefix(
    conn: psycopg.Connection,
    *,
    dedup_key: str,
    resolution_note: str,
    run_id: str | None = None,
) -> int:
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """
            SELECT alert_id, severity, source_key, category, title, webhook_delivery_json
            FROM admin_ops.alert_events
            WHERE dedup_key = %s
              AND status IN ('firing', 'acknowledged')
            """,
            (dedup_key,),
        )
        rows = cur.fetchall()
        if not rows:
            return 0

        for row in rows:
            deliveries = list(row["webhook_delivery_json"] or [])
            deliveries.extend(
                dispatch_to_channels(
                    conn,
                    severity=row["severity"],
                    category=row["category"],
                    title=row["title"],
                    message=resolution_note,
                    source_key=row["source_key"],
                    run_id=run_id,
                    resolved=True,
                )
            )
            cur.execute(
                """
                UPDATE admin_ops.alert_events
                SET status = 'resolved',
                    resolved_at = NOW(),
                    webhook_delivery_json = %s::jsonb
                WHERE alert_id = %s
                """,
                (json.dumps(deliveries[-20:], ensure_ascii=False), row["alert_id"]),
            )
        conn.commit()
        return len(rows)
