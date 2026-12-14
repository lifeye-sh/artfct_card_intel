#!/usr/bin/env bash
# =============================================================================
# ARTFCT Card-Intel 傻瓜式一键安装与运维向导 (Linux / macOS)
# 仅依赖 Docker + Docker Compose v2，零 Python / Node 宿主机依赖！
#
# 用法：
#   bash install.sh              交互式一键安装（一路回车即用推荐默认值）
#   bash install.sh --yes        静默全默认一键安装
#   bash install.sh start        快速启动服务（不重新构建）
#   bash install.sh stop         停止服务（完整保留数据库与图片卷）
#   bash install.sh status       查看容器状态与健康检查
#   bash install.sh backup       一键压缩备份 6 个核心 Schema
#   bash install.sh upgrade      滚动重建镜像并执行增量迁移
#   bash install.sh logs [svc]   实时查看日志
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ -f "${SCRIPT_DIR}/docker-compose.prod.yml" ]]; then
  DEPLOY_DIR="${SCRIPT_DIR}"
elif [[ -f "${SCRIPT_DIR}/deploy/docker-compose.prod.yml" ]]; then
  DEPLOY_DIR="${SCRIPT_DIR}/deploy"
else
  printf '[ERROR] 未找到 deploy/docker-compose.prod.yml，请在安装包根目录或 deploy 目录内执行。\n' >&2
  exit 1
fi

DEPLOY_SH="${DEPLOY_DIR}/deploy.sh"
ENV_FILE="${DEPLOY_DIR}/.env.prod"
ENV_EXAMPLE="${DEPLOY_DIR}/.env.prod.example"

chmod +x "${DEPLOY_SH}" 2>/dev/null || true
chmod +x "${DEPLOY_DIR}/dr-restore.sh" 2>/dev/null || true

banner() {
  cat <<'EOF'

=================================================================
   ARTFCT Card-Intel 卡库中台 · 傻瓜式一键安装与运维向导
   PostgreSQL 18 + 自动迁移 + Web管理台(:3100) + Python Worker
=================================================================

EOF
}

step() { printf '\n[%s] %s\n' "$1" "$2"; }
ok()   { printf '  [OK] %s\n' "$*"; }
info() { printf '  [INFO] %s\n' "$*"; }
warn() { printf '  [WARN] %s\n' "$*" >&2; }
die()  { printf '\n  [ERROR] %s\n\n' "$*" >&2; exit 1; }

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

port_in_use() {
  local p="$1"
  if command -v ss >/dev/null 2>&1; then
    ss -tln 2>/dev/null | grep -Eq "[:.]${p}[[:space:]]" && return 0 || return 1
  elif command -v lsof >/dev/null 2>&1; then
    lsof -iTCP:"${p}" -sTCP:LISTEN >/dev/null 2>&1 && return 0 || return 1
  elif command -v netstat >/dev/null 2>&1; then
    netstat -tln 2>/dev/null | grep -Eq "[:.]${p}[[:space:]]" && return 0 || return 1
  fi
  return 1
}

ensure_docker() {
  step "1/4" "检查 Docker 运行环境..."
  if ! command -v docker >/dev/null 2>&1; then
    cat >&2 <<'EOF'

  [错误] 当前服务器尚未安装 Docker！
  - Ubuntu / Debian / CentOS / Rocky 一键官方安装命令：
      curl -fsSL https://get.docker.com | sh && sudo systemctl enable --now docker
  - macOS：请安装 Docker Desktop (https://www.docker.com/products/docker-desktop/)
  安装完成后重新运行：bash install.sh
EOF
    exit 1
  fi

  if ! docker compose version >/dev/null 2>&1; then
    die "未检测到 Docker Compose v2 插件（docker compose version 失败），请升级 Docker 或安装 docker-compose-plugin。"
  fi

  if ! docker info >/dev/null 2>&1; then
    die "Docker 服务未启动或当前用户无权限。请先执行 'sudo systemctl start docker' 或使用 sudo 运行本脚本。"
  fi

  local ver
  ver="$(docker info --format '{{.ServerVersion}}' 2>/dev/null || echo 'unknown')"
  ok "Docker 引擎已就绪（版本 ${ver}）"
}

read_env_key() {
  local key="$1"
  local default_val="$2"
  if [[ -f "${ENV_FILE}" ]]; then
    local val
    val="$(grep -E "^${key}=" "${ENV_FILE}" | head -n 1 | cut -d'=' -f2- | tr -d '\r' || true)"
    if [[ -n "${val}" ]]; then
      printf '%s' "${val}"
      return 0
    fi
  fi
  printf '%s' "${default_val}"
}

detect_lan_ip() {
  if command -v hostname >/dev/null 2>&1; then
    local ip
    ip="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
    if [[ -n "${ip}" ]]; then
      printf '%s' "${ip}"
      return 0
    fi
  fi
  if command -v ipconfig >/dev/null 2>&1; then
    local mac_ip
    mac_ip="$(ipconfig getifaddr en0 2>/dev/null || true)"
    if [[ -n "${mac_ip}" ]]; then
      printf '%s' "${mac_ip}"
      return 0
    fi
  fi
  printf '127.0.0.1'
}

resolve_unique_project_name() {
  local base="$1"
  local candidate="${base}"
  local i=1
  while [[ ${i} -le 20 ]]; do
    local pg_name="${candidate}-pg18"
    local pg_vol="${candidate}_card_intel_pg18_data"
    local existing_id existing_vol
    existing_id="$(docker ps -a --filter "name=^/${pg_name}$" --format '{{.ID}}' 2>/dev/null | head -n 1 || true)"
    existing_vol="$(docker volume ls --filter "name=^${pg_vol}$" --format '{{.Name}}' 2>/dev/null | head -n 1 || true)"
    if [[ -z "${existing_id}" && -z "${existing_vol}" ]]; then
      printf '%s' "${candidate}"
      return 0
    fi
    i=$((i + 1))
    candidate="${base}-${i}"
  done
  printf '%s' "${candidate}"
}

guided_config() {
  local auto_yes="${1:-0}"
  step "2/4" "配置安装参数与安全密钥..."

  if [[ -f "${ENV_FILE}" ]] && ! grep -Eq 'REPLACE_WITH_' "${ENV_FILE}"; then
    ok "检测到已有配置文件 ${ENV_FILE}（默认保留现有密码与 AES 主密钥）。"
    if [[ "${auto_yes}" == "1" ]]; then
      return 0
    fi
    read -r -p "  是否直接沿用现有配置启动/更新服务？[Y/n] (回车沿用): " keep
    if [[ ! "${keep:-Y}" =~ ^[Nn]$ ]]; then
      return 0
    fi
    local bak="${ENV_FILE}.bak.$(date +%Y%m%d_%H%M%S)"
    cp "${ENV_FILE}" "${bak}"
    warn "已将旧配置备份至 ${bak}，即将重新生成新配置..."
  fi

  [[ -f "${ENV_EXAMPLE}" ]] || die "缺少模板文件 ${ENV_EXAMPLE}"

  local default_web="3100"
  local default_pg="5439"
  if port_in_use "${default_web}"; then
    warn "默认 Web 端口 3100 已被占用，自动建议改为 3101。"
    default_web="3101"
  fi
  if port_in_use "${default_pg}"; then
    warn "默认数据库本地端口 5439 已被占用，自动建议改为 5440。"
    default_pg="5440"
  fi

  local web_port="${default_web}"
  local pg_port="${default_pg}"
  local admin_user="admin"
  local custom_admin_pass=""
  local use_china_mirror="${USE_CHINA_MIRROR:-1}"

  if [[ "${auto_yes}" != "1" ]]; then
    printf '\n  提示：以下配置均可直接按【回车键】使用推荐默认值。\n'
    read -r -p "  1) Web 管理台访问端口 [默认 ${default_web}]: " in_web
    if [[ -n "${in_web:-}" && "${in_web}" =~ ^[0-9]+$ && "${in_web}" -ge 1024 && "${in_web}" -le 65535 ]]; then
      web_port="${in_web}"
    fi

    read -r -p "  2) PostgreSQL 本地映射端口（仅 127.0.0.1）[默认 ${default_pg}]: " in_pg
    if [[ -n "${in_pg:-}" && "${in_pg}" =~ ^[0-9]+$ && "${in_pg}" -ge 1024 && "${in_pg}" -le 65535 ]]; then
      pg_port="${in_pg}"
    fi

    read -r -p "  3) 管理后台登录账号 [默认 admin]: " in_user
    if [[ -n "${in_user:-}" ]]; then
      admin_user="${in_user}"
    fi

    read -r -s -p "  4) 管理后台登录密码（输入不回显；直接回车自动生成强随机密码）: " in_pass
    printf '\n'
    custom_admin_pass="${in_pass:-}"

    read -r -p "  5) 是否启用国内镜像源加速构建（中国大陆网络强烈推荐直接回车）[Y/n]: " in_mirror
    if [[ "${in_mirror:-Y}" =~ ^[Nn]$ ]]; then
      use_china_mirror="0"
    else
      use_china_mirror="1"
    fi
  fi

  local docker_prefix="" npm_reg="" pip_idx="" apt_mir="" pgdg_repo=""
  if [[ "${use_china_mirror}" == "1" ]]; then
    docker_prefix="docker.m.daocloud.io/library/"
    npm_reg="https://registry.npmmirror.com"
    pip_idx="https://pypi.tuna.tsinghua.edu.cn/simple"
    apt_mir="mirrors.aliyun.com"
    pgdg_repo="https://mirrors.aliyun.com/postgresql/repos/apt"
    ok "已启用国内镜像加速（Docker: docker.m.daocloud.io / npmmirror / 清华 PyPI / 阿里云 apt & PGDG）。"
  fi

  local project_name
  project_name="$(resolve_unique_project_name "artfct-card-intel-prod")"
  if [[ "${project_name}" != "artfct-card-intel-prod" ]]; then
    warn "检测到本机已有其他目录运行的 artfct-card-intel-prod 容器，自动分配独立实例名：${project_name}"
  fi

  local pg_pass admin_pass sess_secret master_key
  pg_pass="$(rand_hex 20)"
  admin_pass="${custom_admin_pass:-$(rand_hex 12)}"
  sess_secret="$(rand_hex 32)"
  master_key="$(rand_hex 32)"

  local tmp_env="${ENV_FILE}.tmp.$$"
  awk \
    -v pn="${project_name}" \
    -v pg="${pg_pass}" \
    -v adm="${admin_pass}" \
    -v sess="${sess_secret}" \
    -v mk="${master_key}" \
    -v wp="${web_port}" \
    -v pp="${pg_port}" \
    -v au="${admin_user}" \
    -v dp="${docker_prefix}" \
    -v nr="${npm_reg}" \
    -v pi="${pip_idx}" \
    -v am="${apt_mir}" \
    -v pr="${pgdg_repo}" \
    '{
      gsub(/REPLACE_WITH_STRONG_PG_PASSWORD/, pg);
      gsub(/REPLACE_WITH_STRONG_ADMIN_PASSWORD/, adm);
      gsub(/REPLACE_WITH_64_HEX_RANDOM_SESSION_SECRET/, sess);
      gsub(/REPLACE_WITH_64_HEX_RANDOM_MASTER_KEY/, mk);
      if ($0 ~ /^COMPOSE_PROJECT_NAME=/) { print "COMPOSE_PROJECT_NAME=" pn; next; }
      if ($0 ~ /^CARD_INTEL_WEB_PORT=/) { print "CARD_INTEL_WEB_PORT=" wp; next; }
      if ($0 ~ /^CARD_INTEL_PG_PORT=/)  { print "CARD_INTEL_PG_PORT=" pp; next; }
      if ($0 ~ /^CARD_INTEL_ADMIN_USER=/) { print "CARD_INTEL_ADMIN_USER=" au; next; }
      if ($0 ~ /^DOCKER_IMAGE_PREFIX=/) { print "DOCKER_IMAGE_PREFIX=" dp; next; }
      if ($0 ~ /^NPM_REGISTRY=/) { print "NPM_REGISTRY=" nr; next; }
      if ($0 ~ /^PIP_INDEX_URL=/) { print "PIP_INDEX_URL=" pi; next; }
      if ($0 ~ /^APT_MIRROR=/) { print "APT_MIRROR=" am; next; }
      if ($0 ~ /^PGDG_APT_REPO=/) { print "PGDG_APT_REPO=" pr; next; }
      if ($0 ~ /^CARD_INTEL_DATABASE_URL=/) {
        print "CARD_INTEL_DATABASE_URL=postgresql://artfct_card_intel:" pg "@127.0.0.1:" pp "/artfct_card_intel";
        next;
      }
      print;
    }' "${ENV_EXAMPLE}" > "${tmp_env}"

  mv "${tmp_env}" "${ENV_FILE}"
  chmod 600 "${ENV_FILE}"
  ok "已生成高强度生产配置：${ENV_FILE}（权限 600）"
  if [[ -z "${custom_admin_pass}" ]]; then
    info "随机管理员密码已安全写入 ${ENV_FILE}（执行 grep CARD_INTEL_ADMIN_PASSWORD deploy/.env.prod 查看）。"
  else
    info "已保存您设置的自定义管理员密码至 ${ENV_FILE}。"
  fi
}

ACTION="install"
AUTO_YES=0
USE_CHINA_MIRROR=1
for arg in "$@"; do
  case "${arg}" in
    --yes|-y) AUTO_YES=1 ;;
    --official) USE_CHINA_MIRROR=0 ;;
    install|start|stop|status|backup|upgrade|logs|help) ACTION="${arg}" ;;
  esac
done

banner

case "${ACTION}" in
  install)
    ensure_docker
    guided_config "${AUTO_YES}"
    step "3/4" "构建并启动全套容器（首次构建约需 2~5 分钟，请耐心等待）..."
    "${DEPLOY_SH}" up

    web_port="$(read_env_key CARD_INTEL_WEB_PORT 3100)"
    admin_user="$(read_env_key CARD_INTEL_ADMIN_USER admin)"
    lan_ip="$(detect_lan_ip)"

    step "4/4" "安装完成！服务健康检查已通过"
    cat <<EOF

=================================================================
  ARTFCT Card-Intel 卡库中台已成功上线！
=================================================================
  本机管理后台 : http://127.0.0.1:${web_port}/login
  局域网访问   : http://${lan_ip}:${web_port}/login
  图文帮助中心 : http://${lan_ip}:${web_port}/help
  对外 API 地址: http://${lan_ip}:${web_port}/api/v1
  登录账号     : ${admin_user}
  查看初始密码 : grep CARD_INTEL_ADMIN_PASSWORD deploy/.env.prod

  【首次上线推荐动作】
   1. 登录后台后，前往「导入导出与灾备 (/migrations)」导入初始卡库备份包或执行异地恢复；
   2. 前往「API/OSS 配置 (/settings)」与「AI 识卡配置 (/ai-ocr)」加密填入 OSS 与视觉模型密钥；
   3. 日常运维命令：bash install.sh status | backup | upgrade | stop | start
=================================================================

EOF
    ;;
  start)
    ensure_docker
    "${DEPLOY_SH}" up --no-build
    ;;
  stop)
    ensure_docker
    "${DEPLOY_SH}" down
    ;;
  status)
    ensure_docker
    "${DEPLOY_SH}" status
    ;;
  backup)
    ensure_docker
    "${DEPLOY_SH}" backup
    ;;
  upgrade)
    ensure_docker
    "${DEPLOY_SH}" update
    ;;
  logs)
    ensure_docker
    shift || true
    "${DEPLOY_SH}" logs "$@"
    ;;
  *)
    cat <<'EOF'
用法：bash install.sh [命令]

  (无参数)    交互式傻瓜一键安装（推荐）
  --yes       全默认静默一键安装
  start       快速启动容器（不重新构建）
  stop        停止容器（完整保留数据库与图片数据卷）
  status      查看容器运行状态与接口健康探测
  backup      一键压缩备份 6 个核心 Schema (.dump + .sha256)
  upgrade     滚动重建镜像并应用最新数据库迁移
  logs [svc]  实时查看容器日志
EOF
    ;;
esac
