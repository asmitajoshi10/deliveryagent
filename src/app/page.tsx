"use client";

import { useEffect, useState, useCallback } from "react";

interface TimelineEvent {
  type: string;
  title: string;
  detail?: string;
  timestamp: string;
}

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

interface Conversation {
  id: string;
  status: "open" | "resolved" | "rto" | "opted_out" | "escalated";
  messages: ChatMessage[];
  timeline?: TimelineEvent[];
  reminderSent?: boolean;
  humanTakeover?: boolean;
  resolvedAt?: string;
  ndr: {
    awb: string;
    reason_code?: string;
    courier_remark?: string;
    attempt_no?: number;
    brand?: string;
    payment_mode?: string;
    cod_amount?: number;
    customer?: {
      name?: string;
      phone?: string;
      preferred_language?: string | null;
    };
    address?: {
      line1?: string;
      city?: string;
      pincode?: string;
    };
  };
}

interface Metrics {
  total: number;
  open: number;
  resolved: number;
  rto: number;
  opted_out: number;
  escalated: number;
}

const STATUS_BADGE: Record<Conversation["status"], string> = {
  open: "bg-amber-100 text-amber-800 border-amber-200",
  resolved: "bg-emerald-100 text-emerald-800 border-emerald-200",
  rto: "bg-rose-100 text-rose-800 border-rose-200",
  opted_out: "bg-slate-200 text-slate-700 border-slate-300",
  escalated: "bg-purple-100 text-purple-800 border-purple-200",
};

export default function OpsConsolePage() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [metrics, setMetrics] = useState<Metrics>({
    total: 0,
    open: 0,
    resolved: 0,
    rto: 0,
    opted_out: 0,
    escalated: 0,
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [reasonFilter, setReasonFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [replyMode, setReplyMode] = useState<"human" | "customer">("customer");
  const [inputText, setInputText] = useState("");
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3000);
  };

  const fetchOps = useCallback(async () => {
    try {
      const res = await fetch("/api/ops");
      const data = await res.json();
      if (data.conversations) {
        setConversations(data.conversations);
        setMetrics(data.metrics);
        if (!selectedId && data.conversations.length > 0) {
          setSelectedId(data.conversations[0].id);
        }
      }
    } catch {
      showToast("Failed to load Ops data");
    }
  }, [selectedId]);

  useEffect(() => {
    fetchOps();
  }, [fetchOps]);

  const handleSync = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/ops", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync", limit: 15 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Sync failed");
      setConversations(data.conversations || []);
      await fetchOps();
      showToast(`Synced ${data.fetched} NDRs (${data.created} new)`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Sync failed");
    } finally {
      setLoading(false);
    }
  };

  const handleSendReminder = async (id: string) => {
    setLoading(true);
    try {
      const res = await fetch("/api/ops", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reminder", conversationId: id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Reminder blocked");
      await fetchOps();
      showToast("1 reminder sent");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Reminder failed");
    } finally {
      setLoading(false);
    }
  };

  const handleToggleTakeover = async (id: string, enabled: boolean) => {
    setLoading(true);
    try {
      const res = await fetch("/api/ops", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "toggle_takeover",
          conversationId: id,
          enabled,
        }),
      });
      if (!res.ok) throw new Error("Toggle failed");
      await fetchOps();
      showToast(enabled ? "Human takeover ON (AI paused)" : "AI agent resumed");
    } catch {
      showToast("Failed to toggle takeover");
    } finally {
      setLoading(false);
    }
  };

  const handleSendMessage = async () => {
    if (!selectedId || !inputText.trim()) return;
    setLoading(true);
    try {
      const res = await fetch("/api/ops", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: replyMode === "human" ? "human_reply" : "customer_reply",
          conversationId: selectedId,
          text: inputText.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Send failed");
      setInputText("");
      await fetchOps();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Send failed");
    } finally {
      setLoading(false);
    }
  };

  const reasons = Array.from(
    new Set(conversations.map((c) => c.ndr.reason_code || "unknown"))
  );

  const filtered = conversations.filter((c) => {
    if (statusFilter !== "all" && c.status !== statusFilter) return false;
    if (
      reasonFilter !== "all" &&
      (c.ndr.reason_code || "unknown") !== reasonFilter
    )
      return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      return (
        c.ndr.awb.toLowerCase().includes(q) ||
        (c.ndr.address?.city || "").toLowerCase().includes(q) ||
        (c.ndr.reason_code || "").toLowerCase().includes(q)
      );
    }
    return true;
  });

  const selected = conversations.find((c) => c.id === selectedId) || null;
  const rescueRate =
    metrics.total > 0 ? Math.round((metrics.resolved / metrics.total) * 100) : 0;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Header */}
      <header className="border-b bg-white px-6 py-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight">
            Dellivery NDR Rescue 
          </h1>
          <p className="text-xs text-slate-500">
            Built by Asmita to track Live NDR recovery, human takeover, 1-reminder cap &amp; event timeline
          </p>
        </div>
        <div className="flex items-center gap-3">
          {toast && (
            <span className="rounded-md bg-slate-900 px-3 py-1.5 text-xs text-white">
              {toast}
            </span>
          )}
          <button
            onClick={fetchOps}
            disabled={loading}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium hover:bg-slate-50 disabled:opacity-50"
          >
            Refresh
          </button>
          <button
            onClick={handleSync}
            disabled={loading}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {loading ? "Working..." : "Sync Live NDRs"}
          </button>
        </div>
      </header>

      {/* Metrics Bar */}
      <section className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 px-6 py-4">
        {[
          { label: "Total", value: metrics.total, color: "text-slate-900" },
          { label: "Rescue Rate", value: `${rescueRate}%`, color: "text-emerald-700" },
          { label: "Open", value: metrics.open, color: "text-amber-700" },
          { label: "Rescued", value: metrics.resolved, color: "text-emerald-700" },
          { label: "RTO", value: metrics.rto, color: "text-rose-700" },
          { label: "Opted Out", value: metrics.opted_out, color: "text-slate-600" },
          { label: "Escalated", value: metrics.escalated, color: "text-purple-700" },
        ].map((m) => (
          <div
            key={m.label}
            className="rounded-xl border border-slate-200 bg-white p-3"
          >
            <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
              {m.label}
            </div>
            <div className={`text-2xl font-bold mt-0.5 ${m.color}`}>{m.value}</div>
          </div>
        ))}
      </section>

      {/* Main 3-Column Workspace */}
      <main className="grid grid-cols-1 lg:grid-cols-12 gap-4 px-6 pb-8">
        {/* Left: NDR List & Filters */}
        <aside className="lg:col-span-3 rounded-xl border border-slate-200 bg-white flex flex-col max-h-[72vh]">
          <div className="p-3 border-b space-y-2">
            <input
              type="text"
              placeholder="Search AWB, city, reason..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:outline-none focus:border-indigo-500"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="rounded-lg border border-slate-300 px-2 py-1 text-xs bg-white"
              >
                <option value="all">All Status</option>
                <option value="open">Open</option>
                <option value="resolved">Rescued</option>
                <option value="rto">RTO</option>
                <option value="opted_out">Opted Out</option>
                <option value="escalated">Escalated</option>
              </select>
              <select
                value={reasonFilter}
                onChange={(e) => setReasonFilter(e.target.value)}
                className="rounded-lg border border-slate-300 px-2 py-1 text-xs bg-white"
              >
                <option value="all">All Reasons</option>
                {reasons.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="overflow-y-auto divide-y divide-slate-100 flex-1">
            {filtered.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">
                No conversations yet. Click &ldquo;Sync Live NDRs&rdquo; above.
              </div>
            ) : (
              filtered.map((c) => (
                <button
                  key={c.id}
                  onClick={() => setSelectedId(c.id)}
                  className={`w-full text-left p-3 hover:bg-slate-50 transition ${
                    selectedId === c.id ? "bg-indigo-50/70" : ""
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-slate-900">
                      {c.ndr.awb}
                    </span>
                    <span
                      className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                        STATUS_BADGE[c.status]
                      }`}
                    >
                      {c.status}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-600 mt-1 truncate">
                    {c.ndr.reason_code || "Failed delivery"} •{" "}
                    {c.ndr.payment_mode || "—"}
                  </div>
                  {c.humanTakeover && (
                    <span className="inline-block mt-1 text-[10px] font-medium text-purple-700 bg-purple-50 px-1.5 py-0.5 rounded">
                      Human Takeover Active
                    </span>
                  )}
                </button>
              ))
            )}
          </div>
        </aside>

        {/* Center: Conversation Thread */}
        <section className="lg:col-span-6 rounded-xl border border-slate-200 bg-white flex flex-col max-h-[72vh]">
          {!selected ? (
            <div className="flex-1 flex items-center justify-center p-8 text-sm text-slate-400">
              Select a shipment from the left to inspect its rescue chat.
            </div>
          ) : (
            <>
              <div className="p-4 border-b flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-bold">
                      {selected.ndr.awb}
                    </span>
                    <span
                      className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${
                        STATUS_BADGE[selected.status]
                      }`}
                    >
                      {selected.status}
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    {selected.ndr.reason_code || "NDR"} •{" "}
                    {selected.ndr.address?.city || "Unknown city"} (
                    {selected.ndr.address?.pincode || "—"}) •{" "}
                    {selected.ndr.payment_mode || "—"}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => handleSendReminder(selected.id)}
                    disabled={loading || selected.reminderSent}
                    className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-40"
                  >
                    {selected.reminderSent ? "Reminder Sent (1/1)" : "Send Reminder"}
                  </button>
                  <button
                    onClick={() =>
                      handleToggleTakeover(selected.id, !selected.humanTakeover)
                    }
                    disabled={loading}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                      selected.humanTakeover
                        ? "bg-purple-600 text-white hover:bg-purple-700"
                        : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    {selected.humanTakeover ? "Resume AI" : "Human Takeover"}
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50">
                {selected.messages.map((m, i) => (
                  <div
                    key={i}
                    className={`flex ${
                      m.role === "assistant" ? "justify-end" : "justify-start"
                    }`}
                  >
                    <div
                      className={`max-w-[80%] rounded-2xl px-4 py-2 text-sm shadow-sm ${
                        m.role === "assistant"
                          ? "bg-indigo-600 text-white rounded-br-none"
                          : "bg-white text-slate-800 border border-slate-200 rounded-bl-none"
                      }`}
                    >
                      <div className="text-[10px] opacity-75 mb-0.5">
                        {m.role === "assistant" ? "Agent" : "Customer"}
                      </div>
                      <p className="whitespace-pre-wrap">{m.content}</p>
                    </div>
                  </div>
                ))}
              </div>

              <div className="p-3 border-t bg-white space-y-2">
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-slate-500">Send as:</span>
                  <button
                    onClick={() => setReplyMode("customer")}
                    className={`px-2.5 py-1 rounded-md font-medium ${
                      replyMode === "customer"
                        ? "bg-slate-900 text-white"
                        : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    Customer (test AI)
                  </button>
                  <button
                    onClick={() => setReplyMode("human")}
                    className={`px-2.5 py-1 rounded-md font-medium ${
                      replyMode === "human"
                        ? "bg-purple-600 text-white"
                        : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    Human Ops Agent
                  </button>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={inputText}
                    onChange={(e) => setInputText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleSendMessage();
                    }}
                    placeholder={
                      replyMode === "human"
                        ? "Type a manual human ops reply..."
                        : "Type a simulated customer reply..."
                    }
                    className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-indigo-500"
                  />
                  <button
                    onClick={handleSendMessage}
                    disabled={loading || !inputText.trim()}
                    className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    Send
                  </button>
                </div>
              </div>
            </>
          )}
        </section>

        {/* Right: Per-Shipment Event Timeline */}
        <aside className="lg:col-span-3 rounded-xl border border-slate-200 bg-white flex flex-col max-h-[72vh]">
          <div className="p-3 border-b">
            <h2 className="text-xs font-bold uppercase tracking-wide text-slate-600">
              Event Timeline
            </h2>
          </div>
          <div className="overflow-y-auto p-3 space-y-3 flex-1">
            {!selected || !selected.timeline || selected.timeline.length === 0 ? (
              <div className="text-xs text-slate-400 text-center py-6">
                No timeline events recorded yet.
              </div>
            ) : (
              selected.timeline.map((ev, idx) => (
                <div
                  key={idx}
                  className="border-l-2 border-indigo-300 pl-3 py-0.5"
                >
                  <div className="text-[11px] font-semibold text-slate-800">
                    {ev.title}
                  </div>
                  <div className="text-[10px] font-mono text-indigo-600">
                    {ev.type}
                  </div>
                  {ev.detail && (
                    <div className="text-[11px] text-slate-500 mt-0.5 break-words">
                      {ev.detail}
                    </div>
                  )}
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    {new Date(ev.timestamp).toLocaleTimeString()}
                  </div>
                </div>
              ))
            )}
          </div>
        </aside>
      </main>
    </div>
  );
}