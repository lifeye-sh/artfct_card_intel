# ARTFCT Card-Intel (`v2.6`) 反向交付工程師守則與架構紅線備忘錄

- 建立日期：2026-12-11
- 適用範圍：後續完成反向工具系統後，將本機已接入純淨真實四庫之 `artfct-card-intel`（`v2.6`，含 `migrations/0011..0013`）打包反向交付予後端工程師「金名有耳」時之強制檢查清單。
- 基準狀態：本機從未匯入工程師舊版備份包（如 `acp_20261211_061036.tar.gz`），全程直接掛載並灌入 ARTFCT 已驗證純淨四庫（PG18 共 `4,073,480` 行，`10/10` QA PASS）。

## 一、版本合併與數據備份紅線（嚴禁盲目覆蓋）

1. **禁止直接解壓覆蓋工程師新版安裝包**：
   - 工程師原版分支已由 `v2.5.2-20261211_140853` 推進至 `v2.5.7-20261211_171918`（及後續小版本）。
   - 合併時**必須透過 Git Diff 比對 `v2.5.2 -> v2.5.7+` 的增量改動**，選擇性合入不衝突的修補，**絕對禁止**直接用工程師 tarball 覆蓋本目錄，否則會抹除我們在 `v2.6` 完成的 `0011`–`0013` 遷移、872 款原封卡盒專庫、3-Tier 價格信任防線、端側 Layer-1 OCR 快篩與繁簡雙語架構。
2. **禁止匯入工程師舊版 `.acp` 數據備份包**：
   - 工程師隨附之 `acp_20261211_061036.tar.gz` 屬於 `0011..0013` 之前的舊 Schema 與舊卡圖映射（缺少 `catalog.sealed_*` 872 款原封卡盒、缺少 48 套英文系列繁中標題回填、且未剔除舊版單點髒價與錯誤卡圖封面）。
   - 反向交付給工程師時，**必須由我們這套純淨 PG18 實例（`/backups` 或 `pg_dump`）重新匯出最新 `.acp` 基準數據包**連同 `0001..0013+` 遷移一併交付。

## 二、介面語系雙向切換規範（香港繁中 ⇄ 內地工程師簡中）

1. **本機日常營運（Markus 預設）**：
   - `NEXT_PUBLIC_DEFAULT_ADMIN_LOCALE=zh-HK`（預設值），全站導覽列、表格、彈窗與按鈕自動以自然繁體中文呈現，右上角及側欄保留一鍵切換按鈕。
2. **反向交付工程師打包時**：
   - 只需在交付包之 `deploy/.env.prod.example`（或啟動環境變數）設定：
     ```env
     NEXT_PUBLIC_DEFAULT_ADMIN_LOCALE=zh-CN
     ```
   - 無需改動任何業務邏輯或維護兩套分叉源碼，工程師打開後台即為原生簡體中文，且隨時可一鍵切回繁體中文核對香港 App 顯示效果。

## 三、已鎖定四大核心架構對齊決策（反向交付時必須完整保留）

### 1. 圖片與阿里雲 OSS 雙軌架構
- **本機開發／內網預覽**：保留 `deploy/docker-compose.prod.yml` 唯讀掛載本機純淨 `media_cache` 至 `/data/local-media-origin:ro`，由 `/api/v1/image` 執行四層無縫回退（`local_cache -> local_origin -> oss_redirect -> SVG placeholder`），本機零 OSS 流量費即可秒開全部單卡、系列包裝與 872 款原封卡盒 WebP。
- **正式上雲與反向交付**：
  - 全量純淨 WebP（`sets/` + `cards/` + `sealed/`）一律透過 `rclone` 或阿里雲官方 `ossutil` 批次同步至正式 OSS Bucket（不經 Web 單張上傳）。
  - 後台 `/settings`（`admin_ops.integration_settings`）配妥阿里雲 OSS 金鑰後，專責處理日常營運增量補圖（`set_cover` / `card_art` / `sealed_cover`）熱更新直傳 OSS。
- **包裝圖鐵律**：擴充包（Booster）與構築牌組（Deck）封面只允許真實包裝／卡盒圖或中性官方系列標誌，**嚴禁**回退使用單卡卡面冒充系列封面；原封卡盒（`sealed_products`）嚴禁混用單卡圖。

### 2. OCR 雙層識卡架構（端側快篩 Layer 1 + 雲端／內網大模型 Layer 2）
- **Layer 1（App 端側零成本快篩 `<100ms`）**：
  - App 端以 iOS VisionKit / Android ML Kit 提取卡面／評級殼文字行（`hints.ocrTextLines`）、條碼（`hints.barcode`）及原封卡盒感知視覺指紋（`hints.visualFingerprint`：`64-bit dHash` + `4x4 RGB`，對齊 `web/src/lib/sealedVisualIndex.generated.json` 共 698 款盒圖指紋）。
  - 呼叫 `POST /api/v1/ocr/recognize` 時直接走 PG18 主庫與卡盒專庫精確對齊，並寫入 `ocr_ops.ocr_recognition_logs`（單卡寫入 `matched_canonical_id`，原封卡盒寫入 `matched_sealed_id`），納入 `/ocr` 後台統一審計與人工改判別名飛輪（單卡回流 `catalog.search_aliases`，卡盒回流 `catalog.sealed_product_aliases`）。
- **Layer 2（複雜卡／反光／異畫 VLM 兜底）**：
  - 僅在 Layer 1 未唯一命中（`uncertain` / `failed`）時上傳裁切卡圖走後台 `/ai-ocr` 統一管控之多模型路由鏈（`OpenRouter` / `Gemini Direct` / 內網 `Ollama`）。
- **評級價格一對一隔離鐵律（零跨級冒充）**：
  - 凡識別為指定評級殼（例如 `CGC 9`、`BGS 9.5`）或裸卡（`RAW`），`marketPrice.matchedPriceHKD` 與 `referencePriceHKD` **只允許回傳該機構＋該分數（或裸卡）30 天內真實新鮮行情**；若主庫暫無 `CGC 9` 成交紀錄，兩者必須嚴格回傳 `null`（後台顯示琥珀色「暫無 CGC 9 近期行情」），**絕對禁止**將 `PSA 10` 價格塞入 `referencePriceHKD` 誤導藏家。
  - 凡識別狀態為 `uncertain` / `failed` / `fallback`，`matchedPriceHKD` 與 `referencePriceHKD` 一律為 `null`。

### 3. 行情與 7 大評級機構 POP 採集源紅線
- **未獲官方配額前保持停用排程（`0013` 已鎖定）**：
  - `price_ebay_en_incremental`（需 eBay Production App Key）與 `pop_psa_official_quota`（PSA Public API 每日免費配額極低）在 `admin_ops.pipeline_sources` 必須保持 `schedule_enabled = FALSE`，避免產生假性斷流告警。
- **主力合規聚合源**：
  - 日版／亞洲單卡與 PSA 10 成交：`price_snkrdunk_daily`
  - 英文與多品牌基礎行情：`price_justtcg_licensed`
  - 評級數量 POP 分佈：`pop_gemtracker_path_a` + PSA 按需高優先級隊列（`psa_refresh_queue`）
- **嚴禁重啟已封禁髒源（`0011` 已鎖定）**：
  - **絕對禁止**重新啟用舊版 `catalog.market_snapshots`、`blended_index`、單點無成交支撐之 `catalog_market_index`，以及少於 2 間合作店鋪佐證之 `partner_store_index`。
  - 30 天新鮮度門檻（`freshness_status = 'fresh'`）與異畫／大師球獨立變體隔離（`COALESCE(variant_id, '') = ''`）不可放寬。
  - 後續新增歐美多機構評級成交源（如 PriceCharting / 130point / Alt），統一寫入 `price_engine.owned_external_sales` 與 `owned_external_chart_history`，經 `daily_price_rollups` 聚合後由 `refresh_card_price_summary()` 刷新。

### 4. 本機唯讀黃金基線保護
- 本機 SQLite 黃金發佈庫（`artfct-catalog-release/artfct_catalog.sqlite` 與 `05_price_engine/artfct_prices.sqlite`）永遠維持 `mode=ro` 唯讀，任何同步腳本（如 `sync_local_dbs.sh`）均只能透過 `:ro` 容器掛載或臨時快照讀取，嚴禁反向寫入或產生 WAL 鎖競爭。

## 四、對外交付文件範圍隔離與脫敏紅線（嚴禁夾帶內部／投資人資料）

- **嚴格按受眾隔離交付清單**：向後端工程師或任何外部協作者打包交付文件（尤其從 Obsidian `ARTFCT-hub` 匯出或挑選 `.md` / PDF 時），**絕對禁止**將 Markus 個人內部筆記、投資人簡報／Pitch Deck 素材、商業策略、財務規劃、Phase 2+ 內部構想儲備，或其他「非寫給工程師看」的內部檔案一併夾帶進去。
- **工程交付白名單原則**：對外交付予工程師時，**只限**提供該輪對接直接相關的技術規格、Schema／Migration 變更、API 契約、驗證腳本與脫敏後的工程守則，並在打包前逐一核對檔案清單，確保零內部策略與投資人文件外流。

