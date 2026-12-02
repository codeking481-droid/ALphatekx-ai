import test from "node:test";
import assert from "node:assert/strict";
import { applyTheme } from "./theme.js";

function withDocument(callback) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  const values = new Map();
  const classes = new Set();
  const root = {
    classList: {
      toggle(name, enabled) {
        if (enabled) classes.add(name);
        else classes.delete(name);
      },
    },
    dataset: {},
    style: {
      colorScheme: "",
      setProperty(name, value) {
        values.set(name, value);
      },
    },
  };
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { documentElement: root },
  });
  try {
    callback({ root, values, classes });
  } finally {
    if (previous) Object.defineProperty(globalThis, "document", previous);
    else delete globalThis.document;
  }
}

test("custom accent color updates the interface and selects readable button text", () => {
  withDocument(({ root, values, classes }) => {
    applyTheme("light", "#ffffff", "soft");
    assert.equal(values.get("--primary"), "0 0% 100.00%");
    assert.equal(values.get("--primary-foreground"), "150 24% 8%");
    assert.equal(values.get("--radius"), "1.25rem");
    assert.equal(values.get("--accent"), "0 10% 94%");
    assert.equal(values.get("--sidebar-primary"), "0 0% 100.00%");
    assert.equal(values.get("--sidebar-accent"), values.get("--accent"));
    assert.equal(values.get("--chart-1"), "0 0% 100.00%");
    assert.equal(values.get("--biz-avatar-hue-rotation"), "-150deg");
    assert.equal(root.dataset.accent, "#ffffff");
    assert.equal(root.dataset.design, "soft");
    assert.equal(classes.has("dark"), false);
  });
});

test("system accent restores the built-in Emerald palette across the interface", () => {
  withDocument(({ values, root }) => {
    applyTheme("dark", "emerald", "classic");
    assert.equal(values.get("--primary"), "165 100% 39.22%");
    assert.equal(values.get("--sidebar-primary"), values.get("--primary"));
    assert.equal(values.get("--sidebar-ring"), values.get("--primary"));
    assert.equal(values.get("--chart-1"), values.get("--primary"));
    assert.equal(values.get("--background"), "150 16.67% 7.06%");
    assert.equal(values.get("--card"), "144 20% 4.90%");
    assert.equal(values.get("--accent"), "145 25% 12%");
    assert.equal(values.get("--biz-avatar-hue-rotation"), "15deg");
    assert.equal(root.dataset.accent, "emerald");
  });
});

test("preset accents keep readable contrast in dark mode", () => {
  withDocument(({ values, classes }) => {
    applyTheme("dark", "amber", "classic");
    assert.equal(values.get("--primary"), "38 96% 62%");
    assert.equal(values.get("--primary-foreground"), "150 24% 8%");
    assert.equal(values.get("--radius"), "0.875rem");
    assert.equal(classes.has("dark"), true);
  });
});
