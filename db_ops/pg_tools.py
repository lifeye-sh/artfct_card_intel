"""PostgreSQL 18 CLI tool runner (auto-detects native pg_dump/pg_restore or Docker container fallback)."""
from __future__ import annotations

import os
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import unquote, urlparse

import psycopg

from .constants import resolve_env_value
from .crypto import sanitize_log_text


@dataclass(frozen=True)
class PgConnInfo:
    host: str
    port: int
    user: str
    password: str
    database: str
    url: str


def parse_database_url(database_url: str) -> PgConnInfo:
    parsed = urlparse(database_url)
    if parsed.scheme not in ("postgres", "postgresql"):
        raise ValueError(f"Unsupported PostgreSQL URL scheme: {parsed.scheme}")
    host = parsed.hostname or "127.0.0.1"
    port = parsed.port or 5432
    user = unquote(parsed.username or "postgres")
    password = unquote(parsed.password or "")
    database = (parsed.path or "").lstrip("/") or "postgres"
    return PgConnInfo(
        host=host,
        port=port,
        user=user,
        password=password,
        database=database,
        url=database_url,
    )


def replace_database_in_url(database_url: str, new_database: str) -> str:
    parsed = urlparse(database_url)
    netloc = parsed.netloc
    query = f"?{parsed.query}" if parsed.query else ""
    return f"{parsed.scheme}://{netloc}/{new_database}{query}"


class PgToolRunner:
    """Executes pg_dump / pg_restore / psql via native binaries or Docker exec fallback."""

    def __init__(self, service_root: Path | None = None, pg_container: str | None = None) -> None:
        self.service_root = service_root
        self.pg_container = (
            pg_container
            or resolve_env_value("CARD_INTEL_PG_CONTAINER", service_root=service_root, default="artfct-card-intel-pg18")
        )
        self.mode = self._detect_mode()

    def _detect_mode(self) -> str:
        forced = resolve_env_value("CARD_INTEL_PG_TOOLS_MODE", service_root=self.service_root).lower()
        if forced in ("native", "docker"):
            return forced
        if shutil.which("pg_dump") and shutil.which("pg_restore") and shutil.which("psql"):
            return "native"
        if shutil.which("docker") and self._is_container_running(self.pg_container):
            return "docker"
        raise RuntimeError(
            f"Neither native pg_dump/pg_restore nor running Docker container '{self.pg_container}' was found. "
            "Install postgresql-client-18 or start artfct-card-intel-pg18."
        )

    @staticmethod
    def _is_container_running(container_name: str) -> bool:
        try:
            res = subprocess.run(
                ["docker", "inspect", "-f", "{{.State.Running}}", container_name],
                capture_output=True,
                text=True,
                timeout=8,
                check=False,
            )
            return res.returncode == 0 and res.stdout.strip().lower() == "true"
        except Exception:
            return False

    def _build_cmd_and_env(
        self,
        tool: str,
        info: PgConnInfo,
        extra_args: list[str],
    ) -> tuple[list[str], dict[str, str]]:
        env = os.environ.copy()
        if self.mode == "native":
            if info.password:
                env["PGPASSWORD"] = info.password
            cmd = [
                tool,
                "-h",
                info.host,
                "-p",
                str(info.port),
                "-U",
                info.user,
                "-d",
                info.database,
                *extra_args,
            ]
            return cmd, env

        # Docker fallback: when connecting to local host/5439, inside container Postgres listens on 127.0.0.1:5432.
        inner_host = "127.0.0.1" if info.host in ("localhost", "127.0.0.1", "card-intel-pg") else info.host
        inner_port = "5432" if inner_host == "127.0.0.1" else str(info.port)
        cmd = ["docker", "exec", "-i"]
        if info.password:
            cmd.extend(["-e", f"PGPASSWORD={info.password}"])
        cmd.extend(
            [
                self.pg_container,
                tool,
                "-h",
                inner_host,
                "-p",
                inner_port,
                "-U",
                info.user,
                "-d",
                info.database,
                *extra_args,
            ]
        )
        return cmd, env

    def pg_dump_to_file(
        self,
        database_url: str,
        out_path: Path,
        extra_args: list[str],
        timeout_sec: int = 1800,
    ) -> None:
        info = parse_database_url(database_url)
        cmd, env = self._build_cmd_and_env("pg_dump", info, extra_args)
        tmp_out = out_path.with_suffix(out_path.suffix + ".tmp")
        with tmp_out.open("wb") as fout:
            proc = subprocess.run(
                cmd,
                stdout=fout,
                stderr=subprocess.PIPE,
                env=env,
                timeout=timeout_sec,
                check=False,
            )
        if proc.returncode != 0:
            tmp_out.unlink(missing_ok=True)
            err = sanitize_log_text(proc.stderr.decode("utf-8", errors="replace").strip())
            raise RuntimeError(f"pg_dump failed (exit={proc.returncode}): {err}")
        os.replace(tmp_out, out_path)

    def pg_restore_from_file(
        self,
        database_url: str,
        dump_path: Path,
        extra_args: list[str],
        timeout_sec: int = 1800,
    ) -> None:
        info = parse_database_url(database_url)
        cmd, env = self._build_cmd_and_env("pg_restore", info, extra_args)
        with dump_path.open("rb") as fin:
            proc = subprocess.run(
                cmd,
                stdin=fin,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                env=env,
                timeout=timeout_sec,
                check=False,
            )
        if proc.returncode != 0:
            err = sanitize_log_text(proc.stderr.decode("utf-8", errors="replace").strip())
            raise RuntimeError(f"pg_restore failed (exit={proc.returncode}): {err}")

    def psql_file(
        self,
        database_url: str,
        sql_path: Path,
        timeout_sec: int = 1800,
    ) -> None:
        info = parse_database_url(database_url)
        cmd, env = self._build_cmd_and_env("psql", info, ["-v", "ON_ERROR_STOP=1", "-q"])
        with sql_path.open("rb") as fin:
            proc = subprocess.run(
                cmd,
                stdin=fin,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                env=env,
                timeout=timeout_sec,
                check=False,
            )
        if proc.returncode != 0:
            err = sanitize_log_text(proc.stderr.decode("utf-8", errors="replace").strip())
            raise RuntimeError(f"psql failed (exit={proc.returncode}): {err}")


def get_pg_server_version(database_url: str) -> str:
    with psycopg.connect(database_url, connect_timeout=10) as conn:
        with conn.cursor() as cur:
            cur.execute("SHOW server_version;")
            row = cur.fetchone()
            return str(row[0]) if row else "unknown"
