import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import {
  Send,
  CheckCircle2,
  Clapperboard,
  Download,
  ExternalLink,
  Globe2,
  Linkedin,
  LoaderCircle,
  SquarePen,
} from 'lucide-react'
import { api, boundedPoll } from '@/api/client'
import { TypingIndicator } from '@/components/chat/JobProgress'
import BizAnimatedAvatar from '@/components/chat/BizAnimatedAvatar'
import SponsoredCard from '@/components/chat/SponsoredCard'
import { wantsExactOnlyReply } from '@/lib/exact-only'
import { bizPresence } from '@/lib/biz-presence'
import { isScrollUpGesture, nextPinnedState, shouldShowJump, touchScrollUp } from '@/lib/chat-scroll'
import { BizBrowserPreview, mergeBizBrowserProgress } from '@/components/chat/LiveVideo.js'

const examplePrompt = 'Make a motion graphics intro for Biz, create 7 different LinkedIn drafts for one week at 9am daily, and browse muse.ai and tell me what it does.'

function getTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

function TaskStatus({ status }) {
  return status === 'ready'
    ? <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary"><CheckCircle2 className="h-3.5 w-3.5" /> Ready</span>
    : <span className="inline-flex items-center rounded-full bg-rose-100 px-2.5 py-1 text-xs font-medium text-rose-800">Failed</span>
}

function useGuestFile(path) {
  const [objectUrl, setObjectUrl] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    let createdUrl = ''
    setObjectUrl('')
    setError('')
    if (!path) return undefined

    api.guest.file(path).then((blob) => {
      if (!active) return
      createdUrl = URL.createObjectURL(blob)
      setObjectUrl(createdUrl)
    }).catch((loadError) => {
      if (active) setError(loadError.message || 'The guest file could not be loaded.')
    })

    return () => {
      active = false
      if (createdUrl) URL.revokeObjectURL(createdUrl)
    }
  }, [path])

  return { objectUrl, error }
}

function MotionResult({ result }) {
  const guestFile = useGuestFile(result.status === 'ready' ? result.previewUrl : null)
  return (
    <section className="biz-glass overflow-hidden rounded-[24px]">
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex min-w-0 items-center gap-2 font-medium text-foreground">
          <Clapperboard className="h-4 w-4 shrink-0 text-primary" />
          <span className="truncate">Motion graphic</span>
        </div>
        <TaskStatus status={result.status} />
      </div>
      {result.status === 'ready' ? (
        <>
          {guestFile.objectUrl ? (
            <iframe
              title="Guest motion graphic preview"
              src={guestFile.objectUrl}
              sandbox="allow-scripts"
              className="h-72 w-full bg-slate-950 sm:h-96"
            />
          ) : (
            <div className="flex h-72 items-center justify-center bg-muted px-4 text-sm text-muted-foreground sm:h-96">
              {guestFile.error || 'Loading the temporary HTML preview…'}
            </div>
          )}
          {result.note && <p className="border-t border-border bg-primary/5 px-4 py-2 text-sm text-foreground">{result.note}</p>}
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <span className="text-sm text-muted-foreground">{result.name} · {(result.size / 1024).toFixed(1)} KB · temporary link</span>
            {guestFile.objectUrl && (
              <a className="inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:opacity-90" href={guestFile.objectUrl} download={result.name}>
                <Download className="h-4 w-4" /> Download HTML
              </a>
            )}
          </div>
        </>
      ) : <p className="px-4 py-4 text-sm text-rose-700">{result.error}</p>}
    </section>
  )
}

function LinkedInResult({ result }) {
  return (
    <section className="biz-glass rounded-[24px]">
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex items-center gap-2 font-medium text-foreground">
          <Linkedin className="h-4 w-4 text-sky-700" />
          <span>LinkedIn drafts</span>
        </div>
        <TaskStatus status={result.status} />
      </div>
      {result.status === 'ready' ? (
        <div className="space-y-3 p-4">
          {result.drafts.map((text, index) => {
            const scheduledAt = result.schedule?.times?.[index]
            const label = scheduledAt
              ? new Intl.DateTimeFormat(undefined, {
                dateStyle: 'medium',
                timeStyle: 'short',
                timeZone: result.schedule.timezone,
              }).format(new Date(scheduledAt))
              : null
            return (
              <article key={`${index}-${text.slice(0, 20)}`} className="rounded-xl border border-border bg-muted p-4">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-primary">
                  Draft {index + 1}{label ? ` · ${label}` : ''}
                </p>
                <p className="whitespace-pre-wrap text-sm leading-6 text-foreground">{text}</p>
              </article>
            )
          })}
          <p className="text-xs leading-5 text-muted-foreground">{result.note}</p>
        </div>
      ) : <p className="px-4 py-4 text-sm text-rose-700">{result.error}</p>}
    </section>
  )
}

function BrowserResult({ result }) {
  return (
    <section className="biz-glass overflow-hidden rounded-[24px]">
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex items-center gap-2 font-medium text-foreground">
          <Globe2 className="h-4 w-4 text-primary" />
          <span>Public browser</span>
        </div>
        <TaskStatus status={result.status} />
      </div>
      {result.status === 'ready' ? (
        <div className="space-y-3 p-4">
          <div>
            <h3 className="font-medium text-foreground">{result.title}</h3>
            <a href={result.url} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-center gap-1 break-all text-sm text-primary underline">
              {result.url} <ExternalLink className="h-3.5 w-3.5 shrink-0" />
            </a>
          </div>
          {result.summary && !(result.step_results?.length > 1)
            ? <p className="rounded-xl bg-primary/5 p-3 text-sm leading-6 text-foreground">{result.summary}</p>
            : result.summaryError
              ? <p className="rounded-xl bg-amber-50 p-3 text-sm leading-6 text-amber-900">{result.summaryError}</p>
              : null}
          {result.step_results?.length > 1 ? result.step_results.map((step, index) => (
            <figure key={`${step.url}-${index}`} className="overflow-hidden rounded-xl border border-border">
              <figcaption className="flex items-center gap-2 px-3 py-2 text-xs text-foreground">
                <span className={`h-2 w-2 shrink-0 rounded-full ${step.verified ? 'bg-primary' : 'bg-amber-400'}`} />
                <span className="min-w-0 truncate font-medium">{index + 1}. {step.title || step.topic}</span>
                <span className="ml-auto shrink-0 text-[10px] uppercase tracking-wide text-muted-foreground">{step.verified ? 'verified live' : 'partial'}</span>
              </figcaption>
              {step.screenshot && <img src={step.screenshot} alt={`Screenshot of ${step.title || step.topic}`} loading="lazy" className="block w-full" />}
              {step.url && <div className="truncate px-3 py-1.5 text-[11px] text-muted-foreground">🔒 {step.url}</div>}
            </figure>
          )) : (
            <div className="biz-live-frame overflow-hidden rounded-xl border border-border bg-black"><img src={result.screenshot} alt={`Screenshot of ${result.title}`} className="absolute inset-0 h-full w-full object-contain object-top" /></div>
          )}
          {result.text && (
            <details className="rounded-lg bg-muted p-3">
              <summary className="cursor-pointer text-sm font-medium text-foreground">Read page text</summary>
              <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-foreground">{result.text}</p>
            </details>
          )}
        </div>
      ) : <p className="px-4 py-4 text-sm text-rose-700">{result.error}</p>}
    </section>
  )
}

function ResultCards({ results }) {
  if (!results || !Object.keys(results).length) return null
  return (
    <div className="mt-4 space-y-4">
      {results.motion && <MotionResult result={results.motion} />}
      {results.linkedin && <LinkedInResult result={results.linkedin} />}
      {results.browser && <BrowserResult result={results.browser} />}
    </div>
  )
}

const GUEST_SESSION_KEY = 'biz-guest-session-v1'

function loadGuestSession() {
  try {
    const parsed = JSON.parse(localStorage.getItem(GUEST_SESSION_KEY) || 'null')
    if (parsed && typeof parsed === 'object') return parsed
  } catch {}
  return null
}

export default function GuestChat() {
  const [messages, setMessages] = useState(() => loadGuestSession()?.messages || [])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [guestSuccessPulse, setGuestSuccessPulse] = useState(false)
  const guestDoneTimerRef = useRef(null)
  const [progress, setProgress] = useState('')
  const [browserProgress, setBrowserProgress] = useState(null)
  const [activeGuestJobId, setActiveGuestJobId] = useState(null)
  const sessionRef = useRef(loadGuestSession() || {})
  const pollRef = useRef(null)
  // Chat generation: New chat bumps it so a late poll/submit from
  // the cleared chat can never write into the fresh one.
  const generationRef = useRef(0)
  const scrollRef = useRef(null)
  const inputRef = useRef(null)
  // Scroll-stability: follow only while pinned to the bottom; scrolling
  // up unpins and progress/replies never yank the position back.
  const pinnedRef = useRef(true)
  const lastScrollTopRef = useRef(0)
  const lastScrollHeightRef = useRef(0)
  const scrollFrameRef = useRef(null)
  const touchStartYRef = useRef(null)
  const [showJump, setShowJump] = useState(false)

  function pinToBottom(behavior = 'auto') {
    pinnedRef.current = true
    setShowJump(false)
    const el = scrollRef.current
    if (!el) return
    if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current)
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null
      if (!pinnedRef.current) return
      lastScrollHeightRef.current = el.scrollHeight
      if (behavior === 'auto' &&
          el.scrollHeight - el.scrollTop - el.clientHeight < 2) return
      el.scrollTo({ top: el.scrollHeight, behavior })
      lastScrollTopRef.current = el.scrollTop
    })
  }

  function handleScroll() {
    const el = scrollRef.current
    if (!el) return
    const metrics = { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }
    pinnedRef.current = nextPinnedState({ pinned: pinnedRef.current, metrics, lastScrollTop: lastScrollTopRef.current })
    lastScrollTopRef.current = el.scrollTop
    setShowJump(shouldShowJump({ pinned: pinnedRef.current, metrics }))
  }

  function cancelFollow(gesture) {
    if (!isScrollUpGesture(gesture)) return
    const el = scrollRef.current
    const wasPinned = pinnedRef.current
    pinnedRef.current = false
    if (scrollFrameRef.current !== null) {
      cancelAnimationFrame(scrollFrameRef.current)
      scrollFrameRef.current = null
    }
    if (el) {
      // Halt an in-flight smooth scroll once; repeated touchmove
      // calls are already unpinned and must not scrollTo again or
      // they shake under the finger (EX-10, same guard as Chat).
      if (wasPinned) el.scrollTo({ top: el.scrollTop, behavior: 'auto' })
      const metrics = { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }
      setShowJump(shouldShowJump({ pinned: false, metrics }))
    }
  }

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (!pinnedRef.current) {
      const metrics = { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }
      setShowJump(shouldShowJump({ pinned: false, metrics }))
      return
    }
    // Pinned: follow only when content height actually changed.
    // Progress polls replace the progress object while Biz browses;
    // scrolling on every poll shook the live view (same height gate
    // as Chat). browserProgress is a dep so the live frame appearing
    // or growing is followed / offered as jump-to-live at once.
    const heightChanged = el.scrollHeight !== lastScrollHeightRef.current
    if (!heightChanged) return
    pinToBottom('auto')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, progress, browserProgress])

  function saveSession(patch) {
    sessionRef.current = { ...sessionRef.current, ...patch }
    try { localStorage.setItem(GUEST_SESSION_KEY, JSON.stringify(sessionRef.current)) } catch {}
  }

  useEffect(() => {
    // Persist text only: strip bulky screenshot data URLs so the
    // saved session never blows the localStorage quota.
    const slim = messages.slice(-30).map((m) => ({
      ...m,
      results: Array.isArray(m.results) ? m.results.map((r) => {
        if (!r || typeof r !== 'object') return r
        const copy = { ...r }
        for (const key of ['screenshot', 'screenshotDataUrl', 'image', 'text']) {
          if (typeof copy[key] === 'string' && copy[key].length > 4000) delete copy[key]
        }
        return copy
      }) : m.results,
    }))
    saveSession({ messages: slim })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages])

  async function pollGuestJob(jobId, assistantId, generation = generationRef.current) {
    const controller = new AbortController()
    pollRef.current = controller
    setActiveGuestJobId(jobId)
    setBusy(true)
    try {
      const job = await boundedPoll({
        signal: controller.signal,
        intervalMs: 500,
        fetchOnce: () => api.guest.job(jobId, sessionRef.current.token, controller.signal),
        isTerminal: (value) => ['completed', 'failed', 'cancelled'].includes(value.status),
        onUpdate: (value) => {
          if (generation !== generationRef.current) return
          if (value?.progress?.message) setProgress(value.progress.message)
          if (value?.progress?.partialReply) {
            setMessages((current) => current.map((item) =>
              item.id === assistantId ? { ...item, content: value.progress.partialReply } : item))
          }
          if (value?.progress?.stage === 'biz_browser') {
            setBrowserProgress((current) => mergeBizBrowserProgress(current, {
              ...value.progress,
              jobId: value.progress.jobId || value.progress.job_id || jobId,
            }))
          }
        },
      })
      if (generation !== generationRef.current) return
      if (job.status === 'completed') {
        // Answer arrived: typing stops now, Done briefly, then Ready.
        window.clearTimeout(guestDoneTimerRef.current)
        setGuestSuccessPulse(true)
        guestDoneTimerRef.current = window.setTimeout(() => setGuestSuccessPulse(false), 1800)
        setMessages((current) => current.map((item) =>
          item.id === assistantId
            ? { ...item, content: job.result?.reply || '', results: job.result?.results, loading: false }
            : item))
        saveSession({ pending: null })
        if (document.visibilityState === 'hidden' && globalThis.Notification?.permission === 'granted') {
          try { new Notification('Biz finished', { body: 'Your guest task is ready.' }) } catch {}
        }
        return
      }
      window.clearTimeout(guestDoneTimerRef.current)
      setGuestSuccessPulse(false)
      setMessages((current) => current.map((item) =>
        item.id === assistantId
          ? { ...item, content: job.status === 'cancelled' ? 'Stopped. No further action was taken.' : `${job.error?.message || 'Guest task failed.'} Tap Retry to send it again.`, loading: false, failed: job.status !== 'cancelled', retryJobId: jobId }
          : item))
      saveSession({ pending: null })
    } catch (error) {
      if (error.name === 'AbortError' || generation !== generationRef.current) return
      // Bounded poll gave up checking, not the task: keep pending saved
      // and offer Retry (re-checks the same job, never resubmits).
      setMessages((current) => current.map((item) =>
        item.id === assistantId
          ? { ...item, content: error.message, loading: false, failed: true, retryJobId: jobId }
          : item))
    } finally {
      if (pollRef.current === controller) pollRef.current = null
      if (generation === generationRef.current) {
        setActiveGuestJobId(null)
        setBusy(false)
        setProgress('')
        setBrowserProgress(null)
      }
    }
  }

  // Restore: work continued server-side while away; resume polling.
  useEffect(() => {
    const pending = sessionRef.current.pending
    if (pending?.jobId && pending?.assistantId && sessionRef.current.token) {
      void pollGuestJob(pending.jobId, pending.assistantId)
    }
    return () => pollRef.current?.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function cancelGuestJob() {
    const jobId = activeGuestJobId || sessionRef.current.pending?.jobId
    if (!jobId || !sessionRef.current.token) return
    setProgress('Stopping…')
    await api.guest.cancel(jobId, sessionRef.current.token)
  }

  async function submitMessage(event) {
    event.preventDefault()
    const message = draft.trim()
    if (!message || busy) return
    const generation = generationRef.current
    const id = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`
    const assistantId = `${id}-assistant`
    setDraft('')
    pinToBottom('auto')
    window.clearTimeout(guestDoneTimerRef.current)
    setGuestSuccessPulse(false)
    setBusy(true)
    setProgress('Biz is working in the background — you can leave this page.')
    setMessages((current) => [
      ...current,
      { id: `${id}-user`, role: 'user', content: message },
      { id: assistantId, role: 'assistant', content: '', loading: true },
    ])
    try {
      const submitted = await api.guest.chat({
        message,
        timezone: getTimezone(),
        guestToken: sessionRef.current.token || undefined,
        clientMessageId: id,
      })
      if (generation !== generationRef.current) {
        // New chat was tapped while this submit was in flight: clear
        // that just-created server session too, never resurrect it.
        if (submitted.guest_token) {
          api.guest.resetSession(submitted.guest_token).catch(() => {})
        }
        return
      }
      saveSession({
        token: submitted.guest_token || sessionRef.current.token,
        pending: { jobId: submitted.job_id, assistantId },
      })
      await pollGuestJob(submitted.job_id, assistantId, generation)
    } catch (error) {
      if (generation !== generationRef.current) return
      setMessages((current) => current.map((item) =>
        item.id === assistantId
          ? { ...item, content: error.message || 'Guest chat failed.', loading: false, failed: true }
          : item))
      setBusy(false)
      setProgress('')
    } finally {
      if (generation === generationRef.current) inputRef.current?.focus()
    }
  }

  // New chat clears for real: server history for the guest token is
  // deleted/cancelled and the token is dropped, so the fresh chat
  // has no prior turns — not just a blank screen over old context.
  async function startNewGuestChat() {
    generationRef.current += 1
    pollRef.current?.abort()
    pollRef.current = null
    const token = sessionRef.current.token
    sessionRef.current = {}
    try { localStorage.removeItem(GUEST_SESSION_KEY) } catch {}
    window.clearTimeout(guestDoneTimerRef.current)
    setGuestSuccessPulse(false)
    setMessages([])
    setDraft('')
    setBusy(false)
    setProgress('')
    setBrowserProgress(null)
    setActiveGuestJobId(null)
    setShowJump(false)
    pinnedRef.current = true
    if (token) {
      // Best effort: local clear already happened and the token is
      // dropped either way, so old history is unreachable here.
      api.guest.resetSession(token).catch(() => {})
    }
    inputRef.current?.focus()
  }

  useEffect(() => () => window.clearTimeout(guestDoneTimerRef.current), [])

  return (
    <main className="biz-shell flex h-[100dvh] flex-col overflow-hidden bg-background text-foreground">
      <header className="relative z-30 flex h-[calc(3.75rem+env(safe-area-inset-top))] shrink-0 items-start justify-between px-4 pt-[calc(0.65rem+env(safe-area-inset-top))] sm:px-6 lg:h-[4.25rem]">
        <button
          type="button"
          onClick={() => void startNewGuestChat()}
          aria-label="New chat"
          title="New chat"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-foreground transition hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <SquarePen className="h-5 w-5" aria-hidden="true" />
        </button>
        <a href="/" aria-label="Biz home" className="biz-top-avatar absolute left-1/2 top-[calc(0.35rem+env(safe-area-inset-top))] flex -translate-x-1/2 flex-col items-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span className="biz-top-avatar__ring">
            <BizAnimatedAvatar variant="hero" active={busy} state={guestSuccessPulse ? "success" : undefined} className="h-[76px] w-[76px] lg:h-[84px] lg:w-[84px]" />
          </span>
          {messages.length > 0 && (
            <span role="status" className="relative z-10 -mt-2 rounded-full border border-border bg-white px-3.5 py-1 text-[12px] font-medium leading-tight text-foreground shadow-[0_8px_24px_rgb(0_0_0/0.08)]">
              {bizPresence({ working: busy, done: guestSuccessPulse }).label}
            </span>
          )}
        </a>
        <a href="/login" className="flex h-11 shrink-0 items-center text-sm font-medium text-primary hover:underline">Sign in</a>
      </header>

      <div className="relative flex min-h-0 flex-1 flex-col pt-8 lg:pt-9">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        onWheel={(event) => cancelFollow({ deltaY: event.deltaY })}
        onTouchStart={(event) => { touchStartYRef.current = event.touches[0]?.clientY ?? null }}
        onTouchMove={(event) => {
          if (touchStartYRef.current === null) return
          const touch = touchScrollUp({
            anchorY: touchStartYRef.current,
            currentY: event.touches[0]?.clientY ?? touchStartYRef.current,
          })
          touchStartYRef.current = touch.anchorY
          if (touch.scrollUp) cancelFollow({ touchDeltaY: 9 })
        }}
        onTouchEnd={() => { touchStartYRef.current = null }}
        onTouchCancel={() => { touchStartYRef.current = null }}
        className="biz-chat-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 sm:px-6"
      >
        <section className={`mx-auto flex min-h-full w-full max-w-3xl flex-col ${messages.length ? 'py-6' : 'py-4'}`}>
          {messages.length === 0 ? (
            <div className="my-auto text-center">
              <h1 className="font-heading text-[clamp(24px,min(7.4vw,4.4dvh),48px)] font-semibold leading-[1.12] tracking-[-0.03em] text-foreground">Try Biz without signing in</h1>
              <p className="mx-auto mt-3 max-w-xl text-sm leading-6 text-muted-foreground sm:text-base">
                Test chat, motion graphics, LinkedIn draft generation, and public browsing in an isolated guest session.
              </p>
              <div className="mx-auto mt-4 max-w-2xl biz-glass rounded-[20px] px-4 py-3.5 text-left text-xs leading-5 text-muted-foreground sm:text-sm">
                Guest activity is temporary: no account data is read or saved. LinkedIn drafts are not sent, scheduled, or added to Approvals. Generated HTML previews run in a sandbox.
              </div>
            </div>
          ) : (
            <div className="biz-scroll-room space-y-7">
              {messages.map((message) => (
                <article key={message.id} className={message.role === 'user' ? 'ml-auto w-fit max-w-[86%] rounded-[26px] border border-border bg-[#f4f4f5] px-5 py-3.5 text-foreground sm:max-w-[78%]' : 'max-w-full'}>
                  {message.role === 'user' ? (
                    <p className="whitespace-pre-wrap break-words text-[16px] leading-[1.45]">{message.content}</p>
                  ) : (
                    <div className="min-w-0">
                      {message.loading ? (
                        <>
                          <TypingIndicator label="Biz is working on your guest test" showAvatar={false} />
                          {progress && <p className="mt-1 text-xs text-muted-foreground" role="status">{progress}</p>}
                          {browserProgress && (
                            <BizBrowserPreview
                              streamId={browserProgress.streamId || browserProgress.stream_id}
                              jobId={browserProgress.jobId || browserProgress.job_id}
                              liveFrameUrl={browserProgress.liveFrameUrl || browserProgress.live_frame_url}
                              streamOpen={browserProgress.stream_open !== false}
                              liveStreamUnavailable={Boolean(browserProgress.live_stream_unavailable)}
                              fallbackScreenshot={browserProgress.screenshot}
                              connectionError={browserProgress.live_video_error}
                              steps={browserProgress.steps}
                              onStreamEnded={() => setBrowserProgress((current) => current ? { ...current, stream_open: false } : current)}
                              agentState={browserProgress.agent_state}
                              pendingAction={browserProgress.pending_action}
                              currentAction={browserProgress.current_action}
                              currentUrl={browserProgress.current_url || browserProgress.currentUrl || ''}
                              currentTitle={browserProgress.current_title || browserProgress.currentTitle || ''}
                              guestToken={sessionRef.current.token || null}
                              onStop={activeGuestJobId ? cancelGuestJob : null}
                            />
                          )}
                        </>
                      ) : (
                        <>
                          <div className={`prose prose-sm max-w-none break-words leading-6 ${message.failed ? 'text-rose-700' : 'text-foreground'}`}>
                            <ReactMarkdown>{message.content}</ReactMarkdown>
                          </div>
                          <ResultCards results={message.results} />
                          {message.failed && message.retryJobId && !busy && (
                            <button type="button" className="mt-2 rounded-lg border border-border/70 px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-accent"
                              onClick={() => {
                                setMessages((current) => current.map((item) => item.id === message.id ? { ...item, content: '', loading: true, failed: false } : item))
                                void pollGuestJob(message.retryJobId, message.id)
                              }}>Retry</button>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </article>
              ))}
              {!busy && (() => {
                const latestIndex = messages.reduce((found, item, index) => item.role === 'assistant' && item.content && !item.loading && !item.failed ? index : found, -1)
                if (latestIndex < 0) return null
                const latest = messages[latestIndex]
                const priorUser = [...messages.slice(0, latestIndex)].reverse().find((item) => item.role === 'user')
                return (
                  <SponsoredCard
                    answerKey={String(latest.id)}
                    contextText={`${priorUser?.content || ''}\n${latest.content || ''}`}
                    guest
                    suppressed={wantsExactOnlyReply(priorUser?.content || '')}
                  />
                )
              })()}
            </div>
          )}

        </section>
      </div>
      </div>
      <div className="shrink-0 px-4 pb-[var(--biz-composer-bottom)] pt-3 sm:px-6">
        <div className="mx-auto w-full max-w-3xl">
          {(busy || showJump) && (
            <div className="flex h-11 shrink-0 items-center justify-center pb-2" aria-hidden={!showJump}>
              {showJump && (
                <button type="button" onClick={() => pinToBottom('smooth')} className="biz-jump-pill">
                  {busy ? 'Jump to live' : 'Jump to latest'}
                </button>
              )}
            </div>
          )}
          {!messages.length && (
            <button type="button" onClick={() => setDraft(examplePrompt)} className="mb-2.5 ml-1 max-w-full rounded-full bg-primary/5 px-3 py-2 text-left text-[11px] leading-4 text-primary hover:bg-primary/10 sm:ml-2 sm:px-3.5 sm:text-sm sm:leading-5">
              Try the full motion + LinkedIn + muse.ai task
            </button>
          )}
          <form onSubmit={submitMessage} className="biz-composer rounded-[34px] p-2.5">
            <div className="flex min-w-0 items-end gap-2">
              <textarea
                ref={inputRef}
                rows={1}
                maxLength={4_000}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault()
                    void submitMessage(event)
                  }
                }}
                placeholder="Ask Biz anything..."
                aria-label="Message Biz"
                disabled={busy}
                className="max-h-32 min-h-12 min-w-0 flex-1 resize-none overflow-y-auto border-0 bg-transparent px-3 py-2.5 text-[16px] leading-6 text-foreground outline-none placeholder:text-muted-foreground disabled:opacity-70"
              />
              <button type="submit" disabled={!draft.trim() || busy} aria-label="Send message" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary text-[#04120b] shadow-[0_10px_28px_-10px_hsl(var(--primary)/0.9)] transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-45">
                {busy ? <LoaderCircle className="h-5 w-5 animate-spin" aria-hidden="true" /> : <Send className="h-6 w-6 -translate-x-[1px] translate-y-[1px]" fill="currentColor" aria-hidden="true" />}
              </button>
            </div>
          </form>
          <p className="mt-2 px-2 text-xs text-muted-foreground">{draft.length}/4000 · Enter to send</p>
          <p className="biz-footnote text-center text-[11px] leading-5 text-muted-foreground">
            <span className="font-semibold text-foreground/80">Powered by Alphatekx</span> · Guest requests are rate-limited. No posting, scheduling, account changes, or deployments are available here. <a href="/privacy" className="underline">Privacy</a> · <a href="/terms" className="underline">Terms</a> · <a href="/advertise" className="underline">Advertise</a>
          </p>
        </div>
      </div>
    </main>
  )
}
