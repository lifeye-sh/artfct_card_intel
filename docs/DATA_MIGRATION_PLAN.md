# ARTFCT Card-Intel 纯数据库「导入导出、备份还原与异地恢复」架构与实施规划（v2.6）

> **状态**：已全量实施验收（Phase 1–4 全部落地，并已对齐 `v2.6.0` 四库 / 8 品牌 / 原封卡盒 5 表及 4 MiB 分片流式上传）  
> **适用范围**：`services/card-intel` 独立卡库服务 **纯数据库数据**（PostgreSQL 18 独立 6 Schema：`catalog` / `price_engine` / `grading_intel` / `ocr_ops` / `telemetry` / `admin_ops`）  
> **明确排除**：不涉及任何卡图 / 卡盒图 / 标志图等媒体文件同步（媒体对象由独立对象存储链路管理，数据库仅保存相对路径）  
> **安全红线**：严格隔离在 `services/card-intel/**` 与 6 个独立 Schema 内，**绝不触碰主站 `public.*` / `auth.*` 或 `supabase/migrations/*`**；全程禁止任何明文密钥落盘。

---

## 1. 已对齐的核心架构决策（7/7）

| 决策维度 | 已锁定方案 | 解决的核心痛点 |
| :--- | :--- | :--- |
| **1. 异地恢复等级与底层模型** | **定时快照 + 异地冷备**（RPO `1~24h` / RTO `5~15min`）：基于 6-Schema PG18 逻辑快照，天然隔离主站 Schema，跨云 / 跨 RDS / 独立容器 PG18 通用 | 相比物理 WAL/流复制，免去常驻异地热机成本与同版本物理绑定，异地新机一条命令即可重建 |
| **2. 异地存储与副本拓扑** | **本地落盘 + 异地私有对象存储双副本**：原生支持阿里云 OSS 异地域私有专用桶 + 任意 S3 兼容存储（Cloudflare R2 / AWS S3 / 腾讯云 COS / MinIO） | 严禁与卡图公共读桶混用；本地满足秒级快速回滚，异地私有桶抵御机房故障/勒索/误删 |
| **3. 备份频率、清理与验活** | **每日一次定时全量 + 危险操作前自动保护快照 + 固定天数清理**（默认本地 7 天 / 异地 30 天，可配；支持 Pin 永久留存）+ **手动点击隔离库还原验活** + 失败走现有 `alert_channels` 告警 | 避免磁盘爆满与“薛定谔的备份”，同时保持日常零额外计算负担 |
| **4. 静态加密与异地密钥自举** | **双场景分离**：① **异地灾备包**强制用独立「灾备口令」`scrypt + AES-256-GCM` 客户端静态加密并携密信封封装，异地新机输入口令自动用新 `CARD_INTEL_SETTINGS_MASTER_KEY` 重加密入库（**零依赖旧 `.env.prod`**）；② **手工导出包**默认剥离 `is_secret=TRUE`（保留非敏感配置 + AI 提示词），按需勾选携密信封 | 既防止云桶泄露裸库数据，又解决原机彻底损毁、旧主密钥丢失后无法解密 API 密钥的生死死结 |
| **5. 数据导入导出双层粒度** | **系统级 5 域便携包为主 + 关键业务明细 JSONL/CSV 交换**：系统级按 5 个业务域导出/导入完整 PG 快照；业务级支持按 IP/语言/系列筛选导出与 Dry-run 预检导入（卡片目录、搜索别名、人工修订锁、合作店实单） | 同时满足运维“跨环境整库搬迁”与运营“筛选导出、批量修正、外部对接”两类刚需 |
| **6. 冲突策略、门禁与自举** | **完整安全闭环**：系统级三模式（`empty_full` / `locked_merge` 人工锁保护合并 / `force_overwrite`）；业务级先 Dry-run 预检；执行前自动加 `maintenance_locks` 暂停采集 + 打操作前保护快照（失败一键回滚）；异地冷启动自动对齐迁移版本 + 刷新价格汇总 + 10 项纯库 QA | 确保日常补数不覆盖人工精修，异地恢复支持跨迁移版本平滑前滚，任何故障均可无损回退 |
| **7. 入口、依赖与文档归属** | **Web 5-Tab 全功能管理中心 + Python CLI + 异地裸机一键冷恢复脚本**（`deploy/dr-restore.sh` & `.ps1`）；Web 完整覆盖手工操作、进度监控、实时日志与日志/备份文件流式下载；对象存储采用**零新增重依赖纯 Python（OSS V4 + S3 SigV4 分片传输）** | Python Worker 镜像仅增 `postgresql-client`（~15MB），零臃肿 SDK；日常运维全流程在 Web 闭环，极端断网裸机用脚本救灾 |

---

## 2. 两种标准数据交换包格式

### 2.1 系统级纯库便携包（DB Bundle v2）

```text
artfct-db-20261209_030000/               # 或打包为 .tar.gz / 加密容器 .artfctdb.enc
├── manifest.json                        # 包类型(export/backup/dr)、PG版本、schema_migrations清单、表行数基准、逐文件SHA-256
├── db/
│   ├── catalog.dump                     # 域 1（根域）：catalog.*（sets / cards / search_aliases / community_slang / sealed_* 4 张原封卡盒表等）
│   ├── price_engine.dump                # 域 2：price_engine.*（成交 / 走势 / 汇率 / 合作店实单 / sealed_market_prices / 3-Tier card_price_summary）
│   ├── grading_intel.dump               # 域 3：grading_intel.*（7 机构标准 / 费率 / POP / 队列 / 配额）
│   ├── governance.dump                  # 域 4：admin_ops 核心治理表（manual_overrides / pipeline_sources / alert_channels / schema_migrations，不含 integration_settings）
│   └── ops_logs.dump                    # 域 5（导出可选，灾备全选）：ocr_ops.* + telemetry.* + admin_ops 运行/审计日志表
├── config/
│   ├── settings_public.json             # 全部 is_secret=FALSE 配置 + AI 提示词模板（OCR_SYSTEM_PROMPT / OCR_EXTRA_RULES 等）
│   ├── settings_secrets.enc.json        # 灾备强制生成 / 手工导出按需勾选：口令信封加密的 is_secret=TRUE 密钥包
│   └── secret_keys_required.json        # 脱敏导出时附带：列出目标端需补填的密钥键名与脱敏提示
└── checksums.sha256                     # 全包文件 SHA-256 校验清单
```

- **异地加密容器（`.artfctdb.enc` + `.meta.json`）**：流式 `tar.gz` 经 `scrypt(N=2^15, r=8, p=1)` + 分块 `AES-256-GCM`（4 MB/块，独立 Nonce + 块序 AAD）静态加密；旁附无敏感信息的 `.meta.json` 供秒级列举异地恢复点。
- **跨机密钥重加密**：恢复时输入灾备口令在内存中解封 `settings_secrets.enc.json`，立即使用目标新机 `CARD_INTEL_SETTINGS_MASTER_KEY` 重加密写入 `admin_ops.integration_settings`，零明文落盘、零依赖旧 `.env.prod`。

### 2.2 业务明细级 JSONL / CSV 交换

- 支持实体：`catalog.cards`（含系列信息）、`catalog.search_aliases`、`admin_ops.manual_overrides`、`price_engine.partner_shop_trades`（强制匿名红线，严禁导出合作店真实身份字段）。
- 导出筛选：按 IP / 语言 / 系列代码 / 时间范围过滤，输出 JSONL 或 UTF-8 BOM CSV。
- 导入流程：强制先执行 **Dry-run 预检校验**（字段合法性、`canonical_id` 引用完整性、人工锁冲突明细、重复记录数），确认后按 `skip_existing` 或 `upsert_respect_locks` 落库。

---

## 3. 冲突策略、跨版本异地自举与 10 项纯库 QA

- **系统级三模式**：
  - `empty_full`：校验空库后直接恢复 6-Schema DDL + 数据，**随后自动运行 `scripts/apply_migrations.py` 向前滚升迁移至当前代码版本**，完美解决“代码版本比备份新”的异地冷启动问题；
  - `locked_merge`：导入至隔离临时 Schema `_dbops_stage_<job_id>`，比对目标 `admin_ops.manual_overrides` 锁定字段执行列交集 `UPSERT`，合作店实单仅追加不删，完成后清理临时 Schema；
  - `force_overwrite`：二次确认 + 强制打操作前保护快照 + 覆写选中域。
- **维护锁与一键回滚**：操作前自动加 `admin_ops.maintenance_locks`（带租约 TTL），Worker 自动礼让暂停定时采集写入；非空库变更前自动留存本地保护快照，失败或异常一键 `rollback`。
- **手动隔离库还原验活（`verify-drill`）**：在临时数据库 `artfct_drill_<ts>` 真实执行解密 → `pg_restore` → 迁移前滚 → 行数与密钥自检 → 写回验活报告 → 立即销毁临时库零残留。
- **10 项纯库一致性 QA**：6-Schema 完整、Migration 对齐（`0001`–`0013`）、核心表行数对账（含 `catalog.sealed_products`）、零孤儿外键（含 `sealed_box_contents` 与 `sealed_market_prices`）、防假零守卫、人工锁一致性、合作店匿名红线、AI 提示词完整、加密设置全量解密自检、3-Tier `refresh_card_price_summary()` 与索引健康。
- **跨大版本包隔离提醒（v2.6）**：升级 `0011`–`0013` 后，请勿将 `0010` 及之前旧版 `.acp` 样本包导入新库；请直接基于纯净四库（`data_v3`）灌库通过 QA 后导出新版 `v2.6` 便携包。

---

## 4. 零新增重依赖多云存储 & 元表（Migration `0010`）

- **纯 Python 对象存储客户端（`db_ops/storage/`）**：仅依赖 Python 标准库 + 已有 `cryptography`，原生实现本地目录 + **Aliyun OSS V4** + **S3 SigV4（R2 / AWS S3 / COS / MinIO）**，均支持 Multipart 分片上传、流式下载、列表与按天数自动清理。
- **Migration `0010_db_ops_backup_and_dr.sql`**：
  - 扩展 `admin_ops.integration_settings` 的 `category` 约束新增 `'db_backup'`；
  - 新增 `admin_ops.db_ops_jobs`（含 `progress_pct` / `current_stage` / `stage_details_json` / `cancel_requested` / 产出文件元数据）、`admin_ops.db_ops_job_logs`（结构化脱敏执行日志流，支撑 Web 实时终端与 `.log` 下载）、`admin_ops.db_backup_records`、`admin_ops.maintenance_locks`。

---

## 5. 操作入口与分阶段实施计划

- **入口**：
  1. **Web `/migrations` 5-Tab 全功能管理中心**（含顶部维护锁与健康态状态栏）：
     - **Tab 1 数据导入导出**：系统级 5 域导出下载 + 便携包上传/校验/三模式导入/QA/回滚 + 业务明细 CSV/JSONL 筛选导出下载与 Dry-run 预检导入；
     - **Tab 2 备份策略与还原**：每日策略与异地桶维护/连通测试 + 手工立即备份/清理 + 备份台账（本地与异地双副本状态、Pin、**流式下载备份与 `.sha256`**、一键还原/回滚）；
     - **Tab 3 异地恢复与演练**：实时扫描异地桶灾备点、Web 端输入灾备口令直接发起异地拉取恢复、后端流式代理下载异地备份包、一键隔离库演练验活 + 裸机应急命令生成器；
     - **Tab 4 执行监控与实时日志**：全任务队列进度条/阶段/心跳监控、手工取消、基于 `db_ops_job_logs` 的实时增量滚动日志终端（分级筛选/搜索/下载 `.log`）、QA 结果与一键回滚；
     - **Tab 5 历史 3-SQLite 迁入**：完整保留既有工作台。
  2. **大文件 4 MiB 分片流式上下传与共享卷**：Node.js 上传路由已排除 `proxy.ts` 10 MB 缓冲并实现 **4 MiB 分片流式上传（`?chunked=init|part|finish|abort`）+ 字节数完整性守卫 + 流式 SHA-256**（零内存堆积，白名单路径防穿越，异地备份后端代理下载不暴露 AK/SK）；`deploy/docker-compose.prod.yml` 通过 `card_intel_db_ops_data` 卷由 `card-intel-web`（内置 Python `db_ops` 虚拟环境）与 `card-intel-worker` 共享挂载至 `/data/db-ops`。
  3. **Python CLI**：`python -m db_ops.cli export|verify|import|biz-export|biz-import|backup|verify-drill|restore|rollback|retention-prune`；
  4. **异地裸机一键冷恢复脚本**：`deploy/dr-restore.sh`（Linux/macOS）& `deploy/dr-restore.ps1`（Windows），零 Web 依赖 5~15 分钟拉起异地库。
- **4 阶段路线图**：
  - **Phase 1**：Migration `0010` + `db_ops/` 核心引擎（系统级 5 域导出/校验/三模式导入/加密信封/前备回滚/10 项 QA/结构化脱敏日志写入）+ `Dockerfile.worker` 补装 `postgresql-client` + 单测与隔离库实测；
  - **Phase 2**：业务明细 JSONL/CSV 交换 + 纯 Python OSS V4 / S3 SigV4 存储层 + 定时/手动备份、固定天数清理、`verify-drill` 演练 + `deploy/dr-restore.sh/.ps1`；
  - **Phase 3**：`worker/main.py` 异步任务托管、任务取消响应、每日定时备份调度、`maintenance_locks` 采集礼让与失败告警推送；
  - **Phase 4**：`/api/admin/db-ops/*` 全套 API（含流式下载/上传与实时日志流）+ `docker-compose.prod.yml` 共享卷 + Web `/migrations` 5-Tab UI + 端到端实测与文档同步。
