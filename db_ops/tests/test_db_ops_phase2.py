"""Unit tests for Phase 2: Pure-Python S3 SigV4 / Aliyun OSS V4 storage (incl. Multipart) & biz exchange helpers."""
from __future__ import annotations

import hashlib
import http.server
import os
import socketserver
import tempfile
import threading
import unittest
import urllib.parse
import xml.etree.ElementTree as ET
from pathlib import Path

from db_ops.biz_exchange import PARTNER_SALES_EXPORT_FIELDS, _anonymize_store_id
from db_ops.storage.s3_sigv4 import CloudObjectStorageBackend, normalize_aliyun_region


class _InMemoryS3Handler(http.server.BaseHTTPRequestHandler):
    store: dict[str, bytes] = {}
    multiparts: dict[str, dict[int, bytes]] = {}
    auth_headers_seen: list[str] = []

    def log_message(self, format: str, *args: object) -> None:
        return  # quiet during tests

    def _split_bucket_key(self) -> tuple[str, str]:
        parsed = urllib.parse.urlparse(self.path)
        parts = parsed.path.lstrip("/").split("/", 1)
        bucket = urllib.parse.unquote(parts[0]) if parts else ""
        key = urllib.parse.unquote(parts[1]) if len(parts) > 1 else ""
        return bucket, key

    def do_GET(self) -> None:
        self.auth_headers_seen.append(self.headers.get("Authorization", ""))
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
        _, key = self._split_bucket_key()

        if qs.get("list-type") == ["2"]:
            prefix = (qs.get("prefix") or [""])[0]
            token = (qs.get("continuation-token") or [""])[0]
            all_keys = sorted(k for k in self.store.keys() if k.startswith(prefix))
            start = int(token) if token.isdigit() else 0
            page_size = 2  # small page to exercise pagination!
            page = all_keys[start : start + page_size]
            is_trunc = (start + page_size) < len(all_keys)
            contents = []
            for k in page:
                data = self.store[k]
                etag = hashlib.md5(data).hexdigest()
                contents.append(
                    f"<Contents><Key>{k}</Key><Size>{len(data)}</Size>"
                    f"<ETag>\"{etag}\"</ETag><LastModified>2026-12-09T03:00:00.000Z</LastModified></Contents>"
                )
            next_tok_xml = f"<NextContinuationToken>{start + page_size}</NextContinuationToken>" if is_trunc else ""
            xml = (
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
                f"<IsTruncated>{'true' if is_trunc else 'false'}</IsTruncated>"
                f"{next_tok_xml}"
                f"{''.join(contents)}"
                "</ListBucketResult>"
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/xml")
            self.send_header("Content-Length", str(len(xml)))
            self.end_headers()
            self.wfile.write(xml)
            return

        if key not in self.store:
            self.send_response(404)
            self.end_headers()
            return
        data = self.store[key]
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("ETag", f'"{hashlib.md5(data).hexdigest()}"')
        self.end_headers()
        self.wfile.write(data)

    def do_PUT(self) -> None:
        self.auth_headers_seen.append(self.headers.get("Authorization", ""))
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
        _, key = self._split_bucket_key()
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length > 0 else b""
        etag = hashlib.md5(body).hexdigest()

        if "uploadId" in qs and "partNumber" in qs:
            uid = qs["uploadId"][0]
            pnum = int(qs["partNumber"][0])
            self.multiparts.setdefault(uid, {})[pnum] = body
        else:
            self.store[key] = body

        self.send_response(200)
        self.send_header("ETag", f'"{etag}"')
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_POST(self) -> None:
        self.auth_headers_seen.append(self.headers.get("Authorization", ""))
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
        _, key = self._split_bucket_key()
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length > 0 else b""

        if "uploads" in qs:
            uid = f"upload-{len(self.multiparts) + 1}"
            self.multiparts[uid] = {}
            xml = f"<InitiateMultipartUploadResult><UploadId>{uid}</UploadId></InitiateMultipartUploadResult>".encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Length", str(len(xml)))
            self.end_headers()
            self.wfile.write(xml)
            return

        if "uploadId" in qs:
            uid = qs["uploadId"][0]
            root = ET.fromstring(body)
            nums = [int(el.text) for el in root.iter() if el.tag.endswith("PartNumber") and el.text]
            assembled = b"".join(self.multiparts[uid][n] for n in sorted(nums))
            self.store[key] = assembled
            del self.multiparts[uid]
            etag = hashlib.md5(assembled).hexdigest()
            xml = f'<CompleteMultipartUploadResult><ETag>"{etag}"</ETag></CompleteMultipartUploadResult>'.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Length", str(len(xml)))
            self.end_headers()
            self.wfile.write(xml)
            return

        self.send_response(400)
        self.end_headers()

    def do_DELETE(self) -> None:
        self.auth_headers_seen.append(self.headers.get("Authorization", ""))
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
        _, key = self._split_bucket_key()
        if "uploadId" in qs:
            self.multiparts.pop(qs["uploadId"][0], None)
        else:
            self.store.pop(key, None)
        self.send_response(204)
        self.end_headers()


class TestDbOpsPhase2(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        _InMemoryS3Handler.store = {}
        _InMemoryS3Handler.multiparts = {}
        _InMemoryS3Handler.auth_headers_seen = []
        cls.httpd = socketserver.TCPServer(("127.0.0.1", 0), _InMemoryS3Handler)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def test_aliyun_region_normalization(self) -> None:
        self.assertEqual(normalize_aliyun_region("oss-cn-hongkong", "https://oss-cn-hongkong.aliyuncs.com"), "cn-hongkong")
        self.assertEqual(normalize_aliyun_region("auto", "https://oss-ap-southeast-1.aliyuncs.com"), "ap-southeast-1")
        self.assertEqual(normalize_aliyun_region("cn-shanghai", "https://oss-cn-shanghai.aliyuncs.com"), "cn-shanghai")

    def test_s3_sigv4_and_oss_v4_full_lifecycle_including_multipart_and_pagination(self) -> None:
        endpoint = f"http://127.0.0.1:{self.port}"
        for driver, expected_auth_prefix in (("s3_compatible", "AWS4-HMAC-SHA256"), ("aliyun_oss", "OSS4-HMAC-SHA256")):
            _InMemoryS3Handler.store.clear()
            _InMemoryS3Handler.auth_headers_seen.clear()

            backend = CloudObjectStorageBackend(
                driver=driver,
                endpoint=endpoint,
                region="cn-hongkong" if driver == "aliyun_oss" else "auto",
                bucket="artfct-private-dr-test",
                access_key_id="AKID_TEST_1234",
                access_key_secret="SECRET_TEST_5678",
                path_style="true",
                multipart_threshold=5 * 1024 * 1024,
                part_size=5 * 1024 * 1024,
            )

            # 1. Health check probe
            hc = backend.test_connection(prefix="dr")
            self.assertTrue(hc["ok"])
            self.assertTrue(any(h.startswith(expected_auth_prefix) for h in _InMemoryS3Handler.auth_headers_seen))

            # 2. Small objects + pagination list (3 objects with page_size=2)
            backend.put_bytes("dr/a.meta.json", b'{"id":"a"}', "application/json")
            backend.put_bytes("dr/b.meta.json", b'{"id":"b"}', "application/json")
            backend.put_bytes("dr/c.meta.json", b'{"id":"c"}', "application/json")
            listed = backend.list_objects("dr/")
            self.assertEqual([o.key for o in listed], ["dr/a.meta.json", "dr/b.meta.json", "dr/c.meta.json"])

            # 3. Multipart upload (11 MiB -> 3 parts) + streaming download exact round-trip
            with tempfile.TemporaryDirectory() as td:
                src = Path(td) / "big.artfctdb.enc"
                dst = Path(td) / "big_dl.artfctdb.enc"
                payload = os.urandom(11 * 1024 * 1024 + 37)
                src.write_bytes(payload)

                up = backend.upload_file(src, "dr/big.artfctdb.enc")
                self.assertEqual(up.get("parts"), 3)
                dl = backend.download_file("dr/big.artfctdb.enc", dst)
                self.assertEqual(dl["size_bytes"], len(payload))
                self.assertEqual(dst.read_bytes(), payload)

            # 4. Delete & 404 check
            self.assertTrue(backend.delete_object("dr/a.meta.json"))
            with self.assertRaises(FileNotFoundError):
                backend.get_bytes("dr/a.meta.json")

    def test_partner_sales_anonymity_redline(self) -> None:
        self.assertNotIn("store_name", PARTNER_SALES_EXPORT_FIELDS)
        self.assertNotIn("partner_store_id", PARTNER_SALES_EXPORT_FIELDS)
        self.assertIn("store_hash", PARTNER_SALES_EXPORT_FIELDS)
        h1 = _anonymize_store_id("store_hk_001")
        h2 = _anonymize_store_id("store_hk_002")
        self.assertTrue(h1.startswith("shop_") and len(h1) == 17)
        self.assertNotEqual(h1, h2)
        self.assertNotIn("store_hk_001", h1)


if __name__ == "__main__":
    unittest.main()
