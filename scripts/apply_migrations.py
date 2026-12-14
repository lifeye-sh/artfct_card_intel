#!/usr/bin/env python3
"""
Idempotent PostgreSQL 18 schema migration runner for ARTFCT Card-Intel.

Applies `migrations/0001_*.sql` .. `migrations/NNNN_*.sql` in lexical order and
records applied versions + SHA-256 checksums in `admin_ops.schema_migrations`.

Safe to run repeatedly on both fresh databases and existing databases that already
had migrations applied manually.
"""
from __future__ import annotations

import argparse
import hashlib
import os
import sys
import time
from pathlib import Path

import psycopg


def parse_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for raw in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip()
        if len(v) >= 2 and ((v[0] == '"' and v[-1] == '"') or (v[0] == "'" and v[-1] == "'")):
            v = v[1:-1]
        if k:
            values[k] = v
    return values


def resolve_database_url(cli_url: str | None, service_root: Path) -> str:
    if cli_url and cli_url.strip():
        return cli_url.strip()
    env_url = (os.environ.get("CARD_INTEL_DATABASE_URL") or "").strip()
    if env_url:
        return env_url
    for candidate in (
        service_root / "deploy" / ".env.prod",
        service_root / "web" / ".env.local",
        service_root / ".env",
    ):
        parsed = parse_env_file(candidate)
        if parsed.get("CARD_INTEL_DATABASE_URL"):
            return parsed["CARD_INTEL_DATABASE_URL"].strip()
    raise RuntimeError(
        "CARD_INTEL_DATABASE_URL is not set (pass --database-url, set env var, or configure .env.prod / web/.env.local)."
    )


def wait_for_postgres(database_url: str, timeout_sec: int) -> None:
    deadline = time.monotonic() + max(1, timeout_sec)
    last_err: Exception | None = None
    while time.monotonic() < deadline:
        try:
            with psycopg.connect(database_url, connect_timeout=5) as conn:
                with conn.cursor() as cur:
                    cur.execute("SELECT 1")
                return
        except Exception as exc:
            last_err = exc
            time.sleep(2)
    raise RuntimeError(f"PostgreSQL not ready within {timeout_sec}s: {last_err}")


def ensure_tracking_table(conn: psycopg.Connection) -> None:
    with conn.cursor() as cur:
        cur.execute("CREATE SCHEMA IF NOT EXISTS admin_ops;")
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS admin_ops.schema_migrations (
                version      VARCHAR(128) PRIMARY KEY,
                checksum     VARCHAR(64) NOT NULL,
                applied_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
            """
        )


def run_migrations(database_url: str, migrations_dir: Path, dry_run: bool = False) -> tuple[int, int]:
    files = sorted(migrations_dir.glob("[0-9][0-9][0-9][0-9]_*.sql"))
    if not files:
        raise RuntimeError(f"No migration SQL files found in {migrations_dir}")

    applied_count = 0
    skipped_count = 0

    with psycopg.connect(database_url, autocommit=True) as conn:
        if not dry_run:
            ensure_tracking_table(conn)

        existing: dict[str, str] = {}
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT version, checksum FROM admin_ops.schema_migrations")
                existing = {row[0]: row[1] for row in cur.fetchall()}
        except Exception:
            existing = {}

        for sql_file in files:
            version = sql_file.name
            sql_text = sql_file.read_text(encoding="utf-8")
            checksum = hashlib.sha256(sql_text.encode("utf-8")).hexdigest()

            if version in existing:
                if existing[version] != checksum:
                    print(f"[WARN] Checksum changed for already-applied migration {version} (skipping).")
                else:
                    print(f"[SKIP] {version} (already applied)")
                skipped_count += 1
                continue

            if dry_run:
                print(f"[DRY-RUN] Would apply {version} (sha256={checksum[:12]}...)")
                applied_count += 1
                continue

            print(f"[APPLY] {version} ...")
            with conn.cursor() as cur:
                cur.execute(sql_text)
                cur.execute(
                    """
                    INSERT INTO admin_ops.schema_migrations (version, checksum)
                    VALUES (%s, %s)
                    ON CONFLICT (version) DO UPDATE SET checksum = EXCLUDED.checksum, applied_at = NOW()
                    """,
                    (version, checksum),
                )
            applied_count += 1
            print(f"[OK]    {version}")

    return applied_count, skipped_count


def main() -> int:
    parser = argparse.ArgumentParser(description="Apply ARTFCT Card-Intel PostgreSQL 18 migrations idempotently.")
    parser.add_argument("--database-url", default=None, help="PostgreSQL connection string.")
    parser.add_argument("--migrations-dir", default=None, help="Path to migrations directory.")
    parser.add_argument("--wait-sec", type=int, default=45, help="Max seconds to wait for PostgreSQL readiness.")
    parser.add_argument("--dry-run", action="store_true", help="List pending migrations without executing SQL.")
    args = parser.parse_args()

    service_root = Path(__file__).resolve().parent.parent
    migrations_dir = Path(args.migrations_dir) if args.migrations_dir else (service_root / "migrations")
    database_url = resolve_database_url(args.database_url, service_root)

    wait_for_postgres(database_url, args.wait_sec)
    applied, skipped = run_migrations(database_url, migrations_dir, dry_run=args.dry_run)
    mode_tag = "DRY-RUN" if args.dry_run else "DONE"
    print(f"[migrations:{mode_tag}] applied={applied}, skipped={skipped}, total={applied + skipped}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
