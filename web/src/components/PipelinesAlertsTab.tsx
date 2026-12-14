"use client";

import { useCallback, useEffect, useState } from "react";
import { Bell, CheckCircle2, Plus, RefreshCw, Send, Trash2 } from "lucide-react";
import { PaginationBar } from "@/components/PaginationBar";

interface AlertChannelRow {
  channel_id: number;
  name: string;
  channel_type: string;
  endpoint_url_masked: string;
  has_secret: boolean;
  min_severity: "P0" | "P1" | "P2";
  cooldown_minutes: number;
  notify_on_resolve: boolean;
  enabled: boolean;
  last_test_status: string | null;
  last_test_at: string | null;
  last_test_message: string | null;
}

interface AlertEventRow {
  alert_id: number;
  dedup_key: string;
  severity: "P0" | "P1" | "P2";
  source_key: string | null;
  run_id: string | null;
  category: string;
  title: string;
  message: string;
  status: "firing" | "acknowledged" | "resolved";
  webhook_delivery_json: Array<Record<string, unknown>>;
  acknowledged_by: string | null;
  fired_at: string;
  resolved_at: string | null;
}

const CHANNEL_TYPE_LABELS: Record<string, string> = {
  custom_webhook: "通用 JSON Webhook",
  feishu: "飞书 (Feishu 签名卡片)",
  wecom: "企业微信 (WeCom 群机器人)",
  dingtalk: "钉钉机器人",
  slack: "Slack Webhook",
  telegram: "Telegram Bot",
  discord: "Discord Webhook",
};

function fmtTime(iso: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", { hour12: false });
}

export function PipelinesAlertsTab({
  onSelectRun,
  onToast,
}: {
  onSelectRun: (runId: string) => void;
  onToast: (kind: "ok" | "err", text: string) => void;
}) {
  const [channels, setChannels] = useState<AlertChannelRow[]>([]);
  const [events, setEvents] = useState<AlertEventRow[]>([]);
  const [totalEvents, setTotalEvents] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [statusFilter, setStatusFilter] = useState("");
  const [sevFilter, setSevFilter] = useState("");
  const [loading, setLoading] = useState(false);
  const [testingId, setTestingId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);

  const [form, setForm] = useState({
    name: "",
    channel_type: "feishu",
    endpoint_url: "",
    signing_secret: "",
    min_severity: "P1",
    cooldown_minutes: 60,
    notify_on_resolve: true,
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        limit: String(pageSize),
        offset: String((page - 1) * pageSize),
      });
      if (statusFilter) qs.set("status", statusFilter);
      if (sevFilter) qs.set("severity", sevFilter);

      const [chRes, evRes] = await Promise.all([
        fetch("/api/admin/pipelines/channels", { cache: "no-store" }),
        fetch(`/api/admin/pipelines/alerts?${qs.toString()}`, { cache: "no-store" }),
      ]);
      const chJson = (await chRes.json()) as { ok?: boolean; items?: AlertChannelRow[] };
      const evJson = (await evRes.json()) as {
        ok?: boolean;
        items?: AlertEventRow[];
        total?: number;
      };
      if (chJson.ok) setChannels(chJson.items ?? []);
      if (evJson.ok) {
        setEvents(evJson.items ?? []);
        setTotalEvents(evJson.total ?? 0);
      }
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, statusFilter, sevFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const createChannel = async () => {
    setCreating(true);
    try {
      const res = await fetch("/api/admin/pipelines/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", ...form }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        onToast("err", json.error ?? "新增 Webhook 通道失败");
        return;
      }
      setForm({
        name: "",
        channel_type: "feishu",
        endpoint_url: "",
        signing_secret: "",
        min_severity: "P1",
        cooldown_minutes: 60,
        notify_on_resolve: true,
      });
      onToast("ok", "已新增 Webhook 告警通道");
      await loadAll();
    } finally {
      setCreating(false);
    }
  };

  const toggleChannel = async (ch: AlertChannelRow) => {
    const res = await fetch("/api/admin/pipelines/channels", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel_id: ch.channel_id, enabled: !ch.enabled }),
    });
    if (res.ok) {
      onToast("ok", `已${ch.enabled ? "暂停" : "启用"}通道：${ch.name}`);
      await loadAll();
    }
  };

  const deleteChannel = async (ch: AlertChannelRow) => {
    if (!window.confirm(`确认删除告警通道「${ch.name}」吗？`)) return;
    const res = await fetch(`/api/admin/pipelines/channels?channelId=${ch.channel_id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      onToast("ok", `已删除通道：${ch.name}`);
      await loadAll();
    }
  };

  const sendTest = async (ch: AlertChannelRow) => {
    setTestingId(ch.channel_id);
    try {
      const res = await fetch("/api/admin/pipelines/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test", channel_id: ch.channel_id }),
      });
      const json = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      if (json.ok) {
        onToast("ok", `测试告警已送达 ${ch.name}：${json.message ?? "OK"}`);
      } else {
        onToast("err", `测试告警失败：${json.message ?? json.error ?? "未知错误"}`);
      }
      await loadAll();
    } finally {
      setTestingId(null);
    }
  };

  const updateAlert = async (alertId: number, action: "ack" | "resolve") => {
    const res = await fetch("/api/admin/pipelines/alerts", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ alert_id: alertId, action }),
    });
    if (res.ok) {
      onToast("ok", action === "ack" ? "已确认告警" : "已手动解除告警");
      await loadAll();
    }
  };

  return (
    <div className="space-y-5">
      {/* Webhook Channels */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold">Webhook 告警通道（通用 JSON / 飞书签名卡片 / 企业微信）</h2>
            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
              支持 P0/P1/P2 分级路由、同类告警静默防风暴与任务成功自动推送恢复通知；Webhook 地址在列表中自动脱敏掩码
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] px-2.5 py-1 text-xs"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> 刷新
          </button>
        </div>

        {/* Add channel form */}
        <div className="mt-3 grid grid-cols-1 gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs md:grid-cols-12">
          <div className="md:col-span-2">
            <label className="mb-1 block text-[11px] text-[var(--text-muted)]">通道名称</label>
            <input
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="如：卡库运维飞书群"
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1.5"
            />
          </div>
          <div className="md:col-span-2">
            <label className="mb-1 block text-[11px] text-[var(--text-muted)]">平台模板</label>
            <select
              value={form.channel_type}
              onChange={(e) => setForm((f) => ({ ...f, channel_type: e.target.value }))}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1.5"
            >
              {Object.entries(CHANNEL_TYPE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-3">
            <label className="mb-1 block text-[11px] text-[var(--text-muted)]">Webhook URL</label>
            <input
              value={form.endpoint_url}
              onChange={(e) => setForm((f) => ({ ...f, endpoint_url: e.target.value }))}
              placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1.5 font-mono text-[11px]"
            />
          </div>
          <div className="md:col-span-2">
            <label className="mb-1 block text-[11px] text-[var(--text-muted)]">签名 Secret（可选）</label>
            <input
              type="password"
              value={form.signing_secret}
              onChange={(e) => setForm((f) => ({ ...f, signing_secret: e.target.value }))}
              placeholder="飞书签名/HMAC 密钥"
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1.5 font-mono text-[11px]"
            />
          </div>
          <div className="md:col-span-1">
            <label className="mb-1 block text-[11px] text-[var(--text-muted)]">最低级别</label>
            <select
              value={form.min_severity}
              onChange={(e) => setForm((f) => ({ ...f, min_severity: e.target.value }))}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1.5"
            >
              <option value="P0">仅 P0</option>
              <option value="P1">P0+P1</option>
              <option value="P2">全部</option>
            </select>
          </div>
          <div className="md:col-span-2 flex items-end gap-1.5">
            <button
              type="button"
              disabled={creating}
              onClick={() => void createChannel()}
              className="inline-flex w-full items-center justify-center gap-1 rounded-md bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" /> {creating ? "保存中..." : "新增通道"}
            </button>
          </div>
        </div>

        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
              <tr>
                <th className="py-2 pr-3">名称 / 模板</th>
                <th className="py-2 pr-3">脱敏地址</th>
                <th className="py-2 pr-3">级别 / 静默</th>
                <th className="py-2 pr-3">最近测试</th>
                <th className="py-2 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {channels.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-[var(--text-muted)]">
                    尚未配置外部 Webhook 通道（告警仍会实时记录在下方站内告警中心）
                  </td>
                </tr>
              ) : (
                channels.map((ch) => (
                  <tr key={ch.channel_id}>
                    <td className="py-2 pr-3">
                      <div className="font-medium">{ch.name}</div>
                      <div className="text-[10px] text-[var(--text-muted)]">
                        {CHANNEL_TYPE_LABELS[ch.channel_type] ?? ch.channel_type}
                        {ch.has_secret ? " · 已配置签名" : ""}
                      </div>
                    </td>
                    <td className="py-2 pr-3 font-mono text-[11px] text-[var(--text-muted)]">
                      {ch.endpoint_url_masked}
                    </td>
                    <td className="py-2 pr-3 text-[11px]">
                      <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono font-semibold">
                        ≥ {ch.min_severity}
                      </span>
                      <span className="ml-1.5 text-[var(--text-muted)]">
                        静默 {ch.cooldown_minutes}m{ch.notify_on_resolve ? " · 恢复通知" : ""}
                      </span>
                    </td>
                    <td className="py-2 pr-3 text-[11px]">
                      {ch.last_test_status ? (
                        <div>
                          <span
                            className={
                              ch.last_test_status === "success"
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-rose-600 dark:text-rose-400"
                            }
                          >
                            {ch.last_test_status}
                          </span>
                          <span className="ml-1 text-[10px] text-[var(--text-muted)]">
                            {fmtTime(ch.last_test_at)}
                          </span>
                          {ch.last_test_message && (
                            <div className="max-w-xs truncate text-[10px] text-[var(--text-muted)]">
                              {ch.last_test_message}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-[var(--text-muted)]">未测试</span>
                      )}
                    </td>
                    <td className="py-2 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void toggleChannel(ch)}
                          className={`rounded px-2 py-1 text-[11px] font-medium ${
                            ch.enabled
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                              : "bg-zinc-500/15 text-[var(--text-muted)]"
                          }`}
                        >
                          {ch.enabled ? "已启用" : "已暂停"}
                        </button>
                        <button
                          type="button"
                          disabled={testingId === ch.channel_id}
                          onClick={() => void sendTest(ch)}
                          className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] px-2 py-1 text-[11px] hover:bg-[var(--bg-subtle)]"
                        >
                          <Send className="h-3 w-3" /> {testingId === ch.channel_id ? "发送中" : "测试"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteChannel(ch)}
                          className="rounded p-1 text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-600"
                          title="删除通道"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Alert Events Table */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Bell className="h-4 w-4 text-[var(--accent-primary)]" />
            <span>站内告警事件账本（共 {totalEvents} 条）</span>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1"
            >
              <option value="">全部状态</option>
              <option value="firing">触发中 (firing)</option>
              <option value="acknowledged">已确认 (ack)</option>
              <option value="resolved">已恢复 (resolved)</option>
            </select>
            <select
              value={sevFilter}
              onChange={(e) => {
                setSevFilter(e.target.value);
                setPage(1);
              }}
              className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1"
            >
              <option value="">全部级别</option>
              <option value="P0">P0 阻断</option>
              <option value="P1">P1 重要</option>
              <option value="P2">P2 提示</option>
            </select>
          </div>
        </div>

        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
              <tr>
                <th className="py-2 pr-3">级别 / 状态</th>
                <th className="py-2 pr-3">数据源 / 分类</th>
                <th className="py-2 pr-3">告警标题与说明</th>
                <th className="py-2 pr-3">触发 / 恢复时间</th>
                <th className="py-2 text-right">处置</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {events.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-[var(--text-muted)]">
                    当前筛选条件下无告警事件
                  </td>
                </tr>
              ) : (
                events.map((ev) => (
                  <tr key={ev.alert_id} className="hover:bg-[var(--bg-subtle)]/40">
                    <td className="py-2 pr-3">
                      <span
                        className={`inline-block rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                          ev.severity === "P0"
                            ? "bg-rose-600 text-white"
                            : ev.severity === "P1"
                              ? "bg-amber-500 text-white"
                              : "bg-sky-500/20 text-sky-700 dark:text-sky-300"
                        }`}
                      >
                        {ev.severity}
                      </span>
                      <div className="mt-1 text-[10px] text-[var(--text-muted)]">{ev.status}</div>
                    </td>
                    <td className="py-2 pr-3 font-mono text-[11px]">
                      <div>{ev.source_key ?? "system"}</div>
                      <div className="text-[10px] text-[var(--text-muted)]">{ev.category}</div>
                    </td>
                    <td className="py-2 pr-3">
                      <div className="font-medium">{ev.title}</div>
                      <div className="mt-0.5 max-w-lg text-[11px] text-[var(--text-secondary)]">
                        {ev.message}
                      </div>
                      {ev.run_id && (
                        <button
                          type="button"
                          onClick={() => onSelectRun(ev.run_id!)}
                          className="mt-1 font-mono text-[10px] text-[var(--accent-primary)] hover:underline"
                        >
                          查看关联批次 {ev.run_id.slice(0, 8)} →
                        </button>
                      )}
                    </td>
                    <td className="py-2 pr-3 font-mono text-[10px] text-[var(--text-muted)]">
                      <div>触发：{fmtTime(ev.fired_at)}</div>
                      {ev.resolved_at && <div>恢复：{fmtTime(ev.resolved_at)}</div>}
                    </td>
                    <td className="py-2 text-right">
                      {ev.status === "firing" && (
                        <div className="inline-flex gap-1.5">
                          <button
                            type="button"
                            onClick={() => void updateAlert(ev.alert_id, "ack")}
                            className="rounded border border-[var(--border-strong)] px-2 py-0.5 text-[11px] hover:bg-[var(--bg-subtle)]"
                          >
                            确认
                          </button>
                          <button
                            type="button"
                            onClick={() => void updateAlert(ev.alert_id, "resolve")}
                            className="rounded bg-emerald-600 px-2 py-0.5 text-[11px] text-white"
                          >
                            解除
                          </button>
                        </div>
                      )}
                      {ev.status === "acknowledged" && (
                        <button
                          type="button"
                          onClick={() => void updateAlert(ev.alert_id, "resolve")}
                          className="rounded bg-emerald-600 px-2 py-0.5 text-[11px] text-white"
                        >
                          解除
                        </button>
                      )}
                      {ev.status === "resolved" && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 className="h-3.5 w-3.5" /> 已闭环
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <PaginationBar
          page={page}
          pageSize={pageSize}
          total={totalEvents}
          loading={loading}
          onPageChange={setPage}
          onPageSizeChange={(sz) => {
            setPageSize(sz);
            setPage(1);
          }}
        />
      </div>
    </div>
  );
}
