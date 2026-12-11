# Dark（浏览器深色模式扩展）

一个 Chrome / Edge 扩展：默认把所有网页变暗，本身已是深色的站点自动跳过。本文件只定义这个上下文里特有的词，不含实现细节。

## 站点

**Site**:
一个网页的归属单位，取 hostname 并归一化——小写、去端口、去掉开头的 `www.`。`www.example.com` 与 `example.com` 是同一个 **Site**，`mail.example.com` 与 `example.com` 是两个。
_Avoid_: 域名, domain, origin, 网站

**Master Switch**:
扩展唯一的开关。关闭时任何 **Site** 都不施加暗化，注册表整份撤下。
_Avoid_: 全局开关（仅文案可用）, global toggle

**Auto Rule**:
**Auto-Skip** 对某个 **Site** 得出的"它本身就是深色"这一结论，仅存本机，用来在下次访问时提前把它排除。**Site** 身上唯一会留下的状态就是它。
_Avoid_: 缓存, cache, 白名单

## 暗化手段

**Inversion Filter**:
作用在文档根元素上、把整页反色再旋回色相的 CSS 滤镜。它是本扩展唯一把浅色页面变暗的手段。
_Avoid_: 深色主题, dark theme, night mode

**Media Re-inversion**:
在 **Inversion Filter** 覆盖范围内，对图片、视频、iframe、canvas 再套一次同样的滤镜，抵消反色、恢复本来颜色。
_Avoid_: 图片修复, image fix

**Auto-Skip**:
页面加载早期取证据（`color-scheme`、`body`/`html` 底色、视口采样到的容器底色）、判断该 **Site** 本身是否为深色的探测。判定为深色时不施加 **Inversion Filter**，并写入 **Auto Rule**。
_Avoid_: 识别, detection, dark check

## 加载时序

**Pre-registration**:
后台在安装、启动与 **Auto Rule** 变化时，把"哪些 **Site** 注入哪份样式"提前登记进浏览器的动作。它让 **Inversion Filter** 在首帧之前就位。
_Avoid_: 动态注入, dynamic injection

**Flash**:
**Inversion Filter** 晚于浏览器首帧生效时，用户先看到原始浅色页面、再变暗的现象。**Pre-registration** 的唯一目的就是消除它。
_Avoid_: 白闪, flicker
