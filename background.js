import {
  normalizeSite,
  darkeningState,
  buildMatchPatterns,
  isDarkPage,
} from './core/rules.js';

const SCRIPT_ID = 'dark';
const STYLE_FILE = 'dark.css';
const SETTINGS_VERSION = 1;
const ON_COLOR = '#1f9d55';
const OFF_COLOR = '#6b7280';

async function readState() {
  const { masterEnabled = true } = await chrome.storage.sync.get({ masterEnabled: true });
  const { auto = {} } = await chrome.storage.local.get({ auto: {} });
  return { masterEnabled, auto };
}

/** 给 sync 里的设置打一个版本号，键格式将来变了才有迁移的依据。 */
async function ensureSettingsVersion() {
  const { version = 0 } = await chrome.storage.sync.get({ version: 0 });
  if (version !== SETTINGS_VERSION) {
    await chrome.storage.sync.set({ version: SETTINGS_VERSION });
  }
}

async function stateFor(url) {
  const { masterEnabled, auto } = await readState();
  return darkeningState({ masterEnabled, site: normalizeSite(url ?? ''), auto });
}

// 安装、启动、开关、判定几乎会同时触发注册，串成一条队列，避免 ID 冲突。
let syncChain = Promise.resolve();

/** 把 Auto Rule 翻译成浏览器注册表；总开关关闭时整份撤下。 */
function syncRegistration() {
  syncChain = syncChain.then(syncRegistrationNow, syncRegistrationNow);
  return syncChain;
}

async function syncRegistrationNow() {
  try {
    const { masterEnabled, auto } = await readState();
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });

    // 整份先撤再登记：updateContentScripts 对“省略的字段”是否恢复默认值，各版本行为不够确定，
    // 而排除名单一旦残留，重新检测就再也救不回那个站点。
    if (existing.length > 0) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
    if (!masterEnabled) return;

    const definition = {
      id: SCRIPT_ID,
      matches: ['<all_urls>'],
      js: ['content.js'],
      css: [STYLE_FILE],
      runAt: 'document_start',
      allFrames: true,
      // about:blank / srcdoc 这类没有自己地址的框架也注入，否则它只能靠外层反色兜底
      matchOriginAsFallback: true,
      persistAcrossSessions: true,
    };
    const excludeMatches = buildMatchPatterns(Object.keys(auto));
    if (excludeMatches.length > 0) definition.excludeMatches = excludeMatches;

    await chrome.scripting.registerContentScripts([definition]);
  } catch (error) {
    console.warn('[dark] 同步注册表失败', error);
  }
}

// 这两个函数会被序列化注入页面，不能引用外部作用域。
function markDark() {
  const FRAME_ATTR = 'data-darkext-frame';
  const BRIDGE = '__darkextBridge';
  document.documentElement?.setAttribute('data-darkext', 'on');

  if (window.top !== window) {
    const hello = () => {
      try {
        window.parent.postMessage({ type: 'darkext-frame' }, '*');
      } catch {
        // 父层已不可达
      }
    };
    hello();
    setTimeout(hello, 300);
    setTimeout(hello, 1000);
    return;
  }

  // 顶层：认领喊过话的子框架，只有它们才需要抵消外层反色
  if (window[BRIDGE]) return;
  window[BRIDGE] = true;
  window.addEventListener(
    'message',
    (event) => {
      if (event.data?.type !== 'darkext-frame') return;
      for (const frame of document.querySelectorAll('iframe, frame')) {
        if (frame.contentWindow === event.source) {
          frame.setAttribute(FRAME_ATTR, 'on');
          return;
        }
      }
    },
    true,
  );
}

function unmarkDark() {
  document.documentElement?.removeAttribute('data-darkext');
  for (const frame of document.querySelectorAll('iframe, frame')) {
    frame.removeAttribute('data-darkext-frame');
  }
}

async function applyToTab(tabId, shouldDarken) {
  try {
    if (shouldDarken) {
      await chrome.scripting.insertCSS({ target: { tabId, allFrames: true }, files: [STYLE_FILE] });
      await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: markDark });
    } else {
      await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: unmarkDark });
      await chrome.scripting.removeCSS({ target: { tabId, allFrames: true }, files: [STYLE_FILE] });
    }
  } catch {
    // chrome://、扩展页、商店页等不可注入的页面，忽略
  }
}

async function updateBadge(tabId, state) {
  const text = state.mode === 'on' ? 'ON' : state.reason === 'master-off' ? 'OFF' : '';
  try {
    await chrome.action.setBadgeText({ tabId, text });
    if (text !== '') {
      await chrome.action.setBadgeBackgroundColor({
        tabId,
        color: state.mode === 'on' ? ON_COLOR : OFF_COLOR,
      });
    }
  } catch {
    // 标签页已关闭
  }
}

/** 遍历已打开的标签页，把当前状态补上去。 */
async function refreshOpenTabs({ applyStyles }) {
  const { masterEnabled, auto } = await readState();
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (typeof tab.id !== 'number') continue;
    const state = darkeningState({ masterEnabled, site: normalizeSite(tab.url ?? ''), auto });
    await updateBadge(tab.id, state);
    if (applyStyles) await applyToTab(tab.id, state.mode === 'on');
  }
}

async function bootstrap() {
  await syncRegistration();
  await refreshOpenTabs({ applyStyles: false });
}

async function handleDetect({ href, body, html, colorScheme, samples }, sender) {
  const site = normalizeSite(href ?? '');
  if (!site) return { dark: false };
  if (!isDarkPage({ body, html, colorScheme, samples })) return { dark: false };

  const { auto = {} } = await chrome.storage.local.get({ auto: {} });
  if (!Object.prototype.hasOwnProperty.call(auto, site)) {
    await chrome.storage.local.set({ auto: { ...auto, [site]: true } });
    await syncRegistration();
  }
  if (sender.tab?.id != null) {
    await updateBadge(sender.tab.id, darkeningState({ masterEnabled: true, site, auto: { [site]: true } }));
  }
  return { dark: true };
}

async function handleRedetect({ tabId, href }) {
  const site = normalizeSite(href ?? '');
  if (site) {
    const { auto = {} } = await chrome.storage.local.get({ auto: {} });
    if (Object.prototype.hasOwnProperty.call(auto, site)) {
      const next = { ...auto };
      delete next[site];
      await chrome.storage.local.set({ auto: next });
    }
    await syncRegistration();
  }
  if (typeof tabId === 'number') await chrome.tabs.reload(tabId);
  return { ok: true };
}

chrome.runtime.onInstalled.addListener(() => {
  void (async () => {
    await ensureSettingsVersion();
    await bootstrap();
  })();
});

chrome.runtime.onStartup.addListener(() => {
  void bootstrap();
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return;
  await updateBadge(tabId, await stateFor(tab.url));
});

chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (!info.url && info.status !== 'complete') return;
  await updateBadge(tabId, await stateFor(tab.url));
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes.masterEnabled) {
    void (async () => {
      await syncRegistration();
      await refreshOpenTabs({ applyStyles: true });
    })();
  }
  if (area === 'local' && changes.auto) {
    void refreshOpenTabs({ applyStyles: false });
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'detect') {
    handleDetect(message, sender)
      .then(sendResponse)
      .catch(() => sendResponse({ dark: false }));
    return true;
  }
  if (message?.type === 'redetect') {
    handleRedetect(message)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  return false;
});
