// 纯函数：不接触 chrome.*，不接触 DOM。所有判定都从这里出，测试见 rules.test.js。

/** 判定“本身是深色”的相对亮度阈值，低于它就算深色站点。 */
export const DARK_LUMINANCE_THRESHOLD = 0.35;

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
 * 唯一的暗化状态入口：总开关 > 自动判定。
 * 返回 { site, mode: 'on' | 'off', reason: 'master-off' | 'auto-dark' | 'applied' }。
 */
export function darkeningState({ masterEnabled, site, auto }) {
  if (!masterEnabled) return { site: site ?? null, mode: 'off', reason: 'master-off' };
  if (site && auto && Object.prototype.hasOwnProperty.call(auto, site)) {
    return { site, mode: 'off', reason: 'auto-dark' };
  }
  return { site: site ?? null, mode: 'on', reason: 'applied' };
}

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** 把一批 Site 变成 content script 的匹配模式；域名同时覆盖带 www 与不带 www。 */
export function buildMatchPatterns(sites) {
  const patterns = [];
  for (const site of sites ?? []) {
    if (typeof site !== 'string' || site === '') continue;
    patterns.push(`*://${site}/*`);
    // 只有真正的域名才存在 www 变体；给 IP 和 localhost 加 www 只会造出无效模式
    if (site.includes('.') && !IPV4.test(site)) patterns.push(`*://www.${site}/*`);
  }
  return [...new Set(patterns)];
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

/**
 * 找出页面实际涂上的那层底色：body → html → 可见元素采样，取第一个不透明的。
 * 有些站（ModelScope 这类）html/body 是 rgba(0,0,0,0)，颜色全画在更深的容器上。
 */
export function resolveBackground(bodyColor, htmlColor, samples = []) {
  const candidates = [parseColor(bodyColor), parseColor(htmlColor)];
  for (const value of samples ?? []) candidates.push(parseColor(value));
  for (const color of candidates) {
    if (color && color.a > 0) return color;
  }
  return null;
}

/**
 * 站点本身是不是深色。
 * 先认 color-scheme：页面自己声明 dark（且不是 light dark 这种双选）就是深色，
 * 这一条覆盖了 html/body 全透明、靠深层容器上色的站。
 * 再不行就看实际底色，都拿不到就算浅色。
 */
export function isDarkPage({ body, html, colorScheme, samples } = {}) {
  if (typeof colorScheme === 'string' && colorScheme.trim().toLowerCase() === 'dark') return true;
  const base = resolveBackground(body, html, samples);
  if (!base) return false;
  return relativeLuminance(base) < DARK_LUMINANCE_THRESHOLD;
}

/**
 * 只看 html/body 底色的旧判定，保留给测试与兼容调用。
 * 入参就是 getComputedStyle(...).backgroundColor 的原始字符串。
 */
export function isDarkBackground(bodyColor, htmlColor) {
  const base = resolveBackground(bodyColor, htmlColor);
  if (!base) return false;
  return relativeLuminance(base) < DARK_LUMINANCE_THRESHOLD;
}
