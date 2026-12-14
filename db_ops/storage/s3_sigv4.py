"""Pure-Python zero-dependency S3 SigV4 & Aliyun OSS V4 client with Multipart Upload & streaming I/O."""
from __future__ import annotations

import hashlib
import hmac
import http.client
import os
import ssl
import time
import urllib.parse
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from .base import BackupPolicyConfig, RemoteObjectInfo

DEFAULT_MULTIPART_THRESHOLD = 32 * 1024 * 1024  # 32 MiB
DEFAULT_PART_SIZE = 16 * 1024 * 1024  # 16 MiB
STREAM_CHUNK_SIZE = 256 * 1024  # 256 KiB


def _hmac_sha256(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def _sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _uri_encode(text: str, encode_slash: bool = True) -> str:
    safe = "" if encode_slash else "/"
    return urllib.parse.quote(text, safe=safe)


def _strip_xml_ns(tag: str) -> str:
    if "}" in tag:
        return tag.split("}", 1)[1]
    return tag


def _derive_signing_key(
    secret_key: str,
    date_stamp: str,
    region: str,
    service: str,
    prefix: str,
    request_tag: str,
) -> bytes:
    k_date = _hmac_sha256(f"{prefix}{secret_key}".encode("utf-8"), date_stamp)
    k_region = _hmac_sha256(k_date, region)
    k_service = _hmac_sha256(k_region, service)
    return _hmac_sha256(k_service, request_tag)


def normalize_aliyun_region(region: str, endpoint: str) -> str:
    """Aliyun OSS V4 requires short region id without 'oss-' prefix (e.g. 'cn-hongkong')."""
    r = region.strip()
    if r.lower().startswith("oss-"):
        r = r[4:]
    if r and r.lower() != "auto":
        return r
    # Infer from endpoint like https://oss-cn-hongkong.aliyuncs.com
    host = (urllib.parse.urlparse(endpoint).hostname or "").lower()
    if host.startswith("oss-"):
        parts = host.split(".")[0]
        r = parts[4:]
        if r.endswith("-internal"):
            r = r[: -len("-internal")]
        if r:
            return r
    return "cn-hongkong"


class CloudObjectStorageBackend:
    """
    Unified zero-dependency pure-Python object storage backend supporting:
      - driver='s3_compatible' -> AWS SigV4 (Cloudflare R2, AWS S3, Tencent COS, MinIO, B2)
      - driver='aliyun_oss'    -> Aliyun OSS V4 (`OSS4-HMAC-SHA256`)
    """

    def __init__(
        self,
        driver: str,
        endpoint: str,
        region: str,
        bucket: str,
        access_key_id: str,
        access_key_secret: str,
        path_style: str = "auto",
        timeout_sec: int = 120,
        multipart_threshold: int = DEFAULT_MULTIPART_THRESHOLD,
        part_size: int = DEFAULT_PART_SIZE,
    ) -> None:
        if driver not in ("aliyun_oss", "s3_compatible"):
            raise ValueError(f"Unsupported remote storage driver: {driver}")
        if not endpoint or not bucket or not access_key_id or not access_key_secret:
            raise ValueError("Remote storage endpoint, bucket, access_key_id and access_key_secret are required")

        self.driver = driver
        self.endpoint = endpoint.rstrip("/")
        self.bucket = bucket.strip()
        self.access_key_id = access_key_id.strip()
        self.access_key_secret = access_key_secret.strip()
        self.timeout_sec = max(15, int(timeout_sec))
        self.multipart_threshold = max(5 * 1024 * 1024, int(multipart_threshold))
        self.part_size = max(5 * 1024 * 1024, int(part_size))

        parsed = urllib.parse.urlparse(self.endpoint if "://" in self.endpoint else f"https://{self.endpoint}")
        self.scheme = parsed.scheme.lower()
        if self.scheme not in ("http", "https"):
            raise ValueError(f"Unsupported endpoint scheme: {self.scheme}")
        self.base_host = parsed.hostname or ""
        self.port = parsed.port or (443 if self.scheme == "https" else 80)
        self.base_path = (parsed.path or "").rstrip("/")

        if self.driver == "aliyun_oss":
            self.region = normalize_aliyun_region(region, self.endpoint)
            # Aliyun OSS supports virtual-hosted style unless talking to localhost/IP mock or forced path style
            if path_style == "true":
                self.use_path_style = True
            elif path_style == "false":
                self.use_path_style = False
            else:
                self.use_path_style = self._is_ip_or_local(self.base_host)
        else:
            self.region = (region or "us-east-1").strip()
            if path_style == "true":
                self.use_path_style = True
            elif path_style == "false":
                self.use_path_style = False
            else:
                # Default to path-style for localhost/IP/R2/MinIO compatibility, virtual-hosted for amazonaws
                self.use_path_style = not ("amazonaws.com" in self.base_host.lower())

    @staticmethod
    def _is_ip_or_local(host: str) -> bool:
        h = host.lower()
        if h in ("localhost", "127.0.0.1", "::1"):
            return True
        return all(ch.isdigit() or ch == "." for ch in h)

    def _target_host_and_paths(self, key: str) -> tuple[str, str, str]:
        """Returns (connect_host, host_header, request_path, canonical_uri_for_sig)."""
        clean_key = key.lstrip("/")
        enc_key = _uri_encode(clean_key, encode_slash=False) if clean_key else ""
        default_port = 443 if self.scheme == "https" else 80

        if self.use_path_style:
            connect_host = self.base_host
            host_header = f"{self.base_host}:{self.port}" if self.port != default_port else self.base_host
            req_path = f"{self.base_path}/{_uri_encode(self.bucket)}/{enc_key}" if enc_key else f"{self.base_path}/{_uri_encode(self.bucket)}"
            if not enc_key and not clean_key:
                req_path = f"{self.base_path}/{_uri_encode(self.bucket)}"
            return connect_host, host_header, req_path

        connect_host = f"{self.bucket}.{self.base_host}"
        host_header = f"{connect_host}:{self.port}" if self.port != default_port else connect_host
        req_path = f"{self.base_path}/{enc_key}" if enc_key else f"{self.base_path}/"
        return connect_host, host_header, req_path

    def _sign_headers(
        self,
        method: str,
        key: str,
        query_params: dict[str, str] | None,
        extra_headers: dict[str, str] | None,
        payload_hash: str,
        now_utc: datetime | None = None,
    ) -> tuple[str, str, str, dict[str, str]]:
        """Build signed request headers using AWS SigV4 (s3_compatible) or Aliyun OSS V4 (aliyun_oss)."""
        now = now_utc or datetime.now(timezone.utc)
        amz_date = now.strftime("%Y%m%dT%H%M%SZ")
        date_stamp = now.strftime("%Y%m%d")

        connect_host, host_header, req_path = self._target_host_and_paths(key)
        qp = query_params or {}

        # Canonical query string (sorted by encoded key then value)
        sorted_q = sorted((_uri_encode(k), _uri_encode(v)) for k, v in qp.items())
        canonical_query = "&".join(f"{k}={v}" if v != "" else f"{k}=" for k, v in sorted_q)
        full_req_target = f"{req_path}?{canonical_query}" if canonical_query else req_path

        headers: dict[str, str] = {"host": host_header}
        for k, v in (extra_headers or {}).items():
            headers[k.lower()] = str(v).strip()

        if self.driver == "aliyun_oss":
            # Aliyun OSS V4: canonical URI always includes /<bucket>/<key>
            clean_key = key.lstrip("/")
            enc_key = _uri_encode(clean_key, encode_slash=False) if clean_key else ""
            canonical_uri = f"/{_uri_encode(self.bucket)}/{enc_key}" if enc_key else f"/{_uri_encode(self.bucket)}/"
            headers["x-oss-date"] = amz_date
            headers["x-oss-content-sha256"] = payload_hash

            # OSS V4 signs host, content-type, content-md5, and all x-oss-* headers
            signed_keys = sorted(
                k for k in headers if k in ("host", "content-type", "content-md5") or k.startswith("x-oss-")
            )
            additional_keys = sorted(
                k for k in signed_keys if k not in ("content-type", "content-md5") and not k.startswith("x-oss-")
            )
            canonical_headers = "".join(f"{k}:{headers[k]}\n" for k in signed_keys)
            additional_str = ";".join(additional_keys)

            # OSS V4 canonical query omits '=' when value is empty (e.g. ?uploads)
            oss_q = "&".join(f"{k}={v}" if v != "" else k for k, v in sorted_q)
            canonical_request = "\n".join(
                [method.upper(), canonical_uri, oss_q, canonical_headers, additional_str, payload_hash]
            )
            scope = f"{date_stamp}/{self.region}/oss/aliyun_v4_request"
            string_to_sign = "\n".join(["OSS4-HMAC-SHA256", amz_date, scope, _sha256_hex(canonical_request.encode("utf-8"))])
            signing_key = _derive_signing_key(
                self.access_key_secret, date_stamp, self.region, "oss", "aliyun_v4", "aliyun_v4_request"
            )
            sig = hmac.new(signing_key, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
            auth_parts = [f"Credential={self.access_key_id}/{scope}"]
            if additional_str:
                auth_parts.append(f"AdditionalHeaders={additional_str}")
            auth_parts.append(f"Signature={sig}")
            headers["authorization"] = f"OSS4-HMAC-SHA256 {','.join(auth_parts)}"
        else:
            # AWS Signature Version 4 (S3 / R2 / COS / MinIO)
            canonical_uri = req_path
            headers["x-amz-date"] = amz_date
            headers["x-amz-content-sha256"] = payload_hash
            signed_keys = sorted(headers.keys())
            canonical_headers = "".join(f"{k}:{headers[k]}\n" for k in signed_keys)
            signed_headers_str = ";".join(signed_keys)
            canonical_request = "\n".join(
                [method.upper(), canonical_uri, canonical_query, canonical_headers, signed_headers_str, payload_hash]
            )
            scope = f"{date_stamp}/{self.region}/s3/aws4_request"
            string_to_sign = "\n".join(["AWS4-HMAC-SHA256", amz_date, scope, _sha256_hex(canonical_request.encode("utf-8"))])
            signing_key = _derive_signing_key(
                self.access_key_secret, date_stamp, self.region, "s3", "AWS4", "aws4_request"
            )
            sig = hmac.new(signing_key, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
            headers["authorization"] = (
                f"AWS4-HMAC-SHA256 Credential={self.access_key_id}/{scope}, "
                f"SignedHeaders={signed_headers_str}, Signature={sig}"
            )

        return connect_host, full_req_target, host_header, headers

    def _open_conn(self, connect_host: str) -> http.client.HTTPConnection:
        if self.scheme == "https":
            ctx = ssl.create_default_context()
            return http.client.HTTPSConnection(connect_host, self.port, timeout=self.timeout_sec, context=ctx)
        return http.client.HTTPConnection(connect_host, self.port, timeout=self.timeout_sec)

    def _request_bytes(
        self,
        method: str,
        key: str,
        query_params: dict[str, str] | None = None,
        body: bytes = b"",
        extra_headers: dict[str, str] | None = None,
        retries: int = 2,
    ) -> tuple[int, dict[str, str], bytes]:
        payload_hash = _sha256_hex(body)
        hdrs_in = dict(extra_headers or {})
        hdrs_in["content-length"] = str(len(body))

        last_err: Exception | None = None
        for attempt in range(retries + 1):
            connect_host, req_target, _, signed = self._sign_headers(method, key, query_params, hdrs_in, payload_hash)
            conn = self._open_conn(connect_host)
            try:
                conn.request(method.upper(), req_target, body=body if body else None, headers=signed)
                resp = conn.getresponse()
                resp_body = resp.read()
                resp_headers = {k.lower(): v for k, v in resp.getheaders()}
                if resp.status >= 500 and attempt < retries:
                    time.sleep(0.5 * (attempt + 1))
                    continue
                return resp.status, resp_headers, resp_body
            except Exception as exc:
                last_err = exc
                if attempt < retries:
                    time.sleep(0.5 * (attempt + 1))
                    continue
                raise RuntimeError(f"Remote storage HTTP error ({self.driver}): {exc}") from exc
            finally:
                conn.close()
        raise RuntimeError(f"Remote storage request failed: {last_err}")

    def put_bytes(self, remote_key: str, data: bytes, content_type: str = "application/octet-stream") -> dict[str, Any]:
        status, headers, body = self._request_bytes(
            "PUT",
            remote_key,
            body=data,
            extra_headers={"content-type": content_type},
        )
        if status not in (200, 201, 204):
            raise RuntimeError(
                f"PUT '{remote_key}' failed (HTTP {status}): {body.decode('utf-8', errors='replace')[:400]}"
            )
        return {
            "remote_key": remote_key.lstrip("/"),
            "size_bytes": len(data),
            "etag": headers.get("etag", "").strip('"'),
        }

    def _upload_multipart(
        self,
        local_path: Path,
        remote_key: str,
        content_type: str,
        progress_cb: Callable[[int, int], None] | None = None,
    ) -> dict[str, Any]:
        total_size = local_path.stat().st_size
        # 1. InitiateMultipartUpload
        status, _, body = self._request_bytes(
            "POST",
            remote_key,
            query_params={"uploads": ""},
            body=b"",
            extra_headers={"content-type": content_type},
        )
        if status not in (200, 201):
            raise RuntimeError(
                f"InitiateMultipartUpload '{remote_key}' failed (HTTP {status}): {body.decode('utf-8', errors='replace')[:400]}"
            )
        root = ET.fromstring(body)
        upload_id = ""
        for elem in root.iter():
            if _strip_xml_ns(elem.tag) == "UploadId" and elem.text:
                upload_id = elem.text.strip()
                break
        if not upload_id:
            raise RuntimeError("InitiateMultipartUpload did not return UploadId")

        parts_etags: list[tuple[int, str]] = []
        uploaded = 0
        try:
            with local_path.open("rb") as fin:
                part_num = 1
                while True:
                    chunk = fin.read(self.part_size)
                    if not chunk:
                        break
                    st, hdrs, rbody = self._request_bytes(
                        "PUT",
                        remote_key,
                        query_params={"partNumber": str(part_num), "uploadId": upload_id},
                        body=chunk,
                    )
                    if st not in (200, 201):
                        raise RuntimeError(
                            f"UploadPart #{part_num} failed (HTTP {st}): {rbody.decode('utf-8', errors='replace')[:400]}"
                        )
                    etag = hdrs.get("etag", "").strip('"')
                    parts_etags.append((part_num, etag))
                    uploaded += len(chunk)
                    if progress_cb:
                        progress_cb(uploaded, total_size)
                    part_num += 1

            # 3. CompleteMultipartUpload
            parts_xml = "".join(
                f"<Part><PartNumber>{num}</PartNumber><ETag>\"{etag}\"</ETag></Part>" for num, etag in parts_etags
            )
            complete_body = f"<CompleteMultipartUpload>{parts_xml}</CompleteMultipartUpload>".encode("utf-8")
            st, hdrs, rbody = self._request_bytes(
                "POST",
                remote_key,
                query_params={"uploadId": upload_id},
                body=complete_body,
                extra_headers={"content-type": "application/xml"},
            )
            if st not in (200, 201):
                raise RuntimeError(
                    f"CompleteMultipartUpload failed (HTTP {st}): {rbody.decode('utf-8', errors='replace')[:400]}"
                )
            final_etag = hdrs.get("etag", "").strip('"')
            if not final_etag and rbody:
                try:
                    croot = ET.fromstring(rbody)
                    for el in croot.iter():
                        if _strip_xml_ns(el.tag) == "ETag" and el.text:
                            final_etag = el.text.strip().strip('"')
                            break
                except Exception:
                    pass
            return {
                "remote_key": remote_key.lstrip("/"),
                "size_bytes": total_size,
                "etag": final_etag,
                "parts": len(parts_etags),
            }
        except Exception:
            # Best-effort abort to prevent orphaned multipart storage charges
            try:
                self._request_bytes("DELETE", remote_key, query_params={"uploadId": upload_id}, retries=0)
            except Exception:
                pass
            raise

    def upload_file(
        self,
        local_path: Path,
        remote_key: str,
        content_type: str = "application/octet-stream",
        progress_cb: Callable[[int, int], None] | None = None,
    ) -> dict[str, Any]:
        total_size = local_path.stat().st_size
        if total_size >= self.multipart_threshold:
            return self._upload_multipart(local_path, remote_key, content_type, progress_cb=progress_cb)
        data = local_path.read_bytes()
        res = self.put_bytes(remote_key, data, content_type=content_type)
        if progress_cb:
            progress_cb(total_size, total_size)
        return res

    def get_bytes(self, remote_key: str) -> bytes:
        status, _, body = self._request_bytes("GET", remote_key)
        if status == 404:
            raise FileNotFoundError(f"Remote object not found: {remote_key}")
        if status != 200:
            raise RuntimeError(
                f"GET '{remote_key}' failed (HTTP {status}): {body.decode('utf-8', errors='replace')[:400]}"
            )
        return body

    def download_file(
        self,
        remote_key: str,
        local_path: Path,
        progress_cb: Callable[[int, int], None] | None = None,
    ) -> dict[str, Any]:
        local_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = local_path.with_suffix(local_path.suffix + ".downloading")
        payload_hash = _sha256_hex(b"")
        connect_host, req_target, _, signed = self._sign_headers("GET", remote_key, None, None, payload_hash)
        conn = self._open_conn(connect_host)
        try:
            conn.request("GET", req_target, headers=signed)
            resp = conn.getresponse()
            if resp.status == 404:
                raise FileNotFoundError(f"Remote object not found: {remote_key}")
            if resp.status != 200:
                err_body = resp.read(512).decode("utf-8", errors="replace")
                raise RuntimeError(f"GET '{remote_key}' failed (HTTP {resp.status}): {err_body}")

            total = int(resp.getheader("content-length") or 0)
            written = 0
            hasher = hashlib.sha256()
            with tmp_path.open("wb") as fout:
                while True:
                    chunk = resp.read(STREAM_CHUNK_SIZE)
                    if not chunk:
                        break
                    fout.write(chunk)
                    hasher.update(chunk)
                    written += len(chunk)
                    if progress_cb and total > 0:
                        progress_cb(written, total)
            os.replace(tmp_path, local_path)
            return {
                "local_path": str(local_path),
                "size_bytes": written,
                "sha256": hasher.hexdigest(),
                "etag": (resp.getheader("etag") or "").strip('"'),
            }
        except Exception:
            tmp_path.unlink(missing_ok=True)
            raise
        finally:
            conn.close()

    def list_objects(self, prefix: str = "") -> list[RemoteObjectInfo]:
        results: list[RemoteObjectInfo] = []
        continuation: str | None = None
        clean_prefix = prefix.lstrip("/")

        while True:
            qp: dict[str, str] = {"list-type": "2", "max-keys": "1000"}
            if clean_prefix:
                qp["prefix"] = clean_prefix
            if continuation:
                qp["continuation-token"] = continuation

            status, _, body = self._request_bytes("GET", "", query_params=qp)
            if status != 200:
                raise RuntimeError(
                    f"ListObjectsV2 failed (HTTP {status}): {body.decode('utf-8', errors='replace')[:400]}"
                )
            root = ET.fromstring(body)
            is_truncated = False
            next_token = ""

            for child in root:
                tag = _strip_xml_ns(child.tag)
                if tag == "Contents":
                    obj_key = ""
                    obj_size = 0
                    obj_etag = ""
                    obj_lm = ""
                    for f in child:
                        ftag = _strip_xml_ns(f.tag)
                        ftxt = (f.text or "").strip()
                        if ftag == "Key":
                            obj_key = ftxt
                        elif ftag == "Size":
                            obj_size = int(ftxt or 0)
                        elif ftag == "ETag":
                            obj_etag = ftxt.strip('"')
                        elif ftag == "LastModified":
                            obj_lm = ftxt
                    if obj_key:
                        results.append(
                            RemoteObjectInfo(
                                key=obj_key,
                                size_bytes=obj_size,
                                etag=obj_etag,
                                last_modified=obj_lm,
                            )
                        )
                elif tag == "IsTruncated":
                    is_truncated = (child.text or "").strip().lower() == "true"
                elif tag == "NextContinuationToken":
                    next_token = (child.text or "").strip()

            if is_truncated and next_token:
                continuation = next_token
            else:
                break

        return results

    def delete_object(self, remote_key: str) -> bool:
        status, _, body = self._request_bytes("DELETE", remote_key)
        if status in (200, 202, 204, 404):
            return True
        raise RuntimeError(
            f"DELETE '{remote_key}' failed (HTTP {status}): {body.decode('utf-8', errors='replace')[:400]}"
        )

    def test_connection(self, prefix: str = "card-intel-db-backups") -> dict[str, Any]:
        started = time.monotonic()
        probe_key = f"{prefix.strip('/')}/_healthcheck/probe_{int(time.time())}.txt".lstrip("/")
        probe_payload = f"artfct-db-ops-probe-{int(time.time())}".encode("utf-8")
        self.put_bytes(probe_key, probe_payload, content_type="text/plain")
        read_back = self.get_bytes(probe_key)
        if read_back != probe_payload:
            raise RuntimeError("Remote storage read-back content mismatch during health check")
        self.delete_object(probe_key)
        latency_ms = int((time.monotonic() - started) * 1000)
        return {
            "ok": True,
            "driver": self.driver,
            "endpoint": self.endpoint,
            "region": self.region,
            "bucket": self.bucket,
            "path_style": self.use_path_style,
            "latency_ms": latency_ms,
        }


def build_remote_backend(policy: BackupPolicyConfig) -> CloudObjectStorageBackend:
    if not policy.remote_configured:
        raise RuntimeError(
            "Off-site remote backup storage is not configured (set BACKUP_REMOTE_DRIVER / ENDPOINT / BUCKET / AK / SK)."
        )
    return CloudObjectStorageBackend(
        driver=policy.remote_driver,
        endpoint=policy.remote_endpoint,
        region=policy.remote_region,
        bucket=policy.remote_bucket,
        access_key_id=policy.remote_access_key_id,
        access_key_secret=policy.remote_access_key_secret,
        path_style=policy.remote_path_style,
    )
