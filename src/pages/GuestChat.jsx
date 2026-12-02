import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import {
  ArrowUp,
  CheckCircle2,
  Clapperboard,
  Download,
  ExternalLink,
  Globe2,
  Linkedin,
  LoaderCircle,
  Sparkles,
} from 'lucide-react'
import { api } from '@/api/client'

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
    <section className="overflow-hidden rounded-2xl border border-border bg-card">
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
    <section className="rounded-2xl border border-border bg-card">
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
    <section className="overflow-hidden rounded-2xl border border-border bg-card">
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
          {result.summary
            ? <p className="rounded-xl bg-primary/5 p-3 text-sm leading-6 text-foreground">{result.summary}</p>
            : result.summaryError
              ? <p className="rounded-xl bg-amber-50 p-3 text-sm leading-6 text-amber-900">{result.summaryError}</p>
              : null}
          <img src={result.screenshot} alt={`Screenshot of ${result.title}`} className="max-h-[28rem] w-full rounded-xl border border-border object-contain object-top" />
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

export default function GuestChat() {
  const [messages, setMessages] = useState([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const endRef = useRef(null)
  const inputRef = useRef(null)

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages])

  async function submitMessage(event) {
    event.preventDefault()
    const message = draft.trim()
    if (!message || busy) return
    const id = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`
    setDraft('')
    setBusy(true)
    setMessages((current) => [
      ...current,
      { id: `${id}-user`, role: 'user', content: message },
      { id: `${id}-assistant`, role: 'assistant', content: '', loading: true },
    ])
    try {
      const response = await api.guest.chat({ message, timezone: getTimezone() })
      setMessages((current) => current.map((item) =>
        item.id === `${id}-assistant`
          ? { ...item, content: response.reply, results: response.results, loading: false }
          : item))
    } catch (error) {
      setMessages((current) => current.map((item) =>
        item.id === `${id}-assistant`
          ? { ...item, content: error.message || 'Guest chat failed.', loading: false, failed: true }
          : item))
    } finally {
      setBusy(false)
      inputRef.current?.focus()
    }
  }

  return (
    <main className="min-h-full bg-background text-foreground">
      <header className="sticky top-0 z-10 border-b border-border bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <a href="/" className="flex items-center gap-2 font-semibold tracking-tight text-foreground">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary text-primary-foreground"><Sparkles className="h-5 w-5" /></span>
            <span>Biz <span className="font-normal text-muted-foreground">· Guest test</span></span>
          </a>
          <a href="/login" className="text-sm font-medium text-primary hover:underline">Sign in</a>
        </div>
      </header>

      <div className="mx-auto flex min-h-[calc(100vh-3.75rem)] max-w-5xl flex-col px-4 sm:px-6">
        <section className={`mx-auto w-full max-w-3xl ${messages.length ? 'py-6' : 'my-auto py-10'}`}>
          {messages.length === 0 ? (
            <div className="mb-8 text-center">
              <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary"><Sparkles className="h-7 w-7" /></div>
              <h1 className="font-display text-4xl text-foreground sm:text-5xl">Try Biz without signing in</h1>
              <p className="mx-auto mt-3 max-w-xl text-sm leading-6 text-muted-foreground sm:text-base">
                Test chat, motion graphics, LinkedIn draft generation, and public browsing in an isolated guest session.
              </p>
              <div className="mx-auto mt-5 max-w-2xl rounded-xl border border-border bg-card/80 px-4 py-3 text-left text-xs leading-5 text-muted-foreground sm:text-sm">
                Guest activity is temporary: no account data is read or saved. LinkedIn drafts are not sent, scheduled, or added to Approvals. Generated HTML previews run in a sandbox.
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              {messages.map((message) => (
                <article key={message.id} className={message.role === 'user' ? 'ml-auto max-w-[90%] rounded-2xl bg-primary px-4 py-3 text-primary-foreground sm:max-w-[80%]' : 'max-w-full'}>
                  {message.role === 'user' ? (
                    <p className="whitespace-pre-wrap text-sm leading-6">{message.content}</p>
                  ) : (
                    <div className="rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-5">
                      {message.loading ? (
                        <div className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="h-4 w-4 animate-spin text-primary" /> Working on your guest test…</div>
                      ) : (
                        <>
                          <div className={`prose prose-sm max-w-none break-words leading-6 ${message.failed ? 'text-rose-700' : 'text-foreground'}`}>
                            <ReactMarkdown>{message.content}</ReactMarkdown>
                          </div>
                          <ResultCards results={message.results} />
                        </>
                      )}
                    </div>
                  )}
                </article>
              ))}
              <div ref={endRef} />
            </div>
          )}

          <form onSubmit={submitMessage} className="rounded-2xl border border-border bg-card p-2 shadow-[0_8px_35px_hsl(var(--primary)/0.08)]">
            {!messages.length && (
              <button type="button" onClick={() => setDraft(examplePrompt)} className="mb-2 ml-2 max-w-full rounded-lg bg-primary/5 px-3 py-2 text-left text-xs leading-5 text-primary hover:bg-primary/10 sm:text-sm">
                Try the full motion + LinkedIn + muse.ai task
              </button>
            )}
            <textarea
              ref={inputRef}
              rows={3}
              maxLength={4_000}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  void submitMessage(event)
                }
              }}
              placeholder="Ask Biz to create, draft, browse, or answer…"
              aria-label="Message Biz"
              disabled={busy}
              className="max-h-48 min-h-20 w-full resize-y border-0 bg-transparent px-3 py-2 text-sm leading-6 outline-none placeholder:text-muted-foreground disabled:opacity-70"
            />
            <div className="flex items-center justify-between gap-3 px-2 pb-1">
              <span className="text-xs text-muted-foreground">{draft.length}/4000 · Enter to send</span>
              <button type="submit" disabled={!draft.trim() || busy} aria-label="Send message" className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary text-primary-foreground transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40">
                {busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4" />}
              </button>
            </div>
          </form>
          <p className="mt-3 text-center text-[11px] leading-5 text-muted-foreground">
            Guest requests are rate-limited. No posting, scheduling, account changes, or deployments are available here.
          </p>
        </section>
        <div className="h-4 shrink-0" />
      </div>
    </main>
  )
}
