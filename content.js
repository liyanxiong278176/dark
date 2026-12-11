/*
 * 在 document_start 抢先打标记，让 dark.css 里的规则在首帧就成立。
 * 每一层 frame 都自己变暗（各自给 html 打标记），因为只要多一层文档就少一层反色。
 */
const ATTR = 'data-darkext';
const FRAME_ATTR = 'data-darkext-frame';
const BRIDGE = '__darkextBridge';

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

/*
 * 父层要不要替某个 iframe 抵消反色，取决于这个子框架自己有没有变暗。
 * 子框架变暗后会喊一声，父层凭 contentWindow 认领它，给它打上 data-darkext-frame，
 * CSS 里只对带这个标记的 iframe 做抵消。
 * 没跑起来脚本的框架（srcdoc、沙箱、about:blank 之类）不会喊，
 * 于是不抵消、由父层那层反色把它一起带暗，不会再白一块。
 */
function bridge() {
  if (window[BRIDGE]) {
    if (window.top !== window) hello();
    return;
  }
  window[BRIDGE] = true;

  if (window.top === window) {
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
  } else {
    hello();
    // 父层的监听一般已经就位，这里再补两次，避免时序问题
    document.addEventListener('DOMContentLoaded', hello, { once: true });
    window.addEventListener('load', hello, { once: true });
  }
}

function hello() {
  try {
    window.parent.postMessage({ type: 'darkext-frame' }, '*');
  } catch {
    // 父层已被替换或访问受限，忽略
  }
}

mark();
bridge();

// 只有顶层文档负责判定；子 frame 只负责变暗。
if (window.top === window) {
  const ready = () =>
    document.readyState === 'loading'
      ? new Promise((resolve) => document.addEventListener('DOMContentLoaded', resolve, { once: true }))
      : Promise.resolve();

  /*
   * 采样当前这一帧真实涂上的颜色：
   * html/body 常常是透明，颜色画在更深的容器上（ModelScope 就是这样），
   * 所以在视口里挑几个点，从最上层元素往上找第一个不透明的背景。
   */
  const sample = () => {
    const background = (element) => (element ? getComputedStyle(element).backgroundColor : null);
    const points = [
      [window.innerWidth / 2, window.innerHeight / 2],
      [Math.max(1, window.innerWidth / 2), 8],
      [window.innerWidth / 2, Math.max(1, window.innerHeight - 8)],
    ];
    const samples = [];
    for (const [x, y] of points) {
      let element = document.elementFromPoint(x, y);
      while (element) {
        const color = background(element);
        if (color && !/,\s*0\)$/.test(color) && color !== 'transparent') {
          samples.push(color);
          break;
        }
        element = element.parentElement;
      }
    }
    return {
      href: location.href,
      body: background(document.body),
      html: background(document.documentElement),
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
      samples,
    };
  };

  const detect = async () => {
    try {
      const result = await chrome.runtime.sendMessage({ type: 'detect', ...sample() });
      if (result?.dark) document.documentElement?.removeAttribute(ATTR);
    } catch {
      // 后台还没醒或扩展刚更新，下一次加载会重新判断
    }
  };

  ready().then(detect);

  /*
   * 首屏才有的判定拿不到后上色的站（主题在 hydration 之后才生效），
   * 所以页面加载完成、再等一会儿各复查一次；只要有一次认定深色就撤销反色。
   */
  window.addEventListener(
    'load',
    () => {
      void detect();
      setTimeout(() => void detect(), 1500);
    },
    { once: true },
  );
}
