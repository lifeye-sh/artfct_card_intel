# ARTFCT Card-Intel 卡库中台 · 傻瓜式一键安装与运维说明

> 本安装包为 **ARTFCT Card-Intel 卡库中台（`v2.6.0`）** 的完全独立发布包，内置 **PostgreSQL 18（6 个独立 Schema、8 大品牌与 872 款原封卡盒专库）+ 自动幂等数据库迁移（`0001`–`0013`）+ Next.js 16 管理台（支持繁简双语一键切换与 4 MiB 分片大包上传）与对外 `/api/v1/*` API（`:3100`）+ 独立 Python 采集与纯库灾备 Worker**。  
> 无需在目标机器手动安装 Node.js、pnpm、Python 或 PostgreSQL —— **只需装好 Docker，双击或敲一条命令即可全自动上线**。

---

## 1. 解压后目录结构一览

解压 `artfct-card-intel-installer-*.zip` 后，打开 `artfct-card-intel` 文件夹，根目录即包含全部傻瓜式一键脚本：

| 文件 / 目录 | 适用系统 | 作用说明 |
| :--- | :--- | :--- |
| **`安装部署说明.md`** | 全平台 | 本操作手册（建议安装前先浏览 1 分钟） |
| **`双击一键安装.cmd`** | Windows | **首次安装直接双击**：自动检测 Docker、引导配置端口与密码、建库、启动并自动打开浏览器 |
| **`一键启动.cmd`** | Windows | 停机后快速重启全部服务（不重新构建镜像，约 10 秒就绪） |
| **`一键停止.cmd`** | Windows | 安全停止所有容器（**完整保留数据库、卡图与备份数据，不会丢数据**） |
| **`查看运行状态.cmd`** | Windows | 检查 4 个容器运行状态与接口健康度 |
| **`一键备份数据库.cmd`** | Windows | 一键导出 6 大 Schema 压缩备份文件（`.dump` + `.sha256`）到 `deploy/.backups/` |
| **`install.sh`** | Linux / macOS | **Linux / macOS 一键安装与运维入口**（支持交互安装、`--yes` 静默安装及日常运维） |
| `deploy/` | 全平台 | Docker Compose 生产编排、Dockerfile、专业运维脚本与异地裸机冷恢复脚本 (`dr-restore.*`) |
| `docs/USER_MANUAL.md` | 全平台 | 完整图文版系统操作手册（系统上线后也可在网页 `/help` 直接在线阅读） |

---

## 2. 安装前准备（仅需 1 项软件）

### 推荐配置
- **CPU / 内存**：2 核 4 GB 起步（推荐 4 核 8 GB，构建和 AI 识卡响应更快）
- **磁盘空间**：至少预留 **20 GB** 可用空间（用于 Docker 镜像、PG18 卡库数据及缓存）
- **网络**：首次安装需联网拉取官方基础镜像与构建依赖（约 2~5 分钟）；上线后常规使用可在内网运行

### 只需安装 Docker（含 Docker Compose v2）
- **Windows 10 / 11 / Server**：下载安装 [Docker Desktop](https://www.docker.com/products/docker-desktop/)（全程点「下一步」即可，装完打开等待左下角变绿）。
- **Linux（Ubuntu / Debian / CentOS / Rocky）**：在终端执行官方 1 行安装命令：
  ```bash
  curl -fsSL https://get.docker.com | sh
  sudo systemctl enable --now docker
  ```
- **macOS**：安装 [Docker Desktop for Mac](https://www.docker.com/products/docker-desktop/) 并启动。

---

## 3. Windows 傻瓜式安装（3 步上线）

1. **解压安装包**：右键 `artfct-card-intel-installer-*.zip` → **全部解压缩** 到不含中文空格的稳定目录（例如 `D:\artfct-card-intel`）。
2. **双击运行**：进入解压后的 `artfct-card-intel` 目录，直接双击 **`双击一键安装.cmd`**。
   - 若系统弹出 SmartScreen 提示，点击 **「更多信息 → 仍要运行」**。
   - 若 Docker Desktop 尚未打开，脚本会自动帮你启动并等待它就绪。
   - 接着会依次询问 5 个简单问题（**全部可直接按回车使用默认值**）：
     1. Web 访问端口（默认 `3100`，若已被占用会自动提醒并建议改 `3101`）
     2. 数据库本地端口（默认 `5439`，仅限本机 `127.0.0.1` 访问，不暴露公网）
     3. 管理员账号（默认 `admin`）
     4. 管理员密码（输入时不显示字符；**直接回车将自动生成高强度随机密码**并安全保存到 `deploy\.env.prod`）
     5. 是否启用国内镜像源加速（默认 `Y`，自动配置 `docker.m.daocloud.io/library/` + `npmmirror` + 清华 PyPI + 阿里云 apt/PGDG，彻底解决中国大陆网络直连 `auth.docker.io` 超时问题；海外服务器可输入 `n` 直连官方源）
3. **等待自动完成**：首次会自动构建镜像、初始化 PostgreSQL 18、按序执行 `0001`–`0013` 数据库迁移并做健康探测（约 2~5 分钟）。全部通过后**自动弹出浏览器打开登录页**！

> **无交互全默认安装（可选）**：如需自动化脚本静默安装，可在 PowerShell 中运行：  
> `powershell -ExecutionPolicy Bypass -File .\deploy\quick-install.ps1 -Yes`

---

## 4. Linux / macOS 一条命令安装

1. 上传安装包到服务器并解压：
   ```bash
   unzip artfct-card-intel-installer-*.zip
   cd artfct-card-intel
   chmod +x install.sh deploy/deploy.sh deploy/dr-restore.sh
   ```
2. 执行傻瓜式一键安装（任选一种）：
   ```bash
   # 方式 A：交互式向导（一路按回车即可采用安全默认值）
   bash install.sh

   # 方式 B：全自动零交互安装（全部采用安全默认值与强随机密钥）
   bash install.sh --yes
   ```
3. 等待 2~5 分钟看到 **「ARTFCT Card-Intel 卡库中台已成功上线！」** 提示，即完成全部建库、迁移与健康检查。

---

## 5. 安装完成后：首次登录与初始化清单

### 5.1 获取初始登录密码
为防止明文密码残留在终端历史记录中，自动生成的随机密码不会打印到屏幕上，而是安全存放在 **`deploy/.env.prod`** 文件中：
- **Windows**：用记事本打开 `deploy\.env.prod`，找到 `CARD_INTEL_ADMIN_USER` 与 `CARD_INTEL_ADMIN_PASSWORD`。
- **Linux / macOS**：在安装包目录执行：
  ```bash
  grep -E '^CARD_INTEL_ADMIN_(USER|PASSWORD)=' deploy/.env.prod
  ```

### 5.2 登录管理后台与查看图文帮助中心
- 浏览器访问：`http://<服务器IP或localhost>:3100/login`（默认简体中文，可通过 `deploy/.env.prod` 中 `NEXT_PUBLIC_DEFAULT_ADMIN_LOCALE=zh-CN|zh-HK` 配置默认语系，登录页与侧栏底部均支持一键切换繁/简中文）。
- 登录后可点击左下角 **「用户帮助中心 (`/help`)」**，内置 **19 张实景标注截图 + 4 张业务流程图**，覆盖全部 13 大功能模块。

### 5.3 导入卡库业务数据（新装空库必做）
首次安装的数据库已建好全部 6 个隔离 Schema 表结构（含 `0011`–`0013` 原封卡盒与 3-Tier 价格防线），接下来可任选一种方式灌入卡库数据：
1. **方式 A（推荐）：Web 导入 `v2.6` DB 便携包 / 备份**  
   登录管理台 → 左侧菜单 **「数据备份与灾备 (`/migrations`)」** → Tab 1 上传 `.tar.gz` / `.artfctdb.enc` 便携包（自动启用 **4 MiB 分片流式上传与实时进度条**，支持数百 MB 大包），空库选择 **`empty_full`** 模式一键导入（导入速度比 `locked_merge` 快 10 倍以上）。  
   > **注意**：请勿向 `v2.6` 新库导入 `0010` 及之前旧版 `.acp` 包（缺少 872 款原封卡盒与 3-Tier 价格防线）。
2. **方式 B：从异地 OSS / S3 桶一键恢复**  
   前往 `/migrations` → Tab 2 配置异地桶凭证 → Tab 3 扫描云端恢复点并输入灾备口令一键拉取恢复；  
   或在裸机命令行直接执行 `deploy/dr-restore.sh` / `deploy/dr-restore.ps1`。
3. **方式 C：导入 `data_v3` 四库 / `data_v2` 三库 SQLite 交付包**  
   前往 `/migrations` → Tab 5「历史 SQLite 迁入」指定服务器目录路径或上传 ZIP 执行两阶段迁入（自动识别 `artfct_catalog_staging.sqlite`、`artfct_prices_preview.sqlite`、`artfct_grading_intel.sqlite` 与 `04_sealed_catalog/artfct_sealed_catalog.sqlite`）。

### 5.4 配置 OSS 图床、可选本地只读媒体源与 AI 视觉识卡（网页热生效）
- 前往 **「API/OSS 密钥配置 (`/settings`)」** 录入阿里云 OSS 私有桶与外部行情/评级 API 凭证（自动以 AES-256-GCM 加密存库，Web 与 Worker 双端热生效）。
- 如在内网已有完整本地 `media_cache/`（`sets/`、`cards/`、`sealed/`），可通过可选覆盖文件零 OSS 流量挂载：  
  `CARD_INTEL_HOST_MEDIA_DIR=/abs/path/to/media_cache docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml -f deploy/docker-compose.local-media.override.yml up -d card-intel-web`
- 前往 **「AI 识卡配置 (`/ai-ocr`)」** 配置 OpenRouter / Gemini / Ollama 模型与提示词，并可在 Tab 3 沙盒上传卡图实测。
  - 若 Ollama 安装在宿主机本机，容器内 Ollama 地址请填写：`http://host.docker.internal:11434`。

### 5.5 对接 ARTFCT App / 主站服务
在 App 或主站后端配置卡库服务基地址：
```env
CARD_INTEL_API_BASE_URL=http://<服务器IP>:3100
```
核心对外接口：`/api/v1/sets`、`/api/v1/cards`、**`/api/v1/sealed`（872 款原封卡盒）**、`/api/v1/search`、`/api/v1/variants`、`/api/v1/related`（同角色/同系列默认按市场价从高到低）、`/api/v1/price`（1:1 精确 30 天新鲜评级价）、`/api/v1/dev-market`、`/api/v1/grading-ev`、`/api/v1/image`（支持 `sealed/` 与 `pack_covers/`）、`/api/v1/ocr/recognize`（双层 OCR + 698 盒图指纹 + 分页 + 1:1 评级价隔离）、`/api/v1/ocr/confirm`。

---

## 6. 日常一键运维速查

| 常见操作 | Windows 傻瓜方式 | Linux / macOS 命令 |
| :--- | :--- | :--- |
| **查看状态与健康度** | 双击 `查看运行状态.cmd` | `bash install.sh status` |
| **停止服务（保留数据）** | 双击 `一键停止.cmd` | `bash install.sh stop` |
| **再次启动（不重构）** | 双击 `一键启动.cmd` | `bash install.sh start` |
| **手工备份 6 Schema** | 双击 `一键备份数据库.cmd` | `bash install.sh backup` |
| **版本覆盖升级** | `powershell -ExecutionPolicy Bypass -File .\deploy\quick-install.ps1 -Action upgrade` | `bash install.sh upgrade` |
| **查看实时运行日志** | `powershell -ExecutionPolicy Bypass -File .\deploy\quick-install.ps1 -Action logs` | `bash install.sh logs card-intel-web` |

### 持久化数据卷说明（重要）
所有核心业务数据均存储在 Docker 命名持久化卷中，**执行停止服务或升级镜像均不会丢失数据**：
- `card_intel_pg18_data`：PostgreSQL 18 全部 6 个隔离 Schema 数据
- `card_intel_media_cache`：本地磁盘卡图/包封缓存
- `card_intel_ocr_images`：OCR 识卡审核提交的正/背面原图 WebP 留档
- `card_intel_db_ops_data`：Web 与 Worker 共享的纯库导出/备份/演练目录
- `card_intel_worker_data`：Worker 采集暂存与落地目录

---

## 7. 常见问题排错（FAQ）

1. **首次构建镜像时拉取 `node:22` / `postgres:18` / `python:3.12` 超时或报 `auth.docker.io` 连接失败？**  
   - 本安装包已默认去除 `# syntax=docker/dockerfile:1.7` 外部拉取，并在安装向导第 5 步默认启用国内镜像加速（`DOCKER_IMAGE_PREFIX=docker.m.daocloud.io/library/`、`NPM_REGISTRY=https://registry.npmmirror.com`、`PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple`、`APT_MIRROR=mirrors.aliyun.com`）。
   - 如果此前已生成过旧版 `deploy/.env.prod`，或当前镜像站临时波动，只需打开 `deploy/.env.prod` 修改 `DOCKER_IMAGE_PREFIX=docker.1ms.run/library/`（或您自建/阿里云 ACR 私有镜像前缀，**保留末尾斜杠**），或在 Docker Desktop → Settings → Resources → Proxies 配置本机代理，再重新双击 `双击一键安装.cmd`（或重跑 `bash install.sh`）即可断点续跑。
2. **提示 3100 或 5439 端口被占用？**  
   安装向导会自动检测冲突并建议改用 `3101` / `5440`；若事后想改端口，编辑 `deploy/.env.prod` 中的 `CARD_INTEL_WEB_PORT` 后重新执行启动即可。
3. **忘记管理后台登录密码怎么重置？**  
   打开 `deploy/.env.prod` 修改 `CARD_INTEL_ADMIN_PASSWORD=<新密码>`，然后重启 Web 容器：
   ```bash
   docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml up -d --force-recreate card-intel-web
   ```
4. **切勿随意修改或丢失 `deploy/.env.prod` 中的 `CARD_INTEL_SETTINGS_MASTER_KEY`！**  
   该 64 位十六进制密钥用于对 `/settings` 与 `/ai-ocr` 中保存的第三方 API Key 进行 AES-256-GCM 静态加密。建议将 `deploy/.env.prod` 备份至离线密码管理器。
5. **公网部署安全建议**  
   - 数据库默认仅绑定 `127.0.0.1:5439`，请勿开放数据库端口至公网；
   - 如需对外提供 `/api/v1/*` 接口，建议前置 Nginx / Caddy 配置 HTTPS，并对 `/login`、`/settings`、`/ai-ocr`、`/migrations`、`/api/admin/*` 限制仅公司内网或 VPN IP 访问。
6. **如何彻底卸载并清空全部数据（不可恢复）？**  
   仅在确认无需保留任何数据时，在安装包目录执行：
   ```bash
   docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml down -v
   ```
