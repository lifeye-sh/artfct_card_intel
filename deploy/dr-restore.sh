#!/usr/bin/env bash
# ============================================================================
# ARTFCT Card-Intel — Bare-Metal Off-site Disaster Recovery Script (Linux/macOS)
# Zero Web dependency: pulls encrypted DB backup from off-site OSS/S3 bucket,
# verifies SHA-256, decrypts with Recovery Passphrase, restores 6-Schema PG18,
# rolls migrations forward, re-encrypts secrets under target master key, and
# runs 10-gate Pure-DB QA.
# ============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVICE_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
ENV_FILE="${CARD_INTEL_ENV_FILE:-${SCRIPT_DIR}/.env.prod}"

BACKUP_ID=""
MODE="empty_full"
LIST_ONLY="0"
CONFIRM_DB=""

usage() {
  cat <<'EOF'
Usage: ./deploy/dr-restore.sh [options]

Options:
  --list                     List all available off-site recovery points and exit
  --backup-id <id>           Restore specific backup_id (default: newest off-site backup)
  --mode <mode>              empty_full (default) | locked_merge | force_overwrite
  --confirm-target-db <db>   Required target DB name when --mode force_overwrite
  --env-file <path>          Path to .env.prod (default: deploy/.env.prod)
  -h, --help                 Show this help

Required Environment Variables (can be in .env.prod or exported in shell):
  CARD_INTEL_DATABASE_URL (or PG user/pass/db from .env.prod)
  CARD_INTEL_SETTINGS_MASTER_KEY
  CARD_INTEL_BACKUP_REMOTE_DRIVER        (aliyun_oss | s3_compatible)
  CARD_INTEL_BACKUP_REMOTE_ENDPOINT      (e.g. https://oss-cn-hongkong.aliyuncs.com)
  CARD_INTEL_BACKUP_REMOTE_REGION        (e.g. cn-hongkong or auto)
  CARD_INTEL_BACKUP_REMOTE_BUCKET        (private backup bucket name)
  CARD_INTEL_BACKUP_REMOTE_ACCESS_KEY_ID
  CARD_INTEL_BACKUP_REMOTE_ACCESS_KEY_SECRET
  CARD_INTEL_BACKUP_PASSPHRASE           (prompted interactively if unset)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --list) LIST_ONLY="1"; shift ;;
    --backup-id) BACKUP_ID="${2:-}"; shift 2 ;;
    --mode) MODE="${2:-empty_full}"; shift 2 ;;
    --confirm-target-db) CONFIRM_DB="${2:-}"; shift 2 ;;
    --env-file) ENV_FILE="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[ERROR] Unknown argument: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ -f "${ENV_FILE}" ]]; then
  echo "[DR] Loading environment from ${ENV_FILE}"
  set -a
  # shellcheck disable=SC1090
  source "${ENV_FILE}"
  set +a
fi

# Synthesize CARD_INTEL_DATABASE_URL if individual PG vars are set
if [[ -z "${CARD_INTEL_DATABASE_URL:-}" && -n "${CARD_INTEL_PG_PASSWORD:-}" ]]; then
  PG_U="${CARD_INTEL_PG_USER:-artfct_card_intel}"
  PG_D="${CARD_INTEL_PG_DB:-artfct_card_intel}"
  PG_P="${CARD_INTEL_PG_PORT:-5439}"
  export CARD_INTEL_DATABASE_URL="postgresql://${PG_U}:${CARD_INTEL_PG_PASSWORD}@127.0.0.1:${PG_P}/${PG_D}"
fi

# Prompt interactively for missing critical off-site settings when running on a TTY
prompt_if_empty() {
  local var_name="$1"
  local prompt_text="$2"
  local is_secret="${3:-0}"
  if [[ -z "${!var_name:-}" ]]; then
    if [[ ! -t 0 ]]; then
      echo "[ERROR] Missing required env var: ${var_name}" >&2
      exit 1
    fi
    if [[ "${is_secret}" == "1" ]]; then
      read -r -s -p "${prompt_text}: " val
      echo ""
    else
      read -r -p "${prompt_text}: " val
    fi
    export "${var_name}=${val}"
  fi
}

prompt_if_empty CARD_INTEL_BACKUP_REMOTE_DRIVER "Remote driver (aliyun_oss / s3_compatible)" 0
prompt_if_empty CARD_INTEL_BACKUP_REMOTE_ENDPOINT "Remote endpoint URL" 0
prompt_if_empty CARD_INTEL_BACKUP_REMOTE_BUCKET "Private backup bucket name" 0
prompt_if_empty CARD_INTEL_BACKUP_REMOTE_ACCESS_KEY_ID "Remote Access Key ID" 0
prompt_if_empty CARD_INTEL_BACKUP_REMOTE_ACCESS_KEY_SECRET "Remote Access Key Secret" 1

cd "${SERVICE_ROOT}"
PYTHON_BIN="${PYTHON_BIN:-python3}"
command -v "${PYTHON_BIN}" >/dev/null 2>&1 || PYTHON_BIN="python"

if [[ "${LIST_ONLY}" == "1" ]]; then
  echo "[DR] Listing available off-site recovery points..."
  exec "${PYTHON_BIN}" -u -m db_ops.cli dr-list --offline
fi

prompt_if_empty CARD_INTEL_BACKUP_PASSPHRASE "Off-site Recovery Passphrase" 1

ARGS=("dr-restore" "--mode" "${MODE}")
if [[ -n "${BACKUP_ID}" ]]; then
  ARGS+=("--backup-id" "${BACKUP_ID}")
fi
if [[ -n "${CONFIRM_DB}" ]]; then
  ARGS+=("--confirm-target-db" "${CONFIRM_DB}")
fi

echo "[DR] Starting off-site PostgreSQL 18 disaster recovery (mode=${MODE})..."
"${PYTHON_BIN}" -u -m db_ops.cli "${ARGS[@]}"

echo ""
echo "[DR] SUCCESS! Off-site database recovery & 10-gate QA passed."
echo "[DR] Next step: start services via './deploy/deploy.sh up'"
