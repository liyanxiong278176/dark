import test from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeSite,
  pathPrefix,
  parseColor,
  relativeLuminance,
  surfaceVerdict,
  prepaintState,
  recordObservation,
  migrateHints,
  DARK_LUMINANCE_THRESHOLD,
  LIGHT_LUMINANCE_THRESHOLD,
  SURFACE_MAJORITY,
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

test('pathPrefix 取路径第一段', async (t) => {
  const cases = [
    ['https://modelscope.cn/', '/'],
    ['https://modelscope.cn/models/Qwen/Qwen3-8B', '/models'],
    ['https://modelscope.cn/docs?from=home', '/docs'],
    ['https://i.chaoxing.com/base?ws=1&t=1', '/base'],
    ['http://localhost:5173/a/b', '/a'],
    ['file:///C:/index.html', null],
    ['', null],
    [null, null],
  ];
  for (const [input, expected] of cases) {
    await t.test(String(input), () => {
      assert.equal(pathPrefix(input), expected);
    });
  }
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

test('阈值与多数线是设计里写下的数', () => {
  assert.equal(DARK_LUMINANCE_THRESHOLD, 0.35);
  assert.equal(LIGHT_LUMINANCE_THRESHOLD, 0.6);
  assert.equal(SURFACE_MAJORITY, 0.6);
});

test('surfaceVerdict 用多数表面裁定', async (t) => {
  const dark = Array(12).fill(0.01);
  const light = Array(12).fill(1);
  const cases = [
    ['整屏深色判深色', { luminances: dark }, { mode: 'dark', confidence: 'high', reason: 'surface-dark' }],
    [
      '白底上一条深导航仍判浅色',
      { luminances: [0.01, ...Array(11).fill(1)] },
      { mode: 'light', confidence: 'high', reason: 'surface-light' },
    ],
    [
      '深色页中间一张白卡片仍判深色',
      { luminances: [1, ...Array(11).fill(0.01)] },
      { mode: 'dark', confidence: 'high', reason: 'surface-dark' },
    ],
    [
      '灰区用浅色正文判深色',
      { luminances: [...Array(6).fill(0.5), ...Array(6).fill(0.45)], textLuminance: 0.9 },
      { mode: 'dark', confidence: 'low', reason: 'polarity-dark' },
    ],
    [
      '灰区用深色正文判浅色',
      { luminances: [...Array(6).fill(0.5), ...Array(6).fill(0.45)], textLuminance: 0.05 },
      { mode: 'light', confidence: 'low', reason: 'polarity-light' },
    ],
    ['没有采样时认 color-scheme', { colorScheme: 'dark' }, { mode: 'dark', confidence: 'low', reason: 'declaration-dark' }],
    ['meta 声明也算', { metaColorScheme: 'dark' }, { mode: 'dark', confidence: 'low', reason: 'declaration-dark' }],
    ['light dark 双选不算深色', { colorScheme: 'light dark' }, { mode: 'light', confidence: 'low', reason: 'default-light' }],
    ['主题标记算深色', { markers: ['class-dark'] }, { mode: 'dark', confidence: 'low', reason: 'declaration-dark' }],
    ['完全没有证据时默认变暗', {}, { mode: 'light', confidence: 'low', reason: 'default-light' }],
  ];
  for (const [name, input, expected] of cases) {
    await t.test(name, () => {
      assert.deepEqual(surfaceVerdict(input), expected);
    });
  }

  await t.test('非法亮度被忽略', () => {
    assert.deepEqual(surfaceVerdict({ luminances: [null, undefined, NaN, 0.01, 0.01] }), {
      mode: 'light',
      confidence: 'low',
      reason: 'default-light',
    });
  });

  await t.test('有效采样不足四个时不算多数', () => {
    assert.deepEqual(surfaceVerdict({ luminances: [0.01, 0.01, 0.01] }), {
      mode: 'light',
      confidence: 'low',
      reason: 'default-light',
    });
  });

  await t.test('四个深色采样就够多数线', () => {
    assert.deepEqual(surfaceVerdict({ luminances: [0.01, 0.01, 0.01, 0.01] }), {
      mode: 'dark',
      confidence: 'high',
      reason: 'surface-dark',
    });
  });
});

test('prepaintState 只决定首帧', async (t) => {
  const hints = {
    'modelscope.cn': { mode: 'light', exceptions: { '/models': 'dark' } },
    'github.com': { mode: 'dark', exceptions: {} },
  };
  const cases = [
    ['总开关关闭压过一切', { masterEnabled: false, site: 'github.com', path: '/', hints }, { site: 'github.com', path: '/', mode: 'off', reason: 'master-off' }],
    ['站点提示深色则跳过', { masterEnabled: true, site: 'github.com', path: '/', hints }, { site: 'github.com', path: '/', mode: 'off', reason: 'hint-dark' }],
    ['站点提示浅色则变暗', { masterEnabled: true, site: 'modelscope.cn', path: '/', hints }, { site: 'modelscope.cn', path: '/', mode: 'on', reason: 'hint-light' }],
    ['路径例外压过站点提示', { masterEnabled: true, site: 'modelscope.cn', path: '/models', hints }, { site: 'modelscope.cn', path: '/models', mode: 'off', reason: 'path-exception' }],
    ['没有记录时默认变暗', { masterEnabled: true, site: 'example.com', path: '/', hints }, { site: 'example.com', path: '/', mode: 'on', reason: 'default' }],
    ['拿不到站点也不炸', { masterEnabled: true, site: null, path: null, hints }, { site: null, path: null, mode: 'on', reason: 'default' }],
  ];
  for (const [name, input, expected] of cases) {
    await t.test(name, () => {
      assert.deepEqual(prepaintState(input), expected);
    });
  }
});

test('recordObservation 学习提示与路径例外', async (t) => {
  await t.test('第一次观察写入站点提示', () => {
    assert.deepEqual(recordObservation({ hints: {}, site: 'a.com', path: '/', mode: 'dark' }), {
      hints: { 'a.com': { mode: 'dark', exceptions: {} } },
      changed: true,
    });
  });

  await t.test('与提示一致时不写', () => {
    const hints = { 'a.com': { mode: 'dark', exceptions: {} } };
    assert.deepEqual(recordObservation({ hints, site: 'a.com', path: '/', mode: 'dark' }), { hints, changed: false });
  });

  await t.test('与提示相反时写路径例外', () => {
    const hints = { 'a.com': { mode: 'light', exceptions: {} } };
    assert.deepEqual(recordObservation({ hints, site: 'a.com', path: '/models', mode: 'dark' }), {
      hints: { 'a.com': { mode: 'light', exceptions: { '/models': 'dark' } } },
      changed: true,
    });
  });

  await t.test('同一条例外重复出现不写', () => {
    const hints = { 'a.com': { mode: 'light', exceptions: { '/models': 'dark' } } };
    assert.deepEqual(recordObservation({ hints, site: 'a.com', path: '/models', mode: 'dark' }), { hints, changed: false });
  });

  await t.test('提示重新一致时删掉过期例外', () => {
    const hints = { 'a.com': { mode: 'dark', exceptions: { '/models': 'light' } } };
    assert.deepEqual(recordObservation({ hints, site: 'a.com', path: '/models', mode: 'dark' }), {
      hints: { 'a.com': { mode: 'dark', exceptions: {} } },
      changed: true,
    });
  });

  await t.test('三条同向例外把站点提示翻过来', () => {
    const hints = { 'a.com': { mode: 'light', exceptions: { '/models': 'dark', '/docs': 'dark' } } };
    assert.deepEqual(recordObservation({ hints, site: 'a.com', path: '/studios', mode: 'dark' }), {
      hints: { 'a.com': { mode: 'dark', exceptions: {} } },
      changed: true,
    });
  });

  await t.test('方向不一致的例外不翻', () => {
    const hints = { 'a.com': { mode: 'light', exceptions: { '/models': 'dark', '/docs': 'light' } } };
    const result = recordObservation({ hints, site: 'a.com', path: '/studios', mode: 'dark' });
    assert.equal(result.hints['a.com'].mode, 'light');
    assert.deepEqual(result.hints['a.com'].exceptions, { '/models': 'dark', '/docs': 'light', '/studios': 'dark' });
  });

  await t.test('拿不到站点或非法模式时不动', () => {
    const hints = {};
    assert.deepEqual(recordObservation({ hints, site: null, path: '/', mode: 'dark' }), { hints, changed: false });
    assert.deepEqual(recordObservation({ hints, site: 'a.com', path: '/', mode: 'weird' }), { hints, changed: false });
  });
});

test('migrateHints 把 v1 的 auto 转成提示', async (t) => {
  await t.test('auto 转成深色提示', () => {
    assert.deepEqual(migrateHints({ auto: { 'a.com': true }, hints: {} }), {
      hints: { 'a.com': { mode: 'dark', exceptions: {} } },
      changed: true,
    });
  });

  await t.test('已有提示不被覆盖', () => {
    const hints = { 'a.com': { mode: 'light', exceptions: {} } };
    assert.deepEqual(migrateHints({ auto: { 'a.com': true }, hints }), { hints, changed: false });
  });

  await t.test('空 auto 不动', () => {
    assert.deepEqual(migrateHints({ auto: {}, hints: {} }), { hints: {}, changed: false });
  });

  await t.test('缺参数也不炸', () => {
    assert.deepEqual(migrateHints(), { hints: {}, changed: false });
  });
});
