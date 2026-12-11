import test from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeSite,
  darkeningState,
  buildMatchPatterns,
  parseColor,
  relativeLuminance,
  isDarkBackground,
  DARK_LUMINANCE_THRESHOLD,
} from './rules.js';

test('normalizeSite 归一化', async (t) => {
  const cases = [
    ['https://example.com/a/b?c=1', 'example.com'],
    ['https://www.example.com', 'example.com'],
    ['http://WWW.Example.COM:8080/x', 'example.com'],
    ['https://mail.example.com', 'mail.example.com'],
    ['https://example.com:443', 'example.com'],
    ['http://127.0.0.1:3000', '127.0.0.1'],
    ['http://localhost:5173/', 'localhost'],
    ['https://例子.测试/', 'xn--fsqu00a.xn--0zwm56d'],
    ['file:///C:/Users/a/index.html', null],
    ['chrome://extensions', null],
    ['about:blank', null],
    ['', null],
    ['not a url', null],
    [null, null],
  ];
  for (const [input, expected] of cases) {
    await t.test(String(input), () => {
      assert.equal(normalizeSite(input), expected);
    });
  }
});

test('darkeningState 只有总开关与自动判定两个输入', async (t) => {
  const auto = { 'news.example.com': true };
  const cases = [
    ['总开关关闭时压过一切', { masterEnabled: false, site: 'news.example.com', auto }, { site: 'news.example.com', mode: 'off', reason: 'master-off' }],
    ['命中的自动判定关闭', { masterEnabled: true, site: 'news.example.com', auto }, { site: 'news.example.com', mode: 'off', reason: 'auto-dark' }],
    ['未命中的站点正常变暗', { masterEnabled: true, site: 'example.com', auto }, { site: 'example.com', mode: 'on', reason: 'applied' }],
    ['无缓存时正常变暗', { masterEnabled: true, site: 'example.com', auto: {} }, { site: 'example.com', mode: 'on', reason: 'applied' }],
    ['拿不到 Site 时仍按总开关走', { masterEnabled: true, site: null, auto }, { site: null, mode: 'on', reason: 'applied' }],
    ['总开关关闭时没有 Site 也不变暗', { masterEnabled: false, site: null, auto }, { site: null, mode: 'off', reason: 'master-off' }],
  ];
  for (const [name, input, expected] of cases) {
    await t.test(name, () => {
      assert.deepEqual(darkeningState(input), expected);
    });
  }
});

test('buildMatchPatterns 同时覆盖带 www 与不带 www', () => {
  assert.deepEqual(buildMatchPatterns(['example.com']), ['*://example.com/*', '*://www.example.com/*']);
  assert.deepEqual(buildMatchPatterns(['example.com', 'mail.example.com']), [
    '*://example.com/*',
    '*://www.example.com/*',
    '*://mail.example.com/*',
    '*://www.mail.example.com/*',
  ]);
  assert.deepEqual(buildMatchPatterns(['example.com', 'example.com']), ['*://example.com/*', '*://www.example.com/*']);
  assert.deepEqual(buildMatchPatterns(['localhost']), ['*://localhost/*']);
  assert.deepEqual(buildMatchPatterns(['127.0.0.1']), ['*://127.0.0.1/*']);
  assert.deepEqual(buildMatchPatterns([]), []);
  assert.deepEqual(buildMatchPatterns(), []);
  assert.deepEqual(buildMatchPatterns([null, '']), []);
});

test('parseColor 解析常见写法', async (t) => {
  const cases = [
    ['#fff', { r: 255, g: 255, b: 255, a: 1 }],
    ['#000000', { r: 0, g: 0, b: 0, a: 1 }],
    ['#121212', { r: 18, g: 18, b: 18, a: 1 }],
    ['#00000080', { r: 0, g: 0, b: 0, a: 128 / 255 }],
    ['rgb(18, 18, 18)', { r: 18, g: 18, b: 18, a: 1 }],
    ['rgba(0, 0, 0, 0)', { r: 0, g: 0, b: 0, a: 0 }],
    ['rgb(0 0 0 / 50%)', { r: 0, g: 0, b: 0, a: 0.5 }],
    ['rgba(255, 255, 255, 0.2)', { r: 255, g: 255, b: 255, a: 0.2 }],
    ['transparent', { r: 0, g: 0, b: 0, a: 0 }],
  ];
  for (const [input, expected] of cases) {
    await t.test(input, () => {
      assert.deepEqual(parseColor(input), expected);
    });
  }

  await t.test('非法输入返回 null', () => {
    for (const input of ['', 'not-a-color', '#12345', 'rgb(1,2)', null, undefined, 0]) {
      assert.equal(parseColor(input), null, String(input));
    }
  });
});

test('relativeLuminance 端点正确', () => {
  assert.equal(relativeLuminance({ r: 255, g: 255, b: 255 }), 1);
  assert.equal(relativeLuminance({ r: 0, g: 0, b: 0 }), 0);
  assert.ok(Math.abs(relativeLuminance({ r: 128, g: 128, b: 128 }) - 0.2159) < 0.001);
});

test('isDarkBackground 阈值与回退', async (t) => {
  const cases = [
    ['纯白背景算浅色', 'rgb(255, 255, 255)', null, false],
    ['纯黑背景算深色', 'rgb(0, 0, 0)', null, true],
    ['深灰算深色', '#121212', null, true],
    ['浅灰算浅色', '#f5f5f5', null, false],
    ['中灰 153 仍算深色', 'rgb(153, 153, 153)', null, true],
    ['中灰 170 已算浅色', 'rgb(170, 170, 170)', null, false],
    ['body 透明回退到深色 html', 'rgba(0, 0, 0, 0)', '#121212', true],
    ['body 透明回退到白色 html', 'rgba(0, 0, 0, 0)', 'rgb(255, 255, 255)', false],
    ['全透明视为浅色', 'rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)', false],
    ['拿不到颜色视为浅色', null, null, false],
    ['非法颜色视为浅色', 'not-a-color', null, false],
  ];
  for (const [name, body, html, expected] of cases) {
    await t.test(name, () => {
      assert.equal(isDarkBackground(body, html), expected);
    });
  }

  await t.test('阈值本身是 0.35', () => {
    assert.equal(DARK_LUMINANCE_THRESHOLD, 0.35);
  });
});
