import { normalizeSite, pathPrefix, prepaintState } from '../core/rules.js';

const els = {
  site: document.getElementById('site'),
  master: document.getElementById('master'),
  status: document.getElementById('status'),
  redetect: document.getElementById('redetect'),
};

let tab = null;

async function readState() {
  const [{ masterEnabled = true }, { hints = {} }] = await Promise.all([
    chrome.storage.sync.get({ masterEnabled: true }),
    chrome.storage.local.get({ hints: {} }),
  ]);
  return { masterEnabled, hints };
}

function describe({ masterEnabled, site, prepaint, content }) {
  if (!site) return { text: '此页面不适用', reason: 'unsupported' };
  if (!masterEnabled) return { text: '总开关已关闭，所有站点保持原样', reason: 'master-off' };
  if (prepaint.reason === 'path-exception') {
    return {
      text: prepaint.mode === 'on' ? '本页按路径例外处理：已应用深色' : '本页按路径例外处理：已跳过',
      reason: 'path-exception',
    };
  }
  if (content?.verdict === 'dark') return { text: '本页自身是深色，已跳过', reason: 'dark-page' };
  if (content?.verdict === 'light') return { text: '已应用深色', reason: 'applied' };
  if (prepaint.reason === 'hint-dark') return { text: '此站点上次判定为深色，正在复核', reason: 'hint-dark' };
  if (prepaint.reason === 'hint-light') return { text: '此站点上次判定为浅色，正在复核', reason: 'hint-light' };
  return { text: '首次访问，正在判定', reason: 'default' };
}

async function render() {
  const { masterEnabled, hints } = await readState();
  const site = normalizeSite(tab?.url ?? '');
  const path = pathPrefix(tab?.url ?? '');
  const prepaint = prepaintState({ masterEnabled, site, path, hints });

  let content = null;
  if (typeof tab?.id === 'number' && site) {
    try {
      content = await chrome.tabs.sendMessage(tab.id, { type: 'get-state' }, { frameId: 0 });
    } catch {
      // 页面还没注入内容脚本
    }
  }

  const state = describe({ masterEnabled, site, prepaint, content });
  els.site.textContent = site ?? '此页面不适用';
  els.master.checked = masterEnabled;
  els.status.textContent = state.text;
  els.status.dataset.reason = state.reason;
  els.redetect.disabled = !masterEnabled || !site;
  els.redetect.textContent = '重新检测本页';
}

async function init() {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  tab = active ?? null;
  await render();
}

els.master.addEventListener('change', async () => {
  await chrome.storage.sync.set({ masterEnabled: els.master.checked });
  await render();
});

els.redetect.addEventListener('click', async () => {
  if (typeof tab?.id !== 'number') return;
  els.redetect.disabled = true;
  els.redetect.textContent = '检测中…';
  await chrome.runtime.sendMessage({ type: 'forget', href: tab.url ?? '' });
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'rejudge' }, { frameId: 0 });
  } catch {
    // 页面还没注入内容脚本
  }
  await render();
});

chrome.storage.onChanged.addListener(() => {
  void render();
});

void init();
