import { useCallback, useEffect, useRef, useState } from "react";
import { splitSpeechIntoChunks } from "@/lib/voice-speech";

export default function useVoiceSession({ ask }) {
  const [status, setStatus] = useState("idle");
  const [transcript, setTranscript] = useState("");
  const [reply, setReply] = useState("");
  const [error, setError] = useState("");
  const [muted, setMuted] = useState(false);

  const activeRef = useRef(false);
  const mutedRef = useRef(false);
  const recognitionRef = useRef(null);
  const listenTimerRef = useRef(null);
  const speechRunRef = useRef(0);
  const sessionRunRef = useRef(0);
  const speakingRef = useRef(false);
  const askRef = useRef(ask);
  askRef.current = ask;

  function speak(text) {
    const runId = speechRunRef.current + 1;
    speechRunRef.current = runId;
    const synthesis = typeof window !== "undefined" ? window.speechSynthesis : null;
    if (synthesis) synthesis.cancel();

    const chunks = splitSpeechIntoChunks(text);
    if (!chunks.length || mutedRef.current || !synthesis || typeof SpeechSynthesisUtterance === "undefined") {
      speakingRef.current = false;
      if (activeRef.current) beginListening();
      else setStatus("idle");
      return;
    }

    const voices = typeof synthesis.getVoices === "function" ? synthesis.getVoices() : [];
    const language = (navigator.language || "en").slice(0, 2);
    const preferred =
      voices.find((voice) =>
        /Google US English|Google UK English|Samantha|Serena|Daniel|Ava|Allison/i.test(voice.name)
      ) ||
      voices.find((voice) => (voice.lang || "").toLowerCase().startsWith(language)) ||
      voices[0];

    let chunkIndex = 0;
    speakingRef.current = true;
    setStatus("speaking");

    const speakNext = () => {
      if (runId !== speechRunRef.current || !activeRef.current) return;
      if (mutedRef.current || chunkIndex >= chunks.length) {
        speakingRef.current = false;
        beginListening();
        return;
      }

      const utterance = new SpeechSynthesisUtterance(chunks[chunkIndex]);
      chunkIndex += 1;
      if (preferred) {
        utterance.voice = preferred;
        utterance.lang = preferred.lang;
      }
      utterance.rate = 1;
      utterance.pitch = 1;
      utterance.onend = speakNext;
      utterance.onerror = (event) => {
        if (event.error !== "canceled") speakNext();
      };
      synthesis.speak(utterance);
    };

    speakNext();
  }

  async function submit(text) {
    const sessionId = sessionRunRef.current;
    setStatus("thinking");
    setTranscript(text);
    try {
      const answer = await askRef.current(text);
      if (!activeRef.current || sessionRunRef.current !== sessionId) return;
      setReply(answer || "");
      speak(answer || "");
    } catch {
      if (!activeRef.current || sessionRunRef.current !== sessionId) return;
      setError("Biz couldn't respond. Tap the microphone to try again.");
      setStatus("error");
    }
  }

  function beginListening() {
    if (!activeRef.current) return;

    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      setStatus("unsupported");
      return;
    }

    if (recognitionRef.current) return;
    if (listenTimerRef.current) {
      clearTimeout(listenTimerRef.current);
      listenTimerRef.current = null;
    }

    setError("");
    setTranscript("");

    const recognition = new Recognition();
    recognition.lang = navigator.language || "en-US";
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;
    recognitionRef.current = recognition;

    let finalText = "";

    recognition.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        if (result.isFinal) finalText += result[0].transcript;
        else interim += result[0].transcript;
      }
      setTranscript(`${finalText}${interim}`.trim());
    };

    recognition.onerror = (event) => {
      if (event.error === "aborted" || event.error === "no-speech") return;
      activeRef.current = false;
      setError(
        event.error === "not-allowed"
          ? "Microphone access is blocked. Allow it in your browser to talk with Biz."
          : "The microphone couldn't be used. Check your device settings."
      );
      setStatus("error");
    };

    recognition.onend = () => {
      if (recognitionRef.current === recognition) recognitionRef.current = null;
      if (!activeRef.current) return;
      const text = finalText.trim();
      if (!text) {
        setStatus("listening");
        listenTimerRef.current = setTimeout(() => {
          listenTimerRef.current = null;
          beginListening();
        }, 650);
        return;
      }
      submit(text);
    };

    try {
      recognition.start();
      setStatus("listening");
    } catch {
      recognitionRef.current = null;
      setError("The microphone couldn't start. Check its permission and try again.");
      setStatus("error");
    }
  }

  function start() {
    sessionRunRef.current += 1;
    if (!(window.SpeechRecognition || window.webkitSpeechRecognition)) {
      activeRef.current = false;
      setStatus("unsupported");
      return;
    }
    activeRef.current = true;
    setError("");
    setReply("");
    setTranscript("");
    beginListening();
  }

  const stop = useCallback(() => {
    activeRef.current = false;
    sessionRunRef.current += 1;
    speakingRef.current = false;
    speechRunRef.current += 1;
    if (listenTimerRef.current) {
      clearTimeout(listenTimerRef.current);
      listenTimerRef.current = null;
    }
    try {
      recognitionRef.current?.abort();
    } catch {
      // already finished
    }
    recognitionRef.current = null;
    if (typeof window !== "undefined" && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    setStatus("idle");
  }, []);

  function toggleMute() {
    mutedRef.current = !mutedRef.current;
    setMuted(mutedRef.current);
    if (mutedRef.current && speakingRef.current) {
      speakingRef.current = false;
      speechRunRef.current += 1;
      if (typeof window !== "undefined" && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
      if (activeRef.current) beginListening();
    }
  }

  const resume = () => {
    if (!activeRef.current) {
      sessionRunRef.current += 1;
      activeRef.current = true;
    }
    if (speakingRef.current) {
      speakingRef.current = false;
      speechRunRef.current += 1;
      window.speechSynthesis?.cancel();
    }
    setError("");
    beginListening();
  };

  useEffect(() => stop, [stop]);

  return { status, transcript, reply, muted, error, start, stop, toggleMute, resume };
}