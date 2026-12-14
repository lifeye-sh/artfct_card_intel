"use client";

import type { HelpDiagramId } from "@/lib/help-docs";

export function HelpDiagram({ id }: { id: HelpDiagramId }) {
  switch (id) {
    case "system-architecture":
      return <SystemArchitectureDiagram />;
    case "catalog-5-layers":
      return <CatalogFiveLayersDiagram />;
    case "ocr-flywheel":
      return <OcrFlywheelDiagram />;
    case "backup-dr-modes":
      return <BackupDrModesDiagram />;
    default:
      return null;
  }
}

function DiagramFrame({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <div className="my-4 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 px-4 py-2.5">
        <div className="text-xs font-semibold text-[var(--text-primary)]">{title}</div>
        <div className="text-[11px] text-[var(--text-muted)]">{subtitle}</div>
      </div>
      <div className="overflow-x-auto p-4">{children}</div>
    </div>
  );
}

function SystemArchitectureDiagram() {
  return (
    <DiagramFrame
      title="系统物理隔离架构与编辑安全三件套"
      subtitle="与主站 public.* / auth.* 零交叉 · Web 与 App 同源驱动"
    >
      <svg
        viewBox="0 0 920 290"
        className="mx-auto block h-auto w-full min-w-[680px] max-w-[920px]"
        role="img"
        aria-label="系统物理隔离架构示意图"
      >
        <defs>
          <marker
            id="arrow-gold"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--accent-primary)" />
          </marker>
          <marker
            id="arrow-muted"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--text-muted)" />
          </marker>
        </defs>

        {/* Left: Consumers */}
        <rect x="16" y="24" width="185" height="96" rx="10" fill="var(--bg-canvas)" stroke="var(--border-strong)" strokeWidth="1.5" />
        <text x="108" y="48" textAnchor="middle" fill="var(--text-primary)" fontSize="13" fontWeight="700">
          终端业务消费端
        </text>
        <text x="108" y="71" textAnchor="middle" fill="var(--text-secondary)" fontSize="11">
          ARTFCT App / 主站 Web
        </text>
        <text x="108" y="90" textAnchor="middle" fill="var(--text-muted)" fontSize="10">
          图鉴浏览 · 行情 · POP/EV · 拍卡识别
        </text>
        <rect x="38" y="100" width="140" height="14" rx="4" fill="var(--accent-soft)" />
        <text x="108" y="110" textAnchor="middle" fill="var(--accent-primary)" fontSize="9.5" fontWeight="600">
          同源调用 /api/v1/*
        </text>

        <rect x="16" y="148" width="185" height="114" rx="10" fill="var(--bg-canvas)" stroke="var(--accent-primary)" strokeWidth="1.5" />
        <text x="108" y="172" textAnchor="middle" fill="var(--accent-primary)" fontSize="13" fontWeight="700">
          卡库 Web 管理系统
        </text>
        <text x="108" y="193" textAnchor="middle" fill="var(--text-secondary)" fontSize="11">
          Next.js 16 内网运维控制台
        </text>
        <text x="108" y="213" textAnchor="middle" fill="var(--text-muted)" fontSize="10">
          5 层 WYSIWYG 图鉴 · 媒体 · 行情
        </text>
        <text x="108" y="230" textAnchor="middle" fill="var(--text-muted)" fontSize="10">
          AI 识卡 · 采集编排 · 备份与异地灾备
        </text>
        <text x="108" y="250" textAnchor="middle" fill="var(--text-muted)" fontSize="9.5">
          HttpOnly HMAC 登录 · 实时热生效
        </text>

        {/* Arrows to Middle */}
        <line x1="201" y1="72" x2="255" y2="96" stroke="var(--accent-primary)" strokeWidth="1.8" markerEnd="url(#arrow-gold)" />
        <line x1="201" y1="196" x2="255" y2="150" stroke="var(--accent-primary)" strokeWidth="1.8" markerEnd="url(#arrow-gold)" />

        {/* Middle: Core Engine & Worker */}
        <rect x="260" y="24" width="265" height="134" rx="10" fill="var(--bg-canvas)" stroke="var(--border-strong)" strokeWidth="1.5" />
        <text x="392" y="48" textAnchor="middle" fill="var(--text-primary)" fontSize="13" fontWeight="700">
          中台服务引擎 + 独立 Python Worker
        </text>
        <rect x="276" y="60" width="233" height="36" rx="6" fill="var(--bg-surface)" stroke="var(--border-subtle)" />
        <text x="392" y="75" textAnchor="middle" fill="var(--text-primary)" fontSize="11" fontWeight="600">
          统一读/写 API + AI 视觉识卡路由
        </text>
        <text x="392" y="90" textAnchor="middle" fill="var(--text-muted)" fontSize="10">
          OpenRouter / Gemini / Ollama 本地优先 + 4 级真库对齐
        </text>
        <rect x="276" y="106" width="233" height="38" rx="6" fill="var(--bg-surface)" stroke="var(--border-subtle)" />
        <text x="392" y="121" textAnchor="middle" fill="var(--text-primary)" fontSize="11" fontWeight="600">
          Python Worker 异步执行与定时调度
        </text>
        <text x="392" y="136" textAnchor="middle" fill="var(--text-muted)" fontSize="10">
          13 采集源合规编排 · 每日 03:00 备份 · 维护锁自动避让
        </text>

        {/* Safety Three-Piece Suit */}
        <rect x="260" y="172" width="265" height="90" rx="10" fill="var(--accent-soft)" stroke="var(--accent-primary)" strokeDasharray="4 3" strokeWidth="1.3" />
        <text x="392" y="194" textAnchor="middle" fill="var(--accent-primary)" fontSize="12" fontWeight="700">
          编辑安全三件套 & 合规红线
        </text>
        <text x="274" y="214" fill="var(--text-primary)" fontSize="10.5">
          ① 前后 JSON 快照审计 + 单次一键回滚
        </text>
        <text x="274" y="232" fill="var(--text-primary)" fontSize="10.5">
          ② 字段级人工覆盖锁（增量同步不覆盖人工编辑）
        </text>
        <text x="274" y="250" fill="var(--text-primary)" fontSize="10.5">
          ③ 合作店 ≥2 匿名 · POP 防假零 · 403/429 合规熔断
        </text>

        {/* Arrows to Right */}
        <line x1="525" y1="78" x2="585" y2="78" stroke="var(--text-muted)" strokeWidth="1.6" markerEnd="url(#arrow-muted)" />
        <line x1="525" y1="126" x2="585" y2="208" stroke="var(--text-muted)" strokeWidth="1.6" markerEnd="url(#arrow-muted)" />

        {/* Right Top: PG18 */}
        <rect x="590" y="24" width="314" height="134" rx="10" fill="var(--bg-canvas)" stroke="var(--border-strong)" strokeWidth="1.5" />
        <text x="747" y="48" textAnchor="middle" fill="var(--text-primary)" fontSize="13" fontWeight="700">
          PostgreSQL 18 独立 6 大 Schema
        </text>
        {[
          { x: 604, y: 60, name: "catalog", desc: "卡库/系列/别名" },
          { x: 704, y: 60, name: "price_engine", desc: "行情/店铺/汇率" },
          { x: 804, y: 60, name: "grading_intel", desc: "7机构 POP/EV" },
          { x: 604, y: 106, name: "ocr_ops", desc: "识卡日志/纠偏" },
          { x: 704, y: 106, name: "telemetry", desc: "搜索纠偏埋点" },
          { x: 804, y: 106, name: "admin_ops", desc: "审计/密钥/灾备" },
        ].map((s) => (
          <g key={s.name}>
            <rect x={s.x} y={s.y} width="92" height="38" rx="6" fill="var(--bg-surface)" stroke="var(--border-subtle)" />
            <text x={s.x + 46} y={s.y + 16} textAnchor="middle" fill="var(--accent-primary)" fontSize="10" fontWeight="700">
              {s.name}
            </text>
            <text x={s.x + 46} y={s.y + 30} textAnchor="middle" fill="var(--text-muted)" fontSize="9">
              {s.desc}
            </text>
          </g>
        ))}

        {/* Right Bottom: OSS & Off-site */}
        <rect x="590" y="172" width="314" height="90" rx="10" fill="var(--bg-canvas)" stroke="var(--border-strong)" strokeWidth="1.5" />
        <text x="747" y="195" textAnchor="middle" fill="var(--text-primary)" fontSize="12.5" fontWeight="700">
          对象存储与异地容灾层
        </text>
        <text x="606" y="217" fill="var(--text-secondary)" fontSize="10.5">
          • 阿里云 OSS 私有桶：卡图/包封 WebP + _archive 归档
        </text>
        <text x="606" y="236" fill="var(--text-secondary)" fontSize="10.5">
          • 异地灾备桶（OSS V4 / S3）：AES-256-GCM 加密纯库包
        </text>
        <text x="606" y="253" fill="var(--text-muted)" fontSize="9.5">
          所有 API Key / AK/SK 均以 AES-256-GCM 静态加密托管
        </text>
      </svg>
    </DiagramFrame>
  );
}

function CatalogFiveLayersDiagram() {
  const layers = [
    {
      lv: "Level 1",
      title: "品项 × 品牌 × 语系",
      desc: "TCG（PTCG/OPCG 等）与 JP/EN/SC/TC 语系矩阵切换",
      edit: "可预览未开放品牌，直达基础字典调整排序",
    },
    {
      lv: "Level 2",
      title: "世代横向条 × 分类",
      desc: "世代条 + 补充包 / 牌组 / 特典分类 + 全局俗称搜索",
      edit: "实测港台俗称与错拼纠偏，漏词原地补入",
    },
    {
      lv: "Level 3",
      title: "系列封面横向条",
      desc: "按覆盖度 → 置顶权重 → 发售日展示包封或兜底图",
      edit: "右侧抽屉改多语名、调置顶权重、拖拽直传 WebP 封面",
    },
    {
      lv: "Level 4",
      title: "系列内卡牌网格",
      desc: "价格高→低 / 卡号序 + 罕贵度多选 + PSA10/RAW 双价",
      edit: "App 手机框 / Web 宽屏 / 批量表格三视图一键切换",
    },
    {
      lv: "Level 5",
      title: "单卡图鉴详情页",
      desc: "左侧 1:1 App 实时预览（工艺/曲线/合作店/7机构POP/EV）",
      edit: "右侧 4-Tab 原地改图、管变体、补别名、标 Outlier 与 POP",
    },
  ];
  return (
    <DiagramFrame
      title="5 层图鉴 WYSIWYG 浏览与原地维护结构"
      subtitle="后台修改落库后自动加人工覆盖锁，左侧预览与线上 App 即时同步"
    >
      <div className="grid gap-2.5 md:grid-cols-5">
        {layers.map((item, idx) => (
          <div
            key={item.lv}
            className="relative flex flex-col justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3"
          >
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="rounded bg-[var(--accent-primary)] px-1.5 py-0.5 text-[10px] font-bold text-white">
                  {item.lv}
                </span>
                <span className="text-[10px] font-medium text-[var(--text-muted)]">
                  0{idx + 1} / 05
                </span>
              </div>
              <div className="text-xs font-semibold text-[var(--text-primary)]">{item.title}</div>
              <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                {item.desc}
              </p>
            </div>
            <div className="mt-2.5 rounded-md border border-[var(--accent-primary)]/30 bg-[var(--accent-soft)] px-2 py-1.5 text-[10.5px] leading-snug text-[var(--text-primary)]">
              <span className="font-semibold text-[var(--accent-primary)]">维护：</span>
              {item.edit}
            </div>
          </div>
        ))}
      </div>
    </DiagramFrame>
  );
}

function OcrFlywheelDiagram() {
  return (
    <DiagramFrame
      title="AI 视觉识卡与 OCR 纠偏数据飞轮"
      subtitle="App 零密钥直连卡库中台 · 一次人工纠偏，后续全网识别自动命中"
    >
      <svg
        viewBox="0 0 920 220"
        className="mx-auto block h-auto w-full min-w-[660px] max-w-[920px]"
        role="img"
        aria-label="AI 视觉识卡与 OCR 纠偏数据飞轮流程图"
      >
        <defs>
          <marker id="ocr-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--accent-primary)" />
          </marker>
        </defs>

        {[
          { x: 16, y: 26, w: 158, step: "1. 识卡请求入口", l1: "App 拍卡 / 无图直查", l2: "POST /api/v1/ocr/recognize", l3: "默认每页最多返回 10 张" },
          { x: 204, y: 26, w: 166, step: "2. 多级 VLM 路由", l1: "/ai-ocr 6 种策略热切换", l2: "OpenRouter / Gemini / Ollama", l3: "失败自动降级与熔断保护" },
          { x: 400, y: 26, w: 162, step: "3. PG18 真库对齐", l1: "四级匹配 + 别名表检索", l2: "输出 canonicalId 与候选", l3: "无条件落库识别审计日志" },
          { x: 592, y: 26, w: 150, step: "4. 卖家/运营审核", l1: "App confirm 回写改选", l2: "/ocr 筛查低置信度记录", l3: "主卡库实时搜索精准改判" },
          { x: 772, y: 26, w: 134, step: "5. 别名回流飞轮", l1: "一键写入 search_aliases", l2: "OCR_FEEDBACK 类型", l3: "下次识卡直接命中！" },
        ].map((n, i) => (
          <g key={n.step}>
            <rect
              x={n.x}
              y={n.y}
              width={n.w}
              height="108"
              rx="10"
              fill={i === 4 ? "var(--accent-soft)" : "var(--bg-canvas)"}
              stroke={i === 4 ? "var(--accent-primary)" : "var(--border-strong)"}
              strokeWidth="1.5"
            />
            <text x={n.x + n.w / 2} y={n.y + 24} textAnchor="middle" fill="var(--accent-primary)" fontSize="11.5" fontWeight="700">
              {n.step}
            </text>
            <text x={n.x + n.w / 2} y={n.y + 49} textAnchor="middle" fill="var(--text-primary)" fontSize="10.5" fontWeight="600">
              {n.l1}
            </text>
            <text x={n.x + n.w / 2} y={n.y + 70} textAnchor="middle" fill="var(--text-secondary)" fontSize="9.5">
              {n.l2}
            </text>
            <text x={n.x + n.w / 2} y={n.y + 91} textAnchor="middle" fill="var(--text-muted)" fontSize="9.5">
              {n.l3}
            </text>
            {i < 4 && (
              <line
                x1={n.x + n.w + 2}
                y1={n.y + 54}
                x2={n.x + n.w + 26}
                y2={n.y + 54}
                stroke="var(--accent-primary)"
                strokeWidth="1.8"
                markerEnd="url(#ocr-arrow)"
              />
            )}
          </g>
        ))}

        {/* Feedback loop arrow */}
        <path
          d="M 839 134 L 839 178 L 481 178 L 481 138"
          fill="none"
          stroke="var(--accent-primary)"
          strokeWidth="1.8"
          strokeDasharray="5 4"
          markerEnd="url(#ocr-arrow)"
        />
        <rect x="570" y="164" width="180" height="24" rx="12" fill="var(--bg-surface)" stroke="var(--accent-primary)" />
        <text x="660" y="180" textAnchor="middle" fill="var(--accent-primary)" fontSize="10.5" fontWeight="600">
          持续反哺主卡库对齐准确率
        </text>
      </svg>
    </DiagramFrame>
  );
}

function BackupDrModesDiagram() {
  return (
    <DiagramFrame
      title="纯数据库双副本备份与三种还原模式决策图"
      subtitle="仅面向 PG18 六大独立 Schema · 不含图片文件 · 支持跨主机独立灾备"
    >
      <div className="grid gap-3 md:grid-cols-3">
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3.5">
          <div className="flex items-center justify-between">
            <span className="rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-bold text-white">
              日常推荐
            </span>
            <code className="font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
              locked_merge
            </code>
          </div>
          <div className="mt-2 text-xs font-semibold text-[var(--text-primary)]">
            锁定保护合入（增量同步 / 环境合数据）
          </div>
          <ul className="mt-1.5 space-y-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            <li>• 通过临时中转库 + PG 原生 COPY 高速合并</li>
            <li>• 自动尊重目标库已有 <code>manual_overrides</code> 人工锁字段</li>
            <li>• 合作店实单与自营成交严格只增不删</li>
          </ul>
        </div>

        <div className="rounded-lg border border-sky-500/40 bg-sky-500/5 p-3.5">
          <div className="flex items-center justify-between">
            <span className="rounded bg-sky-600 px-2 py-0.5 text-[10px] font-bold text-white">
              异地冷启
            </span>
            <code className="font-mono text-[11px] font-semibold text-sky-700 dark:text-sky-300">
              empty_full
            </code>
          </div>
          <div className="mt-2 text-xs font-semibold text-[var(--text-primary)]">
            空库完整冷启动（新机器 / 灾备演练）
          </div>
          <ul className="mt-1.5 space-y-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            <li>• 自动安装 <code>pg_trgm</code> 等扩展并分阶段建表建索引</li>
            <li>• 凭灾备口令解封密钥并用新主密钥重加密，无需旧 <code>.env</code></li>
            <li>• 自动前滚缺失 Schema 迁移 + 执行 10 项纯库 QA</li>
          </ul>
        </div>

        <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3.5">
          <div className="flex items-center justify-between">
            <span className="rounded bg-amber-600 px-2 py-0.5 text-[10px] font-bold text-white">
              高危应急
            </span>
            <code className="font-mono text-[11px] font-semibold text-amber-700 dark:text-amber-300">
              force_overwrite
            </code>
          </div>
          <div className="mt-2 text-xs font-semibold text-[var(--text-primary)]">
            强制全量覆盖（回退严重误操作）
          </div>
          <ul className="mt-1.5 space-y-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            <li>• 执行前自动加维护锁并强制生成「还原前本地安全快照」</li>
            <li>• 保留实时控制面任务日志与锁状态，不丢监控链路</li>
            <li>• 还原后若不符合预期，支持在监控页一键回滚还原</li>
          </ul>
        </div>
      </div>
    </DiagramFrame>
  );
}
