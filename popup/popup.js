import { normalizeSite, darkeningState } from '../core/rules.js';

const els = {
  site: document.getElementById('site'),
  master: document.getElementById('master'),
  status: document.getElementById('status'),
  redetect: document.getElementById('redetect'),
};

const STATUS_TEXT = {
  'master-off': '总开关已关闭，所有站点保持原样',
  'auto-dark': '此站点本身是深色，已跳过',
  applied: '已应用深色',
};

let tab = null;
let site = null;

async function readState() {
  const { masterEnabled = true } = await chrome.storage.sync.get({ masterEnabled: true });
  const { auto = {} } = await chrome.storage.local.get({ auto: {} });
  return { masterEnabled, auto };
}

async function render() {
  const { masterEnabled, auto } = await readState();
  const state = darkeningState({ masterEnabled, site, auto });

  els.site.textContent = site ?? '此页面不适用';
  els.master.checked = masterEnabled;
  els.status.textContent = STATUS_TEXT[state.reason] ?? '';
  els.status.dataset.reason = state.reason;
  els.redetect.disabled = !masterEnabled || !site;
}

async function init() {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  tab = active ?? null;
  site = normalizeSite(tab?.url ?? '');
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
  await chrome.runtime.sendMessage({ type: 'redetect', tabId: tab.id, href: tab.url ?? '' });
});

chrome.storage.onChanged.addListener(() => {
  void render();
});

void init();
