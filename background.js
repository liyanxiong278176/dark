import {
  normalizeSite,
  pathPrefix,
  parseColor,
  relativeLuminance,
  surfaceVerdict,
  prepaintState,
  recordObservation,
  migrateHints,
  SETTINGS_VERSION,
} from './core/rules.js';

const ON_COLOR = '#1f9d55';
const OFF_COLOR = '#6b7280';
const SCRIPT_VERSION_KEY = 'version';

/** 每个标签页上一次的判定，用来要求连续两次一致才写提示。 */
const lastVerdicts = new Map();

async function readState() {
  const [{ masterEnabled = true }, { hints = {} }] = await Promise.all([
    chrome.storage.sync.get({ masterEnabled: true }),
    chrome.storage.local.get({ hints: {} }),
  ]);
  return { masterEnabled, hints };
}

/** v1 的 auto 是一次性迁移，跑完就把版本号写上。 */
async function ensureMigrated() {
  const { [SCRIPT_VERSION_KEY]: version = 0 } = await chrome.storage.sync.get({ [SCRIPT_VERSION_KEY]: 0 });
  if (version >= SETTINGS_VERSION) return;

  const [{ auto = {} }, { hints = {} }] = await Promise.all([
    chrome.storage.local.get({ auto: {} }),
    chrome.storage.local.get({ hints: {} }),
  ]);
  const migrated = migrateHints({ auto, hints });
  if (migrated.changed) await chrome.storage.local.set({ hints: migrated.hints });
  await chrome.storage.local.remove('auto');
  await chrome.storage.sync.set({ [SCRIPT_VERSION_KEY]: SETTINGS_VERSION });
}

/** 把任意 CSS 颜色转成 sRGB；oklch()、color() 这类交给浏览器自己算。 */
let colorCanvas = null;
function toRgba(value) {
  const parsed = parseColor(value);
  if (parsed) return parsed;
  if (typeof value !== 'string' || value.trim() === '') return null;
  try {
    colorCanvas ??= new OffscreenCanvas(1, 1);
    const context = colorCanvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = '#010203';
    context.fillStyle = value;
    if (context.fillStyle === '#010203' && value.trim().toLowerCase() !== '#010203') return null;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    return { r, g, b, a: a / 255 };
  } catch {
    return null;
  }
}

async function updateBadge(tabId, { mode, reason }) {
  const text = mode === 'off' ? (reason === 'master-off' ? 'OFF' : '') : 'ON';
  try {
    await chrome.action.setBadgeText({ tabId, text });
    if (text !== '') {
      await chrome.action.setBadgeBackgroundColor({ tabId, color: mode === 'on' ? ON_COLOR : OFF_COLOR });
    }
  } catch {
    // 标签页已关闭
  }
}

async function refreshTab(tabId, url) {
  const { masterEnabled, hints } = await readState();
  const state = prepaintState({
    masterEnabled,
    site: normalizeSite(url ?? ''),
    path: pathPrefix(url ?? ''),
    hints,
  });
  await updateBadge(tabId, state);
}

async function refreshOpenTabs() {
  const tabs = await chrome.tabs.query({});
  const { masterEnabled, hints } = await readState();
  await Promise.all(
    tabs
      .filter((tab) => typeof tab.id === 'number')
      .map((tab) =>
        updateBadge(
          tab.id,
          prepaintState({
            masterEnabled,
            site: normalizeSite(tab.url ?? ''),
            path: pathPrefix(tab.url ?? ''),
            hints,
          }),
        ),
      ),
  );
}

async function handleJudge(message, sender) {
  const { masterEnabled, hints } = await readState();
  if (!masterEnabled) return { verdict: null, confidence: 'low', reason: 'master-off' };

  const href = message.href || sender.tab?.url || '';
  const site = normalizeSite(href);
  const path = pathPrefix(href);

  const luminances = (message.colors ?? [])
    .map(toRgba)
    .filter(Boolean)
    .map(relativeLuminance);
  const textColor = toRgba(message.textColor);
  const verdict = surfaceVerdict({
    luminances,
    textLuminance: textColor ? relativeLuminance(textColor) : null,
    colorScheme: message.colorScheme ?? '',
    metaColorScheme: message.metaColorScheme ?? '',
    markers: message.markers ?? [],
  });

  // 只认同一文档连续两次一致的明确结论，避免把加载遮罩、全屏弹窗写成站点结论。
  if (site && verdict.confidence === 'high') {
    const tabId = sender.tab?.id ?? -1;
    const key = message.docId ? `${tabId}:${message.docId}` : tabId;
    const previous = lastVerdicts.get(key);
    if (previous && previous.href === href && previous.mode === verdict.mode) {
      const observed = recordObservation({ hints, site, path, mode: verdict.mode });
      if (observed.changed) await chrome.storage.local.set({ hints: observed.hints });
    }
    lastVerdicts.set(key, { href, mode: verdict.mode });
    if (lastVerdicts.size > 200) lastVerdicts.delete(lastVerdicts.keys().next().value);
  }

  return { verdict: verdict.mode, confidence: verdict.confidence, reason: verdict.reason };
}

async function handleForget({ href }) {
  const site = normalizeSite(href ?? '');
  if (!site) return { ok: false };

  const { hints } = await readState();
  if (!hints[site]) return { ok: true, changed: false };

  const next = { ...hints };
  delete next[site];
  await chrome.storage.local.set({ hints: next });
  return { ok: true, changed: true };
}

function handleBadge(message, sender) {
  if (typeof sender.tab?.id !== 'number') return { ok: false };
  const state =
    message.verdict === 'master-off'
      ? { mode: 'off', reason: 'master-off' }
      : message.verdict === 'dark'
        ? { mode: 'off', reason: 'hint-dark' }
        : { mode: 'on', reason: 'applied' };
  void updateBadge(sender.tab.id, state);
  return { ok: true };
}

ensureMigrated().catch(() => {});

chrome.runtime.onInstalled.addListener(() => {
  ensureMigrated().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  ensureMigrated().catch(() => {});
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return;
  await refreshTab(tabId, tab.url);
});

chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (!info.url && info.status !== 'complete') return;
  await refreshTab(tabId, tab.url);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  const prefix = `${tabId}:`;
  for (const key of lastVerdicts.keys()) {
    if (key === tabId || (typeof key === 'string' && key.startsWith(prefix))) lastVerdicts.delete(key);
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes.masterEnabled) {
    void refreshOpenTabs().catch(() => {});
  }
  if (area === 'local' && changes.hints) {
    void refreshOpenTabs().catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'judge') {
    handleJudge(message, sender)
      .then(sendResponse)
      .catch(() => sendResponse({ verdict: null, confidence: 'low', reason: 'error' }));
    return true;
  }
  if (message?.type === 'forget') {
    handleForget(message)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === 'badge') {
    handleBadge(message, sender);
    sendResponse({ ok: true });
    return false;
  }
  return false;
});
