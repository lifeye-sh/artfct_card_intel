#!/usr/bin/env bash
# =============================================================================
# ARTFCT Card-Intel Standalone Deployment Script (Linux / macOS)
# Usage:
#   ./deploy.sh init                  Generate .env.prod with strong random secrets
#   ./deploy.sh up [--no-build]       Preflight, migrate PG18, start Web + Worker
#   ./deploy.sh update                Rebuild images, run migrations, rolling restart
#   ./deploy.sh migrate               Run idempotent PG18 schema migrations (0001..NNNN)
#   ./deploy.sh backup [out_dir]      Dump 6 isolated schemas (.dump + .sha256)
#   ./deploy.sh restore <dump_file>   Restore a .dump backup (interactive confirmation)
#   ./deploy.sh status                Show container health & endpoint checks
#   ./deploy.sh logs [service]        Tail logs (default: all services)
#   ./deploy.sh down                  Stop containers (volumes preserved)
# =============================================================================
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="${DEPLOY_DIR}/docker-compose.prod.yml"
ENV_FILE="${DEPLOY_DIR}/.env.prod"
ENV_EXAMPLE="${DEPLOY_DIR}/.env.prod.example"
BACKUP_DIR_DEFAULT="${DEPLOY_DIR}/.backups"

log()  { printf '[card-intel-deploy] %s\n' "$*"; }
warn() { printf '[card-intel-deploy][WARN] %s\n' "$*" >&2; }
die()  { printf '[card-intel-deploy][ERROR] %s\n' "$*" >&2; exit 1; }

rand_hex() {
  local bytes="${1:-32}"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "${bytes}"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c "import secrets; print(secrets.token_hex(${bytes}))"
  else
    head -c "${bytes}" /dev/urandom | od -An -tx1 | tr -d ' \n'
  fi
}

require_docker() {
  command -v docker >/dev/null 2>&1 || die "docker CLI not found in PATH."
  docker compose version >/dev/null 2>&1 || die "docker compose v2 plugin not available."
  docker info >/dev/null 2>&1 || die "Docker daemon is not running or inaccessible."
}

load_env_safe() {
  [[ -f "${ENV_FILE}" ]] || die "Missing ${ENV_FILE}. Run './deploy.sh init' first."
  if grep -Eq 'REPLACE_WITH_' "${ENV_FILE}"; then
    die "${ENV_FILE} still contains placeholder values (REPLACE_WITH_*). Please update it before deploying."
  fi
  set -a
  # shellcheck disable=SC1090
  source "${ENV_FILE}"
  set +a
}

compose() {
  docker compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" "$@"
}

wait_web_ready() {
  local port="${CARD_INTEL_WEB_PORT:-3100}"
  local url="http://127.0.0.1:${port}/api/v1/sets?limit=1"
  local attempts=45
  log "Waiting for Card-Intel Web health endpoint (${url})..."
  for ((i = 1; i <= attempts; i++)); do
    if command -v curl >/dev/null 2>&1; then
      if curl -fsS --max-time 3 "${url}" >/dev/null 2>&1; then
        log "Card-Intel Web is healthy on port ${port}."
        return 0
      fi
    elif command -v wget >/dev/null 2>&1; then
      if wget -q -T 3 -O /dev/null "${url}" >/dev/null 2>&1; then
        log "Card-Intel Web is healthy on port ${port}."
        return 0
      fi
    else
      sleep 2
      return 0
    fi
    sleep 2
  done
  die "Card-Intel Web did not become ready within $((attempts * 2))s. Run './deploy.sh logs card-intel-web'."
}

cmd_init() {
  if [[ -f "${ENV_FILE}" ]]; then
    warn "${ENV_FILE} already exists. Refusing to overwrite (remove it manually to re-init)."
    return 0
  fi
  [[ -f "${ENV_EXAMPLE}" ]] || die "Missing template ${ENV_EXAMPLE}."

  local pg_pass admin_pass sess_secret master_key
  pg_pass="$(rand_hex 20)"
  admin_pass="$(rand_hex 12)"
  sess_secret="$(rand_hex 32)"
  master_key="$(rand_hex 32)"

  cp "${ENV_EXAMPLE}" "${ENV_FILE}"
  if command -v python3 >/dev/null 2>&1; then
    python3 - "${ENV_FILE}" "${pg_pass}" "${admin_pass}" "${sess_secret}" "${master_key}" <<'PY'
import pathlib, sys
p = pathlib.Path(sys.argv[1])
pg_pass, admin_pass, sess_secret, master_key = sys.argv[2:6]
txt = p.read_text(encoding="utf-8")
txt = txt.replace("REPLACE_WITH_STRONG_PG_PASSWORD", pg_pass)
txt = txt.replace("REPLACE_WITH_STRONG_ADMIN_PASSWORD", admin_pass)
txt = txt.replace("REPLACE_WITH_64_HEX_RANDOM_SESSION_SECRET", sess_secret)
txt = txt.replace("REPLACE_WITH_64_HEX_RANDOM_MASTER_KEY", master_key)
p.write_text(txt, encoding="utf-8")
PY
  else
    local tmp_env="${ENV_FILE}.tmp.$$"
    awk \
      -v pg="${pg_pass}" \
      -v adm="${admin_pass}" \
      -v sess="${sess_secret}" \
      -v mk="${master_key}" \
      '{
        gsub(/REPLACE_WITH_STRONG_PG_PASSWORD/, pg);
        gsub(/REPLACE_WITH_STRONG_ADMIN_PASSWORD/, adm);
        gsub(/REPLACE_WITH_64_HEX_RANDOM_SESSION_SECRET/, sess);
        gsub(/REPLACE_WITH_64_HEX_RANDOM_MASTER_KEY/, mk);
        print;
      }' "${ENV_EXAMPLE}" > "${tmp_env}"
    mv "${tmp_env}" "${ENV_FILE}"
  fi

  chmod 600 "${ENV_FILE}"
  log "Generated ${ENV_FILE} with cryptographically strong random credentials (chmod 600)."
  log "Next: review ${ENV_FILE} (optional OSS/AI keys can also be configured later in /settings & /ai-ocr), then run './deploy.sh up'."
}

sync_pg_password() {
  local pg_container="${COMPOSE_PROJECT_NAME:-artfct-card-intel-prod}-pg18"
  log "Ensuring PostgreSQL 18 (${pg_container}) is ready and credentials are in sync..."
  compose up -d card-intel-pg
  local ready=0
  for ((i = 1; i <= 30; i++)); do
    if docker exec "${pg_container}" sh -c 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >/dev/null 2>&1; then
      ready=1
      break
    fi
    sleep 2
  done
  if [[ "${ready}" != "1" ]]; then
    die "PostgreSQL container ${pg_container} did not become ready within 60s."
  fi
  printf "SELECT format('ALTER USER %%I WITH PASSWORD %%L', :'u', :'p') \\gexec\n" \
    | docker exec -i "${pg_container}" sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v u="$POSTGRES_USER" -v p="$POSTGRES_PASSWORD" -q' >/dev/null 2>&1 \
    || warn "Could not reconcile PostgreSQL password inside ${pg_container} (continuing)."
}

cmd_up() {
  local build_flag="--build"
  if [[ "${1:-}" == "--no-build" ]]; then
    build_flag=""
  fi
  require_docker
  load_env_safe

  log "Starting PostgreSQL 18 + Migrations + Web + Worker..."
  sync_pg_password
  if [[ -n "${build_flag}" ]]; then
    compose up -d --build --remove-orphans
  else
    compose up -d --remove-orphans
  fi
  wait_web_ready
  compose ps
  log "Deployment complete:"
  log "  Admin Console: http://127.0.0.1:${CARD_INTEL_WEB_PORT:-3100}/login"
  log "  API Base URL : http://127.0.0.1:${CARD_INTEL_WEB_PORT:-3100}/api/v1"
}

cmd_update() {
  require_docker
  load_env_safe
  log "Rebuilding images and applying any pending migrations..."
  compose build card-intel-web card-intel-worker
  compose run --rm card-intel-migrator
  compose up -d --no-deps --force-recreate card-intel-web card-intel-worker
  wait_web_ready
  compose ps
}

cmd_migrate() {
  require_docker
  load_env_safe
  log "Running idempotent PostgreSQL 18 migrations..."
  compose up -d card-intel-pg
  compose run --rm card-intel-migrator
}

cmd_backup() {
  require_docker
  load_env_safe
  local out_dir="${1:-${BACKUP_DIR_DEFAULT}}"
  mkdir -p "${out_dir}"
  local ts dump_file
  ts="$(date +%Y%m%d_%H%M%S)"
  dump_file="${out_dir}/card-intel-${ts}.dump"

  local pg_container="${COMPOSE_PROJECT_NAME:-artfct-card-intel-prod}-pg18"
  log "Dumping 6 isolated schemas from ${pg_container} to ${dump_file}..."
  docker exec "${pg_container}" pg_dump \
    -U "${CARD_INTEL_PG_USER:-artfct_card_intel}" \
    -d "${CARD_INTEL_PG_DB:-artfct_card_intel}" \
    --format=custom --compress=6 \
    -n catalog -n price_engine -n grading_intel -n ocr_ops -n telemetry -n admin_ops \
    > "${dump_file}"

  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "${dump_file}" > "${dump_file}.sha256"
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "${dump_file}" > "${dump_file}.sha256"
  fi
  log "Backup saved: ${dump_file} ($(du -h "${dump_file}" | cut -f1))"
}

cmd_restore() {
  local dump_file="${1:-}"
  [[ -n "${dump_file}" && -f "${dump_file}" ]] || die "Usage: ./deploy.sh restore <path/to/backup.dump>"
  require_docker
  load_env_safe

  if [[ -f "${dump_file}.sha256" ]] && command -v sha256sum >/dev/null 2>&1; then
    log "Verifying backup SHA-256 checksum..."
    sha256sum -c "${dump_file}.sha256"
  fi

  warn "This will overwrite the 6 Card-Intel schemas in ${CARD_INTEL_PG_DB:-artfct_card_intel}!"
  read -r -p "Type RESTORE to confirm: " confirm
  [[ "${confirm}" == "RESTORE" ]] || die "Restore cancelled."

  log "Stopping Web & Worker before restore..."
  compose stop card-intel-web card-intel-worker
  local pg_container="${COMPOSE_PROJECT_NAME:-artfct-card-intel-prod}-pg18"
  log "Restoring ${dump_file} into ${pg_container}..."
  docker exec -i "${pg_container}" pg_restore \
    -U "${CARD_INTEL_PG_USER:-artfct_card_intel}" \
    -d "${CARD_INTEL_PG_DB:-artfct_card_intel}" \
    --clean --if-exists --no-owner --no-privileges \
    < "${dump_file}"

  log "Restarting Web & Worker..."
  compose up -d card-intel-web card-intel-worker
  wait_web_ready
  log "Restore completed successfully."
}

cmd_status() {
  require_docker
  load_env_safe
  compose ps
  local port="${CARD_INTEL_WEB_PORT:-3100}"
  if command -v curl >/dev/null 2>&1; then
    local code
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "http://127.0.0.1:${port}/api/v1/sets?limit=1" || echo '000')"
    log "HTTP /api/v1/sets?limit=1 -> ${code}"
  fi
}

cmd_logs() {
  require_docker
  load_env_safe
  if [[ -n "${1:-}" ]]; then
    compose logs -f --tail=150 "$1"
  else
    compose logs -f --tail=100
  fi
}

cmd_down() {
  require_docker
  load_env_safe
  compose down
  log "Containers stopped (PostgreSQL & media cache volumes preserved)."
}

ACTION="${1:-help}"
shift || true

case "${ACTION}" in
  init)    cmd_init "$@" ;;
  up)      cmd_up "$@" ;;
  update)  cmd_update "$@" ;;
  migrate) cmd_migrate "$@" ;;
  backup)  cmd_backup "$@" ;;
  restore) cmd_restore "$@" ;;
  status)  cmd_status "$@" ;;
  logs)    cmd_logs "$@" ;;
  down)    cmd_down "$@" ;;
  *)
    cat <<'EOF'
ARTFCT Card-Intel Standalone Deployment Script
Usage: ./deploy.sh <action> [args]

Actions:
  init                  Generate deploy/.env.prod with strong random secrets
  up [--no-build]       Preflight, run PG18 migrations, start Web (:3100) + Worker
  update                Rebuild images, run pending migrations, rolling restart
  migrate               Run idempotent PG18 migrations (0001..NNNN)
  backup [out_dir]      Create compressed pg_dump backup of 6 isolated schemas
  restore <dump_file>   Verify & restore a .dump backup into PG18
  status                Show container status & Web health probe
  logs [service]        Tail container logs (card-intel-web / card-intel-worker / card-intel-pg)
  down                  Stop containers while preserving data volumes
EOF
    ;;
esac
