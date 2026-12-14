export type HelpCategory = "getting-started" | "catalog" | "market-ai" | "ops-dr";

export type HelpDiagramId =
  | "system-architecture"
  | "catalog-5-layers"
  | "ocr-flywheel"
  | "backup-dr-modes";

export interface HelpScreenshotHotspot {
  num: number;
  /** Percentage from left (0-100) */
  x: number;
  /** Percentage from top (0-100) */
  y: number;
  title: string;
  desc: string;
}

export interface HelpFigure {
  id: string;
  src: string;
  alt: string;
  caption: string;
  hotspots?: HelpScreenshotHotspot[];
}

export interface HelpStep {
  title: string;
  detail: string;
  uiPath?: string;
  result?: string;
}

export interface HelpCallout {
  tone: "info" | "tip" | "warning" | "danger";
  title: string;
  body: string;
}

export interface HelpTable {
  headers: string[];
  rows: string[][];
}

export interface HelpFaq {
  q: string;
  a: string;
}

export interface HelpSection {
  id: string;
  heading: string;
  paragraphs?: string[];
  bullets?: string[];
  steps?: HelpStep[];
  figure?: HelpFigure;
  table?: HelpTable;
  callout?: HelpCallout;
  diagram?: HelpDiagramId;
}

export interface HelpArticle {
  slug: string;
  category: HelpCategory;
  title: string;
  shortTitle: string;
  subtitle: string;
  route?: string;
  routeLabel?: string;
  readMinutes: number;
  audience: string[];
  badges: string[];
  summary: string;
  sections: HelpSection[];
  faqs?: HelpFaq[];
}

export interface HelpCategoryMeta {
  id: HelpCategory;
  label: string;
  description: string;
}

export const HELP_CATEGORIES: readonly HelpCategoryMeta[] = [
  {
    id: "getting-started",
    label: "一、快速入门与总览",
    description: "了解系统边界、安全红线、登录操作与每日巡检入口",
  },
  {
    id: "catalog",
    label: "二、图鉴与资产维护",
    description: "5 层所见即所得图鉴、单卡详情、基础字典、俗称词库与 OSS 媒体",
  },
  {
    id: "market-ai",
    label: "三、行情、评级与 AI 识卡",
    description: "合作店铺匿名行情、7 机构 POP/EV、VLM 模型提示词与 OCR 纠偏飞轮",
  },
  {
    id: "ops-dr",
    label: "四、采集、灾备与系统治理",
    description: "13 源合规采集编排、纯库备份与异地灾备、密钥配置、审计回滚与日常 SOP",
  },
];

export const HELP_ARTICLES: readonly HelpArticle[] = [
  {
    slug: "quick-start",
    category: "getting-started",
    title: "系统概览、登录认证与安全红线",
    shortTitle: "系统概览与快速上手",
    subtitle: "5 分钟掌握 ARTFCT 卡库中台的工作方式、核心安全机制与导航结构",
    route: "/",
    routeLabel: "前往数据健康总览",
    readMinutes: 4,
    audience: ["全部运营人员", "卡库管理员", "运维工程师"],
    badges: ["必读", "架构图解"],
    summary:
      "ARTFCT 卡库中台是独立部署的卡牌数据中枢（PostgreSQL 18 六大独立 Schema + Next.js 16 控制台 + Python 异步 Worker），与 ARTFCT App 共享同一套 /api/v1/* 读模型，后台修改即刻所见即所得同步线上。",
    sections: [
      {
        id: "architecture",
        heading: "1. 系统定位与物理隔离架构",
        paragraphs: [
          "卡库管理系统完全独立于主站交易库运行，仅读写 PostgreSQL 18 中的 6 个专属 Schema（catalog、price_engine、grading_intel、ocr_ops、telemetry、admin_ops）以及阿里云 OSS 私有媒体桶，绝不触碰主站用户与订单表。",
          "所有前端 App 与本后台的图鉴列表、俗称搜索、价格走势、7 机构 POP 与 AI 拍卡识别均同源驱动：运营在后台保存任意变更后，系统在事务内落库、写入审计快照、自动加人工覆盖锁并刷新缓存，无需发布代码即可即时生效。",
        ],
        diagram: "system-architecture",
      },
      {
        id: "login-and-shell",
        heading: "2. 登录系统与界面布局说明",
        paragraphs: [
          "系统采用极简内网管理员鉴权（HttpOnly HMAC Session Cookie）。首次访问任意后台路径时，系统会自动跳转至登录页，输入管理员账号与内网口令即可进入工作台。",
        ],
        figure: {
          id: "fig-login",
          src: "/help/01-login.png",
          alt: "ARTFCT 卡库 Web 管理系统登录页",
          caption: "图 1-1：内网管理员登录入口（口令由服务端环境变量托管，不在浏览器明文持久化）",
          hotspots: [
            {
              num: 1,
              x: 50,
              y: 44,
              title: "管理员账号输入框",
              desc: "默认自动填入系统配置的管理员账号（如 admin），支持修改。",
            },
            {
              num: 2,
              x: 50,
              y: 55,
              title: "内网登录口令",
              desc: "对应服务端 CARD_INTEL_ADMIN_PASSWORD，验证通过后下发 HttpOnly 安全 Cookie。",
            },
            {
              num: 3,
              x: 50,
              y: 66,
              title: "进入卡库工作台",
              desc: "登录成功后自动跳转回之前访问的业务页面或数据健康总览。",
            },
          ],
        },
        steps: [
          {
            title: "输入管理员账号与口令",
            detail: "在登录卡片填写管理员账号与内网口令，点击「进入卡库工作台」。",
            uiPath: "/login → 进入卡库工作台",
            result: "进入主控制台，左侧固定导航栏按「总览 / 图鉴与资产维护 / 引擎与运维治理」分组展示全部模块。",
          },
          {
            title: "切换浅色/深色主题与退出登录",
            detail: "左侧导航栏最底部展示当前登录账号，点击月亮/太阳图标可即时切换深浅主题，点击右侧退出图标可销毁当前会话。",
            uiPath: "左侧边栏底部 → 主题切换 / 退出登录",
          },
        ],
      },
      {
        id: "safety-guardrails",
        heading: "3. 编辑安全三件套与合规红线（务必知晓）",
        table: {
          headers: ["安全机制", "生效范围", "日常操作中的实际意义"],
          rows: [
            [
              "前后 JSON 快照审计 + 一键回滚",
              "所有后台增删改操作",
              "误改卡名、错删别名或改错参数时，前往「审计回滚与锁 (/audit)」即可一键还原到变更前状态。",
            ],
            [
              "字段级人工覆盖锁",
              "卡面信息、系列封面、人工上传图",
              "后台改过的字段自动加锁，后续外部自动采集或 locked_merge 合库默认跳过锁定字段，不会覆盖心血。",
            ],
            [
              "业务与合规硬红线",
              "行情 / POP / 采集源",
              "合作店匿名展示强制 ≥2 家店；POP 非 available 禁止写假 0；EV 强标 advisory_only；403/429 严格合规退避熔断。",
            ],
          ],
        },
        callout: {
          tone: "warning",
          title: "安全提醒：严禁在群聊或日志中传播明文密钥与灾备口令",
          body: "系统内所有第三方 API Key、OSS AK/SK 均采用 AES-256-GCM 静态加密存储；异地灾备加密口令仅在单次执行时使用且不落明文库，请通过公司密码管理器妥善保管。",
        },
      },
    ],
  },

  {
    slug: "health-dashboard",
    category: "getting-started",
    title: "数据健康总览与每日巡检",
    shortTitle: "数据健康总览",
    subtitle: "一屏掌握 235 万行卡库资产规模、缺图预警、行情覆盖率、搜索热词与配额状态",
    route: "/",
    routeLabel: "打开数据健康总览",
    readMinutes: 3,
    audience: ["日常运营", "数据负责人"],
    badges: ["每日首看"],
    summary:
      "数据健康总览（/）汇总 6 大 Schema 的核心健康指标，帮助运营在 1 分钟内发现缺封面系列、行情覆盖率下降、高频零结果搜索词及外部 API 配额异常。",
    sections: [
      {
        id: "dashboard-overview",
        heading: "1. 看板核心区域图解",
        figure: {
          id: "fig-dashboard",
          src: "/help/02-dashboard.png",
          alt: "数据健康总览页面截图",
          caption: "图 2-1：数据健康总览首页，支持点击预警卡片直达对应修复页面",
          hotspots: [
            {
              num: 1,
              x: 10,
              y: 45,
              title: "左侧全局导航栏",
              desc: "集中切换图鉴维护、媒体、行情、评级、AI 识卡、采集、备份灾备与帮助中心。",
            },
            {
              num: 2,
              x: 56,
              y: 22,
              title: "资产规模与核心 KPI 卡片",
              desc: "实时统计总卡牌数、系列数、变体数、价格覆盖率与缺失封面系列数。",
            },
            {
              num: 3,
              x: 84,
              y: 11,
              title: "快捷刷新与行情读模型更新",
              desc: "可一键触发 card_price_summary 物化刷新，确保前端参考价为最新汇总。",
            },
            {
              num: 4,
              x: 56,
              y: 66,
              title: "零结果热词 / 配额 / 最近审计流",
              desc: "一眼识别用户搜不到的热门俗称、PSA 每日剩余配额以及最近后台变更动态。",
            },
          ],
        },
      },
      {
        id: "daily-check",
        heading: "2. 推荐每日 3 分钟巡检步骤",
        steps: [
          {
            title: "核对卡库总量与价格读模型覆盖率",
            detail: "查看顶部 KPI 卡片中的卡牌总数与带参考价占比；若刚完成大规模行情入库，点击刷新价格汇总。",
            uiPath: "/ → 顶部 KPI 区",
          },
          {
            title: "处理缺失系列封面预警",
            detail: "当卡片提示仍有缺失官方包封的系列时，直接跳转至「OSS 媒体中心 (/media)」按队列批量补齐。",
            uiPath: "/ → 缺失封面预警 → /media",
          },
          {
            title: "查看零结果热词 Top 10 与 PSA 配额余量",
            detail: "发现高频零结果俗称，前往「俗称与零结果飞轮 (/catalog/aliases)」一键转正；关注 PSA 剩余配额防止队列堆积。",
            uiPath: "/ → 零结果热词 / PSA 配额区",
          },
        ],
      },
    ],
  },

  {
    slug: "catalog-wysiwyg",
    category: "catalog",
    title: "5 层图鉴所见即所得工作台",
    shortTitle: "图鉴所见即所得",
    subtitle: "与 ARTFCT App 1:1 同构的 5 层图鉴浏览、三视图切换、系列封面直传与批量编辑",
    route: "/catalog",
    routeLabel: "前往 5 层图鉴工作台",
    readMinutes: 6,
    audience: ["图鉴运营", "内容编辑"],
    badges: ["核心主台", "5 层结构"],
    summary:
      "图鉴工作台（/catalog）完整复刻 App 端 5 层浏览层次，支持在「App 手机端视口 / Web 宽屏 / 批量表格」三视图间自由切换，原地修改系列名称、置顶权重、拖拽上传包封，或对整套卡牌批量改属性。",
    sections: [
      {
        id: "five-layer-model",
        heading: "1. 5 层图鉴层级结构一览",
        diagram: "catalog-5-layers",
      },
      {
        id: "workspace-screenshot",
        heading: "2. 主工作台界面分区图解",
        figure: {
          id: "fig-catalog",
          src: "/help/03-catalog-wysiwyg.png",
          alt: "5 层图鉴所见即所得工作台截图",
          caption: "图 3-1：图鉴 WYSIWYG 主工作台（左侧实时还原 App/Web 呈现，右侧展开编辑抽屉）",
          hotspots: [
            {
              num: 1,
              x: 42,
              y: 12,
              title: "Level 1 品牌/语系切换与全局俗称搜索框",
              desc: "支持 PTCG (JP/EN/SC/TC)、OPCG (JP/EN) 切换；搜索框可实测港台俗称与错拼纠偏效果。",
            },
            {
              num: 2,
              x: 82,
              y: 12,
              title: "三视图切换与语系预览",
              desc: "在「App 手机框 (375/390/430) / Web 宽屏 / 批量表格」间切换，并可切换繁中/EN/JA/简中视角。",
            },
            {
              num: 3,
              x: 50,
              y: 34,
              title: "Level 2 世代条 & Level 3 系列封面横向条",
              desc: "点击世代与分类（补充包/牌组/特典）筛选系列，选中系列即可在右侧抽屉原地改名、调权重与换封面。",
            },
            {
              num: 4,
              x: 46,
              y: 70,
              title: "Level 4 系列内卡牌图鉴网格",
              desc: "默认按价格高→低排序，直显 PSA 10 / RAW 双行 HKD 参考价；点击任意卡牌进入 Level 5 单卡详情。",
            },
          ],
        },
      },
      {
        id: "common-ops",
        heading: "3. 高频操作步骤",
        steps: [
          {
            title: "调整系列置顶顺位或上传官方包封",
            detail:
              "在 Level 3 系列条中点击目标系列，打开右侧系列编辑抽屉：修改多语种名称或调整 flagship_priority（数值越大越靠前），或直接拖拽 PNG/JPG/WebP 封面图上传。",
            uiPath: "/catalog → 选中系列 → 右侧抽屉保存",
            result: "服务端自动用 sharp 转高质 WebP、归档旧图、置 cover_type='pack' 并加锁，左侧系列条立即重排换图。",
          },
          {
            title: "检验港台俗称搜索并原地补词",
            detail: "在顶部跨语种搜索框输入玩家常搜俗称（如「梵高皮」「喷火龙」），查看命中的 matchedAlias 或纠偏提示；如发现漏词，点击原地「+ 补入俗称」。",
            uiPath: "/catalog → 顶部搜索框",
          },
          {
            title: "切换到批量表格视图改罕贵度 / 卡种或导出 CSV",
            detail: "点击右上角切换至「批量表格视图」，勾选多张卡牌后可批量修改罕贵度（如 SAR）、卡种（如 Pokemon）或归属系列，也可快速导出当前系列 CSV。",
            uiPath: "/catalog → 批量表格视图 → 勾选批量应用",
          },
        ],
        callout: {
          tone: "tip",
          title: "如何以纯净用户视角验收页面？",
          body: "在工具栏关闭「运营标注叠加层」并切到「App 手机框（390px）」与「繁中 (zh-HK)」，看到的画面与真实线上 App 图鉴 1:1 一致。",
        },
      },
    ],
  },

  {
    slug: "card-detail",
    category: "catalog",
    title: "单卡图鉴详情与 4-Tab 原地维护",
    shortTitle: "单卡详情维护",
    subtitle: "左侧 1:1 App 单卡预览联动右侧 4-Tab 编辑面板：改图、变体、别名、离群价与 7 机构 POP",
    route: "/catalog",
    routeLabel: "从图鉴进入单卡详情",
    readMinutes: 4,
    audience: ["图鉴运营", "行情专员"],
    badges: ["Level 5", "血缘追溯"],
    summary:
      "在图鉴网格点击任意卡牌进入 Level 5 单卡详情页（/catalog/cards/[canonicalId]）。左侧实时呈现线上 App 完整单卡界面，右侧提供 4 个原地维护页签及数据批次血缘面板。",
    sections: [
      {
        id: "card-detail-view",
        heading: "1. 单卡工作台左右联动视图",
        figure: {
          id: "fig-card-detail",
          src: "/help/04-card-detail.png",
          alt: "单卡图鉴详情所见即所得工作台截图",
          caption: "图 4-1：Level 5 单卡详情页（左：App 1:1 实时预览含价格曲线与 POP；右：4-Tab 维护面板）",
          hotspots: [
            {
              num: 1,
              x: 34,
              y: 35,
              title: "左侧 1:1 App 单卡实时预览",
              desc: "完整展示卡图、工艺变体条、多语名、1M–ALL 走势图、合作店均价、7 机构 POP 矩阵与 EV 试算卡。",
            },
            {
              num: 2,
              x: 72,
              y: 16,
              title: "右侧 4-Tab 原地维护切换栏",
              desc: "涵盖「基础与换图 / 工艺变体 / 关联别名与俗称 / 离群价与 7 机构 POP 快修」。",
            },
            {
              num: 3,
              x: 72,
              y: 52,
              title: "字段表单与直传卡图区",
              desc: "保存即刻加字段级人工覆盖锁，左侧预览图与数值实时联动刷新。",
            },
          ],
        },
      },
      {
        id: "four-tabs",
        heading: "2. 右侧 4 个维护页签详解",
        table: {
          headers: ["Tab 页签", "可维护内容", "典型使用场景"],
          rows: [
            [
              "Tab 1 · 基础与换图",
              "中/英/日/繁多语名称、卡号、罕贵度、卡种、拖拽上传高清正卡图",
              "修复错译卡名、替换模糊卡图或补齐缺图卡片",
            ],
            [
              "Tab 2 · 工艺变体",
              "新增/编辑/删除变体（如 Master Ball、Holo、Reverse），支持按变体上传专属卡图",
              "同一编号存在大师球/精灵球/异画工艺时拆分开显",
            ],
            [
              "Tab 3 · 关联别名与俗称",
              "查看该卡已绑定的标准别名与港台俗称，支持原地新增/删除别名",
              "补入某张热门卡的特定外号或旧港译名称",
            ],
            [
              "Tab 4 · 离群与 POP 快修",
              "勾选单卡异常成交标定 is_outlier，快速校对 7 机构 POP 数值",
              "发现某笔异常低价/高价拉偏走势图，或需手工纠偏单卡 POP",
            ],
          ],
        },
        callout: {
          tone: "info",
          title: "页面底部提供「单卡批次血缘面板」",
          body: "若怀疑某张卡的字段是被哪次采集或迁移写入，可向下滚动查看血缘面板，定位来源批次 ID 后到采集中心精准追溯或回滚。",
        },
      },
    ],
  },

  {
    slug: "games-and-aliases",
    category: "catalog",
    title: "基础字典与俗称零结果飞轮",
    shortTitle: "字典与俗称飞轮",
    subtitle: "维护游戏、罕贵度、世代与工艺字典，并将用户搜不到的高频热词一键转为可搜索俗称",
    route: "/catalog/games",
    routeLabel: "前往基础字典管理",
    readMinutes: 5,
    audience: ["图鉴运营", "搜索运营"],
    badges: ["搜索优化", "零结果闭环"],
    summary:
      "「基础字典 (/catalog/games)」控制整个图鉴的顶层分类与筛选维度；「俗称与零结果飞轮 (/catalog/aliases)」负责提升跨语种与港台玩家口语搜索命中率，形成「用户搜不到 → 埋点捕获 → 一键转俗称 → 立即可搜」的数据闭环。",
    sections: [
      {
        id: "games-taxonomy",
        heading: "1. 基础字典管理（/catalog/games）",
        paragraphs: [
          "包含「游戏」「罕贵度」「世代字典」「工艺变体字典」4 个页签。任意字典修改并保存后，将立即同步到 /catalog 图鉴工作台的世代横向条、罕贵度筛选器与变体下拉框中。",
        ],
        figure: {
          id: "fig-games",
          src: "/help/05-games-taxonomy.png",
          alt: "基础字典管理页面截图",
          caption: "图 5-1：基础字典管理（4 页签维护游戏启停、罕贵度排序、世代条文案与工艺变体）",
          hotspots: [
            {
              num: 1,
              x: 34,
              y: 16,
              title: "4 大字典切换页签",
              desc: "分别管理游戏 (games)、罕贵度 (rarities)、世代字典 (eras) 与工艺变体字典 (variants)。",
            },
            {
              num: 2,
              x: 56,
              y: 44,
              title: "行内编辑与排序控制",
              desc: "支持修改显示名、多语文案、启用开关及排序权重，立即联动前端图鉴。",
            },
          ],
        },
      },
      {
        id: "aliases-flywheel",
        heading: "2. 俗称词典与零结果飞轮（/catalog/aliases）",
        figure: {
          id: "fig-aliases",
          src: "/help/06-aliases-slang.png",
          alt: "搜索别名、民间俗称与零结果飞轮截图",
          caption: "图 5-2：俗称与零结果飞轮（民间俗称 / 标准别名表 / 零结果纠偏飞轮三合一）",
          hotspots: [
            {
              num: 1,
              x: 36,
              y: 16,
              title: "3 大词库页签",
              desc: "Tab 1 民间俗称词典（港台热词）；Tab 2 标准别名表（含 OCR_FEEDBACK）；Tab 3 零结果/纠偏飞轮。",
            },
            {
              num: 2,
              x: 56,
              y: 30,
              title: "快速新增俗称条目表单",
              desc: "输入 slang_id、标准名、逗号分隔的俗称词以及可选绑定的 canonical_id，保存即生效。",
            },
            {
              num: 3,
              x: 78,
              y: 11,
              title: "JSON / 同义词导出工具",
              desc: "支持导出民间俗称 JSON 或 Meilisearch 同义词格式，便于跨系统复用。",
            },
          ],
        },
        steps: [
          {
            title: "巡检「零结果/纠偏飞轮」高频词",
            detail: "切换到第 3 个页签，系统会按频次列出 App 端触发零结果或用户手动改选的真实搜索词。",
            uiPath: "/catalog/aliases → 零结果/纠偏飞轮",
          },
          {
            title: "一键转为民间俗称或标准别名",
            detail: "针对有效卡牌口语词（如港台简称、错别字习惯），点击「一键转俗称」补全标准名并提交。",
            uiPath: "/catalog/aliases → 一键转俗称 → 提交",
            result: "立即写入 community_slang_entries，前往 /catalog 顶部搜索框实测可立刻搜出对应卡牌。",
          },
        ],
      },
    ],
  },

  {
    slug: "media-center",
    category: "catalog",
    title: "OSS 媒体资产中心",
    shortTitle: "OSS 媒体中心",
    subtitle: "批量补齐缺失系列封面与缺图卡牌，自动转高质 WebP、归档旧版本并支持一键回滚",
    route: "/media",
    routeLabel: "前往 OSS 媒体中心",
    readMinutes: 4,
    audience: ["图鉴运营", "美工/素材专员"],
    badges: ["自动 WebP", "_archive 归档"],
    summary:
      "OSS 媒体中心（/media）采用「RAM → 本地磁盘 → 阿里云 OSS V4 私有桶 → 本地回退目录」四级代理机制，专治缺失系列包封、缺卡图以及以卡面图兜底（card-art）待升级的媒体资产。",
    sections: [
      {
        id: "media-ui",
        heading: "1. 媒体队列与批量上传图解",
        figure: {
          id: "fig-media",
          src: "/help/07-media-center.png",
          alt: "OSS 媒体资产中心页面截图",
          caption: "图 6-1：OSS 媒体资产中心（三大待补齐队列 + 批量文件名自动匹配上传）",
          hotspots: [
            {
              num: 1,
              x: 78,
              y: 12,
              title: "批量选图自动按文件名匹配上传",
              desc: "一次可选多张 PNG/JPG/WebP，系统按文件名中的 set_code 或 canonical_id 自动匹配并批量转码入库。",
            },
            {
              num: 2,
              x: 36,
              y: 26,
              title: "三大待办队列切换",
              desc: "「缺失系列封面」「缺失卡图」「card-art 待升级官方包封」三队列清晰拆分工作量。",
            },
            {
              num: 3,
              x: 56,
              y: 56,
              title: "单条直传与归档历史恢复",
              desc: "列表内可直接为单套系列或单张卡上传新图，若传错可从 _archive/{timestamp}/ 一键恢复旧版。",
            },
          ],
        },
      },
      {
        id: "batch-upload-guide",
        heading: "2. 批量补图标准操作步骤",
        steps: [
          {
            title: "按规范命名本地图片素材",
            detail: "系列包封建议直接以系列编码命名（如 SV2a.png、OP05.jpg），单卡图以 canonical_id 命名，支持 PNG/JPG/WebP。",
          },
          {
            title: "点击右上角「批量选图自动按文件名匹配上传」",
            detail: "选择本地文件夹内的多张图片，系统自动预览匹配命中的系列或卡牌清单并逐张上传。",
            uiPath: "/media → 批量选图自动按文件名匹配上传",
            result: "服务端使用 sharp 自动转为高清 WebP，原旧图自动归档至 _archive/ 目录，同时对封面/卡图路径自动加人工覆盖锁。",
          },
          {
            title: "核验预览或恢复误传旧图",
            detail: "上传完毕后可在列表立即看到新 WebP 缩略图；如发现误传，展开该条目的归档记录点击恢复即可无损还原。",
            uiPath: "/media → 对应条目 → 归档恢复",
          },
        ],
      },
    ],
  },

  {
    slug: "prices-and-stores",
    category: "market-ai",
    title: "行情引擎与合作实体店管理",
    shortTitle: "行情与合作店铺",
    subtitle: "刷新参考价物化读模型、录入合作店匿名实单、标定离群成交与维护每日 HKD 汇率",
    route: "/prices",
    routeLabel: "前往行情与合作店铺",
    readMinutes: 5,
    audience: ["行情分析师", "BD/合作店运营"],
    badges: ["≥2 店匿名红线", "每日汇率"],
    summary:
      "行情中心（/prices）统一管理全库参考价汇总（card_price_summary）、香港合作实体店真实成交、外部平台离群值清洗、跨平台映射及每日对港币（HKD）汇率。",
    sections: [
      {
        id: "prices-ui",
        heading: "1. 行情与合作店铺 5 页签概览",
        figure: {
          id: "fig-prices",
          src: "/help/08-prices-stores.png",
          alt: "行情引擎与合作实体店管理页面截图",
          caption: "图 7-1：行情与合作店铺中心（右上角支持一键刷新全库参考价物化读模型）",
          hotspots: [
            {
              num: 1,
              x: 84,
              y: 12,
              title: "一键刷新参考价读模型",
              desc: "执行 refresh_card_price_summary()，将最新外部成交、合作店实单与汇率重新聚合成全库 HKD 参考价。",
            },
            {
              num: 2,
              x: 45,
              y: 19,
              title: "5 大核心业务页签",
              desc: "读模型与匿名红线 / 合作实体店与速记实单 / 外部成交 Outlier 标定 / 外部平台映射 / 每日汇率 (HKD)。",
            },
            {
              num: 3,
              x: 56,
              y: 52,
              title: "覆盖度与匿名红线实时监控",
              desc: "实时检查哪些卡牌已满足 ≥2 家不同合作店贡献条件，避免单店价格泄露商业隐私。",
            },
          ],
        },
      },
      {
        id: "partner-store-redline",
        heading: "2. 合作实体店匿名红线与操作要点",
        callout: {
          tone: "danger",
          title: "合规红线：合作店均价强制 ≥ 2 家独立店铺聚合展示",
          body: "对外接口与 App 仅在某张卡牌的 contributing_stores_count ≥ 2 时才聚合展示「合作店均价」，且绝不对外暴露具体店铺名称；业务导出时也只允许导出单向脱敏的 store_hash。",
        },
        steps: [
          {
            title: "维护合作店铺与速记实单 / CSV 导入",
            detail: "在「合作实体店与速记实单」页签先建档合作店，再通过快捷表单或 CSV 批量导入成交价、品相/评级与成交时间。",
            uiPath: "/prices → 合作实体店与速记实单",
          },
          {
            title: "清洗外部离群成交（Outlier）",
            detail: "进入「外部成交 Outlier 标定」，筛选明显偏离市场均价的假拍/错标成交记录并勾选 Outlier，避免拉歪走势曲线。",
            uiPath: "/prices → 外部成交 Outlier 标定",
          },
          {
            title: "维护汇率并触发读模型刷新",
            detail: "核对「每日汇率 (HKD)」中 USD/JPY/CNY/TWD 对 HKD 汇率无误后，点击右上角「一键刷新参考价读模型」。",
            uiPath: "/prices → 每日汇率 (HKD) → 一键刷新参考价读模型",
            result: "图鉴列表与单卡详情页的 PSA 10 / RAW 港币参考价同步更新。",
          },
        ],
      },
    ],
  },

  {
    slug: "grading-pop-ev",
    category: "market-ai",
    title: "7 大机构评级 POP 与送评 EV 运维",
    shortTitle: "7 机构 POP / EV",
    subtitle: "配置 PSA / BGS / CGC / TAG / ACE / ARS / GEA 费率标准、防假零 POP 快照与 PSA 配额",
    route: "/grading",
    routeLabel: "前往 7 机构 POP / EV",
    readMinutes: 4,
    audience: ["评级业务运营", "数据分析师"],
    badges: ["7 机构 34 级", "防假零"],
    summary:
      "评级与 EV 中心（/grading）掌管 7 大评级机构的等级标准、香港送评费率表、送评期望收益（EV）在线试算检验器、防假零 POP 快照以及 PSA 每日 API 配额账本。",
    sections: [
      {
        id: "grading-ui",
        heading: "1. 评级与 EV 工作台界面图解",
        figure: {
          id: "fig-grading",
          src: "/help/09-grading-pop-ev.png",
          alt: "7 大机构评级 POP 与送评 EV 运维页面截图",
          caption: "图 8-1：7 机构 POP 与 EV 运维中心（支持可视化维护 HK 送评费率并即时试算单卡 EV）",
          hotspots: [
            {
              num: 1,
              x: 42,
              y: 19,
              title: "4 大评级维护页签",
              desc: "7 机构 HK EV 费率表 / 7 机构 34 级标准 / POP 快照（防假零） / PSA 刷新队列与配额。",
            },
            {
              num: 2,
              x: 56,
              y: 50,
              title: "香港送评费率配置与 EV 试算器",
              desc: "可调整各机构档位费用、保险、运费与周期，并输入任意卡号试算送评期望收益。",
            },
            {
              num: 3,
              x: 78,
              y: 12,
              title: "直达 POP 采集编排",
              desc: "如需手动触发 PSA/CGC/ARS/GEA 等 POP 采集任务，点击右上角快捷按钮跳转 /pipelines。",
            },
          ],
        },
      },
      {
        id: "grading-rules",
        heading: "2. POP 与 EV 核心业务规则",
        bullets: [
          "防假零原则：当某机构该卡尚未抓取或无公开数据时，状态必须标记为 unavailable/pending 且数值留空，严禁写入虚假的 0 误导收藏家判断稀缺度。",
          "EV 仅供参考红线：所有送评 EV 计算结果均强制附带 advisory_only: true，App 端明确提示仅供参考、不构成投资承诺。",
          "PSA 配额治理：PSA 官方 API 每日配额有限（默认 90 次/日），可在「PSA 刷新队列与配额」中将高热度旗舰卡提权优先抓取。",
        ],
      },
    ],
  },

  {
    slug: "ai-ocr-flywheel",
    category: "market-ai",
    title: "AI 识卡配置、提示词维护与 OCR 纠偏飞轮",
    shortTitle: "AI 识卡与 OCR 纠偏",
    subtitle: "动态编排 OpenRouter / Gemini / 本地 Ollama 模型链、热修提示词，并通过人工改判反哺识卡准确率",
    route: "/ai-ocr",
    routeLabel: "前往 AI 识卡与提示词",
    readMinutes: 6,
    audience: ["AI 运营", "图鉴审核员", "技术支持"],
    badges: ["实时沙盒", "分页 10 张", "纠偏飞轮"],
    summary:
      "卡库中台统一承接 App 端识卡请求（POST /api/v1/ocr/recognize，支持分页且默认每页最多返回 10 张候选）。运营在 /ai-ocr 调优模型与提示词、在 /ocr 审核改判低置信度日志并一键写入 OCR_FEEDBACK 别名，持续提升识卡命中率。",
    sections: [
      {
        id: "flywheel-diagram",
        heading: "1. AI 识卡与纠偏数据飞轮全链路",
        diagram: "ocr-flywheel",
      },
      {
        id: "ocr-pipeline-rules",
        heading: "2. 识卡处理机制：跨语系防误锁对齐与原图留存",
        paragraphs: [
          "卡库中台在执行 POST /api/v1/ocr/recognize 时内置了完整的防误锁对齐与全链路审计机制：所有提交的正/背面卡图都会自动按 EXIF 旋转压缩为 ≤960px WebP 留存（即便识别失败或降级也会保留原图），并完整记录 AI 原始返回原文、失败尝试与 PG18 候选查询明细。",
        ],
        table: {
          headers: ["处理阶段", "核心策略", "解决的典型问题"],
          rows: [
            [
              "系列解析（跨语系兜底）",
              "代码精确 → 双向系列名（忽略末尾 ex/V 等后缀）→ 分母唯一推断；前两步均支持同语系优先、跨语系兜底",
              "PSA/CGC 英文评级壳上的日版/繁中卡（如 Mega Dream ex → m2a JP）不再因语系误判漏匹配",
            ],
            [
              "P1 弱信号卡名冲突守卫",
              "当系列仅由分母唯一猜出时，剥离 ex/GX/V/holo 等通用词并核对核心卡名相似度（<40 拒锁）",
              "防止同分母错卡盲锁（如 Team Rocket's Mewtwo ex #237/193 误锁为英文 PAL Bellibolt ex）",
            ],
            [
              "P2–P4 综合打分与提速短路",
              "跨语系按「卡名 + 编号 + 系列名 + 年份 + 语系」联合打分；高分精确命中后跳过耗时全库搜索并过滤重复无图候选",
              "高相关真卡稳定排 #1，对齐耗时由数秒降至毫秒级，候选列表干净无重复",
            ],
            [
              "无图直查与分页",
              "未传图但提供系列/编号 hints 时跳过 AI 直查 PG18；全链路支持 page / pageSize（默认每页 10 张，上限 50 张）",
              "零 AI 成本毫秒级按卡号查卡，避免一次返回过多候选卡拖慢前端",
            ],
          ],
        },
      },
      {
        id: "ai-ocr-models",
        heading: "3. 模型路由、本地 Ollama 与熔断配置（/ai-ocr · Tab 1）",
        paragraphs: [
          "支持 6 种路由策略（OpenRouter 优先 / Gemini 优先 / Ollama 本地优先 / 仅 Ollama / 仅 OpenRouter / 仅 Gemini），可配置多行自动降级模型链、OpenAI 兼容自定义网关 URL、一键拉取本地 Ollama /api/tags 模型清单、超时时间（最高 120s）与熔断冷却。",
          "另外，当客户端未传卡图但传入了系列或卡号线索（hints，如 m2a 246、OP05-119）时，接口会自动走「无图毫秒级直查 PG18 主卡库」模式，零 AI 成本且同样支持 page / pageSize 分页（默认每页 10 张，上限 50 张）。",
        ],
        figure: {
          id: "fig-ai-models",
          src: "/help/11-ai-ocr-models.png",
          alt: "AI 识卡模型与路由配置截图",
          caption: "图 9-1：/ai-ocr Tab 1 模型与路由配置（支持一键连通性测试与熔断重置，保存热生效）",
          hotspots: [
            {
              num: 1,
              x: 34,
              y: 23,
              title: "3 大功能页签",
              desc: "Tab 1 模型与路由配置 / Tab 2 提示词维护与历史 / Tab 3 在线识卡沙盒。",
            },
            {
              num: 2,
              x: 52,
              y: 42,
              title: "6 种路由策略与降级模型链",
              desc: "主模型异常或限流时按列表顺序自动降级，避免 App 识卡中断。",
            },
            {
              num: 3,
              x: 78,
              y: 12,
              title: "一键连通性测试与熔断状态",
              desc: "实时检测各 VLM 通道健康度，若某供应商触发冷却可在此手动重置。",
            },
          ],
        },
      },
      {
        id: "ai-ocr-prompts",
        heading: "4. 提示词热修、历史回溯与在线传图沙盒（/ai-ocr · Tab 2 & 3）",
        figure: {
          id: "fig-ai-prompts",
          src: "/help/12-ai-ocr-prompts.png",
          alt: "AI 识卡提示词维护与历史截图",
          caption: "图 9-2：/ai-ocr Tab 2 提示词维护（支持 {{hints}} 占位符、热修规则、最终 Prompt 预览与历史回滚）",
          hotspots: [
            {
              num: 1,
              x: 42,
              y: 40,
              title: "系统提示词与热修补充规则 (OCR_EXTRA_RULES)",
              desc: "无需发版即可追加新系列识别规则（例如区分新版日文右下角系列编码）。",
            },
            {
              num: 2,
              x: 76,
              y: 42,
              title: "最终下发 Prompt 实时预览与变更历史",
              desc: "可查看合并后的完整 Prompt，并随时一键载入任意历史审计版本。",
            },
          ],
        },
        callout: {
          tone: "tip",
          title: "先在「Tab 3 在线识卡沙盒」用草稿试跑，再点保存！",
          body: "调整模型或提示词后，可直接切换到 Tab 3 上传正/背面卡图并用当前未保存草稿参数试跑，对比 PG18 真库对齐卡图与原始 JSON 确认效果满意后再保存上线。",
        },
      },
      {
        id: "ocr-review",
        heading: "5. OCR 三栏全量审核与人工纠偏回流（/ocr）",
        paragraphs: [
          "OCR 审核工作台已升级为三栏图文全量检视视图：列表页直接展示识别原图缩略图、AI 识别摘要与 PG18 命中卡图；点击「查看详情」即可同屏对比「1. 识别时正/背面原图」「2. AI 结构化字段与原始返回原文 (Raw Output)」「3. PG18 卡片查询候选列表」。",
        ],
        figure: {
          id: "fig-ocr-review",
          src: "/help/10-ocr-review.png",
          alt: "OCR 审核与纠偏工作台截图",
          caption: "图 9-3：/ocr 三栏全量审核纠偏工作台（原图留存放大 + AI 原始返回 + PG18 候选列表一键选为改判）",
          hotspots: [
            {
              num: 1,
              x: 48,
              y: 16,
              title: "状态下拉与低置信度筛选栏",
              desc: "按 matched / uncertain / failed / fallback 或低置信度快速定位需人工介入的识别日志。",
            },
            {
              num: 2,
              x: 22,
              y: 34,
              title: "识别原图缩略图与三栏全量展开",
              desc: "点击缩略图可全屏 Lightbox 放大查看正/背面原图；点击「查看详情」展开原图、AI 原文与候选列表。",
            },
            {
              num: 3,
              x: 82,
              y: 34,
              title: "候选卡一键「选为改判」与别名回流",
              desc: "可在候选列表直接点「选为改判」或搜主卡库精准修正，并回流 OCR_FEEDBACK 别名立即生效。",
            },
          ],
        },
      },
    ],
  },

  {
    slug: "pipelines",
    category: "ops-dr",
    title: "采集与迁入中心（6 阶段编排）",
    shortTitle: "采集与迁入中心",
    subtitle: "统一调度 13 个真实协议采集源、审批入库、质量门禁、血缘回滚与 Webhook 告警",
    route: "/pipelines",
    routeLabel: "前往采集与迁入中心",
    readMinutes: 5,
    audience: ["数据运维", "技术负责人"],
    badges: ["6 阶段", "13 采集源", "合规熔断"],
    summary:
      "采集与迁入中心（/pipelines）将外部数据采集、暂存质检、人工审批入库、按批次血缘回滚与告警监控整合为清晰的 6 阶段流水线，并内置 403/429 合规熔断与备份维护锁自动礼让机制。",
    sections: [
      {
        id: "pipelines-ui",
        heading: "1. 6 阶段导航与态势总览图解",
        figure: {
          id: "fig-pipelines",
          src: "/help/13-pipelines.png",
          alt: "采集与迁入中心 6 阶段编排截图",
          caption: "图 10-1：采集与迁入中心（1.态势总览 → 2.数据源编排 → 3.实时运行 → 4.待审批迁入 → 5.质检回滚 → 6.告警中心）",
          hotspots: [
            {
              num: 1,
              x: 54,
              y: 23,
              title: "6 阶段横向流程标签",
              desc: "按采集生命周期从左到右排列，红点角标实时提示运行中任务、待审批批次与触发中的告警数。",
            },
            {
              num: 2,
              x: 54,
              y: 44,
              title: "SLA 健康态与 13 采集源状态",
              desc: "覆盖 SNKRDUNK、JustTCG、PSA、CGC/ARS/GEA、slabx.xyz 等真实协议源，清晰展示熔断与配额状态。",
            },
            {
              num: 3,
              x: 82,
              y: 12,
              title: "Worker 在线与维护锁协同提示",
              desc: "当系统进入数据库备份/还原维护锁期间，采集 Worker 自动礼让暂缓拉取，不会误报失败或触发熔断。",
            },
          ],
        },
      },
      {
        id: "pipelines-steps",
        heading: "2. 采集执行与异常处理标准流程",
        steps: [
          {
            title: "在「2. 数据源与定时编排」手动触发或调整 Cron",
            detail: "按需开启/停用某个采集源、调整定时周期或点击「立即运行」触发单次采集。",
            uiPath: "/pipelines → 2. 数据源与定时编排",
          },
          {
            title: "在「3. 实时运行与日志」跟踪执行进度",
            detail: "查看实时抓取条数、限流退避记录与耗时；如遇某数据源异常可在此查看精确报错。",
            uiPath: "/pipelines → 3. 实时运行与日志",
          },
          {
            title: "在「4. 待审批与迁入队列」审核并正式入库",
            detail: "需要人工复核的批次会停留在待审批队列，确认质检摘要无误后点击批准迁入生产表。",
            uiPath: "/pipelines → 4. 待审批与迁入队列",
          },
          {
            title: "遇脏数据时在「5. 质量门禁与血缘回滚」原子回滚",
            detail: "选中问题批次 ID 执行按批次原子回滚，仅撤销该批次写入的数据，不影响其他正常批次与人工锁字段。",
            uiPath: "/pipelines → 5. 质量门禁与血缘回滚",
          },
        ],
        callout: {
          tone: "warning",
          title: "合规熔断提醒",
          body: "当外部源返回 HTTP 403/429 或配额耗尽时，系统会自动进入合规退避或熔断状态，请等待冷却结束或在配额重置后再恢复，切勿调大并发强行重试。",
        },
      },
    ],
  },

  {
    slug: "db-ops-backup-dr",
    category: "ops-dr",
    title: "数据导入导出、备份还原与异地灾备",
    shortTitle: "数据备份与灾备",
    subtitle: "纯 PG18 六大 Schema 数据库导入导出、每日自动双副本备份、云端异地恢复、隔离演练与实时日志",
    route: "/migrations",
    routeLabel: "前往数据备份与灾备中心",
    readMinutes: 8,
    audience: ["系统管理员", "运维工程师", "技术负责人"],
    badges: ["纯库灾备", "AES-256-GCM", "5-Tab 全托管"],
    summary:
      "数据备份与灾备中心（/migrations）专注保护 PostgreSQL 18 六大独立 Schema 纯数据库数据（不含图片文件），提供系统级 5 域便携包、业务 CSV/JSONL 交换、每日定时本地+异地双副本加密备份、隔离临时库还原演练与全过程实时脱敏日志监控。",
    sections: [
      {
        id: "dr-modes-diagram",
        heading: "1. 三种还原模式如何选择？",
        diagram: "backup-dr-modes",
      },
      {
        id: "tab1-exchange",
        heading: "2. 全局状态栏与 Tab 1：数据导入导出（系统包 & 业务明细）",
        paragraphs: [
          "顶部全局状态栏跨 Tab 常驻，实时展示 Worker 在线态、维护锁状态、最近备份时间、异地双副本状态，并提供一键「立即 10 项纯库 QA」按钮。",
          "Tab 1 同时支持两种粒度：① 系统级 5 域 DB Bundle v2（全量/按域导出，默认脱敏剥离密钥，也可输入口令加密携带全部密钥与提示词）；② 业务明细 CSV/JSONL（卡片、搜索别名、人工覆盖锁、匿名合作店实单）筛选导出与 Dry-run 预检导入。",
        ],
        figure: {
          id: "fig-dbops-1",
          src: "/help/14-dbops-exchange.png",
          alt: "数据导入导出与灾备中心 Tab 1 截图",
          caption: "图 11-1：/migrations 顶部全局健康状态栏与 Tab 1 数据导入导出（支持系统包与业务明细双粒度）",
          hotspots: [
            {
              num: 1,
              x: 56,
              y: 16,
              title: "全局健康状态栏与一键 10 项纯库 QA",
              desc: "随时检查 Worker 状态与维护锁；点击右上角按钮 3 秒完成 6 大 Schema 10 项一致性校验。",
            },
            {
              num: 2,
              x: 42,
              y: 26,
              title: "5 大灾备功能页签",
              desc: "数据导入导出 / 备份策略与还原 / 异地恢复与演练 / 执行监控与实时日志 / 历史 3-SQLite 迁入。",
            },
            {
              num: 3,
              x: 34,
              y: 54,
              title: "系统级 5 域便携包导出与流式上传导入",
              desc: "导出支持自定义口令静态加密；导入前先校验 SHA-256 与表行数差异，再选三种模式执行。",
            },
            {
              num: 4,
              x: 72,
              y: 54,
              title: "业务明细 CSV/JSONL 筛选导出与预检导入",
              desc: "按 IP/语系/系列导出，导入前可 Dry-run 预检并下载错误行 CSV；合作店导出强制脱敏 store_hash。",
            },
          ],
        },
      },
      {
        id: "tab2-backup",
        heading: "3. Tab 2：每日定时备份策略、云端桶配置与备份台账",
        figure: {
          id: "fig-dbops-2",
          src: "/help/15-dbops-backup.png",
          alt: "备份策略与还原 Tab 2 截图",
          caption: "图 11-2：/migrations Tab 2 备份策略与台账（支持 Pin 永久锁定、流式下载备份与 .sha256、一键还原）",
          hotspots: [
            {
              num: 1,
              x: 36,
              y: 46,
              title: "定时策略与异地私有桶加密配置",
              desc: "默认每日 03:00 (Asia/Hong_Kong) 自动全量备份，支持阿里云 OSS V4 与 S3 兼容桶（R2/S3/COS/MinIO）并可一键读写测通。",
            },
            {
              num: 2,
              x: 72,
              y: 46,
              title: "手工操作与备份台账管理",
              desc: "支持手工发起全量双副本/本地快照/过期清理；重要版本可点 Pin 永久保留，防过期任务误删。",
            },
          ],
        },
        steps: [
          {
            title: "配置异地私有桶并完成读写连通测试",
            detail: "选择存储类型（Aliyun OSS V4 或 S3 兼容），填写 Endpoint、Bucket、Region、AK/SK 与异地加密口令，先点击「保存策略」再点「测试异地读写」。",
            uiPath: "/migrations → 备份策略与还原 → 保存策略 → 测试异地读写",
            result: "系统会在桶内写入并校验删除一个微型探测文件，确认读写删全权限正常且所有凭证均已加密存库。",
          },
          {
            title: "下载离线副本或锁定里程碑备份",
            detail: "在备份台账中，重要大版本发版前的备份建议点击「Pin」锁定；需要本地归档时直接点击「下载备份」与「下载 .sha256」。",
            uiPath: "/migrations → 备份策略与还原 → 备份台账",
          },
        ],
      },
      {
        id: "tab3-dr",
        heading: "4. Tab 3：异地恢复点扫描、隔离演练与裸机应急恢复",
        figure: {
          id: "fig-dbops-3",
          src: "/help/16-dbops-dr.png",
          alt: "异地恢复与演练 Tab 3 截图",
          caption: "图 11-3：/migrations Tab 3 异地恢复与演练（无状态扫描云端恢复点、隔离临时库验证与裸机命令生成）",
          hotspots: [
            {
              num: 1,
              x: 56,
              y: 42,
              title: "无状态扫描异地私有桶恢复点",
              desc: "即使本地数据库完全清空，也能直接扫描云端 .meta.json 列出所有可用加密还原点，并支持经后端安全代理流式下载。",
            },
            {
              num: 2,
              x: 56,
              y: 66,
              title: "隔离临时库还原演练 & 裸机应急命令",
              desc: "演练会在独立临时库验证解密+还原+10项QA并自动清理，零影响生产库；底部提供整机挂掉时的 dr-restore.sh / .ps1 命令。",
            },
          ],
        },
        callout: {
          tone: "info",
          title: "换新主机异地冷启不需要旧机器的 .env 文件！",
          body: "异地加密包内的所有第三方密钥均由灾备口令二次封装。在全新主机恢复时，系统会自动用新主机的 CARD_INTEL_SETTINGS_MASTER_KEY 重新加密落库，换机即用。",
        },
      },
      {
        id: "tab4-monitor",
        heading: "5. Tab 4：任务执行监控、实时脱敏日志与一键回滚",
        figure: {
          id: "fig-dbops-4",
          src: "/help/17-dbops-monitor.png",
          alt: "执行监控与实时日志 Tab 4 截图",
          caption: "图 11-4：/migrations Tab 4 执行监控与实时日志（任务队列进度条 + 增量脱敏日志终端 + .log 下载 + 一键回滚）",
          hotspots: [
            {
              num: 1,
              x: 34,
              y: 52,
              title: "全任务队列与进度追踪",
              desc: "查看所有备份、导入、导出、异地恢复与演练任务状态，排队中/执行中可取消，已完成可直接下载产物或触发一键回滚。",
            },
            {
              num: 2,
              x: 72,
              y: 52,
              title: "实时增量脱敏日志终端与 10 项 QA 报告",
              desc: "自动轮询最新日志，支持按级别/关键词过滤并下载完整 .log 文件，所有口令与密钥均经过正则自动脱敏。",
            },
          ],
        },
      },
    ],
    faqs: [
      {
        q: "纯数据库备份包含卡图和系列封面文件吗？",
        a: "不包含。本模块聚焦 PostgreSQL 18 六大 Schema 的结构化纯数据库数据（包含图片路径与元数据），卡图与包封文件由阿里云 OSS 媒体桶独立持久化与归档。",
      },
      {
        q: "如果误执行了 force_overwrite 覆盖还原怎么办？",
        a: "系统在执行覆盖还原前会强制自动生成一份本地安全快照。只需进入 Tab 4「执行监控与实时日志」选中该次还原任务，点击「一键回滚还原」即可无损回到还原前的数据库状态。",
      },
    ],
  },

  {
    slug: "settings-and-audit",
    category: "ops-dr",
    title: "API/OSS 密钥配置与审计回滚锁",
    shortTitle: "密钥配置与审计锁",
    subtitle: "AES-256-GCM 静态加密托管全部外部凭证，以及全量变更 Diff 追溯、一键回滚与字段锁管理",
    route: "/settings",
    routeLabel: "前往 API 与 OSS 配置",
    readMinutes: 4,
    audience: ["系统管理员", "安全审计员"],
    badges: ["AES-256-GCM", "热生效", "一键回滚"],
    summary:
      "「API 与 OSS 配置 (/settings)」让管理员无需登录服务器改 .env 文件即可热更新所有外部凭证并做连通测试；「审计回滚与锁 (/audit)」完整记录每次后台修改并提供秒级回滚与人工覆盖锁集中解锁能力。",
    sections: [
      {
        id: "settings-ui",
        heading: "1. 第三方 API 与阿里云 OSS 密钥配置（/settings）",
        paragraphs: [
          "页面配置优先级高于环境变量 .env.local，保存后以 AES-256-GCM 静态加密写入 admin_ops.integration_settings，Web 管理台与 Python 采集 Worker 双端即时热生效。若需回退到环境变量，点击「清除覆盖」即可。",
        ],
        figure: {
          id: "fig-settings",
          src: "/help/18-settings.png",
          alt: "第三方 API 与阿里云 OSS 密钥配置中心截图",
          caption: "图 12-1：/settings 密钥配置中心（密钥永不向浏览器回传明文，支持分组连通性测试）",
          hotspots: [
            {
              num: 1,
              x: 42,
              y: 34,
              title: "分组凭证管理（OSS / 行情 / 评级 / AI）",
              desc: "已配置密钥仅显示掩码提示与来源标识（数据库覆盖或环境变量），保障前端零明文泄露。",
            },
            {
              num: 2,
              x: 80,
              y: 26,
              title: "分组连通性测试与一键清除覆盖",
              desc: "改完密钥立即点击测试按钮验证可用性，不必等到定时任务失败才发现问题。",
            },
          ],
        },
      },
      {
        id: "audit-ui",
        heading: "2. 审计日志、一键回滚与人工覆盖锁（/audit）",
        figure: {
          id: "fig-audit",
          src: "/help/19-audit.png",
          alt: "审计日志、一键回滚与人工覆盖锁页面截图",
          caption: "图 12-2：/audit 审计回滚与锁中心（支持按表名/主键精准筛选、展开 JSON Diff 并一键回滚）",
          hotspots: [
            {
              num: 1,
              x: 34,
              y: 18,
              title: "审计日志 / 人工覆盖锁双页签",
              desc: "在审计变更流与所有活跃字段锁列表之间快速切换。",
            },
            {
              num: 2,
              x: 56,
              y: 28,
              title: "按表名与主键精准检索",
              desc: "输入如 catalog.sets 或具体 canonical_id，迅速定位历史操作人与变更时间。",
            },
            {
              num: 3,
              x: 78,
              y: 52,
              title: "JSON Diff 对比与一键回滚 / 批量解锁",
              desc: "审计页签可对单次误操作一键回滚；人工锁页签支持单条或勾选批量解锁，重新放行自动采集同步。",
            },
          ],
        },
      },
    ],
  },

  {
    slug: "faq-and-sop",
    category: "ops-dr",
    title: "日常运营 SOP 与常见问题排查",
    shortTitle: "日常 SOP 与 FAQ",
    subtitle: "每日/每周/发版前标准操作清单，以及覆盖锁、媒体缓存、配额限流与灾备高频问题速查",
    readMinutes: 5,
    audience: ["全部运营人员", "运维工程师"],
    badges: ["最佳实践", "排障手册"],
    summary:
      "汇总卡库团队日常协作中最实用的周期巡检清单与 8 大高频排障问答，建议收藏并在大版本发版或异常排查时按表核对。",
    sections: [
      {
        id: "sop-table",
        heading: "1. 周期性运营巡检 SOP 清单",
        table: {
          headers: ["周期", "推荐检查页面", "核心动作与验收标准"],
          rows: [
            [
              "每日上午",
              "/ · /ocr · /pipelines",
              "查看数据健康总览 KPI 与 PSA 剩余配额；审核昨日低置信度 OCR 记录并回流别名；确认采集中心无持续告警。",
            ],
            [
              "每日自动 (03:00)",
              "/migrations (Tab 2 & 4)",
              "确认今日定时全量备份已完成（本地+异地双副本校验通过），无告警事件。",
            ],
            [
              "每周一次",
              "/catalog/aliases · /media · /prices",
              "清理零结果热词 Top 10 一键转俗称；批量补齐新发售系列包封；抽查外部成交 Outlier 与合作店实单入库。",
            ],
            [
              "发版/大迁移前",
              "/migrations (Tab 2 & 3)",
              "手工执行一次本地+异地备份并点「Pin」永久锁定，执行「立即 10 项纯库 QA」确保 10/10 全绿；每月至少执行 1 次隔离临时库还原演练。",
            ],
          ],
        },
      },
      {
        id: "troubleshooting-callout",
        heading: "2. 紧急故障处置优先级",
        callout: {
          tone: "warning",
          title: "遇到数据大面积异常时的标准止损顺序",
          body: "① 单卡/单系列误操作 → 立即去 /audit 审计日志点「一键回滚」；② 某次采集批次写入脏数据 → 去 /pipelines 第 5 阶段按批次原子回滚；③ 误执行覆盖导入 → 去 /migrations Tab 4 选中该任务点「一键回滚还原」；④ 整机/数据库故障 → 使用 /migrations Tab 3 异地恢复或裸机脚本 deploy/dr-restore.sh / .ps1 拉取云端最新加密备份恢复。",
        },
      },
    ],
    faqs: [
      {
        q: "1. 我在后台刚上传了新的系列封面或改了卡名，为什么觉得采集后会变回旧数据？",
        a: "不会变回旧数据。只要是在卡库后台页面修改或上传图片，系统都会自动在 admin_ops.manual_overrides 写入字段级人工覆盖锁，后续自动采集与 locked_merge 合库默认跳过已锁字段。如果未来您反而希望重新由外部采集接管该字段，请到「审计回滚与锁 (/audit)」解锁对应字段即可。",
      },
      {
        q: "2. 合作实体店明明录入了成交记录，为什么 App 单卡页还没显示「合作店均价」？",
        a: "请检查两点：① 是否满足匿名红线（同一张卡牌至少需要 2 家不同的合作实体店录入成交记录，contributing_stores_count ≥ 2）；② 录入完成后是否点击了 /prices 右上角的「一键刷新参考价读模型」。",
      },
      {
        q: "3. App 识卡接口一次最多返回多少张候选卡？没拍图只填卡号能查吗？会直接带最近市场参考价吗？",
        a: "POST /api/v1/ocr/recognize 支持分页（page / pageSize），默认每次最多返回 10 张，上限 50 张，并附带 pagination 元数据；未传图片但提供了系列或卡号线索（如 m2a 246、OP05-119）会自动跳过 AI 视觉模型直接毫秒级检索 PG18 主卡库；无论有图还是无图模式，都会自动关联 price_engine.card_price_summary，在顶层 marketPrice、catalogMatch 与每张 candidates[] 中直接返回最近 HKD 市场参考价（referencePriceHKD / rawPriceHKD / gradedPriceHKD / psa10PriceHKD / psa9PriceHKD 及按品相自动选定的 matchedPriceHKD）。",
      },
      {
        q: "4. 为什么 /ai-ocr 提示某个视觉模型已熔断或识卡变慢？",
        a: "当上游 VLM 网关连续超时或返回 429/5xx 时，系统会自动对该通道进入熔断冷却并降级到下一条模型链（或本地 Ollama）。您可以前往 /ai-ocr Tab 1 查看当前熔断状态、执行连通性测试，或切换路由策略/调整超时阈值。",
      },
      {
        q: "5. 采集中心提示「维护锁避让」且定时任务暂未启动正常吗？",
        a: "完全正常且是安全保护机制。当 /migrations 正在执行数据库还原或全量快照持有 maintenance_locks 维护锁时，Python Worker 会礼让暂缓常规采集避免读写冲突。若因异常断电导致维护锁滞留超时，可在 /migrations 顶部全局状态栏点击「强制释放维护锁」。",
      },
      {
        q: "6. 异地恢复时找不到旧机器的 CARD_INTEL_SETTINGS_MASTER_KEY 怎么办？",
        a: "完全不需要旧机器的主密钥。异地备份包中的外部 API/OSS 密钥是使用您在备份策略中设定的「灾备加密口令」二次封装的；在新环境恢复时只需提供该灾备口令，系统会自动解封并用新环境自己的主密钥重新加密落库。",
      },
      {
        q: "7. 在 /migrations 配置云端异地桶时，阿里云 OSS 和 Cloudflare R2 / AWS S3 怎么选？",
        a: "系统内置零依赖双协议实现：选择「阿里云 OSS (OSS V4)」时请填 oss-cn-xxx 对应 Endpoint 与 Region；选择「S3 兼容 (SigV4)」时支持 AWS S3、Cloudflare R2、腾讯云 COS 与自建 MinIO。保存后务必点一次「测试异地读写」确保读写删权限齐全。",
      },
      {
        q: "8. 如何确认某张缺失图片是否已经归档或被替换？",
        a: "进入 /media 搜索对应系列或卡号，每次覆盖上传的旧图都会自动归档到 _archive/{timestamp}/ 目录，支持在页面内直接查看历史归档并一键恢复。",
      },
      {
        q: "9. App 商品详情里的「同款卡牌」和「相关卡牌（同角色 / 同系列）」卡库怎么支持，默认按什么排序？",
        a: "「同款卡牌」（其他卖家在售同卡挂单）归主站交易库以 canonical_id 锚定聚合，工艺变体由 GET /api/v1/variants 提供；「相关卡牌」由卡库 GET /api/v1/related 实时驱动：同角色会自动提取 cardName 核心角色名并执行词边界校验与跨语系种名扩展（避免 Mew 误命中 Mewtwo），且同角色与同系列数据默认统一按市场参考价从高到低（reference_price_hkd DESC NULLS LAST，有价卡优先）排序。在 /prices 刷新价格读模型后即刻生效。",
      },
    ],
  },
];

export function getHelpArticleBySlug(slug?: string | null): HelpArticle {
  if (!slug) return HELP_ARTICLES[0];
  return HELP_ARTICLES.find((a) => a.slug === slug) ?? HELP_ARTICLES[0];
}

/**
 * Maps any Card-Intel console pathname to its most relevant Help Center topic slug.
 */
export function getHelpTopicForPathname(pathname: string): string {
  const clean = pathname.split("?")[0].replace(/\/+$/, "") || "/";
  if (clean === "/") return "health-dashboard";
  if (clean === "/catalog") return "catalog-wysiwyg";
  if (clean.startsWith("/catalog/cards/")) return "card-detail";
  if (clean.startsWith("/catalog/games") || clean.startsWith("/catalog/aliases")) {
    return "games-and-aliases";
  }
  if (clean.startsWith("/media")) return "media-center";
  if (clean.startsWith("/prices")) return "prices-and-stores";
  if (clean.startsWith("/grading")) return "grading-pop-ev";
  if (clean.startsWith("/ocr") || clean.startsWith("/ai-ocr")) return "ai-ocr-flywheel";
  if (clean.startsWith("/pipelines")) return "pipelines";
  if (clean.startsWith("/migrations")) return "db-ops-backup-dr";
  if (clean.startsWith("/settings") || clean.startsWith("/audit")) return "settings-and-audit";
  return "quick-start";
}

export interface HelpSearchHit {
  article: HelpArticle;
  snippets: string[];
  score: number;
}

export function searchHelpArticles(rawQuery: string): HelpSearchHit[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) {
    return HELP_ARTICLES.map((article) => ({ article, snippets: [], score: 0 }));
  }

  const terms = query.split(/\s+/).filter(Boolean);
  const results: HelpSearchHit[] = [];

  for (const article of HELP_ARTICLES) {
    const snippets: string[] = [];
    let score = 0;

    const hayTitle = `${article.title} ${article.shortTitle} ${article.subtitle} ${article.route ?? ""}`.toLowerCase();
    for (const t of terms) {
      if (hayTitle.includes(t)) score += 10;
    }

    if (terms.every((t) => article.summary.toLowerCase().includes(t))) {
      score += 5;
      snippets.push(article.summary);
    }

    const blobParts: string[] = [
      article.title,
      article.shortTitle,
      article.subtitle,
      article.summary,
      article.route ?? "",
      ...article.badges,
      ...article.audience,
    ];

    for (const sec of article.sections) {
      blobParts.push(sec.heading);
      if (sec.paragraphs) blobParts.push(...sec.paragraphs);
      if (sec.bullets) blobParts.push(...sec.bullets);
      if (sec.callout) blobParts.push(sec.callout.title, sec.callout.body);
      if (sec.figure) {
        blobParts.push(sec.figure.caption, sec.figure.alt);
        if (sec.figure.hotspots) {
          for (const h of sec.figure.hotspots) {
            blobParts.push(h.title, h.desc);
          }
        }
      }
      if (sec.steps) {
        for (const st of sec.steps) {
          blobParts.push(st.title, st.detail, st.uiPath ?? "", st.result ?? "");
        }
      }
      if (sec.table) {
        blobParts.push(...sec.table.headers, ...sec.table.rows.flat());
      }

      // Collect concise snippet on heading/step match
      const secText = [
        sec.heading,
        ...(sec.paragraphs ?? []),
        ...(sec.bullets ?? []),
        ...(sec.steps?.map((s) => `${s.title}：${s.detail}`) ?? []),
      ].join(" ");
      if (terms.some((t) => secText.toLowerCase().includes(t)) && snippets.length < 2) {
        snippets.push(sec.heading);
      }
    }

    if (article.faqs) {
      for (const f of article.faqs) {
        blobParts.push(f.q, f.a);
        if (terms.some((t) => f.q.toLowerCase().includes(t) || f.a.toLowerCase().includes(t)) && snippets.length < 2) {
          snippets.push(`FAQ：${f.q}`);
        }
      }
    }

    const fullBlob = blobParts.join("\n").toLowerCase();
    if (terms.every((t) => fullBlob.includes(t))) {
      for (const t of terms) {
        const occurrences = fullBlob.split(t).length - 1;
        score += Math.min(occurrences, 8);
      }
      results.push({ article, snippets, score });
    }
  }

  return results.sort((a, b) => b.score - a.score);
}
