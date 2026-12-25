import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity, ArrowLeft, Ban, CheckCircle2, ChevronRight, Crown, Loader2,
  MessageSquareText, RefreshCw, Search, ShieldCheck, Sparkles, Square,
  Trash2, Users, X,
} from "lucide-react";
import { api } from "@/api/client";
import { cn } from "@/lib/utils";

const fmt = (value) => Number(value || 0).toLocaleString();
const when = (value) => {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString([], {
    day: "numeric", month: "short", hour: "numeric", minute: "2-digit",
  });
};
const initials = (name, email) => String(name || email || "B").trim().split(/\s+/).slice(0, 2)
  .map((part) => part[0]?.toUpperCase()).join("") || "B";

function Stat({ icon: Icon, label, value, hint }) {
  return (
    <div className="rounded-2xl border border-border/70 bg-background/80 p-3.5 shadow-[0_1px_0_rgba(0,0,0,0.02)]">
      <div className="flex items-center gap-2 text-muted-foreground">
        <span className="grid h-7 w-7 place-items-center rounded-full bg-primary/[0.08] text-primary"><Icon className="h-3.5 w-3.5" /></span>
        <span className="text-[11px] font-medium uppercase tracking-wide">{label}</span>
      </div>
      <p className="mt-2 text-2xl font-semibold tracking-tight text-foreground">{value}</p>
      {hint && <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{hint}</p>}
    </div>
  );
}

function ChatPopup({ user, conversations, messages, selected, busy, onSelect, onBack, onClose, onDelete }) {
  const closeRef = useRef(null);
  const messagesRef = useRef(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = oldOverflow;
    };
  }, [onClose]);
  useEffect(() => {
    if (selected) messagesRef.current?.scrollTo({ top: messagesRef.current.scrollHeight });
  }, [selected, messages.length]);

  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/45 p-0 backdrop-blur-[2px] sm:items-center sm:p-5" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={`Chats for ${user?.name || user?.email || "user"}`}
        className="flex h-[94dvh] w-full max-w-5xl flex-col overflow-hidden rounded-t-[28px] bg-background shadow-2xl sm:h-[min(820px,92dvh)] sm:rounded-[28px]">
        <header className="flex items-center gap-3 border-b border-border/70 px-4 py-3.5 sm:px-5">
          {selected && (
            <button type="button" onClick={onBack} aria-label="Back to chat list" className="grid h-10 w-10 shrink-0 place-items-center rounded-full hover:bg-accent lg:hidden">
              <ArrowLeft className="h-5 w-5" />
            </button>
          )}
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-primary/[0.1] text-sm font-semibold text-primary">
            {initials(user?.name, user?.email)}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[15px] font-semibold">{selected?.title || user?.name || "User chats"}</p>
            <p className="truncate text-xs text-muted-foreground">{user?.email} · read-only supreme view</p>
          </div>
          {selected && (
            <button type="button" onClick={() => onDelete(selected)} disabled={Boolean(busy)}
              className="hidden h-9 items-center gap-1.5 rounded-full border border-destructive/25 px-3 text-xs font-medium text-destructive hover:bg-destructive/[0.06] disabled:opacity-50 sm:inline-flex">
              <Trash2 className="h-3.5 w-3.5" /> Delete chat
            </button>
          )}
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close chat popup"
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-muted/70 hover:bg-accent focus:outline-none focus:ring-2 focus:ring-ring/30">
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="grid min-h-0 flex-1 lg:grid-cols-[320px_1fr]">
          <aside className={cn("min-h-0 overflow-y-auto border-border/70 p-3 lg:block lg:border-r", selected ? "hidden" : "block")}>
            <p className="px-2 pb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              {conversations.length} conversation{conversations.length === 1 ? "" : "s"}
            </p>
            {busy === "chats" && <p className="flex items-center gap-2 px-2 py-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading chats…</p>}
            {!busy && conversations.length === 0 && (
              <div className="rounded-2xl bg-muted/50 p-5 text-center">
                <MessageSquareText className="mx-auto h-6 w-6 text-muted-foreground" />
                <p className="mt-2 text-sm font-medium">No chats yet</p>
                <p className="mt-1 text-xs text-muted-foreground">This user has not started a conversation.</p>
              </div>
            )}
            <div className="space-y-1.5">
              {conversations.map((conversation) => (
                <button key={conversation.id} type="button" onClick={() => onSelect(conversation)}
                  className={cn("flex w-full items-center gap-3 rounded-2xl p-3 text-left transition-colors hover:bg-accent",
                    selected?.id === conversation.id && "bg-primary/[0.07] ring-1 ring-primary/15")}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] font-medium">{conversation.title || "Untitled chat"}</span>
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">{conversation.lastMessage || "No preview"}</span>
                    <span className="mt-1 block text-[11px] text-muted-foreground">{fmt(conversation.messageCount)} messages · {when(conversation.updatedAt)}</span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                </button>
              ))}
            </div>
          </aside>

          <section ref={messagesRef} className={cn("min-h-0 overflow-y-auto bg-muted/[0.28] px-4 py-5 sm:px-6 lg:block", selected ? "block" : "hidden")}>
            {!selected && (
              <div className="grid h-full place-items-center text-center">
                <div>
                  <img src="/images/biz-character.webp" alt="" className="mx-auto h-24 w-24 object-contain" />
                  <p className="mt-2 text-sm font-medium">Choose a chat</p>
                  <p className="mt-1 text-xs text-muted-foreground">Messages will open here, easy and clear.</p>
                </div>
              </div>
            )}
            {selected && busy === "messages" && <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading messages…</p>}
            {selected && !busy && messages.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground">No messages in this chat.</p>}
            <div className="mx-auto max-w-3xl space-y-3">
              {messages.map((message) => {
                const mine = message.role === "user";
                return (
                  <div key={message.id} className={cn("flex", mine ? "justify-end" : "justify-start")}>
                    <div className={cn("max-w-[88%] rounded-[20px] px-4 py-3 shadow-sm sm:max-w-[78%]",
                      mine ? "rounded-br-md bg-primary text-primary-foreground" : "rounded-bl-md border border-border/60 bg-background")}>
                      <p className={cn("text-[10px] font-semibold uppercase tracking-wide", mine ? "text-primary-foreground/70" : "text-muted-foreground")}>
                        {mine ? user?.name || "User" : message.role === "assistant" ? "Biz" : message.role} · {when(message.createdAt)}
                      </p>
                      <p className="mt-1 whitespace-pre-wrap break-words text-[13.5px] leading-relaxed">{message.content}</p>
                    </div>
                  </div>
                );
              })}
            </div>
            {selected && (
              <button type="button" onClick={() => onDelete(selected)} disabled={Boolean(busy)}
                className="mx-auto mt-6 flex h-10 items-center gap-2 rounded-full border border-destructive/25 px-4 text-xs font-medium text-destructive sm:hidden">
                <Trash2 className="h-3.5 w-3.5" /> Delete this chat
              </button>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

export default function SupremeAdmin({ accountStatus, checkUserAuth }) {
  const [overview, setOverview] = useState(null);
  const [users, setUsers] = useState([]);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [chatUser, setChatUser] = useState(null);
  const [conversations, setConversations] = useState([]);
  const [selected, setSelected] = useState(null);
  const [messages, setMessages] = useState([]);
  const [banTarget, setBanTarget] = useState(null);
  const [banReason, setBanReason] = useState("");
  const adminMode = Boolean(accountStatus?.adminMode);

  const load = useCallback(async (term = search) => {
    if (!adminMode) return;
    setBusy((current) => current || "load");
    try {
      const [nextOverview, nextUsers] = await Promise.all([api.admin.overview(), api.admin.users(term)]);
      setOverview(nextOverview);
      setUsers(nextUsers.users || []);
      setError("");
    } catch (requestError) {
      setError(requestError.message || "Admin control room couldn't load.");
    } finally {
      setBusy((current) => current === "load" ? "" : current);
    }
  }, [adminMode, search]);

  useEffect(() => { void load(""); }, [adminMode]); // eslint-disable-line react-hooks/exhaustive-deps

  const visibleUsers = useMemo(() => users.filter((user) => (
    filter === "all" || (filter === "banned" ? user.banned : !user.banned)
  )), [users, filter]);

  const toggleMode = async () => {
    setBusy("mode"); setError(""); setNotice("");
    try {
      await api.admin.setMode(!adminMode);
      await checkUserAuth();
      setNotice(!adminMode ? "Welcome, Boss. Supreme power is active." : "Admin mode is off. Biz is back to normal view.");
      if (adminMode) { setOverview(null); setUsers([]); setChatUser(null); }
    } catch (requestError) {
      setError(requestError.message || "Admin mode couldn't be changed.");
    } finally { setBusy(""); }
  };

  const openChats = async (target) => {
    setChatUser(target); setConversations([]); setSelected(null); setMessages([]); setBusy("chats"); setError("");
    try {
      const result = await api.admin.userConversations(target.id);
      setConversations(result.conversations || []);
    } catch (requestError) {
      setError(requestError.message || "Chats couldn't be loaded.");
    } finally { setBusy(""); }
  };

  const openConversation = async (conversation) => {
    setSelected(conversation); setMessages([]); setBusy("messages"); setError("");
    try {
      const result = await api.admin.conversationMessages(conversation.id);
      setMessages(result.messages || []);
    } catch (requestError) {
      setError(requestError.message || "Messages couldn't be loaded.");
    } finally { setBusy(""); }
  };

  const deleteConversation = async (conversation) => {
    if (!window.confirm(`Delete “${conversation.title || "this chat"}” permanently?`)) return;
    setBusy("delete-chat"); setError("");
    try {
      await api.admin.deleteConversation(conversation.id);
      setConversations((current) => current.filter((item) => item.id !== conversation.id));
      setSelected(null); setMessages([]);
      setNotice("Chat deleted.");
      void load();
    } catch (requestError) {
      setError(requestError.message || "Chat couldn't be deleted.");
    } finally { setBusy(""); }
  };

  const changeBan = async () => {
    if (!banTarget) return;
    const action = banTarget.banned ? "unban" : "ban";
    setBusy(`ban-${banTarget.id}`); setError(""); setNotice("");
    try {
      const { user } = action === "ban"
        ? await api.admin.banUser(banTarget.id, banReason)
        : await api.admin.unbanUser(banTarget.id);
      setUsers((current) => current.map((item) => item.id === user.id ? { ...item, ...user } : item));
      setNotice(action === "ban" ? `${user.email} has been disabled.` : `${user.email} is active again.`);
      setBanTarget(null); setBanReason("");
      void load();
    } catch (requestError) {
      setError(requestError.message || "Admin action failed.");
    } finally { setBusy(""); }
  };

  const cancelJob = async (job) => {
    if (!window.confirm(`Stop this task for ${job.userEmail}?`)) return;
    setBusy(`job-${job.id}`); setError("");
    try {
      await api.admin.cancelJob(job.id);
      setNotice("Task stop requested.");
      await load();
    } catch (requestError) {
      setError(requestError.message || "Task couldn't be stopped.");
    } finally { setBusy(""); }
  };

  return (
    <div className="overflow-hidden rounded-[28px] border border-primary/15 bg-[linear-gradient(145deg,hsl(var(--primary)/0.07),transparent_45%)] p-4 sm:p-6">
      <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
        <div className="relative mx-auto shrink-0 sm:mx-0">
          <img src="/images/biz-character.webp" alt="Biz" className="h-28 w-28 rounded-[28px] bg-white object-contain p-2 shadow-sm ring-1 ring-border/60" />
          <span className="absolute -right-2 -top-2 grid h-9 w-9 place-items-center rounded-full bg-primary text-primary-foreground shadow"><Crown className="h-4 w-4" /></span>
        </div>
        <div className="min-w-0 flex-1 text-center sm:text-left">
          <p className="inline-flex items-center gap-1.5 rounded-full bg-primary/[0.09] px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-primary">
            <Sparkles className="h-3.5 w-3.5" /> Supreme admin
          </p>
          <h3 className="mt-3 text-2xl font-semibold tracking-tight">Welcome back, Boss 👋</h3>
          <p className="mx-auto mt-1.5 max-w-xl text-sm leading-relaxed text-muted-foreground sm:mx-0">
            Your Biz control room. See everybody, open any chat in a popup, stop tasks, manage accounts and check Biz brain — only alphatekxcompany@gmail.com can enter.
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2 sm:justify-start">
            <button type="button" role="switch" aria-checked={adminMode} disabled={Boolean(busy)} onClick={toggleMode}
              className={cn("inline-flex h-11 items-center gap-2.5 rounded-full px-4 text-sm font-semibold shadow-sm transition disabled:opacity-50",
                adminMode ? "bg-primary text-primary-foreground" : "border border-border bg-background hover:bg-accent")}>
              {busy === "mode" ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
              Admin mode {adminMode ? "ON" : "OFF"}
              <span className={cn("relative h-6 w-11 rounded-full", adminMode ? "bg-white/25" : "bg-muted")}>
                <span className={cn("absolute top-1 h-4 w-4 rounded-full bg-white shadow transition-transform", adminMode ? "translate-x-6" : "translate-x-1")} />
              </span>
            </button>
            {adminMode && (
              <button type="button" onClick={() => load()} disabled={Boolean(busy)} className="inline-flex h-11 items-center gap-2 rounded-full border border-border bg-background px-4 text-sm font-medium hover:bg-accent disabled:opacity-50">
                <RefreshCw className={cn("h-4 w-4", busy === "load" && "animate-spin")} /> Refresh
              </button>
            )}
          </div>
        </div>
      </div>

      {notice && <p role="status" className="mt-4 flex items-center gap-2 rounded-2xl bg-primary/[0.08] px-4 py-3 text-sm text-primary"><CheckCircle2 className="h-4 w-4 shrink-0" />{notice}</p>}
      {error && <p role="alert" className="mt-4 rounded-2xl bg-destructive/[0.07] px-4 py-3 text-sm text-destructive">{error}</p>}

      {!adminMode && (
        <p className="mt-5 rounded-2xl border border-dashed border-border bg-background/60 px-4 py-4 text-center text-sm text-muted-foreground">
          Turn Admin mode ON when you want full control. Regular users never see this room or Biz brain details.
        </p>
      )}

      {adminMode && (
        <div className="mt-6 space-y-6">
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
            <Stat icon={Users} label="Users" value={fmt(overview?.users?.total)} hint={`${fmt(overview?.users?.new7d)} new this week · ${fmt(overview?.users?.banned)} banned`} />
            <Stat icon={MessageSquareText} label="Chats" value={fmt(overview?.chats?.conversations)} hint={`${fmt(overview?.chats?.messages)} messages · ${fmt(overview?.chats?.active24h)} active today`} />
            <Stat icon={Activity} label="Active tasks" value={fmt(overview?.jobs?.active)} hint={`${fmt(overview?.jobs?.running)} running · ${fmt(overview?.jobs?.queued)} queued`} />
            <Stat icon={ShieldCheck} label="Approvals" value={fmt(overview?.approvals?.pending)} hint="Waiting for a decision" />
          </div>

          <section aria-label="People" className="rounded-[24px] border border-border/70 bg-background/75 p-3.5 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h4 className="text-base font-semibold">People</h4>
                <p className="text-xs text-muted-foreground">Tap View chats — it opens as an easy popup.</p>
              </div>
              <div className="flex rounded-full bg-muted/70 p-1" aria-label="Filter users">
                {["all", "active", "banned"].map((item) => (
                  <button key={item} type="button" aria-pressed={filter === item} onClick={() => setFilter(item)}
                    className={cn("rounded-full px-3 py-1.5 text-xs font-medium capitalize", filter === item ? "bg-background shadow-sm" : "text-muted-foreground")}>{item}</button>
                ))}
              </div>
            </div>
            <form className="mt-4 flex gap-2" onSubmit={(event) => { event.preventDefault(); void load(search); }}>
              <label className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search name or email" aria-label="Search users"
                  className="h-11 w-full rounded-full border border-border bg-background pl-10 pr-4 text-sm outline-none focus:ring-2 focus:ring-ring/20" />
              </label>
              <button type="submit" className="h-11 rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground">Search</button>
            </form>
            <div className="mt-3 divide-y divide-border/60">
              {visibleUsers.map((target) => (
                <div key={target.id} className="flex flex-col gap-3 py-3.5 sm:flex-row sm:items-center">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold">{initials(target.name, target.email)}</span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold">{target.name || "Biz user"} {target.isAdmin && <span className="ml-1 rounded-full bg-primary/[0.09] px-2 py-0.5 text-[10px] font-semibold text-primary">SUPREME</span>}</p>
                      <p className="truncate text-xs text-muted-foreground">{target.email}</p>
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        <span className={target.banned ? "font-medium text-destructive" : "font-medium text-primary"}>{target.banned ? "Banned" : "Active"}</span>
                        {` · ${fmt(target.conversationCount)} chats · ${fmt(target.jobCount)} tasks · joined ${when(target.createdAt)}`}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-2 pl-14 sm:pl-0">
                    <button type="button" onClick={() => openChats(target)} disabled={Boolean(busy)}
                      className="inline-flex h-10 items-center gap-2 rounded-full bg-primary px-4 text-xs font-semibold text-primary-foreground disabled:opacity-50">
                      <MessageSquareText className="h-4 w-4" /> View chats
                    </button>
                    {!target.isAdmin && (
                      <button type="button" onClick={() => { setBanTarget(target); setBanReason(""); }} disabled={Boolean(busy)}
                        className={cn("inline-flex h-10 items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium disabled:opacity-50",
                          target.banned ? "border-primary/25 text-primary hover:bg-primary/[0.06]" : "border-destructive/25 text-destructive hover:bg-destructive/[0.06]")}>
                        <Ban className="h-3.5 w-3.5" /> {target.banned ? "Unban" : "Ban"}
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {visibleUsers.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">No people match this view.</p>}
            </div>
          </section>

          <section aria-label="Recent tasks" className="rounded-[24px] border border-border/70 bg-background/75 p-3.5 sm:p-5">
            <h4 className="text-base font-semibold">Recent Biz tasks</h4>
            <p className="text-xs text-muted-foreground">Stop any queued or running task from here.</p>
            <div className="mt-3 divide-y divide-border/60">
              {(overview?.recentJobs || []).map((job) => (
                <div key={job.id} className="flex items-center gap-3 py-3">
                  <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full",
                    job.status === "completed" ? "bg-primary" : job.status === "failed" ? "bg-destructive" : job.status === "cancelled" ? "bg-muted-foreground" : "animate-pulse bg-amber-500")} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium">{job.title}</p>
                    <p className="truncate text-[11px] text-muted-foreground">{job.userEmail} · {job.status.replaceAll("_", " ")} · {when(job.updatedAt)}{job.error ? ` · ${job.error}` : ""}</p>
                  </div>
                  {["queued", "running", "waiting_approval"].includes(job.status) && (
                    <button type="button" onClick={() => cancelJob(job)} disabled={Boolean(busy)}
                      className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-destructive/25 px-3 text-xs font-medium text-destructive disabled:opacity-50">
                      {busy === `job-${job.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Square className="h-3.5 w-3.5" />} Stop
                    </button>
                  )}
                </div>
              ))}
              {(overview?.recentJobs || []).length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No tasks yet.</p>}
            </div>
            <p className="mt-3 text-[11px] text-muted-foreground">
              Guest tasks: {fmt(Object.values(overview?.guestJobs || {}).reduce((sum, value) => sum + Number(value || 0), 0))} · Sponsor campaigns: {fmt(Object.values(overview?.campaigns || {}).reduce((sum, value) => sum + Number(value || 0), 0))}
              {overview?.generatedAt ? ` · Updated ${when(overview.generatedAt)}` : ""}
            </p>
          </section>
        </div>
      )}

      {chatUser && (
        <ChatPopup user={chatUser} conversations={conversations} messages={messages} selected={selected} busy={busy}
          onSelect={openConversation} onBack={() => { setSelected(null); setMessages([]); }}
          onClose={() => { setChatUser(null); setSelected(null); setMessages([]); }} onDelete={deleteConversation} />
      )}

      {banTarget && (
        <div className="fixed inset-0 z-[95] flex items-end justify-center bg-black/45 p-0 sm:items-center sm:p-5" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setBanTarget(null); }}>
          <div role="alertdialog" aria-modal="true" aria-label={`${banTarget.banned ? "Unban" : "Ban"} ${banTarget.email}`}
            className="w-full max-w-md rounded-t-[28px] bg-background p-6 shadow-2xl sm:rounded-[28px]">
            <span className={cn("grid h-12 w-12 place-items-center rounded-full", banTarget.banned ? "bg-primary/[0.09] text-primary" : "bg-destructive/[0.08] text-destructive")}>
              <Ban className="h-5 w-5" />
            </span>
            <h4 className="mt-4 text-lg font-semibold">{banTarget.banned ? "Welcome them back?" : "Ban this account?"}</h4>
            <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
              {banTarget.banned
                ? `${banTarget.email} will be able to use Biz again.`
                : `${banTarget.email} will be signed out of Biz work and queued tasks will stop. Their data stays saved.`}
            </p>
            {!banTarget.banned && (
              <label className="mt-4 block text-xs font-medium text-muted-foreground">
                Reason they will see (optional)
                <textarea value={banReason} onChange={(event) => setBanReason(event.target.value)} rows={3} maxLength={300}
                  className="mt-1.5 w-full rounded-2xl border border-border bg-background p-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-ring/20" />
              </label>
            )}
            <div className="mt-5 flex gap-2">
              <button type="button" onClick={() => setBanTarget(null)} className="h-11 flex-1 rounded-full border border-border text-sm font-medium hover:bg-accent">Cancel</button>
              <button type="button" onClick={changeBan} disabled={Boolean(busy)}
                className={cn("inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-full text-sm font-semibold text-white disabled:opacity-50",
                  banTarget.banned ? "bg-primary" : "bg-destructive")}>
                {busy && <Loader2 className="h-4 w-4 animate-spin" />} {banTarget.banned ? "Unban" : "Ban account"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
