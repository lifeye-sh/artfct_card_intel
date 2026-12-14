# ARTFCT Card-Intel 独立生产部署指南

本目录提供 `services/card-intel`（`v2.6.0`）的**完全独立生产部署套件**（不依赖 `artfct-app` 主仓库或 App 原型目录），覆盖 **PostgreSQL 18（6 独立 Schema、8 大品牌与 872 款原封卡盒专库）+ 自动幂等迁移（`0001`–`0013`）+ Next.js 16 Standalone Web 管理台与 `/api/v1/*` 接口（`:3100`，内置 Python `db_ops` 虚拟环境与繁简双语切换）+ 独立 Python 采集与纯库灾备 Worker（13 个连接器 + `db_ops` 异步托管）**。

---

## 1. 文件清单

| 文件 | 用途 |
| :--- | :--- |
| `INSTALL_GUIDE.md` | **傻瓜式一键安装与运维说明文档**（打包后自动同步置于安装包根目录 `安装部署说明.md`） |
| `quick-install.ps1` | **Windows 傻瓜式交互安装与运维向导**（自动拉起 Docker Desktop、端口冲突检测、自动生成安全配置、一键安装/启停/状态/备份/升级；打包后在根目录生成双击 `.cmd` 快捷入口） |
| `install.sh` | **Linux / macOS 傻瓜式一键安装与运维脚本**（零 Python/Node 依赖，仅需 Docker，支持交互向导与 `--yes` 静默装；打包后同步置于安装包根目录） |
| `docker-compose.prod.yml` | 生产全容器编排（`card-intel-pg` + `card-intel-migrator` + `card-intel-web` + `card-intel-worker`），含健康检查、数据卷持久化（含 `card_intel_db_ops_data` 与 `card_intel_ocr_images` 持久化卷）与日志轮转 |
| `docker-compose.local-media.override.yml` | 可选本机只读 `media_cache` 挂载覆盖文件（通过 `CARD_INTEL_HOST_MEDIA_DIR` 启用，本机/内网预演零 OSS 流量费） |
| `Dockerfile.web` | Next.js 16 `output: "standalone"` 多阶段生产镜像（非 root UID `1001` 运行、支持 `NEXT_PUBLIC_DEFAULT_ADMIN_LOCALE` 构建参数、内置 `/opt/card-intel-venv` Python `db_ops` 运行时与 `/api/v1/sets?limit=1` 健康检查） |
| `Dockerfile.worker` | Python 3.12 Worker & Migrator 镜像（仅依赖 `psycopg[binary]`、`cryptography` 与 PGDG `postgresql-client-18`，打包 `worker/` 与 `db_ops/`） |
| `.env.prod.example` | 生产环境变量模板（禁止提交 `.env.prod`） |
| `deploy.sh` | **Linux / macOS 专业部署脚本**（`init / up / update / migrate / backup / restore / status / logs / down`，无 Python 环境也可纯 `awk` 运行） |
| `deploy.ps1` | **Windows PowerShell 专业部署脚本**，支持 `-Mode docker`（全容器）与 `-Mode native`（本机 Node + Python + PG18 容器） |
| `dr-restore.sh` / `dr-restore.ps1` | **零 Web 依赖异地裸机冷恢复脚本**（从异地私有 OSS/S3 桶拉取加密灾备包、校验解密、恢复 6 Schema、自动前滚迁移并按新机主密钥重加密配置） |
| `pack-release.ps1` | 傻瓜式安装包打包脚本（自动剔除 `node_modules`、`.next`、本地 `.env*`、`.ocr-log-images`、`.db-ops` 与缓存，自动在根目录注入双击快捷脚本、`install.sh` 与 `安装部署说明.md`，产出带 SHA-256 的纯净 ZIP 安装包） |

---

## 2. Linux 服务器快速上线（推荐 Docker 全容器）

前置条件：Docker Engine 24+ 与 Docker Compose v2（`docker compose version`）。

```bash
cd services/card-intel/deploy
chmod +x deploy.sh

# 1. 初始化生产环境变量（自动生成强随机 PG 密码、管理员密码、Session 密钥与 AES-256-GCM 主密钥，权限 chmod 600）
./deploy.sh init

# 2. 按需查看/修改 deploy/.env.prod（确认端口、登录口令；OSS / AI 视觉 / 采集 API Key 也可上线后在 /settings 与 /ai-ocr 网页加密录入）
# vi .env.prod

# 3. 一键构建、自动执行 0001..0013 幂等迁移、启动 Web (:3100) 与 Worker 并健康验收
./deploy.sh up

# 4. 查看运行状态与日志
./deploy.sh status
./deploy.sh logs card-intel-web
```

上线后访问：
- **管理后台**：`http://<服务器IP>:3100/login`
- **对外卡库与识卡 API 基地址**：`http://<服务器IP>:3100/api/v1`（供 App 配置 `CARD_INTEL_API_BASE_URL`）
- **AI 识卡与提示词维护**：`http://<服务器IP>:3100/ai-ocr`（若 Ollama 运行在宿主机，容器内填写 `http://host.docker.internal:11434`）

---

## 3. Windows 服务器部署（Docker 或本机原生双模式）

```powershell
Set-Location services\card-intel\deploy

# 1. 初始化 deploy\.env.prod（自动生成高强度随机密钥）
.\deploy.ps1 -Action init

# 2A. 方式 A：全容器生产部署（推荐，依赖 Docker Desktop / Docker Engine）
.\deploy.ps1 -Action up -Mode docker

# 2B. 方式 B：Windows 原生进程部署（PG18 走 Docker，Web standalone 与 Python Worker 跑在本机）
.\deploy.ps1 -Action up -Mode native

# 3. 常用运维
.\deploy.ps1 -Action status -Mode docker
.\deploy.ps1 -Action update -Mode docker   # 滚动构建与增量迁移
.\deploy.ps1 -Action backup                # 导出 6 个独立 Schema 压缩备份 (.dump + .sha256)
.\deploy.ps1 -Action down -Mode docker     # 停止容器（保留 PG18 与媒体缓存数据卷）
```

---

## 4. 异机分发与导入全量卡库数据

1. **在开发机打包纯净发布包**（零本地密钥泄漏）：
   ```powershell
   .\services\card-intel\deploy\pack-release.ps1
   # 产出 services\card-intel\deploy\dist\artfct-card-intel-<timestamp>.zip 与 .sha256
   ```
2. **拷贝到目标服务器解压并上线**：
   ```bash
   unzip artfct-card-intel-*.zip && cd artfct-card-intel/deploy
   chmod +x deploy.sh && ./deploy.sh init && ./deploy.sh up
   ```
3. **如为全新空库，导入初始卡库数据**（二选一）：
   - 通过浏览器登录管理后台 `/pipelines`（或 `/migrations`）上传 SQLite 交付包执行两阶段差异迁入；
   - 或通过 `./deploy.sh restore <backup.dump>` 直接恢复已有生产备份（恢复前会自动校验 `.sha256`）。

---

## 5. 生产安全与运维清单

1. **禁止使用默认口令**：`deploy.sh` / `deploy.ps1` 在 `up` 阶段会自动拦截仍含 `REPLACE_WITH_*` 占位符的配置。
2. **保护 `CARD_INTEL_SETTINGS_MASTER_KEY`**：`/settings` 与 `/ai-ocr` 中的所有 API Key 与 OSS AK/SK 均使用该主密钥做 AES-256-GCM 加密，请妥善备份 `.env.prod`，切勿随意更换主密钥导致已有加密配置无法解密。
3. **数据库端口收敛**：`docker-compose.prod.yml` 默认将 PostgreSQL 18 绑定到 `127.0.0.1:5439`，禁止直接暴露至公网；外部仅通过 Nginx / Caddy 反代 `:3100`（并开启 HTTPS 与内网 IP 白名单保护 `/login`、`/settings`、`/ai-ocr`、`/api/admin/*`）。
4. **每日定时备份与异地冷备**：独立 Worker 默认在每日 `03:00`（`Asia/Hong_Kong`）自动执行 6-Schema 全量备份与固定天数清理（本地默认 7 天 / 异地默认 30 天），可在 Web `/migrations` →「备份策略与还原」配置异地私有 OSS/S3 桶与灾备加密口令（**请务必将灾备恢复口令另行离线保存至密码管理器**）。当原服务器彻底损毁时，在新机运行 `./dr-restore.sh --mode empty_full`（或 Windows `.\dr-restore.ps1 -Mode empty_full`）即可 5~15 分钟内完成异地建库与全量恢复。
