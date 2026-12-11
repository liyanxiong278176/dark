# Dark — 逐文档判定（v2）

## Problem Statement

v1 把"这个站是深色"当成站点级的永久结论：判定一次、写成站点级记录（v1 的 **Auto Rule**）、从注册表整份排除，之后不再注入也不再复核。真实站点里这条路走不通：

- ModelScope 首页 `modelscope.cn` 是浅色（`color-scheme: light`，底色 `rgb(255,255,255)`），`/models/*` 与 `/docs` 是深色（`color-scheme: dark`，底色 `rgb(28,28,30)`，正文纯白）。
- 学习通 `i.chaoxing.com` 是门户，云盘 `/base` 是浅色——实测截图里整页保持原样、没有任何反色痕迹；同一域名下还有视频、考试这类可能整屏深色的应用。
- 用户改变站点的全局主题（GitHub 的设置项）时，站点级结论会一直停在旧值。

只要判错一次，页面就永远停在错误的一侧。这是"该变没变"和"不该变却翻白"的共同来源。

v1 的另一个盲点在同一层证据里：`resolveBackground` 取"第一个不透明色"，而采样点只有中心、上边缘、下边缘三个。白底页面顶部一条深导航会被当成整页底色；深色页面中心一张白卡片会让整页被反色。

## Solution

判定单位从 **Site** 降到顶层文档：每个顶层文档自己取证、自己承担结论，结论可以被下一次取证推翻。站点级只保留一条 **Dark Hint** 用于首帧预判，必要时补一条 **Path Exception**。样式与脚本静态注入所有页面，不再有注册表排除。子框架沿用 v1 的逐层反色与认领，不单独判定。

## 判定

### 证据阶梯

| 顺序 | 证据 | 取法 | 作用 |
| --- | --- | --- | --- |
| 1 | **Surface** | 视口网格采样，取占多数的底色 | 主证据 |
| 2 | **Polarity** | 正文计算色与 **Surface** 的明暗关系 | 主证据的旁证 |
| 3 | 文档声明 | `meta[name="color-scheme"]` 或根元素 `color-scheme` 精确为 `dark` | **Surface** 不明确时生效 |
| 4 | 主题标记 | 根节点上独立的 `dark` / `theme-dark` / `dark-theme` 类名，或 `data-theme="dark"`、`data-color-mode="dark"`、`html[dark]` | 同上，且不得与 **Polarity** 冲突 |
| 5 | 无证据 | 全透明、整页图片、canvas 应用 | 默认变暗 |

裁定规则：

- **Surface** 中 60% 以上的采样亮度 < 0.35 → 深色。
- **Surface** 中 60% 以上的采样亮度 > 0.6 → 浅色。
- 其余情况（灰底、明暗混合）先用 **Polarity** 裁决：正文色亮度 > 0.6 判深色，< 0.3 判浅色。
- **Polarity** 也给不出结论时，看声明与标记：给出深色 → 深色；否则变暗。
- 声明/标记与明确的 **Surface** 冲突时实测优先，声明与标记一律不采纳。
- 采样点落在 `img`、`video`、`canvas`、`picture` 上时，不把媒体自身当底色，继续沿父链找；仍找不到就按无证据处理。

### 采样

- 视口 4×3 网格，避开最外 8px。
- 每个点 `elementFromPoint`，沿父链找第一个 `alpha > 0` 的 `background-color`；跳过面积不足视口 15% 的 `fixed` / `sticky` 覆盖层（cookie 条、浮窗、客服气泡）。
- `getComputedStyle` 返回 `oklch()`、`color()` 这类写法时，用 1×1 canvas 回读成 sRGB 再算亮度。
- 亮度用 WCAG 相对亮度；投票按采样点等权，只看深/浅点占比。有效采样少于 4 个时不算多数，交给 **Polarity** 与声明。

### 首帧预判

`document_start` 先按"变暗"就位（和 v1 一致，浅色站是绝大多数），随后异步读提示：

1. **Master Switch** 关闭 → 撤销。
2. 当前路径命中 **Path Exception** → 按例外。
3. 否则按 **Dark Hint**。
4. 都没有 → 保持变暗。

提示读取通常快于首帧，但这是一场比赛，深色站偶发闪一下是接受的代价。

## 复核

在以下时机重跑判定；只有结果明确时才改写提示：

- `DOMContentLoaded`、`load`、`load` 后 1500ms。
- 根节点或 `body` 的 `class` / `style` / `data-*` 变化（`MutationObserver`，300ms 防抖）。
- `matchMedia('(prefers-color-scheme: dark)')` 变化。
- `location.href` 变化（可见时 1s 轮询）与显著 DOM 变化，覆盖 SPA 路由。

判定为深色时移除 `data-darkext` 并写提示 `dark`；判定为浅色时补上属性，并把当前路径写进 **Path Exception**（若站点提示是 `dark`）或改写站点提示。

写提示要过两道闸：结论必须是 **Surface** 给出的 high-confidence；同一文档要有连续两次一致的高置信结论，才落盘。加载遮罩、全屏弹窗这类单次过渡态因此进不了存储。

两条附加约束：

- 判定在顶层文档进行。判为深色时要把子框架的标记一并清掉——v1 只清了顶层，深色站里跑过脚本的子框架会保持反色，在深色页面上留一块浅色。
- 只在证据明确时写提示。加载遮罩、全屏弹窗这类短暂过渡态不算证据，避免把一次黑屏记成"整站深色"。

## 存储

- `storage.sync`：`{version: 2, masterEnabled}`。
- `storage.local`：`{hints: {[site]: {mode: 'dark' | 'light', exceptions: {[pathPrefix]: 'dark' | 'light'}}}}`；`pathPrefix` 取路径第一段（`/models`、`/docs`、`/base`），根路径记为 `/`。
- 迁移：v1 的 `auto` 逐条转成 `hints[site] = {mode: 'dark'}`，写入 `version: 2` 后删除 `auto`。

## 注册与权限

- `manifest.json` 增加静态 `content_scripts`：`css: ['dark.css']`、`js: ['content.js']`、`runAt: 'document_start'`、`all_frames: true`、`match_origin_as_fallback: true`。
- 删除 `scripting` 权限、`background.js` 里的注册队列与 `excludeMatches` 生成；`buildMatchPatterns` 随之退场。
- 主开关由内容脚本监听 `storage.onChanged` 自行增删属性；总开关关闭时样式仍在页面里，但不生效。

## 已知取舍

- 深色站首帧可能闪一次（提示读取与首帧赛跑）。
- 整页图片、canvas 应用取不到 **Surface**，可能被翻白。
- SPA 路由切换最多有 1s 的判定延迟。
- 主开关关闭时仍会注入脚本与样式，"关闭即不残留"要改口径。

## Testing Decisions

纯函数覆盖：证据合成（**Surface** / **Polarity** / 声明 / 标记的冲突矩阵）、采样投票、提示与例外的解析、v1 → v2 迁移。

场景表（写在 `rules.test.js` 里，不依赖 DOM）：

| 场景 | 期望 |
| --- | --- |
| 白底 + 深导航（12 点里 1 深 11 浅） | 浅色，变暗 |
| 深底 + 中间白卡片（12 点里 1 浅 11 深） | 深色，跳过 |
| 声明 `color-scheme: dark`，实测 80% 白 | 浅色 |
| 声明 `light dark`，实测深 | 深色 |
| 全透明 + 整页图片 | 无证据，变暗 |
| 提示 `dark`，当前路径命中例外 `light` | 首帧变暗 |

手动清单补两条真实站点：ModelScope 首页 ↔ 模型页互跳、学习通 `i.chaoxing.com/base`。

## Out of Scope

- 站点级手动开关与名单（ADR-0003 仍然有效）。
- 已知深色站点硬编码名单。
- 用 `captureVisibleTab` 做像素级判定（多一个权限，且只能取可见区域）。
- 颜色重写引擎（Dark Reader 路线）。

## 实现状态

v2.0.0 已按本文落地：`core/rules.js` 提供 `surfaceVerdict`、`prepaintState`、`recordObservation`、`migrateHints`；`background.js` 负责证据合成、提示落盘与角标；`content.js` 负责首帧、采样、复核与子框架协调。`core/rules.test.js` 覆盖本文的场景表；ADR-0002（预注册）随 `scripting` 权限一起退场。
