from __future__ import annotations

import os
import socket
from dataclasses import dataclass
from pathlib import Path


def _parse_env_file(path: Path) -> dict[str, str]:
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


@dataclass(frozen=True)
class WorkerConfig:
    service_root: Path
    database_url: str
    worker_id: str
    hostname: str
    pid: int
    version: str
    max_concurrency: int
    poll_interval_sec: float
    scheduler_interval_sec: float
    heartbeat_interval_sec: float
    lease_duration_sec: int
    dropin_dir: Path
    staging_dir: Path
    failed_payloads_dir: Path
    scripts_dir: Path


def load_worker_config() -> WorkerConfig:
    service_root = Path(__file__).resolve().parent.parent
    env_file = service_root / "web" / ".env.local"
    file_env = _parse_env_file(env_file)

    def getenv(key: str, default: str = "") -> str:
        return (os.environ.get(key) or file_env.get(key) or default).strip()

    db_url = getenv("CARD_INTEL_DATABASE_URL")
    if not db_url:
        raise RuntimeError(
            "CARD_INTEL_DATABASE_URL is not configured in environment or services/card-intel/web/.env.local"
        )

    hostname = socket.gethostname()
    pid = os.getpid()
    worker_id = getenv("CARD_INTEL_WORKER_ID") or f"worker-{hostname}-{pid}"
    dropin_dir = Path(getenv("CARD_INTEL_DROPIN_DIR") or (service_root / ".dropin"))
    staging_dir = Path(getenv("CARD_INTEL_STAGING_DIR") or (service_root / ".staging"))
    failed_payloads_dir = Path(
        getenv("CARD_INTEL_FAILED_PAYLOADS_DIR") or (service_root / ".failed-payloads")
    )

    dropin_dir.mkdir(parents=True, exist_ok=True)
    (dropin_dir / "sqlite_handoff_dropin").mkdir(parents=True, exist_ok=True)
    staging_dir.mkdir(parents=True, exist_ok=True)
    failed_payloads_dir.mkdir(parents=True, exist_ok=True)

    return WorkerConfig(
        service_root=service_root,
        database_url=db_url,
        worker_id=worker_id,
        hostname=hostname,
        pid=pid,
        version="1.0.0",
        max_concurrency=max(1, int(getenv("CARD_INTEL_WORKER_CONCURRENCY", "3"))),
        poll_interval_sec=float(getenv("CARD_INTEL_WORKER_POLL_SEC", "3")),
        scheduler_interval_sec=float(getenv("CARD_INTEL_SCHEDULER_TICK_SEC", "15")),
        heartbeat_interval_sec=float(getenv("CARD_INTEL_HEARTBEAT_SEC", "15")),
        lease_duration_sec=max(30, int(getenv("CARD_INTEL_LEASE_SEC", "60"))),
        dropin_dir=dropin_dir,
        staging_dir=staging_dir,
        failed_payloads_dir=failed_payloads_dir,
        scripts_dir=service_root / "scripts",
    )
