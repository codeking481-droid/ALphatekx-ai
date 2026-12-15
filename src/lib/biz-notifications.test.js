import test from "node:test";
import assert from "node:assert/strict";
import {
  getBizNotificationPermission,
  notifyBizTask,
  requestBizNotificationPermission,
  enableBizPush,
  disableBizPush,
} from "./biz-notifications.js";

test("notification permission is requested explicitly and unsupported browsers are reported", async () => {
  let requests = 0;
  const browser = {
    Notification: Object.assign(function Notification() {}, {
      permission: "default",
      requestPermission: async () => {
        requests += 1;
        return "granted";
      },
    }),
  };
  assert.equal(getBizNotificationPermission(browser), "default");
  assert.equal(await requestBizNotificationPermission(browser), "granted");
  assert.equal(requests, 1);
  assert.equal(getBizNotificationPermission({}), "unsupported");
});

test("page notifications are only shown when permission is granted and Biz is backgrounded", () => {
  const notices = [];
  const browser = {
    document: { visibilityState: "hidden" },
    Notification: Object.assign(function Notification(title, options) {
      notices.push({ title, options });
      this.close = () => {};
    }, { permission: "granted" }),
  };

  assert.equal(notifyBizTask({ jobId: "job-1", title: "Biz finished", body: "Portfolio ready" }, browser), true);
  assert.equal(notices[0].title, "Biz finished");
  assert.equal(notices[0].options.body, "Portfolio ready");
  assert.equal(notices[0].options.tag, "biz-job-job-1");
  browser.document.visibilityState = "visible";
  assert.equal(notifyBizTask({ title: "Biz finished", body: "Done" }, browser), false);
  browser.document.visibilityState = "hidden";
  browser.Notification.permission = "denied";
  assert.equal(notifyBizTask({ title: "Biz failed", body: "Error" }, browser), false);
  assert.equal(notices.length, 1);
});

test("push setup subscribes this device with the server's VAPID key", async () => {
  const applicationServerKey = Uint8Array.from([1, 2, 3, 4]);
  const saved = [];
  let subscribedWith;
  const subscription = {
    endpoint: "https://fcm.googleapis.com/fcm/send/test",
    options: { applicationServerKey },
    toJSON: () => ({ endpoint: "https://fcm.googleapis.com/fcm/send/test", keys: { p256dh: "key", auth: "auth" } }),
  };
  const pushManager = {
    getSubscription: async () => null,
    subscribe: async (options) => {
      subscribedWith = options;
      return subscription;
    },
  };
  const registration = { pushManager };
  const browser = {
    Notification: Object.assign(function Notification() {}, {
      permission: "default",
      requestPermission: async () => {
        browser.Notification.permission = "granted";
        return "granted";
      },
    }),
    navigator: {
      serviceWorker: {
        register: async (path) => {
          assert.equal(path, "/service-worker.js");
          return registration;
        },
        ready: Promise.resolve(registration),
      },
    },
    atob: (value) => globalThis.atob(value),
  };
  const api = {
    push: {
      status: async () => ({ configured: true, public_key: "AQIDBA" }),
      subscribe: async (value) => saved.push(value),
    },
  };

  assert.deepEqual(await enableBizPush(api, browser), { state: "subscribed" });
  assert.equal(subscribedWith.userVisibleOnly, true);
  assert.deepEqual([...subscribedWith.applicationServerKey], [...applicationServerKey]);
  assert.deepEqual(saved, [subscription.toJSON()]);
});

test("disabling push removes the server subscription before unsubscribing this device", async () => {
  const events = [];
  const subscription = {
    endpoint: "https://fcm.googleapis.com/fcm/send/test",
    unsubscribe: async () => {
      events.push("browser");
      return true;
    },
  };
  const browser = {
    navigator: {
      serviceWorker: {
        getRegistration: async () => ({ pushManager: { getSubscription: async () => subscription } }),
      },
    },
  };
  const api = { push: { unsubscribe: async (endpoint) => events.push(`server:${endpoint}`) } };

  assert.deepEqual(await disableBizPush(api, browser), { state: "unsubscribed" });
  assert.deepEqual(events, ["server:https://fcm.googleapis.com/fcm/send/test", "browser"]);
});

test("foreground toast is suppressed while Biz is visible and focused", async () => {
  const { shouldShowForegroundToast } = await import("./biz-notifications.js")
  assert.equal(shouldShowForegroundToast({ document: { visibilityState: "visible", hasFocus: () => true } }), false)
  assert.equal(shouldShowForegroundToast({ document: { visibilityState: "hidden", hasFocus: () => false } }), true)
  assert.equal(shouldShowForegroundToast({ document: { visibilityState: "visible", hasFocus: () => false } }), true)
  assert.equal(shouldShowForegroundToast({}), false)
})
