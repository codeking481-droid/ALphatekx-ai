import React, { useEffect, useState } from "react";
import { Bell, Check, LogOut, Loader2, Monitor, Moon, Sun, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import { api, GENERIC_SERVER_MESSAGES } from "@/api/client";

import PageContainer from "@/components/layout/PageContainer";
import Section from "@/components/settings/Section";
import {
  ACCENT_OPTIONS,
  APPEARANCE_VERSION,
  DEFAULT_ACCENT,
  DESIGN_OPTIONS,
  applyTheme,
  getAccent,
  getDesign,
  getTheme,
  setAccent,
  setDesign,
  setTheme,
} from "@/lib/theme";
import { getBizBuddyEnabled, setBizBuddyEnabled } from "@/lib/biz-buddy";
import { getAdsOptOut, setAdsOptOut } from "@/lib/ads-preference";
import { useAuth } from "@/lib/AuthContext";
import {
  disableBizPush,
  enableBizPush,
  getBizNotificationPermission,
} from "@/lib/biz-notifications";
import { cn } from "@/lib/utils";
import {
  getComputerPairingId,
  setComputerAgentId,
  setComputerAgentToken,
  setComputerPairingId,
  useComputerAgent,
} from "@/components/computer/ComputerAgentContext";

const THEMES = [
  { value: "dark", label: "Dark", icon: Moon },
  { value: "light", label: "Light", icon: Sun },
  { value: "system", label: "System", icon: Monitor },
];

const AI_PROVIDER_ORDER = [
  { id: "gemini", label: "Primary brain" },
  { id: "requesty", label: "Gemma free" },
  { id: "openrouter_gemma", label: "Gemma free (backup)" },
  { id: "groq", label: "Speed" },
  { id: "openrouter", label: "Heavy" },
  { id: "workers_ai", label: "Fallback" },
  { id: "worker1", label: "Worker fallback" },
];

export default function Settings() {
  const [user, setUser] = useState(null);
  const [fullName, setFullName] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [settingsError, setSettingsError] = useState("");
  const [theme, setThemeChoice] = useState(getTheme());
  const [accent, setAccentChoice] = useState(getAccent());
  const [design, setDesignChoice] = useState(getDesign());
  const [languageStyle, setLanguageStyle] = useState("professional");
  const [accentSavePending, setAccentSavePending] = useState(false);
  const [bizBuddyEnabled, setBizBuddyEnabledState] = useState(getBizBuddyEnabled);
  const [bizBuddyPreferenceError, setBizBuddyPreferenceError] = useState("");
  const [notificationPermission, setNotificationPermission] = useState(getBizNotificationPermission);
  const [pushStatus, setPushStatus] = useState({ loading: true, configured: false, subscribed: false });
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMessage, setPushMessage] = useState("");
  const [pushError, setPushError] = useState("");
  const [keyProviders, setKeyProviders] = useState([]);
  const [savedKeys, setSavedKeys] = useState([]);
  const [keyInputs, setKeyInputs] = useState(/** @type {Record<string, string>} */ ({}));
  const [keyBusy, setKeyBusy] = useState("");
  const [keyError, setKeyError] = useState("");
  const [keyNotice, setKeyNotice] = useState("");
  const [plan, setPlan] = useState({ plan: "free", hasOwnKey: false });
  const { accountStatus, checkUserAuth } = useAuth();
  const [adsOptOut, setAdsOptOutState] = useState(getAdsOptOut);
  const [adsBusy, setAdsBusy] = useState(false);
  const [adsError, setAdsError] = useState("");
  const [aiProviders, setAiProviders] = useState([]);
  const [providerStatus, setProviderStatus] = useState({});
  const [providerTestBusy, setProviderTestBusy] = useState("");
  const [computerToken, setComputerToken] = useState("");
  const [computerNotice, setComputerNotice] = useState("");
  const [pairingId, setPairingId] = useState(getComputerPairingId);
  const [pairingCode, setPairingCode] = useState(null);
  const [pairingStatus, setPairingStatus] = useState(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState("");
  const [tavilySettings, setTavilySettings] = useState({ configured: false, keySuffix: null });
  const [tavilyKey, setTavilyKey] = useState("");
  const [tavilyStatus, setTavilyStatus] = useState(null);
  const [tavilyBusy, setTavilyBusy] = useState(false);
  const [tavilyError, setTavilyError] = useState("");
  const [tavilyNotice, setTavilyNotice] = useState("");
  const [coderStatus, setCoderStatus] = useState({
    github: { configured: false, account: null, key_suffix: null },
    cloudflare: { configured: false, account_id: null, key_suffix: null },
  });
  const [coderTokens, setCoderTokens] = useState(/** @type {Record<string, string>} */ ({}));
  const [cloudflareAccountId, setCloudflareAccountId] = useState("");
  const [coderBusy, setCoderBusy] = useState("");
  const [coderError, setCoderError] = useState("");
  const [coderNotice, setCoderNotice] = useState("");
  const [plugins, setPlugins] = useState([]);
  const [pluginsLoading, setPluginsLoading] = useState(true);
  const [pluginBusy, setPluginBusy] = useState("");
  const [pluginError, setPluginError] = useState("");
  const [pluginNotice, setPluginNotice] = useState("");
  const [pluginComposerOpen, setPluginComposerOpen] = useState(false);
  const [pluginJsonInput, setPluginJsonInput] = useState("");
  const computerAgent = useComputerAgent();

  useEffect(() => {
    if (!pairingId) {
      setPairingStatus(null);
      return undefined;
    }
    let active = true;
    const refreshPairing = async () => {
      try {
        const status = await api.computer.pairingStatus(pairingId);
        if (!active) return;
        setPairingStatus(status);
        if (["paired", "expired", "revoked"].includes(status.status)) setPairingCode(null);
      } catch (requestError) {
        if (active) setPairingError(requestError.message || "Laptop pairing status couldn't be refreshed.");
      }
    };
    void refreshPairing();
    const timer = window.setInterval(refreshPairing, 2000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [pairingId]);

  useEffect(() => {
    if (!accountStatus) return;
    const optedOut = Boolean(accountStatus.adsOptOut) || getAdsOptOut();
    setAdsOptOutState(optedOut);
    if (optedOut) setAdsOptOut(true);
  }, [accountStatus]);

  const changeAdsOptOut = async (nextOptOut) => {
    setAdsBusy(true);
    setAdsError("");
    setAdsOptOutState(nextOptOut);
    setAdsOptOut(nextOptOut);
    try {
      await api.auth.setAdsOptOut(nextOptOut);
      await checkUserAuth();
    } catch {
      // Local choice already applies on this device; be honest that the
      // account copy did not save yet.
      setAdsError("Saved on this device, but your account copy couldn't be saved yet. It will still apply here.");
    } finally {
      setAdsBusy(false);
    }
  };

  useEffect(() => {
    api.auth
      .me()
      .then((me) => {
        setUser(me);
        setFullName(me?.full_name || "");
      })
      .catch(() => setError("Your account details couldn't be loaded."));
  }, []);

  useEffect(() => {
    api.settings.get()
      .then(({ preferences }) => {
        const cleanWhiteReset = preferences.appearance_version !== APPEARANCE_VERSION;
        const nextTheme = cleanWhiteReset ? "light"
          : THEMES.some((item) => item.value === preferences.theme) ? preferences.theme : getTheme();
        const nextAccent = cleanWhiteReset ? DEFAULT_ACCENT
          : ACCENT_OPTIONS.some((item) => item.value === preferences.accent) ||
            (typeof preferences.accent === "string" && /^#[0-9a-f]{6}$/i.test(preferences.accent))
            ? preferences.accent
            : getAccent();
        const nextDesign = DESIGN_OPTIONS.some((item) => item.value === preferences.design) ? preferences.design : getDesign();
        const nextLanguageStyle = ["professional", "pidgin"].includes(preferences.language_style)
          ? preferences.language_style
          : "professional";
        setThemeChoice(nextTheme);
        setAccentChoice(nextAccent);
        setDesignChoice(nextDesign);
        setLanguageStyle(nextLanguageStyle);
        setTheme(nextTheme);
        setAccent(nextAccent);
        setDesign(nextDesign);
        applyTheme(nextTheme, nextAccent, nextDesign);
        if (cleanWhiteReset) {
          void api.settings.update({
            theme: nextTheme, accent: nextAccent, appearance_version: APPEARANCE_VERSION,
          }).catch(() => {});
        }
      })
      .catch(() => setSettingsError("Your saved appearance settings couldn't be loaded."));
  }, []);

  useEffect(() => {
    let active = true;
    api.push.status()
      .then((status) => {
        if (active) setPushStatus({ loading: false, ...status });
      })
      .catch((requestError) => {
        if (!active) return;
        setPushStatus({ loading: false, configured: false, subscribed: false });
        setPushError(requestError.message || "Push notification status couldn't be loaded.");
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    Promise.all([api.settings.keys(), api.settings.plan()])
      .then(([keys, currentPlan]) => {
        setKeyProviders(keys.providers || []);
        setSavedKeys(keys.keys || []);
        setPlan(currentPlan);
      })
      .catch(() => setKeyError("Your key and plan settings couldn't be loaded."));
  }, []);

  useEffect(() => {
    api.providers.list()
      .then(({ providers }) => setAiProviders(
        (providers || []).filter((provider) => ["workers_ai", "groq", "openrouter", "gemini", "worker1"].includes(provider.id))
      ))
      .catch(() => setProviderStatus({ workers_ai: { status: "failed", error: "Provider status couldn't be loaded." } }));
  }, []);

  useEffect(() => {
    api.settings.tavily()
      .then(setTavilySettings)
      .catch((requestError) => setTavilyError(requestError.message || "Tavily settings couldn't be loaded."));
  }, []);

  useEffect(() => {
    api.settings.coder()
      .then((status) => setCoderStatus({ github: { configured: false, account: null, key_suffix: null, ...(status?.github || {}) }, cloudflare: { configured: false, account_id: null, key_suffix: null, ...(status?.cloudflare || {}) } }))
      .catch((requestError) => setCoderError(requestError.message || "Coder connection status couldn't be loaded."));
  }, []);

  useEffect(() => {
    let active = true;
    api.plugins.list()
      .then(({ items = [] }) => {
        if (active) setPlugins(items);
      })
      .catch((requestError) => {
        if (active) setPluginError(requestError.message || "Agent plugins couldn't be loaded.");
      })
      .finally(() => {
        if (active) setPluginsLoading(false);
      });
    return () => { active = false; };
  }, []);

  const togglePlugin = async (plugin) => {
    setPluginBusy(plugin.pluginId);
    setPluginError("");
    setPluginNotice("");
    try {
      const { plugin: updated } = await api.plugins.setEnabled(plugin.pluginId, !plugin.enabled);
      setPlugins((current) => current.map((item) => (item.pluginId === updated.pluginId ? updated : item)));
      setPluginNotice(`${updated.name} ${updated.enabled ? "enabled" : "disabled"} for Biz.`);
    } catch (requestError) {
      setPluginError(requestError.message || "Plugin status couldn't be updated.");
    } finally {
      setPluginBusy("");
    }
  };

  const installCustomPlugin = async (event) => {
    event.preventDefault();
    setPluginBusy("install");
    setPluginError("");
    setPluginNotice("");
    try {
      const parsed = JSON.parse(pluginJsonInput);
      const { plugin } = await api.plugins.install(parsed);
      setPlugins((current) => {
        const filtered = current.filter((item) => item.pluginId !== plugin.pluginId);
        return [...filtered, plugin];
      });
      setPluginJsonInput("");
      setPluginComposerOpen(false);
      setPluginNotice(`Plugin "${plugin.name}" installed and ready for Biz.`);
    } catch (requestError) {
      setPluginError(requestError instanceof SyntaxError
        ? "Enter valid JSON for the plugin manifest."
        : (requestError.message || "Plugin couldn't be installed."));
    } finally {
      setPluginBusy("");
    }
  };

  const deleteCustomPlugin = async (plugin) => {
    setPluginBusy(plugin.pluginId);
    setPluginError("");
    setPluginNotice("");
    try {
      await api.plugins.remove(plugin.pluginId);
      setPlugins((current) => current.filter((item) => item.pluginId !== plugin.pluginId));
      setPluginNotice(`Removed custom plugin "${plugin.name}".`);
    } catch (requestError) {
      setPluginError(requestError.message || "Plugin couldn't be removed.");
    } finally {
      setPluginBusy("");
    }
  };

  const testProvider = async (provider) => {
    setProviderTestBusy(provider.id);
    setProviderStatus((current) => ({ ...current, [provider.id]: { status: "testing" } }));
    try {
      const result = await api.providers.test(provider.id);
      setProviderStatus((current) => ({ ...current, [provider.id]: result }));
    } catch (requestError) {
      const errorMessage = GENERIC_SERVER_MESSAGES.has(requestError.message)
        ? `Provider test failed${requestError.status ? ` (HTTP ${requestError.status})` : ""}.`
        : requestError.message;
      setProviderStatus((current) => ({
        ...current,
        [provider.id]: {
          status: "failed",
          upstreamStatus: requestError.upstreamStatus,
          error: errorMessage,
        },
      }));
    } finally {
      setProviderTestBusy("");
    }
  };

  const pairToLaptop = async () => {
    setPairingBusy(true);
    setPairingError("");
    setPairingCode(null);
    try {
      const pairing = await api.computer.createPairing();
      setComputerAgentId(pairing.agent_id);
      setComputerPairingId(pairing.id);
      setComputerAgentToken("");
      setPairingId(pairing.id);
      setPairingStatus({ ...pairing, laptop_name: "Laptop" });
      setPairingCode({
        code: pairing.code,
        expires_at: pairing.expires_at,
      });
    } catch (requestError) {
      setPairingError(requestError.message || "A laptop pairing code couldn't be created.");
    } finally {
      setPairingBusy(false);
    }
  };

  const unpairComputer = async () => {
    setPairingBusy(true);
    setPairingError("");
    try {
      if (pairingId) await api.computer.unpair(pairingId);
      setComputerAgentToken("");
      setComputerAgentId("");
      setComputerPairingId("");
      setPairingId("");
      setPairingCode(null);
      setPairingStatus(null);
      setComputerNotice("Laptop unpaired.");
    } catch (requestError) {
      setPairingError(requestError.message || "The laptop couldn't be unpaired.");
    } finally {
      setPairingBusy(false);
    }
  };

  const refreshProviderAvailability = async (providerId) => {
    try {
      const { providers } = await api.providers.list();
      setAiProviders((providers || []).filter((provider) =>
        ["workers_ai", "groq", "openrouter", "gemini", "worker1"].includes(provider.id)
      ));
      setProviderStatus((current) => {
        const next = { ...current };
        delete next[providerId];
        return next;
      });
    } catch {
      setProviderStatus((current) => ({
        ...current,
        [providerId]: {
          status: "failed",
          error: "The key was saved, but provider availability couldn't be refreshed.",
        },
      }));
    }
  };

  const saveProfile = async () => {
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const updated = await api.auth.updateProfile(fullName.trim());
      setUser(updated);
      setSaved(true);
    } catch {
      setError("Your changes couldn't be saved. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const chooseTheme = async (next) => {
    setThemeChoice(next);
    setTheme(next);
    applyTheme(next);
    setSettingsError("");
    try {
      await api.settings.update({ theme: next, appearance_version: APPEARANCE_VERSION });
    } catch (requestError) {
      setSettingsError(requestError.message || "Your appearance preference couldn't be saved.");
    }
  };

  const chooseAccent = async (next) => {
    setAccentChoice(next);
    setAccent(next);
    applyTheme(theme, next, design);
    setAccentSavePending(false);
    setSettingsError("");
    try {
      await api.settings.update({ accent: next, appearance_version: APPEARANCE_VERSION });
    } catch (requestError) {
      setSettingsError(requestError.message || "Your accent color couldn't be saved.");
    }
  };

  const previewCustomAccent = (next) => {
    setAccentChoice(next);
    setAccent(next);
    applyTheme(theme, next, design);
    setAccentSavePending(true);
    setSettingsError("");
  };

  const saveCustomAccent = async () => {
    if (!/^#[0-9a-f]{6}$/i.test(accent)) return;
    setSettingsError("");
    try {
      await api.settings.update({ accent, appearance_version: APPEARANCE_VERSION });
      setAccentSavePending(false);
    } catch (requestError) {
      setSettingsError(requestError.message || "Your custom color couldn't be saved.");
    }
  };

  const chooseDesign = async (next) => {
    setDesignChoice(next);
    setDesign(next);
    applyTheme(theme, accent, next);
    setSettingsError("");
    try {
      await api.settings.update({ design: next, appearance_version: APPEARANCE_VERSION });
    } catch (requestError) {
      setSettingsError(requestError.message || "Your design preference couldn't be saved.");
    }
  };

  const chooseLanguageStyle = async (next) => {
    setLanguageStyle(next);
    setSettingsError("");
    try {
      await api.settings.update({ language_style: next });
    } catch (requestError) {
      setSettingsError(requestError.message || "Your language style couldn't be saved.");
    }
  };

  const changeBizBuddyEnabled = (enabled) => {
    setBizBuddyEnabledState(enabled);
    setBizBuddyPreferenceError(
      setBizBuddyEnabled(enabled)
        ? ""
        : "This browser couldn't save the Biz Buddy preference. It will apply until you leave this page.",
    );
  };

  const togglePushNotifications = async () => {
    setPushBusy(true);
    setPushError("");
    setPushMessage("");
    try {
      if (pushStatus.subscribed) {
        await disableBizPush(api, window);
        setPushStatus((current) => ({ ...current, subscribed: false }));
        setPushMessage("Push notifications are disabled on this device.");
      } else {
        const result = await enableBizPush(api, window);
        setNotificationPermission(getBizNotificationPermission());
        if (result.state === "subscribed") {
          setPushStatus((current) => ({ ...current, subscribed: true }));
          setPushMessage("This device will receive Biz task alerts, including when the app is closed.");
        } else if (result.state === "unconfigured") {
          setPushError("Push delivery isn't configured on the Biz server yet. Ask the administrator to configure Web Push.");
        } else if (result.state === "denied") {
          setPushError("Notifications are blocked by your browser. Allow them in this site's browser settings, then try again.");
        } else {
          setPushError("This browser doesn't support push notifications for Biz.");
        }
      }
    } catch (requestError) {
      setPushError(requestError.message || "Push notifications couldn't be updated.");
      setNotificationPermission(getBizNotificationPermission());
    } finally {
      setPushBusy(false);
    }
  };

  const saveKey = async (provider) => {
    const apiKey = keyInputs[provider] || "";
    if (!apiKey.trim() || keyBusy) return;
    setKeyBusy(provider);
    setKeyError("");
    setKeyNotice("");
    try {
      const saved = await api.settings.saveKey({ provider, apiKey });
      setSavedKeys((current) => [...current.filter((item) => item.provider !== provider), saved]);
      setKeyInputs((current) => ({ ...current, [provider]: "" }));
      setPlan((current) => ({ ...current, hasOwnKey: true }));
      setKeyNotice(saved?.test?.message || `${keyProviders.find((item) => item.id === provider)?.name || provider} key saved securely.`);
      await refreshProviderAvailability(provider);
    } catch (requestError) {
      setKeyError(requestError.message || "The API key couldn't be saved.");
    } finally {
      setKeyBusy("");
    }
  };

  const deleteKey = async (provider) => {
    setKeyBusy(provider);
    setKeyError("");
    setKeyNotice("");
    try {
      await api.settings.deleteKey(provider);
      const next = savedKeys.filter((item) => item.provider !== provider);
      setSavedKeys(next);
      setPlan((current) => ({ ...current, hasOwnKey: next.length > 0 }));
      setKeyNotice("The saved key was removed.");
      await refreshProviderAvailability(provider);
    } catch (requestError) {
      setKeyError(requestError.message || "The API key couldn't be removed.");
    } finally {
      setKeyBusy("");
    }
  };

  const saveTavily = async () => {
    if (!tavilyKey.trim() || tavilyBusy) return;
    setTavilyBusy(true);
    setTavilyError("");
    setTavilyNotice("");
    try {
      const saved = await api.settings.saveTavily(tavilyKey);
      setTavilySettings(saved);
      setTavilyKey("");
      setTavilyStatus(null);
      setTavilyNotice("Tavily API key saved securely. Test the connection before using web search.");
    } catch (requestError) {
      setTavilyError(requestError.message || "The Tavily API key couldn't be saved.");
    } finally {
      setTavilyBusy(false);
    }
  };

  const testTavily = async () => {
    if (tavilyBusy) return;
    setTavilyBusy(true);
    setTavilyError("");
    setTavilyNotice("");
    setTavilyStatus("testing");
    try {
      const result = await api.settings.testTavily();
      setTavilyStatus("connected");
      setTavilyNotice(`Tavily connection test passed · ${result.resultCount} result returned.`);
    } catch (requestError) {
      setTavilyStatus("failed");
      setTavilyError(requestError.message || "Tavily connection test failed.");
    } finally {
      setTavilyBusy(false);
    }
  };

  const deleteTavily = async () => {
    if (tavilyBusy) return;
    setTavilyBusy(true);
    setTavilyError("");
    setTavilyNotice("");
    try {
      await api.settings.deleteTavily();
      setTavilySettings({ configured: false, keySuffix: null });
      setTavilyStatus(null);
      setTavilyNotice("The Tavily API key was removed.");
    } catch (requestError) {
      setTavilyError(requestError.message || "The Tavily API key couldn't be removed.");
    } finally {
      setTavilyBusy(false);
    }
  };

  const saveCoderConnection = async (provider) => {
    const token = coderTokens[provider] || "";
    if (!token.trim() || coderBusy) return;
    setCoderBusy(provider);
    setCoderError("");
    setCoderNotice("");
    try {
      const saved = await api.settings.saveCoderCredential({
        provider,
        token,
        accountId: provider === "cloudflare" ? cloudflareAccountId.trim() : undefined,
      });
      setCoderStatus((current) => ({ ...current, [provider]: saved }));
      setCoderTokens((current) => ({ ...current, [provider]: "" }));
      setCoderNotice(`${provider === "github" ? "GitHub" : "Cloudflare"} token tested and encrypted on the server.`);
    } catch (requestError) {
      setCoderError(requestError.message || "Coder credentials couldn't be saved.");
    } finally {
      setCoderBusy("");
    }
  };

  const removeCoderConnection = async (provider) => {
    setCoderBusy(provider);
    setCoderError("");
    setCoderNotice("");
    try {
      await api.settings.removeCoderCredential(provider);
      setCoderStatus((current) => ({
        ...current,
        [provider]: provider === "github"
          ? { configured: false, account: null, key_suffix: null }
          : { configured: false, account_id: null, key_suffix: null },
      }));
      setCoderNotice(`${provider === "github" ? "GitHub" : "Cloudflare"} credential removed.`);
    } catch (requestError) {
      setCoderError(requestError.message || "Coder credentials couldn't be removed.");
    } finally {
      setCoderBusy("");
    }
  };

  return (
    <PageContainer
      title="Settings"
      description="Account, appearance and behaviour."
    >
      <Section title="Profile" description="The name shown on your account.">
        <div className="max-w-md space-y-4">
          <div>
            <label
              htmlFor="full-name"
              className="mb-1.5 block text-[12.5px] font-medium text-foreground/80"
            >
              Full name
            </label>
            <input
              id="full-name"
              value={fullName}
              onChange={(event) => {
                setFullName(event.target.value);
                setSaved(false);
              }}
              placeholder="Your name"
              className="h-10 w-full rounded-xl border border-border/80 bg-transparent px-3.5 text-[14px] text-foreground placeholder:text-muted-foreground/70 focus:border-border focus:outline-none focus:ring-2 focus:ring-ring/15"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-[12.5px] font-medium text-foreground/80">
              Email
            </label>
            <div className="flex h-10 items-center rounded-xl border border-border/60 bg-muted/40 px-3.5 text-[14px] text-muted-foreground">
              {user?.email || "—"}
            </div>
            <p className="mt-1.5 text-[12px] text-muted-foreground/80">
              Your email is used to sign in and can't be changed here.
            </p>
          </div>

          <div className="flex items-center gap-3 pt-1">
            <button
              type="button"
              onClick={saveProfile}
              disabled={saving || !fullName.trim() || fullName.trim() === (user?.full_name || "")}
              className="flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-[13px] font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />}
              Save changes
            </button>
            {saved && (
              <span className="flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
                <Check className="h-3.5 w-3.5" strokeWidth={2} />
                Saved
              </span>
            )}
          </div>

          {error && <p className="text-[12.5px] text-destructive">{error}</p>}
        </div>
      </Section>

      <Section title="Language style" description="How Biz speaks.">
        <div className="flex max-w-md gap-2">
          {[{ value: "professional", label: "Professional" }, { value: "pidgin", label: "Pidgin" }].map(({ value, label }) => (
            <button
              key={value}
              type="button"
              aria-pressed={languageStyle === value}
              onClick={() => chooseLanguageStyle(value)}
              className={cn(
                "rounded-xl border px-4 py-2.5 text-[13px] font-medium transition-colors",
                languageStyle === value
                  ? "border-primary/40 bg-primary/[0.07] text-foreground"
                  : "border-border/80 text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {settingsError && <p role="alert" className="mt-3 text-[12.5px] text-destructive">{settingsError}</p>}
      </Section>

      <Section title="Appearance" description="Theme and accent.">
        <div className="grid max-w-md grid-cols-3 gap-2">
          {THEMES.map(({ value, label, icon: Icon }) => {
            const active = theme === value;
            return (
              <button
                key={value}
                type="button"
                onClick={() => chooseTheme(value)}
                className={cn(
                  "flex flex-col items-start gap-2 rounded-xl border px-3.5 py-3 text-[13px] transition-colors",
                  active
                    ? "border-primary/40 bg-primary/[0.07] text-foreground"
                    : "border-border/80 text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
              >
                <Icon className="h-4 w-4" strokeWidth={1.7} />
                {label}
              </button>
            );
          })}
        </div>
        <div className="mt-6">
          <div className="mb-3">
            <h3 className="text-[13px] font-medium text-foreground">Accent color</h3>
            <p className="mt-1 text-xs text-muted-foreground">Clean custom white is the default; your selected color carries through the whole interface.</p>
          </div>
          <div className="grid max-w-xl grid-cols-2 gap-2 sm:grid-cols-4">
            {ACCENT_OPTIONS.map((option) => {
              const active = accent === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => chooseAccent(option.value)}
                  className={cn(
                    "flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left text-xs transition-colors",
                    active ? "border-primary/45 bg-primary/[0.07] text-foreground" : "border-border/80 text-muted-foreground hover:bg-accent hover:text-foreground"
                  )}
                >
                  <span className="h-4 w-4 shrink-0 rounded-full ring-2 ring-background" style={{ backgroundColor: `hsl(${option.light})` }} />
                  {option.label}
                </button>
              );
            })}
            <label className={cn(
              "flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground",
              /^#[0-9a-f]{6}$/i.test(accent) ? "border-primary/45 bg-primary/[0.07] text-foreground" : "border-border/80"
            )}>
              <input
                type="color"
                aria-label="Choose a custom accent color"
                value={/^#[0-9a-f]{6}$/i.test(accent) ? accent : DEFAULT_ACCENT}
                onChange={(event) => previewCustomAccent(event.target.value)}
                className="h-5 w-5 cursor-pointer rounded-full border-0 bg-transparent p-0"
              />
              Custom white
            </label>
          </div>
          {accentSavePending && (
            <button type="button" onClick={saveCustomAccent} className="mt-3 rounded-lg border border-primary/30 px-3 py-2 text-xs font-medium text-primary hover:bg-primary/[0.06]">
              Save custom color
            </button>
          )}
        </div>
        <div className="mt-6">
          <h3 className="mb-3 text-[13px] font-medium text-foreground">Interface style</h3>
          <div className="grid max-w-2xl grid-cols-1 gap-2 sm:grid-cols-2">
            {DESIGN_OPTIONS.map((option) => {
              const active = design === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => chooseDesign(option.value)}
                  className={cn(
                    "flex items-center justify-between gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors",
                    active ? "border-primary/45 bg-primary/[0.07]" : "border-border/80 hover:bg-accent"
                  )}
                >
                  <span>
                    <span className="block text-[13px] font-medium text-foreground">{option.label}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{option.description}</span>
                  </span>
                  <span className="h-8 w-12 shrink-0 border-2 border-primary/45 bg-primary/[0.08]" style={{ borderRadius: option.value === "soft" ? "1rem" : option.value === "sharp" ? "0.35rem" : "0.7rem" }} />
                </button>
              );
            })}
          </div>
        </div>
      </Section>

      <Section title="Biz Buddy" description="Animated companion in chat.">
        <div className="flex max-w-md items-center justify-between gap-4 rounded-xl border border-border/70 px-4 py-3">
          <div className="min-w-0">
            <p className="text-[13.5px] font-medium text-foreground">
              {bizBuddyEnabled ? "On" : "Off"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Show the buddy while you chat and while Biz works.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={bizBuddyEnabled}
            aria-label="Biz Buddy"
            onClick={() => changeBizBuddyEnabled(!bizBuddyEnabled)}
            className={`relative h-6 w-11 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ${bizBuddyEnabled ? "bg-primary" : "bg-muted"}`}
          >
            <span
              className={`absolute top-1 h-4 w-4 rounded-full bg-background shadow transition-transform ${bizBuddyEnabled ? "translate-x-6" : "translate-x-1"}`}
            />
          </button>
        </div>
        {bizBuddyPreferenceError && (
          <p role="alert" className="mt-2 text-[12.5px] text-destructive">{bizBuddyPreferenceError}</p>
        )}
      </Section>

      <Section title="Task notifications" description="Alerts when work finishes.">
        <div className="flex max-w-xl flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <Bell className="h-4 w-4 shrink-0 text-muted-foreground" />
            <div>
              <p className="text-[13.5px] font-medium text-foreground">
                {pushStatus.loading ? "Checking push notification support…" :
                  pushStatus.subscribed ? "Push alerts enabled on this device" :
                  !pushStatus.configured ? "Push delivery isn't configured on the server" :
                  notificationPermission === "granted" ? "Notifications allowed; push alerts are off" :
                  notificationPermission === "denied" ? "Notifications are blocked by your browser" :
                    notificationPermission === "unsupported" ? "Push notifications aren't supported in this browser" :
                      "Push notifications are off"}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {!pushStatus.configured
                  ? "The server administrator must configure Web Push before this device can subscribe."
                  : "Allow notifications when prompted. On iPhone or iPad, add Biz to the Home Screen first. In-app alerts remain available too."}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={pushBusy || pushStatus.loading || !pushStatus.configured ||
              (!pushStatus.subscribed && ["denied", "unsupported"].includes(notificationPermission))}
            onClick={togglePushNotifications}
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-xs font-medium text-foreground disabled:cursor-not-allowed disabled:opacity-50"
          >
            {pushBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Bell className="h-3.5 w-3.5" />}
            {pushBusy ? "Saving…" : pushStatus.subscribed ? "Disable" : "Enable"}
          </button>
        </div>
        {pushMessage && <p role="status" className="mt-2 text-xs text-primary">{pushMessage}</p>}
        {pushError && <p role="alert" className="mt-2 text-xs text-destructive">{pushError}</p>}
      </Section>

      <Section title="Web search" description="Real web search. Key stays encrypted.">
        <div className="max-w-xl space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>Tavily API Key</span>
            <span className={
              tavilyStatus === "connected" ? "text-primary" :
                tavilyStatus === "failed" ? "text-destructive" :
                  "text-muted-foreground"
            }>
              {tavilyStatus === "testing" ? "Testing…" :
                tavilyStatus === "connected" ? "Connected · test passed" :
                  tavilyStatus === "failed" ? "Test failed" :
                    tavilySettings.configured ? `Configured · key ending in ${tavilySettings.keySuffix}` : "Not configured"}
            </span>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="password"
              autoComplete="new-password"
              value={tavilyKey}
              onChange={(event) => setTavilyKey(event.target.value)}
              placeholder="Paste your Tavily API key"
              aria-label="Tavily API Key"
              className="h-10 min-w-0 flex-1 rounded-xl border border-border/80 bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring/20"
            />
            <button
              type="button"
              disabled={!tavilyKey.trim() || tavilyBusy}
              onClick={saveTavily}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-xs font-medium text-primary-foreground disabled:opacity-50"
            >
              {tavilyBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save key
            </button>
            <button
              type="button"
              disabled={!tavilySettings.configured || tavilyBusy}
              onClick={testTavily}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-border px-4 text-xs font-medium text-muted-foreground disabled:opacity-50"
            >
              Test
            </button>
            {tavilySettings.configured && (
              <button
                type="button"
                disabled={tavilyBusy}
                onClick={deleteTavily}
                aria-label="Remove Tavily API key"
                className="inline-flex h-10 items-center justify-center rounded-xl border border-border px-3 text-muted-foreground disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>
          {tavilyError && <p role="alert" className="text-xs text-destructive">{tavilyError}</p>}
          {tavilyNotice && <p role="status" className="text-xs text-muted-foreground">{tavilyNotice}</p>}
        </div>
      </Section>

      <Section title="AI provider" description="Your model lane and fallback.">
        <div className="max-w-xl space-y-3">
          {AI_PROVIDER_ORDER.map(({ id, label }) => {
            const provider = aiProviders.find((item) => item.id === id);
            if (!provider) return null;
            const status = providerStatus[provider.id];
            const busy = providerTestBusy === provider.id;
            const configured = provider.configured ?? provider.available;
            const initialStatus = status
              ? status.status
              : !configured
                ? "not_configured"
                : provider.available
                  ? "not_tested"
                  : "failed";
            const saved = savedKeys.find((item) => item.provider === provider.id);
            const keySuffix = saved?.keySuffix;
            return (
              <div key={provider.id} className="rounded-xl border border-border/70 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="flex items-center gap-2 text-[13px] font-medium">
                      {label}: {provider.name}
                      {provider.id !== "worker1" && (
                        <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[9px] font-semibold tracking-wide text-primary">
                          FREE
                        </span>
                      )}
                    </p>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {provider.model || (provider.id === "worker1"
                        ? configured ? "Configured Worker endpoint" : "Worker URL not configured"
                        : "Model not configured")}
                      {provider.secretSource ? ` · ${provider.secretSource}` : ""}
                      {provider.keysCount > 0
                        ? ` · ${provider.keysCount} server key${provider.keysCount === 1 ? "" : "s"}`
                        : ""}
                      {keySuffix ? ` · key ending in ${keySuffix}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {initialStatus === "connected" && (
                      <span className="text-[11.5px] font-medium text-primary">
                        Connected{status.latencyMs ? ` · ${status.latencyMs} ms` : ""}
                      </span>
                    )}
                    {initialStatus === "failed" && (
                      <span className="max-w-[220px] text-right text-[11.5px] text-destructive">
                        Temporarily unavailable
                        {(status?.upstreamStatus || provider.lastError?.upstreamStatus)
                          ? ` · HTTP ${status?.upstreamStatus || provider.lastError.upstreamStatus}`
                          : ""}
                      </span>
                    )}
                    {initialStatus === "not_configured" && (
                      <span className="text-[11.5px] text-destructive">
                        Not configured{provider.id === "groq" ? " · add key" : ""}
                      </span>
                    )}
                    {initialStatus === "not_tested" && (
                      <span className="text-[11.5px] text-muted-foreground">Configured · not tested</span>
                    )}
                    {initialStatus === "testing" && (
                      <span className="text-[11.5px] text-muted-foreground">Testing…</span>
                    )}
                    <button
                      type="button"
                      disabled={Boolean(providerTestBusy)}
                      onClick={() => testProvider(provider)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-2.5 text-xs text-muted-foreground hover:bg-accent disabled:opacity-50"
                    >
                      {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      Test
                    </button>
                  </div>
                </div>
                {status?.status === "failed" && status.error && (
                  <p className="mt-2 text-[11.5px] text-destructive">{status.error}</p>
                )}
                {provider.lastError && (
                  <p className="mt-2 text-[11px] text-muted-foreground">
                    Last key error · {provider.lastError.key}: {provider.lastError.code}
                    {provider.lastError.upstreamStatus ? ` (HTTP ${provider.lastError.upstreamStatus})` : ""}
                  </p>
                )}
              </div>
            );
          })}
          <div className="rounded-xl border border-border/70 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-[13px] font-medium">Local fallback</p>
                <p className="mt-1 text-[11px] text-muted-foreground">Local text responses · Always Ready</p>
              </div>
              <span className="text-[11.5px] font-medium text-primary">Always Ready</span>
            </div>
          </div>
          {(() => {
            const saved = savedKeys.find((item) => item.provider === "groq");
            const serverGroq = aiProviders.find((provider) => provider.id === "groq");
            return (
              <div className="rounded-xl border border-border/70 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-[13px] font-medium">Groq API key</p>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {saved
                        ? `Saved key ending in ${saved.keySuffix}`
                        : serverGroq?.configured
                          ? `${serverGroq.keysCount} server key${serverGroq.keysCount === 1 ? "" : "s"} configured`
                          : "Optional · free key"}
                    </p>
                  </div>
                  {saved && (
                    <button
                      type="button"
                      disabled={Boolean(keyBusy)}
                      onClick={() => deleteKey("groq")}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-accent disabled:opacity-50"
                    >
                      {keyBusy === "groq" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                      Remove
                    </button>
                  )}
                </div>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={keyInputs.groq || ""}
                    onChange={(event) => setKeyInputs((current) => ({ ...current, groq: event.target.value }))}
                    placeholder="Paste your Groq API key"
                    aria-label="Groq API key"
                    className="h-10 min-w-0 flex-1 rounded-xl border border-border/80 bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring/20"
                  />
                  <button
                    type="button"
                    disabled={!keyInputs.groq?.trim() || Boolean(keyBusy)}
                    onClick={() => saveKey("groq")}
                    className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-xs font-medium text-primary-foreground disabled:opacity-50"
                  >
                    {keyBusy === "groq" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    Save key
                  </button>
                </div>
                <a
                  href="https://console.groq.com/keys"
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 inline-block text-[11.5px] font-medium text-primary hover:underline"
                >
                  Get free key at console.groq.com
                </a>
              </div>
            );
          })()}
          {keyError && <p role="alert" className="text-xs text-destructive">{keyError}</p>}
          {keyNotice && <p role="status" className="text-xs text-primary">{keyNotice}</p>}
          {!aiProviders.some((provider) => provider.id === "workers_ai") && (
            <p className="text-[12.5px] text-muted-foreground">Workers AI credentials are not configured on the server.</p>
          )}
        </div>
      </Section>

      <Section title="Coder connections" description="Encrypted tokens. Isolated builds.">
        <div className="max-w-xl space-y-3">
          <div className="rounded-xl border border-border/70 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-[13px] font-medium">GitHub</p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {coderStatus.github?.configured
                    ? `Connected as ${coderStatus.github?.account || "account"} · token ending in ${coderStatus.github?.key_suffix}`
                    : "Not connected"}
                </p>
              </div>
              {coderStatus.github?.configured && (
                <button
                  type="button"
                  disabled={Boolean(coderBusy)}
                  onClick={() => removeCoderConnection("github")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground disabled:opacity-50"
                >
                  {coderBusy === "github" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                  Remove
                </button>
              )}
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">
              Use a fine-grained token with Contents read/write for the target repository. To create a new repository, the token must also allow repository creation; a classic token needs the repo scope.
            </p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <input
                type="password"
                autoComplete="new-password"
                value={coderTokens.github || ""}
                onChange={(event) => setCoderTokens((current) => ({ ...current, github: event.target.value }))}
                placeholder="Paste GitHub token"
                aria-label="GitHub token"
                className="h-10 min-w-0 flex-1 rounded-xl border border-border/80 bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring/20"
              />
              <button
                type="button"
                disabled={!coderTokens.github?.trim() || Boolean(coderBusy)}
                onClick={() => saveCoderConnection("github")}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-xs font-medium text-primary-foreground disabled:opacity-50"
              >
                {coderBusy === "github" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Test and save
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-border/70 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-[13px] font-medium">Cloudflare Pages</p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {coderStatus.cloudflare?.configured
                    ? `Connected · account ${coderStatus.cloudflare?.account_id} · token ending in ${coderStatus.cloudflare?.key_suffix}`
                    : "Not connected"}
                </p>
              </div>
              {coderStatus.cloudflare?.configured && (
                <button
                  type="button"
                  disabled={Boolean(coderBusy)}
                  onClick={() => removeCoderConnection("cloudflare")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground disabled:opacity-50"
                >
                  {coderBusy === "cloudflare" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                  Remove
                </button>
              )}
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">Create a scoped token with Account Read and Cloudflare Pages:Edit for the selected account.</p>
            <div className="mt-3 space-y-2 sm:flex sm:items-end sm:gap-2 sm:space-y-0">
              <label className="block min-w-0 flex-1 text-[11px] text-muted-foreground">
                Account ID
                <input
                  value={cloudflareAccountId}
                  onChange={(event) => setCloudflareAccountId(event.target.value)}
                  placeholder="32-character Account ID"
                  aria-label="Cloudflare Account ID"
                  className="mt-1 h-10 w-full rounded-xl border border-border/80 bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring/20"
                />
              </label>
              <input
                type="password"
                autoComplete="new-password"
                value={coderTokens.cloudflare || ""}
                onChange={(event) => setCoderTokens((current) => ({ ...current, cloudflare: event.target.value }))}
                placeholder="Cloudflare API token"
                aria-label="Cloudflare API token"
                className="h-10 min-w-0 flex-1 rounded-xl border border-border/80 bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring/20"
              />
              <button
                type="button"
                disabled={!coderTokens.cloudflare?.trim() || !cloudflareAccountId.trim() || Boolean(coderBusy)}
                onClick={() => saveCoderConnection("cloudflare")}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-xs font-medium text-primary-foreground disabled:opacity-50"
              >
                {coderBusy === "cloudflare" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Test and save
              </button>
            </div>
          </div>
          {coderError && <p role="alert" className="text-xs text-destructive">{coderError}</p>}
          {coderNotice && <p role="status" className="text-xs text-muted-foreground">{coderNotice}</p>}
        </div>
      </Section>

      <Section title="Local computer agent" description="Pair your laptop. Actions need approval.">
        <div className="max-w-xl space-y-3">
          {pairingStatus?.status === "paired" ? (
            <div className="rounded-xl border border-primary/25 bg-primary/[0.05] p-4">
              <p className="text-sm font-semibold text-primary">
                Paired ✅ Laptop: {pairingStatus.laptop_name || "Laptop"}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {computerAgent.status === "connected"
                  ? "Laptop connected - Biz can use your system."
                  : "Paired, but the laptop agent is currently disconnected. Start it again on your laptop to reconnect."}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Last seen: {pairingStatus.last_seen_at
                  ? new Date(pairingStatus.last_seen_at).toLocaleString()
                  : "Not connected yet"}
              </p>
              <button
                type="button"
                disabled={pairingBusy}
                onClick={unpairComputer}
                className="mt-3 inline-flex h-10 items-center justify-center rounded-xl border border-border px-4 text-xs font-medium text-muted-foreground disabled:opacity-50"
              >
                Unpair
              </button>
            </div>
          ) : (
            <>
              {pairingStatus?.status === "authorized" && !pairingCode && (
                <p role="status" className="text-sm text-muted-foreground">Waiting for your laptop to finish pairing…</p>
              )}
              {pairingCode ? (
                <div className="space-y-3 rounded-xl border border-primary/20 bg-primary/[0.04] p-4">
                  <p className="text-sm font-medium">Waiting for your laptop…</p>
                  <p className="text-3xl font-semibold tracking-[0.3em]">{pairingCode.code}</p>
                  <p className="break-all text-xs text-muted-foreground">
                    Open this link on your laptop: {window.location.origin}/pair/{pairingCode.code}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Code expires {new Date(pairingCode.expires_at).toLocaleTimeString()} (5 minutes).
                  </p>
                  <button
                    type="button"
                    onClick={() => navigator.clipboard.writeText(`${window.location.origin}/pair/${pairingCode.code}`)
                      .then(() => setComputerNotice("Pair link copied. Open it on your laptop."))
                      .catch(() => setPairingError("Could not copy the pair link. Open the link shown above on your laptop."))}
                    className="inline-flex h-9 items-center justify-center rounded-lg border border-border px-3 text-xs font-medium"
                  >
                    Copy pair link
                  </button>
                </div>
              ) : null}
              <button
                type="button"
                disabled={pairingBusy}
                onClick={pairToLaptop}
                className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-50"
              >
                {pairingBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                Pair to Laptop
              </button>
              <p className="text-xs text-muted-foreground">
                Pairing must be completed on your laptop with a screen, not on the Oracle server. After you allow the laptop, run the single command shown there.
              </p>
            </>
          )}
          {computerAgent.status !== "not_configured" && computerAgent.status !== "connected" && computerAgent.error && (
            <p role="status" className="text-xs text-destructive">{computerAgent.error}</p>
          )}
          {pairingError && <p role="alert" className="text-xs text-destructive">{pairingError}</p>}
          {computerNotice && <p role="status" className="text-xs text-primary">{computerNotice}</p>}
          <details className="rounded-lg border border-border/70 px-3 py-2">
            <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Advanced: manual token fallback</summary>
            <div className="mt-3 space-y-2">
              <input
                type="password"
                autoComplete="new-password"
                value={computerToken}
                onChange={(event) => setComputerToken(event.target.value)}
                placeholder="Paste legacy local agent token"
                aria-label="Legacy local computer agent pairing token"
                className="h-10 w-full rounded-xl border border-border/80 bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring/20"
              />
              <button
                type="button"
                disabled={computerToken.trim().length < 32}
                onClick={() => {
                  setComputerAgentToken(computerToken);
                  setComputerToken("");
                  setComputerNotice("Legacy token saved on this browser.");
                }}
                className="inline-flex h-9 items-center justify-center rounded-lg border border-border px-3 text-xs font-medium disabled:opacity-50"
              >
                Use legacy token
              </button>
            </div>
          </details>
        </div>
      </Section>

      <Section title="Your API keys" description="Encrypted and masked.">
        <div className="max-w-xl space-y-3">
          {keyProviders.filter((provider) => !["groq", "gemini"].includes(provider.id)).map((provider) => {
            const existing = savedKeys.find((item) => item.provider === provider.id);
            return (
              <div key={provider.id} className="rounded-xl border border-border/70 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-[13px] font-medium">{provider.name}</p>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {existing ? `Saved key ending in ${existing.keySuffix}` : "No personal key saved"}
                    </p>
                    {provider.description && (
                      <p className="mt-1 text-[11px] text-muted-foreground">{provider.description}</p>
                    )}
                  </div>
                  {existing && (
                    <button
                      type="button"
                      disabled={Boolean(keyBusy)}
                      onClick={() => deleteKey(provider.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-accent disabled:opacity-50"
                    >
                      {keyBusy === provider.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                      Remove
                    </button>
                  )}
                </div>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={keyInputs[provider.id] || ""}
                    onChange={(event) => setKeyInputs((current) => ({ ...current, [provider.id]: event.target.value }))}
                    placeholder={provider.id === "requesty" ? "Paste your Requesty Biz Gemma key" : `Paste your ${provider.name} API key`}
                    className="h-10 min-w-0 flex-1 rounded-xl border border-border/80 bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring/20"
                  />
                  <button
                    type="button"
                    disabled={!keyInputs[provider.id]?.trim() || Boolean(keyBusy)}
                    onClick={() => saveKey(provider.id)}
                    className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-xs font-medium text-primary-foreground disabled:opacity-50"
                  >
                    {keyBusy === provider.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                    Save key
                  </button>
                </div>
              </div>
            );
          })}
          {keyError && <p role="alert" className="text-xs text-destructive">{keyError}</p>}
          {keyNotice && <p role="status" className="text-xs text-primary">{keyNotice}</p>}
        </div>
      </Section>

      <Section
        title="Agent plugins"
        description="Turn capabilities on or off."
      >
        <div className="max-w-2xl space-y-3">
          {pluginsLoading ? (
            <div className="flex items-center gap-2 rounded-xl border border-border/70 px-4 py-3 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Loading plugins...
            </div>
          ) : (
            <div className="space-y-2.5">
              {plugins.map((plugin) => (
                <div
                  key={plugin.pluginId}
                  className="rounded-xl border border-border/70 bg-card/50 p-3.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-[13.5px] font-medium text-foreground">{plugin.name}</p>
                        <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                          {plugin.source === "builtin" ? "Built-in" : "Custom"} · v{plugin.version}
                        </span>
                      </div>
                      {plugin.description && (
                        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{plugin.description}</p>
                      )}
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {(plugin.manifest?.capabilities || []).map((cap) => (
                          <span key={cap} className="rounded-md border border-border/70 bg-background/70 px-2 py-0.5 text-[11px] text-foreground/80">
                            {cap}
                          </span>
                        ))}
                        {(plugin.manifest?.skills || []).map((skillName) => (
                          <span key={`skill-${skillName}`} className="rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 text-[11px] text-primary">
                            Skill: {skillName}
                          </span>
                        ))}
                        {(plugin.manifest?.mcpToolHints || []).slice(0, 4).map((hint) => (
                          <span key={`mcp-${hint}`} className="rounded-md border border-border/70 bg-muted/60 px-2 py-0.5 text-[11px] text-muted-foreground">
                            MCP: {hint}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={pluginBusy === plugin.pluginId}
                        onClick={() => togglePlugin(plugin)}
                        className={cn(
                          "inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors disabled:opacity-50",
                          plugin.enabled
                            ? "bg-primary text-primary-foreground"
                            : "border border-border bg-background text-muted-foreground hover:bg-accent"
                        )}
                      >
                        {pluginBusy === plugin.pluginId ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                        {plugin.enabled ? "Enabled" : "Disabled"}
                      </button>
                      {plugin.source === "custom" && (
                        <button
                          type="button"
                          disabled={pluginBusy === plugin.pluginId}
                          onClick={() => deleteCustomPlugin(plugin)}
                          aria-label={`Remove ${plugin.name}`}
                          className="inline-flex h-8 items-center rounded-lg border border-border px-2 text-xs text-muted-foreground hover:bg-accent disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-4 pt-1">
            <button
              type="button"
              onClick={() => setPluginComposerOpen((open) => !open)}
              className="rounded-lg border border-border/80 px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
            >
              {pluginComposerOpen ? "Close custom plugin form" : "Install custom plugin (JSON)"}
            </button>
            <Link to="/skills" className="text-xs font-medium text-primary hover:underline">
              Manage Skills
            </Link>
          </div>

          {pluginComposerOpen && (
            <form onSubmit={installCustomPlugin} className="space-y-2.5 rounded-xl border border-border/70 bg-card/60 p-3.5">
              <p className="text-xs text-muted-foreground">
                Paste a plugin JSON manifest with <code className="text-foreground">name</code>, <code className="text-foreground">description</code>, <code className="text-foreground">rules</code>, <code className="text-foreground">skills</code>, and <code className="text-foreground">mcpToolHints</code>.
              </p>
              <textarea
                rows={6}
                value={pluginJsonInput}
                onChange={(event) => setPluginJsonInput(event.target.value)}
                placeholder={'{\n  "name": "Product Launch Ops",\n  "description": "Coordinates research, docs, and launch updates.",\n  "rules": ["Verify every link before drafting updates."],\n  "skills": ["manage-linkedin"],\n  "mcpToolHints": ["notion", "slack"]\n}'}
                className="w-full rounded-xl border border-border/80 bg-background p-3 font-mono text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-ring/20"
              />
              <button
                type="submit"
                disabled={!pluginJsonInput.trim() || pluginBusy === "install"}
                className="inline-flex h-9 items-center gap-2 rounded-xl bg-primary px-4 text-xs font-medium text-primary-foreground disabled:opacity-50"
              >
                {pluginBusy === "install" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                Install plugin
              </button>
            </form>
          )}

          {pluginError && <p role="alert" className="text-xs text-destructive">{pluginError}</p>}
          {pluginNotice && <p role="status" className="text-xs text-primary">{pluginNotice}</p>}
        </div>
      </Section>

      <Section title="Biz is free" description="Supported by sponsors. No premium, no paid tier.">
        <div className="max-w-xl rounded-xl border border-border/70 bg-card/60 p-4">
          <p className="text-sm font-semibold">Free for everyone</p>
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
            Biz has no premium plan and nothing is locked behind payment. At most one clearly sponsored card below
            the latest answer helps support Biz — shown only if you confirmed you are 18 or older, never on
            sensitive topics, and ads never influence answers.
          </p>
          <div className="mt-4 flex items-center justify-between gap-4 border-t border-border/60 pt-4">
            <div>
              <p className="text-[13.5px] font-medium text-foreground">Sponsored cards {adsOptOut ? "off" : "on"}</p>
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                Turning ads off is free. Your choice is remembered on this device and your account.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={!adsOptOut}
              aria-label="Sponsored cards"
              disabled={adsBusy}
              onClick={() => changeAdsOptOut(!adsOptOut)}
              className={`relative h-6 w-11 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-50 ${!adsOptOut ? "bg-primary" : "bg-muted"}`}
            >
              <span className={`absolute top-1 h-4 w-4 rounded-full bg-background shadow transition-transform ${!adsOptOut ? "translate-x-6" : "translate-x-1"}`} />
            </button>
          </div>
          {adsError && <p role="alert" className="mt-2 text-xs text-destructive">{adsError}</p>}
          <p className="mt-3 text-[11px] text-muted-foreground">
            {plan.hasOwnKey ? "A personal API key is active for AI requests." : "No personal API key is active."}
          </p>
        </div>
      </Section>

      <Section title="More" description="Elsewhere in Biz.">
        <nav aria-label="More in Biz" className="max-w-xl divide-y divide-border/60">
          {[
            { to: "/connections", label: "Connections", hint: "Apps and MCP servers" },
            { to: "/memory", label: "Memory", hint: "What Biz remembers" },
            { to: "/advertise", label: "Advertise on Biz", hint: "Founding sponsor packages" },
            { to: "/about", label: "About & Contact", hint: "What Biz is" },
            { to: "/privacy", label: "Privacy", hint: "Your data and ads" },
            { to: "/terms", label: "Terms", hint: "Rules for using Biz" },
            { to: "/exam-pack", label: "Hard Exam pack", hint: "Release-gate proof" },
          ].map(({ to, label, hint }) => (
            <Link
              key={to}
              to={to}
              className="flex items-baseline justify-between gap-4 py-2.5 text-[13px] font-medium text-foreground hover:text-primary"
            >
              {label}
              <span className="text-xs font-normal text-muted-foreground">{hint}</span>
            </Link>
          ))}
        </nav>
      </Section>

      <Section title="Account" description="Signed in with Google. No Biz password.">
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border/70 px-4 py-3.5">
          <div className="min-w-0">
            <p className="truncate text-[13.5px] font-medium text-foreground">
              {user?.full_name || "Your account"}
            </p>
            <p className="truncate text-[12.5px] text-muted-foreground">{user?.email || ""}</p>
          </div>
          <button
            type="button"
            onClick={() => api.auth.signOut().then(() => window.location.assign("/login"))}
            className="flex items-center gap-2 rounded-xl border border-border/80 px-3.5 py-2 text-[13px] text-foreground/90 transition-colors hover:bg-accent"
          >
            <LogOut className="h-4 w-4" strokeWidth={1.8} />
            Sign out
          </button>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">Signs out on this device only.</p>
      </Section>
    </PageContainer>
  );
}
