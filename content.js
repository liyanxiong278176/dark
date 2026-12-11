/*
 * 在 document_start 抢先打标记，让 dark.css 里的规则在首帧就成立。
 * 每一层 frame 都要打：父层的反色会被 iframe 上的二次反转抵消，只有子层自己再反一次才变暗。
 */
const ATTR = 'data-darkext';

function mark() {
  const root = document.documentElement;
  if (root) {
    root.setAttribute(ATTR, 'on');
    return;
  }
  // 极少数情况下 document_start 时 html 还没建好，等它出现。
  const observer = new MutationObserver(() => {
    if (document.documentElement) {
      document.documentElement.setAttribute(ATTR, 'on');
      observer.disconnect();
    }
  });
  observer.observe(document, { childList: true });
}

mark();

// 只有顶层文档负责判定；子 frame 只负责变暗。
if (window.top === window) {
  const ready = () =>
    document.readyState === 'loading'
      ? new Promise((resolve) => document.addEventListener('DOMContentLoaded', resolve, { once: true }))
      : Promise.resolve();

  ready().then(async () => {
    try {
      const background = (element) => (element ? getComputedStyle(element).backgroundColor : null);
      const result = await chrome.runtime.sendMessage({
        type: 'detect',
        href: location.href,
        body: background(document.body),
        html: background(document.documentElement),
      });
      if (result?.dark) document.documentElement?.removeAttribute(ATTR);
    } catch {
      // 后台还没醒或扩展刚更新，下一次加载会重新判断
    }
  });
}
