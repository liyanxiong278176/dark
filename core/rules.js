// 纯函数：不接触 chrome.*，不接触 DOM。所有判定都从这里出，测试见 rules.test.js。

/** 判定“本身是深色”的相对亮度阈值，低于它就算深色。 */
export const DARK_LUMINANCE_THRESHOLD = 0.35;
/** 判定的另一头：高于它才算明确的浅色表面。 */
export const LIGHT_LUMINANCE_THRESHOLD = 0.6;
/** 一种结论要占多少采样点才算多数。 */
export const SURFACE_MAJORITY = 0.6;
/** 少于这么多个有效采样时，不拿多数当结论。 */
export const MIN_SURFACE_SAMPLES = 4;
/** 同一方向的路径例外攒到这么多条，就把站点提示翻过来。 */
export const PROMOTE_EXCEPTIONS = 3;
/** 当前设置与提示的存储版本。 */
export const SETTINGS_VERSION = 2;

/**
 * 把页面地址归一化成 Site：小写、去端口、去掉开头的 www.。
 * 非 http(s) 来源（file://、chrome://、about: 等）返回 null。
 */
export function normalizeSite(href) {
  if (typeof href !== 'string' || href.trim() === '') return null;
  let url;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  return host === '' ? null : host;
}

/**
 * 取路径第一段作为 Path Exception 的键：`/models/Qwen` → `/models`，根路径 → `/`。
 * 非 http(s) 来源返回 null。
 */
export function pathPrefix(href) {
  if (typeof href !== 'string' || href.trim() === '') return null;
  let url;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const segment = url.pathname.split('/').filter(Boolean)[0];
  return segment ? `/${segment}` : '/';
}

/** 解析 #rgb / #rgba / #rrggbb / #rrggbbaa / rgb() / rgba() / transparent，失败返回 null。 */
export function parseColor(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (text === '') return null;
  if (text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };

  if (text.startsWith('#')) {
    let hex = text.slice(1);
    if (!/^[0-9a-f]+$/.test(hex)) return null;
    if (hex.length === 3 || hex.length === 4) {
      hex = [...hex].map((c) => c + c).join('');
    }
    if (hex.length !== 6 && hex.length !== 8) return null;
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
      a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
    };
  }

  if (!text.startsWith('rgb')) return null;
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  if (open === -1 || close < open) return null;

  const parts = text
    .slice(open + 1, close)
    .replace(/\//g, ' ')
    .split(/[,\s]+/)
    .filter(Boolean);
  if (parts.length < 3 || parts.length > 4) return null;

  const channels = parts.slice(0, 3).map(parseChannel);
  if (channels.some((n) => n === null)) return null;
  const alpha = parts.length === 4 ? parseAlpha(parts[3]) : 1;
  if (alpha === null) return null;

  return { r: channels[0], g: channels[1], b: channels[2], a: alpha };
}

function parseChannel(part) {
  const isPercent = part.endsWith('%');
  const n = Number.parseFloat(isPercent ? part.slice(0, -1) : part);
  if (!Number.isFinite(n)) return null;
  const value = isPercent ? (n / 100) * 255 : n;
  return Math.min(255, Math.max(0, value));
}

function parseAlpha(part) {
  const isPercent = part.endsWith('%');
  const n = Number.parseFloat(isPercent ? part.slice(0, -1) : part);
  if (!Number.isFinite(n)) return null;
  const value = isPercent ? n / 100 : n;
  return Math.min(1, Math.max(0, value));
}

/** WCAG 相对亮度，0（黑）到 1（白）。 */
export function relativeLuminance({ r, g, b }) {
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function linearize(channel) {
  const s = Math.min(1, Math.max(0, channel / 255));
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** 文档是否明确声明自己工作在深色方案里。`light dark` 这种双选不算。 */
function isDarkDeclaration(value) {
  return typeof value === 'string' && value.trim().toLowerCase() === 'dark';
}

/** 根节点上的主题标记，由内容脚本归一成固定词汇。 */
function isDarkMarker(marker) {
  return (
    marker === 'attr-dark' ||
    /^class-(dark|theme-dark|dark-theme)$/.test(marker) ||
    /^data-(theme|color-mode)-dark$/.test(marker)
  );
}

/**
 * 文档本身是不是深色。
 * 主证据是 Surface：视口采样里占多数的那一头。灰区才用正文色的 Polarity，
 * 再不行才看文档声明与主题标记，最后默认变暗。
 */
export function surfaceVerdict({
  luminances = [],
  textLuminance = null,
  colorScheme = '',
  metaColorScheme = '',
  markers = [],
} = {}) {
  const values = (luminances ?? []).filter((value) => typeof value === 'number' && Number.isFinite(value));
  const total = values.length;
  const darkCount = values.filter((value) => value < DARK_LUMINANCE_THRESHOLD).length;
  const lightCount = values.filter((value) => value > LIGHT_LUMINANCE_THRESHOLD).length;

  if (total >= MIN_SURFACE_SAMPLES && darkCount / total >= SURFACE_MAJORITY) {
    return { mode: 'dark', confidence: 'high', reason: 'surface-dark' };
  }
  if (total >= MIN_SURFACE_SAMPLES && lightCount / total >= SURFACE_MAJORITY) {
    return { mode: 'light', confidence: 'high', reason: 'surface-light' };
  }
  if (typeof textLuminance === 'number' && Number.isFinite(textLuminance)) {
    if (textLuminance > 0.6) return { mode: 'dark', confidence: 'low', reason: 'polarity-dark' };
    if (textLuminance < 0.3) return { mode: 'light', confidence: 'low', reason: 'polarity-light' };
  }
  if (isDarkDeclaration(colorScheme) || isDarkDeclaration(metaColorScheme) || (markers ?? []).some(isDarkMarker)) {
    return { mode: 'dark', confidence: 'low', reason: 'declaration-dark' };
  }
  return { mode: 'light', confidence: 'low', reason: 'default-light' };
}

/**
 * 首帧预判：总开关 > Path Exception > Dark Hint > 默认变暗。
 * 返回 mode `on`（施加滤镜）或 `off`（跳过）。
 */
export function prepaintState({ masterEnabled, site, path, hints }) {
  const base = { site: site ?? null, path: path ?? null };
  if (!masterEnabled) return { ...base, mode: 'off', reason: 'master-off' };

  const entry = site && hints ? hints[site] : null;
  if (entry) {
    const exception = path && entry.exceptions ? entry.exceptions[path] : null;
    if (exception === 'dark' || exception === 'light') {
      return { ...base, mode: exception === 'dark' ? 'off' : 'on', reason: 'path-exception' };
    }
    if (entry.mode === 'dark') return { ...base, mode: 'off', reason: 'hint-dark' };
    if (entry.mode === 'light') return { ...base, mode: 'on', reason: 'hint-light' };
  }
  return { ...base, mode: 'on', reason: 'default' };
}

/**
 * 把一次明确的观察并进提示。
 * 与站点提示一致就当没发生；相反就给这条路径记例外；
 * 同方向的例外攒够三条，说明站点整体换过主题，把站点提示翻过来并清空例外。
 */
export function recordObservation({ hints, site, path, mode }) {
  if (!site || (mode !== 'dark' && mode !== 'light')) return { hints, changed: false };

  const next = { ...(hints ?? {}) };
  const current = next[site]
    ? { mode: next[site].mode, exceptions: { ...(next[site].exceptions ?? {}) } }
    : null;

  if (!current) {
    next[site] = { mode, exceptions: {} };
    return { hints: next, changed: true };
  }

  if (current.mode === mode) {
    if (path && current.exceptions[path]) {
      delete current.exceptions[path];
      next[site] = current;
      return { hints: next, changed: true };
    }
    return { hints, changed: false };
  }

  if (!path) return { hints, changed: false };
  if (current.exceptions[path] === mode) return { hints, changed: false };

  current.exceptions[path] = mode;
  const values = Object.values(current.exceptions);
  if (values.length >= PROMOTE_EXCEPTIONS && values.every((value) => value === mode)) {
    next[site] = { mode, exceptions: {} };
    return { hints: next, changed: true };
  }

  next[site] = current;
  return { hints: next, changed: true };
}

/** v1 的 `auto`（站点 → true）转成 v2 的 `hints`（站点 → 深色提示）。 */
export function migrateHints({ auto = {}, hints = {} } = {}) {
  const next = { ...(hints ?? {}) };
  let changed = false;
  for (const site of Object.keys(auto ?? {})) {
    if (!next[site]) {
      next[site] = { mode: 'dark', exceptions: {} };
      changed = true;
    }
  }
  return { hints: next, changed };
}
