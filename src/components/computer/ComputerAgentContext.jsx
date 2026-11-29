import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import { useAuth } from "@/lib/AuthContext";

const ComputerAgentContext = createContext(null);
const TOKEN_KEY = "bizComputerAgentToken";
const AGENT_ID_KEY = "bizComputerAgentId";
const PAIRING_ID_KEY = "bizComputerPairingId";
const TOKEN_EVENT = "biz-computer-token-change";

export function setComputerAgentToken(token) {
  const normalized = typeof token === "string" ? token.trim() : "";
  if (normalized) window.localStorage.setItem(TOKEN_KEY, normalized);
  else {
    window.localStorage.removeItem(TOKEN_KEY);
    window.sessionStorage.removeItem(TOKEN_KEY);
  }
  window.dispatchEvent(new Event(TOKEN_EVENT));
}

export function setComputerAgentId(agentId) {
  const normalized = typeof agentId === "string" ? agentId.trim() : "";
  if (normalized) window.localStorage.setItem(AGENT_ID_KEY, normalized);
  else window.localStorage.removeItem(AGENT_ID_KEY);
}

export function setComputerPairingId(pairingId) {
  const normalized = typeof pairingId === "string" ? pairingId.trim() : "";
  if (normalized) window.localStorage.setItem(PAIRING_ID_KEY, normalized);
  else window.localStorage.removeItem(PAIRING_ID_KEY);
}

export function getComputerPairingId() {
  return readPersistentStorage(PAIRING_ID_KEY);
}

function getOrCreateAgentId() {
  let agentId = readPersistentStorage(AGENT_ID_KEY);
  if (agentId) return agentId;
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hexadecimal = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
  agentId = `${hexadecimal.slice(0, 8)}-${hexadecimal.slice(8, 12)}-${hexadecimal.slice(12, 16)}-${hexadecimal.slice(16, 20)}-${hexadecimal.slice(20)}`;
  window.localStorage.setItem(AGENT_ID_KEY, agentId);
  return agentId;
}

export function ComputerAgentProvider({ children }) {
  const { isAuthenticated } = useAuth();
  const [token, setToken] = useState(() => readSessionStorage(TOKEN_KEY));
  const [status, setStatus] = useState(token ? "connecting" : "not_configured");
  const [error, setError] = useState("");
  const socketRef = useRef(null);
  const pendingRef = useRef(new Map());
  const connectedRef = useRef(false);
  const agentNonceRef = useRef("");

  useEffect(() => {
    const updateToken = () => setToken(readSessionStorage(TOKEN_KEY));
    window.addEventListener(TOKEN_EVENT, updateToken);
    window.addEventListener("storage", updateToken);
    return () => {
      window.removeEventListener(TOKEN_EVENT, updateToken);
      window.removeEventListener("storage", updateToken);
    };
  }, []);

  useEffect(() => {
    if (!token) {
      connectedRef.current = false;
      setStatus("not_configured");
      setError("");
      return undefined;
    }
    let active = true;
    let reconnectTimer;
    let socket;
    const pending = pendingRef.current;
    const agentId = getOrCreateAgentId();
    const connect = () => {
      if (!active) return;
      setStatus((current) => current === "connected" ? current : "connecting");
      socket = new WebSocket("ws://127.0.0.1:3002");
      socketRef.current = socket;
      socket.onopen = () => socket.send(JSON.stringify({ type: "authenticate", token, agent_id: agentId }));
      socket.onmessage = (event) => {
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          setError("The local computer agent returned an invalid response.");
          return;
        }
        if (message.type === "authenticated") {
          connectedRef.current = message.ok === true;
          agentNonceRef.current = message.ok ? message.agent_nonce : "";
          setStatus(message.ok ? "connected" : "failed");
          setError(message.ok ? "" : "The pairing token was rejected. Check the token printed by the local agent.");
          return;
        }
        const request = pending.get(message.id);
        if (!request) return;
        pending.delete(message.id);
        clearTimeout(request.timeout);
        if (message.ok === true) request.resolve(message.result);
        else request.reject(new Error(message.error || "The local computer action failed."));
      };
      socket.onerror = () => {
        if (active) {
          setStatus("unavailable");
          setError("Local Biz computer agent is unavailable. Start it on this Windows PC and pair it in Settings.");
        }
      };
      socket.onclose = () => {
        connectedRef.current = false;
        if (!active) return;
        setStatus("disconnected");
        pending.forEach(({ reject, timeout }) => {
          clearTimeout(timeout);
          reject(new Error("The local computer agent disconnected."));
        });
        pending.clear();
        reconnectTimer = window.setTimeout(connect, 3000);
      };
    };
    connect();
    return () => {
      active = false;
      window.clearTimeout(reconnectTimer);
      connectedRef.current = false;
      socket?.close();
      socketRef.current = null;
      pending.forEach(({ reject, timeout }) => {
        clearTimeout(timeout);
        reject(new Error("The local computer agent connection changed."));
      });
      pending.clear();
    };
  }, [token]);

  const request = useCallback((action, input = {}, authorization = null) => new Promise((resolve, reject) => {
    const socket = socketRef.current;
    if (!connectedRef.current || !socket || socket.readyState !== WebSocket.OPEN) {
      reject(new Error("Connect the local Biz computer agent in Settings first."));
      return;
    }
    const id = authorization?.payload?.commandId || globalThis.crypto.randomUUID();
    const timeout = window.setTimeout(() => {
      pendingRef.current.delete(id);
      reject(new Error("The local computer action timed out."));
    }, 10000);
    pendingRef.current.set(id, { resolve, reject, timeout });
    socket.send(JSON.stringify({ type: "command", id, action, input, ...(authorization ? { authorization } : {}) }));
  }), []);

  useEffect(() => {
    if (!isAuthenticated || status !== "connected") return undefined;
    let active = true;
    let busy = false;
    const agentId = getOrCreateAgentId();
    const poll = async () => {
      if (!active || busy) return;
      busy = true;
      try {
        const { command } = await api.computer.claim(
          agentId,
          agentNonceRef.current,
          getComputerPairingId() || null,
        );
        if (!active) return;
        setError("");
        if (!command) return;
        let result;
        try {
          result = await request(command.action, command.input, command.authorization);
          const recorded = await api.computer.complete(command.id, agentId, { status: "completed", result });
          window.dispatchEvent(new CustomEvent("biz-computer-command-result", {
            detail: { commandId: command.id, jobId: recorded.job_id || null, status: "completed" },
          }));
        } catch (commandError) {
          try {
            const recorded = await api.computer.complete(command.id, agentId, {
              status: "failed",
              error: commandError.message || "The local computer action failed.",
            });
            window.dispatchEvent(new CustomEvent("biz-computer-command-result", {
              detail: { commandId: command.id, jobId: recorded.job_id || null, status: "failed" },
            }));
          } catch (resultError) {
            setError(resultError.message || "The local computer result could not be recorded.");
          }
        }
      } catch (requestError) {
        if (active && requestError.status !== 401) {
          setError(requestError.message || "The computer command relay is unavailable.");
        }
      } finally {
        busy = false;
      }
    };
    const timer = window.setInterval(poll, 800);
    void poll();
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [isAuthenticated, request, status]);

  return (
    <ComputerAgentContext.Provider value={{ status, error, request }}>
      {children}
    </ComputerAgentContext.Provider>
  );
}

export function useComputerAgent() {
  const context = useContext(ComputerAgentContext);
  if (!context) throw new Error("useComputerAgent must be used within ComputerAgentProvider.");
  return context;
}

function readSessionStorage(key) {
  try {
    return window.localStorage.getItem(key) || window.sessionStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function readPersistentStorage(key) {
  try {
    return window.localStorage.getItem(key) || window.sessionStorage.getItem(key) || "";
  } catch {
    return "";
  }
}
