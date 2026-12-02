import React, { useEffect } from "react";
import { AudioLines, Loader2, Mic, Volume2, VolumeX, X } from "lucide-react";
import { BrandMark } from "@/components/Brand";
import useVoiceSession from "@/hooks/useVoiceSession";
import { cn } from "@/lib/utils";
import "./VoiceMode.css";

const LABELS = {
  idle: "Tap to speak",
  listening: "Listening",
  thinking: "Thinking",
  speaking: "Speaking",
  error: "Tap to try again",
  unsupported: "Voice isn't supported here",
};

export default function VoiceMode({ onAsk, onClose }) {
  const { status, transcript, reply, muted, error, start, stop, toggleMute, resume } =
    useVoiceSession({ ask: onAsk });

  useEffect(() => {
    start();
    return () => stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const close = () => {
    stop();
    onClose();
  };

  const active = status === "listening" || status === "thinking" || status === "speaking";
  const canRetry = status === "idle" || status === "error";
  const canInterrupt = status === "speaking";

  return (
    <div
      className="voice-mode"
      data-voice-status={status}
      role="dialog"
      aria-modal="true"
      aria-label="Voice conversation with Biz"
    >
      <header className="voice-mode__header">
        <span className="voice-mode__brand">
          <BrandMark className="h-4 w-4" />
          <span>Biz voice</span>
        </span>
        <button
          type="button"
          onClick={close}
          aria-label="End voice conversation"
          className="voice-mode__close"
        >
          <X className="h-4 w-4" strokeWidth={1.8} />
        </button>
      </header>

      <main className="voice-mode__main">
        <div className="voice-mode__orb-wrap" aria-hidden="true">
          <span className={cn("voice-mode__ring", active && "voice-mode__ring--outer")} />
          <span className={cn("voice-mode__ring voice-mode__ring--middle", active && "voice-mode__ring--active")} />
          <div className="voice-mode__orb">
            <BrandMark className="h-9 w-9" />
          </div>
          <div className="voice-mode__bars">
            {[0, 1, 2, 3, 4, 5, 6].map((bar) => <span key={bar} />)}
          </div>
        </div>

        <p className="voice-mode__status" aria-live="polite">
          {status === "thinking" && <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />}
          {status === "speaking" && <AudioLines className="h-4 w-4" strokeWidth={1.8} />}
          {LABELS[status]}
        </p>

        <div className="voice-mode__conversation" aria-live="polite" aria-atomic="false">
          {!transcript && !reply && (
            <p className="voice-mode__hint">
              {status === "unsupported"
                ? "Your browser can't run voice conversations. Typing and dictation are still available."
                : "Speak naturally. Biz listens, responds, then listens again."}
            </p>
          )}
          {transcript && (
            <section className="voice-mode__turn voice-mode__turn--user" aria-label="Your words">
              <span className="voice-mode__turn-label">You</span>
              <p>{transcript}</p>
            </section>
          )}
          {reply && (
            <section className="voice-mode__turn voice-mode__turn--biz" aria-label="Biz's response">
              <span className="voice-mode__turn-label">
                <BrandMark className="h-3 w-3" />
                Biz
              </span>
              <p>{reply}</p>
            </section>
          )}
          {error && <p className="voice-mode__error" role="alert">{error}</p>}
        </div>
      </main>

      <footer className="voice-mode__controls">
        <button
          type="button"
          onClick={toggleMute}
          aria-label={muted ? "Unmute voice replies" : "Mute voice replies"}
          aria-pressed={muted}
          className={cn("voice-mode__icon-button", muted && "voice-mode__icon-button--selected")}
        >
          {muted ? (
            <VolumeX className="h-4 w-4" strokeWidth={1.8} />
          ) : (
            <Volume2 className="h-4 w-4" strokeWidth={1.8} />
          )}
        </button>

        <button
          type="button"
          onClick={canRetry || canInterrupt ? resume : undefined}
          disabled={!canRetry && !canInterrupt}
          aria-label={canInterrupt ? "Interrupt Biz and speak" : "Speak"}
          className={cn("voice-mode__talk-button", canRetry && "voice-mode__talk-button--ready")}
        >
          {status === "thinking" ? (
            <Loader2 className="h-5 w-5 animate-spin" strokeWidth={2} />
          ) : status === "speaking" ? (
            <AudioLines className="h-5 w-5" strokeWidth={2} />
          ) : (
            <Mic className="h-5 w-5" strokeWidth={2} />
          )}
        </button>

        <button type="button" onClick={close} className="voice-mode__end-button">
          End
        </button>
      </footer>
    </div>
  );
}
