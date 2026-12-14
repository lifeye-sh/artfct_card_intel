"""Backup scheduler operations, local+off-site dual-copy upload, retention pruner, verify-drill & DR restore."""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import psycopg
from psycopg.rows import dict_row

from .bundle import export_bundle
from .constants import ALL_DOMAINS, resolve_db_ops_dir, resolve_master_secret, resolve_service_root
from .crypto import sha256_file
from .importer import import_bundle
from .job_tracker import JobTracker
from .pg_tools import replace_database_in_url
from .storage import BackupPolicyConfig, build_remote_backend, load_backup_policy_config


def _remote_key_for(prefix: str, filename: str) -> str:
    clean_prefix = prefix.strip("/")
    return f"{clean_prefix}/{filename}" if clean_prefix else filename


def run_full_backup(
    database_url: str,
    trigger_type: str = "manual",  # scheduled_daily | manual
    upload_remote: bool = True,
    encrypt_local: bool | None = None,
    passphrase: str | None = None,
    note: str = "",
    created_by: str = "system",
    policy_overrides: dict[str, Any] | None = None,
    master_secret: str | None = None,
    service_root: Path | None = None,
    tracker: JobTracker | None = None,
) -> dict[str, Any]:
    """
    Create a full 5-domain database backup locally, register it in admin_ops.db_backup_records,
    and (when upload_remote=True and remote storage is configured) upload encrypted .artfctdb.enc +
    .sha256 + .meta.json to the off-site private bucket.
    """
    root = service_root or resolve_service_root()
    policy = load_backup_policy_config(
        database_url=database_url,
        service_root=root,
        master_secret=master_secret,
        overrides=policy_overrides,
    )
    log = tracker.log if tracker else (lambda msg, **kw: None)
    stage = tracker.update_stage if tracker else (lambda st, pct, details=None: None)

    should_upload = bool(upload_remote and policy.remote_configured)
    # Per Decision 4: off-site DR backups MUST be client-side encrypted with recovery passphrase + secrets envelope
    must_encrypt = should_upload if encrypt_local is None else bool(encrypt_local or should_upload)
    eff_passphrase = (passphrase or policy.backup_passphrase or "").strip()

    if must_encrypt and not eff_passphrase:
        raise ValueError(
            "Recovery passphrase (BACKUP_ENCRYPTION_PASSPHRASE / --passphrase) is required for encrypted / off-site backups."
        )

    stage("exporting_backup", 10, {"trigger_type": trigger_type, "upload_remote": should_upload, "encrypted": must_encrypt})
    exp_res = export_bundle(
        database_url=database_url,
        domains=list(ALL_DOMAINS),
        bundle_kind="backup",
        encrypt_container=must_encrypt,
        include_secrets=must_encrypt,
        passphrase=eff_passphrase if must_encrypt else None,
        note=note or f"{trigger_type} full database backup",
        master_secret=master_secret,
        service_root=root,
        tracker=tracker,
    )

    backup_id = str(exp_res["bundle_id"])
    now = datetime.now(timezone.utc)
    expires_local = now + timedelta(days=policy.local_retention_days)
    expires_remote = (now + timedelta(days=policy.remote_retention_days)) if should_upload else None

    remote_driver = policy.remote_driver if should_upload else None
    remote_bucket = policy.remote_bucket if should_upload else None
    remote_key = _remote_key_for(policy.remote_prefix, exp_res["download_filename"]) if should_upload else None
    remote_status = "uploading" if should_upload else "not_configured"

    # Persist initial record in admin_ops.db_backup_records
    with psycopg.connect(database_url, autocommit=True, connect_timeout=10) as conn:
        with conn.cursor() as cur:
            fk_job_id = None
            if tracker and tracker.job_id:
                cur.execute("SELECT 1 FROM admin_ops.db_ops_jobs WHERE job_id = %s", (tracker.job_id,))
                if cur.fetchone():
                    fk_job_id = tracker.job_id
            cur.execute(
                """
                INSERT INTO admin_ops.db_backup_records (
                    backup_id, job_id, trigger_type, domains, schema_version, pg_version,
                    encrypted, includes_secrets, size_bytes, sha256,
                    local_path, local_status,
                    remote_driver, remote_bucket, remote_key, remote_status,
                    note, created_by, expires_local_at, expires_remote_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'present', %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (backup_id) DO UPDATE SET
                    size_bytes = EXCLUDED.size_bytes,
                    sha256 = EXCLUDED.sha256,
                    local_path = EXCLUDED.local_path,
                    local_status = 'present',
                    remote_driver = EXCLUDED.remote_driver,
                    remote_bucket = EXCLUDED.remote_bucket,
                    remote_key = EXCLUDED.remote_key,
                    remote_status = EXCLUDED.remote_status
                """,
                (
                    backup_id,
                    fk_job_id,
                    trigger_type,
                    exp_res["domains"],
                    exp_res["schema_version"],
                    exp_res["pg_version"],
                    exp_res["encrypted"],
                    exp_res["includes_secrets"],
                    exp_res["size_bytes"],
                    exp_res["sha256"],
                    exp_res["artifact_path"],
                    remote_driver,
                    remote_bucket,
                    remote_key,
                    remote_status,
                    note,
                    created_by,
                    expires_local,
                    expires_remote,
                ),
            )

    remote_upload_info: dict[str, Any] | None = None
    if should_upload:
        stage("uploading_remote", 92, {"driver": policy.remote_driver, "bucket": policy.remote_bucket})
        log(
            f"Uploading encrypted backup to off-site {policy.remote_driver}://{policy.remote_bucket}/{remote_key}...",
            stage="uploading_remote",
        )
        backend = build_remote_backend(policy)
        try:
            art_path = Path(exp_res["artifact_path"])
            sha_path = Path(exp_res["sha256_path"])
            meta_path = Path(exp_res["meta_path"])

            # Enrich meta.json with trigger_type & remote_key before uploading
            meta_obj = dict(exp_res["meta"])
            meta_obj["trigger_type"] = trigger_type
            meta_obj["remote_key"] = remote_key
            meta_path.write_text(json.dumps(meta_obj, ensure_ascii=False, indent=2), encoding="utf-8")

            up_main = backend.upload_file(art_path, remote_key or art_path.name, content_type="application/octet-stream")
            backend.upload_file(sha_path, _remote_key_for(policy.remote_prefix, sha_path.name), content_type="text/plain")
            backend.upload_file(meta_path, _remote_key_for(policy.remote_prefix, meta_path.name), content_type="application/json")
            remote_status = "uploaded"
            remote_upload_info = up_main
            log(f"Off-site upload succeeded (etag={up_main.get('etag', '')})", stage="uploading_remote")
        except Exception as exc:
            remote_status = "failed"
            with psycopg.connect(database_url, autocommit=True, connect_timeout=10) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        "UPDATE admin_ops.db_backup_records SET remote_status = 'failed' WHERE backup_id = %s",
                        (backup_id,),
                    )
            log(f"Off-site upload failed: {exc}", level="ERROR", stage="uploading_remote")
            raise

        with psycopg.connect(database_url, autocommit=True, connect_timeout=10) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE admin_ops.db_backup_records SET remote_status = 'uploaded' WHERE backup_id = %s",
                    (backup_id,),
                )

    return {
        "backup_id": backup_id,
        "trigger_type": trigger_type,
        "artifact_path": exp_res["artifact_path"],
        "download_filename": exp_res["download_filename"],
        "size_bytes": exp_res["size_bytes"],
        "sha256": exp_res["sha256"],
        "encrypted": exp_res["encrypted"],
        "includes_secrets": exp_res["includes_secrets"],
        "schema_version": exp_res["schema_version"],
        "remote_status": remote_status,
        "remote_key": remote_key,
        "remote_upload": remote_upload_info,
        "expires_local_at": expires_local.isoformat(),
        "expires_remote_at": expires_remote.isoformat() if expires_remote else None,
    }


def list_remote_backups(
    database_url: str | None = None,
    policy_overrides: dict[str, Any] | None = None,
    master_secret: str | None = None,
    service_root: Path | None = None,
) -> list[dict[str, Any]]:
    """
    Scan the off-site private object storage bucket for all *.meta.json descriptors.
    Works completely statelessly (even on a brand-new off-site host with an empty DB!).
    """
    root = service_root or resolve_service_root()
    policy = load_backup_policy_config(
        database_url=database_url,
        service_root=root,
        master_secret=master_secret,
        overrides=policy_overrides,
    )
    backend = build_remote_backend(policy)
    prefix = policy.remote_prefix.strip("/")
    list_prefix = f"{prefix}/" if prefix else ""
    objects = backend.list_objects(prefix=list_prefix)

    meta_objs = [o for o in objects if o.key.endswith(".meta.json")]
    entries: list[dict[str, Any]] = []
    for mo in meta_objs:
        try:
            raw = backend.get_bytes(mo.key)
            meta = json.loads(raw.decode("utf-8"))
            filename = str(meta.get("filename") or "")
            if not meta.get("remote_key") and filename:
                meta["remote_key"] = _remote_key_for(policy.remote_prefix, filename)
            meta["meta_key"] = mo.key
            meta["remote_driver"] = policy.remote_driver
            meta["remote_bucket"] = policy.remote_bucket
            entries.append(meta)
        except Exception:
            continue

    entries.sort(key=lambda x: str(x.get("created_at") or ""), reverse=True)
    return entries


def download_remote_backup(
    backup_id: str | None = None,
    remote_key: str | None = None,
    dest_dir: Path | str | None = None,
    database_url: str | None = None,
    policy_overrides: dict[str, Any] | None = None,
    master_secret: str | None = None,
    service_root: Path | None = None,
    tracker: JobTracker | None = None,
) -> dict[str, Any]:
    """Download an off-site encrypted backup archive (+ verify SHA-256) to local disk."""
    root = service_root or resolve_service_root()
    policy = load_backup_policy_config(
        database_url=database_url,
        service_root=root,
        master_secret=master_secret,
        overrides=policy_overrides,
    )
    backend = build_remote_backend(policy)
    log = tracker.log if tracker else (lambda msg, **kw: None)

    target_meta: dict[str, Any] | None = None
    resolved_key = remote_key
    if not resolved_key:
        remote_list = list_remote_backups(
            database_url=database_url,
            policy_overrides=policy_overrides,
            master_secret=master_secret,
            service_root=root,
        )
        if not remote_list:
            raise FileNotFoundError(
                f"No off-site backups found in {policy.remote_driver}://{policy.remote_bucket}/{policy.remote_prefix}"
            )
        if backup_id:
            for item in remote_list:
                if str(item.get("backup_id")) == backup_id:
                    target_meta = item
                    break
            if not target_meta:
                raise FileNotFoundError(f"Off-site backup '{backup_id}' not found in bucket '{policy.remote_bucket}'")
        else:
            target_meta = remote_list[0]  # Latest available off-site recovery point
        resolved_key = str(target_meta["remote_key"])

    filename = Path(resolved_key).name
    out_dir = Path(dest_dir) if dest_dir else (resolve_db_ops_dir(service_root=root) / "backups")
    out_dir.mkdir(parents=True, exist_ok=True)
    local_file = out_dir / filename

    log(f"Downloading off-site backup '{resolved_key}' -> {local_file}...", stage="downloading_remote")
    dl = backend.download_file(resolved_key, local_file)

    expected_sha = str((target_meta or {}).get("sha256") or "").strip().lower()
    if expected_sha and dl["sha256"].lower() != expected_sha:
        local_file.unlink(missing_ok=True)
        raise ValueError(f"Downloaded backup SHA-256 mismatch: expected {expected_sha}, got {dl['sha256']}")

    # Write local .sha256 sidecar
    (out_dir / f"{filename}.sha256").write_text(f"{dl['sha256']}  {filename}\n", encoding="utf-8")
    log(f"Downloaded & verified off-site backup ({dl['size_bytes']:,} bytes, sha256={dl['sha256'][:16]}...)", stage="downloading_remote")
    return {
        "backup_id": (target_meta or {}).get("backup_id") or backup_id or filename.split(".")[0],
        "remote_key": resolved_key,
        "local_path": str(local_file),
        "size_bytes": dl["size_bytes"],
        "sha256": dl["sha256"],
        "meta": target_meta,
    }


def _resolve_backup_local_file(
    database_url: str,
    backup_id: str,
    policy_overrides: dict[str, Any] | None = None,
    master_secret: str | None = None,
    service_root: Path | None = None,
    tracker: JobTracker | None = None,
) -> tuple[Path, dict[str, Any]]:
    """Locate backup file locally, or transparently fetch it from off-site storage if pruned/missing."""
    root = service_root or resolve_service_root()
    row: dict[str, Any] | None = None
    with psycopg.connect(database_url, connect_timeout=10) as conn:
        with conn.cursor(row_factory=dict_row) as cur:
            cur.execute("SELECT * FROM admin_ops.db_backup_records WHERE backup_id = %s", (backup_id,))
            r = cur.fetchone()
            row = dict(r) if r else None

    if row and row.get("local_path"):
        lp = Path(str(row["local_path"]))
        if lp.exists() and lp.is_file():
            return lp, row

    # Fallback: pull from off-site storage
    rkey = str(row["remote_key"]) if (row and row.get("remote_key")) else None
    dl = download_remote_backup(
        backup_id=backup_id,
        remote_key=rkey,
        database_url=database_url,
        policy_overrides=policy_overrides,
        master_secret=master_secret,
        service_root=root,
        tracker=tracker,
    )
    return Path(dl["local_path"]), (row or (dl.get("meta") or {}))


def restore_backup(
    database_url: str,
    backup_id: str,
    mode: str = "force_overwrite",
    domains: list[str] | tuple[str, ...] | None = None,
    passphrase: str | None = None,
    confirm_target_db: str | None = None,
    policy_overrides: dict[str, Any] | None = None,
    master_secret: str | None = None,
    actor: str = "cli",
    service_root: Path | None = None,
    tracker: JobTracker | None = None,
) -> dict[str, Any]:
    """Restore a cataloged backup by backup_id (using local copy or fetching from off-site)."""
    root = service_root or resolve_service_root()
    policy = load_backup_policy_config(
        database_url=database_url,
        service_root=root,
        master_secret=master_secret,
        overrides=policy_overrides,
    )
    local_path, _ = _resolve_backup_local_file(
        database_url=database_url,
        backup_id=backup_id,
        policy_overrides=policy_overrides,
        master_secret=master_secret,
        service_root=root,
        tracker=tracker,
    )
    eff_pass = (passphrase or policy.backup_passphrase or "").strip() or None
    res = import_bundle(
        database_url=database_url,
        bundle_path=local_path,
        mode=mode,
        domains=domains,
        passphrase=eff_pass,
        confirm_target_db=confirm_target_db,
        master_secret=master_secret,
        actor=actor,
        service_root=root,
        tracker=tracker,
    )
    res["restored_backup_id"] = backup_id
    return res


def dr_restore_from_remote(
    database_url: str,
    backup_id: str | None = None,
    mode: str = "empty_full",
    passphrase: str | None = None,
    confirm_target_db: str | None = None,
    policy_overrides: dict[str, Any] | None = None,
    master_secret: str | None = None,
    actor: str = "dr_cli",
    service_root: Path | None = None,
    tracker: JobTracker | None = None,
) -> dict[str, Any]:
    """
    Off-site Disaster Recovery restore directly from remote private object storage.
    Works on a brand-new empty server with ZERO local DB records and a brand-new master key!
    """
    root = service_root or resolve_service_root()
    policy = load_backup_policy_config(
        database_url=database_url,
        service_root=root,
        master_secret=master_secret,
        overrides=policy_overrides,
    )
    eff_pass = (passphrase or policy.backup_passphrase or "").strip()
    if not eff_pass:
        raise ValueError("Recovery passphrase is required for off-site DR restore.")

    stage = tracker.update_stage if tracker else (lambda st, pct, details=None: None)
    stage("downloading_remote", 10)
    dl = download_remote_backup(
        backup_id=backup_id,
        database_url=database_url,
        policy_overrides=policy_overrides,
        master_secret=master_secret,
        service_root=root,
        tracker=tracker,
    )

    res = import_bundle(
        database_url=database_url,
        bundle_path=Path(dl["local_path"]),
        mode=mode,
        passphrase=eff_pass,
        confirm_target_db=confirm_target_db,
        master_secret=master_secret,
        actor=actor,
        service_root=root,
        tracker=tracker,
    )
    res["dr_backup_id"] = dl["backup_id"]
    res["dr_remote_key"] = dl["remote_key"]
    res["downloaded_local_path"] = dl["local_path"]
    return res


def run_verify_drill(
    database_url: str,
    backup_id: str | None = None,
    bundle_path: Path | str | None = None,
    passphrase: str | None = None,
    policy_overrides: dict[str, Any] | None = None,
    master_secret: str | None = None,
    service_root: Path | None = None,
    tracker: JobTracker | None = None,
) -> dict[str, Any]:
    """
    Real isolated-database restore drill:
      1. Resolves backup (local or downloads from off-site bucket)
      2. Creates temporary database `artfct_drill_<shortid>` on PG18
      3. Runs full `empty_full` restore + forward migration + re-encryption + 10-gate QA
      4. Persists verify_status & verify_report_json into admin_ops.db_backup_records
      5. Drops temporary drill database cleanly in `finally` (zero residue!)
    """
    root = service_root or resolve_service_root()
    policy = load_backup_policy_config(
        database_url=database_url,
        service_root=root,
        master_secret=master_secret,
        overrides=policy_overrides,
    )
    log = tracker.log if tracker else (lambda msg, **kw: None)
    stage = tracker.update_stage if tracker else (lambda st, pct, details=None: None)
    eff_pass = (passphrase or policy.backup_passphrase or "").strip() or None
    eff_master = resolve_master_secret(master_secret, service_root=root) or "artfct-drill-ephemeral-master-key"

    if bundle_path:
        target_file = Path(bundle_path)
        resolved_bid = backup_id or target_file.name.split(".")[0]
    elif backup_id:
        stage("resolving_backup", 10)
        target_file, _ = _resolve_backup_local_file(
            database_url=database_url,
            backup_id=backup_id,
            policy_overrides=policy_overrides,
            master_secret=master_secret,
            service_root=root,
            tracker=tracker,
        )
        resolved_bid = backup_id
    else:
        raise ValueError("Provide either backup_id or bundle_path for verify-drill.")

    drill_db = f"artfct_drill_{uuid.uuid4().hex[:10]}"
    admin_url = replace_database_in_url(database_url, "postgres")
    drill_url = replace_database_in_url(database_url, drill_db)

    stage("creating_drill_db", 20, {"drill_db": drill_db})
    log(f"Creating isolated drill database '{drill_db}' for backup '{resolved_bid}'...", stage="verify_drill")
    try:
        with psycopg.connect(admin_url, autocommit=True, connect_timeout=10) as aconn:
            with aconn.cursor() as cur:
                cur.execute(f'CREATE DATABASE "{drill_db}"')

        res = import_bundle(
            database_url=drill_url,
            bundle_path=target_file,
            mode="empty_full",
            passphrase=eff_pass,
            skip_pre_restore_snapshot=True,
            master_secret=eff_master,
            actor="verify_drill",
            service_root=root,
            tracker=tracker,
        )
        qa_report = res["qa_report"]
        passed = bool(qa_report["passed"])

        # Persist verification evidence back to main DB's db_backup_records (if record exists)
        try:
            with psycopg.connect(database_url, autocommit=True, connect_timeout=10) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        UPDATE admin_ops.db_backup_records
                        SET last_verified_at = NOW(),
                            verify_status = %s,
                            verify_report_json = %s::jsonb
                        WHERE backup_id = %s
                        """,
                        ("passed" if passed else "failed", json.dumps(qa_report, ensure_ascii=False), resolved_bid),
                    )
        except Exception:
            pass

        log(
            f"Isolated drill finished for '{resolved_bid}': passed={passed} ({qa_report['passed_count']}/{qa_report['total_count']})",
            level="INFO" if passed else "ERROR",
            stage="verify_drill",
        )
        return {
            "ok": passed,
            "backup_id": resolved_bid,
            "drill_db": drill_db,
            "qa_report": qa_report,
            "diff_summary": res.get("diff_summary"),
        }
    finally:
        try:
            with psycopg.connect(admin_url, autocommit=True, connect_timeout=10) as aconn:
                with aconn.cursor() as cur:
                    cur.execute(f'DROP DATABASE IF EXISTS "{drill_db}" WITH (FORCE)')
            log(f"Dropped isolated drill database '{drill_db}' cleanly.", stage="verify_drill")
        except Exception:
            pass


def prune_expired_backups(
    database_url: str,
    dry_run: bool = False,
    policy_overrides: dict[str, Any] | None = None,
    master_secret: str | None = None,
    service_root: Path | None = None,
    tracker: JobTracker | None = None,
) -> dict[str, Any]:
    """
    Fixed-day retention cleanup (default local 7 days, off-site 30 days).
    Safety guarantees:
      - NEVER deletes backups with `is_pinned = TRUE`
      - ALWAYS preserves at least the single newest present local backup and newest uploaded remote backup
    """
    root = service_root or resolve_service_root()
    policy = load_backup_policy_config(
        database_url=database_url,
        service_root=root,
        master_secret=master_secret,
        overrides=policy_overrides,
    )
    log = tracker.log if tracker else (lambda msg, **kw: None)
    now = datetime.now(timezone.utc)

    pruned_local: list[str] = []
    pruned_remote: list[str] = []
    errors: list[str] = []

    backend = build_remote_backend(policy) if policy.remote_configured else None

    with psycopg.connect(database_url, autocommit=True, connect_timeout=10) as conn:
        with conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                """
                SELECT backup_id, trigger_type, local_path, local_status,
                       remote_key, remote_status, is_pinned, created_at,
                       expires_local_at, expires_remote_at
                FROM admin_ops.db_backup_records
                ORDER BY created_at DESC
                """
            )
            rows = [dict(r) for r in cur.fetchall()]

            # Identify newest local & newest remote backup IDs as safety floor (never pruned)
            newest_local_id = next(
                (r["backup_id"] for r in rows if r["local_status"] == "present" and r["trigger_type"] != "pre_restore"),
                None,
            )
            newest_remote_id = next(
                (r["backup_id"] for r in rows if r["remote_status"] == "uploaded"),
                None,
            )

            for r in rows:
                bid = str(r["backup_id"])
                if r.get("is_pinned"):
                    continue

                # Check local expiry
                exp_local = r.get("expires_local_at") or (r["created_at"] + timedelta(days=policy.local_retention_days))
                if r["local_status"] == "present" and bid != newest_local_id and exp_local < now:
                    if not dry_run:
                        lp = Path(str(r["local_path"])) if r.get("local_path") else None
                        if lp:
                            lp.unlink(missing_ok=True)
                            (lp.parent / f"{lp.name}.sha256").unlink(missing_ok=True)
                            (lp.parent / f"{bid}.meta.json").unlink(missing_ok=True)
                        cur.execute(
                            "UPDATE admin_ops.db_backup_records SET local_status = 'pruned' WHERE backup_id = %s",
                            (bid,),
                        )
                    pruned_local.append(bid)

                # Check remote expiry
                exp_remote = r.get("expires_remote_at") or (r["created_at"] + timedelta(days=policy.remote_retention_days))
                if (
                    backend
                    and r["remote_status"] == "uploaded"
                    and bid != newest_remote_id
                    and r.get("remote_key")
                    and exp_remote < now
                ):
                    if not dry_run:
                        try:
                            rk = str(r["remote_key"])
                            backend.delete_object(rk)
                            backend.delete_object(f"{rk}.sha256")
                            meta_rk = _remote_key_for(policy.remote_prefix, f"{bid}.meta.json")
                            backend.delete_object(meta_rk)
                            cur.execute(
                                "UPDATE admin_ops.db_backup_records SET remote_status = 'pruned' WHERE backup_id = %s",
                                (bid,),
                            )
                            pruned_remote.append(bid)
                        except Exception as exc:
                            errors.append(f"{bid}: {exc}")
                    else:
                        pruned_remote.append(bid)

    log(
        f"Retention prune (dry_run={dry_run}): pruned_local={len(pruned_local)}, pruned_remote={len(pruned_remote)}, errors={len(errors)}",
        stage="retention_prune",
    )
    return {
        "ok": len(errors) == 0,
        "dry_run": dry_run,
        "local_retention_days": policy.local_retention_days,
        "remote_retention_days": policy.remote_retention_days,
        "pruned_local": pruned_local,
        "pruned_remote": pruned_remote,
        "errors": errors,
    }
