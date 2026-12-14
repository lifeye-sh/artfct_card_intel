from __future__ import annotations

import base64
import hashlib
import os
from pathlib import Path

import psycopg
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from psycopg.rows import dict_row

from .config import _parse_env_file

KEY_DERIVATION_PREFIX = "artfct-card-intel-settings-v1:"


def _resolve_master_secret(service_root: Path) -> str:
    file_env = _parse_env_file(service_root / "web" / ".env.local")

    def _get(k: str) -> str:
        return (os.environ.get(k) or file_env.get(k) or "").strip()

    explicit = _get("CARD_INTEL_SETTINGS_MASTER_KEY")
    if explicit:
        return explicit
    sess = _get("CARD_INTEL_SESSION_SECRET")
    if len(sess) >= 16:
        return sess
    pwd = _get("CARD_INTEL_ADMIN_PASSWORD")
    if pwd:
        return f"card-intel-local-session-v1:{pwd}"
    return ""


def decrypt_secret_value(encoded: str, master_secret: str) -> str:
    parts = encoded.split(":")
    if len(parts) != 4 or parts[0] != "v1":
        raise ValueError("Unsupported ciphertext format")
    key = hashlib.sha256(f"{KEY_DERIVATION_PREFIX}{master_secret.strip()}".encode("utf-8")).digest()
    iv = base64.b64decode(parts[1])
    tag = base64.b64decode(parts[2])
    ct = base64.b64decode(parts[3])
    aesgcm = AESGCM(key)
    return aesgcm.decrypt(iv, ct + tag, None).decode("utf-8")


def load_effective_setting(
    conn: psycopg.Connection,
    service_root: Path,
    key: str,
) -> str:
    """Resolve managed integration setting: DB (encrypted) > env > web/.env.local."""
    try:
        with conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                """
                SELECT is_secret, value_plain, value_encrypted
                FROM admin_ops.integration_settings
                WHERE setting_key = %s
                LIMIT 1
                """,
                (key,),
            )
            row = cur.fetchone()
        if row:
            if row["is_secret"] and row["value_encrypted"]:
                master = _resolve_master_secret(service_root)
                if master:
                    val = decrypt_secret_value(str(row["value_encrypted"]), master).strip()
                    if val:
                        return val
            elif not row["is_secret"] and row["value_plain"]:
                val = str(row["value_plain"]).strip()
                if val:
                    return val
    except Exception:
        # Never break worker if table is missing or decrypt fails; fall back to env
        conn.rollback()

    file_env = _parse_env_file(service_root / "web" / ".env.local")
    return (os.environ.get(key) or file_env.get(key) or "").strip()
