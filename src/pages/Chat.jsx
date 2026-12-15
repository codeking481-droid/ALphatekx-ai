import React, { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Loader2, X } from "lucide-react";

import ChatWelcome from "@/components/chat/ChatWelcome";
import BizBuddy from "@/components/chat/BizBuddy";
import MessageList from "@/components/chat/MessageList";
import Composer from "@/components/chat/Composer";
import QuestionCard, { getClarificationQuestions } from "@/components/chat/QuestionCard";
import VoiceMode from "@/components/voice/VoiceMode";
import { BizBrowserPreview, mergeBizBrowserProgress } from "@/components/chat/LiveVideo.js";
import BizComputerMonitor from "@/components/chat/BizComputerMonitor.jsx";
import { useComputerAgent } from "@/components/computer/ComputerAgentContext";
import { api } from "@/api/client";
import { getBizBuddyEnabled, getBizBuddyState } from "@/lib/biz-buddy";
import { isUiPreview } from "@/lib/ui-preview";
import { typeReply } from "@/lib/reply-typewriter";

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
  const replyRenderFrameRef = useRef(null);
  const pendingReplyContentRef = useRef(null);
  const loadedIdRef = useRef(null);
  const activePollRef = useRef(null);
  const buddyDoneTimerRef = useRef(null);
  const replyControllerRef = useRef(null);
  const replyMessageIdRef = useRef(null);
  const replyStartFrameRef = useRef(null);
  const commandMessagesRef = useRef(new Map());
  const connectionNoticeRef = useRef("");
  const computerAgent = useComputerAgent();

  const [messages, setMessages] = useState([]);
  const [value, setValue] = useState("");
  const [loading, setLoading] = useState(Boolean(conversationId));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [failedSend, setFailedSend] = useState(null);
  const [limitRetryAt, setLimitRetryAt] = useState(null);
  const [limitCountdown, setLimitCountdown] = useState(0);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [activeJobId, setActiveJobId] = useState(null);
  const [replyTyping, setReplyTyping] = useState(false);
  const [replyThinking, setReplyThinking] = useState(false);
  const [jobProgress, setJobProgress] = useState("");
  const [jobSteps, setJobSteps] = useState([]);
  const [bizBrowserProgress, setBizBrowserProgress] = useState(null);
  const [coderBuildProgress, setCoderBuildProgress] = useState(null);
  const [computerMode, setComputerMode] = useState(/** @type {"laptop" | "biz"} */ ("laptop"));
  const [bizBuddyEnabled] = useState(getBizBuddyEnabled);
  const [buddyJobStage, setBuddyJobStage] = useState("");
  const [buddyDone, setBuddyDone] = useState(false);
  const [showAds, setShowAds] = useState(false);
  const [projects, setProjects] = useState([]);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const buddyState = getBizBuddyState({
    enabled: bizBuddyEnabled,
    value,
    sending,
    activeJobId,
    jobStage: buddyJobStage,
    replyTyping,
    replyThinking,
    done: buddyDone,
  });
  const markBuddyDone = useCallback(() => {
    setBuddyDone(true);
    window.clearTimeout(buddyDoneTimerRef.current);
    buddyDoneTimerRef.current = window.setTimeout(() => setBuddyDone(false), 1800);
  }, []);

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

  const stopReplyTyping = useCallback(() => {
    const controller = replyControllerRef.current;
    if (!controller) return false;

    controller.abort();
    replyControllerRef.current = null;
    if (replyStartFrameRef.current !== null) {
      window.cancelAnimationFrame(replyStartFrameRef.current);
      replyStartFrameRef.current = null;
    }
    if (replyRenderFrameRef.current !== null) {
      window.cancelAnimationFrame(replyRenderFrameRef.current);
      replyRenderFrameRef.current = null;
    }

    const messageId = replyMessageIdRef.current;
    replyMessageIdRef.current = null;
    const pendingContent = pendingReplyContentRef.current;
    pendingReplyContentRef.current = null;
    if (messageId) {
      setMessages((previous) => previous.map((message) =>
        message.id === messageId
          ? {
              ...message,
              ...(typeof pendingContent === "string" ? { content: pendingContent } : {}),
              isTyping: false,
            }
          : message
      ));
    }
    setReplyTyping(false);
    setReplyThinking(false);
    return true;
  }, []);

  const typeAssistantReply = useCallback((messageId, response) => {
    stopReplyTyping();
    const text = String(response || "");
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const shouldAnimate = text.length > 0 && !reducedMotion;

    setMessages((previous) => previous.map((message) =>
      message.id === messageId
        ? { ...message, content: shouldAnimate ? "" : text, isTyping: shouldAnimate }
        : message
    ));

    if (!shouldAnimate) {
      markBuddyDone();
      return;
    }

    const controller = new AbortController();
    replyControllerRef.current = controller;
    replyMessageIdRef.current = messageId;
    setReplyTyping(true);
    setReplyThinking(false);
    replyStartFrameRef.current = window.requestAnimationFrame(() => {
      replyStartFrameRef.current = null;
      if (controller.signal.aborted) return;

      typeReply(text, {
        signal: controller.signal,
        onUpdate: (content) => {
          if (replyControllerRef.current !== controller) return;
          pendingReplyContentRef.current = content;
          if (replyRenderFrameRef.current !== null) return;
          replyRenderFrameRef.current = window.requestAnimationFrame(() => {
            replyRenderFrameRef.current = null;
            const latestContent = pendingReplyContentRef.current;
            pendingReplyContentRef.current = null;
            if (replyControllerRef.current !== controller || typeof latestContent !== "string") return;
            setMessages((previous) => previous.map((message) =>
              message.id === messageId ? { ...message, content: latestContent } : message
            ));
          });
        },
        onThinking: (thinking) => {
          if (replyControllerRef.current === controller) setReplyThinking(thinking);
        },
      }).then((completed) => {
        if (!completed || replyControllerRef.current !== controller) return;
        if (replyRenderFrameRef.current !== null) {
          window.cancelAnimationFrame(replyRenderFrameRef.current);
          replyRenderFrameRef.current = null;
        }
        pendingReplyContentRef.current = null;
        replyControllerRef.current = null;
        replyMessageIdRef.current = null;
        setReplyTyping(false);
        setReplyThinking(false);
        setMessages((previous) => previous.map((message) =>
          message.id === messageId ? { ...message, content: text, isTyping: false } : message
        ));
        markBuddyDone();
      }).catch((typingError) => {
        if (controller.signal.aborted || replyControllerRef.current !== controller) return;
        if (replyRenderFrameRef.current !== null) {
          window.cancelAnimationFrame(replyRenderFrameRef.current);
          replyRenderFrameRef.current = null;
        }
        const pendingContent = pendingReplyContentRef.current;
        pendingReplyContentRef.current = null;
        replyControllerRef.current = null;
        replyMessageIdRef.current = null;
        setReplyTyping(false);
        setReplyThinking(false);
        setMessages((previous) => previous.map((message) =>
          message.id === messageId
            ? {
                ...message,
                ...(typeof pendingContent === "string" ? { content: pendingContent } : {}),
                isTyping: false,
              }
            : message
        ));
        setError(typingError.message || "Biz's reply stopped unexpectedly.");
      });
    });
  }, [markBuddyDone, stopReplyTyping]);

  useEffect(() => () => {
    window.clearTimeout(buddyDoneTimerRef.current);
    replyControllerRef.current?.abort();
    if (replyStartFrameRef.current !== null) window.cancelAnimationFrame(replyStartFrameRef.current);
    if (replyRenderFrameRef.current !== null) window.cancelAnimationFrame(replyRenderFrameRef.current);
    if (scrollFrameRef.current !== null) window.cancelAnimationFrame(scrollFrameRef.current);
  }, []);

  useEffect(() => {
    if (loadedIdRef.current !== (conversationId || null)) stopReplyTyping();
  }, [conversationId, stopReplyTyping]);
  const handleBizBrowserStreamEnded = useCallback(() => {
    setBizBrowserProgress((current) => current
      ? { ...current, stream_open: false }
      : current);
  }, []);

  useEffect(() => {
    let active = true;
    api.projects.list()
      .then(({ items }) => {
        if (active) setProjects(items || []);
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => () => activePollRef.current?.abort(), []);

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
    let active = true;
    api.settings.plan()
      .then((currentPlan) => {
        if (active) setShowAds(currentPlan.plan === "free");
      })
      .catch((requestError) => {
        if (active) setError(requestError.message || "Your plan settings couldn't be loaded.");
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!conversationId) {
      loadedIdRef.current = null;
      setMessages([]);
      setLoading(false);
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
        const byId = new Map((items || [])
          .filter((approval) => approval.status === "pending" && new Date(approval.expires_at) > new Date())
          .map((approval) => [approval.id, approval]));
        setMessages((current) => current.map((message) => {
          const approval = byId.get(message.approvalId);
          return approval ? { ...message, approval } : message;
        }));
      })
      .catch(() => {});
    return () => { active = false; };
  }, [conversationId, loading]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (scrollFrameRef.current !== null) window.cancelAnimationFrame(scrollFrameRef.current);
    scrollFrameRef.current = window.requestAnimationFrame(() => {
      el.scrollTo({
        top: el.scrollHeight,
        behavior: replyTyping ? "auto" : messages.length > 1 ? "smooth" : "auto",
      });
      scrollFrameRef.current = null;
    });
    return () => {
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current);
        scrollFrameRef.current = null;
      }
    };
  }, [messages, replyTyping, sending, loading]);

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
      const approval = (items || []).find((item) =>
        item.id === approvalId && item.status === "pending" && new Date(item.expires_at) > new Date()
      );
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
    let response = job.result?.reply || "";
    if (job.result?.project_id) setSelectedProjectId(job.result.project_id);
    if (job.status === "failed") {
      response = `The task failed: ${job.error?.message || "The worker could not complete it."}`;
    } else if (job.status === "cancelled" || decision === "denied") {
      response = "Task cancelled. No further action was taken.";
    } else if (job.status === "completed" && decision === "approved" && job.result?.execution?.complete) {
      response = `${response}${response ? "\n\n" : ""}Done ✅`;
    }
    const assistantMessageId = decision
      ? job.result?.assistant_message_id || `approval-result-${Date.now()}`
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
                      : decision === "computer_failed" ? "failed" : "completed",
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
          skill: job.result?.skill || null,
          approvalId: job.result?.pending_approval_id || null,
        };
        const existingIndex = updated.findIndex((message) => message.id === assistantMessageId);
        if (existingIndex >= 0) updated[existingIndex] = { ...updated[existingIndex], ...finalReply };
        else updated.push(finalReply);
        return updated;
      }
      return previous.map((message) =>
        message.id === messageId
          ? {
              ...message,
              id: job.result?.assistant_message_id || message.id,
              content: "",
              isTyping: false,
              ...(typeof job.result?.screenshot === "string" ? { screenshot: job.result.screenshot } : {}),
              skill: job.result?.skill || null,
              approvalId: job.result?.pending_approval_id || null,
              approval: null,
            }
          : message
      );
    });
    typeAssistantReply(assistantMessageId, response);
    trackConversation(job.result?.conversation_id || job.conversation_id);
    if (job.result?.pending_approval_id) {
      void attachPendingApproval(job.result.assistant_message_id || messageId, job.result.pending_approval_id);
    }
  }, [attachPendingApproval, trackConversation, typeAssistantReply]);

  const cancelActiveJob = async () => {
    stopReplyTyping();
    if (!activeJobId) return;
    try {
      const job = await api.jobs.cancel(activeJobId);
      setJobProgress(job.progress?.message || "Cancellation requested.");
    } catch (requestError) {
      setError(requestError.message || "The task couldn't be cancelled.");
    }
  };

  const handleSend = useCallback(
    async (text, attachments, clarificationAnswers = []) => {
      stopReplyTyping();
      if (sending) return false;
      if (isUiPreview()) {
        setError("This UI preview is offline. Connect the local API to send messages.");
        return false;
      }

      const tempId = `pending-${Date.now()}`;
      const assistantId = `assistant-pending-${Date.now()}`;
      let submittedJobId = null;
      setBizBrowserProgress(null);
      setCoderBuildProgress(null);
      setBuddyJobStage("");
      setMessages((prev) => [...prev, { id: tempId, role: "user", content: text, attachments }]);
      setMessages((prev) => [...prev, { id: assistantId, role: "assistant", content: "" }]);
      setSending(true);
      setError("");
      setFailedSend(null);
      setLimitRetryAt(null);

      try {
        const data = await api.chat({
          conversation_id: conversationId || null,
          project_id: selectedProjectId || null,
          message: text,
          computer_mode: computerMode,
          timezone: userTimezone(),
          attachments: attachments.map((file) => ({ name: file.name, url: file.url })),
          ...(clarificationAnswers.length ? { clarification_answers: clarificationAnswers } : {}),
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
        setActiveJobId(submittedJobId);
        const controller = new AbortController();
        activePollRef.current = controller;
        const job = await pollJob(submittedJobId, controller.signal, (update) => {
          const progress = update.progress?.message || "Working on your task…";
          setBuddyJobStage(update.progress?.stage || "");
          setJobProgress(progress);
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
        applyJobResult(assistantId, job);
        setActiveJobId(null);
        setBuddyJobStage("");
        setJobProgress("");
        setJobSteps([]);
        activePollRef.current = null;
        setSending(false);
        return true;
      } catch (requestError) {
        if (!submittedJobId) {
          setMessages((prev) => prev.filter((message) => message.id !== tempId && message.id !== assistantId));
          setFailedSend({ text, attachments, clarificationAnswers });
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
      }
    },
    [applyJobResult, computerMode, conversationId, navigate, sending, selectedProjectId, stopReplyTyping]
  );

  const handleVoiceAsk = useCallback(
    async (text) => {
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
          timezone: userTimezone(),
          attachments: [],
        });
        const assistantId = `voice-reply-${Date.now()}`;
        setMessages((previous) => [...previous, { id: assistantId, role: "assistant", content: "" }]);
        if (!data.job_id) {
          applyJobResult(assistantId, {
            status: data.pending_approval_id ? "waiting_approval" : "completed",
            result: data,
          });
          return data.reply || "";
        }
        setActiveJobId(data.job_id);
        const controller = new AbortController();
        activePollRef.current = controller;
        const job = await pollJob(data.job_id, controller.signal, (update) => {
          setBuddyJobStage(update.progress?.stage || "");
          setJobProgress(update.progress?.message || "Biz is thinking...");
        });
        applyJobResult(assistantId, job);
        return job.result?.reply || "";
      } finally {
        setActiveJobId(null);
        setBuddyJobStage("");
        setJobProgress("");
        setJobSteps([]);
        activePollRef.current = null;
        setSending(false);
      }
    },
    [applyJobResult, conversationId, navigate, selectedProjectId]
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
        setActiveJobId(result.job_id);
        setBuddyJobStage("");
        setJobProgress(decision === "approved" ? "Approval recorded. Biz is continuing the action…" : "Rejected. Biz is recording the cancellation…");
        const controller = new AbortController();
        activePollRef.current = controller;
        const job = await pollJob(result.job_id, controller.signal, (update) => {
          setBuddyJobStage(update.progress?.stage || "");
          setJobProgress(update.progress?.message || "Continuing the approved task…");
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
        applyJobResult(message.id, job, decision);
        setActiveJobId(null);
        setBuddyJobStage("");
        setJobProgress("");
        setJobSteps([]);
        activePollRef.current = null;
        return;
      }
      setMessages((previous) => previous.map((item) => item.approvalId === approval.id
        ? {
            ...item,
            approval: { ...item.approval, status: decision === "denied" ? "denied" : "completed" },
          }
        : item));
    } catch (requestError) {
      setMessages((previous) => previous.map((item) => item.approvalId === approval.id
        ? { ...item, approval: { ...approval, status: "pending" } }
        : item));
      throw requestError;
    }
  }, [applyJobResult, messages]);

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
        setActiveJobId(jobId);
        const controller = new AbortController();
        activePollRef.current = controller;
        try {
          const job = await pollJob(jobId, controller.signal, (update) => {
            setBuddyJobStage(update.progress?.stage || "");
            setJobProgress(update.progress?.message || "Biz is recording the local action…");
          });
          applyJobResult(message.id, job, status === "completed" ? "approved" : "computer_failed");
        } catch (requestError) {
          if (requestError.name !== "AbortError") setError(requestError.message || "The local action result couldn't be refreshed.");
        } finally {
          setActiveJobId(null);
          setBuddyJobStage("");
          setJobProgress("");
          activePollRef.current = null;
        }
      }
      commandMessagesRef.current.delete(commandId);
    };
    window.addEventListener("biz-computer-command-result", onComputerResult);
    return () => window.removeEventListener("biz-computer-command-result", onComputerResult);
  }, [applyJobResult, messages]);

  const isEmpty = !loading && messages.length === 0;
  const latestAssistant = [...messages].reverse().find((message) => message.role === "assistant");
  const clarificationQuestions = latestAssistant ? getClarificationQuestions(latestAssistant.content) : [];

  const changeProject = (projectId) => {
    setSelectedProjectId(projectId);
    if (conversationId) {
      activePollRef.current?.abort();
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
        const ok = await handleSend(text, attachments);
        if (ok) setValue("");
        return ok;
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
    <p className="mt-3 text-center text-[11px] text-muted-foreground/60">
      Biz can make mistakes. Check important information.
    </p>
  );

  const retryFailedSend = () => {
    if (!failedSend || sending) return;
    void handleSend(failedSend.text, failedSend.attachments || [], failedSend.clarificationAnswers || []);
  };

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
      {bizBuddyEnabled && (
        <header
          className={`mx-auto flex w-full max-w-2xl shrink-0 justify-center px-4 sm:px-8 ${
            isEmpty ? "py-3 sm:py-4" : "h-12 items-center"
          }`}
          aria-label="Chat header"
        >
          <BizBuddy state={buddyState} size={isEmpty ? "hero" : "compact"} showBrandPill={isEmpty} />
        </header>
      )}
      {isEmpty ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col px-4 pt-4 sm:px-8 sm:pt-10">
              <div className="flex flex-1 flex-col justify-center py-4">
                <ChatWelcome onPick={setValue} />
              </div>
            </div>
          </div>

          <div className="shrink-0 bg-gradient-to-t from-background via-background to-background/0">
            <div className="mx-auto w-full max-w-2xl px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 sm:px-8 sm:pb-5">
              {errorBanner}
              {composer}
              {footnote}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <div className="mx-auto w-full max-w-2xl px-4 pb-8 pt-6 sm:px-8 sm:pb-10 sm:pt-10">
              {loading ? (
                <div className="flex items-center justify-center py-24 text-muted-foreground">
                  <Loader2 className="h-5 w-5 animate-spin" strokeWidth={1.8} />
                </div>
              ) : (
                <MessageList
                  messages={messages}
                  thinking={sending}
                  showAds={showAds}
                  hiddenMessageId={clarificationQuestions.length ? latestAssistant.id : null}
                  onApprovalDecision={handleApprovalDecision}
                  onApprovalEdit={handleApprovalEdit}
                  onRetry={handleRetryMessage}
                  retryDisabled={sending}
                />
              )}
              <BizComputerMonitor enabled={computerMode === "biz"} />
              {bizBrowserProgress && computerMode !== "biz" && (
                <BizBrowserPreview
                  streamId={bizBrowserProgress.streamId || bizBrowserProgress.stream_id}
                  jobId={bizBrowserProgress.jobId || bizBrowserProgress.job_id}
                  liveFrameUrl={bizBrowserProgress.liveFrameUrl || bizBrowserProgress.live_frame_url}
                  streamOpen={bizBrowserProgress.stream_open !== false}
                  liveStreamUnavailable={Boolean(bizBrowserProgress.live_stream_unavailable)}
                  fallbackScreenshot={bizBrowserProgress.screenshot}
                  connectionError={bizBrowserProgress.live_video_error}
                  steps={bizBrowserProgress.steps}
                  onStreamEnded={handleBizBrowserStreamEnded}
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

          <div className="shrink-0 bg-gradient-to-t from-background via-background to-background/0">
            <div className="mx-auto w-full max-w-2xl px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:px-8 sm:pb-5">
              {(activeJobId || replyTyping || sending) && (
                <div className="mb-2 rounded-xl border border-border/70 bg-card/70 px-3 py-2 text-xs text-muted-foreground">
                  <div className="flex items-center justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-2">
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
                      <span className="truncate font-medium text-foreground/90">
                        {replyTyping
                          ? replyThinking ? "Biz is thinking..." : "Biz is typing..."
                          : jobProgress || "Biz is thinking..."}
                      </span>
                    </span>
                    {activeJobId && (
                      <button type="button" onClick={cancelActiveJob} className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 hover:bg-accent hover:text-foreground">
                        <X className="h-3 w-3" /> Stop
                      </button>
                    )}
                  </div>
                  {jobSteps.length > 0 && !replyTyping && (
                    <ul className="mt-2 space-y-1 border-t border-border/50 pt-2">
                      {jobSteps.map((step) => (
                        <li key={step.id} className="flex items-center gap-2 text-[11px]">
                          {step.status === "completed" ? (
                            <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">✓</span>
                          ) : step.status === "running" ? (
                            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
                          ) : (
                            <span className="h-2 w-2 shrink-0 rounded-full bg-muted-foreground/40" />
                          )}
                          <span className={`truncate ${step.status === "completed" ? "text-muted-foreground line-through" : "text-foreground/85"}`}>
                            {step.label}
                          </span>
                        </li>
                      ))}
                    </ul>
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

const TERMINAL_JOB_STATES = new Set(["completed", "failed", "cancelled", "waiting_approval"]);

async function pollJob(jobId, signal, onUpdate) {
  let retryDelay = 1000;
  let pollInterval = 1000;
  while (true) {
    if (signal.aborted) throw signal.reason || new DOMException("Polling was cancelled.", "AbortError");
    try {
      const job = await api.jobs.get(jobId, signal);
      onUpdate(job);
      if (TERMINAL_JOB_STATES.has(job.status)) return job;
      retryDelay = 1000;
      pollInterval = ["biz_browser", "tool_call"].includes(job.progress?.stage) ? 250 : 1000;
      await new Promise((resolve) => setTimeout(resolve, pollInterval));
    } catch (error) {
      if (signal.aborted || error.name === "AbortError") throw error;
      if (error.status && error.status < 500) throw error;
      onUpdate({ progress: { message: "Waiting for job status; retrying…" } });
      await new Promise((resolve) => setTimeout(resolve, retryDelay));
      retryDelay = Math.min(5000, retryDelay * 2);
    }
  }
}
