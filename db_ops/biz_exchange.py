"""Business-level filtered CSV / JSONL export & dry-run preflight/commit import for 4 core entities."""
from __future__ import annotations

import csv
import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import psycopg
from psycopg.rows import dict_row

from .constants import resolve_db_ops_dir, resolve_service_root
from .crypto import sha256_file
from .job_tracker import JobTracker

VALID_BIZ_ENTITIES: tuple[str, ...] = (
    "cards",
    "search_aliases",
    "manual_overrides",
    "partner_store_sales",
)

CARDS_EDITABLE_FIELDS: tuple[str, ...] = (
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

CARDS_EXPORT_FIELDS: tuple[str, ...] = (
    "canonical_id",
    "game_code",
    "language",
    "set_id",
    "set_code",
    "set_name_tc",
    "release_year",
    "card_number",
    "sort_number",
    "name_tc",
    "name_jp",
    "name_en",
    "name_sc",
    "rarity",
    "card_type",
    "illustrator",
    "image_path",
    "concept_id",
    "catalog_origin",
    "updated_at",
)

ALIASES_EXPORT_FIELDS: tuple[str, ...] = (
    "alias_id",
    "game_code",
    "target_type",
    "canonical_id",
    "national_dex",
    "alias_text",
    "alias_norm",
    "alias_type",
    "language",
)

OVERRIDES_EXPORT_FIELDS: tuple[str, ...] = (
    "schema_name",
    "table_name",
    "record_pk",
    "field_name",
    "locked_value",
    "locked_by",
    "locked_at",
    "lock_reason",
)

# Strict anonymity redline: NEVER expose partner_stores.store_name
PARTNER_SALES_EXPORT_FIELDS: tuple[str, ...] = (
    "partner_sale_id",
    "canonical_id",
    "variant_id",
    "store_hash",
    "store_type",
    "region_code",
    "channel",
    "sold_at",
    "price_original",
    "currency",
    "fx_rate_to_usd",
    "price_usd",
    "condition_type",
    "raw_condition",
    "grading_company",
    "grade",
    "is_outlier",
    "verification_tier",
)


def _utc_stamp() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")


def _norm_cell(val: Any) -> Any:
    if isinstance(val, datetime):
        return val.isoformat()
    return val


def _anonymize_store_id(store_id: str) -> str:
    return "shop_" + hashlib.sha256(f"artfct-partner-anon-v1:{store_id}".encode("utf-8")).hexdigest()[:12]


def _write_records(records: list[dict[str, Any]], fieldnames: tuple[str, ...], out_path: Path, fmt: str) -> None:
    tmp_path = out_path.with_suffix(out_path.suffix + ".tmp")
    if fmt == "jsonl":
        with tmp_path.open("w", encoding="utf-8", newline="\n") as f:
            for r in records:
                f.write(json.dumps({k: _norm_cell(r.get(k)) for k in fieldnames}, ensure_ascii=False, default=str) + "\n")
    elif fmt == "csv":
        # UTF-8 with BOM for clean Excel CJK display
        with tmp_path.open("w", encoding="utf-8-sig", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=list(fieldnames), extrasaction="ignore")
            writer.writeheader()
            for r in records:
                row_out = {}
                for k in fieldnames:
                    v = _norm_cell(r.get(k))
                    if isinstance(v, (dict, list)):
                        row_out[k] = json.dumps(v, ensure_ascii=False)
                    elif v is None:
                        row_out[k] = ""
                    else:
                        row_out[k] = str(v)
                writer.writerow(row_out)
    else:
        raise ValueError(f"Unsupported format '{fmt}'. Use 'csv' or 'jsonl'.")
    os.replace(tmp_path, out_path)


def _read_records(file_path: Path, fmt: str | None = None) -> tuple[str, list[dict[str, Any]]]:
    detected = (fmt or "").strip().lower()
    if not detected:
        suf = file_path.suffix.lower()
        detected = "jsonl" if suf in (".jsonl", ".ndjson", ".json") else "csv"

    rows: list[dict[str, Any]] = []
    if detected == "jsonl":
        with file_path.open("r", encoding="utf-8-sig") as f:
            for line_no, raw in enumerate(f, start=1):
                line = raw.strip()
                if not line:
                    continue
                obj = json.loads(line)
                if not isinstance(obj, dict):
                    raise ValueError(f"Line {line_no}: expected JSON object")
                obj["_line_no"] = line_no
                rows.append(obj)
    elif detected == "csv":
        with file_path.open("r", encoding="utf-8-sig", newline="") as f:
            reader = csv.DictReader(f)
            for line_no, raw_row in enumerate(reader, start=2):
                clean: dict[str, Any] = {str(k).strip(): (v.strip() if isinstance(v, str) else v) for k, v in raw_row.items() if k is not None}
                clean["_line_no"] = line_no
                rows.append(clean)
    else:
        raise ValueError(f"Unsupported import format '{detected}'")
    return detected, rows


def export_biz_data(
    database_url: str,
    entity: str,
    fmt: str = "csv",
    game_code: str | None = None,
    language: str | None = None,
    set_code: str | None = None,
    since: str | None = None,
    until: str | None = None,
    limit: int | None = None,
    output_path: Path | str | None = None,
    service_root: Path | None = None,
    tracker: JobTracker | None = None,
) -> dict[str, Any]:
    """Export filtered business entity records into CSV (UTF-8 BOM) or JSONL + .sha256."""
    ent = entity.strip().lower()
    if ent not in VALID_BIZ_ENTITIES:
        raise ValueError(f"Unsupported entity '{entity}'. Valid: {', '.join(VALID_BIZ_ENTITIES)}")
    fmt_clean = fmt.strip().lower()
    if fmt_clean not in ("csv", "jsonl"):
        raise ValueError("format must be 'csv' or 'jsonl'")

    root = service_root or resolve_service_root()
    biz_dir = resolve_db_ops_dir(service_root=root) / "biz"
    biz_dir.mkdir(parents=True, exist_ok=True)
    log = tracker.log if tracker else (lambda msg, **kw: None)
    stage = tracker.update_stage if tracker else (lambda st, pct, details=None: None)

    stage("querying_biz_data", 20, {"entity": ent, "format": fmt_clean})
    log(f"Exporting business entity '{ent}' (format={fmt_clean}, game={game_code}, lang={language}, set={set_code})...", stage="biz_export")

    where_clauses: list[str] = []
    params: list[Any] = []

    if ent == "cards":
        fieldnames = CARDS_EXPORT_FIELDS
        if game_code:
            where_clauses.append("UPPER(c.game_code) = UPPER(%s)")
            params.append(game_code.strip())
        if language:
            where_clauses.append("UPPER(c.language) = UPPER(%s)")
            params.append(language.strip())
        if set_code:
            where_clauses.append("UPPER(COALESCE(c.set_code, s.set_code)) = UPPER(%s)")
            params.append(set_code.strip())
        if since:
            where_clauses.append("c.updated_at >= %s::timestamptz")
            params.append(since.strip())
        if until:
            where_clauses.append("c.updated_at <= %s::timestamptz")
            params.append(until.strip())
        where_sql = ("WHERE " + " AND ".join(where_clauses)) if where_clauses else ""
        limit_sql = f"LIMIT {int(limit)}" if limit and int(limit) > 0 else ""
        sql = f"""
            SELECT
                c.canonical_id, c.game_code, c.language, c.set_id,
                COALESCE(c.set_code, s.set_code) AS set_code,
                COALESCE(s.set_name_tc, s.set_name_primary, s.set_name_jp, s.set_name_en) AS set_name_tc,
                s.release_year,
                c.card_number, c.sort_number,
                c.name_tc, c.name_jp, c.name_en, c.name_sc,
                c.rarity, c.card_type, c.illustrator, c.image_path,
                c.concept_id, c.catalog_origin, c.updated_at
            FROM catalog.cards c
            LEFT JOIN catalog.sets s ON s.set_id = c.set_id
            {where_sql}
            ORDER BY c.game_code, c.language, COALESCE(c.set_code, s.set_code), c.sort_number NULLS LAST, c.canonical_id
            {limit_sql}
        """
    elif ent == "search_aliases":
        fieldnames = ALIASES_EXPORT_FIELDS
        if game_code:
            where_clauses.append("UPPER(a.game_code) = UPPER(%s)")
            params.append(game_code.strip())
        if language:
            where_clauses.append("UPPER(COALESCE(a.language, '')) = UPPER(%s)")
            params.append(language.strip())
        if set_code:
            where_clauses.append("EXISTS (SELECT 1 FROM catalog.cards c WHERE c.canonical_id = a.canonical_id AND UPPER(c.set_code) = UPPER(%s))")
            params.append(set_code.strip())
        where_sql = ("WHERE " + " AND ".join(where_clauses)) if where_clauses else ""
        limit_sql = f"LIMIT {int(limit)}" if limit and int(limit) > 0 else ""
        sql = f"""
            SELECT a.alias_id, a.game_code, a.target_type, a.canonical_id,
                   a.national_dex, a.alias_text, a.alias_norm, a.alias_type, a.language
            FROM catalog.search_aliases a
            {where_sql}
            ORDER BY a.game_code, a.target_type, a.alias_id
            {limit_sql}
        """
    elif ent == "manual_overrides":
        fieldnames = OVERRIDES_EXPORT_FIELDS
        if since:
            where_clauses.append("locked_at >= %s::timestamptz")
            params.append(since.strip())
        if until:
            where_clauses.append("locked_at <= %s::timestamptz")
            params.append(until.strip())
        where_sql = ("WHERE " + " AND ".join(where_clauses)) if where_clauses else ""
        limit_sql = f"LIMIT {int(limit)}" if limit and int(limit) > 0 else ""
        sql = f"""
            SELECT schema_name, table_name, record_pk, field_name,
                   locked_value, locked_by, locked_at, lock_reason
            FROM admin_ops.manual_overrides
            {where_sql}
            ORDER BY locked_at DESC, schema_name, table_name, record_pk, field_name
            {limit_sql}
        """
    else:  # partner_store_sales (STRICT ANONYMITY REDLINE: NO store_name exported)
        fieldnames = PARTNER_SALES_EXPORT_FIELDS
        if game_code:
            where_clauses.append("EXISTS (SELECT 1 FROM catalog.cards c WHERE c.canonical_id = ps.canonical_id AND UPPER(c.game_code) = UPPER(%s))")
            params.append(game_code.strip())
        if set_code:
            where_clauses.append("EXISTS (SELECT 1 FROM catalog.cards c WHERE c.canonical_id = ps.canonical_id AND UPPER(c.set_code) = UPPER(%s))")
            params.append(set_code.strip())
        if since:
            where_clauses.append("ps.sold_at >= %s::timestamptz")
            params.append(since.strip())
        if until:
            where_clauses.append("ps.sold_at <= %s::timestamptz")
            params.append(until.strip())
        where_sql = ("WHERE " + " AND ".join(where_clauses)) if where_clauses else ""
        limit_sql = f"LIMIT {int(limit)}" if limit and int(limit) > 0 else ""
        sql = f"""
            SELECT
                ps.partner_sale_id, ps.canonical_id, ps.variant_id,
                ps.partner_store_id, st.store_type,
                ps.region_code, ps.channel, ps.sold_at,
                ps.price_original, ps.currency, ps.fx_rate_to_usd, ps.price_usd,
                ps.condition_type, ps.raw_condition, ps.grading_company, ps.grade,
                ps.is_outlier, ps.verification_tier
            FROM price_engine.partner_store_sales ps
            LEFT JOIN price_engine.partner_stores st ON st.store_id = ps.partner_store_id
            {where_sql}
            ORDER BY ps.sold_at DESC, ps.partner_sale_id DESC
            {limit_sql}
        """

    with psycopg.connect(database_url, connect_timeout=15) as conn:
        with conn.cursor(row_factory=dict_row) as cur:
            cur.execute(sql, params)
            rows = [dict(r) for r in cur.fetchall()]

    if ent == "partner_store_sales":
        for r in rows:
            sid = str(r.pop("partner_store_id", ""))
            r["store_hash"] = _anonymize_store_id(sid)

    out_file = Path(output_path) if output_path else (biz_dir / f"biz_{ent}_{_utc_stamp()}.{fmt_clean}")
    out_file.parent.mkdir(parents=True, exist_ok=True)
    stage("writing_output", 75, {"row_count": len(rows)})
    _write_records(rows, fieldnames, out_file, fmt_clean)
    digest = sha256_file(out_file)
    size_bytes = out_file.stat().st_size
    sha_file = out_file.parent / f"{out_file.name}.sha256"
    sha_file.write_text(f"{digest}  {out_file.name}\n", encoding="utf-8")

    log(f"Business export complete: {out_file.name} ({len(rows):,} rows, {size_bytes:,} bytes)", stage="biz_export")
    return {
        "entity": ent,
        "format": fmt_clean,
        "row_count": len(rows),
        "artifact_path": str(out_file),
        "download_filename": out_file.name,
        "sha256_path": str(sha_file),
        "size_bytes": size_bytes,
        "sha256": digest,
        "filters": {
            "game_code": game_code,
            "language": language,
            "set_code": set_code,
            "since": since,
            "until": until,
            "limit": limit,
        },
    }


def _parse_json_value(raw: Any) -> Any:
    if isinstance(raw, (dict, list, bool, int, float)) or raw is None:
        return raw
    s = str(raw).strip()
    if s == "":
        return None
    try:
        return json.loads(s)
    except Exception:
        return s


def import_biz_data(
    database_url: str,
    entity: str,
    file_path: Path | str,
    mode: str = "dry_run",  # dry_run | skip_existing | upsert_respect_locks
    fmt: str | None = None,
    actor: str = "cli",
    service_root: Path | None = None,
    tracker: JobTracker | None = None,
) -> dict[str, Any]:
    """
    Validate (dry_run) or apply business CSV/JSONL records into PG18 with FK checks,
    admin_ops.manual_overrides lock protection, partner sales append-only protection,
    and downloadable error-rows CSV report.
    """
    ent = entity.strip().lower()
    if ent not in VALID_BIZ_ENTITIES:
        raise ValueError(f"Unsupported entity '{entity}'. Valid: {', '.join(VALID_BIZ_ENTITIES)}")
    if mode not in ("dry_run", "skip_existing", "upsert_respect_locks"):
        raise ValueError("mode must be dry_run, skip_existing, or upsert_respect_locks")

    root = service_root or resolve_service_root()
    biz_dir = resolve_db_ops_dir(service_root=root) / "biz"
    biz_dir.mkdir(parents=True, exist_ok=True)
    log = tracker.log if tracker else (lambda msg, **kw: None)
    stage = tracker.update_stage if tracker else (lambda st, pct, details=None: None)

    fpath = Path(file_path)
    if not fpath.exists():
        raise FileNotFoundError(f"Business import file not found: {fpath}")

    stage("parsing_input", 15)
    detected_fmt, rows = _read_records(fpath, fmt=fmt)
    log(f"Parsed {len(rows):,} rows from {fpath.name} (entity={ent}, format={detected_fmt}, mode={mode})", stage="biz_import")

    errors: list[dict[str, Any]] = []
    valid_actions: list[dict[str, Any]] = []
    would_insert = 0
    would_update = 0
    skipped_existing = 0
    locked_fields_protected = 0

    with psycopg.connect(database_url, connect_timeout=15) as conn:
        with conn.cursor(row_factory=dict_row) as cur:
            # Prefetch lookup sets for fast O(1) validation
            cur.execute("SELECT canonical_id FROM catalog.cards")
            existing_cards = {str(r["canonical_id"]) for r in cur.fetchall()}

            cur.execute("SELECT set_id FROM catalog.sets")
            existing_sets = {str(r["set_id"]) for r in cur.fetchall()}

            cur.execute("SELECT game_code FROM catalog.games")
            existing_games = {str(r["game_code"]) for r in cur.fetchall()}

            cur.execute(
                """
                SELECT schema_name, table_name, record_pk, field_name
                FROM admin_ops.manual_overrides
                """
            )
            locked_map: dict[tuple[str, str, str], set[str]] = {}
            for r in cur.fetchall():
                locked_map.setdefault((str(r["schema_name"]), str(r["table_name"]), str(r["record_pk"])), set()).add(
                    str(r["field_name"])
                )

            existing_aliases: set[str] = set()
            existing_stores: set[str] = set()
            existing_partner_tx: set[tuple[str, str]] = set()
            existing_overrides: set[tuple[str, str, str, str]] = set()

            if ent == "search_aliases":
                cur.execute("SELECT alias_id FROM catalog.search_aliases")
                existing_aliases = {str(r["alias_id"]) for r in cur.fetchall()}
            elif ent == "manual_overrides":
                cur.execute("SELECT schema_name, table_name, record_pk, field_name FROM admin_ops.manual_overrides")
                existing_overrides = {(str(r["schema_name"]), str(r["table_name"]), str(r["record_pk"]), str(r["field_name"])) for r in cur.fetchall()}
            elif ent == "partner_store_sales":
                cur.execute("SELECT store_id FROM price_engine.partner_stores")
                existing_stores = {str(r["store_id"]) for r in cur.fetchall()}
                cur.execute("SELECT partner_store_id, store_tx_ref FROM price_engine.partner_store_sales")
                existing_partner_tx = {(str(r["partner_store_id"]), str(r["store_tx_ref"])) for r in cur.fetchall()}

            stage("validating_rows", 45)
            for row in rows:
                line_no = row.get("_line_no", 0)
                if ent == "cards":
                    cid = str(row.get("canonical_id") or "").strip()
                    if not cid:
                        errors.append({"line": line_no, "key": "", "reason": "Missing canonical_id"})
                        continue
                    exists = cid in existing_cards
                    if exists:
                        if mode == "skip_existing":
                            skipped_existing += 1
                            continue
                        locked_cols = locked_map.get(("catalog", "cards", cid), set())
                        updates: dict[str, Any] = {}
                        for f in CARDS_EDITABLE_FIELDS:
                            if f not in row or row[f] in (None, ""):
                                continue
                            if f in locked_cols:
                                locked_fields_protected += 1
                                continue
                            updates[f] = int(row[f]) if f == "sort_number" else row[f]
                        if not updates:
                            skipped_existing += 1
                            continue
                        would_update += 1
                        valid_actions.append({"op": "update", "canonical_id": cid, "updates": updates})
                    else:
                        # New card requires game_code, set_id, language
                        gc = str(row.get("game_code") or "").strip().upper()
                        sid = str(row.get("set_id") or "").strip()
                        lang = str(row.get("language") or "").strip().upper()
                        if gc not in existing_games:
                            errors.append({"line": line_no, "key": cid, "reason": f"Invalid or unknown game_code '{gc}'"})
                            continue
                        if sid not in existing_sets:
                            errors.append({"line": line_no, "key": cid, "reason": f"Unknown set_id '{sid}'"})
                            continue
                        if lang not in ("JP", "EN", "SC", "TC"):
                            errors.append({"line": line_no, "key": cid, "reason": f"Invalid language '{lang}' (must be JP/EN/SC/TC)"})
                            continue
                        would_insert += 1
                        valid_actions.append({"op": "insert", "row": row, "game_code": gc, "set_id": sid, "language": lang})

                elif ent == "search_aliases":
                    aid = str(row.get("alias_id") or "").strip()
                    gc = str(row.get("game_code") or "").strip().upper()
                    ttype = str(row.get("target_type") or "CARD").strip().upper()
                    cid = str(row.get("canonical_id") or "").strip() or None
                    atext = str(row.get("alias_text") or "").strip()
                    anorm = str(row.get("alias_norm") or atext.lower()).strip()
                    atype = str(row.get("alias_type") or "CUSTOM").strip()
                    if not aid or not atext:
                        errors.append({"line": line_no, "key": aid, "reason": "Missing alias_id or alias_text"})
                        continue
                    if gc not in existing_games:
                        errors.append({"line": line_no, "key": aid, "reason": f"Unknown game_code '{gc}'"})
                        continue
                    if ttype not in ("CARD", "SPECIES_HK_LEGACY", "TRAINER_ALIAS"):
                        errors.append({"line": line_no, "key": aid, "reason": f"Invalid target_type '{ttype}'"})
                        continue
                    if (ttype == "CARD" or cid) and (not cid or cid not in existing_cards):
                        errors.append({"line": line_no, "key": aid, "reason": f"canonical_id '{cid}' not found in catalog.cards"})
                        continue
                    exists = aid in existing_aliases
                    if exists and mode == "skip_existing":
                        skipped_existing += 1
                        continue
                    if exists:
                        would_update += 1
                    else:
                        would_insert += 1
                    valid_actions.append(
                        {
                            "alias_id": aid,
                            "game_code": gc,
                            "target_type": ttype,
                            "canonical_id": cid,
                            "national_dex": int(row["national_dex"]) if str(row.get("national_dex") or "").isdigit() else None,
                            "alias_text": atext,
                            "alias_norm": anorm,
                            "alias_type": atype,
                            "language": (str(row.get("language") or "").strip().upper() or None),
                        }
                    )

                elif ent == "manual_overrides":
                    sname = str(row.get("schema_name") or "catalog").strip()
                    tname = str(row.get("table_name") or "cards").strip()
                    rpk = str(row.get("record_pk") or "").strip()
                    fname = str(row.get("field_name") or "").strip()
                    lval = _parse_json_value(row.get("locked_value"))
                    if not rpk or not fname:
                        errors.append({"line": line_no, "key": rpk, "reason": "Missing record_pk or field_name"})
                        continue
                    if sname == "catalog" and tname == "cards":
                        if rpk not in existing_cards:
                            errors.append({"line": line_no, "key": rpk, "reason": f"Card '{rpk}' not found in catalog.cards"})
                            continue
                        if fname not in CARDS_EDITABLE_FIELDS:
                            errors.append({"line": line_no, "key": rpk, "reason": f"Field '{fname}' is not an editable card field"})
                            continue
                    pk_tuple = (sname, tname, rpk, fname)
                    exists = pk_tuple in existing_overrides
                    if exists and mode == "skip_existing":
                        skipped_existing += 1
                        continue
                    if exists:
                        would_update += 1
                    else:
                        would_insert += 1
                    valid_actions.append(
                        {
                            "schema_name": sname,
                            "table_name": tname,
                            "record_pk": rpk,
                            "field_name": fname,
                            "locked_value": lval,
                            "locked_by": str(row.get("locked_by") or actor).strip(),
                            "lock_reason": str(row.get("lock_reason") or "biz_import").strip(),
                        }
                    )

                elif ent == "partner_store_sales":
                    cid = str(row.get("canonical_id") or "").strip()
                    sid = str(row.get("partner_store_id") or "").strip()
                    tx_ref = str(row.get("store_tx_ref") or "").strip()
                    if not cid or cid not in existing_cards:
                        errors.append({"line": line_no, "key": tx_ref, "reason": f"canonical_id '{cid}' not found"})
                        continue
                    if not sid or sid not in existing_stores:
                        errors.append({"line": line_no, "key": tx_ref, "reason": f"partner_store_id '{sid}' not registered in partner_stores"})
                        continue
                    if not tx_ref:
                        errors.append({"line": line_no, "key": cid, "reason": "Missing store_tx_ref"})
                        continue
                    try:
                        p_orig = float(row.get("price_original") or 0)
                        fx = float(row.get("fx_rate_to_usd") or 0)
                        p_usd = float(row.get("price_usd") or 0)
                        if p_orig <= 0 or fx <= 0 or p_usd <= 0:
                            raise ValueError("prices and fx must be > 0")
                    except Exception as exc:
                        errors.append({"line": line_no, "key": tx_ref, "reason": f"Invalid price/fx: {exc}"})
                        continue
                    if (sid, tx_ref) in existing_partner_tx:
                        skipped_existing += 1
                        continue
                    would_insert += 1
                    valid_actions.append(
                        {
                            "canonical_id": cid,
                            "variant_id": str(row.get("variant_id") or "").strip() or None,
                            "partner_store_id": sid,
                            "store_tx_ref": tx_ref,
                            "channel": str(row.get("channel") or "csv_upload").strip(),
                            "sold_at": str(row.get("sold_at") or datetime.now(timezone.utc).isoformat()).strip(),
                            "price_original": p_orig,
                            "currency": str(row.get("currency") or "HKD").strip().upper(),
                            "fx_rate_to_usd": fx,
                            "price_usd": p_usd,
                            "condition_type": str(row.get("condition_type") or "RAW").strip().upper(),
                            "raw_condition": str(row.get("raw_condition") or "").strip() or None,
                            "grading_company": str(row.get("grading_company") or "").strip().upper() or None,
                            "grade": str(row.get("grade") or "").strip() or None,
                            "region_code": str(row.get("region_code") or "HK").strip().upper(),
                            "verification_tier": str(row.get("verification_tier") or "partner_verified").strip(),
                        }
                    )

            # Apply changes only if not dry_run
            applied_count = 0
            if mode != "dry_run" and valid_actions:
                stage("applying_biz_changes", 75, {"valid_actions": len(valid_actions)})
                for act in valid_actions:
                    if ent == "cards":
                        if act["op"] == "update":
                            sets = ", ".join(f'"{k}" = %s' for k in act["updates"].keys())
                            vals = list(act["updates"].values()) + [act["canonical_id"]]
                            cur.execute(f'UPDATE catalog.cards SET {sets}, updated_at = NOW() WHERE canonical_id = %s', vals)
                        else:
                            r = act["row"]
                            cur.execute(
                                """
                                INSERT INTO catalog.cards (
                                    canonical_id, game_code, set_id, language, language_priority_rank,
                                    set_code, name_jp, name_en, name_sc, name_tc,
                                    card_number, sort_number, rarity, card_type, illustrator, image_path,
                                    concept_id, catalog_origin, updated_at
                                )
                                VALUES (%s, %s, %s, %s, 1, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'OFFICIAL_CATALOG', NOW())
                                ON CONFLICT (canonical_id) DO NOTHING
                                """,
                                (
                                    str(r["canonical_id"]).strip(),
                                    act["game_code"],
                                    act["set_id"],
                                    act["language"],
                                    str(r.get("set_code") or "").strip() or None,
                                    str(r.get("name_jp") or "").strip() or None,
                                    str(r.get("name_en") or "").strip() or None,
                                    str(r.get("name_sc") or "").strip() or None,
                                    str(r.get("name_tc") or "").strip() or None,
                                    str(r.get("card_number") or "").strip() or None,
                                    int(r["sort_number"]) if str(r.get("sort_number") or "").isdigit() else None,
                                    str(r.get("rarity") or "").strip() or None,
                                    str(r.get("card_type") or "").strip() or None,
                                    str(r.get("illustrator") or "").strip() or None,
                                    str(r.get("image_path") or "").strip() or None,
                                    str(r.get("concept_id") or "").strip() or None,
                                ),
                            )
                        applied_count += 1
                    elif ent == "search_aliases":
                        cur.execute(
                            """
                            INSERT INTO catalog.search_aliases (
                                alias_id, game_code, target_type, canonical_id, national_dex,
                                alias_text, alias_norm, alias_type, language
                            )
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                            ON CONFLICT (alias_id) DO UPDATE SET
                                alias_text = EXCLUDED.alias_text,
                                alias_norm = EXCLUDED.alias_norm,
                                alias_type = EXCLUDED.alias_type,
                                language = EXCLUDED.language
                            """,
                            (
                                act["alias_id"],
                                act["game_code"],
                                act["target_type"],
                                act["canonical_id"],
                                act["national_dex"],
                                act["alias_text"],
                                act["alias_norm"],
                                act["alias_type"],
                                act["language"],
                            ),
                        )
                        applied_count += 1
                    elif ent == "manual_overrides":
                        cur.execute(
                            """
                            INSERT INTO admin_ops.manual_overrides (
                                schema_name, table_name, record_pk, field_name,
                                locked_value, locked_by, locked_at, lock_reason
                            )
                            VALUES (%s, %s, %s, %s, %s::jsonb, %s, NOW(), %s)
                            ON CONFLICT (schema_name, table_name, record_pk, field_name) DO UPDATE SET
                                locked_value = EXCLUDED.locked_value,
                                locked_by = EXCLUDED.locked_by,
                                locked_at = NOW(),
                                lock_reason = EXCLUDED.lock_reason
                            """,
                            (
                                act["schema_name"],
                                act["table_name"],
                                act["record_pk"],
                                act["field_name"],
                                json.dumps(act["locked_value"], ensure_ascii=False),
                                act["locked_by"],
                                act["lock_reason"],
                            ),
                        )
                        if act["schema_name"] == "catalog" and act["table_name"] == "cards" and act["field_name"] in CARDS_EDITABLE_FIELDS:
                            col = act["field_name"]
                            cur.execute(
                                f'UPDATE catalog.cards SET "{col}" = %s, updated_at = NOW() WHERE canonical_id = %s',
                                (act["locked_value"], act["record_pk"]),
                            )
                        applied_count += 1
                    elif ent == "partner_store_sales":
                        cur.execute(
                            """
                            INSERT INTO price_engine.partner_store_sales (
                                canonical_id, variant_id, partner_store_id, store_tx_ref,
                                channel, sold_at, price_original, currency, fx_rate_to_usd, price_usd,
                                condition_type, raw_condition, grading_company, grade, region_code, verification_tier
                            )
                            VALUES (%s, %s, %s, %s, %s, %s::timestamptz, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                            ON CONFLICT (partner_store_id, store_tx_ref) DO NOTHING
                            """,
                            (
                                act["canonical_id"],
                                act["variant_id"],
                                act["partner_store_id"],
                                act["store_tx_ref"],
                                act["channel"],
                                act["sold_at"],
                                act["price_original"],
                                act["currency"],
                                act["fx_rate_to_usd"],
                                act["price_usd"],
                                act["condition_type"],
                                act["raw_condition"],
                                act["grading_company"],
                                act["grade"],
                                act["region_code"],
                                act["verification_tier"],
                            ),
                        )
                        applied_count += 1
                conn.commit()

    error_csv_path: str | None = None
    if errors:
        err_file = biz_dir / f"biz_{ent}_errors_{_utc_stamp()}.csv"
        _write_records(errors, ("line", "key", "reason"), err_file, "csv")
        error_csv_path = str(err_file)

    log(
        f"Business import ({mode}) finished: total={len(rows)}, insert={would_insert}, update={would_update}, "
        f"skipped={skipped_existing}, locked_protected={locked_fields_protected}, errors={len(errors)}",
        stage="biz_import",
    )
    return {
        "ok": len(errors) == 0,
        "entity": ent,
        "format": detected_fmt,
        "mode": mode,
        "total_rows": len(rows),
        "valid_rows": len(valid_actions),
        "would_insert": would_insert,
        "would_update": would_update,
        "applied_rows": applied_count,
        "skipped_existing": skipped_existing,
        "locked_fields_protected": locked_fields_protected,
        "error_count": len(errors),
        "error_samples": errors[:50],
        "error_csv_path": error_csv_path,
    }
