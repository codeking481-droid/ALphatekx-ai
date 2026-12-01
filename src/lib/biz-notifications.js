export function getBizNotificationPermission(browser = globalThis) {
  if (typeof browser.Notification !== "function") return "unsupported";
  return browser.Notification.permission;
}

export async function requestBizNotificationPermission(browser = globalThis) {
  if (typeof browser.Notification !== "function") return "unsupported";
  return browser.Notification.requestPermission();
}

export function notifyBizTask({ title, body }, browser = globalThis) {
  if (typeof browser.Notification !== "function" ||
    browser.Notification.permission !== "granted" ||
    browser.document?.visibilityState !== "hidden") {
    return false;
  }
  const notification = new browser.Notification(title, {
    body: String(body || "").slice(0, 180),
    icon: "/icon-192.png",
    tag: "biz-task-complete",
  });
  notification.onclick = () => {
    browser.focus?.();
    notification.close();
  };
  return true;
}
