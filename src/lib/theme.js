// Appearance v2 is the owner's clean-white reset: existing devices move
// once to light + custom white, then any later choice is preserved.
const STORAGE_KEY = "alphatekx-theme-v2";
const ACCENT_STORAGE_KEY = "alphatekx-accent-v2";
export const DEFAULT_ACCENT = "#ffffff";
export const APPEARANCE_VERSION = 2;
const DESIGN_STORAGE_KEY = "alphatekx-design";

export const ACCENT_OPTIONS = [
  { value: "emerald", label: "System", light: "154 58% 27%", dark: "165 100% 39.22%" },
  { value: "ocean", label: "Ocean", light: "211 88% 48%", dark: "211 92% 64%" },
  { value: "violet", label: "Violet", light: "263 78% 53%", dark: "263 86% 68%" },
  { value: "rose", label: "Rose", light: "345 78% 48%", dark: "345 82% 65%" },
  { value: "amber", label: "Amber", light: "34 92% 43%", dark: "38 96% 62%" },
  { value: "sky", label: "Sky", light: "195 86% 42%", dark: "195 92% 62%" },
  { value: "lime", label: "Lime", light: "91 72% 36%", dark: "91 76% 57%" },
];

export const DESIGN_OPTIONS = [
  { value: "classic", label: "Classic", description: "Clean and balanced" },
  { value: "soft", label: "Soft", description: "Rounder, calmer surfaces" },
  { value: "aurora", label: "Aurora", description: "Subtle color glow" },
  { value: "sharp", label: "Sharp", description: "Crisp, compact corners" },
];

function isAccent(value) {
  return ACCENT_OPTIONS.some((option) => option.value === value) ||
    (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value));
}

function isDesign(value) {
  return DESIGN_OPTIONS.some((option) => option.value === value);
}

export function getTheme() {
  try {
    const theme = localStorage.getItem(STORAGE_KEY);
    return ["dark", "light", "system"].includes(theme) ? theme : "light";
  } catch {
    return "light";
  }
}

export function getAccent() {
  try {
    const accent = localStorage.getItem(ACCENT_STORAGE_KEY);
    return isAccent(accent) ? accent : DEFAULT_ACCENT;
  } catch {
    return DEFAULT_ACCENT;
  }
}

export function getDesign() {
  try {
    const design = localStorage.getItem(DESIGN_STORAGE_KEY);
    return isDesign(design) ? design : "classic";
  } catch {
    return "classic";
  }
}

function hexToHsl(hex) {
  const values = hex.slice(1).match(/.{2}/g).map((part) => parseInt(part, 16) / 255);
  const max = Math.max(...values);
  const min = Math.min(...values);
  const delta = max - min;
  const lightness = (max + min) / 2;
  let hue = 0;
  let saturation = 0;
  if (delta) {
    saturation = delta / (1 - Math.abs(2 * lightness - 1));
    if (max === values[0]) hue = ((values[1] - values[2]) / delta) % 6;
    else if (max === values[1]) hue = (values[2] - values[0]) / delta + 2;
    else hue = (values[0] - values[1]) / delta + 4;
  }
  hue = Math.round((hue * 60 + 360) % 360);
  return `${hue} ${Math.round(saturation * 100)}% ${(lightness * 100).toFixed(2)}%`;
}

function hexContrastForeground(hex) {
  const channels = hex.slice(1).match(/.{2}/g).map((part) => parseInt(part, 16) / 255);
  const linear = channels.map((channel) => (
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  ));
  const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  return luminance > 0.179 ? "0 0% 9%" : "0 0% 100%";
}

function hslContrastForeground(value) {
  const [hue, saturation, lightness] = value.match(/[\d.]+/g).map(Number);
  const h = hue / 360;
  const s = saturation / 100;
  const l = lightness / 100;
  const channel = (n) => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  const linear = [channel(0), channel(8), channel(4)].map((component) => (
    component <= 0.04045 ? component / 12.92 : ((component + 0.055) / 1.055) ** 2.4
  ));
  const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  return luminance > 0.179 ? "0 0% 9%" : "0 0% 100%";
}

function getAccentPalette(primary, isDark, isSystem) {
  if (isSystem) {
    return {
      surface: isDark ? "145 25% 12%" : "120 12% 92%",
      surfaceForeground: isDark ? "147.69 100% 97.45%" : "60 6% 9%",
      border: isDark ? "138.46 17.81% 20%" : "42 12% 86%",
      strong: isDark ? "165 100% 70%" : "154 58% 27%",
      hueRotation: "15deg",
      background: isDark ? "150 16.67% 7.06%" : "42 24% 97%",
      card: isDark ? "144 20% 4.90%" : "0 0% 100%",
      secondary: isDark ? "150 20% 13.73%" : "42 14% 93%",
      muted: isDark ? "138.46 17.81% 14.31%" : "60 10% 94%",
      mutedForeground: isDark ? "147 11.63% 66.27%" : "60 5% 38%",
      borderColor: isDark ? "138.46 17.81% 14.31%" : "42 12% 86%",
      input: isDark ? "150 32.69% 20.39%" : "42 12% 84%",
      foreground: isDark ? "147.69 100% 97.45%" : "60 6% 9%",
      sidebarBackground: isDark ? "144 20% 4.90%" : "42 14% 93%",
      charts: [
        "165 100% 39.22%",
        "163.57 100% 32.94%",
        "147 11.63% 66.27%",
        "144.71 32.69% 20.39%",
        "37.69 92.13% 50.20%",
      ],
    };
  }

  const [hue, saturation, lightness] = primary.match(/[\d.]+/g).map(Number);
  if (saturation === 0) {
    // Clean custom white (and any grey): pure white surfaces in light
    // mode, neutral ink/borders so white controls stay visible.
    const white = lightness >= 99;
    return {
      surface: isDark ? "0 0% 16%" : "0 0% 96%",
      surfaceForeground: isDark ? "0 0% 96%" : "0 0% 9%",
      border: isDark ? "0 0% 28%" : "0 0% 86%",
      strong: isDark ? "0 0% 96%" : "0 0% 9%",
      foreground: isDark ? "0 0% 97%" : "0 0% 9%",
      hueRotation: "0deg",
      background: isDark ? "0 0% 7%" : white ? "0 0% 100%" : "0 0% 98%",
      card: isDark ? "0 0% 10%" : "0 0% 100%",
      secondary: isDark ? "0 0% 14%" : "0 0% 96%",
      muted: isDark ? "0 0% 14%" : "0 0% 96%",
      mutedForeground: isDark ? "0 0% 68%" : "0 0% 38%",
      borderColor: isDark ? "0 0% 22%" : "0 0% 88%",
      input: isDark ? "0 0% 26%" : "0 0% 84%",
      sidebarBackground: isDark ? "0 0% 9%" : "0 0% 100%",
      ring: isDark ? "0 0% 96%" : "0 0% 9%",
      charts: ["0 0% 9%", "0 0% 32%", "0 0% 52%", "0 0% 70%", "0 0% 84%"],
    };
  }
  const surfaceSaturation = Math.max(10, Math.min(46, Math.round(saturation * 0.42)));
  const strongSaturation = Math.max(48, Math.min(92, Math.round(saturation)));
  const surface = isDark
    ? `${hue} ${surfaceSaturation}% 17%`
    : `${hue} ${surfaceSaturation}% 94%`;
  const surfaceForeground = isDark
    ? `${hue} ${Math.max(24, surfaceSaturation)}% 91%`
    : `${hue} ${Math.max(24, surfaceSaturation)}% 22%`;
  const border = isDark
    ? `${hue} ${surfaceSaturation}% 27%`
    : `${hue} ${surfaceSaturation}% 82%`;
  const strong = isDark
    ? `${hue} ${strongSaturation}% 70%`
    : `${hue} ${strongSaturation}% 30%`;
  const foreground = isDark ? `${hue} 14% 97.45%` : `${hue} 24% 8%`;
  const chart = (offset, saturationScale, lightness) =>
    `${(hue + offset + 360) % 360} ${Math.max(22, Math.min(88, Math.round(saturation * saturationScale)))}% ${lightness}%`;

  return {
    surface,
    surfaceForeground,
    border,
    strong,
    foreground,
    hueRotation: `${hue - 150}deg`,
    background: isDark ? `${hue} 13% 7.06%` : `${hue} 13% 97%`,
    card: isDark ? `${hue} 15% 4.9%` : `${hue} 10% 100%`,
    secondary: isDark ? `${hue} 16% 13.73%` : `${hue} 16% 93%`,
    muted: isDark ? `${hue} 15% 14.31%` : `${hue} 15% 94%`,
    mutedForeground: isDark ? `${hue} 10% 66.27%` : `${hue} 10% 36%`,
    borderColor: isDark ? `${hue} 15% 20%` : `${hue} 12% 82%`,
    input: isDark ? `${hue} 24% 20.39%` : `${hue} 16% 80%`,
    sidebarBackground: isDark ? `${hue} 13% 7.06%` : `${hue} 13% 95%`,
    charts: [
      primary,
      chart(14, 0.76, isDark ? 55 : 42),
      chart(-10, 0.42, isDark ? 70 : 62),
      chart(4, 0.68, isDark ? 34 : 29),
      chart(-22, 0.58, isDark ? 62 : 48),
    ],
  };
}

export function applyTheme(theme, accent = getAccent(), design = getDesign()) {
  const prefersDark =
    typeof window !== "undefined" &&
    window.matchMedia &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  const isDark = theme === "dark" || (theme === "system" && prefersDark);
  const root = document.documentElement;
  const accentOption = ACCENT_OPTIONS.find((option) => option.value === accent);
  const primary = accentOption
    ? (isDark ? accentOption.dark : accentOption.light)
    : isAccent(accent) ? hexToHsl(accent) : ACCENT_OPTIONS[0][isDark ? "dark" : "light"];
  const foreground = accentOption
    ? hslContrastForeground(primary)
    : isAccent(accent) ? hexContrastForeground(accent) : "147.69 100% 97.45%";
  const palette = getAccentPalette(primary, isDark, accent === "emerald");

  root.classList.toggle("dark", isDark);
  root.style.colorScheme = isDark ? "dark" : "light";
  root.style.setProperty("--background", palette.background);
  root.style.setProperty("--card", palette.card);
  root.style.setProperty("--card-foreground", palette.foreground);
  root.style.setProperty("--popover", palette.card);
  root.style.setProperty("--popover-foreground", palette.foreground);
  root.style.setProperty("--foreground", palette.foreground);
  root.style.setProperty("--secondary", palette.secondary);
  root.style.setProperty("--secondary-foreground", palette.foreground);
  root.style.setProperty("--muted", palette.muted);
  root.style.setProperty("--muted-foreground", palette.mutedForeground);
  root.style.setProperty("--border", palette.borderColor);
  root.style.setProperty("--input", palette.input);
  root.style.setProperty("--accent", palette.surface);
  root.style.setProperty("--accent-foreground", palette.surfaceForeground);
  root.style.setProperty("--primary", primary);
  root.style.setProperty("--ring", palette.ring || primary);
  root.style.setProperty("--sidebar-primary", primary);
  root.style.setProperty("--sidebar-primary-foreground", foreground);
  root.style.setProperty("--sidebar-background", palette.sidebarBackground);
  root.style.setProperty("--sidebar-foreground", palette.foreground);
  root.style.setProperty("--sidebar-accent", palette.surface);
  root.style.setProperty("--sidebar-accent-foreground", palette.surfaceForeground);
  root.style.setProperty("--sidebar-border", palette.borderColor);
  root.style.setProperty("--sidebar-ring", palette.ring || primary);
  palette.charts.forEach((value, index) => root.style.setProperty(`--chart-${index + 1}`, value));
  root.style.setProperty("--biz-accent-soft", palette.surface);
  root.style.setProperty("--biz-accent-border", palette.border);
  root.style.setProperty("--biz-accent-strong", palette.strong);
  root.style.setProperty("--biz-avatar-hue-rotation", palette.hueRotation);
  root.style.setProperty("--primary-foreground", foreground);
  root.dataset.accent = isAccent(accent) ? accent : DEFAULT_ACCENT;
  root.dataset.design = isDesign(design) ? design : "classic";
  root.style.setProperty("--radius", root.dataset.design === "soft" ? "1.25rem" : root.dataset.design === "sharp" ? "0.55rem" : "0.875rem");
}

export function setTheme(theme) {
  const safeTheme = ["dark", "light", "system"].includes(theme) ? theme : "light";
  try {
    localStorage.setItem(STORAGE_KEY, safeTheme);
  } catch {
    // storage unavailable — the theme still applies for this session
  }
  applyTheme(safeTheme);
}

export function setAccent(accent) {
  const safeAccent = isAccent(accent) ? accent : DEFAULT_ACCENT;
  try {
    localStorage.setItem(ACCENT_STORAGE_KEY, safeAccent);
  } catch {
    // storage unavailable — the accent still applies for this session
  }
  applyTheme(getTheme(), safeAccent);
}

export function setDesign(design) {
  const safeDesign = isDesign(design) ? design : "classic";
  try {
    localStorage.setItem(DESIGN_STORAGE_KEY, safeDesign);
  } catch {
    // storage unavailable — the design still applies for this session
  }
  applyTheme(getTheme(), getAccent(), safeDesign);
}
