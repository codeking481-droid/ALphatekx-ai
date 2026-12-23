import React, { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  CalendarDays,
  FileText,
  Github,
  HardDrive,
  Linkedin,
  Loader2,
  Mail,
  MessageSquare,
  Plus,
  RefreshCw,
  Unplug,
} from "lucide-react";
import PageContainer from "@/components/layout/PageContainer";
import { api } from "@/api/client";
import { useToast } from "@/components/ui/use-toast";

const GOOGLE_SERVICES = [
  { id: "gmail", name: "Gmail", icon: Mail, tools: /gmail|email/i },
  { id: "sheets", name: "Google Sheets", icon: FileText, tools: /google[\s_.-]*sheets?|spreadsheets?/i },
  { id: "calendar", name: "Google Calendar", icon: CalendarDays, tools: /calendar/i },
];

const SERVICE_TOOL_PATTERNS = {
  "Google Drive": /drive/i,
  "Google Sheets": /google[\s_.-]*sheets?|spreadsheets?/i,
  "Google Calendar": /calendar/i,
  Slack: /slack/i,
  Notion: /notion/i,
  GitHub: /github/i,
  Gmail: /gmail|google.*mail/i,
};

const CONNECTED_APPS = [
  { id: "gmail", name: "Gmail", icon: Mail, googleService: "gmail", mcpPattern: /gmail|email/i },
  { id: "linkedin", name: "LinkedIn", icon: Linkedin },
  { id: "drive", name: "Google Drive", icon: HardDrive, mcpPattern: /drive/i },
  { id: "sheets", name: "Google Sheets", icon: FileText, googleService: "sheets", mcpPattern: SERVICE_TOOL_PATTERNS["Google Sheets"] },
  { id: "calendar", name: "Google Calendar", icon: CalendarDays, googleService: "calendar", mcpPattern: /calendar/i },
  { id: "slack", name: "Slack", icon: MessageSquare, mcpPattern: /slack/i },
  { id: "notion", name: "Notion", icon: FileText, mcpPattern: /notion/i },
  { id: "github", name: "GitHub", icon: Github, mcpPattern: /github/i },
];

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
  const [visibleTools, setVisibleTools] = useState(null);
  const [toolsLoading, setToolsLoading] = useState(false);
  const [keyProviders, setKeyProviders] = useState([]);
  const [savedKeys, setSavedKeys] = useState([]);
  const [keyProvider, setKeyProvider] = useState("requesty");
  const [keyValue, setKeyValue] = useState("");
  const [keyBusy, setKeyBusy] = useState("");
  const [keyError, setKeyError] = useState("");
  const [keyNotice, setKeyNotice] = useState("");
  const [tavilySettings, setTavilySettings] = useState({ configured: false, keySuffix: null });
  const [tavilyStatus, setTavilyStatus] = useState(null);
  const [showAdvancedGmail, setShowAdvancedGmail] = useState(false);
  const [mcpComposerOpen, setMcpComposerOpen] = useState(false);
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
    let active = true;
    Promise.all([api.settings.keys(), api.settings.tavily()])
      .then(([keyData, tavily]) => {
        if (!active) return;
        const providers = keyData.providers || [];
        setKeyProviders(providers);
        setSavedKeys(keyData.keys || []);
        setKeyProvider((current) => providers.some((provider) => provider.id === current)
          ? current
          : providers[0]?.id || "requesty");
        setTavilySettings(tavily);
      })
      .catch((requestError) => {
        if (active) setKeyError(requestError.message || "API key settings couldn't be loaded.");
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
    } else if (errorResult === "not_configured") {
      toast({
        title: "Google connect is not set up yet.",
        description: "Biz needs its Google sign-in keys configured before Gmail can connect.",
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
        setMcpNotice(`${tool.displayName || tool.name} is ${updated.enabled ? "enabled" : "disabled"} for chat.`);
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
        setMcpComposerOpen(false);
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

  const saveConnectionKey = async (event) => {
    event.preventDefault();
    if (!keyValue.trim() || keyBusy) return;
    setKeyBusy(keyProvider);
    setKeyError("");
    setKeyNotice("");
    try {
      let saved;
      if (keyProvider === "tavily") {
        saved = await api.settings.saveTavily(keyValue);
        setTavilySettings(saved);
        setTavilyStatus(null);
      } else {
        saved = await api.settings.saveKey({ provider: keyProvider, apiKey: keyValue });
        setSavedKeys((current) => [...current.filter((item) => item.provider !== keyProvider), saved]);
      }
      setKeyValue("");
      const name = keyProvider === "tavily"
        ? "Tavily"
        : keyProviders.find((provider) => provider.id === keyProvider)?.name || keyProvider;
      setKeyNotice(saved?.test?.message || `${name} key saved securely.`);
    } catch (requestError) {
      setKeyError(requestError.message || "The API key couldn't be saved.");
    } finally {
      setKeyBusy("");
    }
  };

  const deleteConnectionKey = async (provider) => {
    setKeyBusy(provider);
    setKeyError("");
    setKeyNotice("");
    try {
      if (provider === "tavily") {
        await api.settings.deleteTavily();
        setTavilySettings({ configured: false, keySuffix: null });
        setTavilyStatus(null);
      } else {
        await api.settings.deleteKey(provider);
        setSavedKeys((current) => current.filter((item) => item.provider !== provider));
      }
      setKeyNotice("The saved key was removed.");
    } catch (requestError) {
      setKeyError(requestError.message || "The API key couldn't be removed.");
    } finally {
      setKeyBusy("");
    }
  };

  const testTavilyKey = async () => {
    if (keyBusy) return;
    setKeyBusy("tavily");
    setTavilyStatus("testing");
    setKeyError("");
    setKeyNotice("");
    try {
      const result = await api.settings.testTavily();
      setTavilyStatus("connected");
      setKeyNotice(`Tavily connection test passed · ${result.resultCount} result returned.`);
    } catch (requestError) {
      setTavilyStatus("failed");
      setKeyError(requestError.message || "Tavily connection test failed.");
    } finally {
      setKeyBusy("");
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

  return (
    <PageContainer
      title="Connections"
      description="Apps Biz can use, with your permission."
    >
      <section className="mb-5 rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5">
        <h2 className="text-sm font-semibold">Connected apps</h2>
        <p className="mt-1 text-xs text-muted-foreground">Connect an app. Biz asks before it acts.</p>
        <div className="mt-3 divide-y divide-border/60">
          {CONNECTED_APPS.map(({ id, name, icon: Icon, googleService, mcpPattern }) => {
            const google = googleService
              ? googleStatus.services?.[googleService] || { status: "not_connected", connected: false }
              : null;
            const mcpServer = mcpServers.find((server) => server.status === "connected" && (
              server.name.trim().toLowerCase() === name.toLowerCase() ||
              (mcpPattern && server.toolNames?.some((toolName) => mcpPattern.test(toolName)))
            ));
            const linkedinConnected = id === "linkedin" && linkedin.connected;
            const gmailDirect = id === "gmail" && gmailStatus.directConnected && !google?.connected && !mcpServer;
            const isConnected = linkedinConnected || google?.connected || gmailDirect || Boolean(mcpServer);
            const statusText = id === "linkedin"
              ? loading
                ? "Checking connection…"
                : linkedin.connected
                  ? `Connected as ${linkedin.name || "your account"}`
                  : linkedin.configured
                    ? "Not connected"
                    : "Not configured"
              : googleLoading && googleService
                ? "Checking connection…"
                : google?.connected
                  ? "Connected via Google"
                  : gmailDirect
                    ? "Connected via Gmail app password"
                    : mcpServer
                      ? `Connected via ${mcpServer.name}`
                      : google?.status === "reconnect_needed"
                        ? "Reconnect needed"
                        : "Not connected";
            let actionLabel = "Connect";
            let action = () => {
              setMcpName(name);
              setMcpUrl("");
              setMcpApiKey("");
              setMcpComposerOpen(true);
              window.setTimeout(() => {
                document.getElementById("mcp-connect-form")?.scrollIntoView({ behavior: "smooth", block: "center" });
              }, 0);
            };
            let disabled = mcpBusy;
            if (id === "linkedin") {
              actionLabel = linkedin.connected ? "Disconnect" : "Connect with LinkedIn";
              action = linkedin.connected ? disconnectLinkedIn : connectLinkedIn;
              disabled = busy || (!linkedin.connected && !linkedin.configured);
            } else if (gmailDirect) {
              actionLabel = "Show advanced";
              action = () => {
                setShowAdvancedGmail(true);
                document.getElementById("gmail-advanced")?.scrollIntoView({ behavior: "smooth", block: "center" });
              };
            } else if (google?.connected) {
              actionLabel = "Disconnect";
              action = () => disconnectGoogleService(googleService);
              disabled = mcpBusy || googleLoading;
            } else if (mcpServer) {
              actionLabel = "Manage MCP";
              action = () => document.getElementById("mcp-servers-list")?.scrollIntoView({ behavior: "smooth", block: "center" });
            } else if (googleService) {
              actionLabel = google?.status === "reconnect_needed" ? "Reconnect with Google" : "Connect with Google";
              action = () => connectGoogleService(googleService);
              disabled = mcpBusy || googleLoading || !googleStatus.configured;
            }
            return (
              <div key={id} className="flex flex-wrap items-center justify-between gap-3 py-3.5">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border/70 text-muted-foreground">
                    <Icon className="h-4 w-4" strokeWidth={1.7} />
                  </span>
                  <div className="min-w-0">
                    <p className="text-[13.5px] font-medium">{name}</p>
                    <p className={`mt-0.5 text-xs ${isConnected ? "text-primary" : "text-muted-foreground"}`}>{statusText}</p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={action}
                  className="shrink-0 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {id === "linkedin" && busy ? "Working…" : mcpBusy && actionLabel === "Disconnect" ? "Working…" : actionLabel}
                </button>
              </div>
            );
          })}
        </div>
        {error && <p role="alert" className="mt-3 text-xs text-destructive">{error}</p>}
        {notice && <p role="status" className="mt-3 text-xs text-primary">{notice}</p>}
        <details
          id="gmail-advanced"
          open={showAdvancedGmail}
          onToggle={(event) => setShowAdvancedGmail(event.currentTarget.open)}
          className="mt-4 rounded-xl border border-border/70 p-3"
        >
          <summary className="cursor-pointer text-xs font-medium">Show advanced Gmail options</summary>
          <div className="mt-3">
            <p className="text-xs text-muted-foreground">Fallback: app-password SMTP. Sends mail; cannot read it.</p>
            {gmailStatus.directConnected ? (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-primary">{gmailStatus.email} · Connected</span>
                <button type="button" disabled={mcpBusy} onClick={disconnectDirectGmail} className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground disabled:opacity-50">
                  Disconnect
                </button>
              </div>
            ) : (
              <form onSubmit={connectDirectGmail} className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="text-xs font-medium">
                  Gmail address
                  <input type="email" required value={gmailEmail} onChange={(event) => setGmailEmail(event.target.value)} placeholder="you@gmail.com" className="mt-1.5 h-10 w-full rounded-xl border border-border bg-background px-3 text-sm" />
                </label>
                <label className="text-xs font-medium">
                  Gmail app password
                  <input type="password" required autoComplete="new-password" value={gmailAppPassword} onChange={(event) => setGmailAppPassword(event.target.value)} placeholder="App password" className="mt-1.5 h-10 w-full rounded-xl border border-border bg-background px-3 text-sm" />
                </label>
                <button type="submit" disabled={mcpBusy} className="sm:col-span-2 inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50">
                  Connect Gmail direct
                </button>
              </form>
            )}
          </div>
        </details>
      </section>

      <section className="mb-5 rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5">
        <h2 className="text-sm font-semibold">API keys</h2>
        <p className="mt-1 text-xs text-muted-foreground">Encrypted. Only the last 4 characters show.</p>
        <form onSubmit={saveConnectionKey} className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)_auto]">
          <label className="text-xs font-medium text-foreground/80">
            Key name
            <select
              value={keyProvider}
              onChange={(event) => setKeyProvider(event.target.value)}
              className="mt-1.5 h-10 w-full rounded-xl border border-border/80 bg-background px-3 text-sm text-foreground"
            >
              {keyProviders.map((provider) => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
              <option value="tavily">Tavily</option>
            </select>
          </label>
          <label className="text-xs font-medium text-foreground/80">
            API key
            <input
              type="password"
              autoComplete="new-password"
              value={keyValue}
              onChange={(event) => setKeyValue(event.target.value)}
              placeholder={keyProvider === "requesty" ? "Paste your Requesty Biz Gemma key" : "Paste API key"}
              className="mt-1.5 h-10 w-full rounded-xl border border-border/80 bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/70"
            />
          </label>
          <button type="submit" disabled={!keyValue.trim() || Boolean(keyBusy)} className="inline-flex h-10 items-center justify-center gap-2 self-end rounded-xl bg-primary px-4 text-xs font-medium text-primary-foreground disabled:opacity-50">
            {keyBusy === keyProvider ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            Save Key
          </button>
        </form>
        <p className="mt-2 text-[11px] text-muted-foreground">
          Requesty: choose “Requesty (Gemma 4 free)”, paste your key, Save Key. Biz tests it, then uses it for your chats. Paste a new key to rotate.
        </p>
        <div className="mt-4 divide-y divide-border/60">
          {keyProviders.map((provider) => {
            const saved = savedKeys.find((item) => item.provider === provider.id);
            return (
              <div key={provider.id} className="flex items-center justify-between gap-3 py-3">
                <div>
                  <p className="text-[13px] font-medium">{provider.name}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{saved ? `Saved · ending in ${saved.keySuffix}` : "Not connected"}</p>
                </div>
                {saved && (
                  <button type="button" disabled={Boolean(keyBusy)} onClick={() => deleteConnectionKey(provider.id)} className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground disabled:opacity-50">
                    {keyBusy === provider.id ? "Removing…" : "Delete"}
                  </button>
                )}
              </div>
            );
          })}
          <div className="flex items-center justify-between gap-3 py-3">
            <div>
              <p className="text-[13px] font-medium">Tavily</p>
              <p className={`mt-0.5 text-xs ${tavilyStatus === "failed" ? "text-destructive" : tavilyStatus === "connected" ? "text-primary" : "text-muted-foreground"}`}>
                {tavilyStatus === "testing" ? "Testing…" : tavilyStatus === "failed" ? "Test failed" : tavilySettings.configured ? "**** · Saved" : "Not connected"}
              </p>
            </div>
            <div className="flex gap-2">
              {tavilySettings.configured && (
                <>
                  <button type="button" disabled={Boolean(keyBusy)} onClick={testTavilyKey} className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground disabled:opacity-50">
                    {keyBusy === "tavily" ? "Testing…" : "Test"}
                  </button>
                  <button type="button" disabled={Boolean(keyBusy)} onClick={() => deleteConnectionKey("tavily")} className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground disabled:opacity-50">
                    Delete
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
        {keyError && <p role="alert" className="mt-3 text-xs text-destructive">{keyError}</p>}
        {keyNotice && <p role="status" className="mt-3 text-xs text-primary">{keyNotice}</p>}
      </section>

      <section id="mcp-servers-list" className="mb-5 rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5">
        <h2 className="text-sm font-semibold">Developer · MCP servers</h2>
        <p className="mt-1 text-xs text-muted-foreground">Paste an MCP URL in chat and Biz connects + builds with it — or add it here. Try DeepWiki: https://mcp.deepwiki.com/mcp</p>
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
                  <p className="mt-1 break-all text-xs text-muted-foreground">
                    {server.transport === "stdio" ? "Local stdio" : server.url}
                  </p>
                  <p className={`mt-1 text-xs ${server.status === "failed" ? "text-destructive" : server.status === "connected" ? "text-primary" : "text-muted-foreground"}`}>
                    {server.status === "failed"
                      ? `Failed · ${server.lastError || "Connection test failed."}`
                      : server.status === "connected"
                        ? `Connected · ${server.toolsCount || 0} tools`
                        : "Not connected · test the server to verify its status"}
                  </p>
                  {server.hasApiKey && <p className="mt-1 text-[11px] text-muted-foreground">API key saved</p>}
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={mcpBusy || toolsLoading} onClick={() => visibleTools?.serverId === server.id ? setVisibleTools(null) : viewMcpTools(server)} className="rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-accent disabled:opacity-50">
                    {toolsLoading && visibleTools?.serverId === server.id ? "Loading…" : visibleTools?.serverId === server.id ? "Hide tools" : "View tools"}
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
                        <p className="text-xs font-medium">{tool.displayName || tool.name}</p>
                        <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
                          {tool.requiresApproval ? "Approval required" : "Read-only"}
                        </span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={tool.enabled}
                          aria-label={`${tool.enabled ? "Disable" : "Enable"} ${tool.displayName || tool.name}`}
                          disabled={mcpBusy}
                          onClick={() => setMcpToolEnabled(server, tool)}
                          className={`ml-auto relative h-5 w-9 rounded-full transition-colors disabled:opacity-50 ${tool.enabled ? "bg-primary" : "bg-muted"}`}
                        >
                          <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-transform ${tool.enabled ? "translate-x-[18px]" : "translate-x-0.5"}`} />
                        </button>
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{tool.description || "No description provided."}</p>
                    </div>
                  )) : <p className="py-3 text-xs text-muted-foreground">This server does not currently expose tools.</p>}
                </div>
              )}
            </div>
          ))}
        </div>
        <details
          open={mcpComposerOpen}
          onToggle={(event) => setMcpComposerOpen(event.currentTarget.open)}
          className="mt-4 rounded-xl border border-border/70 p-3"
        >
          <summary className="cursor-pointer text-xs font-medium">Add an MCP server</summary>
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
            Server URL (HTTPS)
            <input
              type="url"
              value={mcpUrl}
              onChange={(event) => setMcpUrl(event.target.value)}
              required
              maxLength={2048}
              placeholder="https://example.com/mcp"
              className="mt-1.5 h-10 w-full rounded-xl border border-border/80 bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring/20"
            />
          </label>
          <label className="text-xs font-medium text-foreground/80">
            API key <span className="font-normal text-muted-foreground">(optional)</span>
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
          <button
            type="submit"
            disabled={mcpBusy || mcpLoading}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50"
          >
            {mcpBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            Connect
          </button>
        </form>

        <details className="mt-4 rounded-xl border border-border/70 p-3">
          <summary className="cursor-pointer text-xs font-medium">Advanced options</summary>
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
          <label className="mt-3 block text-xs font-medium text-foreground/80">
            Additional headers
            <textarea
              value={mcpHeaders}
              onChange={(event) => setMcpHeaders(event.target.value)}
              rows={2}
              placeholder={'{"X-API-Key":"your-secret"}'}
              className="mt-1.5 w-full resize-y rounded-xl border border-border/80 bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring/20"
            />
          </label>
          <div className="mt-3">
            <label className="block text-xs font-medium text-foreground/80" htmlFor="mcp-config-import">
              Import MCP configuration
            </label>
            <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
              Local entries run on your paired laptop only.
            </p>
            <textarea
              id="mcp-config-import"
              value={mcpConfigText}
              onChange={(event) => setMcpConfigText(event.target.value)}
              rows={4}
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
          </div>
        </details>
        </details>
      </section>

    </PageContainer>
  );
}
