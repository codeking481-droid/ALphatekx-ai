// Foreground rule (owner, 2026-12-15): while Biz is open and focused,
// the result is already inline in chat — no popup/toast on top of it.
// Popups are for when the user is outside the site (tab hidden or
// unfocused); web-push service-worker notifications follow the same
// rule and dedupe by job id.
export function shouldShowForegroundToast(browser = globalThis) {
  const doc = browser.document
  if (!doc) return false
  if (doc.visibilityState && doc.visibilityState !== "visible") return true
  if (typeof doc.hasFocus === "function" && !doc.hasFocus()) return true
  return false
}

export function getBizNotificationPermission(browser = globalThis) {
  if (typeof browser.Notification !== "function") return "unsupported";
  return browser.Notification.permission;
}

export async function requestBizNotificationPermission(browser = globalThis) {
  if (typeof browser.Notification !== "function") return "unsupported";
  return browser.Notification.requestPermission();
}

export async function enableBizPush(api, browser = globalThis) {
  if (typeof browser.Notification !== "function") return { state: "unsupported" };

  const permissionRequest = requestBizNotificationPermission(browser);
  const configurationRequest = api.push.status();
  const [permission, configuration] = await Promise.all([permissionRequest, configurationRequest]);
  if (permission !== "granted") return { state: permission };
  if (!configuration.configured || !configuration.public_key) return { state: "unconfigured" };

  const serviceWorker = browser.navigator?.serviceWorker;
  if (!serviceWorker || typeof serviceWorker.register !== "function") {
    return { state: "unsupported" };
  }

  const registration = await serviceWorker.register("/service-worker.js");
  const readyRegistration = await serviceWorker.ready;
  const pushManager = (readyRegistration || registration).pushManager;
  if (!pushManager) return { state: "unsupported" };

  const applicationServerKey = decodeApplicationServerKey(configuration.public_key, browser);
  let subscription = await pushManager.getSubscription();
  if (subscription && !sameApplicationServerKey(subscription, applicationServerKey)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  if (!subscription) {
    subscription = await pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    });
  }
  await api.push.subscribe(subscription.toJSON());
  return { state: "subscribed" };
}

export async function disableBizPush(api, browser = globalThis) {
  const serviceWorker = browser.navigator?.serviceWorker;
  if (!serviceWorker) return { state: "unsupported" };
  const registration = await serviceWorker.getRegistration("/").catch(() => null);
  const subscription = await registration?.pushManager?.getSubscription();
  if (!subscription) return { state: "unsubscribed" };
  await api.push.unsubscribe(subscription.endpoint);
  await subscription.unsubscribe();
  return { state: "unsubscribed" };
}

export function notifyBizTask({ jobId, title, body }, browser = globalThis) {
  if (typeof browser.Notification !== "function" ||
    browser.Notification.permission !== "granted" ||
    browser.document?.visibilityState !== "hidden") {
    return false;
  }
  const notification = new browser.Notification(title, {
    body: String(body || "").slice(0, 180),
    icon: "/biz-icon-white-192.png",
    tag: `biz-job-${String(jobId || "update").slice(0, 80)}`,
  });
  notification.onclick = () => {
    browser.focus?.();
    notification.close();
  };
  return true;
}

function decodeApplicationServerKey(value, browser) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  const decode = browser.atob || globalThis.atob;
  if (typeof decode !== "function") throw new Error("This browser cannot decode the push server key.");
  const binary = decode(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function sameApplicationServerKey(subscription, expected) {
  const current = subscription.options?.applicationServerKey;
  if (!current) return false;
  const bytes = new Uint8Array(current);
  return bytes.length === expected.length && bytes.every((byte, index) => byte === expected[index]);
}
