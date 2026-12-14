"""System-level Portable DB Bundle v2 exporter and verifier (pure database, zero media files)."""
from __future__ import annotations

import json
import os
import shutil
import tarfile
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import psycopg
from psycopg.rows import dict_row

from . import DB_BUNDLE_FORMAT_VERSION
from .constants import (
    ADMIN_OPS_GOVERNANCE_TABLES,
    ADMIN_OPS_LOG_TABLES,
    ISOLATED_SCHEMAS,
    normalize_domains,
    resolve_db_ops_dir,
    resolve_master_secret,
    resolve_service_root,
)
from .crypto import (
    decrypt_file_chunked,
    decrypt_secrets_envelope,
    decrypt_setting_value,
    encrypt_file_chunked,
    encrypt_secrets_envelope,
    inspect_encrypted_header,
    is_encrypted_container,
    mask_secret_hint,
    sha256_file,
)
from .job_tracker import JobTracker
from .pg_tools import PgToolRunner, get_pg_server_version


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _utc_stamp() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")


def _existing_tables_in_schema(conn: psycopg.Connection, schema: str) -> set[str]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT table_name
            FROM information_schema.tables
            WHERE table_schema = %s AND table_type = 'BASE TABLE'
            """,
            (schema,),
        )
        return {str(r[0]) for r in cur.fetchall()}


def _collect_table_counts(conn: psycopg.Connection) -> dict[str, int]:
    counts: dict[str, int] = {}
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
        tables = cur.fetchall()
        for sch, tbl in tables:
            cur.execute(f'SELECT COUNT(*) FROM "{sch}"."{tbl}"')
            row = cur.fetchone()
            counts[f"{sch}.{tbl}"] = int(row[0]) if row else 0
    return counts


def _collect_applied_migrations(conn: psycopg.Connection) -> list[dict[str, str]]:
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT to_regclass('admin_ops.schema_migrations') AS tbl")
        if not (cur.fetchone() or {}).get("tbl"):
            return []
        cur.execute("SELECT version, checksum FROM admin_ops.schema_migrations ORDER BY version")
        return [{"version": str(r["version"]), "checksum": str(r["checksum"])} for r in cur.fetchall()]


def _collect_required_extensions(conn: psycopg.Connection) -> list[str]:
    with conn.cursor() as cur:
        cur.execute("SELECT extname FROM pg_extension WHERE extname <> 'plpgsql' ORDER BY extname")
        exts = [str(r[0]) for r in cur.fetchall()]
    if "pg_trgm" not in exts:
        exts.append("pg_trgm")
    return sorted(set(exts))


def _export_integration_settings(
    conn: psycopg.Connection,
    config_dir: Path,
    bundle_id: str,
    include_secrets: bool,
    passphrase: str | None,
    master_secret: str,
) -> dict[str, Any]:
    """Export public settings + AI prompts, and optionally passphrase-wrapped secret settings envelope."""
    config_dir.mkdir(parents=True, exist_ok=True)
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT to_regclass('admin_ops.integration_settings') AS tbl")
        has_tbl = bool((cur.fetchone() or {}).get("tbl"))
        rows = []
        if has_tbl:
            cur.execute(
                """
                SELECT setting_key, category, is_secret, value_plain, value_encrypted, value_hint, updated_by, updated_at
                FROM admin_ops.integration_settings
                ORDER BY category, setting_key
                """
            )
            rows = cur.fetchall()

    public_settings: list[dict[str, Any]] = []
    secret_plain_map: dict[str, dict[str, Any]] = {}
    secret_keys_required: list[dict[str, Any]] = []

    for r in rows:
        key = str(r["setting_key"])
        category = str(r["category"])
        is_secret = bool(r["is_secret"])
        updated_by = str(r.get("updated_by") or "system")
        updated_at = r["updated_at"].isoformat() if r.get("updated_at") else _utc_now_iso()

        if not is_secret:
            public_settings.append(
                {
                    "setting_key": key,
                    "category": category,
                    "is_secret": False,
                    "value_plain": r.get("value_plain"),
                    "value_hint": r.get("value_hint"),
                    "updated_by": updated_by,
                    "updated_at": updated_at,
                }
            )
        else:
            has_cipher = bool(r.get("value_encrypted"))
            hint = str(r.get("value_hint") or "")
            secret_keys_required.append(
                {
                    "setting_key": key,
                    "category": category,
                    "configured_on_source": has_cipher,
                    "value_hint": hint,
                }
            )
            if include_secrets and has_cipher:
                if not master_secret:
                    raise RuntimeError(
                        "Cannot include secrets in export: CARD_INTEL_SETTINGS_MASTER_KEY is not configured."
                    )
                plaintext = decrypt_setting_value(str(r["value_encrypted"]), master_secret)
                secret_plain_map[key] = {
                    "category": category,
                    "value": plaintext,
                    "value_hint": hint or mask_secret_hint(plaintext),
                    "updated_by": updated_by,
                    "updated_at": updated_at,
                }

    (config_dir / "settings_public.json").write_text(
        json.dumps(
            {
                "format": "artfct-settings-public-v2",
                "bundle_id": bundle_id,
                "count": len(public_settings),
                "settings": public_settings,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )

    (config_dir / "secret_keys_required.json").write_text(
        json.dumps(
            {
                "format": "artfct-secret-keys-required-v2",
                "bundle_id": bundle_id,
                "secrets_included": include_secrets and len(secret_plain_map) > 0,
                "keys": secret_keys_required,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )

    secrets_included_count = 0
    if include_secrets:
        if not passphrase:
            raise ValueError("Passphrase is required when include_secrets=True")
        envelope = encrypt_secrets_envelope(secret_plain_map, passphrase, bundle_id)
        (config_dir / "settings_secrets.enc.json").write_text(
            json.dumps(envelope, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        secrets_included_count = len(secret_plain_map)

    return {
        "public_count": len(public_settings),
        "secret_keys_total": len(secret_keys_required),
        "secrets_included_count": secrets_included_count,
    }


def _dump_domain(
    runner: PgToolRunner,
    database_url: str,
    domain: str,
    out_file: Path,
    admin_ops_tables: set[str],
) -> bool:
    """Dump a single domain's data in PostgreSQL custom compressed format (-Fc --data-only)."""
    base_args = ["-Fc", "--compress=6", "--data-only", "--no-owner", "--no-privileges"]
    if domain in ("catalog", "price_engine", "grading_intel"):
        runner.pg_dump_to_file(database_url, out_file, [*base_args, "-n", domain])
        return True
    if domain == "governance":
        targets = [t for t in ADMIN_OPS_GOVERNANCE_TABLES if t in admin_ops_tables]
        if not targets:
            return False
        table_args: list[str] = []
        for t in targets:
            table_args.extend(["-t", f"admin_ops.{t}"])
        runner.pg_dump_to_file(database_url, out_file, [*base_args, *table_args])
        return True
    if domain == "ops_logs":
        args = [*base_args, "-n", "ocr_ops", "-n", "telemetry"]
        for t in ADMIN_OPS_LOG_TABLES:
            if t in admin_ops_tables:
                args.extend(["-t", f"admin_ops.{t}"])
        runner.pg_dump_to_file(database_url, out_file, args)
        return True
    raise ValueError(f"Unknown domain: {domain}")


def _write_tar_gz(src_dir: Path, out_tar_gz: Path) -> None:
    tmp_tar = out_tar_gz.with_suffix(out_tar_gz.suffix + ".tmp")
    with tarfile.open(tmp_tar, "w:gz", compresslevel=1) as tf:
        for file_path in sorted(src_dir.rglob("*")):
            if file_path.is_file():
                arcname = file_path.relative_to(src_dir).as_posix()
                tf.add(file_path, arcname=arcname)
    os.replace(tmp_tar, out_tar_gz)


def _safe_extract_tar_gz(tar_path: Path, dst_dir: Path) -> None:
    dst_resolved = dst_dir.resolve()
    with tarfile.open(tar_path, "r:gz") as tf:
        for member in tf.getmembers():
            if member.issym() or member.islnk():
                raise ValueError(f"Refusing symlink inside bundle archive: {member.name}")
            target_path = (dst_resolved / member.name).resolve()
            if not str(target_path).startswith(str(dst_resolved)):
                raise ValueError(f"Path traversal detected in bundle archive: {member.name}")
        tf.extractall(dst_resolved)


def export_bundle(
    database_url: str,
    domains: list[str] | tuple[str, ...] | None = None,
    output_dir: Path | str | None = None,
    bundle_kind: str = "export",  # export | backup | pre_restore
    bundle_id: str | None = None,
    encrypt_container: bool = False,
    include_secrets: bool = False,
    passphrase: str | None = None,
    note: str = "",
    master_secret: str | None = None,
    service_root: Path | None = None,
    tracker: JobTracker | None = None,
) -> dict[str, Any]:
    """
    Export selected pure-database domains into a verified DB Bundle v2 archive
    (.tar.gz for plain export or .artfctdb.enc + .meta.json for encrypted backup/DR).
    """
    root = service_root or resolve_service_root()
    selected_domains = normalize_domains(domains, default_all=(bundle_kind in ("backup", "pre_restore")))
    effective_master = resolve_master_secret(master_secret, service_root=root)

    if encrypt_container and not passphrase:
        raise ValueError("Passphrase is required when encrypt_container=True")
    if include_secrets and not passphrase:
        raise ValueError("Passphrase is required when include_secrets=True")

    prefix = {"backup": "bkp", "pre_restore": "pre", "export": "exp"}.get(bundle_kind, "exp")
    bid = bundle_id or f"{prefix}_{_utc_stamp()}"

    db_ops_dir = resolve_db_ops_dir(service_root=root)
    if output_dir:
        out_dir = Path(output_dir)
    else:
        sub = {"backup": "backups", "pre_restore": "pre_restore", "export": "exports"}.get(bundle_kind, "exports")
        out_dir = db_ops_dir / sub
    out_dir.mkdir(parents=True, exist_ok=True)

    runner = PgToolRunner(service_root=root)
    log = tracker.log if tracker else (lambda msg, **kw: None)
    stage = tracker.update_stage if tracker else (lambda st, pct, details=None: None)

    stage("inspecting_source", 5, {"domains": selected_domains, "pg_tools_mode": runner.mode})
    log(f"Starting DB bundle export id={bid}, kind={bundle_kind}, domains={selected_domains} (pg_tools={runner.mode})", stage="export")

    pg_version = get_pg_server_version(database_url)
    with psycopg.connect(database_url, connect_timeout=15) as conn:
        admin_ops_tables = _existing_tables_in_schema(conn, "admin_ops")
        table_counts = _collect_table_counts(conn)
        applied_migrations = _collect_applied_migrations(conn)
        required_extensions = _collect_required_extensions(conn)

    max_migration = applied_migrations[-1]["version"] if applied_migrations else "0000_unknown"
    work_dir = Path(tempfile.mkdtemp(prefix=f"artfct_{bid}_", dir=str(db_ops_dir / "tmp")))

    try:
        db_dir = work_dir / "db"
        cfg_dir = work_dir / "config"
        db_dir.mkdir(parents=True, exist_ok=True)
        cfg_dir.mkdir(parents=True, exist_ok=True)

        # 1. Dump complete 6-schema DDL split into pre-data (tables/types/functions) and post-data (indexes/FKs)
        #    for 3-5x faster cold-boot restore (bulk index build after COPY), plus combined schema_ddl.sql fallback.
        if tracker:
            tracker.check_cancelled()
        stage("dumping_schema_ddl", 15)
        log("Dumping 6-schema DDL (pre-data + post-data)...", stage="dumping_schema_ddl")
        ddl_base = ["--no-owner", "--no-privileges"]
        for sch in ISOLATED_SCHEMAS:
            ddl_base.extend(["-n", sch])
        runner.pg_dump_to_file(database_url, db_dir / "schema_pre_data.sql", ["--section=pre-data", *ddl_base])
        runner.pg_dump_to_file(database_url, db_dir / "schema_post_data.sql", ["--section=post-data", *ddl_base])

        # 2. Dump each selected domain (--data-only -Fc)
        domain_files: dict[str, str] = {}
        pct_step = max(1, int(50 / max(1, len(selected_domains))))
        cur_pct = 20
        for dom in selected_domains:
            if tracker:
                tracker.check_cancelled()
            stage(f"dumping_{dom}", cur_pct)
            log(f"Dumping domain '{dom}' (--data-only -Fc)...", stage=f"dumping_{dom}")
            dump_path = db_dir / f"{dom}.dump"
            wrote = _dump_domain(runner, database_url, dom, dump_path, admin_ops_tables)
            if wrote and dump_path.exists():
                domain_files[dom] = f"db/{dom}.dump"
            cur_pct += pct_step

        # 3. Export integration_settings (public + AI prompts + optional passphrase-encrypted secrets envelope)
        if tracker:
            tracker.check_cancelled()
        stage("exporting_settings", 72)
        log(f"Exporting integration settings (include_secrets={include_secrets})...", stage="exporting_settings")
        with psycopg.connect(database_url, connect_timeout=15) as conn:
            settings_stats = _export_integration_settings(
                conn=conn,
                config_dir=cfg_dir,
                bundle_id=bid,
                include_secrets=include_secrets,
                passphrase=passphrase,
                master_secret=effective_master,
            )

        # 4. Build per-file SHA-256 table & manifest.json
        stage("building_manifest", 78)
        file_checksums: dict[str, dict[str, Any]] = {}
        for fp in sorted(work_dir.rglob("*")):
            if fp.is_file():
                rel = fp.relative_to(work_dir).as_posix()
                file_checksums[rel] = {
                    "sha256": sha256_file(fp),
                    "size_bytes": fp.stat().st_size,
                }

        manifest: dict[str, Any] = {
            "format_version": DB_BUNDLE_FORMAT_VERSION,
            "bundle_id": bid,
            "bundle_kind": bundle_kind,
            "created_at": _utc_now_iso(),
            "note": note,
            "pg_version": pg_version,
            "schema_version": max_migration,
            "applied_migrations": applied_migrations,
            "required_extensions": required_extensions,
            "schemas": list(ISOLATED_SCHEMAS),
            "domains": selected_domains,
            "domain_files": domain_files,
            "includes_secrets": bool(include_secrets),
            "encrypted_container": bool(encrypt_container),
            "settings_stats": settings_stats,
            "table_counts": table_counts,
            "files": file_checksums,
        }
        manifest_path = work_dir / "manifest.json"
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

        # Write checksums.sha256 covering all files including manifest.json
        checksum_lines: list[str] = []
        for fp in sorted(work_dir.rglob("*")):
            if fp.is_file() and fp.name != "checksums.sha256":
                rel = fp.relative_to(work_dir).as_posix()
                checksum_lines.append(f"{sha256_file(fp)}  {rel}")
        (work_dir / "checksums.sha256").write_text("\n".join(checksum_lines) + "\n", encoding="utf-8")

        # 5. Pack archive (.tar.gz) and optionally stream-encrypt (.artfctdb.enc)
        stage("packing_archive", 84)
        log("Packing bundle tar.gz archive...", stage="packing_archive")
        tmp_tar = out_dir / f"{bid}.tar.gz.building"
        _write_tar_gz(work_dir, tmp_tar)

        if encrypt_container:
            stage("encrypting_container", 90)
            final_artifact = out_dir / f"{bid}.artfctdb.enc"
            log("Stream-encrypting bundle with scrypt + chunked AES-256-GCM...", stage="encrypting_container")
            enc_info = encrypt_file_chunked(tmp_tar, final_artifact, passphrase or "", bundle_id=bid)
            tmp_tar.unlink(missing_ok=True)
            artifact_sha256 = enc_info["sha256"]
            artifact_size = enc_info["encrypted_size"]
        else:
            final_artifact = out_dir / f"{bid}.tar.gz"
            os.replace(tmp_tar, final_artifact)
            artifact_sha256 = sha256_file(final_artifact)
            artifact_size = final_artifact.stat().st_size

        # Write sidecar .sha256 and non-sensitive .meta.json (for fast remote/local listing without decryption)
        sha_sidecar = out_dir / f"{final_artifact.name}.sha256"
        sha_sidecar.write_text(f"{artifact_sha256}  {final_artifact.name}\n", encoding="utf-8")

        meta_obj = {
            "format_version": DB_BUNDLE_FORMAT_VERSION,
            "backup_id": bid,
            "bundle_kind": bundle_kind,
            "filename": final_artifact.name,
            "created_at": manifest["created_at"],
            "note": note,
            "pg_version": pg_version,
            "schema_version": max_migration,
            "domains": selected_domains,
            "encrypted": bool(encrypt_container),
            "includes_secrets": bool(include_secrets),
            "size_bytes": artifact_size,
            "sha256": artifact_sha256,
            "cards_count": table_counts.get("catalog.cards", 0),
            "sets_count": table_counts.get("catalog.sets", 0),
        }
        meta_sidecar = out_dir / f"{bid}.meta.json"
        meta_sidecar.write_text(json.dumps(meta_obj, ensure_ascii=False, indent=2), encoding="utf-8")

        stage("export_done", 98, {"artifact": final_artifact.name, "size_bytes": artifact_size})
        log(
            f"Export complete: {final_artifact.name} ({artifact_size:,} bytes, sha256={artifact_sha256[:16]}...)",
            stage="export_done",
        )
        return {
            "bundle_id": bid,
            "bundle_kind": bundle_kind,
            "artifact_path": str(final_artifact),
            "download_filename": final_artifact.name,
            "sha256_path": str(sha_sidecar),
            "meta_path": str(meta_sidecar),
            "size_bytes": artifact_size,
            "sha256": artifact_sha256,
            "encrypted": bool(encrypt_container),
            "includes_secrets": bool(include_secrets),
            "schema_version": max_migration,
            "pg_version": pg_version,
            "domains": selected_domains,
            "meta": meta_obj,
            "manifest": manifest,
        }
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


def unpack_and_verify_bundle(
    bundle_path: Path,
    extract_dir: Path,
    passphrase: str | None = None,
    verify_secrets_envelope: bool = True,
) -> dict[str, Any]:
    """
    Decrypt (if .artfctdb.enc), unpack into extract_dir, and verify all SHA-256 checksums
    and optional secrets envelope integrity.
    """
    if not bundle_path.exists() or not bundle_path.is_file():
        raise FileNotFoundError(f"Bundle file not found: {bundle_path}")

    # Check sidecar .sha256 if present
    actual_outer_sha = sha256_file(bundle_path)
    sidecar_sha = bundle_path.parent / f"{bundle_path.name}.sha256"
    sidecar_verified = None
    if sidecar_sha.exists():
        expected_line = sidecar_sha.read_text(encoding="utf-8", errors="ignore").strip().splitlines()[0]
        expected_hash = expected_line.split()[0].strip().lower()
        if expected_hash != actual_outer_sha.lower():
            raise ValueError(
                f"Outer SHA-256 mismatch for {bundle_path.name}: expected {expected_hash}, got {actual_outer_sha}"
            )
        sidecar_verified = True

    encrypted = is_encrypted_container(bundle_path)
    tar_to_extract = bundle_path
    container_header: dict[str, Any] | None = None

    if encrypted:
        container_header = inspect_encrypted_header(bundle_path)
        if not passphrase:
            raise ValueError("Bundle is encrypted (.artfctdb.enc); recovery passphrase is required.")
        decrypted_tar = extract_dir.parent / f"{extract_dir.name}.decrypted.tar.gz"
        try:
            decrypt_file_chunked(bundle_path, decrypted_tar, passphrase)
            _safe_extract_tar_gz(decrypted_tar, extract_dir)
        finally:
            decrypted_tar.unlink(missing_ok=True)
    else:
        _safe_extract_tar_gz(tar_to_extract, extract_dir)

    manifest_path = extract_dir / "manifest.json"
    checksums_path = extract_dir / "checksums.sha256"
    if not manifest_path.exists() or not checksums_path.exists():
        raise ValueError("Invalid DB bundle: missing manifest.json or checksums.sha256")

    # Verify every file listed in checksums.sha256
    verified_files = 0
    for line in checksums_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        expected_hash, rel_path = line.split(None, 1)
        fp = (extract_dir / rel_path.strip()).resolve()
        if not str(fp).startswith(str(extract_dir.resolve())) or not fp.exists():
            raise ValueError(f"Bundle missing checksummed file: {rel_path}")
        actual = sha256_file(fp)
        if actual.lower() != expected_hash.lower():
            raise ValueError(f"Bundle file corrupted ({rel_path}): expected {expected_hash}, got {actual}")
        verified_files += 1

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    bundle_id = str(manifest.get("bundle_id") or "")

    # Verify secrets envelope if present and passphrase supplied
    secrets_envelope_ok: bool | None = None
    secrets_count = 0
    enc_secrets_path = extract_dir / "config" / "settings_secrets.enc.json"
    if enc_secrets_path.exists():
        envelope = json.loads(enc_secrets_path.read_text(encoding="utf-8"))
        secrets_count = int(envelope.get("key_count", 0))
        if verify_secrets_envelope and passphrase:
            decrypt_secrets_envelope(envelope, passphrase, bundle_id)
            secrets_envelope_ok = True

    req_keys_path = extract_dir / "config" / "secret_keys_required.json"
    secret_keys_required = (
        json.loads(req_keys_path.read_text(encoding="utf-8")).get("keys", [])
        if req_keys_path.exists()
        else []
    )

    return {
        "valid": True,
        "bundle_id": bundle_id,
        "encrypted": encrypted,
        "outer_sha256": actual_outer_sha,
        "sidecar_sha256_verified": sidecar_verified,
        "verified_inner_files": verified_files,
        "container_header": container_header,
        "secrets_envelope_present": enc_secrets_path.exists(),
        "secrets_envelope_verified": secrets_envelope_ok,
        "secrets_count": secrets_count,
        "secret_keys_required": secret_keys_required,
        "manifest": manifest,
    }


def verify_bundle(
    bundle_path: Path | str,
    database_url: str | None = None,
    passphrase: str | None = None,
    service_root: Path | None = None,
) -> dict[str, Any]:
    """Verify bundle integrity and optionally compare compatibility & row counts against target DB."""
    root = service_root or resolve_service_root()
    db_ops_dir = resolve_db_ops_dir(service_root=root)
    bpath = Path(bundle_path)
    tmp_dir = Path(tempfile.mkdtemp(prefix="artfct_verify_", dir=str(db_ops_dir / "tmp")))
    try:
        res = unpack_and_verify_bundle(bpath, tmp_dir, passphrase=passphrase)
        manifest = res["manifest"]

        target_diff: dict[str, Any] | None = None
        if database_url:
            with psycopg.connect(database_url, connect_timeout=10) as conn:
                target_counts = _collect_table_counts(conn)
                target_migs = _collect_applied_migrations(conn)
            target_max_mig = target_migs[-1]["version"] if target_migs else "0000_empty"
            bundle_max_mig = str(manifest.get("schema_version") or "0000_unknown")
            target_is_empty = sum(target_counts.values()) == 0
            can_locked_merge = (not target_is_empty) and (bundle_max_mig <= target_max_mig)

            bundle_counts = manifest.get("table_counts") or {}
            key_tables = [
                "catalog.games",
                "catalog.sets",
                "catalog.cards",
                "catalog.search_aliases",
                "price_engine.card_price_summary",
                "price_engine.owned_external_sales",
                "price_engine.partner_store_sales",
                "grading_intel.card_population_snapshots",
                "admin_ops.manual_overrides",
            ]
            row_comparison = {
                t: {
                    "bundle": int(bundle_counts.get(t, 0)),
                    "target": int(target_counts.get(t, 0)),
                    "delta": int(bundle_counts.get(t, 0)) - int(target_counts.get(t, 0)),
                }
                for t in key_tables
            }
            target_diff = {
                "target_is_empty": target_is_empty,
                "bundle_schema_version": bundle_max_mig,
                "target_schema_version": target_max_mig,
                "can_empty_full": target_is_empty,
                "can_locked_merge": can_locked_merge,
                "row_comparison": row_comparison,
            }

        res["target_compatibility"] = target_diff
        return res
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
