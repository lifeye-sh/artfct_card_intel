"""CLI entrypoint for ARTFCT Card-Intel Pure-DB Operations Engine (`python -m db_ops.cli`)."""
from __future__ import annotations

import argparse
import getpass
import json
import os
import sys
from typing import Any

from .backup_manager import (
    download_remote_backup,
    dr_restore_from_remote,
    list_remote_backups,
    prune_expired_backups,
    restore_backup,
    run_full_backup,
    run_verify_drill,
)
from .biz_exchange import VALID_BIZ_ENTITIES, export_biz_data, import_biz_data
from .bundle import export_bundle, verify_bundle
from .constants import ALL_DOMAINS, resolve_database_url, resolve_service_root
from .importer import import_bundle, rollback_restore
from .job_tracker import JobTracker
from .qa import run_db_qa
from .storage import build_remote_backend, load_backup_policy_config


def _resolve_passphrase(cli_val: str | None, env_var: str = "CARD_INTEL_BACKUP_PASSPHRASE", prompt: bool = False) -> str | None:
    if cli_val:
        return cli_val
    from_env = (os.environ.get(env_var) or "").strip()
    if from_env:
        return from_env
    if prompt and sys.stdin.isatty():
        return getpass.getpass("Enter recovery/encryption passphrase: ").strip() or None
    return None


def _remote_overrides_from_args(args: argparse.Namespace) -> dict[str, Any]:
    ov: dict[str, Any] = {}
    mapping = {
        "remote_driver": "BACKUP_REMOTE_DRIVER",
        "remote_endpoint": "BACKUP_REMOTE_ENDPOINT",
        "remote_region": "BACKUP_REMOTE_REGION",
        "remote_bucket": "BACKUP_REMOTE_BUCKET",
        "remote_prefix": "BACKUP_REMOTE_PREFIX",
        "remote_path_style": "BACKUP_REMOTE_PATH_STYLE",
        "remote_ak": "BACKUP_REMOTE_ACCESS_KEY_ID",
        "remote_sk": "BACKUP_REMOTE_ACCESS_KEY_SECRET",
    }
    for attr, key in mapping.items():
        val = getattr(args, attr, None)
        if val is not None and str(val).strip() != "":
            ov[key] = str(val).strip()
    return ov


def _print_result(data: Any) -> None:
    print(json.dumps(data, ensure_ascii=False, indent=2, default=str))


def cmd_export(args: argparse.Namespace) -> int:
    root = resolve_service_root()
    db_url = resolve_database_url(args.database_url, service_root=root)
    passphrase = _resolve_passphrase(args.passphrase, prompt=(args.encrypt or args.include_secrets))
    tracker = JobTracker.create_and_start(
        database_url=db_url,
        job_type="export_bundle",
        trigger_source="cli",
        params={"domains": args.domains, "encrypt": args.encrypt, "include_secrets": args.include_secrets},
        created_by=args.actor,
        echo_stdout=not args.json,
    )
    try:
        res = export_bundle(
            database_url=db_url,
            domains=args.domains.split(",") if args.domains else None,
            output_dir=args.out,
            bundle_kind="export",
            encrypt_container=args.encrypt,
            include_secrets=args.include_secrets,
            passphrase=passphrase,
            note=args.note or "",
            service_root=root,
            tracker=tracker,
        )
        tracker.complete(
            artifact_path=res["artifact_path"],
            download_filename=res["download_filename"],
            artifact_size_bytes=res["size_bytes"],
            artifact_sha256=res["sha256"],
        )
        summary = {k: v for k, v in res.items() if k != "manifest"}
        summary["job_id"] = tracker.job_id
        _print_result(summary)
        return 0
    except Exception as exc:
        tracker.fail(str(exc))
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 1


def cmd_verify(args: argparse.Namespace) -> int:
    root = resolve_service_root()
    db_url = None
    if not args.offline:
        try:
            db_url = resolve_database_url(args.database_url, service_root=root)
        except Exception:
            db_url = None
    passphrase = _resolve_passphrase(args.passphrase, prompt=False)
    res = verify_bundle(
        bundle_path=args.bundle,
        database_url=db_url,
        passphrase=passphrase,
        service_root=root,
    )
    _print_result(res)
    return 0 if res.get("valid") else 1


def cmd_import(args: argparse.Namespace) -> int:
    root = resolve_service_root()
    db_url = resolve_database_url(args.database_url, service_root=root)
    passphrase = _resolve_passphrase(args.passphrase, prompt=False)
    tracker = JobTracker.create_and_start(
        database_url=db_url,
        job_type="import_bundle",
        trigger_source="cli",
        params={"bundle": str(args.bundle), "mode": args.mode, "domains": args.domains},
        created_by=args.actor,
        echo_stdout=not args.json,
    )
    try:
        res = import_bundle(
            database_url=db_url,
            bundle_path=args.bundle,
            mode=args.mode,
            domains=args.domains.split(",") if args.domains else None,
            passphrase=passphrase,
            confirm_target_db=args.confirm_target_db,
            skip_pre_restore_snapshot=args.skip_pre_backup,
            master_secret=args.master_key,
            actor=args.actor,
            service_root=root,
            tracker=tracker,
        )
        if res["ok"]:
            tracker.complete(
                pre_restore_backup_id=res.get("pre_restore_backup_id"),
                qa_report=res.get("qa_report"),
                diff_summary=res.get("diff_summary"),
            )
        else:
            tracker.fail(
                "Post-import QA failed",
                pre_restore_backup_id=res.get("pre_restore_backup_id"),
                qa_report=res.get("qa_report"),
            )
        res["job_id"] = tracker.job_id
        _print_result(res)
        return 0 if res["ok"] else 2
    except Exception as exc:
        tracker.fail(str(exc))
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 1


def cmd_biz_export(args: argparse.Namespace) -> int:
    root = resolve_service_root()
    db_url = resolve_database_url(args.database_url, service_root=root)
    tracker = JobTracker.create_and_start(
        database_url=db_url,
        job_type="biz_export",
        trigger_source="cli",
        params={"entity": args.entity, "format": args.format, "ip": args.ip, "lang": args.lang, "set_code": args.set_code},
        created_by=args.actor,
        echo_stdout=not args.json,
    )
    try:
        res = export_biz_data(
            database_url=db_url,
            entity=args.entity,
            fmt=args.format,
            game_code=args.ip,
            language=args.lang,
            set_code=args.set_code,
            since=args.since,
            until=args.until,
            limit=args.limit,
            output_path=args.out,
            service_root=root,
            tracker=tracker,
        )
        tracker.complete(
            artifact_path=res["artifact_path"],
            download_filename=res["download_filename"],
            artifact_size_bytes=res["size_bytes"],
            artifact_sha256=res["sha256"],
        )
        res["job_id"] = tracker.job_id
        _print_result(res)
        return 0
    except Exception as exc:
        tracker.fail(str(exc))
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 1


def cmd_biz_import(args: argparse.Namespace) -> int:
    root = resolve_service_root()
    db_url = resolve_database_url(args.database_url, service_root=root)
    tracker = JobTracker.create_and_start(
        database_url=db_url,
        job_type="biz_import",
        trigger_source="cli",
        params={"entity": args.entity, "file": str(args.file), "mode": args.mode},
        created_by=args.actor,
        echo_stdout=not args.json,
    )
    try:
        res = import_biz_data(
            database_url=db_url,
            entity=args.entity,
            file_path=args.file,
            mode=args.mode,
            fmt=args.format,
            actor=args.actor,
            service_root=root,
            tracker=tracker,
        )
        tracker.complete(diff_summary=res)
        res["job_id"] = tracker.job_id
        _print_result(res)
        return 0 if res["ok"] else 2
    except Exception as exc:
        tracker.fail(str(exc))
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 1


def cmd_backup(args: argparse.Namespace) -> int:
    root = resolve_service_root()
    db_url = resolve_database_url(args.database_url, service_root=root)
    passphrase = _resolve_passphrase(args.passphrase, prompt=False)
    tracker = JobTracker.create_and_start(
        database_url=db_url,
        job_type="backup_full",
        trigger_source="schedule" if args.scheduled else "cli",
        params={"upload_remote": not args.local_only, "encrypt": args.encrypt},
        created_by=args.actor,
        echo_stdout=not args.json,
    )
    try:
        res = run_full_backup(
            database_url=db_url,
            trigger_type="scheduled_daily" if args.scheduled else "manual",
            upload_remote=not args.local_only,
            encrypt_local=True if args.encrypt else None,
            passphrase=passphrase,
            note=args.note or "",
            created_by=args.actor,
            policy_overrides=_remote_overrides_from_args(args),
            service_root=root,
            tracker=tracker,
        )
        tracker.complete(
            artifact_path=res["artifact_path"],
            download_filename=res["download_filename"],
            artifact_size_bytes=res["size_bytes"],
            artifact_sha256=res["sha256"],
            remote_key=res.get("remote_key"),
        )
        res["job_id"] = tracker.job_id
        _print_result(res)
        return 0
    except Exception as exc:
        tracker.fail(str(exc))
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 1


def cmd_dr_list(args: argparse.Namespace) -> int:
    root = resolve_service_root()
    db_url = None
    if not args.offline:
        try:
            db_url = resolve_database_url(args.database_url, service_root=root)
        except Exception:
            db_url = None
    items = list_remote_backups(
        database_url=db_url,
        policy_overrides=_remote_overrides_from_args(args),
        service_root=root,
    )
    _print_result({"count": len(items), "backups": items})
    return 0


def cmd_dr_download(args: argparse.Namespace) -> int:
    root = resolve_service_root()
    db_url = None
    try:
        db_url = resolve_database_url(args.database_url, service_root=root)
    except Exception:
        db_url = None
    res = download_remote_backup(
        backup_id=args.backup_id,
        remote_key=args.remote_key,
        dest_dir=args.out,
        database_url=db_url,
        policy_overrides=_remote_overrides_from_args(args),
        service_root=root,
    )
    _print_result(res)
    return 0


def cmd_dr_restore(args: argparse.Namespace) -> int:
    root = resolve_service_root()
    db_url = resolve_database_url(args.database_url, service_root=root)
    passphrase = _resolve_passphrase(args.passphrase, prompt=True)
    tracker = JobTracker.create_and_start(
        database_url=db_url,
        job_type="dr_restore",
        trigger_source="cli",
        params={"backup_id": args.backup_id, "mode": args.mode},
        created_by=args.actor,
        echo_stdout=not args.json,
    )
    try:
        res = dr_restore_from_remote(
            database_url=db_url,
            backup_id=args.backup_id,
            mode=args.mode,
            passphrase=passphrase,
            confirm_target_db=args.confirm_target_db,
            policy_overrides=_remote_overrides_from_args(args),
            master_secret=args.master_key,
            actor=args.actor,
            service_root=root,
            tracker=tracker,
        )
        if res["ok"]:
            tracker.complete(
                pre_restore_backup_id=res.get("pre_restore_backup_id"),
                qa_report=res.get("qa_report"),
                diff_summary=res.get("diff_summary"),
                remote_key=res.get("dr_remote_key"),
            )
        else:
            tracker.fail("Post-DR-restore QA failed", qa_report=res.get("qa_report"))
        res["job_id"] = tracker.job_id
        _print_result(res)
        return 0 if res["ok"] else 2
    except Exception as exc:
        tracker.fail(str(exc))
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 1


def cmd_restore(args: argparse.Namespace) -> int:
    root = resolve_service_root()
    db_url = resolve_database_url(args.database_url, service_root=root)
    passphrase = _resolve_passphrase(args.passphrase, prompt=False)
    tracker = JobTracker.create_and_start(
        database_url=db_url,
        job_type="restore_backup",
        trigger_source="cli",
        params={"backup_id": args.backup_id, "mode": args.mode},
        created_by=args.actor,
        echo_stdout=not args.json,
    )
    try:
        res = restore_backup(
            database_url=db_url,
            backup_id=args.backup_id,
            mode=args.mode,
            domains=args.domains.split(",") if args.domains else None,
            passphrase=passphrase,
            confirm_target_db=args.confirm_target_db,
            policy_overrides=_remote_overrides_from_args(args),
            master_secret=args.master_key,
            actor=args.actor,
            service_root=root,
            tracker=tracker,
        )
        if res["ok"]:
            tracker.complete(
                pre_restore_backup_id=res.get("pre_restore_backup_id"),
                qa_report=res.get("qa_report"),
                diff_summary=res.get("diff_summary"),
            )
        else:
            tracker.fail(
                "Post-restore QA failed",
                pre_restore_backup_id=res.get("pre_restore_backup_id"),
                qa_report=res.get("qa_report"),
            )
        res["job_id"] = tracker.job_id
        _print_result(res)
        return 0 if res["ok"] else 2
    except Exception as exc:
        tracker.fail(str(exc))
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 1


def cmd_verify_drill(args: argparse.Namespace) -> int:
    root = resolve_service_root()
    db_url = resolve_database_url(args.database_url, service_root=root)
    passphrase = _resolve_passphrase(args.passphrase, prompt=False)
    tracker = JobTracker.create_and_start(
        database_url=db_url,
        job_type="verify_drill",
        trigger_source="cli",
        params={"backup_id": args.backup_id, "bundle": args.bundle},
        created_by=args.actor,
        echo_stdout=not args.json,
    )
    try:
        res = run_verify_drill(
            database_url=db_url,
            backup_id=args.backup_id,
            bundle_path=args.bundle,
            passphrase=passphrase,
            policy_overrides=_remote_overrides_from_args(args),
            master_secret=args.master_key,
            service_root=root,
            tracker=tracker,
        )
        if res["ok"]:
            tracker.complete(qa_report=res.get("qa_report"), diff_summary=res.get("diff_summary"))
        else:
            tracker.fail("Verify drill QA failed", qa_report=res.get("qa_report"))
        res["job_id"] = tracker.job_id
        _print_result(res)
        return 0 if res["ok"] else 2
    except Exception as exc:
        tracker.fail(str(exc))
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 1


def cmd_retention_prune(args: argparse.Namespace) -> int:
    root = resolve_service_root()
    db_url = resolve_database_url(args.database_url, service_root=root)
    tracker = JobTracker.create_and_start(
        database_url=db_url,
        job_type="retention_prune",
        trigger_source="cli",
        params={"dry_run": args.dry_run},
        created_by=args.actor,
        echo_stdout=not args.json,
    )
    try:
        res = prune_expired_backups(
            database_url=db_url,
            dry_run=args.dry_run,
            policy_overrides=_remote_overrides_from_args(args),
            service_root=root,
            tracker=tracker,
        )
        tracker.complete(diff_summary=res)
        res["job_id"] = tracker.job_id
        _print_result(res)
        return 0 if res["ok"] else 1
    except Exception as exc:
        tracker.fail(str(exc))
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 1


def cmd_test_remote(args: argparse.Namespace) -> int:
    root = resolve_service_root()
    db_url = None
    if not args.offline:
        try:
            db_url = resolve_database_url(args.database_url, service_root=root)
        except Exception:
            db_url = None
    policy = load_backup_policy_config(
        database_url=db_url,
        service_root=root,
        overrides=_remote_overrides_from_args(args),
    )
    backend = build_remote_backend(policy)
    res = backend.test_connection(prefix=policy.remote_prefix)
    _print_result(res)
    return 0


def cmd_qa(args: argparse.Namespace) -> int:
    root = resolve_service_root()
    db_url = resolve_database_url(args.database_url, service_root=root)
    res = run_db_qa(
        database_url=db_url,
        master_secret=args.master_key,
        service_root=root,
        refresh_price_summary=not args.no_refresh,
    )
    _print_result(res)
    return 0 if res["passed"] else 2


def cmd_rollback(args: argparse.Namespace) -> int:
    root = resolve_service_root()
    db_url = resolve_database_url(args.database_url, service_root=root)
    tracker = JobTracker.create_and_start(
        database_url=db_url,
        job_type="rollback_restore",
        trigger_source="cli",
        params={"job_id": args.job_id, "backup_id": args.backup_id},
        created_by=args.actor,
        echo_stdout=not args.json,
    )
    try:
        res = rollback_restore(
            database_url=db_url,
            job_id=args.job_id,
            backup_id=args.backup_id,
            actor=args.actor,
            master_secret=args.master_key,
            service_root=root,
            tracker=tracker,
        )
        if res["ok"]:
            tracker.complete(qa_report=res.get("qa_report"), diff_summary=res.get("diff_summary"))
        else:
            tracker.fail("Post-rollback QA failed", qa_report=res.get("qa_report"))
        res["rollback_job_id"] = tracker.job_id
        _print_result(res)
        return 0 if res["ok"] else 2
    except Exception as exc:
        tracker.fail(str(exc))
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 1


def build_parser() -> argparse.ArgumentParser:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--database-url", default=None, help="PostgreSQL 18 connection URL")
    common.add_argument("--actor", default="cli", help="Audit actor identifier")
    common.add_argument("--json", action="store_true", help="Output compact/machine JSON only")

    remote_opts = argparse.ArgumentParser(add_help=False)
    remote_opts.add_argument("--remote-driver", default=None, choices=["aliyun_oss", "s3_compatible"])
    remote_opts.add_argument("--remote-endpoint", default=None)
    remote_opts.add_argument("--remote-region", default=None)
    remote_opts.add_argument("--remote-bucket", default=None)
    remote_opts.add_argument("--remote-prefix", default=None)
    remote_opts.add_argument("--remote-path-style", default=None, choices=["auto", "true", "false"])
    remote_opts.add_argument("--remote-ak", default=None)
    remote_opts.add_argument("--remote-sk", default=None)

    parser = argparse.ArgumentParser(
        prog="python -m db_ops.cli",
        parents=[common],
        description="ARTFCT Card-Intel Pure-Database Operations CLI (Import/Export, Backup/Restore, Off-site DR)",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_exp = sub.add_parser("export", parents=[common], help="Export selected DB domains into a DB Bundle v2 archive")
    p_exp.add_argument("--domains", default=None, help=f"Comma-separated domains ({','.join(ALL_DOMAINS)})")
    p_exp.add_argument("--out", default=None, help="Output directory")
    p_exp.add_argument("--encrypt", action="store_true", help="Encrypt container into .artfctdb.enc")
    p_exp.add_argument("--include-secrets", action="store_true", help="Include passphrase-wrapped secret settings envelope")
    p_exp.add_argument("--passphrase", default=None)
    p_exp.add_argument("--note", default="")
    p_exp.set_defaults(func=cmd_export)

    p_ver = sub.add_parser("verify", parents=[common], help="Verify DB Bundle integrity, checksums & target DB compatibility")
    p_ver.add_argument("--bundle", required=True)
    p_ver.add_argument("--passphrase", default=None)
    p_ver.add_argument("--offline", action="store_true")
    p_ver.set_defaults(func=cmd_verify)

    p_imp = sub.add_parser("import", parents=[common], help="Import DB Bundle into target PG18 database")
    p_imp.add_argument("--bundle", required=True)
    p_imp.add_argument("--mode", choices=["empty_full", "locked_merge", "force_overwrite"], default="locked_merge")
    p_imp.add_argument("--domains", default=None)
    p_imp.add_argument("--passphrase", default=None)
    p_imp.add_argument("--confirm-target-db", default=None)
    p_imp.add_argument("--skip-pre-backup", action="store_true")
    p_imp.add_argument("--master-key", default=None)
    p_imp.set_defaults(func=cmd_import)

    p_be = sub.add_parser("biz-export", parents=[common], help="Export filtered business entity records (CSV/JSONL)")
    p_be.add_argument("--entity", required=True, choices=list(VALID_BIZ_ENTITIES))
    p_be.add_argument("--format", default="csv", choices=["csv", "jsonl"])
    p_be.add_argument("--ip", default=None, help="Filter game_code (e.g. PTCG, OPCG)")
    p_be.add_argument("--lang", default=None, help="Filter language (JP/EN/SC/TC)")
    p_be.add_argument("--set-code", default=None, help="Filter set_code (e.g. SV2a)")
    p_be.add_argument("--since", default=None)
    p_be.add_argument("--until", default=None)
    p_be.add_argument("--limit", type=int, default=None)
    p_be.add_argument("--out", default=None)
    p_be.set_defaults(func=cmd_biz_export)

    p_bi = sub.add_parser("biz-import", parents=[common], help="Dry-run validate or import business CSV/JSONL records")
    p_bi.add_argument("--entity", required=True, choices=list(VALID_BIZ_ENTITIES))
    p_bi.add_argument("--file", required=True)
    p_bi.add_argument("--mode", default="dry_run", choices=["dry_run", "skip_existing", "upsert_respect_locks"])
    p_bi.add_argument("--format", default=None, choices=["csv", "jsonl"])
    p_bi.set_defaults(func=cmd_biz_import)

    p_bkp = sub.add_parser("backup", parents=[common, remote_opts], help="Create full backup locally + upload encrypted off-site copy")
    p_bkp.add_argument("--local-only", action="store_true", help="Skip off-site upload")
    p_bkp.add_argument("--encrypt", action="store_true", help="Force local encryption even when --local-only")
    p_bkp.add_argument("--scheduled", action="store_true", help="Mark trigger_type=scheduled_daily")
    p_bkp.add_argument("--passphrase", default=None)
    p_bkp.add_argument("--note", default="")
    p_bkp.set_defaults(func=cmd_backup)

    p_drl = sub.add_parser("dr-list", parents=[common, remote_opts], help="List all off-site recovery points from remote bucket")
    p_drl.add_argument("--offline", action="store_true", help="Read remote config from CLI/env only (no local DB required)")
    p_drl.set_defaults(func=cmd_dr_list)

    p_drd = sub.add_parser("dr-download", parents=[common, remote_opts], help="Download an off-site backup archive to local cache")
    p_drd.add_argument("--backup-id", default=None)
    p_drd.add_argument("--remote-key", default=None)
    p_drd.add_argument("--out", default=None)
    p_drd.set_defaults(func=cmd_dr_download)

    p_drr = sub.add_parser("dr-restore", parents=[common, remote_opts], help="Pull off-site encrypted backup and cold-boot/restore PG18")
    p_drr.add_argument("--backup-id", default=None, help="Specific backup_id (defaults to newest off-site backup)")
    p_drr.add_argument("--mode", choices=["empty_full", "locked_merge", "force_overwrite"], default="empty_full")
    p_drr.add_argument("--passphrase", default=None)
    p_drr.add_argument("--confirm-target-db", default=None)
    p_drr.add_argument("--master-key", default=None)
    p_drr.set_defaults(func=cmd_dr_restore)

    p_rst = sub.add_parser("restore", parents=[common, remote_opts], help="Restore a cataloged backup by backup_id (local or off-site)")
    p_rst.add_argument("--backup-id", required=True)
    p_rst.add_argument("--mode", choices=["empty_full", "locked_merge", "force_overwrite"], default="force_overwrite")
    p_rst.add_argument("--domains", default=None)
    p_rst.add_argument("--passphrase", default=None)
    p_rst.add_argument("--confirm-target-db", default=None)
    p_rst.add_argument("--master-key", default=None)
    p_rst.set_defaults(func=cmd_restore)

    p_vd = sub.add_parser("verify-drill", parents=[common, remote_opts], help="Run real isolated-DB restore verification drill")
    p_vd.add_argument("--backup-id", default=None)
    p_vd.add_argument("--bundle", default=None)
    p_vd.add_argument("--passphrase", default=None)
    p_vd.add_argument("--master-key", default=None)
    p_vd.set_defaults(func=cmd_verify_drill)

    p_pr = sub.add_parser("retention-prune", parents=[common, remote_opts], help="Prune expired local & off-site backups (preserves Pinned & newest)")
    p_pr.add_argument("--dry-run", action="store_true")
    p_pr.set_defaults(func=cmd_retention_prune)

    p_tr = sub.add_parser("test-remote", parents=[common, remote_opts], help="Test off-site object storage read/write/delete connectivity")
    p_tr.add_argument("--offline", action="store_true")
    p_tr.set_defaults(func=cmd_test_remote)

    p_qa = sub.add_parser("qa", parents=[common], help="Run 10-gate pure-DB consistency QA")
    p_qa.add_argument("--master-key", default=None)
    p_qa.add_argument("--no-refresh", action="store_true")
    p_qa.set_defaults(func=cmd_qa)

    p_rb = sub.add_parser("rollback", parents=[common], help="One-click rollback using pre-restore protection snapshot")
    p_rb.add_argument("--job-id", default=None)
    p_rb.add_argument("--backup-id", default=None)
    p_rb.add_argument("--master-key", default=None)
    p_rb.set_defaults(func=cmd_rollback)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    sys.exit(main())
