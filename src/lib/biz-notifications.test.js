import test from "node:test";
import assert from "node:assert/strict";
import {
  getBizNotificationPermission,
  notifyBizTask,
  requestBizNotificationPermission,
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

test("desktop alerts are only shown when permission is granted and Biz is backgrounded", () => {
  const notices = [];
  const browser = {
    document: { visibilityState: "hidden" },
    Notification: Object.assign(function Notification(title, options) {
      notices.push({ title, options });
      this.close = () => {};
    }, { permission: "granted" }),
  };

  assert.equal(notifyBizTask({ title: "Biz finished", body: "Portfolio ready" }, browser), true);
  assert.equal(notices[0].title, "Biz finished");
  assert.equal(notices[0].options.body, "Portfolio ready");
  browser.document.visibilityState = "visible";
  assert.equal(notifyBizTask({ title: "Biz finished", body: "Done" }, browser), false);
  browser.document.visibilityState = "hidden";
  browser.Notification.permission = "denied";
  assert.equal(notifyBizTask({ title: "Biz failed", body: "Error" }, browser), false);
  assert.equal(notices.length, 1);
});
