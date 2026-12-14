# ARTFCT Card-Intel 卡库 Web 管理系统功能说明（v2.6.0）

> 本文档为 `services/card-intel/web` 卡库 Web 管理系统与对外 `/api/v1/*` 服务的权威功能规格说明（SSOT），完整对齐 `handoff_2026-12-11_data_v3` 四库结构（8 大品牌 105,926 张单卡 + 872 款原封卡盒 SKU，共 27 张源表约 407 万行）与 `artfct_app_v3_2026-12-11` 图鉴/原封卡盒/行情/评级/双层识卡能力，确立**「单卡 + 原封卡盒双域所见即所得（WYSIWYG）+ 3-Tier 价格信任防线 + 1:1 评级价格隔离 + 繁简双语无缝切换」**架构。

---

## 1. 系统边界与核心原则

1. **物理隔离**：独立部署于 `services/card-intel/web`（Next.js 16 + TypeScript + Tailwind v4 + `pg` + `sharp`）与独立 Python 采集 Worker（`services/card-intel/worker`），仅读写 PostgreSQL 18 独立 6 Schema（`catalog` / `price_engine` / `grading_intel` / `ocr_ops` / `telemetry` / `admin_ops`）与阿里云 OSS 私有桶，绝不触碰主站 `public.*` / `auth.*`。
2. **真所见即所得（Web & App 同源驱动）与繁简双语无缝切换**：
   - 后台图鉴工作台与对外 Web/App **共享同一套 `/api/v1/*` 查询、排序、封面裁切、俗称搜索、3-Tier 价格聚合与双层 AI 视觉识卡引擎**；
   - 维护时可在 **单卡图鉴 / 原封卡盒（872 SKU）** 双域之间切换，支持 **📱 App 手机端视口（375 / 390 / 430 宽）**、**🖥️ Web 宽屏图鉴视图**、**📊 批量表格视图** 之间一键切换，且支持切换 `繁中 (zh-HK) / EN / JA / 简中` 语系与关闭「运营标注叠加层」查看纯净用户视角；
   - **管理台繁简双语零分叉切换**：内置 `AdminLocaleProvider`（`zh-CN` ⇄ `zh-HK`），登录页与侧栏底部提供一键切换按钮，通过构建/环境变量 `NEXT_PUBLIC_DEFAULT_ADMIN_LOCALE`（内地交付默认 `zh-CN`，香港运营可切 `zh-HK`）控制默认语系；
   - 右侧编辑抽屉或单卡/卡盒详情保存后，事务内落库并精准失效缓存，**左侧 Web/App 图鉴画面即时同步重绘，线上 `/api/v1/*` 同步生效**。
3. **极简内网鉴权与密钥静态加密**：
   - 环境变量管理员账号/口令 + `HttpOnly` HMAC Session Cookie；
   - 所有第三方 API Key / OSS AK/SK 经 **AES-256-GCM 静态加密**存储于 `admin_ops.integration_settings`，绝不向浏览器回传明文或写入审计明文，保存后 Web 管理台与独立 Python Worker 双端实时热生效。
4. **编辑安全三件套与合规红线**：
   - **即时落库 + 前后 JSON 快照审计**（`admin_ops.audit_logs`，支持单次一键回滚）；
   - **字段级人工覆盖锁**（`admin_ops.manual_overrides`）：后台修改或上传图片自动加锁，后续增量同步默认跳过已锁定字段，UI 支持逐字段解锁；
   - **业务与合规守卫**：**3-Tier 价格信任防线**（强制基础卡 `COALESCE(variant_id, '') = ''` 变体隔离、30 天 `fresh`/`stale` 新鲜度门禁、彻底封禁 `catalog.market_snapshots` / `blended_index` / 单点 `catalog_market_index` / `<2` 家店 `partner_store_index`）；**1:1 评级价格严格隔离**（指定评级壳如 `CGC 9` 无该级 30 天新鲜成交时返回 `null`，严禁冒用 `PSA 10`）；POP 非 `available` 禁止写假 `0`；送评 EV 强制 `advisory_only: true`；包装图与原封卡盒严禁以单卡/单包顶替；采集源遇 403/429 严格合规退避或触发熔断，未获配额的 `price_ebay_en_incremental` 与 `pop_psa_official_quota` 经 Migration `0013` 锁定停用排程。

---

## 2. 核心主工作台：单卡 + 原封卡盒双域 WYSIWYG 图鉴工作台（`/catalog`）

严格复刻 `artfct_app_v3_2026-12-11` 中 `CatalogBrowser`、`CardDatabaseDetailScreen` 与 `SealedBoxDatabaseDetailScreen` 的双域浏览层次（侧栏徽标 `单卡+卡盒`）：

| 图鉴层级 | 界面结构（与 App 1:1 一致） | 后台原地维护能力（改后即刻所见即所得） |
| :--- | :--- | :--- |
| **Level 1｜品项 × 8 大品牌 × 语系** | 完整解锁 **8 大 TCG 品牌**：`PTCG (JP/EN/SC/TC)`、`OPCG (JP/EN/SC)`、`YGO (JP/EN/SC)`、`LOR (EN/JP)`、`RFB (EN/SC)`、`MTG (EN)`、`WS (EN)`、`UA (EN)` | 顶部支持一键切换 **「单卡图鉴」/「原封卡盒（872 SKU）」** 双域，并可跳转基础字典维护 8 品牌与时代字典 |
| **Level 2｜世代横向条 × 分类** | 单卡模式：独立横向世代条（`taxonomy_series_eras`）+ 分类（`补充包 / 牌组 / 特典`）；原封卡盒模式：5 大盒型分类（`BOOSTER_BOX / SPECIAL_BOX / ETB_UPC / DECK_GIFT_SET / BLISTER_COLLECTION`）+ 全局跨语种/俗称搜索框 | 实时输入港台俗称/错拼词检验 `matchedAlias` 与 `didYouMean`，发现漏词就地「+ 补入俗称」；内置 `catalog.v_missing_tc_titles` 繁中标题治理视图（Migration `0012` 已回填 48 套英文系列繁中名） |
| **Level 3｜系列封面横向条** | 按 `orderCategorySets`（覆盖度 → `flagship_priority` → 发售日）展示真实物理包装/卡盒封面（严禁单卡卡面冒充系列包装） | 选中任意系列在右侧抽屉改多语名、`release_group`、调 `flagship_priority` 置顶顺位、**拖拽直传封面**（自动转 WebP 写 OSS + 加锁），系列条即时重排并换图 |
| **Level 4｜系列内单卡网格 / 原封卡盒网格** | 单卡默认按 **`30 天新鲜参考价高→低`** + 罕贵度多选 + 系列内搜索；原封卡盒展示品类角标、封膜标准、包数、条码、30 日行情及盒内特典关联 | 顶部可切 **App 手机框 / Web 宽屏 / 批量表格**三视图；原封卡盒抽屉支持经 `PATCH /api/admin/sealed/[sealedId]` 原地修改多语名、品类、MSRP、包数、封膜标准并自动写入 `manual_overrides` 锁与审计快照 |
| **Level 5｜单卡图鉴详情页**（`/catalog/cards/[canonicalId]`） | 左侧 1:1 还原 App 单卡详情（大图 + 工艺变体条 + 语系名/港译旧名 + `1M–ALL` 走势图 + 变体价梯 + 合作店均价 + 7 机构 POP 矩阵 + EV 试算卡） | 右侧 4-Tab 原地维护：基础与换图 / 工艺变体增删与换图 / 关联别名与俗称 / 单卡 Outlier 标定与 7 机构 POP 快修，保存后左侧详情即时联动刷新；另含单卡批次血缘面板 |

---

## 3. 支撑与批处理运维模块（与 `/catalog` 上下文联动）

| 路由 | 模块名称 | 核心维护对象 | 关键功能 |
| :--- | :--- | :--- | :--- |
| `/` | **数据健康总览** | 6 Schema 汇总指标 | 407 万行（8 品牌 1,244 系列 / 105,926 单卡 / 872 原封卡盒）规模看板、缺失系列封面预警、3-Tier `card_price_summary` 新鲜覆盖率与一键刷新、零结果热词 Top 10、PSA 配额余量、最近导入与审计流 |
| `/catalog/games` | **基础字典管理** | `games` / `rarities` / `taxonomy_*` | 8 大品牌启停、罕贵度多语与排序、世代字典与工艺变体字典维护（保存后同步 `/catalog` 世代条与筛选项） |
| `/catalog/aliases` | **别名、俗称与零结果飞轮** | `community_slang_entries` / `search_aliases` / `telemetry.search_correction_events` | **Tab 1 民间俗称词典**（覆盖全部 8 品牌港台热词与原封礼盒俗称热更新 + 导入/导出 JSON & Meilisearch 同义词）；**Tab 2 标准别名表**（含 `OCR_FEEDBACK` 人工纠偏别名 CRUD & CSV）；**Tab 3 零结果/纠偏飞轮**（高频词**一键转俗称**） |
| `/media` | **OSS 媒体资产中心** | 阿里云 OSS `media_cache/` & 本地只读源 | 本地源优先 + 4 级缓存代理（RAM → 本地磁盘 → 本地只读源 `CARD_INTEL_LOCAL_MEDIA_DIR` → OSS V4 私有桶）；**缺失系列封面 / 缺失原封卡盒封面（`missing_sealed_covers`）/ 缺卡图 / `card-art` 待升级** 4 大队列；批量拖拽上传自动按 `set_code` / `sealed_canonical_id` / `canonical_id` 匹配 → `sharp` 转 WebP → 旧图归档 `_archive/{timestamp}/` → 覆盖写入并加锁；归档版本一键恢复 |
| `/prices` | **行情与合作店铺管理** | `card_price_summary` / `sealed_market_prices` / `partner_stores` / `partner_store_sales` / `owned_external_sales` / `owned_external_chart_history` / `licensed_history_cache` / `external_card_mappings` / `fx_daily_rates` | 一键 `refresh_card_price_summary()`（3-Tier 防污染 + 30 天 `fresh`/`stale` + 变体隔离）；合作店档案与实单速记/CSV 导入（**实时校验 `contributing_stores_count >= 2` 匿名红线**）；外部成交 `is_outlier` 离群标定；外部映射与抓取 Tier 调整；每日汇率维护与自动同步调度 |
| `/grading` | **7 机构评级 POP 与 EV 运维** | `grading_agency_standards` / `agency_fee_schedules` / `card_population_snapshots` / `external_pop_mappings` / `psa_refresh_queue` / `api_quota_ledger` | 7 机构 34 级标准维护；**7 机构 HK 送评 EV 费率表可视化配置 + 单卡 EV 试算检验器（`advisory_only: true`）**；POP 快照维护（前后端双重防假 `0`）；PSA 队列提权与每日 API 配额账本监控 |
| `/ocr` | **OCR 审核与纠偏工作台** | `ocr_ops.ocr_recognition_logs`（含 `matched_sealed_id` / `user_confirmed_sealed_id`） / `ocr_ops.ingest_runs` / `.ocr-log-images` | 实时查看单卡与原封卡盒全量识别日志，支持按状态（`matched` / `uncertain` / `failed` / `fallback`）及低置信度筛选；展开为**三栏图文详情工作台**：① **识别时图片与输入线索**（通过受管理员鉴权的 `GET /api/admin/ocr/image` 展示正/背面原图与全屏放大）；② **AI 返回信息**（结构化字段、Layer-1/Layer-2 来源、失败/降级尝试明细及 **Raw Output 原文**）；③ **PG18 查询结果**（单卡或原封卡盒最佳命中、30 天新鲜参考价与候选列表，支持一键 **「选为改判」**）；人工改判内置**单卡 + 原封卡盒双域实时搜卡**，确认后按形态分别回流 `catalog.search_aliases` 与 `catalog.sealed_product_aliases` |
| `/ai-ocr` | **AI 识卡配置与提示词维护** | `admin_ops.integration_settings (category='ocr_ai')` / `admin_ops.audit_logs` | **Tab 1 模型与路由配置**：6 种路由策略、OpenAI 兼容网关、Ollama 原生 `/api/chat`、AES-256-GCM 密钥托管与实时熔断监控；<br>**Tab 2 提示词维护与历史**：系统提示词模板、业务补充热修规则 (`OCR_EXTRA_RULES`)、最终 Prompt 预览与审计快照回滚；<br>**Tab 3 在线识卡沙盒**：支持全部 **8 大品牌**与正/背面卡图试跑，严格按 **1:1 评级价格隔离规则**展示参考价（若指定评级壳如 `CGC 9` 无该级 30 天新鲜成交，清晰显示琥珀色「暂无近期行情」提示而不冒用 `PSA 10`） |
| `/pipelines` | **采集与迁入中心** | `admin_ops.pipeline_sources` / `pipeline_runs` / `pipeline_data_items` / `alert_channels` | 统一编排 **13 个真实协议采集源**（`catalog_slabx_incremental` 已放开 8 大品牌、`sqlite_handoff_dropin` 兼容 `data_v3` 四库与 `data_v2` 三库、`price_ebay_en_incremental` 与 `pop_psa_official_quota` 经 `0013` 锁停定时排程防假告警）；支持手动触发、定时调度、403/429 合规熔断、按批次精准原子回滚、Webhook 告警及维护锁礼让暂停 |
| `/migrations` | **数据导入导出与灾备中心（5 Tab）** | `admin_ops.db_ops_jobs` / `db_ops_job_logs` / `db_backup_records` / `maintenance_locks` / `integration_settings (category='db_backup')` | 聚焦 **PG18 六大独立 Schema 纯数据库数据**（含原封卡盒 5 表，不含图片文件）：<br>**顶部全局状态栏**：Worker `db_ops` 在线态、维护锁监控与强解、最近备份、异地双副本状态、一键「立即 10 项纯库 QA」（含 `sealed_*` 零孤儿与行数核验）；<br>**Tab 1 数据导入导出**：系统级 5 域便携包导出下载 + **4 MiB 分片流式上传与实时进度条**（突破 10 MB 代理限制，支持百 MB 级大包校验差异预览与三模式导入 `locked_merge` / `empty_full` / `force_overwrite`）；业务明细 CSV/JSONL 筛选导出与 Dry-run 导入；<br>**Tab 2 备份策略与还原**：每日定时备份（默认 `03:00 Asia/Hong_Kong`）、阿里云 OSS V4 与 S3 兼容私有桶配置与连通测试、备份台账（Pin、流式下载备份与 `.sha256`、一键还原、演练）；<br>**Tab 3 异地恢复与演练**：无状态实时扫描异地私有桶 `.meta.json` 恢复点、Web 端凭灾备口令异地拉取恢复、隔离临时库还原演练与裸机应急命令生成器；<br>**Tab 4 执行监控与实时日志**：进度条监控、取消任务、实时增量脱敏日志终端、10 项 QA 报告与一键回滚；<br>**Tab 5 历史 SQLite 迁入**：支持 `data_v3`（四库 `staging`/`preview` + `04_sealed_catalog`）与 `data_v2` 双命名自动兼容的两阶段迁移工作台 |
| `/settings` | **第三方 API 与 OSS 密钥配置中心** | `admin_ops.integration_settings` | AES-256-GCM 静态加密托管阿里云 OSS（连通测试已使用与 V4 签名一致的 `GET + Range: bytes=0-0` 并自动剥离 `oss-` 区域前缀）、eBay、PSA、slabx / JustTCG 及 AI 视觉核心凭证，支持页面覆盖优先级高于 `.env.local`、一键清除覆盖回退及分组连通性测试 |
| `/audit` | **审计回滚与人工锁中心** | `admin_ops.audit_logs` / `admin_ops.manual_overrides` | 全量变更前后 JSON Diff 查看与**单次一键回滚**；集中检索与单条/批量解锁字段覆盖锁 |
| `/help` | **图文用户帮助中心** | 内置结构化指南（`help-docs.ts`）+ 19 张实景截图（`public/help/*.png`） | 覆盖全站 13 大功能模块与 SOP/FAQ；支持全文关键词检索、4 大分类导航、可交互式截图区域标注（①②③④）、全屏 Lightbox 画廊、4 张业务架构/流程图、以及侧边栏底部「查看当前页面帮助」上下文精准直达（同步提供离线手册 `docs/USER_MANUAL.md`） |

---

## 4. 同源 `/api/v1/*` 契约映射（同时驱动 App/Web 线上与后台 WYSIWYG）

| 独立服务接口 | 对齐 App v3 原型路由 | 核心说明 |
| :--- | :--- | :--- |
| `GET /api/v1/sets` | `/api/catalog/sets` | 覆盖全部 8 大品牌；返回 3 分类映射（`special → expansion`）、`coverImageUrl`、`coverType`、`flagshipPriority`、`localImageCount`、`pricedCardCount`（自动过滤英文占位繁中名，管理态可选 `includeEmpty=1&includeAdminMeta=1`） |
| `GET /api/v1/cards` | `/api/catalog/cards` | 联查 3-Tier `card_price_summary`（仅 30 天内 `fresh` 新鲜价计入头价），支持 `price_desc/price_asc/number` 排序、罕贵度多选与双行参考价 |
| `GET /api/v1/sealed` | `/api/catalog/sealed` | **v2.6 新增原封卡盒查询接口**：支持 `sealedId`/`id`、`barcode`（EAN13/UPCA/EAN8）、`brand`、`lang`、`category`、`setId`/`setCode`、`q` 模糊/俗称搜索、`includeContents`（附盒内特典与关联单卡），返回 872 款原封卡盒详情、封膜标准、条码与 30 日 HKD 行情（后台维护通过 `PATCH /api/admin/sealed/[sealedId]`） |
| `GET /api/v1/search` | `/api/catalog/search` | 联查 `community_slang_entries` + `search_aliases` + `cards`，搜显分离，返回 `matchedAlias` / `didYouMean` / `autoCorrected` |
| `GET /api/v1/variants` | `/api/catalog/variants` | 变体列表与独立变体参考价（与基础卡严格隔离） |
| `GET /api/v1/price` | `/api/catalog/price` | **v2.6 升级 1:1 精确新鲜价格查询**：支持 `variantId`、返回 `freshnessStatus`（`fresh`/`stale`）与 `verifiedFreshToday`；查询指定机构+分值（如 `CGC 9`）时直接检索 30 天内新鲜 `daily_price_rollups`，查无该级成交严格返回 `null`，绝不回退冒用 `PSA 10` |
| `GET /api/v1/dev-market` | `/api/catalog/dev-market` | `1M/3M/6M/1Y/ALL` 真实曲线、近成交、`partner_hk_summary`（`>=2` 店匿名红线）、7 机构 `pop_by_agency`（防假零） |
| `GET /api/v1/grading-ev` | `/api/catalog/grading-ev` | 读 `agency_fee_schedules` + POP + 价格，计算 7 机构 HKD 送评 EV（`advisory_only: true`） |
| `GET /api/v1/related` | `/api/catalog?action=related` | **商品详情相关卡牌推荐（同角色 / 同系列，默认按市场价降序）**：支持 `cardId` / `cardName` / `cardNumber` / `setId` / `setCode` / `setName` / `language` / `limit`（默认 `8`，上限 `24`）/ `uiLang` 共 9 个参数与多步锚点回退；`sameCharacter` 基于 `cardName` 核心角色名提取 + 词边界校验 + `search_aliases` 跨语系种名扩展（按 `setId\|cardNumber` 去重），`sameSet` 返回同系列其他卡牌；两者默认统一按市场参考价从高到低排序（`reference_price_hkd DESC NULLS LAST`） |
| `GET /api/v1/image` | `/api/catalog/image` | **v2.6 双轨 4 级缓存媒体代理**：支持 `cardId` 与 **`sealedId`**，白名单前缀扩展至 **`cards/`、`sets/`、`sealed/`、`pack_covers/`、`symbols/`**；优先直读本机只读源 `CARD_INTEL_LOCAL_MEDIA_DIR`（`<2ms` 零 OSS 流量）→ 回退阿里云 OSS V4 私有桶签名拉取 → RAM + 磁盘缓存 |
| `POST /api/v1/ocr/recognize` | `/api/recognize-card` | **v2.6 双层 AI 视觉识卡 + 端侧快筛 + 原封卡盒识别接口**：① **Layer 1 端侧快筛（`<100ms` 零 Token）**：支持 `hints.ocrTextLines`、`hints.barcode`、`hints.visualFingerprint`（内置 `sealedVisualIndex.generated.json` 698 款原封盒 `64-bit dHash + 4×4 RGB` 视觉指纹）与 `hints.productForm: 'sealed_box'`，自动区分单卡与原封卡盒并直查 PG18；② **Layer 2 VLM 兜底**：按 `/ai-ocr` 配置执行多级 VLM 路由（8 大品牌）→ PG18 四级跨语系真库对齐；③ **无图直查与分页**：支持 `page` / `pageSize`（默认 10 张，上限 50）；④ **1:1 评级价格严格隔离**：按识别状态与具体机构+分数附带 30 天内新鲜 HKD 参考价（`freshnessStatus='fresh'`）；若指定评级壳（如 `CGC 9`）无该级新鲜成交，或识别状态为 `uncertain`/`failed`/`fallback`，`matchedPriceHKD` 与 `referencePriceHKD` 严格返回 `null`，绝不跨级冒用 `PSA 10`；全量原图与结果留存 `ocr_ops.ocr_recognition_logs`（单卡写 `matched_canonical_id`，卡盒写 `matched_sealed_id`） |
| `POST /api/v1/ocr/confirm` | `/api/recognize-card/confirm` | **用户确认 / 纠偏回流接口**：支持单卡（`user_confirmed_id`）与原封卡盒（`user_confirmed_sealed_id`）确认回写 |
| `POST /api/v1/telemetry/search-correction` | `/api/telemetry/search-correction` | 写入隔离 Schema `telemetry.search_correction_events` |

---

## 5. AI 视觉识卡、真库对齐处理与 OCR 纠偏数据飞轮

1. **识卡归口与模式分流**：
   - App 端（`CARD_INTEL_API_BASE_URL=http://127.0.0.1:3100`）不再持有任何 AI API Key，直接向卡库 `POST /api/v1/ocr/recognize` 发送压缩后的正/背面卡图与可选 `hints`。
   - **无图直查分支**：未上传图片但携带 `hints`（系列/编号）时跳过 VLM 直接毫秒级查 PG18 主卡库并返回分页候选（默认 `pageSize=10`，上限 `50`）。
2. **动态模型路由与评级壳提示词约束**：
   - 运营在 `/ai-ocr` 随时调整 6 种路由策略（OpenRouter / Gemini / Ollama）、兼容网关、推理参数、系统提示词与热修规则，并通过在线沙盒试跑后热生效。
   - 默认系统提示词明确要求：**评级壳（PSA/CGC/BGS 等）需以壳内卡面正文判定 `language`，不被顶部英文评级标签误导**，且对模糊/仅背面图执行防幻觉拒识。
3. **PG18 四级跨语系真库对齐与防误锁机制**（`ocr-recognize-core.ts` + `ocr-recognize.ts`）：
   - **系列解析（`resolveSetInCatalog`）**：按「特卡/代码精确匹配 → 双向系列名匹配（忽略末尾 `ex`/`V`/`expansion` 等后缀，如 `Mega Dream ex` ↔ `Mega Dream`）→ 分母唯一推断（弱信号）」顺序解析；前两步均支持**同语系优先、跨语系兜底**（优先匹配分母与发售年份），专治英文评级壳日版/繁中卡。
   - **四级查卡与综合评分**：
     - **P1（系列 + 编号精确查）**：接入**卡名冲突守卫（`shouldAcceptP1SetMatch`）**——当系列来自弱信号 `set_denominator_unique` 且 AI 已给出卡名时，剥离 `ex`/`GX`/`V`/`holo` 等通用后缀后校验核心卡名相似度（`<40` 即拒锁并清除错误系列上下文，防止如 `Team Rocket's Mewtwo ex #237/193` 误锁为英文 `PAL Bellibolt ex #237/193`）。
     - **P2（跨语系全局编号 + 综合打分）**：跨 `JP/EN/TC/SC` 检索相同卡号，按「核心卡名相似度 + 编号精确 + 双向系列名 + 年份一致 + 同语系加权」排序，高相关真卡稳定排 `#1`。
     - **P3（别名与纠偏直达）**：检索 `catalog.search_aliases`（优先 `OCR_FEEDBACK`，同语系优先并支持跨语系兜底）。
     - **P4（全文搜索兜底与提速短路）**：仅在未锁定高置信度精确单卡时运行 `queryV1Search`（支持跨语系回退与卡名核验）；当 P1/P2 已高分精确命中时直接短路跳过全库搜索，显著降低响应耗时，并自动过滤与主结果重复的无图 AI 原始候选。
   - **批量附带 30 天新鲜参考价与 1:1 评级价格隔离（`enrichOcrOutputWithMarketPrices`）**：有图识卡、Layer 1 端侧快筛与无图直查在返回前均联查 3-Tier `price_engine.card_price_summary`（仅 `freshness_status = 'fresh'`）与精确评级 rollup；若识别为指定评级壳（如 `CGC 9`、`BGS 9.5`）但 30 天内查无该机构＋该分值成交，或识别状态为 `uncertain` / `failed` / `fallback`，`matchedPriceHKD` 与 `referencePriceHKD` 一律严格返回 `null`，彻底杜绝跨级冒充 `PSA 10`。
   - **Layer 1 端侧快筛与原封卡盒识别**：内置 `web/src/lib/sealedVisualIndex.generated.json`（698 款盒图 `64-bit dHash + 4×4 RGB` 视觉指纹），支持 `hints.ocrTextLines`、`hints.barcode`（EAN13/UPCA/EAN8）与 `hints.visualFingerprint` 在 `<100ms` 零 Token 下完成单卡/原封卡盒分流与真库对齐，仅在未唯一命中时进入 Layer 2 VLM 路由。
4. **全量识别审计留存（原图 + AI 原文 + 双域查询结果）**：
   - 无论识别成功、待确认还是失败/降级，服务端均使用 `sharp` 将提交的正/背面图片自动旋转压缩为 `≤960px` WebP 归档至 `.ocr-log-images/YYYY-MM/`（通过管理员鉴权接口 `GET /api/admin/ocr/image` 安全读取），并在 `ocr_ops.ocr_recognition_logs` 中完整记录单卡 `matched_canonical_id` 或原封卡盒 `matched_sealed_id`、`inputImages`、`aiResponse`、`aiAttempts` 与 `catalogResult`。
5. **三栏人工审核与双域 `OCR_FEEDBACK` 纠偏飞轮**：
   - 卖家在 App 改选卡片或原封卡盒时触发 `POST /api/v1/ocr/confirm` 回写确认 ID；运营在 `/ocr` 展开三栏图文视图核对原图、AI 原文与候选列表，支持**同时检索单卡与原封卡盒**完成一键改判，并分别回流至 `catalog.search_aliases`（单卡）或 `catalog.sealed_product_aliases`（卡盒），**下一次识卡即可直接命中**。

---

## 6. 商品详情「同款卡牌」与「相关卡牌」支持与排序规则

面向 App 商品详情页（`MobileListingDetailScreen`）的两大关联推荐区块，卡库中台与主站交易库的职责边界及 `GET /api/v1/related` 处理逻辑如下：

1. **「同款卡牌」与「相关卡牌」数据分工**：
   - **同款卡牌**（展示其他卖家挂出的同一张卡牌在售商品）：挂单明细归属主站交易数据库 `public.*`（遵循物理隔离边界，不存放在卡库 6 Schema 中）；卡库提供全局唯一的 `canonical_id` 作为商品主卡锚点，并通过 `GET /api/v1/variants` 支撑同卡不同工艺变体信息。
   - **相关卡牌**（包含 **「同角色」** 与 **「同系列」** 两个横向推荐栏）：完全由卡库 `GET /api/v1/related` 实时驱动，返回 `anchorCardId`、`characterName`、`setId`、`setLabel`、`sameCharacter`、`sameSet`、`sameCharacterTotal`、`sameSetTotal`（及兼容字段 `cards`），响应缓存 `Cache-Control: public, max-age=60`。
2. **多参数锚点解析（兼容无 `cardId` 场景）**：
   - 优先使用 `cardId`（`canonical_id`）精确查询锚点卡；
   - 当商品尚未绑定 `cardId` 或未命中时，按 `setId/setCode + cardNumber/cardName` → `setName + cardNumber/cardName` → `cardName + cardNumber` → `cardName` 依次回退定位主卡与所属系列，并自动归一化 `language` 提示（`JP` / `EN` / `TC` / `SC`）。
3. **「同角色（`sameCharacter`）」提取、跨语系扩展与防误匹配规则**（`catalog-v1-core.ts` + `catalog-v1.ts`）：
   - **核心角色名提取（`extractCharacterBaseName`）**：以 `cardName` 包含的角色名相同为判定标准，自动剥离括号备注、Tag Team 副角色、多语种训练家/形态前缀（如 `Team Rocket's` / `火箭隊的` / `ロケット団の` / `Mega` / `Radiant` / `洗翠`）及机制后缀（如 `ex` / `VMAX` / `VSTAR` / `GX` / `☆`）。
   - **跨语系种名扩展**：PTCG 卡牌自动联动 `catalog.search_aliases`（`EN_SPECIES` / `OFFICIAL_TC_SPECIES` / `HK_LEGACY`，按 `national_dex` 关联）扩展同角色跨语系名称（例如 `<火箭隊的>超夢ex` 同步召回英文/繁中/日文 `Mewtwo` / `超夢` 卡牌）。
   - **严格词边界与去重隔离**：执行 `matchesCharacterBoundary` 词边界核验（防止 `Mew` 误匹配 `Mewtwo`、`ミュウ` 误匹配 `ミュウツー`），强制限定同品牌 `game_code`、排除自身锚点卡，并按 `setId|cardNumber` 去重，避免同一编号的多语重复卡挤占推荐位。
4. **默认排序规则（同角色 & 同系列统一按市场价从高到低）**：
   - SQL 查询层与内存精排层（`rankAndDedupeRelatedCards`）统一优先按 **市场参考价从高到低** 排序：`COALESCE(reference_price_hkd, primary_graded_hkd, raw_nm_hkd) DESC NULLS LAST`（有参考价的卡牌恒排在无价卡之前）；
   - 同价或均无参考价时的确定性次级排序：有卡图优先 → 罕贵度权重（`SAR/SIR > UR/HR/MUR/SEC/SP > SR > AR/IR ...`）→ 与锚点卡同语系优先 → 卡号升序（`cardNumber`）。
   - 运营在 `/prices` 刷新 `card_price_summary` 读模型后，App 商品详情页的相关卡牌排序即刻同步生效。
