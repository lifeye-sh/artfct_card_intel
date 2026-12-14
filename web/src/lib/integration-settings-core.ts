import crypto from "node:crypto";

export type IntegrationCategory = "oss" | "ebay" | "psa" | "catalog_api" | "media_cache" | "ocr_ai" | "db_backup";

export interface IntegrationSettingDef {
  key: string;
  category: IntegrationCategory;
  label: string;
  description: string;
  isSecret: boolean;
  placeholder: string;
  defaultValue?: string;
}

export const INTEGRATION_SETTING_DEFS: readonly IntegrationSettingDef[] = [
  // 1. Aliyun OSS
  {
    key: "ALIYUN_OSS_ENDPOINT",
    category: "oss",
    label: "OSS Endpoint",
    description: "阿里云 OSS 区域访问域名（不含 https://），例如 oss-cn-hongkong.aliyuncs.com",
    isSecret: false,
    placeholder: "oss-cn-hongkong.aliyuncs.com",
  },
  {
    key: "ALIYUN_OSS_BUCKET",
    category: "oss",
    label: "OSS Bucket 名称",
    description: "私有媒体存储桶名称（存放系列封面与卡图 WebP）",
    isSecret: false,
    placeholder: "artfct-card-media",
  },
  {
    key: "ALIYUN_OSS_REGION",
    category: "oss",
    label: "OSS Region（V4 签名区）",
    description: "OSS V4 签名所用区域标识，如 cn-hongkong / cn-shenzhen / ap-southeast-1",
    isSecret: false,
    placeholder: "cn-hongkong",
  },
  {
    key: "ALIYUN_OSS_KEY_PREFIX",
    category: "oss",
    label: "OSS 对象目录前缀",
    description: "对象键统一前缀目录（留空则默认 media_cache）",
    isSecret: false,
    placeholder: "media_cache",
    defaultValue: "media_cache",
  },
  {
    key: "ALIYUN_OSS_ACCESS_KEY_ID",
    category: "oss",
    label: "OSS AccessKey ID",
    description: "建议使用仅具当前 Bucket 读写权限的 RAM 子账号 AK",
    isSecret: true,
    placeholder: "输入新的 AccessKey ID（留空保持不变）",
  },
  {
    key: "ALIYUN_OSS_ACCESS_KEY_SECRET",
    category: "oss",
    label: "OSS AccessKey Secret",
    description: "AES-256-GCM 静态加密存储，绝不回传前端或写入明文日志",
    isSecret: true,
    placeholder: "输入新的 AccessKey Secret（留空保持不变）",
  },
  {
    key: "CARD_INTEL_LOCAL_MEDIA_DIR",
    category: "media_cache",
    label: "本地媒体回退目录（可选）",
    description: "当 OSS 未命中时的本地磁盘兜底目录路径（可留空）",
    isSecret: false,
    placeholder: "例如 E:\\media_backup（可选）",
  },

  // 2. eBay Official API
  {
    key: "EBAY_CLIENT_ID",
    category: "ebay",
    label: "eBay App ID (Client ID)",
    description: "eBay Developer Production Client ID，用于 OAuth Client Credentials 换取令牌",
    isSecret: false,
    placeholder: "YourApp-Prod-xxxxxxxx-xxxxxxxx",
  },
  {
    key: "EBAY_CLIENT_SECRET",
    category: "ebay",
    label: "eBay Cert ID (Client Secret)",
    description: "eBay Production Client Secret（AES-256-GCM 加密存储）",
    isSecret: true,
    placeholder: "输入新的 Client Secret（留空保持不变）",
  },
  {
    key: "EBAY_OAUTH_TOKEN",
    category: "ebay",
    label: "eBay 直填 OAuth Token（可选）",
    description: "若已由外部刷新并直接提供有效 Bearer Token，可填此项优先使用",
    isSecret: true,
    placeholder: "输入直填 Bearer Token（可选，留空走 Client ID/Secret）",
  },

  // 3. PSA Official API
  {
    key: "PSA_API_TOKEN",
    category: "psa",
    label: "PSA Public API Bearer Token",
    description: "PSA 官方开发者账号颁发的 API Token，配合 api_quota_ledger 每日 90 次配额精准调度",
    isSecret: true,
    placeholder: "输入新的 PSA API Token（留空保持不变）",
  },

  // 4. Other 3rd-party Catalog & Pricing APIs
  {
    key: "SLABX_FEED_URL",
    category: "catalog_api",
    label: "slabx 主目录增量 Feed URL",
    description: "目录增量 JSON Feed 接口地址（保存后自动同步至 catalog_slabx_incremental 数据源）",
    isSecret: false,
    placeholder: "https://api.example.com/v1/catalog/incremental.json",
  },
  {
    key: "SLABX_API_KEY",
    category: "catalog_api",
    label: "slabx API Key（可选）",
    description: "请求 slabx Feed 时附带的 Bearer 鉴权密钥",
    isSecret: true,
    placeholder: "输入新的 slabx API Key（可选）",
  },
  {
    key: "JUSTTCG_API_KEY",
    category: "catalog_api",
    label: "JustTCG API Key（可选）",
    description: "用于第三方授权行情缓存与英文卡对照查询",
    isSecret: true,
    placeholder: "输入新的 JustTCG API Key（可选）",
  },

  // 5. AI Vision OCR (Card Recognition Service)
  {
    key: "OCR_PRIMARY_PROVIDER",
    category: "ocr_ai",
    label: "首选视觉路由策略",
    description: "控制多引擎调用顺序：openrouter_first / gemini_first / ollama_first / openrouter_only / gemini_only / ollama_only",
    isSecret: false,
    placeholder: "openrouter_first",
    defaultValue: "openrouter_first",
  },
  {
    key: "OPENROUTER_API_KEY",
    category: "ocr_ai",
    label: "OpenRouter API Key（Tier 1 主视觉识卡）",
    description: "卡库系统 `/api/v1/ocr/recognize` 首选多模型视觉路由密钥（AES-256-GCM 加密托管）",
    isSecret: true,
    placeholder: "输入 OpenRouter API Key（sk-or-v1-...）",
  },
  {
    key: "OPENROUTER_BASE_URL",
    category: "ocr_ai",
    label: "OpenRouter / OpenAI 兼容网关地址",
    description: "支持自定义 OpenAI Chat Completions 兼容视觉接口地址（默认 OpenRouter 官方端点）",
    isSecret: false,
    placeholder: "https://openrouter.ai/api/v1/chat/completions",
    defaultValue: "https://openrouter.ai/api/v1/chat/completions",
  },
  {
    key: "OPENROUTER_VISION_MODEL",
    category: "ocr_ai",
    label: "OpenRouter 首选视觉模型（可选）",
    description: "首选视觉模型标识（留空则按降级模型链顺序尝试）",
    isSecret: false,
    placeholder: "qwen/qwen3-vl-30b-a3b-instruct",
    defaultValue: "qwen/qwen3-vl-30b-a3b-instruct",
  },
  {
    key: "OPENROUTER_FALLBACK_MODELS",
    category: "ocr_ai",
    label: "OpenRouter 降级模型链",
    description: "逗号或换行分隔的备选视觉模型顺序，主模型失败时自动依次降级",
    isSecret: false,
    placeholder: "mistralai/mistral-small-3.2-24b-instruct, qwen/qwen2.5-vl-72b-instruct, openai/gpt-4o-mini",
    defaultValue: "mistralai/mistral-small-3.2-24b-instruct, qwen/qwen2.5-vl-72b-instruct, openai/gpt-4o-mini",
  },
  {
    key: "GEMINI_API_KEY",
    category: "ocr_ai",
    label: "Google Gemini API Key（Tier 2 直连兜底）",
    description: "直连 Google Gemini Structured Output 密钥（AES-256-GCM 加密托管）",
    isSecret: true,
    placeholder: "输入 Google Gemini API Key（AIza...）",
  },
  {
    key: "GEMINI_VISION_MODEL",
    category: "ocr_ai",
    label: "Gemini 直连视觉模型（可选）",
    description: "Tier 2 直连模型标识（默认 gemini-2.5-flash）",
    isSecret: false,
    placeholder: "gemini-2.5-flash",
    defaultValue: "gemini-2.5-flash",
  },
  {
    key: "OLLAMA_BASE_URL",
    category: "ocr_ai",
    label: "Ollama 服务地址",
    description: "本地或内网 Ollama 服务基地址（默认 http://127.0.0.1:11434，支持局域网 GPU 主机）",
    isSecret: false,
    placeholder: "http://127.0.0.1:11434",
    defaultValue: "http://127.0.0.1:11434",
  },
  {
    key: "OLLAMA_VISION_MODEL",
    category: "ocr_ai",
    label: "Ollama 视觉模型名称",
    description: "需支持多模态视觉输入的 Ollama 模型（例如 qwen2.5vl:7b / qwen3-vl:8b / llama3.2-vision:11b / minicpm-v）",
    isSecret: false,
    placeholder: "qwen2.5vl:7b",
  },
  {
    key: "OLLAMA_API_KEY",
    category: "ocr_ai",
    label: "Ollama API Key（可选）",
    description: "本机直连可留空；若经由反代鉴权网关或 Ollama Cloud 访问，则以 Bearer Token 附带（AES-256-GCM 加密）",
    isSecret: true,
    placeholder: "可选：反代鉴权或 Ollama Cloud Key（本机留空）",
  },
  {
    key: "OLLAMA_KEEP_ALIVE",
    category: "ocr_ai",
    label: "Ollama 显存驻留时长 (keep_alive)",
    description: "控制推理后模型在显存中的驻留时间（如 5m / 30m / 0；留空默认 5m）",
    isSecret: false,
    placeholder: "5m",
    defaultValue: "5m",
  },
  {
    key: "OCR_TEMPERATURE",
    category: "ocr_ai",
    label: "推理温度 (Temperature)",
    description: "控制输出随机性（0.0–1.0），卡面 OCR 建议保持 0.0–0.2 以抑制幻觉",
    isSecret: false,
    placeholder: "0.1",
    defaultValue: "0.1",
  },
  {
    key: "OCR_MAX_TOKENS",
    category: "ocr_ai",
    label: "最大输出 Token (max_tokens)",
    description: "单次识卡响应最大 token 数（128–2048，默认 768；Ollama 视觉模型保底 >=768 防截断）",
    isSecret: false,
    placeholder: "768",
    defaultValue: "768",
  },
  {
    key: "OCR_TIMEOUT_MS",
    category: "ocr_ai",
    label: "单次推理超时 (ms)",
    description: "视觉模型请求超时时间（3000–120000 毫秒；云端建议 12000，本地 Ollama 建议 25000–60000）",
    isSecret: false,
    placeholder: "12000",
    defaultValue: "12000",
  },
  {
    key: "OCR_COOLDOWN_MINUTES",
    category: "ocr_ai",
    label: "异常熔断冷却时长 (分钟)",
    description: "上游返回 401/402/429/5xx 后暂停调用的冷却时长（1–60 分钟，默认 10）",
    isSecret: false,
    placeholder: "10",
    defaultValue: "10",
  },
  {
    key: "OCR_MIN_CATALOG_CONFIDENCE",
    category: "ocr_ai",
    label: "候选模糊补全最低置信度",
    description: "低于该置信度时不做模糊搜索候选补全，避免误推荐热门卡（0.0–1.0，默认 0.45）",
    isSecret: false,
    placeholder: "0.45",
    defaultValue: "0.45",
  },
  {
    key: "OCR_SYSTEM_PROMPT",
    category: "ocr_ai",
    label: "系统提示词模板 (System Prompt)",
    description: "支持 {{hints}} 占位符注入用户提示；留空则使用卡库内置默认规则提示词",
    isSecret: false,
    placeholder: "留空使用内置默认提示词",
  },
  {
    key: "OCR_EXTRA_RULES",
    category: "ocr_ai",
    label: "补充热修规则 (Extra Rules)",
    description: "追加在系统提示词末尾的业务补充规则（例如新系列特例、防误判说明），无需改写主模板",
    isSecret: false,
    placeholder: "例如：6. 若卡面出现 SV9a 标记，优先识别为日文版熱風のアリーナ。",
  },
  {
    key: "OCR_USER_PROMPT",
    category: "ocr_ai",
    label: "用户消息提示词 (User Prompt)",
    description: "随卡图一起发送给视觉模型的用户指令文本",
    isSecret: false,
    placeholder: "Analyze the trading card image(s) and return the strict JSON object.",
    defaultValue: "Analyze the trading card image(s) and return the strict JSON object.",
  },
  // Pure-Database Backup & Off-site DR (db_backup)
  {
    key: "BACKUP_SCHEDULE_ENABLED",
    category: "db_backup",
    label: "每日定时全量备份开关",
    description: "开启后由独立 Worker 每日在指定时间自动执行 6-Schema 全量备份并清理过期副本（true / false）",
    isSecret: false,
    placeholder: "true",
    defaultValue: "true",
  },
  {
    key: "BACKUP_SCHEDULE_TIME",
    category: "db_backup",
    label: "每日定时备份时间 (Asia/Hong_Kong)",
    description: "24 小时制 HH:MM（默认 03:00 凌晨低峰）",
    isSecret: false,
    placeholder: "03:00",
    defaultValue: "03:00",
  },
  {
    key: "BACKUP_LOCAL_RETENTION_DAYS",
    category: "db_backup",
    label: "本地备份保留天数",
    description: "超过该天数的本地非 Pin 备份将被自动清理（1–3650，默认 7；始终保底留存最新 1 份）",
    isSecret: false,
    placeholder: "7",
    defaultValue: "7",
  },
  {
    key: "BACKUP_REMOTE_RETENTION_DAYS",
    category: "db_backup",
    label: "异地云端备份保留天数",
    description: "超过该天数的异地非 Pin 备份将被自动清理（1–3650，默认 30；始终保底留存最新 1 份）",
    isSecret: false,
    placeholder: "30",
    defaultValue: "30",
  },
  {
    key: "BACKUP_REMOTE_DRIVER",
    category: "db_backup",
    label: "异地私有对象存储驱动",
    description: "none（仅本地）| aliyun_oss（阿里云 OSS V4）| s3_compatible（Cloudflare R2 / AWS S3 / COS / MinIO）",
    isSecret: false,
    placeholder: "none",
    defaultValue: "none",
  },
  {
    key: "BACKUP_REMOTE_ENDPOINT",
    category: "db_backup",
    label: "异地存储 Endpoint URL",
    description: "必须使用私有读写专用桶 Endpoint（严禁与公开卡图桶混用）",
    isSecret: false,
    placeholder: "https://oss-cn-hongkong.aliyuncs.com",
  },
  {
    key: "BACKUP_REMOTE_REGION",
    category: "db_backup",
    label: "异地存储 Region",
    description: "阿里云填短 Region 如 cn-hongkong；R2 填 auto；AWS 填 us-east-1 等",
    isSecret: false,
    placeholder: "cn-hongkong",
    defaultValue: "auto",
  },
  {
    key: "BACKUP_REMOTE_BUCKET",
    category: "db_backup",
    label: "异地私有备份桶名称 (Bucket)",
    description: "仅用于存放加密数据库备份的独立私有桶",
    isSecret: false,
    placeholder: "artfct-card-intel-dr-private",
  },
  {
    key: "BACKUP_REMOTE_PREFIX",
    category: "db_backup",
    label: "桶内目录前缀 (Prefix)",
    description: "备份对象在异地桶内的统一前缀路径",
    isSecret: false,
    placeholder: "card-intel-db-backups",
    defaultValue: "card-intel-db-backups",
  },
  {
    key: "BACKUP_REMOTE_PATH_STYLE",
    category: "db_backup",
    label: "S3 路径风格 (Path-Style)",
    description: "auto（自动判断）| true（强制 Path-Style，适合 MinIO/自建）| false（Virtual-Hosted）",
    isSecret: false,
    placeholder: "auto",
    defaultValue: "auto",
  },
  {
    key: "BACKUP_REMOTE_ACCESS_KEY_ID",
    category: "db_backup",
    label: "异地存储 AccessKey ID",
    description: "仅授予私有备份桶读写删权限的最小权限凭据（AES-256-GCM 加密存储）",
    isSecret: true,
    placeholder: "输入 AccessKey ID",
  },
  {
    key: "BACKUP_REMOTE_ACCESS_KEY_SECRET",
    category: "db_backup",
    label: "异地存储 AccessKey Secret",
    description: "异地存储密钥（AES-256-GCM 加密存储，永不返回前端明文）",
    isSecret: true,
    placeholder: "输入 AccessKey Secret",
  },
  {
    key: "BACKUP_ENCRYPTION_PASSPHRASE",
    category: "db_backup",
    label: "异地灾备静态加密口令 (Recovery Passphrase)",
    description: "用于自动加密定时异地灾备包及密钥信封（>=6位）；请务必在密码管理器另行离线备份，原机损毁时凭此口令即可异地恢复",
    isSecret: true,
    placeholder: "输入高强度灾备恢复口令（>= 8 位）",
  },
] as const;

export const INTEGRATION_DEF_BY_KEY = new Map<string, IntegrationSettingDef>(
  INTEGRATION_SETTING_DEFS.map((d) => [d.key, d]),
);

const KEY_DERIVATION_PREFIX = "artfct-card-intel-settings-v1:";

export function deriveSettingsAesKey(masterSecret: string): Buffer {
  const clean = masterSecret.trim();
  if (!clean) {
    throw new Error("缺少加密主密钥（请配置 CARD_INTEL_SETTINGS_MASTER_KEY / CARD_INTEL_SESSION_SECRET / CARD_INTEL_ADMIN_PASSWORD）");
  }
  return crypto.createHash("sha256").update(`${KEY_DERIVATION_PREFIX}${clean}`, "utf8").digest();
}

export function encryptSecretValue(plaintext: string, masterSecret: string): string {
  const key = deriveSettingsAesKey(masterSecret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${ct.toString("base64")}`;
}

export function decryptSecretValue(encoded: string, masterSecret: string): string {
  const parts = encoded.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("不支持的密文格式");
  }
  const key = deriveSettingsAesKey(masterSecret);
  const iv = Buffer.from(parts[1], "base64");
  const tag = Buffer.from(parts[2], "base64");
  const ct = Buffer.from(parts[3], "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  return pt.toString("utf8");
}

export function maskSecretHint(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) {
    return `*** (${trimmed.length} chars)`;
  }
  return `${trimmed.slice(0, 4)}***${trimmed.slice(-4)}`;
}
