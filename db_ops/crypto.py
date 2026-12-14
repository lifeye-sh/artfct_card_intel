"""Cryptographic primitives, streaming container encryption, settings re-encryption & log redaction."""
from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import struct
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

from .constants import DEFAULT_CHUNK_SIZE, ENC_MAGIC

SETTINGS_KEY_DERIVATION_PREFIX = "artfct-card-intel-settings-v1:"
SCRYPT_N = 2**15
SCRYPT_R = 8
SCRYPT_P = 1


def _derive_settings_key(master_secret: str) -> bytes:
    clean = master_secret.strip()
    if not clean:
        raise ValueError("Missing master secret (CARD_INTEL_SETTINGS_MASTER_KEY)")
    return hashlib.sha256(f"{SETTINGS_KEY_DERIVATION_PREFIX}{clean}".encode("utf-8")).digest()


def encrypt_setting_value(plaintext: str, master_secret: str) -> str:
    """Byte-compatible with web/src/lib/integration-settings-core.ts (`v1:<iv>:<tag>:<ct>`)."""
    key = _derive_settings_key(master_secret)
    iv = os.urandom(12)
    ct_and_tag = AESGCM(key).encrypt(iv, plaintext.encode("utf-8"), None)
    ct = ct_and_tag[:-16]
    tag = ct_and_tag[-16:]
    return (
        f"v1:{base64.b64encode(iv).decode('ascii')}:"
        f"{base64.b64encode(tag).decode('ascii')}:"
        f"{base64.b64encode(ct).decode('ascii')}"
    )


def decrypt_setting_value(encoded: str, master_secret: str) -> str:
    """Byte-compatible with web/src/lib/integration-settings-core.ts."""
    parts = encoded.split(":")
    if len(parts) != 4 or parts[0] != "v1":
        raise ValueError("Unsupported setting ciphertext format")
    key = _derive_settings_key(master_secret)
    iv = base64.b64decode(parts[1])
    tag = base64.b64decode(parts[2])
    ct = base64.b64decode(parts[3])
    return AESGCM(key).decrypt(iv, ct + tag, None).decode("utf-8")


def mask_secret_hint(value: str) -> str:
    trimmed = value.strip()
    if not trimmed:
        return ""
    if len(trimmed) <= 8:
        return f"*** ({len(trimmed)} chars)"
    return f"{trimmed[:4]}***{trimmed[-4:]}"


def _derive_passphrase_key(passphrase: str, salt: bytes, n: int = SCRYPT_N, r: int = SCRYPT_R, p: int = SCRYPT_P) -> bytes:
    if not passphrase or len(passphrase) < 6:
        raise ValueError("Encryption passphrase must be at least 6 characters")
    kdf = Scrypt(salt=salt, length=32, n=n, r=r, p=p)
    return kdf.derive(passphrase.encode("utf-8"))


def encrypt_secrets_envelope(
    secrets_payload: dict[str, dict[str, Any]],
    passphrase: str,
    bundle_id: str,
) -> dict[str, Any]:
    """Encrypt secret settings map into a passphrase-protected AES-256-GCM JSON envelope."""
    salt = os.urandom(16)
    nonce = os.urandom(12)
    key = _derive_passphrase_key(passphrase, salt)
    aad = f"artfct-db-secrets-v2:{bundle_id}".encode("utf-8")
    raw_json = json.dumps(secrets_payload, ensure_ascii=False, sort_keys=True).encode("utf-8")
    ct_and_tag = AESGCM(key).encrypt(nonce, raw_json, aad)
    return {
        "format": "artfct-secrets-envelope-v2",
        "bundle_id": bundle_id,
        "kdf": "scrypt",
        "scrypt": {"n": SCRYPT_N, "r": SCRYPT_R, "p": SCRYPT_P},
        "cipher": "aes-256-gcm",
        "salt_b64": base64.b64encode(salt).decode("ascii"),
        "nonce_b64": base64.b64encode(nonce).decode("ascii"),
        "ciphertext_b64": base64.b64encode(ct_and_tag).decode("ascii"),
        "key_count": len(secrets_payload),
    }


def decrypt_secrets_envelope(
    envelope: dict[str, Any],
    passphrase: str,
    bundle_id: str,
) -> dict[str, dict[str, Any]]:
    """Decrypt passphrase-protected secrets envelope into memory."""
    if envelope.get("format") != "artfct-secrets-envelope-v2":
        raise ValueError(f"Unsupported secrets envelope format: {envelope.get('format')}")
    if envelope.get("bundle_id") != bundle_id:
        raise ValueError("Secrets envelope bundle_id mismatch (possible tampering)")
    sc = envelope.get("scrypt") or {}
    salt = base64.b64decode(envelope["salt_b64"])
    nonce = base64.b64decode(envelope["nonce_b64"])
    ct_and_tag = base64.b64decode(envelope["ciphertext_b64"])
    key = _derive_passphrase_key(
        passphrase,
        salt,
        n=int(sc.get("n", SCRYPT_N)),
        r=int(sc.get("r", SCRYPT_R)),
        p=int(sc.get("p", SCRYPT_P)),
    )
    aad = f"artfct-db-secrets-v2:{bundle_id}".encode("utf-8")
    try:
        pt = AESGCM(key).decrypt(nonce, ct_and_tag, aad)
    except Exception as exc:
        raise ValueError("Invalid passphrase or corrupted secrets envelope") from exc
    data = json.loads(pt.decode("utf-8"))
    if not isinstance(data, dict):
        raise ValueError("Decrypted secrets envelope payload is not a JSON object")
    return data


def encrypt_file_chunked(
    src_path: Path,
    dst_path: Path,
    passphrase: str,
    bundle_id: str,
    chunk_size: int = DEFAULT_CHUNK_SIZE,
) -> dict[str, Any]:
    """
    Stream-encrypt a file into `.artfctdb.enc` using scrypt + chunked AES-256-GCM.
    Each chunk has a fresh 12-byte nonce and AAD binding `(bundle_id, chunk_index, is_final)`.
    Constant RAM usage regardless of archive size.
    """
    if chunk_size < 16 * 1024:
        raise ValueError("chunk_size must be >= 16 KiB")
    salt = os.urandom(16)
    key = _derive_passphrase_key(passphrase, salt)
    aesgcm = AESGCM(key)
    plain_size = src_path.stat().st_size

    header = {
        "format": "artfct-db-container-v2",
        "bundle_id": bundle_id,
        "kdf": "scrypt",
        "scrypt": {"n": SCRYPT_N, "r": SCRYPT_R, "p": SCRYPT_P},
        "cipher": "aes-256-gcm-chunked",
        "salt_b64": base64.b64encode(salt).decode("ascii"),
        "chunk_size": chunk_size,
        "plain_size": plain_size,
    }
    header_bytes = json.dumps(header, separators=(",", ":"), sort_keys=True).encode("utf-8")

    tmp_dst = dst_path.with_suffix(dst_path.suffix + ".tmp")
    hasher = hashlib.sha256()
    chunk_idx = 0
    total_plain_read = 0

    with src_path.open("rb") as fin, tmp_dst.open("wb") as fout:
        prefix = ENC_MAGIC + struct.pack(">I", len(header_bytes)) + header_bytes
        fout.write(prefix)
        hasher.update(prefix)

        while True:
            buf = fin.read(chunk_size)
            if not buf and chunk_idx > 0:
                break
            total_plain_read += len(buf)
            is_final = 1 if (total_plain_read >= plain_size or not buf) else 0
            nonce = os.urandom(12)
            aad = f"chunk:{bundle_id}:{chunk_idx}:{is_final}".encode("utf-8")
            ct = aesgcm.encrypt(nonce, buf, aad)
            frame = struct.pack(">B12sI", is_final, nonce, len(ct)) + ct
            fout.write(frame)
            hasher.update(frame)
            chunk_idx += 1
            if is_final:
                break

    os.replace(tmp_dst, dst_path)
    return {
        "encrypted_size": dst_path.stat().st_size,
        "plain_size": plain_size,
        "chunks": chunk_idx,
        "sha256": hasher.hexdigest(),
    }


def inspect_encrypted_header(src_path: Path) -> dict[str, Any]:
    """Read non-sensitive container header without decrypting payload."""
    with src_path.open("rb") as fin:
        magic = fin.read(len(ENC_MAGIC))
        if magic != ENC_MAGIC:
            raise ValueError("Not a valid ARTFCT encrypted DB container (.artfctdb.enc)")
        raw_len = fin.read(4)
        if len(raw_len) != 4:
            raise ValueError("Truncated encrypted container header")
        hdr_len = struct.unpack(">I", raw_len)[0]
        if hdr_len <= 0 or hdr_len > 65536:
            raise ValueError("Invalid encrypted container header length")
        hdr_bytes = fin.read(hdr_len)
        if len(hdr_bytes) != hdr_len:
            raise ValueError("Truncated encrypted container header payload")
    return json.loads(hdr_bytes.decode("utf-8"))


def is_encrypted_container(path: Path) -> bool:
    try:
        with path.open("rb") as fin:
            return fin.read(len(ENC_MAGIC)) == ENC_MAGIC
    except OSError:
        return False


def decrypt_file_chunked(
    src_path: Path,
    dst_path: Path,
    passphrase: str,
    expected_bundle_id: str | None = None,
) -> dict[str, Any]:
    """Stream-decrypt `.artfctdb.enc` back to plain `.tar.gz`, verifying every chunk and final marker."""
    tmp_dst = dst_path.with_suffix(dst_path.suffix + ".tmp")
    with src_path.open("rb") as fin:
        magic = fin.read(len(ENC_MAGIC))
        if magic != ENC_MAGIC:
            raise ValueError("Invalid encrypted container magic header")
        hdr_len = struct.unpack(">I", fin.read(4))[0]
        header = json.loads(fin.read(hdr_len).decode("utf-8"))
        bundle_id = str(header["bundle_id"])
        if expected_bundle_id and bundle_id != expected_bundle_id:
            raise ValueError(f"Container bundle_id mismatch: expected {expected_bundle_id}, got {bundle_id}")
        sc = header.get("scrypt") or {}
        salt = base64.b64decode(header["salt_b64"])
        key = _derive_passphrase_key(
            passphrase,
            salt,
            n=int(sc.get("n", SCRYPT_N)),
            r=int(sc.get("r", SCRYPT_R)),
            p=int(sc.get("p", SCRYPT_P)),
        )
        aesgcm = AESGCM(key)

        chunk_idx = 0
        total_written = 0
        saw_final = False
        try:
            with tmp_dst.open("wb") as fout:
                while True:
                    frame_hdr = fin.read(17)
                    if not frame_hdr:
                        break
                    if len(frame_hdr) != 17:
                        raise ValueError("Truncated encrypted chunk frame header")
                    is_final, nonce, ct_len = struct.unpack(">B12sI", frame_hdr)
                    ct = fin.read(ct_len)
                    if len(ct) != ct_len:
                        raise ValueError("Truncated encrypted chunk ciphertext")
                    aad = f"chunk:{bundle_id}:{chunk_idx}:{is_final}".encode("utf-8")
                    try:
                        pt = aesgcm.decrypt(nonce, ct, aad)
                    except Exception as exc:
                        raise ValueError("Invalid recovery passphrase or tampered encrypted backup") from exc
                    fout.write(pt)
                    total_written += len(pt)
                    chunk_idx += 1
                    if is_final == 1:
                        saw_final = True
                        trailing = fin.read(1)
                        if trailing:
                            raise ValueError("Unexpected trailing data after final encrypted chunk")
                        break
        except Exception:
            if tmp_dst.exists():
                tmp_dst.unlink(missing_ok=True)
            raise

    if not saw_final:
        tmp_dst.unlink(missing_ok=True)
        raise ValueError("Encrypted backup ended unexpectedly before final chunk marker")

    expected_plain = int(header.get("plain_size", -1))
    if expected_plain >= 0 and total_written != expected_plain:
        tmp_dst.unlink(missing_ok=True)
        raise ValueError(f"Decrypted size mismatch: expected {expected_plain}, got {total_written}")

    os.replace(tmp_dst, dst_path)
    return {
        "bundle_id": bundle_id,
        "plain_size": total_written,
        "chunks": chunk_idx,
    }


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


_REDACT_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"(postgres(?:ql)?://[^:/@\s]+:)([^@\s]+)(@)", re.IGNORECASE), r"\1***\3"),
    (re.compile(r"(Bearer\s+)[A-Za-z0-9._\-+/=]{8,}", re.IGNORECASE), r"\1***"),
    (re.compile(r"v1:[A-Za-z0-9+/=]{12,}:[A-Za-z0-9+/=]{16,}:[A-Za-z0-9+/=]{4,}"), "v1:***:REDACTED"),
    (
        re.compile(
            r"((?:password|passphrase|secret|api[_-]?key|access[_-]?key[_-]?secret|master[_-]?key)\s*[=:]\s*)([^\s,;'\"]+)",
            re.IGNORECASE,
        ),
        r"\1***",
    ),
)


def sanitize_log_text(text: str) -> str:
    """Strip credentials, DSN passwords, passphrases, bearer tokens & encrypted blobs from logs."""
    out = str(text)
    for pattern, repl in _REDACT_PATTERNS:
        out = pattern.sub(repl, out)
    return out
