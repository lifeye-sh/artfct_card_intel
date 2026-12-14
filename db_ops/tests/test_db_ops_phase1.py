"""Unit tests for Phase 1 Pure-DB Operations Engine (crypto, envelope, chunked container, sanitization, URLs, domains)."""
from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path

from db_ops.constants import ALL_DOMAINS, DEFAULT_EXPORT_DOMAINS, normalize_domains
from db_ops.crypto import (
    decrypt_file_chunked,
    decrypt_secrets_envelope,
    decrypt_setting_value,
    encrypt_file_chunked,
    encrypt_secrets_envelope,
    encrypt_setting_value,
    inspect_encrypted_header,
    is_encrypted_container,
    mask_secret_hint,
    sanitize_log_text,
    sha256_file,
)
from db_ops.pg_tools import parse_database_url, replace_database_in_url


class TestDbOpsPhase1(unittest.TestCase):
    def test_settings_aes_gcm_roundtrip_and_cross_key_rejection(self) -> None:
        master_a = "master-key-source-environment-001"
        master_b = "master-key-target-dr-environment-002"
        secret = "sk-or-v1-super-secret-api-key-987654321"

        enc_a = encrypt_setting_value(secret, master_a)
        self.assertTrue(enc_a.startswith("v1:"))
        self.assertEqual(len(enc_a.split(":")), 4)
        self.assertEqual(decrypt_setting_value(enc_a, master_a), secret)

        with self.assertRaises(Exception):
            decrypt_setting_value(enc_a, master_b)

        # Re-encrypt for target environment
        re_enc_b = encrypt_setting_value(decrypt_setting_value(enc_a, master_a), master_b)
        self.assertEqual(decrypt_setting_value(re_enc_b, master_b), secret)

    def test_mask_secret_hint(self) -> None:
        self.assertEqual(mask_secret_hint("short"), "*** (5 chars)")
        self.assertEqual(mask_secret_hint("sk-1234567890abcd"), "sk-1***abcd")

    def test_secrets_envelope_roundtrip_and_aad_binding(self) -> None:
        payload = {
            "OPENROUTER_API_KEY": {"category": "ocr_ai", "value": "sk-or-test-12345"},
            "ALIYUN_OSS_ACCESS_KEY_SECRET": {"category": "oss", "value": "oss-secret-xyz"},
        }
        env = encrypt_secrets_envelope(payload, "CorrectHorseBatteryStaple!", "bkp_20261209_030000")
        self.assertEqual(env["format"], "artfct-secrets-envelope-v2")
        self.assertEqual(env["key_count"], 2)
        self.assertNotIn("sk-or-test-12345", str(env))

        dec = decrypt_secrets_envelope(env, "CorrectHorseBatteryStaple!", "bkp_20261209_030000")
        self.assertEqual(dec, payload)

        with self.assertRaises(ValueError):
            decrypt_secrets_envelope(env, "WrongPassphrase!", "bkp_20261209_030000")
        with self.assertRaises(ValueError):
            decrypt_secrets_envelope(env, "CorrectHorseBatteryStaple!", "bkp_different_id")

    def test_chunked_file_encryption_and_tamper_detection(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            src = root / "sample.tar.gz"
            enc = root / "sample.artfctdb.enc"
            dec = root / "sample.dec.tar.gz"

            # 120 KiB random payload across multiple 32 KiB chunks
            data = os.urandom(120 * 1024 + 17)
            src.write_bytes(data)

            info = encrypt_file_chunked(src, enc, "StrongDRPassphrase#2026", "bkp_test_001", chunk_size=32 * 1024)
            self.assertEqual(info["chunks"], 4)
            self.assertEqual(info["sha256"], sha256_file(enc))
            self.assertTrue(is_encrypted_container(enc))
            self.assertFalse(is_encrypted_container(src))

            hdr = inspect_encrypted_header(enc)
            self.assertEqual(hdr["bundle_id"], "bkp_test_001")
            self.assertEqual(hdr["plain_size"], len(data))

            dec_info = decrypt_file_chunked(enc, dec, "StrongDRPassphrase#2026")
            self.assertEqual(dec_info["plain_size"], len(data))
            self.assertEqual(dec.read_bytes(), data)

            # Wrong passphrase rejected
            with self.assertRaises(ValueError):
                decrypt_file_chunked(enc, root / "bad.tar.gz", "WrongPassphrase#9999")

            # Tampered ciphertext rejected
            tampered = bytearray(enc.read_bytes())
            tampered[-20] ^= 0xFF
            tampered_path = root / "tampered.artfctdb.enc"
            tampered_path.write_bytes(bytes(tampered))
            with self.assertRaises(ValueError):
                decrypt_file_chunked(tampered_path, root / "bad2.tar.gz", "StrongDRPassphrase#2026")

            # Truncated container rejected
            trunc_path = root / "trunc.artfctdb.enc"
            trunc_path.write_bytes(enc.read_bytes()[:-100])
            with self.assertRaises(ValueError):
                decrypt_file_chunked(trunc_path, root / "bad3.tar.gz", "StrongDRPassphrase#2026")

    def test_sanitize_log_text(self) -> None:
        raw = (
            "connect postgresql://artfct:SuperSecret123@127.0.0.1:5439/db "
            "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdef "
            "passphrase=MyPass123456 v1:MTIzNDU2Nzg5MDEy:MTIzNDU2Nzg5MDEyMzQ1Ng==:YWJjZGVm"
        )
        safe = sanitize_log_text(raw)
        self.assertNotIn("SuperSecret123", safe)
        self.assertNotIn("eyJhbGciOiJIUzI1NiJ9", safe)
        self.assertNotIn("MyPass123456", safe)
        self.assertNotIn("YWJjZGVm", safe)
        self.assertIn("postgresql://artfct:***@127.0.0.1:5439/db", safe)

    def test_domain_normalization_and_pg_url_helpers(self) -> None:
        self.assertEqual(normalize_domains(None, default_all=False), list(DEFAULT_EXPORT_DOMAINS))
        self.assertEqual(normalize_domains(None, default_all=True), list(ALL_DOMAINS))
        self.assertEqual(normalize_domains(["ops_logs,catalog"]), ["catalog", "ops_logs"])
        with self.assertRaises(ValueError):
            normalize_domains(["nonexistent_domain"])

        info = parse_database_url("postgresql://user1:p%40ss@localhost:5439/artfct_card_intel")
        self.assertEqual(info.user, "user1")
        self.assertEqual(info.password, "p@ss")
        self.assertEqual(info.port, 5439)
        self.assertEqual(info.database, "artfct_card_intel")
        self.assertEqual(
            replace_database_in_url("postgresql://u:p@localhost:5439/db1?sslmode=disable", "db2"),
            "postgresql://u:p@localhost:5439/db2?sslmode=disable",
        )


if __name__ == "__main__":
    unittest.main()
