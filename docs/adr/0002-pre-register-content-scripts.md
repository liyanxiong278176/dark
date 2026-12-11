# 用 registerContentScripts 预注册，而不是声明式注入

在 `manifest.json` 里声明 content script 是最直白的做法，但脚本必须异步读一次存储才知道该不该变暗，这段等待足以让浏览器先画出浅色页面（**Flash**）。因此改由后台用 `chrome.scripting.registerContentScripts` 登记一份 `matches: <all_urls>`、`excludeMatches: 已被 Auto-Skip 判为深色的 Site`、`runAt: document_start` 的脚本，让浏览器在首帧之前就知道要注入什么。登记结果跨浏览器重启保留；**Master Switch** 关闭时整份注册撤下，不留空转脚本；**Auto Rule** 变化时用 `updateContentScripts` 更新。

## Considered Options

- **静态 content script + 先注入后判断**：代码最少，但白闪必现，慢机器上尤其明显。
- **background 监听 `webNavigation.onCommitted` 后 `insertCSS`**：仍要等 service worker 唤醒，比首帧晚，白闪只是变小。

## Consequences

- 后台多了一份职责：把 **Auto Rule** 翻译成浏览器注册表，且必须在 `onInstalled`、`onStartup` 和每次 **Auto Rule** 变化后各跑一次。
- 第一次访问一个尚未判定为深色的站点仍会闪一次，探测写入 **Auto Rule** 之后才干净。
