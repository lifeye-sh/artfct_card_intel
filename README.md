# ARTFCT Card Intelligence & Market Core (`services/card-intel`)

独立基础服务数据底座、采集编排 Worker、AI 视觉识卡中台与 Web 管理后台模块（目标引擎：**PostgreSQL 18**），包含 **6 个物理隔离 Schema**：
- `catalog`：静态标准卡库（主卡、系列、工艺变体、分类字典、人工注记、`search_aliases` 标准与 OCR 纠偏别名、`community_slang_entries` 港台俗称词典、`sets` 封面类型/旗舰置顶/覆盖计数）
- `price_engine`：4 层多年期价格与合作店铺引擎（`owned_external_sales`、`owned_external_chart_history`、`daily_price_rollups`、`licensed_history_cache` 隔离缓存、`partner_stores`、`partner_store_sales`、`fx_daily_rates`、`card_price_summary` 物化读模型）
- `grading_intel`：7 大机构 34 级标准与 POP 快照、`agency_fee_schedules`（香港送评 EV 费率表）、`psa_refresh_queue`、`api_quota_ledger`（PSA / JustTCG / eBay 每日配额账本）
- `ocr_ops`：AI 视觉识卡全量审计日志（`ocr_recognition_logs`，含识别原图索引 `.ocr-log-images`、AI 原始返回与失败尝试、PG18 候选查询明细）与采集/迁移任务账本（`ingest_runs`）
- `telemetry`：独立行为与搜索纠偏飞轮（`search_correction_events`，30–90 天 TTL，物理隔离）
- `admin_ops`：Web 管理后台审计快照（`audit_logs`，支持一键回滚）、字段级人工覆盖锁（`manual_overrides`）、SQLite 导入任务（`import_jobs`）、采集编排与批次血缘（`pipeline_sources` / `pipeline_runs` / `pipeline_data_items` / 告警通道）、AES-256-GCM 加密集成配置表（`integration_settings`）及纯数据库灾备控制面（`db_ops_jobs` / `db_ops_job_logs` / `db_backup_records` / `maintenance_locks`）

与 `artfct-app` 的 `public.*` / `auth.*` 业务表完全物理 Schema 隔离，不修改任何既有 `supabase/migrations/*` 文件。

## 目录结构

- `docker-compose.yml`：本地开发一键启动 `postgres:18-alpine`（默认端口 `5439`）。
- `requirements.txt`：独立 Python Worker 与迁移脚本最小依赖清单（`psycopg[binary]`、`cryptography`）。
- `deploy/`：**独立生产部署与傻瓜式一键安装套件**（详见 [deploy/INSTALL_GUIDE.md](deploy/INSTALL_GUIDE.md) 与 [deploy/README.md](deploy/README.md)）：
  - `deploy/docker-compose.prod.yml` + `Dockerfile.web` + `Dockerfile.worker`：全容器生产编排（PG18 + 自动迁移 + Next.js standalone Web + Python Worker，含 `card_intel_ocr_images` 与 `card_intel_db_ops_data` 持久化卷）。
  - `deploy/quick-install.ps1` + `deploy/install.sh` + `deploy/INSTALL_GUIDE.md`：**跨平台傻瓜式一键安装向导与完整说明文档**（仅需 Docker，Windows 双击即装、Linux/macOS 一条 `bash install.sh` 自动完成）。
  - `deploy/deploy.sh`（Linux/macOS）与 `deploy/deploy.ps1`（Windows，支持 `-Mode docker` / `-Mode native`）：专业运维命令行脚本（初始化、预检、幂等迁移、构建上线、滚动升级、备份/恢复与健康检查）。
  - `deploy/dr-restore.sh`（Linux/macOS）与 `deploy/dr-restore.ps1`（Windows）：**零 Web 依赖异地裸机一键冷恢复脚本**，从异地私有 OSS/S3 桶拉取加密灾备包、校验解密、还原 6 Schema、前滚迁移并按新机主密钥重加密配置。
  - `deploy/pack-release.ps1`：生成不含本地密钥、本地日志原图与构建缓存的**傻瓜式一键安装 ZIP 发布包**（根目录内置双击快捷 `.cmd`、`install.sh` 与 `安装部署说明.md`，附 `.sha256` 校验）。
- `db_ops/`：**纯数据库「导入导出、备份还原与异地恢复」引擎与 CLI**（`python -m db_ops.cli`，不含图片文件，零新增 Python 重依赖）：
  - 支持 5 域便携包（DB Bundle v2，含 `pre-data`/`post-data` 拆分、口令信封重加密与 4 MiB 流式分块 AES-256-GCM 静态加密）、三模式导入（`empty_full` / `locked_merge` 人工锁保护 / `force_overwrite`）、操作前自动快照与一键回滚、10 项纯库 QA；
  - 支持 4 大业务实体（卡片目录 / 搜索别名 / 人工修订锁 / 匿名合作店实单）筛选导出 CSV/JSONL 与 Dry-run 预检导入；
  - 内置纯 Python 零重依赖 **Aliyun OSS V4 + AWS S3 SigV4（R2 / S3 / COS / MinIO）** 分片上传与流式下载、本地+异地双副本备份、固定天数自动清理（保护 Pin 与最新点）与隔离临时库 `verify-drill` 还原演练。
- `scripts/apply_migrations.py`：独立幂等 PG18 迁移执行器（按序应用 `0001`–`0010` 并记录于 `admin_ops.schema_migrations`）。
- `migrations/`（按序幂等执行，共 10 个迁移文件）：
  - `0001_card_intel_v2_baseline.sql`：PostgreSQL 18 v2.0 基线 DDL（22 张基线表 + `pg_trgm` 索引 + 防假零 CHECK 约束 + `ocr_ops`）。
  - `0002_card_intel_app_v2_and_admin_ops.sql`：App v2 对齐增量与管理运维 DDL（`sets` 扩展列、`community_slang_entries`、`card_price_summary` + `refresh_card_price_summary()`、`agency_fee_schedules`、`telemetry` 与 `admin_ops`）。
  - `0003_fx_auto_sync_schedule.sql`：每日汇率自动同步调度配置。
  - `0004_pipeline_orchestration_and_lineage.sql`：采集编排控制面、批次运行账本、数据血缘追踪（`pipeline_data_items`）与 Webhook 告警通道。
  - `0005_phase2_pop_and_catalog_sources.sql`：Phase 2 POP 直采（CGC / ARS / GEA）与 `catalog_slabx_incremental` 数据源注册。
  - `0006_phase3_quota_ebay_psa_and_media.sql`：Phase 3 配额守卫、eBay 英文卡增量、PSA 官方配额刷新与媒体补全源注册。
  - `0007_integration_settings.sql`：`admin_ops.integration_settings`（AES-256-GCM 静态加密托管第三方 API 与 OSS 凭证）。
  - `0008_protocol_parity_sources.sql`：3-SQLite 真实上游协议校准（`licensed_history_cache.ingest_run_id`、`slabx.xyz` 默认地址、SNKRDUNK 多年日线图开启、注册 `pop_gemtracker_path_a` 与 `price_justtcg_licensed`）。
  - `0009_ocr_ai_settings.sql`：扩展 `admin_ops.integration_settings.category` 支持 `ocr_ai`，用于统一托管 OpenRouter / Gemini / Ollama 视觉识卡密钥、路由参数与提示词模板。
  - `0010_db_ops_backup_and_dr.sql`：扩展 `integration_settings.category` 支持 `db_backup`，新建纯数据库灾备控制面（`db_ops_jobs`、`db_ops_job_logs`、`db_backup_records`、`maintenance_locks`）。
- `worker/`：独立 Python 采集与调度守护进程（`python -u -m worker.main`），托管 **13 个真实协议连接器**：
  - 行情类：`price_snkrdunk_daily`（成交明细 + 多年日线图 `/sales-chart/used`）、`price_justtcg_licensed`（POST 批量 10 卡/次 + Free Tier 自适应 RPM 节流 + 配额账本同步 + 合规一键清空）、`price_ebay_en_tiered`、`fx_daily_sync`、`price_summary_refresh`
  - 评级 POP 类：`pop_cgc`（CCG-OPS JSON）、`pop_ars`（ARS DOM 解析）、`pop_gea`（Vendure GraphQL JSON）、`pop_gemtracker_path_a`（PSA/BGS 整盒 RSC 复用）、`pop_psa_official_quota`（每日 90 次配额、429 即时账本校准优雅停止不锁熔断、`PSACert.SpecID` 自动回填）
  - 目录与媒体类：`catalog_slabx_incremental`（`slabx.xyz` 原生增量、`ZH-S`/`ZH-T` 映射与逐卡语系过滤防止跨语混入）、`media_missing_sync`、`sqlite_handoff_dropin`
- `web/`：Next.js 16 独立卡库服务与管理台（默认端口 `3100`）：
  - 对外统一 `/api/v1/*`：图鉴（`sets` / `cards` / `search` / `variants` / **`related` 同角色 `cardName` 核心角色跨语系匹配与同系列推荐，默认按市场价从高到低排序**）、行情（`price` / `dev-market`）、评级（`grading-ev`）、4 级缓存私有 OSS 代理（`image`）、遥测（`telemetry/search-correction`）、**AI 视觉识卡与确认回流（`POST /api/v1/ocr/recognize` 支持跨语系防误锁四级真库对齐、无图直查、分页默认 10 张与随卡返回最近 HKD 市场参考价；`POST /api/v1/ocr/confirm`）**。
  - 内网管理台：`/` 总览、`/catalog` 5 层所见即所得图鉴、`/catalog/games`、`/catalog/aliases`、`/media`、`/prices`、`/grading`、`/ocr`（**OCR 三栏全量审核纠偏工作台**：展示受鉴权保护的识别原图 `GET /api/admin/ocr/image`、AI 原始返回原文与失败记录、PG18 候选卡列表及一键改判回流）、`/ai-ocr`（AI 识卡配置、提示词维护与在线传图沙盒）、`/pipelines`（采集编排与血缘回滚）、`/migrations`（**5-Tab 数据导入导出、备份还原、异地恢复与实时监控中心**）、`/settings`（AES-256-GCM 密钥托管）、`/audit`（审计回滚与人工锁）、`/help`（**内置图文用户帮助中心**，含 19 张实景标注截图、4 张业务流程图、全文检索与任意页面上下文直达）。
- `docs/USER_MANUAL.md`：离线可阅读的完整图文版用户操作手册（与 Web `/help` 帮助中心同源覆盖全站 13 大模块）。
- `scripts/migrate_data_v2_to_pg.py`：三库 SQLite → PostgreSQL 18 全量/增量迁移器（支持 `dry-run` / `apply` / `incremental-preview` / `incremental-apply`）。
- `scripts/verify_pg_card_intel.py`：独立只读 PostgreSQL 10 项 QA 验收脚本。
- `tests/test_migrate_data_v2.py`：Python 迁移器本地单元测试套件。

## 常用命令

### 0. 一键启动 / 关闭本地全栈（PG 18 + 管理台 `:3100` + 最新原型 `:3000`）
```powershell
# 启动全栈（自动拉起 Docker Desktop / PG 18 / 管理台 :3100 / 最新原型 :3000）
.\services\card-intel\start-stack.cmd

# 常用可选参数：
.\services\card-intel\start-stack.cmd -OpenBrowser      # 启动完成后自动打开双端页面
.\services\card-intel\start-stack.cmd -Dev              # 管理台改用 pnpm dev 热重载模式
.\services\card-intel\start-stack.cmd -SkipPrototype    # 仅启动 PG 18 与管理台 :3100

# 关闭全栈（安全停止进程树并 docker compose stop，完整保留 PG 18 数据卷）
.\services\card-intel\stop-stack.cmd

# 仅重启 Web 服务、保留 PG 18 容器运行：
.\services\card-intel\stop-stack.cmd -KeepDb
```

### 1. 启动独立 Python 采集 Worker
```powershell
Set-Location services/card-intel
$env:PYTHONUTF8 = "1"
python -u -m worker.main
```

### 2. 运行测试与 Web 构建校验
```powershell
# Python 迁移器与纯库灾备引擎测试
python -m unittest discover -s services/card-intel/tests -v
python -m unittest discover -s services/card-intel/db_ops/tests -v

# Web 管理台类型检查、Vitest 单元测试（44 项）与生产构建
Set-Location services/card-intel/web
pnpm typecheck
pnpm test
pnpm build
```

### 3. 启动本地 PostgreSQL 18 容器
```powershell
docker compose -f services/card-intel/docker-compose.yml up -d
```

### 4. 离线全量干跑与全量/增量导入 PostgreSQL 18
```powershell
# 离线干跑（零写入，含 OSS 封面与俗称词典核对）
python services/card-intel/scripts/migrate_data_v2_to_pg.py `
  --mode dry-run `
  --data-dir "E:\AIAgents\claude\tgc\design\ARTFCT_2026-12-05\03_card_database\handoff_2026-12-07_data_v2" `
  --slang-json "E:\AIAgents\claude\tgc\design\ARTFCT_2026-12-05\02_app_prototype_and_ocr\artfct_app_v2_2026-12-08\src\artfct\server\data\community_slang.json"

# 全量导入（支持 --truncate 幂等重灌）
$env:CARD_INTEL_DATABASE_URL = "postgresql://artfct_card_intel:change_me_local_dev@localhost:5439/artfct_card_intel"
python services/card-intel/scripts/migrate_data_v2_to_pg.py `
  --mode apply `
  --truncate `
  --data-dir "E:\AIAgents\claude\tgc\design\ARTFCT_2026-12-05\03_card_database\handoff_2026-12-07_data_v2" `
  --slang-json "E:\AIAgents\claude\tgc\design\ARTFCT_2026-12-05\02_app_prototype_and_ocr\artfct_app_v2_2026-12-08\src\artfct\server\data\community_slang.json"

# 增量迁移：先差异预览，再受人工锁保护落库
python services/card-intel/scripts/migrate_data_v2_to_pg.py --mode incremental-preview --data-dir "<new_handoff_data_dir>"
python services/card-intel/scripts/migrate_data_v2_to_pg.py --mode incremental-apply --data-dir "<new_handoff_data_dir>"
```

### 5. 独立复跑 PostgreSQL 10 项验收门禁
```powershell
python services/card-intel/scripts/verify_pg_card_intel.py `
  --database-url $env:CARD_INTEL_DATABASE_URL `
  --data-dir "E:\AIAgents\claude\tgc\design\ARTFCT_2026-12-05\03_card_database\handoff_2026-12-07_data_v2"
```

### 6. 安全回滚（仅清理独立 Schema，绝不影响 `public.*`）
```sql
DROP SCHEMA IF EXISTS admin_ops, telemetry, ocr_ops, grading_intel, price_engine, catalog CASCADE;
```
