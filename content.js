/*
 * 内容脚本跑在页面里，不能 import 模块，所以 normalizeSite / pathPrefix / 预判逻辑
 * 在这里各留了一份极小的副本，必须和 core/rules.js 保持一致。
 *
 * 职责只有两件：首帧按提示决定要不要反色；DOM 就绪后采集证据交给后台判定。
 * 判定本身不在这里做——它是纯函数，住在 core/rules.js。
 */
const ATTR = 'data-darkext';
const FRAME_ATTR = 'data-darkext-frame';

let site = normalizeSite(location.href);
let path = pathPrefix(location.href);
let masterEnabled = true;
let hints = {};
let applied = 'on';
let pageVerdict = null;
let pageReason = '';
let judging = false;
let pending = false;
let judgeTimer = 0;
let lastHref = location.href;
let alphaCanvas = null;
const alphaCache = new Map();
const claimedFrames = new WeakSet();
// 同一标签页里每次文档加载都会换一个 id，提示写入要求同一文档连续两次采样。
const docId = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);

function normalizeSite(href) {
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

function pathPrefix(href) {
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

/** 首帧预判：总开关 > Path Exception > Dark Hint > 默认变暗。 */
function decide() {
  if (!masterEnabled) return { mode: 'off', reason: 'master-off' };
  const entry = site ? hints[site] : null;
  if (entry) {
    const exception = path && entry.exceptions ? entry.exceptions[path] : null;
    if (exception === 'dark' || exception === 'light') {
      return { mode: exception === 'dark' ? 'off' : 'on', reason: 'path-exception' };
    }
    if (entry.mode === 'dark') return { mode: 'off', reason: 'hint-dark' };
    if (entry.mode === 'light') return { mode: 'on', reason: 'hint-light' };
  }
  return { mode: 'on', reason: 'default' };
}

function applyMode(mode) {
  applied = mode;
  const root = document.documentElement;
  if (root) {
    if (mode === 'on') root.setAttribute(ATTR, 'on');
    else root.removeAttribute(ATTR);
  }
  if (window.top === window) tellFrames(mode);
}

function notifyBadge() {
  if (window.top !== window) return;
  const verdict = masterEnabled ? pageVerdict : 'master-off';
  if (!verdict) return;
  chrome.runtime.sendMessage({ type: 'badge', verdict }).catch(() => {});
}

async function loadState() {
  try {
    const [sync, local] = await Promise.all([
      chrome.storage.sync.get({ masterEnabled: true }),
      chrome.storage.local.get({ hints: {} }),
    ]);
    masterEnabled = sync.masterEnabled !== false;
    hints = local.hints ?? {};
    applyMode(decide().mode);
  } catch {
    // 扩展刚更新、上下文失效时保持默认
  }
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function isOpaque(color) {
  if (!color || color === 'transparent') return false;
  if (alphaCache.has(color)) return alphaCache.get(color) > 0;

  // 用一块 1×1 canvas 读 alpha：oklch()、color()、rgb(0 0 0 / 0) 这些写法都能算，
  // 也不会把 rgb(255, 255, 0) 这种末位为 0 的颜色误判成透明。
  let alpha = 0;
  try {
    alphaCanvas ??= document.createElement('canvas');
    alphaCanvas.width = 1;
    alphaCanvas.height = 1;
    const context = alphaCanvas.getContext('2d', { willReadFrequently: true });
    if (context) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = '#010203';
      context.fillStyle = color;
      if (context.fillStyle !== '#010203' || color.trim().toLowerCase() === '#010203') {
        context.fillRect(0, 0, 1, 1);
        alpha = context.getImageData(0, 0, 1, 1).data[3] / 255;
      }
    }
  } catch {
    alpha = 0;
  }
  alphaCache.set(color, alpha);
  return alpha > 0;
}

function isSmallOverlay(element) {
  const viewport = innerWidth * innerHeight;
  let node = element;
  for (let depth = 0; depth < 6 && node && node !== document.body; depth += 1) {
    const style = getComputedStyle(node);
    if (style.position === 'fixed' || style.position === 'sticky') {
      const rect = node.getBoundingClientRect();
      if (rect.width * rect.height < viewport * 0.15) return true;
    }
    node = node.parentElement;
  }
  return false;
}

function firstOpaqueBackground(element) {
  let node = element;
  for (let depth = 0; depth < 40 && node; depth += 1) {
    const color = getComputedStyle(node).backgroundColor;
    if (isOpaque(color)) return color;
    node = node.parentElement;
  }
  return null;
}

function collectMarkers() {
  const markers = [];
  const addClasses = (element) => {
    if (!element) return;
    const names = (element.getAttribute('class') || '').toLowerCase().split(/\s+/);
    for (const name of ['dark', 'theme-dark', 'dark-theme']) {
      if (names.includes(name)) markers.push(`class-${name}`);
    }
  };
  addClasses(document.documentElement);
  addClasses(document.body);

  for (const [element, name] of [
    [document.documentElement, 'data-theme'],
    [document.documentElement, 'data-color-mode'],
    [document.body, 'data-theme'],
    [document.body, 'data-color-mode'],
  ]) {
    if (element && (element.getAttribute(name) || '').toLowerCase() === 'dark') {
      markers.push(`${name}-dark`);
    }
  }
  if (document.documentElement?.hasAttribute('dark')) markers.push('attr-dark');
  return [...new Set(markers)];
}

function collectEvidence() {
  const colors = [];
  const width = innerWidth;
  const height = innerHeight;
  const xs = [0.125, 0.375, 0.625, 0.875].map((fraction) => clamp(width * fraction, 8, Math.max(8, width - 8)));
  const ys = [0.2, 0.5, 0.8].map((fraction) => clamp(height * fraction, 8, Math.max(8, height - 8)));

  for (const x of xs) {
    for (const y of ys) {
      const element = document.elementFromPoint(x, y);
      if (!element) continue;
      if (isSmallOverlay(element)) continue;
      const color = firstOpaqueBackground(element);
      if (color) colors.push(color);
    }
  }

  const root = document.documentElement;
  const textElement = document.body || root;
  const metaColorScheme =
    [...document.querySelectorAll('meta[name]')].find(
      (meta) => (meta.getAttribute('name') || '').toLowerCase() === 'color-scheme',
    )?.content ?? '';
  return {
    href: location.href,
    colors,
    textColor: textElement ? getComputedStyle(textElement).color : null,
    colorScheme: root ? getComputedStyle(root).colorScheme : '',
    metaColorScheme,
    markers: collectMarkers(),
  };
}

async function judge() {
  if (window.top !== window || !site || !masterEnabled) return;
  if (judging) {
    pending = true;
    return;
  }
  judging = true;
  try {
    const result = await chrome.runtime.sendMessage({ type: 'judge', docId, ...collectEvidence() });
    if (result?.reason === 'master-off') {
      masterEnabled = false;
      applyMode('off');
      notifyBadge();
      return;
    }
    if (result?.verdict === 'dark' || result?.verdict === 'light') {
      pageVerdict = result.verdict;
      pageReason = result.reason ?? '';
      applyMode(result.verdict === 'dark' ? 'off' : 'on');
      notifyBadge();
    }
  } catch {
    // 后台还没醒或扩展刚更新，下一次触发会重新判定
  } finally {
    judging = false;
    if (pending) {
      pending = false;
      void judge();
    }
  }
}

function debounceJudge() {
  clearTimeout(judgeTimer);
  judgeTimer = setTimeout(() => void judge(), 300);
}

function syncRoute() {
  if (location.href === lastHref) return;
  lastHref = location.href;
  site = normalizeSite(location.href);
  path = pathPrefix(location.href);
  applyMode(decide().mode);
  void judge();
  // SPA 换页后补一次采样，让连续两次一致的结论有机会落盘。
  setTimeout(() => {
    if (location.href === lastHref) void judge();
  }, 1500);
}

function setupObservers() {
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      const name = mutation.attributeName ?? '';
      if (name.startsWith('data-darkext')) continue;
      debounceJudge();
      return;
    }
  });
  const filter = ['class', 'style', 'data-theme', 'data-color-mode', 'dark'];
  if (document.documentElement) {
    observer.observe(document.documentElement, { attributes: true, attributeFilter: filter });
  }
  const observeBody = () => {
    if (document.body) observer.observe(document.body, { attributes: true, attributeFilter: filter });
  };
  if (document.body) observeBody();
  else document.addEventListener('DOMContentLoaded', observeBody, { once: true });

  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', debounceJudge);
  window.addEventListener('popstate', syncRoute);
  window.addEventListener('hashchange', syncRoute);
}

function schedule() {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => void judge(), { once: true });
  } else {
    void judge();
  }
  window.addEventListener(
    'load',
    () => {
      void judge();
      setTimeout(() => void judge(), 1500);
    },
    { once: true },
  );
  setupObservers();
  setInterval(() => {
    if (document.visibilityState === 'visible') syncRoute();
  }, 1000);
}

function findFrame(source) {
  for (const frame of document.querySelectorAll('iframe, frame')) {
    if (frame.contentWindow === source) return frame;
  }
  return null;
}

function tellFrames(mode) {
  for (const frame of document.querySelectorAll('iframe, frame')) {
    // 只有真的跑起来、并且打过招呼的框架才抵消外层滤镜；
    // 没跑脚本的框架（PDF 查看器、沙箱广告）让外层那层直接带暗。
    if (claimedFrames.has(frame)) {
      if (mode === 'on') frame.setAttribute(FRAME_ATTR, 'on');
      else frame.removeAttribute(FRAME_ATTR);
    }
    try {
      frame.contentWindow?.postMessage({ type: 'darkext-frame-state', mode }, '*');
    } catch {
      // 框架已不可达
    }
  }
}

/*
 * 每一层都按父层的结论决定自己要不要反色，再把同一个结论传给自己下面的框架。
 * 顶层深色时，整棵框架树都会撤掉各自那层，不会在深色页面上留下浅色块。
 */
function setupFrameBridge() {
  window.addEventListener(
    'message',
    (event) => {
      const data = event.data;
      if (!data) return;

      if (data.type === 'darkext-frame-hello') {
        const frame = findFrame(event.source);
        if (frame) {
          claimedFrames.add(frame);
          if (applied === 'on') frame.setAttribute(FRAME_ATTR, 'on');
          else frame.removeAttribute(FRAME_ATTR);
        }
        try {
          event.source?.postMessage({ type: 'darkext-frame-state', mode: applied }, '*');
        } catch {
          // 框架已不可达
        }
        return;
      }

      if (
        data.type === 'darkext-frame-state' &&
        window.top !== window &&
        event.source === window.parent
      ) {
        applyMode(data.mode === 'on' ? 'on' : 'off');
      }
    },
    true,
  );

  if (window.top === window) return;

  const hello = () => {
    try {
      window.parent.postMessage({ type: 'darkext-frame-hello' }, '*');
    } catch {
      // 父层已不可达
    }
  };
  hello();
  setTimeout(hello, 300);
  setTimeout(hello, 1000);
  document.addEventListener('DOMContentLoaded', hello, { once: true });
}

function boot() {
  if (document.documentElement) document.documentElement.setAttribute(ATTR, 'on');
  setupFrameBridge();
  if (window.top !== window) return;
  void loadState();
  schedule();
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'get-state') {
    sendResponse({
      masterEnabled,
      site,
      path,
      verdict: pageVerdict,
      mode: applied,
      reason: pageReason,
    });
    return false;
  }
  if (message?.type === 'rejudge') {
    void (async () => {
      try {
        await loadState();
        await judge();
      } finally {
        sendResponse({ ok: true });
      }
    })();
    return true;
  }
  return false;
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (window.top !== window) return;
  if (area === 'sync' && changes.masterEnabled) {
    masterEnabled = changes.masterEnabled.newValue !== false;
    if (!masterEnabled) {
      applyMode('off');
      notifyBadge();
      return;
    }
    applyMode(decide().mode);
    void judge();
    return;
  }
  if (area === 'local' && changes.hints) {
    hints = changes.hints.newValue ?? {};
  }
});

if (document.documentElement) {
  boot();
} else {
  const observer = new MutationObserver(() => {
    if (document.documentElement) {
      observer.disconnect();
      boot();
    }
  });
  observer.observe(document, { childList: true });
}
