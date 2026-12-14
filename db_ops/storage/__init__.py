"""Zero-dependency pure-Python multi-cloud object storage layer (Aliyun OSS V4 + S3 SigV4)."""
from __future__ import annotations

from .base import (
    BackupPolicyConfig,
    RemoteObjectInfo,
    RemoteStorageBackend,
    load_backup_policy_config,
)
from .s3_sigv4 import CloudObjectStorageBackend, build_remote_backend

__all__ = [
    "BackupPolicyConfig",
    "CloudObjectStorageBackend",
    "RemoteObjectInfo",
    "RemoteStorageBackend",
    "build_remote_backend",
    "load_backup_policy_config",
]
