"""3-Mode Pure-DB Importer (empty_full / locked_merge / force_overwrite), Pre-Restore Snapshot & Rollback."""
from __future__ import annotations

import json
import shutil
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import psycopg
from psycopg.rows import dict_row

from scripts.apply_migrations import run_migrations

from .bundle import export_bundle, unpack_and_verify_bundle
from .constants import (
    ADMIN_OPS_CONTROL_PLANE_TABLES,
    ADMIN_OPS_GOVERNANCE_TABLES,
    ADMIN_OPS_LOG_TABLES,
    ALL_DOMAINS,
    APPEND_ONLY_TABLES,
    ISOLATED_SCHEMAS,
    TABLE_MERGE_NATURAL_KEYS,
    normalize_domains,
    resolve_db_ops_dir,
    resolve_master_secret,
    resolve_service_root,
)
from .crypto import decrypt_secrets_envelope, encrypt_setting_value, mask_secret_hint
from .job_tracker import JobTracker, MaintenanceLock
from .pg_tools import PgToolRunner, parse_database_url, replace_database_in_url
from .qa import run_db_qa


def _is_superuser(conn: psycopg.Connection) -> bool:
    with conn.cursor() as cur:
        cur.execute("SELECT rolsuper FROM pg_roles WHERE rolname = current_user")
        row = cur.fetchone()
        return bool(row and row[0])


def _ensure_required_extensions(database_url: str, manifest: dict[str, Any]) -> None:
    exts = list(manifest.get("required_extensions") or ["pg_trgm"])
    if "pg_trgm" not in exts:
        exts.append("pg_trgm")
    with psycopg.connect(database_url, autocommit=True, connect_timeout=10) as conn:
        with conn.cursor() as cur:
            for ext in exts:
                # Extension names are identifiers (alphanumeric + underscore + hyphen)
                safe = "".join(ch for ch in str(ext) if ch.isalnum() or ch in ("_", "-"))
                if safe:
                    cur.execute(f'CREATE EXTENSION IF NOT EXISTS "{safe}"')


def _get_domain_tables(conn: psycopg.Connection, domains: list[str]) -> list[tuple[str, str]]:
    """Return concrete (schema, table) pairs belonging to selected domains, excluding control-plane tables."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT table_schema, table_name
            FROM information_schema.tables
            WHERE table_schema = ANY(%s) AND table_type = 'BASE TABLE'
            ORDER BY table_schema, table_name
            """,
            (list(ISOLATED_SCHEMAS),),
        )
        all_tables = [(str(r[0]), str(r[1])) for r in cur.fetchall()]

    selected: list[tuple[str, str]] = []
    for sch, tbl in all_tables:
        if sch == "admin_ops" and tbl in ADMIN_OPS_CONTROL_PLANE_TABLES:
            continue
        if sch in ("catalog", "price_engine", "grading_intel") and sch in domains:
            selected.append((sch, tbl))
        elif sch == "admin_ops" and tbl in ADMIN_OPS_GOVERNANCE_TABLES and "governance" in domains:
            selected.append((sch, tbl))
        elif sch in ("ocr_ops", "telemetry") and "ops_logs" in domains:
            selected.append((sch, tbl))
        elif sch == "admin_ops" and tbl in ADMIN_OPS_LOG_TABLES and "ops_logs" in domains:
            selected.append((sch, tbl))
    return selected


def _topological_sort_tables(conn: psycopg.Connection, tables: list[tuple[str, str]]) -> list[tuple[str, str]]:
    """Sort tables so FK parent tables always precede FK child tables."""
    table_set = set(tables)
    deps: dict[tuple[str, str], set[tuple[str, str]]] = {t: set() for t in tables}

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT
                tc.table_schema AS child_schema,
                tc.table_name AS child_table,
                ccu.table_schema AS parent_schema,
                ccu.table_name AS parent_table
            FROM information_schema.table_constraints tc
            JOIN information_schema.constraint_column_usage ccu
              ON tc.constraint_name = ccu.constraint_name
             AND tc.constraint_schema = ccu.constraint_schema
            WHERE tc.constraint_type = 'FOREIGN KEY'
              AND tc.table_schema = ANY(%s)
            """,
            (list(ISOLATED_SCHEMAS),),
        )
        for cs, ct, ps, pt in cur.fetchall():
            child = (str(cs), str(ct))
            parent = (str(ps), str(pt))
            if child in table_set and parent in table_set and child != parent:
                deps[child].add(parent)

    ordered: list[tuple[str, str]] = []
    remaining = set(tables)
    while remaining:
        ready = sorted([t for t in remaining if not (deps[t] & remaining)])
        if not ready:
            # Cycle fallback (preserve deterministic order)
            ready = sorted(remaining)
            ordered.extend(ready)
            break
        ordered.extend(ready)
        remaining -= set(ready)
    return ordered


def _restore_integration_settings(
    conn: psycopg.Connection,
    extract_dir: Path,
    bundle_id: str,
    master_secret: str,
    passphrase: str | None = None,
    overwrite_existing: bool = True,
    tracker: JobTracker | None = None,
) -> dict[str, int]:
    """Restore public settings + AI prompts and re-encrypt secret settings using target master key."""
    pub_path = extract_dir / "config" / "settings_public.json"
    sec_path = extract_dir / "config" / "settings_secrets.enc.json"
    public_restored = 0
    secrets_restored = 0

    with conn.cursor() as cur:
        cur.execute("SELECT to_regclass('admin_ops.integration_settings') AS tbl")
        if not cur.fetchone()[0]:
            return {"public_restored": 0, "secrets_restored": 0}

        if pub_path.exists():
            pub_data = json.loads(pub_path.read_text(encoding="utf-8"))
            for item in pub_data.get("settings", []):
                if overwrite_existing:
                    cur.execute(
                        """
                        INSERT INTO admin_ops.integration_settings (
                            setting_key, category, is_secret, value_plain, value_encrypted, value_hint, updated_by, updated_at
                        )
                        VALUES (%s, %s, FALSE, %s, NULL, %s, %s, NOW())
                        ON CONFLICT (setting_key) DO UPDATE SET
                            category = EXCLUDED.category,
                            is_secret = FALSE,
                            value_plain = EXCLUDED.value_plain,
                            value_encrypted = NULL,
                            value_hint = EXCLUDED.value_hint,
                            updated_by = EXCLUDED.updated_by,
                            updated_at = NOW()
                        """,
                        (
                            item["setting_key"],
                            item["category"],
                            item.get("value_plain"),
                            item.get("value_hint"),
                            item.get("updated_by") or "db_ops_import",
                        ),
                    )
                else:
                    cur.execute(
                        """
                        INSERT INTO admin_ops.integration_settings (
                            setting_key, category, is_secret, value_plain, value_encrypted, value_hint, updated_by, updated_at
                        )
                        VALUES (%s, %s, FALSE, %s, NULL, %s, %s, NOW())
                        ON CONFLICT (setting_key) DO NOTHING
                        """,
                        (
                            item["setting_key"],
                            item["category"],
                            item.get("value_plain"),
                            item.get("value_hint"),
                            item.get("updated_by") or "db_ops_import",
                        ),
                    )
                public_restored += 1

        if sec_path.exists():
            if not passphrase:
                if tracker:
                    tracker.log(
                        "Bundle contains encrypted secrets envelope, but no passphrase was provided — skipping secret restore.",
                        level="WARN",
                        stage="restore_settings",
                    )
            else:
                if not master_secret:
                    raise RuntimeError(
                        "Target CARD_INTEL_SETTINGS_MASTER_KEY is required to re-encrypt restored secrets."
                    )
                envelope = json.loads(sec_path.read_text(encoding="utf-8"))
                plain_map = decrypt_secrets_envelope(envelope, passphrase, bundle_id)
                for key, meta in plain_map.items():
                    plaintext = str(meta.get("value") or "")
                    if not plaintext:
                        continue
                    re_encrypted = encrypt_setting_value(plaintext, master_secret)
                    hint = str(meta.get("value_hint") or mask_secret_hint(plaintext))
                    cur.execute(
                        """
                        INSERT INTO admin_ops.integration_settings (
                            setting_key, category, is_secret, value_plain, value_encrypted, value_hint, updated_by, updated_at
                        )
                        VALUES (%s, %s, TRUE, NULL, %s, %s, %s, NOW())
                        ON CONFLICT (setting_key) DO UPDATE SET
                            category = EXCLUDED.category,
                            is_secret = TRUE,
                            value_plain = NULL,
                            value_encrypted = EXCLUDED.value_encrypted,
                            value_hint = EXCLUDED.value_hint,
                            updated_by = EXCLUDED.updated_by,
                            updated_at = NOW()
                        """,
                        (
                            key,
                            meta["category"],
                            re_encrypted,
                            hint,
                            meta.get("updated_by") or "db_ops_reencrypt",
                        ),
                    )
                    secrets_restored += 1
    conn.commit()
    return {"public_restored": public_restored, "secrets_restored": secrets_restored}


def _record_backup_row(
    database_url: str,
    export_res: dict[str, Any],
    trigger_type: str,
    created_by: str = "system",
    job_id: str | None = None,
    note: str = "",
) -> None:
    """Persist backup metadata into admin_ops.db_backup_records if the table exists."""
    try:
        with psycopg.connect(database_url, autocommit=True, connect_timeout=8) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT to_regclass('admin_ops.db_backup_records') AS tbl")
                if not cur.fetchone()[0]:
                    return
                fk_job_id = None
                if job_id:
                    cur.execute("SELECT 1 FROM admin_ops.db_ops_jobs WHERE job_id = %s", (job_id,))
                    if cur.fetchone():
                        fk_job_id = job_id
                cur.execute(
                    """
                    INSERT INTO admin_ops.db_backup_records (
                        backup_id, job_id, trigger_type, domains, schema_version, pg_version,
                        encrypted, includes_secrets, size_bytes, sha256,
                        local_path, local_status, remote_status, note, created_by
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'present', 'not_configured', %s, %s)
                    ON CONFLICT (backup_id) DO UPDATE SET
                        size_bytes = EXCLUDED.size_bytes,
                        sha256 = EXCLUDED.sha256,
                        local_path = EXCLUDED.local_path,
                        local_status = 'present'
                    """,
                    (
                        export_res["bundle_id"],
                        fk_job_id,
                        trigger_type,
                        export_res["domains"],
                        export_res["schema_version"],
                        export_res["pg_version"],
                        export_res["encrypted"],
                        export_res["includes_secrets"],
                        export_res["size_bytes"],
                        export_res["sha256"],
                        export_res["artifact_path"],
                        note,
                        created_by,
                    ),
                )
    except Exception:
        pass


def create_pre_restore_snapshot(
    database_url: str,
    reason: str = "pre-restore safety snapshot",
    created_by: str = "system",
    job_id: str | None = None,
    master_secret: str | None = None,
    service_root: Path | None = None,
    tracker: JobTracker | None = None,
) -> dict[str, Any]:
    """Create a local full-domain protection snapshot before mutating a non-empty database."""
    root = service_root or resolve_service_root()
    res = export_bundle(
        database_url=database_url,
        domains=list(ALL_DOMAINS),
        bundle_kind="pre_restore",
        encrypt_container=False,
        include_secrets=False,
        note=reason,
        master_secret=master_secret,
        service_root=root,
        tracker=None,
    )
    _record_backup_row(
        database_url=database_url,
        export_res=res,
        trigger_type="pre_restore",
        created_by=created_by,
        job_id=job_id,
        note=reason,
    )
    if tracker:
        tracker.log(
            f"Created pre-restore protection snapshot {res['bundle_id']} ({res['size_bytes']:,} bytes)",
            stage="pre_restore_snapshot",
        )
    return res


def _get_table_columns(conn: psycopg.Connection, schema: str, table: str) -> list[str]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT column_name
            FROM information_schema.columns
            WHERE table_schema = %s AND table_name = %s
              AND is_generated = 'NEVER'
            ORDER BY ordinal_position
            """,
            (schema, table),
        )
        return [str(r[0]) for r in cur.fetchall()]


def _get_table_pk_columns(conn: psycopg.Connection, schema: str, table: str) -> list[str]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT kcu.column_name
            FROM information_schema.table_constraints tc
            JOIN information_schema.key_column_usage kcu
              ON tc.constraint_name = kcu.constraint_name
             AND tc.table_schema = kcu.table_schema
            WHERE tc.constraint_type = 'PRIMARY KEY'
              AND tc.table_schema = %s
              AND tc.table_name = %s
            ORDER BY kcu.ordinal_position
            """,
            (schema, table),
        )
        return [str(r[0]) for r in cur.fetchall()]


def _sync_table_sequences(conn: psycopg.Connection, schema: str, table: str) -> None:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT column_name,
                   pg_get_serial_sequence(quote_ident(table_schema) || '.' || quote_ident(table_name), column_name) AS seq
            FROM information_schema.columns
            WHERE table_schema = %s AND table_name = %s
            """,
            (schema, table),
        )
        for col, seq in cur.fetchall():
            if not seq:
                continue
            cur.execute(
                f'SELECT setval(%s, COALESCE((SELECT MAX("{col}") FROM "{schema}"."{table}"), 1), '
                f'(SELECT MAX("{col}") FROM "{schema}"."{table}") IS NOT NULL)',
                (seq,),
            )


def _merge_from_staging_db(
    staging_url: str,
    target_url: str,
    domains: list[str],
    tracker: JobTracker | None = None,
) -> dict[str, Any]:
    """
    High-speed set-based merge of selected domain tables from staging DB into target DB
    via PostgreSQL native COPY -> TEMP TABLE -> single SQL INSERT ... ON CONFLICT DO UPDATE, honoring:
      1. admin_ops.manual_overrides cell-level locks (never overwrite locked fields)
      2. APPEND_ONLY_TABLES (partner_store_sales & owned_artfct_sales never overwritten/deleted)
      3. Natural unique keys for synthetic-PK sales tables
    """
    log = tracker.log if tracker else (lambda msg, **kw: None)
    summary: dict[str, dict[str, int]] = {}

    with psycopg.connect(staging_url, connect_timeout=15) as src_conn, psycopg.connect(
        target_url, connect_timeout=15
    ) as dst_conn:
        # Discover which (schema, table) pairs actually have manual override locks on target
        tables_with_locks: dict[tuple[str, str], int] = {}
        with dst_conn.cursor() as dcur:
            dcur.execute(
                """
                SELECT schema_name, table_name, COUNT(DISTINCT record_pk) AS locked_rows
                FROM admin_ops.manual_overrides
                GROUP BY schema_name, table_name
                """
            )
            for sname, tname, cnt in dcur.fetchall():
                tables_with_locks[(str(sname), str(tname))] = int(cnt)

        src_tables = set(_get_domain_tables(src_conn, domains))
        dst_tables = _get_domain_tables(dst_conn, domains)
        common_tables = [t for t in dst_tables if t in src_tables]
        ordered_tables = _topological_sort_tables(dst_conn, common_tables)

        for sch, tbl in ordered_tables:
            if tracker:
                tracker.check_cancelled()
            # Never overwrite schema_migrations during locked_merge (keep target's higher/equal history)
            if (sch, tbl) == ("admin_ops", "schema_migrations"):
                continue

            # Skip empty staging tables immediately
            fqn = f'"{sch}"."{tbl}"'
            with src_conn.cursor() as scur:
                scur.execute(f"SELECT COUNT(*) FROM {fqn}")
                src_count = int(scur.fetchone()[0])
            if src_count == 0:
                continue

            src_cols = _get_table_columns(src_conn, sch, tbl)
            dst_cols = set(_get_table_columns(dst_conn, sch, tbl))
            cols = [c for c in src_cols if c in dst_cols]
            if not cols:
                continue

            pk_cols = _get_table_pk_columns(dst_conn, sch, tbl)
            natural_keys = TABLE_MERGE_NATURAL_KEYS.get((sch, tbl))
            if natural_keys and all(k in cols for k in natural_keys):
                conflict_cols = list(natural_keys)
                if len(pk_cols) == 1 and pk_cols[0] not in conflict_cols and pk_cols[0] in cols:
                    cols = [c for c in cols if c != pk_cols[0]]
            else:
                conflict_cols = [c for c in pk_cols if c in cols]

            is_append_only = (sch, tbl) in APPEND_ONLY_TABLES
            locked_row_count = tables_with_locks.get((sch, tbl), 0)
            single_pk_col = pk_cols[0] if len(pk_cols) == 1 and pk_cols[0] in cols else None

            col_list_sql = ", ".join(f'"{c}"' for c in cols)
            tmp_tbl = f"_mig_tmp_{tbl}_{uuid.uuid4().hex[:6]}"

            with dst_conn.cursor() as dcur:
                # Create unlogged temp table with exact column types (no constraints/indexes for max COPY speed)
                dcur.execute(
                    f'CREATE TEMP TABLE "{tmp_tbl}" ON COMMIT DROP AS SELECT {col_list_sql} FROM {fqn} WHERE FALSE'
                )

                # Stream directly from staging DB -> target temp table via PostgreSQL native COPY
                with src_conn.cursor().copy(f"COPY (SELECT {col_list_sql} FROM {fqn}) TO STDOUT") as src_copy:
                    with dcur.copy(f'COPY "{tmp_tbl}" ({col_list_sql}) FROM STDIN') as dst_copy:
                        for chunk in src_copy:
                            dst_copy.write(chunk)

                if not conflict_cols:
                    dcur.execute(f'INSERT INTO {fqn} ({col_list_sql}) SELECT {col_list_sql} FROM "{tmp_tbl}"')
                elif is_append_only:
                    conflict_sql = ", ".join(f'"{c}"' for c in conflict_cols)
                    dcur.execute(
                        f'INSERT INTO {fqn} ({col_list_sql}) SELECT {col_list_sql} FROM "{tmp_tbl}" '
                        f"ON CONFLICT ({conflict_sql}) DO NOTHING"
                    )
                else:
                    conflict_sql = ", ".join(f'"{c}"' for c in conflict_cols)
                    updatable = [c for c in cols if c not in conflict_cols]
                    if not updatable:
                        dcur.execute(
                            f'INSERT INTO {fqn} ({col_list_sql}) SELECT {col_list_sql} FROM "{tmp_tbl}" '
                            f"ON CONFLICT ({conflict_sql}) DO NOTHING"
                        )
                    elif locked_row_count > 0 and single_pk_col:
                        # Protect every cell locked in admin_ops.manual_overrides natively inside SQL
                        set_clauses: list[str] = []
                        for c in updatable:
                            set_clauses.append(
                                f'"{c}" = CASE WHEN EXISTS ('
                                f"SELECT 1 FROM admin_ops.manual_overrides mo "
                                f"WHERE mo.schema_name = %s AND mo.table_name = %s "
                                f'AND mo.record_pk = ({fqn}."{single_pk_col}")::text '
                                f"AND mo.field_name = %s"
                                f') THEN {fqn}."{c}" ELSE EXCLUDED."{c}" END'
                            )
                        params: list[Any] = []
                        for c in updatable:
                            params.extend([sch, tbl, c])
                        dcur.execute(
                            f'INSERT INTO {fqn} ({col_list_sql}) SELECT {col_list_sql} FROM "{tmp_tbl}" '
                            f"ON CONFLICT ({conflict_sql}) DO UPDATE SET {', '.join(set_clauses)}",
                            params,
                        )
                    else:
                        set_sql = ", ".join(f'"{c}" = EXCLUDED."{c}"' for c in updatable)
                        dcur.execute(
                            f'INSERT INTO {fqn} ({col_list_sql}) SELECT {col_list_sql} FROM "{tmp_tbl}" '
                            f"ON CONFLICT ({conflict_sql}) DO UPDATE SET {set_sql}"
                        )

                _sync_table_sequences(dst_conn, sch, tbl)
            dst_conn.commit()

            summary[f"{sch}.{tbl}"] = {
                "rows_processed": src_count,
                "locked_rows_in_target": locked_row_count,
            }
            log(
                f"Merged {sch}.{tbl}: rows={src_count:,}, locked_rows_in_target={locked_row_count}",
                stage="locked_merge",
            )

    return summary


def import_bundle(
    database_url: str,
    bundle_path: Path | str,
    mode: str = "locked_merge",  # empty_full | locked_merge | force_overwrite
    domains: list[str] | tuple[str, ...] | None = None,
    passphrase: str | None = None,
    confirm_target_db: str | None = None,
    skip_pre_restore_snapshot: bool = False,
    master_secret: str | None = None,
    actor: str = "cli",
    service_root: Path | None = None,
    tracker: JobTracker | None = None,
) -> dict[str, Any]:
    """
    Import a verified DB Bundle v2 into target PG18 database under one of three safety modes:
      - empty_full: cold-boot restore (restores DDL + data -> rolls migrations forward -> re-encrypts secrets -> QA)
      - locked_merge: staging DB restore + FK-ordered merge honoring manual_overrides & append-only sales -> QA
      - force_overwrite: requires confirm_target_db + auto pre-restore snapshot + truncate selected domains -> QA
    """
    if mode not in ("empty_full", "locked_merge", "force_overwrite"):
        raise ValueError(f"Unsupported import mode '{mode}'. Must be empty_full, locked_merge, or force_overwrite.")

    root = service_root or resolve_service_root()
    db_ops_dir = resolve_db_ops_dir(service_root=root)
    effective_master = resolve_master_secret(master_secret, service_root=root)
    target_info = parse_database_url(database_url)
    runner = PgToolRunner(service_root=root)
    log = tracker.log if tracker else (lambda msg, **kw: None)
    stage = tracker.update_stage if tracker else (lambda st, pct, details=None: None)

    if mode == "force_overwrite" and (confirm_target_db or "").strip() != target_info.database:
        raise ValueError(
            f"force_overwrite requires confirm_target_db='{target_info.database}' for safety confirmation."
        )

    bpath = Path(bundle_path)
    extract_dir = Path(tempfile.mkdtemp(prefix="artfct_import_", dir=str(db_ops_dir / "tmp")))
    pre_restore_backup_id: str | None = None
    staging_db_name: str | None = None

    try:
        # 1. Decrypt (if needed), unpack, and strictly verify SHA-256 checksums
        stage("verifying_bundle", 8)
        log(f"Unpacking and verifying bundle '{bpath.name}' (mode={mode})...", stage="verifying_bundle")
        verify_info = unpack_and_verify_bundle(bpath, extract_dir, passphrase=passphrase)
        manifest = verify_info["manifest"]
        bundle_id = str(manifest["bundle_id"])
        bundle_domains = list(manifest.get("domains") or [])
        selected_domains = normalize_domains(domains, default_all=True) if domains else bundle_domains
        selected_domains = [d for d in selected_domains if d in bundle_domains]
        if not selected_domains:
            raise ValueError(f"No matching domains in bundle. Available: {bundle_domains}")

        # 2. Check target DB state
        with psycopg.connect(database_url, connect_timeout=10) as conn:
            superuser = _is_superuser(conn)
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT schema_name FROM information_schema.schemata
                    WHERE schema_name = ANY(%s)
                    """,
                    (list(ISOLATED_SCHEMAS),),
                )
                existing_schemas = [str(r[0]) for r in cur.fetchall()]
                target_has_data = False
                if existing_schemas:
                    cur.execute(
                        """
                        SELECT table_schema, table_name FROM information_schema.tables
                        WHERE table_schema = ANY(%s) AND table_type = 'BASE TABLE'
                        """,
                        (existing_schemas,),
                    )
                    for sch, tbl in cur.fetchall():
                        if sch == "admin_ops" and tbl in ("schema_migrations", "db_ops_jobs", "db_ops_job_logs", "maintenance_locks"):
                            continue
                        cur.execute(f'SELECT 1 FROM "{sch}"."{tbl}" LIMIT 1')
                        if cur.fetchone():
                            target_has_data = True
                            break

        if mode == "empty_full" and target_has_data:
            raise RuntimeError(
                "Target database already contains data in isolated schemas; refusing empty_full. "
                "Use locked_merge or force_overwrite instead."
            )

        # Acquire maintenance lock (no-op if empty target DB without admin_ops.maintenance_locks yet)
        with MaintenanceLock(
            database_url=database_url,
            reason=f"db_ops import ({mode}) from {bundle_id}",
            holder_job_id=tracker.job_id if tracker else None,
            holder_actor=actor,
            tracker=tracker,
        ):
            # 3. Auto pre-restore protection snapshot for non-empty target DB
            if target_has_data and not skip_pre_restore_snapshot:
                stage("pre_restore_snapshot", 18)
                snap = create_pre_restore_snapshot(
                    database_url=database_url,
                    reason=f"Auto protection snapshot before {mode} import of {bundle_id}",
                    created_by=actor,
                    job_id=tracker.job_id if tracker else None,
                    master_secret=effective_master,
                    service_root=root,
                    tracker=tracker,
                )
                pre_restore_backup_id = str(snap["bundle_id"])

            diff_summary: dict[str, Any] = {"mode": mode, "bundle_id": bundle_id, "domains": selected_domains}

            if mode == "empty_full":
                # Drop empty isolated schemas if present so pre-data DDL loads cleanly at exact bundle version
                stage("restoring_ddl", 30)
                log("Ensuring required PostgreSQL extensions and restoring 6-schema pre-data DDL...", stage="restoring_ddl")
                _ensure_required_extensions(database_url, manifest)
                with psycopg.connect(database_url, autocommit=True, connect_timeout=15) as conn:
                    with conn.cursor() as cur:
                        for sch in ISOLATED_SCHEMAS:
                            cur.execute(f'DROP SCHEMA IF EXISTS "{sch}" CASCADE')
                pre_ddl = extract_dir / "db" / "schema_pre_data.sql"
                post_ddl = extract_dir / "db" / "schema_post_data.sql"
                legacy_ddl = extract_dir / "db" / "schema_ddl.sql"
                if pre_ddl.exists():
                    runner.psql_file(database_url, pre_ddl)
                else:
                    runner.psql_file(database_url, legacy_ddl)

                stage("restoring_domains", 45)
                for dom in selected_domains:
                    dump_rel = (manifest.get("domain_files") or {}).get(dom)
                    if not dump_rel:
                        continue
                    dump_file = extract_dir / dump_rel
                    if not dump_file.exists():
                        continue
                    log(f"Restoring domain '{dom}' data...", stage="restoring_domains")
                    restore_args = ["--data-only", "--no-owner", "--no-privileges", "--exit-on-error"]
                    if superuser and not pre_ddl.exists():
                        restore_args.append("--disable-triggers")
                    runner.pg_restore_from_file(database_url, dump_file, restore_args)

                if post_ddl.exists():
                    stage("building_indexes_and_fks", 65)
                    log("Building indexes, GIN trigrams, PKs & foreign keys (post-data DDL)...", stage="building_indexes_and_fks")
                    runner.psql_file(database_url, post_ddl)

                # Roll forward any newer migrations cleanly (handles code newer than backup!)
                stage("forward_migrations", 72)
                log("Rolling forward SQL migrations to align with current codebase...", stage="forward_migrations")
                applied_fwd, skipped_fwd = run_migrations(database_url, root / "migrations", dry_run=False)
                diff_summary["forward_migrations"] = {"applied": applied_fwd, "skipped": skipped_fwd}

                # Restore public settings & re-encrypt secrets with target master key
                stage("restoring_settings", 80)
                with psycopg.connect(database_url, connect_timeout=15) as conn:
                    set_stats = _restore_integration_settings(
                        conn=conn,
                        extract_dir=extract_dir,
                        bundle_id=bundle_id,
                        master_secret=effective_master,
                        passphrase=passphrase,
                        overwrite_existing=True,
                        tracker=tracker,
                    )
                diff_summary["settings"] = set_stats

            elif mode == "locked_merge":
                # Enforce bundle.schema_version <= target.schema_version
                with psycopg.connect(database_url, connect_timeout=10) as conn:
                    with conn.cursor() as cur:
                        cur.execute("SELECT COALESCE(MAX(version), '0000') FROM admin_ops.schema_migrations")
                        target_max_mig = str(cur.fetchone()[0])
                bundle_max_mig = str(manifest.get("schema_version") or "0000")
                if bundle_max_mig > target_max_mig:
                    raise RuntimeError(
                        f"Cannot locked_merge newer schema ({bundle_max_mig}) into older target ({target_max_mig}). "
                        "Apply migrations on target first."
                    )

                # Create isolated staging database on same PG18 instance
                staging_db_name = f"_dbops_stage_{uuid.uuid4().hex[:10]}"
                admin_url = replace_database_in_url(database_url, "postgres")
                staging_url = replace_database_in_url(database_url, staging_db_name)

                stage("creating_staging_db", 28)
                log(f"Creating isolated staging database '{staging_db_name}'...", stage="creating_staging_db")
                with psycopg.connect(admin_url, autocommit=True, connect_timeout=10) as aconn:
                    with aconn.cursor() as cur:
                        cur.execute(f'CREATE DATABASE "{staging_db_name}"')

                stage("loading_staging_db", 40)
                _ensure_required_extensions(staging_url, manifest)
                # Staging DB only needs pre-data table structures (no indexes/FKs needed for COPY read!) -> blazing fast!
                pre_ddl = extract_dir / "db" / "schema_pre_data.sql"
                legacy_ddl = extract_dir / "db" / "schema_ddl.sql"
                runner.psql_file(staging_url, pre_ddl if pre_ddl.exists() else legacy_ddl)
                for dom in selected_domains:
                    dump_rel = (manifest.get("domain_files") or {}).get(dom)
                    if not dump_rel:
                        continue
                    dump_file = extract_dir / dump_rel
                    if not dump_file.exists():
                        continue
                    restore_args = ["--data-only", "--no-owner", "--no-privileges", "--exit-on-error"]
                    if superuser and not pre_ddl.exists():
                        restore_args.append("--disable-triggers")
                    runner.pg_restore_from_file(staging_url, dump_file, restore_args)

                stage("merging_with_locks", 60)
                log("Merging staging data into target while protecting manual_overrides & append-only sales...", stage="merging_with_locks")
                merge_stats = _merge_from_staging_db(
                    staging_url=staging_url,
                    target_url=database_url,
                    domains=selected_domains,
                    tracker=tracker,
                )
                diff_summary["merged_tables"] = merge_stats

                if "governance" in selected_domains:
                    stage("restoring_settings", 80)
                    with psycopg.connect(database_url, connect_timeout=15) as conn:
                        set_stats = _restore_integration_settings(
                            conn=conn,
                            extract_dir=extract_dir,
                            bundle_id=bundle_id,
                            master_secret=effective_master,
                            passphrase=passphrase,
                            overwrite_existing=False,
                            tracker=tracker,
                        )
                    diff_summary["settings"] = set_stats

            elif mode == "force_overwrite":
                # Guard: if overwriting catalog, ensure dependent domains aren't silently broken
                if "catalog" in selected_domains and ("price_engine" not in selected_domains or "grading_intel" not in selected_domains):
                    raise ValueError(
                        "force_overwrite of 'catalog' requires also selecting 'price_engine' and 'grading_intel' "
                        "to preserve referential integrity."
                    )

                stage("truncating_domains", 35)
                with psycopg.connect(database_url, connect_timeout=15) as conn:
                    tables_to_clear = _get_domain_tables(conn, selected_domains)
                    # Never truncate schema_migrations when control-plane stays intact
                    tables_to_clear = [t for t in tables_to_clear if t != ("admin_ops", "schema_migrations")]
                    if tables_to_clear:
                        fqns = ", ".join(f'"{s}"."{t}"' for s, t in tables_to_clear)
                        log(f"Truncating {len(tables_to_clear)} tables across domains {selected_domains}...", stage="truncating_domains")
                        with conn.cursor() as cur:
                            cur.execute(f"TRUNCATE TABLE {fqns} RESTART IDENTITY CASCADE")
                        conn.commit()

                stage("restoring_domains", 50)
                for dom in selected_domains:
                    dump_rel = (manifest.get("domain_files") or {}).get(dom)
                    if not dump_rel:
                        continue
                    dump_file = extract_dir / dump_rel
                    if not dump_file.exists():
                        continue
                    log(f"Restoring domain '{dom}' data...", stage="restoring_domains")
                    # Exclude schema_migrations table during governance overwrite (target already has current migrations)
                    restore_args = ["--data-only", "--no-owner", "--no-privileges", "--exit-on-error"]
                    if superuser:
                        restore_args.append("--disable-triggers")
                    if dom == "governance":
                        # Restore each governance table except schema_migrations cleanly via TOC filter or staging
                        with psycopg.connect(database_url, autocommit=True, connect_timeout=10) as conn:
                            with conn.cursor() as cur:
                                cur.execute("DELETE FROM admin_ops.schema_migrations")
                    runner.pg_restore_from_file(database_url, dump_file, restore_args)

                # Re-align migrations cleanly in case bundle was older than current codebase
                stage("forward_migrations", 72)
                applied_fwd, skipped_fwd = run_migrations(database_url, root / "migrations", dry_run=False)
                diff_summary["forward_migrations"] = {"applied": applied_fwd, "skipped": skipped_fwd}

                if "governance" in selected_domains:
                    stage("restoring_settings", 80)
                    with psycopg.connect(database_url, connect_timeout=15) as conn:
                        set_stats = _restore_integration_settings(
                            conn=conn,
                            extract_dir=extract_dir,
                            bundle_id=bundle_id,
                            master_secret=effective_master,
                            passphrase=passphrase,
                            overwrite_existing=True,
                            tracker=tracker,
                        )
                    diff_summary["settings"] = set_stats

            # 4. Run 10-gate Pure-DB Consistency QA (includes refresh_card_price_summary)
            stage("running_qa", 90)
            log("Running 10-gate pure-DB consistency QA...", stage="running_qa")
            qa_report = run_db_qa(
                database_url=database_url,
                expected_manifest=manifest if mode in ("empty_full", "force_overwrite") else None,
                master_secret=effective_master,
                service_root=root,
                refresh_price_summary=True,
            )
            log(
                f"QA finished: {qa_report['passed_count']}/{qa_report['total_count']} gates passed",
                level="INFO" if qa_report["passed"] else "WARN",
                stage="running_qa",
            )

            return {
                "ok": bool(qa_report["passed"]),
                "mode": mode,
                "bundle_id": bundle_id,
                "domains": selected_domains,
                "pre_restore_backup_id": pre_restore_backup_id,
                "diff_summary": diff_summary,
                "qa_report": qa_report,
            }
    finally:
        if staging_db_name:
            try:
                admin_url = replace_database_in_url(database_url, "postgres")
                with psycopg.connect(admin_url, autocommit=True, connect_timeout=10) as aconn:
                    with aconn.cursor() as cur:
                        cur.execute(f'DROP DATABASE IF EXISTS "{staging_db_name}" WITH (FORCE)')
            except Exception:
                pass
        shutil.rmtree(extract_dir, ignore_errors=True)


def rollback_restore(
    database_url: str,
    job_id: str | None = None,
    backup_id: str | None = None,
    actor: str = "cli",
    master_secret: str | None = None,
    service_root: Path | None = None,
    tracker: JobTracker | None = None,
) -> dict[str, Any]:
    """One-click rollback using a pre-restore protection snapshot recorded on a job or backup_id."""
    root = service_root or resolve_service_root()
    target_info = parse_database_url(database_url)
    resolved_backup_id = backup_id
    local_path: str | None = None

    with psycopg.connect(database_url, connect_timeout=10) as conn:
        with conn.cursor(row_factory=dict_row) as cur:
            if not resolved_backup_id and job_id:
                cur.execute(
                    "SELECT pre_restore_backup_id FROM admin_ops.db_ops_jobs WHERE job_id = %s",
                    (job_id,),
                )
                row = cur.fetchone()
                if row and row.get("pre_restore_backup_id"):
                    resolved_backup_id = str(row["pre_restore_backup_id"])

            if not resolved_backup_id:
                raise ValueError("Cannot rollback: no pre_restore_backup_id found for the specified job_id / backup_id.")

            cur.execute(
                "SELECT backup_id, local_path, local_status FROM admin_ops.db_backup_records WHERE backup_id = %s",
                (resolved_backup_id,),
            )
            brow = cur.fetchone()
            if not brow or not brow.get("local_path"):
                raise FileNotFoundError(f"Pre-restore backup record '{resolved_backup_id}' not found.")
            local_path = str(brow["local_path"])

    if not Path(local_path).exists():
        raise FileNotFoundError(f"Pre-restore snapshot file missing on disk: {local_path}")

    if tracker:
        tracker.log(f"Rolling back database using pre-restore snapshot '{resolved_backup_id}'...", stage="rollback")

    res = import_bundle(
        database_url=database_url,
        bundle_path=Path(local_path),
        mode="force_overwrite",
        domains=list(ALL_DOMAINS),
        confirm_target_db=target_info.database,
        skip_pre_restore_snapshot=True,
        master_secret=master_secret,
        actor=actor,
        service_root=root,
        tracker=tracker,
    )
    res["rolled_back_to_backup_id"] = resolved_backup_id
    return res
