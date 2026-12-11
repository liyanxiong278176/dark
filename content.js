/*
 * 在 document_start 抢先打标记，让 dark.css 里的规则在首帧就成立。
 * 跑在 iframe 里会形成二次反色，所以只在顶层文档工作。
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

if (window.top === window) {
  mark();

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
