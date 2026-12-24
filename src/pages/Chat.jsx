import React, { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowDown } from "lucide-react";

import ChatWelcome from "@/components/chat/ChatWelcome";
import { PAGE_WIDTH_CLASS } from "@/components/layout/PageContainer";
import JobProgress, { BizTypingAvatar } from "@/components/chat/JobProgress";
import MessageList from "@/components/chat/MessageList";
import Composer from "@/components/chat/Composer";
import QuestionCard, { getClarificationQuestions } from "@/components/chat/QuestionCard";
import VoiceMode from "@/components/voice/VoiceMode";
import { BizBrowserPreview, mergeBizBrowserProgress } from "@/components/chat/LiveVideo.js";
import BizComputerMonitor from "@/components/chat/BizComputerMonitor.jsx";
import { useComputerAgent } from "@/components/computer/ComputerAgentContext";
import { api, boundedPoll } from "@/api/client";
import { watchJobStream } from "@/api/job-stream";
import { useAuth } from "@/lib/AuthContext";
import { isUiPreview } from "@/lib/ui-preview";
import { getAdsOptOut, setAdsOptOut, useAdsOptOut } from "@/lib/ads-preference";
import { bizPresence, isBizDoneStatus } from "@/lib/biz-presence";
import { isScrollUpGesture, nextPinnedState, shouldShowJump, touchScrollUp } from "@/lib/chat-scroll";
import { shouldClearBrowserProgress, terminalJobResponse } from "@/lib/job-result";
import {
  addResumePlaceholders,
  loadPendingJobs,
  otherPendingJobs,
  pendingForConversation,
  persistPendingJobs,
  reconcileJobResultMessage,
  reconcilePendingJobs,
  removePendingJob,
  resumedAssistantId,
  upsertPendingJob,
} from "@/lib/pending-jobs";
import { shouldShowBizComputerMonitor } from "@/components/chat/biz-computer-monitor-state.js";
import { loadDraft, saveDraft } from "@/lib/resilience";

const COMPUTER_MODE_KEY = "biz-computer-mode-v1";

// EX-27: pending jobs are a per-job list (multi-job, multi-chat,
// voice included). Saving one never evicts another, and clearing
// removes only the job that finished.
function savePendingJob(pending) {
  try { upsertPendingJob(localStorage, pending); } catch {}
}

function clearPendingJob(jobId) {
  if (!jobId) return;
  try { removePendingJob(localStorage, jobId); } catch {}
}

function userTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

export default function Chat() {
  const { conversationId } = useParams();
  const navigate = useNavigate();
  const scrollRef = useRef(null);
  const scrollFrameRef = useRef(null);
  // Scroll-stability: auto-follow only while pinned to the bottom.
  // Scrolling up to watch Biz browse unpins; progress polls and live
  // frames must never yank the user's position (the shaking bug).
  const pinnedRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const lastScrollHeightRef = useRef(0);
  const touchStartYRef = useRef(null);
  const prevMessageCountRef = useRef(0);
  const loadedIdRef = useRef(null);
  // One abort controller per in-flight job poll (multi-job): leaving
  // the chat aborts every poll here, but pending entries stay saved
  // so returning resumes each job exactly once.
  const pollControllersRef = useRef(new Map());
  const resumedJobsRef = useRef(new Set());
  const conversationIdRef = useRef(conversationId || null);
  conversationIdRef.current = conversationId || null;
  const bizDoneTimerRef = useRef(null);
  const commandMessagesRef = useRef(new Map());
  const connectionNoticeRef = useRef("");
  const computerAgent = useComputerAgent();
  const { user, accountStatus, checkUserAuth } = useAuth();

  const [messages, setMessages] = useState([]);
  const [value, setValue] = useState(() => loadDraft(globalThis.localStorage, conversationId));
  const draftKeyRef = useRef(conversationId || "new");
  // Drafts survive reloads/tab kills, per chat, and never leak into
  // another chat: load on switch, save only for the loaded chat.
  useEffect(() => {
    const key = conversationId || "new";
    if (draftKeyRef.current !== key) {
      draftKeyRef.current = key;
      setValue(loadDraft(globalThis.localStorage, conversationId));
    }
  }, [conversationId]);
  useEffect(() => {
    if (draftKeyRef.current === (conversationId || "new")) {
      saveDraft(globalThis.localStorage, conversationId, value);
    }
  }, [value, conversationId]);
  const [loading, setLoading] = useState(Boolean(conversationId));
  const [bizSuccessPulse, setBizSuccessPulse] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [failedSend, setFailedSend] = useState(null);
  const [limitRetryAt, setLimitRetryAt] = useState(null);
  const [limitCountdown, setLimitCountdown] = useState(0);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [activeJobId, setActiveJobId] = useState(null);
  const [otherPending, setOtherPending] = useState([]);
  const [jobProgress, setJobProgress] = useState("");
  const [jobSteps, setJobSteps] = useState([]);
  const [bizBrowserProgress, setBizBrowserProgress] = useState(null);
  const [coderBuildProgress, setCoderBuildProgress] = useState(null);
  const [computerMode, setComputerModeState] = useState(() => {
    try { return /** @type {"laptop" | "biz"} */ (localStorage.getItem(COMPUTER_MODE_KEY) === "biz" ? "biz" : "laptop"); } catch { return "laptop"; }
  });
  const setComputerMode = useCallback((mode) => {
    setComputerModeState(mode);
    try { localStorage.setItem(COMPUTER_MODE_KEY, mode); } catch {}
  }, []);
  const [, setBuddyJobStage] = useState("");
  const [showJump, setShowJump] = useState(false);
  const [projects, setProjects] = useState([]);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  // Done shows briefly only for truly completed work, then Ready.
  // Failed/cancelled/waiting-approval clears straight to Ready.
  const markBizDone = useCallback((done) => {
    window.clearTimeout(bizDoneTimerRef.current);
    setBizSuccessPulse(Boolean(done));
    if (done) {
      bizDoneTimerRef.current = window.setTimeout(() => setBizSuccessPulse(false), 1800);
    }
  }, []);

  const registerPoll = useCallback((jobId) => {
    const controller = new AbortController();
    pollControllersRef.current.set(jobId, controller);
    return controller;
  }, []);
  const unregisterPoll = useCallback((jobId, controller) => {
    if (pollControllersRef.current.get(jobId) === controller) {
      pollControllersRef.current.delete(jobId);
    }
  }, []);
  const abortAllPolls = useCallback(() => {
    for (const controller of pollControllersRef.current.values()) controller.abort();
    pollControllersRef.current.clear();
    resumedJobsRef.current.clear();
  }, []);
  // A job closure may only write UI state while its own chat is still
  // open; after leaving, its pending entry (not stale state writes
  // into the next chat) carries it to the return visit.
  const stillInChat = useCallback(
    (originConversationId) => (conversationIdRef.current || null) === (originConversationId || null),
    [],
  );

  const bizWorking = Boolean(activeJobId || sending);
  // Presence lives in the top-centre header avatar (Muse-style), not a
  // side row in the conversation.
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("biz-presence", {
      detail: bizPresence({ working: bizWorking, done: bizSuccessPulse }),
    }));
  }, [bizWorking, bizSuccessPulse]);
  // Biz is free for everyone: no plan gate. Sponsored cards show only
  // when account truth is known and neither the account nor this
  // device has opted out (opting out is free and persistent).
  const localAdsOptOut = useAdsOptOut();
  const showAds = !isUiPreview() && Boolean(accountStatus) && !accountStatus.adsOptOut && !localAdsOptOut;
  // A device opt-out made as a guest follows the user into their
  // account; an account opt-out is mirrored onto this device.
  useEffect(() => {
    if (!accountStatus) return;
    if (accountStatus.adsOptOut) setAdsOptOut(true);
    else if (getAdsOptOut()) void api.auth.setAdsOptOut(true).then(() => checkUserAuth()).catch(() => {});
  }, [accountStatus, checkUserAuth]);

  useEffect(() => {
    if (!limitRetryAt) return undefined;
    const updateCountdown = () => {
      const remaining = Math.max(0, Math.ceil((Date.parse(limitRetryAt) - Date.now()) / 1000));
      setLimitCountdown(remaining);
      if (remaining === 0) {
        setLimitRetryAt(null);
        // Keep the banner when a failed send is waiting so Retry stays reachable.
        if (!failedSend) {
          setError((current) => /(?:chat|tool job) limit reached/i.test(current) ? "" : current);
        }
      }
    };
    updateCountdown();
    const timer = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(timer);
  }, [limitRetryAt, failedSend]);

  // The answer has arrived: show it in full immediately and stop typing
  // in the same render, Muse-style. No fake typewriter re-typing a
  // completed reply (real streaming partials already showed live).
  const showAssistantReply = useCallback((messageId, response, done) => {
    const text = String(response || "");
    setMessages((previous) => previous.map((message) =>
      message.id === messageId ? { ...message, content: text, isTyping: false } : message
    ));
    markBizDone(done);
  }, [markBizDone]);

  useEffect(() => () => {
    window.clearTimeout(bizDoneTimerRef.current);
    if (scrollFrameRef.current !== null) window.cancelAnimationFrame(scrollFrameRef.current);
  }, []);

  useEffect(() => {
    if (loadedIdRef.current !== (conversationId || null)) {
      markBizDone(false);
      pinnedRef.current = true;
      setShowJump(false);
    }
  }, [conversationId, markBizDone]);
  const handleBizBrowserStreamEnded = useCallback(() => {
    setBizBrowserProgress((current) => current
      ? { ...current, stream_open: false }
      : current);
  }, []);

  useEffect(() => {
    if (isUiPreview()) return undefined;
    let active = true;
    api.projects.list()
      .then(({ items }) => {
        if (active) setProjects(items || []);
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => () => abortAllPolls(), [abortAllPolls]);

  useEffect(() => {
    if (computerAgent.status !== "connected") {
      connectionNoticeRef.current = "";
      return;
    }
    const noticeKey = conversationId || "new";
    if (loading || connectionNoticeRef.current === noticeKey) return;
    connectionNoticeRef.current = noticeKey;
    setMessages((previous) => [
      ...previous,
      {
        id: `computer-connected-${Date.now()}`,
        role: "assistant",
        content: "Connected ✅ - Biz can now use your laptop!",
      },
    ]);
  }, [computerAgent.status, conversationId, loading]);

  useEffect(() => {
    // Leaving a chat (switch, new chat, close): stop its polls so no
    // stale closure writes into the next chat, and reset job UI so
    // the next chat is usable at once. Pending entries are NOT
    // cleared — Biz keeps working server-side and returning to that
    // chat resumes every pending job exactly once (EX-27).
    abortAllPolls();
    setSending(false);
    setActiveJobId(null);
    setJobProgress("");
    setJobSteps([]);
    setBizBrowserProgress(null);
    setCoderBuildProgress(null);
    if (!conversationId) {
      loadedIdRef.current = null;
      setMessages([]);
      setValue("");
      setLoading(false);
      setFailedSend(null);
      setError("");
      return;
    }

    if (loadedIdRef.current === conversationId) return;

    let alive = true;
    setLoading(true);
    setError("");

    api.conversations.messages(conversationId)
      .then((page) => {
        if (!alive) return;
        loadedIdRef.current = conversationId;
        setMessages(page.items || []);
      })
      .catch(() => {
        if (!alive) return;
        setError("This conversation couldn't be loaded.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    api.conversations.get(conversationId)
      .then((conversation) => {
        if (alive) setSelectedProjectId(conversation.project_id || "");
      })
      .catch(() => {});

    return () => {
      alive = false;
    };
  }, [conversationId]);

  useEffect(() => {
    if (!conversationId || loading) return;
    let active = true;
    api.approvals.list()
      .then(({ items }) => {
        if (!active) return;
        const byId = new Map((items || []).map((approval) => [approval.id, approval]));
        setMessages((current) => current.map((message) => {
          const approval = byId.get(message.approvalId);
          return approval ? { ...message, approval } : message;
        }));
      })
      .catch(() => {});
    return () => { active = false; };
  }, [conversationId, loading]);

  const pinToBottom = useCallback((behavior = "auto") => {
    const el = scrollRef.current;
    pinnedRef.current = true;
    setShowJump(false);
    if (!el) return;
    if (scrollFrameRef.current !== null) window.cancelAnimationFrame(scrollFrameRef.current);
    scrollFrameRef.current = window.requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      if (!pinnedRef.current) return;
      lastScrollHeightRef.current = el.scrollHeight;
      if (behavior === "auto" &&
          el.scrollHeight - el.scrollTop - el.clientHeight < 2) return;
      el.scrollTo({ top: el.scrollHeight, behavior });
      lastScrollTopRef.current = el.scrollTop;
    });
  }, []);

  const handleChatScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const metrics = { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
    pinnedRef.current = nextPinnedState({
      pinned: pinnedRef.current,
      metrics,
      lastScrollTop: lastScrollTopRef.current,
    });
    lastScrollTopRef.current = el.scrollTop;
    setShowJump(shouldShowJump({ pinned: pinnedRef.current, metrics }));
  }, []);

  // A scroll-up gesture cancels any in-flight programmatic scroll at
  // once, before it can fight the user's finger.
  const cancelFollowForGesture = useCallback((gesture) => {
    if (!isScrollUpGesture(gesture)) return;
    const el = scrollRef.current;
    const wasPinned = pinnedRef.current;
    pinnedRef.current = false;
    if (scrollFrameRef.current !== null) {
      window.cancelAnimationFrame(scrollFrameRef.current);
      scrollFrameRef.current = null;
    }
    if (el) {
      // Halt an in-flight smooth scroll once (instant scroll to the
      // current position); repeated touchmove calls are already
      // unpinned and must not scrollTo again or they shake (EX-10).
      if (wasPinned) el.scrollTo({ top: el.scrollTop, behavior: "auto" });
      const metrics = { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
      setShowJump(shouldShowJump({ pinned: false, metrics }));
    }
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const grew = messages.length > prevMessageCountRef.current;
    prevMessageCountRef.current = messages.length;
    if (!pinnedRef.current) {
      // User scrolled up to watch: never yank. Offer jump-to-live.
      const metrics = { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
      setShowJump(shouldShowJump({ pinned: false, metrics }));
      return undefined;
    }
    // Pinned: follow only when content height actually changed.
    // Progress polls replace the progress object ~4x/sec while Biz
    // searches; scrolling on every poll shook the live Chrome view
    // under the owner even when nothing had grown. Smooth only for a
    // fresh message landing while idle.
    const heightChanged = el.scrollHeight !== lastScrollHeightRef.current;
    if (!heightChanged && !grew) return undefined;
    pinToBottom(grew && !sending && messages.length > 1 ? "smooth" : "auto");
    return undefined;
  }, [messages, sending, loading, jobSteps, jobProgress, bizBrowserProgress, pinToBottom]);

  const trackConversation = useCallback((id) => {
    if (!conversationId && id) {
      loadedIdRef.current = id;
      navigate(`/c/${id}`, { replace: true });
    }
  }, [conversationId, navigate]);

  const attachPendingApproval = useCallback(async (messageId, approvalId) => {
    if (!approvalId) return;
    try {
      const { items } = await api.approvals.list();
      const approval = (items || []).find((item) => item.id === approvalId);
      if (approval) {
        setMessages((previous) => previous.map((message) =>
          message.id === messageId ? { ...message, approval } : message
        ));
      }
    } catch {
      setError("The action is pending, but its inline approval details couldn't be loaded. Open Approvals to review it.");
    }
  }, []);

  const applyJobResult = useCallback((messageId, job, decision = null) => {
    if (shouldClearBrowserProgress(job)) setBizBrowserProgress(null);
    if (job.result?.project_id) setSelectedProjectId(job.result.project_id);
    const response = terminalJobResponse(job, decision);
    const assistantMessageId = decision
      ? job.result?.assistant_message_id || `approval-result-${messageId}`
      : job.result?.assistant_message_id || messageId;
    setMessages((previous) => {
      if (decision) {
        const updated = previous.map((message) => message.id === messageId
          ? {
              ...message,
              approval: message.approval
                ? {
                    ...message.approval,
                    status: decision === "denied"
                      ? "denied"
                      : decision === "computer_failed" ? "failed"
                        : job.result?.presentation?.status === "partial" ? "partial" : "completed",
                    result_partial: job.result?.presentation?.status === "partial",
                  }
                : null,
            }
          : message);
        const finalReply = {
          id: assistantMessageId,
          role: "assistant",
          content: "",
          isTyping: false,
          ...(typeof job.result?.screenshot === "string" ? { screenshot: job.result.screenshot } : {}),
          ...(job.result?.presentation ? { presentation: job.result.presentation } : {}),
          skill: job.result?.skill || null,
          approvalId: job.result?.pending_approval_id || null,
        };
        const existingIndex = updated.findIndex((message) => message.id === assistantMessageId);
        if (existingIndex >= 0) updated[existingIndex] = { ...updated[existingIndex], ...finalReply };
        else updated.push(finalReply);
        return updated;
      }
      // Exactly once on return: saved reply already loaded -> drop
      // the placeholder; placeholder present -> it becomes the reply;
      // placeholder wiped by leaving/returning -> append once.
      return reconcileJobResultMessage(previous, messageId, {
        id: assistantMessageId,
        role: "assistant",
        content: "",
        isTyping: false,
        ...(typeof job.result?.screenshot === "string" ? { screenshot: job.result.screenshot } : {}),
        ...(job.result?.presentation ? { presentation: job.result.presentation } : {}),
        skill: job.result?.skill || null,
        approvalId: job.result?.pending_approval_id || null,
        approval: null,
      });
    });
    showAssistantReply(assistantMessageId, response, isBizDoneStatus(job.status, job.result, decision));
    trackConversation(job.result?.conversation_id || job.conversation_id);
    if (job.result?.pending_approval_id) {
      void attachPendingApproval(job.result.assistant_message_id || messageId, job.result.pending_approval_id);
    }
  }, [attachPendingApproval, trackConversation, showAssistantReply]);

  const cancelActiveJob = async () => {
    markBizDone(false);
    if (!activeJobId) return;
    setJobProgress("Stopping…");
    try {
      const job = await api.jobs.cancel(activeJobId);
      // Keep the pending entry until the cancelled result lands: if
      // the user leaves now, return still shows the outcome once.
      setJobProgress(job.message || job.progress?.message || "Stopping…");
    } catch (requestError) {
      setError(requestError.message || "The task couldn't be cancelled.");
      throw requestError;
    }
  };

  const handleSend = useCallback(
    async (text, attachments, clarificationAnswers = [], options = {}) => {
      if (sending) return false;
      markBizDone(false);
      if (isUiPreview()) {
        setError("This UI preview is offline. Connect the local API to send messages.");
        return false;
      }

      pinToBottom("auto");
      const clientMessageId = options.clientMessageId ||
        (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `msg-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
      const tempId = `pending-${Date.now()}`;
      const assistantId = `assistant-pending-${Date.now()}`;
      let submittedJobId = null;
      let pollController = null;
      const originConversationId = conversationId || null;
      setBizBrowserProgress(null);
      setCoderBuildProgress(null);
      setBuddyJobStage("");
      setMessages((prev) => [...prev, { id: tempId, role: "user", content: text, attachments }]);
      setMessages((prev) => [...prev, { id: assistantId, role: "assistant", content: "" }]);
      setSending(true);
      setJobProgress("Working on your task…");
      setError("");
      setFailedSend(null);
      setLimitRetryAt(null);

      try {
        const data = await api.chat({
          conversation_id: conversationId || null,
          project_id: selectedProjectId || null,
          message: text,
          client_message_id: clientMessageId,
          computer_mode: computerMode,
          timezone: userTimezone(),
          attachments: attachments.map((file) => ({ name: file.name, url: file.url })),
          ...(clarificationAnswers.length ? { clarification_answers: clarificationAnswers } : {}),
        }, {
          // Auto-retry is invisible recovery, not a red banner.
          onRetry: () => setJobProgress("Reconnecting — your message is kept…"),
        });
        if (data.project_id) {
          setSelectedProjectId(data.project_id);
          api.projects.list()
            .then(({ items }) => setProjects(items || []))
            .catch(() => {});
        } else if (Object.hasOwn(data, 'project_id')) {
          setSelectedProjectId(data.project_id || "");
        }
        if (!data.job_id) {
          if (!stillInChat(originConversationId)) return true;
          applyJobResult(assistantId, {
            status: data.pending_approval_id ? "waiting_approval" : "completed",
            result: data,
          });
          setActiveJobId(null);
          setBuddyJobStage("");
          setJobProgress("");
          setJobSteps([]);
          setSending(false);
          return true;
        }
        submittedJobId = data.job_id;
        // Leave-chat foundation: persist the active job so leaving,
        // closing, or reloading restores progress/result on return.
        savePendingJob({
          jobId: submittedJobId,
          conversationId: conversationId || null,
          message: text,
          clientMessageId,
        });
        if (!stillInChat(originConversationId)) return true;
        resumedJobsRef.current.add(submittedJobId);
        setActiveJobId(submittedJobId);
        pollController = registerPoll(submittedJobId);
        const job = await pollJob(submittedJobId, pollController.signal, (update) => {
          if (!stillInChat(originConversationId)) return;
          const progress = update.progress?.message || "Working on your task…";
          setBuddyJobStage(update.progress?.stage || "");
          setJobProgress(progress);
          if (update.progress?.partialReply) {
            setMessages((previous) => previous.map((item) =>
              item.id === assistantId ? { ...item, content: update.progress.partialReply } : item));
          }
          if (Array.isArray(update.progress?.planSteps)) {
            setJobSteps(update.progress.planSteps);
          }
          if (update.progress?.stage === "biz_browser") {
            setBizBrowserProgress((current) => mergeBizBrowserProgress(current, {
              ...update.progress,
              jobId: update.progress.jobId || update.progress.job_id || update.id || submittedJobId,
            }));
          }
          if (update.progress?.stage?.startsWith("coder_")) {
            setCoderBuildProgress((current) => ({
              ...current,
              ...update.progress,
              screenshot: update.progress.screenshot || current?.screenshot,
              steps: update.progress.steps || current?.steps,
              build_log: update.progress.build_log || current?.build_log,
            }));
          }
        });
        if (stillInChat(originConversationId)) {
          applyJobResult(assistantId, job);
          clearPendingJob(submittedJobId);
          setActiveJobId(null);
          setBuddyJobStage("");
          setJobProgress("");
          setJobSteps([]);
          setSending(false);
        }
        return true;
      } catch (requestError) {
        if (!stillInChat(originConversationId)) return Boolean(submittedJobId);
        if (!submittedJobId) {
          setMessages((prev) => prev.filter((message) => message.id !== tempId && message.id !== assistantId));
          setFailedSend({ text, attachments, clarificationAnswers, clientMessageId });
          setError(requestError.message || "The message could not be submitted. Check your connection, then send it again.");
          const fallbackRetryAt = requestError.status === 429
            ? (requestError.retryAt || new Date(Date.now() + ((requestError.retryAfterSeconds || 30) * 1000)).toISOString())
            : null;
          setLimitRetryAt(fallbackRetryAt);
          setSending(false);
          return false;
        }
        setFailedSend(null);
        if (requestError.name !== "AbortError") {
          setMessages((previous) => previous.map((message) =>
            message.id === assistantId
              ? { ...message, content: `Task submitted, but Biz could not refresh its status: ${requestError.message || "check the Jobs page or refresh the conversation to see whether it is still running."}` }
              : message
          ));
          setError(requestError.message || "The task was submitted, but its status couldn't be refreshed.");
        }
        setActiveJobId(null);
        setBuddyJobStage("");
        setJobProgress("");
        setJobSteps([]);
        setSending(false);
        return true;
      } finally {
        if (submittedJobId && pollController) unregisterPoll(submittedJobId, pollController);
      }
    },
    [applyJobResult, computerMode, conversationId, markBizDone, navigate, pinToBottom, registerPoll, sending, selectedProjectId, stillInChat, unregisterPoll]
  );


  // EX-27 return visit: resume EVERY pending job for this chat
  // (local list merged with the server active list, deduped), show
  // progress for each, and land each result exactly once. Jobs for
  // other chats stay visible in the banner below instead of being
  // evicted or forgotten.
  useEffect(() => {
    if (isUiPreview() || loading || sending) return undefined;
    const originConversationId = conversationId || null;
    (async () => {
      let items = [];
      try {
        ({ items = [] } = await api.jobs.active());
      } catch {}
      if (!stillInChat(originConversationId)) return;
      const reconciled = reconcilePendingJobs(loadPendingJobs(localStorage), items, { keepConversationId: conversationId || null });
      try { persistPendingJobs(localStorage, reconciled.kept); } catch {}
      const merged = reconciled.merged;
      setOtherPending(otherPendingJobs(merged, conversationId || null));
      const mine = pendingForConversation(merged, conversationId || null)
        .filter((pending) => !resumedJobsRef.current.has(pending.jobId)
          && !pollControllersRef.current.has(pending.jobId));
      if (!mine.length) return;
      for (const pending of mine) {
        resumedJobsRef.current.add(pending.jobId);
        // Persist server-discovered jobs too: if it finishes while
        // the user is away again, the local entry still fetches the
        // terminal result on the next return.
        savePendingJob(pending);
      }
      setMessages((previous) => addResumePlaceholders(previous, mine));
      setSending(true);
      setActiveJobId(mine[0].jobId);
      setJobProgress("Biz kept working while you were away…");
      const remaining = new Set(mine.map((pending) => pending.jobId));
      await Promise.all(mine.map(async (pending) => {
        const assistantId = resumedAssistantId(pending.jobId);
        const controller = registerPoll(pending.jobId);
        try {
          const job = await pollJob(pending.jobId, controller.signal, (update) => {
            if (!stillInChat(originConversationId)) return;
            setBuddyJobStage(update.progress?.stage || "");
            setJobProgress(update.progress?.message || "Biz is working…");
            if (update.progress?.partialReply) {
              setMessages((previous) => previous.map((item) =>
                item.id === assistantId ? { ...item, content: update.progress.partialReply } : item));
            }
            if (Array.isArray(update.progress?.planSteps)) setJobSteps(update.progress.planSteps);
            if (update.progress?.stage === "biz_browser") {
              setBizBrowserProgress((current) => mergeBizBrowserProgress(current, {
                ...update.progress,
                jobId: update.progress.jobId || update.progress.job_id || update.id || pending.jobId,
              }));
            }
            if (update.progress?.stage?.startsWith("coder_")) {
              setCoderBuildProgress((current) => ({
                ...current,
                ...update.progress,
                screenshot: update.progress.screenshot || current?.screenshot,
                steps: update.progress.steps || current?.steps,
                build_log: update.progress.build_log || current?.build_log,
              }));
            }
          });
          if (!stillInChat(originConversationId)) return;
          const learnedConversationId = job.result?.conversation_id || job.conversation_id || null;
          if (learnedConversationId) {
            // Sibling jobs from the same brand-new chat follow it to
            // the real conversation instead of stranding on "/".
            for (const sibling of mine) {
              if (sibling.jobId !== pending.jobId && !sibling.conversationId) {
                savePendingJob({ ...sibling, conversationId: learnedConversationId });
              }
            }
          }
          applyJobResult(assistantId, job);
          clearPendingJob(pending.jobId);
        } catch (requestError) {
          if (stillInChat(originConversationId) && requestError.name !== "AbortError") {
            setJobProgress("Biz is still working — reopen this chat to check again.");
          }
        } finally {
          unregisterPoll(pending.jobId, controller);
          remaining.delete(pending.jobId);
          if (stillInChat(originConversationId)) {
            setActiveJobId(remaining.size ? [...remaining][0] : null);
            if (!remaining.size) {
              setBuddyJobStage("");
              setJobProgress((current) =>
                /still working — reopen/.test(current) ? current : "");
              setJobSteps([]);
              setSending(false);
            }
          }
        }
      }));
    })();
    return undefined;
  }, [conversationId, loading, sending]);

  // Keep other chats' pending jobs visible while staying here: the
  // banner clears itself once those jobs finish and are collected.
  useEffect(() => {
    if (isUiPreview()) return undefined;
    let alive = true;
    const refresh = async () => {
      let items = null;
      try {
        ({ items = [] } = await api.jobs.active());
      } catch { items = null; }
      if (!alive || items === null) return;
      // Server active list is authoritative: local entries it no
      // longer lists (past the just-submitted grace) are stale and
      // pruned, so the banner clears instead of haunting forever.
      const reconciled = reconcilePendingJobs(loadPendingJobs(localStorage), items, { keepConversationId: conversationId || null });
      try { persistPendingJobs(localStorage, reconciled.kept); } catch {}
      setOtherPending(otherPendingJobs(reconciled.merged, conversationId || null));
    };
    const timer = window.setInterval(refresh, 20000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [conversationId]);

  const handleVoiceAsk = useCallback(
    async (text) => {
      const originConversationId = conversationId || null;
      const clientMessageId = globalThis.crypto?.randomUUID
        ? globalThis.crypto.randomUUID()
        : `voice-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      let voiceJobId = null;
      let pollController = null;
      setMessages((prev) => [
        ...prev,
        { id: `voice-${Date.now()}`, role: "user", content: text, attachments: [] },
      ]);
      setSending(true);
      setJobProgress("Biz is thinking...");
      try {
        const data = await api.chat({
          conversation_id: conversationId || null,
          project_id: selectedProjectId || null,
          message: text,
          client_message_id: clientMessageId,
          computer_mode: computerMode,
          timezone: userTimezone(),
          attachments: [],
        }, {
          onRetry: () => setJobProgress("Reconnecting — your message is kept…"),
        });
        const assistantId = `voice-reply-${Date.now()}`;
        if (!data.job_id) {
          if (!stillInChat(originConversationId)) return data.reply || "";
          setMessages((previous) => [...previous, { id: assistantId, role: "assistant", content: "" }]);
          applyJobResult(assistantId, {
            status: data.pending_approval_id ? "waiting_approval" : "completed",
            result: data,
          });
          return data.reply || "";
        }
        voiceJobId = data.job_id;
        // Voice jobs are pending jobs too: leaving mid-answer must
        // keep the job visible and resumable on return (EX-27).
        savePendingJob({
          jobId: data.job_id,
          conversationId: conversationId || null,
          message: text,
          clientMessageId,
          source: "voice",
        });
        if (!stillInChat(originConversationId)) return "";
        resumedJobsRef.current.add(data.job_id);
        setMessages((previous) => [...previous, { id: assistantId, role: "assistant", content: "" }]);
        setActiveJobId(data.job_id);
        pollController = registerPoll(data.job_id);
        const job = await pollJob(data.job_id, pollController.signal, (update) => {
          if (!stillInChat(originConversationId)) return;
          setBuddyJobStage(update.progress?.stage || "");
          setJobProgress(update.progress?.message || "Biz is thinking...");
          if (update.progress?.partialReply) {
            setMessages((previous) => previous.map((item) =>
              item.id === assistantId ? { ...item, content: update.progress.partialReply } : item));
          }
          if (Array.isArray(update.progress?.planSteps)) setJobSteps(update.progress.planSteps);
        });
        if (stillInChat(originConversationId)) {
          applyJobResult(assistantId, job);
          clearPendingJob(data.job_id);
        }
        return job.result?.reply || "";
      } catch (requestError) {
        // Left the chat mid-answer: pending entry carries the job to
        // the return visit; voice mode just ends quietly.
        if (requestError.name === "AbortError") return "";
        throw requestError;
      } finally {
        if (voiceJobId && pollController) unregisterPoll(voiceJobId, pollController);
        if (stillInChat(originConversationId)) {
          setActiveJobId(null);
          setBuddyJobStage("");
          setJobProgress("");
          setJobSteps([]);
          setSending(false);
        }
      }
    },
    [applyJobResult, computerMode, conversationId, navigate, registerPoll, selectedProjectId, stillInChat, unregisterPoll]
  );

  const handleRetryMessage = useCallback((assistantMessageId) => {
    const assistantIndex = messages.findIndex((message) => message.id === assistantMessageId)
    if (assistantIndex < 0) return
    const original = [...messages.slice(0, assistantIndex)].reverse().find((message) => message.role === "user")
    if (original) void handleSend(original.content, original.attachments || [])
  }, [handleSend, messages]);

  const handleApprovalEdit = useCallback(async (approval, input) => {
    const { approval: updated } = await api.approvals.edit(approval.id, input);
    setMessages((previous) => previous.map((message) =>
      message.approvalId === approval.id ? { ...message, approval: updated } : message
    ));
    return updated;
  }, []);

  const handleApprovalDecision = useCallback(async (approval, decision, screenshot) => {
    const message = messages.find((item) => item.approvalId === approval.id);
    if (!message) throw new Error("The approval is no longer attached to this chat message.");
    setMessages((previous) => previous.map((item) => item.approvalId === approval.id
      ? { ...item, approval: { ...approval, status: decision } }
      : item));
    try {
      const result = await api.approvals.decide(approval.id, decision, false, screenshot);
      if (result.computer_command_id) {
        commandMessagesRef.current.set(result.computer_command_id, message.id);
        setMessages((previous) => previous.map((item) => item.approvalId === approval.id
          ? {
              ...item,
              approval: {
                ...item.approval,
                status: "awaiting_local_agent",
                commandId: result.computer_command_id,
              },
            }
          : item));
        return;
      }
      if (result.job_id) {
        const originConversationId = conversationId || null;
        savePendingJob({
          jobId: result.job_id,
          conversationId: conversationId || null,
          message: "",
          source: "approval",
        });
        setActiveJobId(result.job_id);
        setBuddyJobStage("");
        setJobProgress(decision === "approved" ? "Approval recorded. Biz is continuing the action…" : "Rejected. Biz is recording the cancellation…");
        const controller = registerPoll(result.job_id);
        let job;
        try {
          job = await pollJob(result.job_id, controller.signal, (update) => {
          if (!stillInChat(originConversationId)) return;
          setBuddyJobStage(update.progress?.stage || "");
          setJobProgress(update.progress?.message || "Continuing the approved task…");
          if (Array.isArray(update.progress?.planSteps)) setJobSteps(update.progress.planSteps);
          if (update.progress?.stage === "biz_browser") {
            setBizBrowserProgress((current) => mergeBizBrowserProgress(current, {
              ...update.progress,
              jobId: update.progress.jobId || update.progress.job_id || update.id || result.job_id,
            }));
          }
          if (update.progress?.stage?.startsWith("coder_")) {
            setCoderBuildProgress((current) => ({
              ...current,
              ...update.progress,
              screenshot: update.progress.screenshot || current?.screenshot,
              steps: update.progress.steps || current?.steps,
              build_log: update.progress.build_log || current?.build_log,
            }));
          }
          });
        } finally {
          unregisterPoll(result.job_id, controller);
        }
        if (stillInChat(originConversationId)) {
          applyJobResult(message.id, job, decision);
          clearPendingJob(result.job_id);
          setActiveJobId(null);
          setBuddyJobStage("");
          setJobProgress("");
          setJobSteps([]);
        }
        return;
      }
      setMessages((previous) => previous.map((item) => item.approvalId === approval.id
        ? {
            ...item,
            approval: { ...item.approval, status: decision === "denied" ? "denied" : "completed" },
          }
        : item));
    } catch (requestError) {
      let freshApproval = null;
      try {
        const fresh = await api.approvals.list();
        freshApproval = (fresh.items || []).find((item) => item.id === approval.id) || null;
      } catch { /* keep original error */ }
      setMessages((previous) => previous.map((item) => item.approvalId === approval.id
        ? { ...item, approval: freshApproval || { ...approval, status: requestError.approvalStatus || approval.status } }
        : item));
      throw requestError;
    }
  }, [applyJobResult, conversationId, messages, registerPoll, stillInChat, unregisterPoll]);

  const handleApprovalDelete = useCallback(async (approval) => {
    const result = await api.approvals.remove(approval.id);
    setMessages((previous) => previous.map((item) => item.approvalId === approval.id
      ? { ...item, approval: { ...approval, status: "deleted", can_delete: false } }
      : item));
    return result;
  }, []);

  const handleApprovalReissue = useCallback(async (approval) => {
    const result = await api.approvals.reissue(approval.id);
    const freshApproval = { ...approval, ...(result.approval || {}), status: "pending", can_decide: true, can_reissue: false, can_delete: true };
    setMessages((previous) => previous.map((item) => item.approvalId === approval.id
      ? { ...item, approval: freshApproval }
      : item));
    return result;
  }, []);

  useEffect(() => {
    const onComputerResult = async (event) => {
      const { commandId, jobId, status } = event.detail || {};
      const messageId = commandMessagesRef.current.get(commandId);
      const message = messages.find((item) => item.id === messageId);
      if (!message) return;
      try {
        const command = await api.computer.get(commandId);
        setMessages((previous) => previous.map((item) => item.id === message.id
          ? {
              ...item,
              approval: {
                ...item.approval,
                status: status === "completed" ? "completed" : "failed",
                computerAfter: command,
              },
            }
          : item));
      } catch (requestError) {
        setError(requestError.message || "The after-action screenshot couldn't be loaded.");
      }
      if (jobId) {
        const originConversationId = conversationId || null;
        savePendingJob({
          jobId,
          conversationId: conversationId || null,
          message: "",
          source: "computer",
        });
        setActiveJobId(jobId);
        const controller = registerPoll(jobId);
        try {
          const job = await pollJob(jobId, controller.signal, (update) => {
            if (!stillInChat(originConversationId)) return;
            setBuddyJobStage(update.progress?.stage || "");
            setJobProgress(update.progress?.message || "Biz is recording the local action…");
            if (Array.isArray(update.progress?.planSteps)) setJobSteps(update.progress.planSteps);
          });
          if (stillInChat(originConversationId)) {
            applyJobResult(message.id, job, status === "completed" ? "approved" : "computer_failed");
            clearPendingJob(jobId);
          }
        } catch (requestError) {
          if (requestError.name !== "AbortError" && stillInChat(originConversationId)) setError(requestError.message || "The local action result couldn't be refreshed.");
        } finally {
          unregisterPoll(jobId, controller);
          if (stillInChat(originConversationId)) {
            setActiveJobId(null);
            setBuddyJobStage("");
            setJobProgress("");
          }
        }
      }
      commandMessagesRef.current.delete(commandId);
    };
    window.addEventListener("biz-computer-command-result", onComputerResult);
    return () => window.removeEventListener("biz-computer-command-result", onComputerResult);
  }, [applyJobResult, conversationId, messages, registerPoll, stillInChat, unregisterPoll]);

  const isEmpty = !loading && messages.length === 0;
  const latestAssistant = [...messages].reverse().find((message) => message.role === "assistant");
  const clarificationQuestions = latestAssistant ? getClarificationQuestions(latestAssistant.content) : [];

  const changeProject = (projectId) => {
    setSelectedProjectId(projectId);
    if (conversationId) {
      abortAllPolls();
      loadedIdRef.current = null;
      setMessages([]);
      navigate("/", { replace: true });
    }
  };

  const composer = (
    <Composer
      value={value}
      onChange={setValue}
      onSend={async (text, attachments) => {
        // Clear immediately and stay clear: the sent text is in the
        // chat (and in the Retry banner if submission fails), never
        // restored into the composer.
        setValue("");
        return handleSend(text, attachments);
      }}
      onVoice={() => {
        if (isUiPreview()) {
          setError("Voice chat is unavailable in the UI-only preview.");
          return;
        }
        setVoiceOpen(true);
      }}
      projects={projects}
      selectedProjectId={selectedProjectId}
      onProjectChange={changeProject}
      computerMode={computerMode}
      onComputerModeChange={setComputerMode}
      sending={sending}
    />
  );

  const footnote = (
    <p className="biz-footnote text-center text-[11px] text-muted-foreground/70">
      <span className="font-semibold text-foreground/80">Powered by Alphatekx</span> · Check important details.
    </p>
  );

  const retryFailedSend = () => {
    if (!failedSend || sending) return;
    void handleSend(failedSend.text, failedSend.attachments || [], failedSend.clarificationAnswers || [], { clientMessageId: failedSend.clientMessageId });
  };

  const pendingBanner = otherPending.length ? (
    <button
      type="button"
      onClick={() => navigate(otherPending[0].conversationId ? `/c/${otherPending[0].conversationId}` : "/")}
      className="mb-2.5 flex w-full items-center gap-3 rounded-xl border border-primary/25 bg-primary/[0.06] px-3 py-2 text-left text-[12.5px] text-foreground"
    >
      <span className="min-w-0 flex-1">
        Biz has {otherPending.length === 1 ? "a job" : `${otherPending.length} jobs`} in another chat — open it to see progress or the result.
      </span>
      <span className="shrink-0 font-semibold text-primary">Open</span>
    </button>
  ) : null;

  const errorBanner = error ? (
    <div className="mb-2.5 flex items-start gap-3 rounded-xl border border-destructive/25 bg-destructive/[0.06] px-3 py-2 text-[12.5px] text-destructive">
      <span className="min-w-0 flex-1">
        {error}{limitRetryAt && limitCountdown > 0 ? ` Try again in ${limitCountdown}s.` : ""}
      </span>
      {failedSend && (
        <button
          type="button"
          onClick={retryFailedSend}
          disabled={sending || (limitRetryAt && limitCountdown > 0)}
          className="shrink-0 rounded-lg border border-destructive/40 px-2.5 py-1 text-[12px] font-semibold transition-colors hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Retry
        </button>
      )}
    </div>
  ) : null;

  return (
    <div className="flex h-full flex-col">
      {isEmpty ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <div className={`mx-auto flex h-full min-h-0 w-full ${PAGE_WIDTH_CLASS} flex-col px-4 pb-3 pt-1 sm:px-8`}>
              <div className="flex min-h-0 flex-1 flex-col">
                <ChatWelcome
                  userName={user?.full_name || user?.name || ""}
                  onPick={(prompt) => {
                    setValue(prompt);
                    window.requestAnimationFrame(() => {
                      const input = document.getElementById("biz-composer-input");
                      input?.focus();
                      input?.scrollIntoView({ block: "nearest", behavior: "smooth" });
                    });
                  }}
                />
              </div>
            </div>
          </div>

          <div className="shrink-0 bg-gradient-to-t from-background via-background to-background/0">
            <div className={`mx-auto w-full ${PAGE_WIDTH_CLASS} px-4 pb-[var(--biz-composer-bottom)] pt-3 sm:px-8`}>
              {pendingBanner}
              {errorBanner}
              {composer}
              {footnote}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={scrollRef}
            onScroll={handleChatScroll}
            onWheel={(event) => cancelFollowForGesture({ deltaY: event.deltaY })}
            onTouchStart={(event) => { touchStartYRef.current = event.touches[0]?.clientY ?? null; }}
            onTouchMove={(event) => {
              if (touchStartYRef.current === null) return;
              const touch = touchScrollUp({
                anchorY: touchStartYRef.current,
                currentY: event.touches[0]?.clientY ?? touchStartYRef.current,
              });
              touchStartYRef.current = touch.anchorY;
              if (touch.scrollUp) cancelFollowForGesture({ touchDeltaY: 9 });
            }}
            onTouchEnd={() => { touchStartYRef.current = null; }}
            onTouchCancel={() => { touchStartYRef.current = null; }}
            className="biz-chat-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain"
          >
            <div className={`mx-auto w-full biz-scroll-room ${PAGE_WIDTH_CLASS} px-4 pt-5 sm:px-8 sm:pt-9`}>
              {accountStatus?.verificationPrompt && accountStatus?.grandfathered && (
                <div className="mb-5 flex justify-end">
                  <a href="/login?verify=google" className="shrink-0 rounded-full border border-primary/35 px-3 py-1.5 text-xs font-semibold text-primary hover:bg-primary/10">Link Google</a>
                </div>
              )}
              {loading ? (
                <div className="flex flex-col items-center justify-center gap-2 py-16 text-muted-foreground" role="status" aria-label="Loading conversation">
                  <BizTypingAvatar state="loading" active={false} className="h-24 w-24" />
                  <span className="text-sm">Biz is opening this chat…</span>
                </div>
              ) : (
                <MessageList
                  messages={messages}
                  thinking={false}
                  showAds={showAds && !bizWorking}
                  hiddenMessageId={clarificationQuestions.length ? latestAssistant.id : null}
                  onApprovalDecision={handleApprovalDecision}
                  onApprovalEdit={handleApprovalEdit}
                  onApprovalDelete={handleApprovalDelete}
                  onApprovalReissue={handleApprovalReissue}
                  onRetry={handleRetryMessage}
                  retryDisabled={sending}
                />
              )}
              {/* Persistent avatar lifecycle: idle -> ask -> typing -> answer -> idle
                  in the same presence row above. Only the progress text
                  appears/disappears here; Biz himself never unmounts. */}
              {!loading && (activeJobId || sending) && !bizBrowserProgress && (
                <div className="mt-6">
                  <JobProgress
                    message={jobProgress}
                    steps={jobSteps}
                    canStop={Boolean(activeJobId)}
                    onStop={cancelActiveJob}
                    showAvatar={false}
                  />
                </div>
              )}
              <BizComputerMonitor enabled={shouldShowBizComputerMonitor(activeJobId, bizBrowserProgress)} />
              {bizBrowserProgress && bizBrowserProgress.lane !== "desktop" && (
                <BizBrowserPreview
                  streamId={bizBrowserProgress.streamId || bizBrowserProgress.stream_id}
                  jobId={bizBrowserProgress.jobId || bizBrowserProgress.job_id || activeJobId}
                  onStop={activeJobId ? cancelActiveJob : null}
                  liveFrameUrl={bizBrowserProgress.liveFrameUrl || bizBrowserProgress.live_frame_url}
                  streamOpen={bizBrowserProgress.stream_open !== false}
                  liveStreamUnavailable={Boolean(bizBrowserProgress.live_stream_unavailable)}
                  fallbackScreenshot={bizBrowserProgress.screenshot}
                  connectionError={bizBrowserProgress.live_video_error}
                  steps={bizBrowserProgress.steps}
                  onStreamEnded={handleBizBrowserStreamEnded}
                  agentState={bizBrowserProgress.agent_state}
                  pendingAction={bizBrowserProgress.pending_action}
                  currentAction={bizBrowserProgress.current_action}
                  currentUrl={bizBrowserProgress.current_url || bizBrowserProgress.currentUrl || ""}
                  currentTitle={bizBrowserProgress.current_title || bizBrowserProgress.currentTitle || ""}
                />
              )}
              {coderBuildProgress && (
                <section aria-label="Biz Coder workflow progress" className="mt-4 overflow-hidden rounded-xl border border-primary/25 bg-card/80">
                  <div className="flex items-center justify-between border-b border-border/70 px-3 py-2">
                    <span className="text-xs font-semibold">Biz Coder</span>
                    <span className="text-[10px] font-medium uppercase tracking-wide text-primary">{coderBuildProgress.stage?.replace("coder_", "").replace("_", " ") || "Working"}</span>
                  </div>
                  {coderBuildProgress.message && (
                    <p className="px-3 pt-2 text-[11px] text-muted-foreground">{coderBuildProgress.message}</p>
                  )}
                  {coderBuildProgress.screenshot && (
                    <img
                      src={coderBuildProgress.screenshot}
                      alt="Static preview of the generated project"
                      className="max-h-64 w-full bg-black object-contain"
                    />
                  )}
                  {Array.isArray(coderBuildProgress.steps) && (
                    <ol className="space-y-1 px-3 py-2 text-[11px] text-muted-foreground">
                      {coderBuildProgress.steps.map((step, index) => <li key={`${index}-${step}`}>{step}</li>)}
                    </ol>
                  )}
                  {coderBuildProgress.build_log && (
                    <pre className="max-h-32 overflow-auto border-t border-border/70 px-3 py-2 text-[10px] leading-relaxed text-muted-foreground">
                      {coderBuildProgress.build_log}
                    </pre>
                  )}
                </section>
              )}
            </div>
          </div>
          </div>

          <div className="shrink-0 bg-gradient-to-t from-background via-background to-background/0">
            <div className={`mx-auto w-full ${PAGE_WIDTH_CLASS} px-4 pb-[var(--biz-composer-bottom)] pt-2.5 sm:px-8`}>
              {(bizWorking || showJump) && (
                <div className="flex h-11 shrink-0 items-center justify-center pb-2" aria-hidden={!showJump}>
                  {showJump && (
                    <button type="button" onClick={() => pinToBottom("smooth")} className="biz-jump-pill">
                      <ArrowDown className="h-3.5 w-3.5" strokeWidth={2.2} />
                      {bizWorking ? "Jump to live" : "Jump to latest"}
                    </button>
                  )}
                </div>
              )}
              {clarificationQuestions.length > 0 && !sending && (
                <QuestionCard
                  key={latestAssistant.id}
                  messageId={latestAssistant.id}
                  questions={clarificationQuestions}
                  onAnswer={({ message, clarification_answers: clarificationAnswers }) =>
                    handleSend(message, [], clarificationAnswers)}
                />
              )}
              {pendingBanner}
              {errorBanner}
              {composer}
              {footnote}
            </div>
          </div>
        </>
      )}

      {voiceOpen && (
        <VoiceMode onAsk={handleVoiceAsk} onClose={() => setVoiceOpen(false)} />
      )}
    </div>
  );
}

const TERMINAL_JOB_STATES = new Set(["completed", "failed", "cancelled", "waiting_approval", "blocked"]);

async function pollJob(jobId, signal, onUpdate) {
  // Resumable progress streaming first (Last-Event-ID resume on
  // drops); bounded polling is the fallback if streaming cannot be
  // established. The durable job is the source of truth either way.
  return watchJobStream({
    jobId,
    signal,
    onUpdate,
    streamUrl: (id) => api.jobs.streamUrl(id),
    fallbackPoll: () => boundedPoll({
      signal,
      fetchOnce: () => api.jobs.get(jobId, signal),
      isTerminal: (job) => TERMINAL_JOB_STATES.has(job.status),
      onUpdate,
      intervalMs: (job) => (["biz_browser", "tool_call"].includes(job?.progress?.stage) ? 250 : 1000),
    }),
  });
}
