import React, { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  CalendarDays,
  Check,
  FileText,
  Github,
  HardDrive,
  Linkedin,
  Loader2,
  Mail,
  MessageSquare,
  Plus,
  RefreshCw,
  ExternalLink,
  Unplug,
} from "lucide-react";
import PageContainer from "@/components/layout/PageContainer";
import { api } from "@/api/client";
import { useToast } from "@/components/ui/use-toast";

const SERVICES = [
  {
    name: "Google Drive",
    icon: HardDrive,
    description: "Bring documents and files from your drive into a conversation.",
  },
  {
    name: "Slack",
    icon: MessageSquare,
    description: "Reference workspace discussions and threads as context.",
  },
  {
    name: "Notion",
    icon: FileText,
    description: "Work with pages and databases you already maintain.",
  },
  {
    name: "GitHub",
    icon: Github,
    description: "Read repositories, issues and pull requests.",
  },
  {
    name: "Gmail",
    icon: Mail,
    description: "Search and summarise email when you ask for it.",
  },
  {
    name: "Google Calendar",
    icon: CalendarDays,
    description: "Plan around your schedule and existing events.",
  },
];

const GOOGLE_SERVICES = [
  { id: "gmail", name: "Gmail", icon: Mail, tools: /gmail|email/i },
  { id: "sheets", name: "Google Sheets", icon: FileText, tools: /google[\s_.-]*sheets?|spreadsheets?/i },
  { id: "calendar", name: "Google Calendar", icon: CalendarDays, tools: /calendar/i },
];

const SERVICE_TOOL_PATTERNS = {
  "Google Drive": /drive/i,
  Slack: /slack/i,
  Notion: /notion/i,
  GitHub: /github/i,
  Gmail: /gmail|google.*mail/i,
  "Google Calendar": /calendar/i,
};

const PIPEDREAM_MCP = {
  name: "Pipedream",
  docs: "https://pipedream.com/docs/connect/mcp",
};

export default function Connections() {
  const location = useLocation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [linkedin, setLinkedin] = useState({ configured: false, connected: false, name: null });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [mcpServers, setMcpServers] = useState([]);
  const [mcpLoading, setMcpLoading] = useState(true);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpName, setMcpName] = useState("");
  const [mcpUrl, setMcpUrl] = useState("");
  const [mcpApiKey, setMcpApiKey] = useState("");
  const [mcpHeaders, setMcpHeaders] = useState("");
  const [mcpConfigText, setMcpConfigText] = useState("");
  const [mcpError, setMcpError] = useState("");
  const [mcpNotice, setMcpNotice] = useState("");
  const [mcpRunnerStatus, setMcpRunnerStatus] = useState({
    id: null,
    status: "not_paired",
    connected: false,
    runnerName: null,
    apiUrl: "",
    pairingId: null,
  });
  const [mcpRunnerPairing, setMcpRunnerPairing] = useState(null);
  const [mcpRunnerBusy, setMcpRunnerBusy] = useState(false);
  const [mcpRunnerError, setMcpRunnerError] = useState("");
  const [mcpRunnerNotice, setMcpRunnerNotice] = useState("");
  const [mcpImageUrl, setMcpImageUrl] = useState("");
  const [mcpImageApiKey, setMcpImageApiKey] = useState("");
  const [visibleTools, setVisibleTools] = useState(null);
  const [toolsLoading, setToolsLoading] = useState(false);
  const [gmailStatus, setGmailStatus] = useState({ directConnected: false, email: null, method: null });
  const [googleStatus, setGoogleStatus] = useState({
    configured: false,
    services: {
      gmail: { status: "not_connected", connected: false },
      sheets: { status: "not_connected", connected: false },
      calendar: { status: "not_connected", connected: false },
    },
  });
  const [googleLoading, setGoogleLoading] = useState(true);
  const [gmailEmail, setGmailEmail] = useState("");
  const [gmailAppPassword, setGmailAppPassword] = useState("");

  useEffect(() => {
    let active = true;
    api.linkedin.status()
      .then((status) => {
        if (active) setLinkedin(status);
      })
      .catch((requestError) => {
        if (active) setError(requestError.message || "LinkedIn connection status couldn't be loaded.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    api.mcp.list()
      .then(({ items }) => {
        if (active) setMcpServers(items || []);
      })
      .catch((requestError) => {
        if (active) setMcpError(requestError.message || "MCP servers couldn't be loaded.");
      })
      .finally(() => {
        if (active) setMcpLoading(false);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    const refreshStatus = () => {
      api.mcp.runnerStatus()
        .then((status) => {
          if (!active) return;
          setMcpRunnerStatus(status);
        })
        .catch((requestError) => {
          if (active) setMcpRunnerError(requestError.message || "MCP runner status couldn't be loaded.");
        });
    };
    refreshStatus();
    const interval = window.setInterval(refreshStatus, 3000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    if (mcpRunnerStatus.connected &&
      mcpRunnerPairing &&
      mcpRunnerStatus.pairingId === mcpRunnerPairing.id) {
      setMcpRunnerPairing(null);
    }
  }, [mcpRunnerPairing, mcpRunnerStatus]);

  useEffect(() => {
    let active = true;
    api.gmail.status()
      .then((status) => { if (active) setGmailStatus(status); })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    api.oauth.status()
      .then((status) => { if (active) setGoogleStatus(status); })
      .catch((requestError) => {
        if (active) setMcpError(requestError.message || "Google connection status couldn't be loaded.");
      })
      .finally(() => {
        if (active) setGoogleLoading(false);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const result = new URLSearchParams(location.search).get("linkedin");
    if (result === "connected") setNotice("LinkedIn is connected.");
    if (result === "denied") setError("LinkedIn authorization was cancelled.");
    if (result) navigate(location.pathname, { replace: true });
  }, [location.pathname, location.search, navigate]);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const connected = params.get("connected");
    const errorResult = params.get("oauth_error");
    const service = params.get("service");
    if (connected && ["gmail", "sheets", "calendar"].includes(connected)) {
      toast({
        title: `${GOOGLE_SERVICES.find((item) => item.id === connected)?.name || "Google service"} connected!`,
        description: "Connected via Google.",
      });
    } else if (errorResult === "denied") {
      toast({
        title: "Google authorization was cancelled.",
        description: `${GOOGLE_SERVICES.find((item) => item.id === service)?.name || "Google"} was not connected.`,
        variant: "destructive",
      });
    } else if (errorResult === "failed") {
      toast({
        title: "Google authorization failed.",
        description: "Please try connecting again.",
        variant: "destructive",
      });
    }
    if (connected || errorResult) navigate(location.pathname, { replace: true });
  }, [location.pathname, location.search, navigate, toast]);

  const connectLinkedIn = () => {
    window.location.assign("/api/linkedin/connect");
  };

  const setMcpToolEnabled = async (server, tool) => {
    setMcpBusy(true);
    setMcpError("");
    try {
      const updated = await api.mcp.setToolEnabled(server.id, tool.name, !tool.enabled);
      setMcpServers((current) => current.map((item) => item.id === server.id
        ? {
          ...item,
          toolNames: updated.enabled
            ? [...new Set([...(item.toolNames || []), tool.name])]
            : (item.toolNames || []).filter((name) => name !== tool.name),
        }
        : item));
      setVisibleTools((current) => current?.serverId === server.id
        ? { ...current, items: current.items.map((item) => item.name === tool.name ? { ...item, enabled: updated.enabled } : item) }
        : current);
      setMcpNotice(`${tool.name} is ${updated.enabled ? "enabled" : "disabled"} for chat.`);
    } catch (requestError) {
      setMcpError(requestError.message || "MCP tool setting couldn't be changed.");
    } finally {
      setMcpBusy(false);
    }
  };

  const disconnectLinkedIn = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api.linkedin.disconnect();
      setLinkedin((current) => ({ ...current, connected: false, name: null }));
      setNotice("LinkedIn was disconnected.");
    } catch (requestError) {
      setError(requestError.message || "LinkedIn couldn't be disconnected.");
    } finally {
      setBusy(false);
    }
  };

  const addMcpServer = async (event) => {
    event.preventDefault();
    if (mcpBusy) return;
    setMcpBusy(true);
    setMcpError("");
    setMcpNotice("");
    try {
      let headers = {};
      if (mcpHeaders.trim()) {
        try {
          headers = JSON.parse(mcpHeaders);
        } catch {
          throw new Error("Additional headers must be valid JSON, such as {\"X-API-Key\":\"your-key\"}.");
        }
      }
      const server = await api.mcp.connect({ name: mcpName, url: mcpUrl, apiKey: mcpApiKey, headers });
      setMcpServers((current) => [...current.filter((item) => item.id !== server.id), server]);
      setMcpApiKey("");
      setMcpHeaders("");
      if (server.status === "connected") {
        setMcpNotice(`${server.name} connected with ${server.toolsCount} tools.`);
      } else {
        setMcpError(`${server.name} failed to connect: ${server.lastError || "The server returned no connection details."}`);
      }
    } catch (requestError) {
      setMcpError(requestError.message || "MCP server couldn't be connected.");
    } finally {
      setMcpBusy(false);
    }
  };

  const importMcpConfig = async () => {
    if (mcpBusy) return;
    setMcpBusy(true);
    setMcpError("");
    setMcpNotice("");
    try {
      let config;
      try {
        config = JSON.parse(mcpConfigText);
      } catch {
        throw new Error("MCP configuration must be valid JSON.");
      }
      const { items } = await api.mcp.importConfig(config);
      setMcpServers((current) => [
        ...current.filter((item) => !items.some((server) => server.id === item.id)),
        ...items,
      ]);
      setMcpConfigText("");
      const failed = items.filter((server) => server.status !== "connected");
      if (failed.length) {
        setMcpError(failed.map((server) => `${server.name}: ${server.lastError || "connection failed"}`).join(" · "));
      } else {
        setMcpNotice(`Connected ${items.length} MCP server${items.length === 1 ? "" : "s"}.`);
      }
    } catch (requestError) {
      setMcpError(requestError.message || "MCP configuration couldn't be imported.");
    } finally {
      setMcpBusy(false);
    }
  };

  const pairMcpRunner = async () => {
    setMcpRunnerBusy(true);
    setMcpRunnerError("");
    setMcpRunnerNotice("");
    try {
      const pairing = await api.mcp.createRunnerPairing();
      setMcpRunnerPairing(pairing);
      setMcpRunnerStatus({
        id: pairing.id,
        status: pairing.status,
        connected: false,
        runnerName: null,
        apiUrl: pairing.apiUrl,
        pairingId: null,
      });
      setMcpRunnerNotice("Pairing code created. Run the command below on your laptop.");
    } catch (requestError) {
      setMcpRunnerError(requestError.message || "MCP runner pairing couldn't be started.");
    } finally {
      setMcpRunnerBusy(false);
    }
  };

  const revokeMcpRunner = async () => {
    const pairingId = mcpRunnerStatus.connected && mcpRunnerStatus.pairingId
      ? mcpRunnerStatus.pairingId
      : mcpRunnerStatus.id;
    if (!pairingId) return;
    setMcpRunnerBusy(true);
    setMcpRunnerError("");
    setMcpRunnerNotice("");
    try {
      await api.mcp.revokeRunnerPairing(pairingId);
      setMcpRunnerPairing(null);
      setMcpRunnerStatus({
        id: null,
        status: "not_paired",
        connected: false,
        runnerName: null,
        apiUrl: "",
        pairingId: null,
      });
      setMcpRunnerNotice("The MCP runner was unpaired.");
    } catch (requestError) {
      setMcpRunnerError(requestError.message || "MCP runner couldn't be unpaired.");
    } finally {
      setMcpRunnerBusy(false);
    }
  };

  const connectImageMcp = async (event) => {
    event.preventDefault();
    if (mcpBusy || !mcpImageUrl.trim()) return;
    setMcpBusy(true);
    setMcpError("");
    setMcpNotice("");
    try {
      const server = await api.mcp.connect({
        name: "Image MCP",
        url: mcpImageUrl.trim(),
        apiKey: mcpImageApiKey,
        headers: {},
      });
      setMcpServers((current) => [...current.filter((item) => item.id !== server.id), server]);
      setMcpImageApiKey("");
      if (server.status === "connected") {
        setMcpNotice(`Image MCP connected with ${server.toolsCount} tools.`);
      } else {
        setMcpError(`Image MCP failed to connect: ${server.lastError || "The server returned no connection details."}`);
      }
    } catch (requestError) {
      setMcpError(requestError.message || "Image MCP couldn't be connected.");
    } finally {
      setMcpBusy(false);
    }
  };

  const testMcpServer = async (server) => {
    setMcpBusy(true);
    setMcpError("");
    setMcpNotice("");
    try {
      const updated = await api.mcp.test(server.id);
      setMcpServers((current) => current.map((item) => item.id === server.id ? updated : item));
      if (updated.status === "connected") {
        setMcpNotice(`${server.name} is reachable; ${updated.toolsCount} tools are available.`);
      } else {
        setMcpError(`${server.name} connection failed: ${updated.lastError || "The server could not be reached."}`);
      }
    } catch (requestError) {
      setMcpServers((current) => current.map((item) => item.id === server.id
        ? { ...item, status: "failed", lastError: requestError.message || "The server could not be reached." }
        : item));
      setMcpError(requestError.message || `${server.name} couldn't be reached.`);
    } finally {
      setMcpBusy(false);
    }
  };

  const viewMcpTools = async (server) => {
    setToolsLoading(true);
    setMcpError("");
    try {
      const result = await api.mcp.tools(server.id);
      const items = result.items || [];
      setVisibleTools({ serverId: server.id, items });
      setMcpServers((current) => current.map((item) => item.id === server.id
        ? {
          ...item,
          status: "connected",
          lastError: null,
          toolsCount: items.length,
          toolNames: items.filter((tool) => tool.enabled).map((tool) => tool.name),
        }
        : item));
    } catch (requestError) {
      setMcpServers((current) => current.map((item) => item.id === server.id
        ? { ...item, status: "failed", lastError: requestError.message || "MCP tools couldn't be loaded." }
        : item));
      setMcpError(requestError.message || "MCP tools couldn't be loaded.");
    } finally {
      setToolsLoading(false);
    }
  };

  const connectDirectGmail = async (event) => {
    event.preventDefault();
    setMcpBusy(true);
    setMcpError("");
    setMcpNotice("");
    try {
      const status = await api.gmail.connect({ email: gmailEmail, appPassword: gmailAppPassword });
      setGmailStatus(status);
      setGmailAppPassword("");
      setMcpNotice("Gmail direct app-password method connected.");
    } catch (requestError) {
      setMcpError(requestError.message || "Gmail direct connection couldn't be saved.");
    } finally {
      setMcpBusy(false);
    }
  };

  const disconnectDirectGmail = async () => {
    setMcpBusy(true);
    setMcpError("");
    try {
      await api.gmail.disconnect();
      setGmailStatus({ directConnected: false, email: null, method: null });
      setMcpNotice("Gmail direct connection was disconnected.");
    } catch (requestError) {
      setMcpError(requestError.message || "Gmail direct connection couldn't be disconnected.");
    } finally {
      setMcpBusy(false);
    }
  };

  const disconnectGoogleService = async (service) => {
    setMcpBusy(true);
    setMcpError("");
    setMcpNotice("");
    try {
      await api.oauth.disconnect(service);
      setGoogleStatus((current) => ({
        ...current,
        services: {
          ...current.services,
          [service]: { status: "not_connected", connected: false },
        },
      }));
      setMcpNotice(`${GOOGLE_SERVICES.find((item) => item.id === service)?.name || "Google service"} was disconnected.`);
    } catch (requestError) {
      setMcpError(requestError.message || "Google authorization couldn't be revoked.");
    } finally {
      setMcpBusy(false);
    }
  };

  const connectGoogleService = (service) => {
    window.location.assign(`/api/oauth/google/start?service=${encodeURIComponent(service)}`);
  };

  const disconnectMcpServer = async (server) => {
    setMcpBusy(true);
    setMcpError("");
    setMcpNotice("");
    try {
      await api.mcp.disconnect(server.id);
      setMcpServers((current) => current.filter((item) => item.id !== server.id));
      if (visibleTools?.serverId === server.id) setVisibleTools(null);
      setMcpNotice(`${server.name} was disconnected.`);
    } catch (requestError) {
      setMcpError(requestError.message || `${server.name} couldn't be disconnected.`);
    } finally {
      setMcpBusy(false);
    }
  };

  const selectPipedreamMcp = () => {
    setMcpName(PIPEDREAM_MCP.name);
    setMcpUrl("");
    setMcpApiKey("");
  };

  const connectedMcpServers = mcpServers.filter((server) => server.status === "connected");
  const connectedGoogleServices = Object.values(googleStatus.services || {})
    .filter((service) => service.connected).length;
  const activeConnections = Number(linkedin.connected) +
    Number(gmailStatus.directConnected) + connectedGoogleServices + connectedMcpServers.length;

  return (
    <PageContainer
      title="Connections"
      description="Biz works best with the tools you already use. Each connection will be authorised by you, and only used when you ask."
    >
      <section className="mb-5 rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3.5">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border/70 text-[#0A66C2]">
              <Linkedin className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold">LinkedIn</h2>
              <p className="mt-1 text-xs text-muted-foreground">
                {loading
                  ? "Checking connection…"
                  : linkedin.connected
                    ? `Connected as ${linkedin.name}`
                    : linkedin.configured
                      ? "Not connected"
                      : "Not configured on the server"}
              </p>
            </div>
          </div>
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          ) : linkedin.connected ? (
            <div className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1 text-xs text-primary">
                <Check className="h-3.5 w-3.5" /> Connected
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={disconnectLinkedIn}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-xs font-medium text-muted-foreground hover:bg-accent disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Unplug className="h-3.5 w-3.5" />}
                Disconnect
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={!linkedin.configured || busy}
              onClick={connectLinkedIn}
              className="rounded-lg bg-[#0A66C2] px-3 py-2 text-xs font-medium text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              Connect LinkedIn
            </button>
          )}
        </div>
        {error && <p role="alert" className="mt-3 text-xs text-destructive">{error}</p>}
        {notice && <p role="status" className="mt-3 text-xs text-primary">{notice}</p>}
      </section>

      <section className="mb-5 rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border/70 text-muted-foreground">
            <Plus className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-sm font-semibold">MCP servers</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              Connect remote Streamable HTTP servers or run allowlisted stdio servers on a paired laptop. MCP credentials are encrypted and never written to logs.
            </p>
          </div>
        </div>
        <div className="mt-4 rounded-xl border border-border/70 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold">Paired local MCP runner</p>
              <p className={`mt-1 text-xs ${mcpRunnerStatus.connected ? "text-primary" : "text-muted-foreground"}`}>
                {mcpRunnerPairing?.status === "pending"
                  ? `Pairing code waiting${mcpRunnerStatus.connected ? " · Existing runner still connected" : ""}`
                  : mcpRunnerStatus.connected
                  ? `Paired · Connected${mcpRunnerStatus.runnerName ? ` · ${mcpRunnerStatus.runnerName}` : ""}`
                  : mcpRunnerStatus.status === "paired"
                    ? `Paired · Not connected${mcpRunnerStatus.runnerName ? ` · ${mcpRunnerStatus.runnerName}` : ""}`
                    : mcpRunnerStatus.status === "pending"
                      ? "Pairing code waiting for the local runner"
                      : "Not Paired"}
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={mcpRunnerBusy}
                onClick={pairMcpRunner}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-medium disabled:opacity-50"
              >
                {mcpRunnerBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                Pair to Laptop
              </button>
              {mcpRunnerStatus.id && (
                <button
                  type="button"
                  disabled={mcpRunnerBusy}
                  onClick={revokeMcpRunner}
                  className="rounded-lg border border-border px-3 text-xs text-muted-foreground disabled:opacity-50"
                >
                  Unpair
                </button>
              )}
            </div>
          </div>
          {mcpRunnerPairing?.status === "pending" && (
            <div className="mt-3 space-y-2 rounded-lg bg-muted/40 p-3">
              <p className="text-xs text-muted-foreground">Run this command from the project folder on your laptop:</p>
              <code className="block break-all rounded-md border border-border/70 bg-background p-2 text-[11px]">
                npm run mcp:runner -- --pair-code {mcpRunnerPairing.code} --api-url {mcpRunnerPairing.apiUrl}
              </code>
              <button
                type="button"
                onClick={() => navigator.clipboard.writeText(
                  `npm run mcp:runner -- --pair-code ${mcpRunnerPairing.code} --api-url ${mcpRunnerPairing.apiUrl}`,
                ).then(() => setMcpRunnerNotice("Local MCP runner command copied."))
                  .catch(() => setMcpRunnerError("Could not copy the command. Select and copy it manually."))}
                className="rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium"
              >
                Copy command
              </button>
              <p className="text-[11px] text-muted-foreground">
                The pairing code expires {new Date(mcpRunnerPairing.expiresAt).toLocaleTimeString()}. The runner stores its private token on this laptop.
              </p>
            </div>
          )}
          {mcpRunnerStatus.status === "paired" && !mcpRunnerStatus.connected && !mcpRunnerPairing && mcpRunnerStatus.apiUrl && (
            <p className="mt-2 text-[11px] text-muted-foreground">
              Start the saved local runner with <code>npm run mcp:runner -- --api-url {mcpRunnerStatus.apiUrl}</code>.
            </p>
          )}
          {(mcpRunnerError || mcpRunnerNotice) && (
            <p role={mcpRunnerError ? "alert" : "status"} className={`mt-2 text-xs ${mcpRunnerError ? "text-destructive" : "text-primary"}`}>
              {mcpRunnerError || mcpRunnerNotice}
            </p>
          )}
        </div>
        <form onSubmit={connectImageMcp} className="mt-4 grid gap-3 rounded-xl border border-border/70 p-3.5">
          <div>
            <p className="text-xs font-semibold">Image MCP (optional)</p>
            <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
              Connect a real image-generation MCP server. Biz only confirms image generation when the tool returns verifiable image bytes.
            </p>
          </div>
          <label className="text-xs font-medium text-foreground/80">
            Image MCP URL
            <input
              type="url"
              value={mcpImageUrl}
              onChange={(event) => setMcpImageUrl(event.target.value)}
              maxLength={2048}
              placeholder="https://your-image-mcp.example/mcp"
              className="mt-1.5 h-10 w-full rounded-xl border border-border/80 bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring/20"
            />
          </label>
          <label className="text-xs font-medium text-foreground/80">
            IMAGE_API_KEY <span className="font-normal text-muted-foreground">(private; encrypted and never sent in chat)</span>
            <input
              type="password"
              autoComplete="new-password"
              value={mcpImageApiKey}
              onChange={(event) => setMcpImageApiKey(event.target.value)}
              maxLength={2000}
              placeholder="Optional image server API key"
              className="mt-1.5 h-10 w-full rounded-xl border border-border/80 bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring/20"
            />
          </label>
          <button
            type="submit"
            disabled={mcpBusy || !mcpImageUrl.trim()}
            className="inline-flex h-9 items-center justify-center gap-2 justify-self-start rounded-lg border border-border px-3 text-xs font-medium disabled:opacity-50"
          >
            {mcpBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
            Connect Image MCP
          </button>
          {!mcpImageUrl.trim() && !mcpServers.some((server) =>
            server.name.trim().toLowerCase() === "image mcp" && server.status === "connected") && (
            <p className="text-[11px] text-muted-foreground">Without a configured server, an image request gets: “No real Image MCP connected. Paste Image MCP URL in Settings.”</p>
          )}
        </form>
        <form id="mcp-connect-form" onSubmit={addMcpServer} className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-medium text-foreground/80">
            Server name
            <input
              value={mcpName}
              onChange={(event) => setMcpName(event.target.value)}
              required
              maxLength={100}
              placeholder="My MCP server"
              className="mt-1.5 h-10 w-full rounded-xl border border-border/80 bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring/20"
            />
          </label>
          <label className="text-xs font-medium text-foreground/80">
            MCP server URL (HTTPS)
            <input
              type="url"
              value={mcpUrl}
              onChange={(event) => setMcpUrl(event.target.value)}
              required
              maxLength={2048}
              placeholder="Paste your Pipedream MCP URL"
              className="mt-1.5 h-10 w-full rounded-xl border border-border/80 bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring/20"
            />
          </label>
          <label className="text-xs font-medium text-foreground/80 sm:col-span-2">
            API key <span className="font-normal text-muted-foreground">(optional; never displayed after save)</span>
            <input
              type="password"
              autoComplete="new-password"
              value={mcpApiKey}
              onChange={(event) => setMcpApiKey(event.target.value)}
              maxLength={2000}
              placeholder="Paste your server key"
              className="mt-1.5 h-10 w-full rounded-xl border border-border/80 bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring/20"
            />
          </label>
          <label className="text-xs font-medium text-foreground/80 sm:col-span-2">
            Additional headers <span className="font-normal text-muted-foreground">(optional JSON object; values are encrypted)</span>
            <textarea
              value={mcpHeaders}
              onChange={(event) => setMcpHeaders(event.target.value)}
              rows={2}
              placeholder={'{"X-API-Key":"your-secret"}'}
              className="mt-1.5 w-full resize-y rounded-xl border border-border/80 bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring/20"
            />
          </label>
          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={mcpBusy || mcpLoading}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50"
            >
              {mcpBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              Connect MCP server
            </button>
          </div>
        </form>

        <details className="mt-4 rounded-xl border border-border/70 p-3">
          <summary className="cursor-pointer text-xs font-medium">Import MCP JSON configuration</summary>
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            Paste a configuration containing <code>mcpServers</code>. Remote HTTP entries connect from Biz; local stdio entries are saved but run only on a paired laptop, never on the cloud API.
          </p>
          <textarea
            value={mcpConfigText}
            onChange={(event) => setMcpConfigText(event.target.value)}
            rows={5}
            placeholder={'{"mcpServers":{"my-server":{"url":"https://example.com/mcp","type":"http"}}}'}
            className="mt-2 w-full resize-y rounded-xl border border-border/80 bg-background px-3 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring/20"
          />
          <button
            type="button"
            disabled={mcpBusy || !mcpConfigText.trim()}
            onClick={importMcpConfig}
            className="mt-2 inline-flex h-9 items-center gap-2 rounded-xl border border-border px-3 text-xs font-medium disabled:opacity-50"
          >
            {mcpBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
            Import configuration
          </button>
        </details>

        <div className="mt-4">
          <p className="text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">Pipedream MCP</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={selectPipedreamMcp}
              className="inline-flex items-center gap-2 rounded-full border border-border/80 px-3 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              Paste Pipedream URL
            </button>
            <a
              href={PIPEDREAM_MCP.docs}
              target="_blank"
              rel="noreferrer"
              aria-label="Pipedream MCP documentation"
              className="inline-flex items-center gap-1 rounded-full border border-border/80 px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              Docs <ExternalLink className="h-3 w-3" />
            </a>
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            Paste a real Pipedream MCP URL you created. Biz uses the optional API key or headers you provide; Google OAuth is managed separately above.
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            To use Google Sheets or Google Calendar, name this connection “Pipedream” and enable the matching tools. Reads are immediate; writes and event changes wait for approval.
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            Web search is read-only and needs no approval. Connect a read-only Brave/Web Search tool on Pipedream, or configure TAVILY_API_KEY in the server worker environment.
          </p>
        </div>

        {(mcpError || mcpNotice) && (
          <p role={mcpError ? "alert" : "status"} className={`mt-3 text-xs ${mcpError ? "text-destructive" : "text-primary"}`}>
            {mcpError || mcpNotice}
          </p>
        )}

        <div className="mt-4 space-y-3">
          {mcpLoading ? (
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          ) : mcpServers.length === 0 ? (
            <p className="text-xs text-muted-foreground">No MCP servers connected yet.</p>
          ) : mcpServers.map((server) => (
            <div key={server.id} className="rounded-xl border border-border/70 p-3.5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{server.name}</p>
                  <p className="mt-1 break-all text-xs text-muted-foreground">{server.url}</p>
                  <p className={`mt-1 text-xs ${server.status === "failed" ? "text-destructive" : server.status === "connected" ? "text-primary" : "text-muted-foreground"}`}>
                    {server.status === "failed"
                      ? `Failed · ${server.lastError || "Connection test failed."}`
                      : server.status === "connected"
                        ? `${server.name.trim().toLowerCase() === "pipedream" ? "Pipedream connected" : "Connected"} · ${server.toolNames?.length || 0} tools enabled`
                        : "Not connected · test the server to verify its status"}
                    {server.status === "connected" && server.hasApiKey ? " · API key saved" : ""}
                    {server.customHeaderNames?.length ? ` · headers: ${server.customHeaderNames.join(", ")}` : ""}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={mcpBusy || toolsLoading} onClick={() => viewMcpTools(server)} className="rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-accent disabled:opacity-50">
                    {toolsLoading && visibleTools?.serverId === server.id ? "Loading…" : "View tools"}
                  </button>
                  <button type="button" disabled={mcpBusy} onClick={() => testMcpServer(server)} className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-accent disabled:opacity-50">
                    <RefreshCw className="h-3 w-3" /> Test
                  </button>
                  <button type="button" disabled={mcpBusy} onClick={() => disconnectMcpServer(server)} className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-accent disabled:opacity-50">
                    <Unplug className="h-3 w-3" /> Disconnect
                  </button>
                </div>
              </div>
              {visibleTools?.serverId === server.id && (
                <div className="mt-3 divide-y divide-border/60 rounded-lg bg-muted/30 px-3">
                  {visibleTools.items.length ? visibleTools.items.map((tool) => (
                    <div key={tool.name} className="py-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-xs font-medium">{tool.name}</p>
                        <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
                          {tool.requiresApproval ? "Approval required" : "Read-only"}
                        </span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={tool.enabled}
                          aria-label={`${tool.enabled ? "Disable" : "Enable"} ${tool.name}`}
                          disabled={mcpBusy}
                          onClick={() => setMcpToolEnabled(server, tool)}
                          className={`ml-auto relative h-5 w-9 rounded-full transition-colors disabled:opacity-50 ${tool.enabled ? "bg-primary" : "bg-muted"}`}
                        >
                          <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-transform ${tool.enabled ? "translate-x-[18px]" : "translate-x-0.5"}`} />
                        </button>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">{tool.description}</p>
                    </div>
                  )) : <p className="py-3 text-xs text-muted-foreground">This server does not currently expose tools.</p>}
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="mb-5 rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5">
        <div>
          <h2 className="text-sm font-semibold">Google services</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            Connect Gmail, Sheets, or Calendar directly with Google. Reads use your account; changes still require approval.
          </p>
        </div>
        <div className="mt-3 divide-y divide-border/60">
          {GOOGLE_SERVICES.map(({ id, name, icon: Icon, tools }) => {
            const status = googleStatus.services?.[id] || { status: "not_connected", connected: false };
            const pipedream = connectedMcpServers.find((server) =>
              server.name.trim().toLowerCase() === "pipedream" &&
              server.toolNames?.some((toolName) => tools.test(toolName)));
            return (
              <div key={id} className="flex flex-wrap items-start justify-between gap-3 py-3.5">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border/70 text-muted-foreground">
                    <Icon className="h-4 w-4" strokeWidth={1.7} />
                  </span>
                  <div className="min-w-0">
                    <p className="text-[13.5px] font-medium">{name}</p>
                    <p className={`mt-1 text-xs ${status.connected ? "text-primary" : status.status === "reconnect_needed" ? "text-amber-600" : "text-muted-foreground"}`}>
                      {googleLoading
                        ? "Checking connection…"
                        : status.connected
                          ? "Connected via Google"
                          : status.status === "reconnect_needed"
                            ? "Reconnect needed"
                            : "Not connected"}
                    </p>
                    {!googleLoading && pipedream && (
                      <p className="mt-1 text-xs text-muted-foreground">Also available via Pipedream.</p>
                    )}
                    {!googleLoading && id === "gmail" && gmailStatus.directConnected && !status.connected && (
                      <p className="mt-1 text-xs text-muted-foreground">Also connected through the existing Gmail SMTP fallback.</p>
                    )}
                    {!googleLoading && !googleStatus.configured && (
                      <p className="mt-1 text-xs text-muted-foreground">
                        Ask your admin to configure Google OAuth.{" "}
                        <a
                          href="https://github.com/codeking481-droid/alphatekx-ai#google-service-connections"
                          target="_blank"
                          rel="noreferrer"
                          className="font-medium text-primary hover:underline"
                        >
                          View setup docs
                        </a>
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 gap-2">
                  {status.status !== "not_connected" && (
                    <button
                      type="button"
                      disabled={mcpBusy || googleLoading}
                      onClick={() => disconnectGoogleService(id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent disabled:opacity-50"
                    >
                      {mcpBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Unplug className="h-3.5 w-3.5" />}
                      Disconnect
                    </button>
                  )}
                  {(!status.connected || status.status === "reconnect_needed") && (
                    <button
                      type="button"
                      disabled={mcpBusy || googleLoading || !googleStatus.configured}
                      onClick={() => connectGoogleService(id)}
                      className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {status.status === "reconnect_needed" ? "Reconnect with Google" : "Connect with Google"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="mb-5 rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">Gmail direct fallback</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Google OAuth is preferred, followed by Pipedream. This legacy direct method uses a Gmail app password with SMTP for sending; reading is not available through SMTP.
            </p>
          </div>
          {gmailStatus.directConnected && (
            <span className="inline-flex items-center gap-1 text-xs text-primary"><Check className="h-3.5 w-3.5" /> {gmailStatus.email}</span>
          )}
        </div>
        {gmailStatus.directConnected ? (
          <button type="button" disabled={mcpBusy} onClick={disconnectDirectGmail} className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground hover:bg-accent">
            <Unplug className="h-3.5 w-3.5" /> Disconnect direct Gmail
          </button>
        ) : (
          <form onSubmit={connectDirectGmail} className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-medium">
              Gmail address
              <input type="email" required value={gmailEmail} onChange={(event) => setGmailEmail(event.target.value)} placeholder="you@gmail.com" className="mt-1.5 h-10 w-full rounded-xl border border-border bg-background px-3 text-sm" />
            </label>
            <label className="text-xs font-medium">
              Gmail app password
              <input type="password" required autoComplete="new-password" value={gmailAppPassword} onChange={(event) => setGmailAppPassword(event.target.value)} placeholder="16-character app password" className="mt-1.5 h-10 w-full rounded-xl border border-border bg-background px-3 text-sm" />
            </label>
            <button type="submit" disabled={mcpBusy} className="sm:col-span-2 inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50">
              Connect Gmail direct
            </button>
          </form>
        )}
      </section>

      <div className="rounded-2xl border border-border/70 px-4 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[13.5px] font-medium text-foreground">Active connections</p>
          <span className="rounded-full border border-border/80 px-2.5 py-0.5 text-[11.5px] text-muted-foreground">
            {activeConnections ? `${activeConnections}` : "None"}
          </span>
        </div>
        <p className="mt-1.5 max-w-lg text-[12.5px] leading-relaxed text-muted-foreground">
          {activeConnections
            ? `${linkedin.connected ? "LinkedIn posts are only published after you review and approve them. " : ""}${connectedGoogleServices ? `${connectedGoogleServices} Google service${connectedGoogleServices === 1 ? " is" : "s are"} connected. ` : ""}${gmailStatus.directConnected ? "Direct Gmail is connected. " : ""}${connectedMcpServers.length ? `${connectedMcpServers.length} MCP server${connectedMcpServers.length === 1 ? " is" : "s are"} connected and available to Biz.` : ""}`
            : "No services are connected to your account yet. Nothing is linked or sharing data until you connect a service."}
        </p>
      </div>

      <div className="mt-8">
        <h2 className="text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground/80">
          Other services available through MCP
        </h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Connect your own compatible MCP server for these services. Google OAuth connections are managed separately above.
        </p>
        <div className="mt-3 divide-y divide-border/60">
          {SERVICES.filter(({ name }) => name !== "Gmail" && name !== "Google Calendar").map(({ name, icon: Icon, description }) => {
            const isCalendar = name === "Google Calendar";
            const matchingTool = SERVICE_TOOL_PATTERNS[name];
            const pipedreamServer = connectedMcpServers.find((item) => item.name.trim().toLowerCase() === "pipedream");
            const server = mcpServers.find((item) => item.status === "connected" && (
              item.name.trim().toLowerCase() === name.toLowerCase() ||
              (matchingTool && item.toolNames?.some((toolName) => matchingTool.test(toolName)))
            ));
            const matchingTools = server?.toolNames?.filter((toolName) => matchingTool?.test(toolName)) || [];
            const directGmailConnected = name === "Gmail" && gmailStatus.directConnected;
            return (
              <div key={name} className="flex items-start gap-3.5 py-4">
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border/70 text-muted-foreground">
                  <Icon className="h-4 w-4" strokeWidth={1.7} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                    <p className="text-[13.5px] font-medium text-foreground">{name}</p>
                    <span className="rounded-full border border-border/70 px-2 py-0.5 text-[10.5px] uppercase tracking-[0.1em] text-muted-foreground/80">
                      {directGmailConnected
                        ? "Connected · direct Gmail app password"
                        : server
                        ? server.name.trim().toLowerCase() === "pipedream"
                          ? `Pipedream connected · ${matchingTools.length} tools enabled`
                          : "Connected via MCP"
                        : pipedreamServer
                          ? "Pipedream connected · no matching tool enabled"
                          : "Not connected"}
                    </span>
                  </div>
                  <p className="mt-1 max-w-md text-[12.5px] leading-relaxed text-muted-foreground">
                    {description}
                  </p>
                </div>
                {server && !isCalendar ? (
                  <button
                    type="button"
                    disabled={mcpBusy}
                    onClick={() => disconnectMcpServer(server)}
                    className="shrink-0 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent disabled:opacity-50"
                  >
                    Disconnect
                  </button>
                ) : isCalendar && pipedreamServer ? (
                  <button
                    type="button"
                    disabled={mcpBusy || toolsLoading}
                    onClick={() => viewMcpTools(pipedreamServer)}
                    className="shrink-0 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent disabled:opacity-50"
                  >
                    {toolsLoading && visibleTools?.serverId === pipedreamServer.id ? "Loading…" : "View Pipedream tools"}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setMcpName(isCalendar ? "Pipedream" : name);
                      setMcpUrl("");
                      document.getElementById("mcp-connect-form")?.scrollIntoView({ behavior: "smooth", block: "center" });
                    }}
                    className="shrink-0 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent"
                  >
                    Connect
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </PageContainer>
  );
}