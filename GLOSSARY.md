# Dark（浏览器深色模式扩展）

一个 Chrome / Edge 扩展：默认把所有网页变暗，本身已是深色的站点自动跳过。本文件只定义这个上下文里特有的词，不含实现细节。

## 站点

**Site**:
一个网页的归属单位，取 hostname 并归一化——小写、去端口、去掉开头的 `www.`。`www.example.com` 与 `example.com` 是同一个 **Site**，`mail.example.com` 与 `example.com` 是两个。
_Avoid_: 域名, domain, origin, 网站

**Master Switch**:
扩展唯一的开关。关闭时任何 **Site** 都不施加暗化。
_Avoid_: 全局开关（仅文案可用）, global toggle

**Dark Hint**:
对某个 **Site** 上次观察到的明暗结论，只用来决定首帧要不要先跳过；它不构成判决，下一次取证可以推翻它。
_Avoid_: Auto Rule, 缓存, cache, 白名单

**Path Exception**:
**Dark Hint** 与某条路径的实测相反时，单独为该路径记下的结论。路径按第一段取，只影响预判。
_Avoid_: 站点例外, 名单

## 暗化手段

**Inversion Filter**:
作用在文档根元素上、把整页反色再旋回色相的 CSS 滤镜。它是本扩展唯一把浅色页面变暗的手段。
_Avoid_: 深色主题, dark theme, night mode

**Media Re-inversion**:
在 **Inversion Filter** 覆盖范围内，对图片、视频、iframe、canvas 再套一次同样的滤镜，抵消反色、恢复本来颜色。
_Avoid_: 图片修复, image fix

## 判定

**Auto-Skip**:
在每个文档里判断它本身是不是深色，并据此决定是否施加 **Inversion Filter**；结论可以被后续证据推翻。
_Avoid_: 识别, detection, dark check

**Surface**:
页面在视口里实际涂上的底色。`html` / `body` 透明时由更深的可见容器决定，按采样点占多数取。
_Avoid_: 背景色, background

**Polarity**:
**Surface** 与正文色的明暗关系：深底浅字，或浅底深字。用来给 **Surface** 的判定作旁证。
_Avoid_: 对比度, contrast

## 加载时序

**Pre-registration**:
让 **Inversion Filter** 在首帧之前就位的那一步。
_Avoid_: 动态注入, dynamic injection

**Flash**:
**Inversion Filter** 晚于浏览器首帧生效时，用户先看到原始浅色页面、再变暗的现象。**Pre-registration** 的唯一目的就是消除它。
_Avoid_: 白闪, flicker
