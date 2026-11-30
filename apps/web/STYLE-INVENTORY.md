# STYLE-INVENTORY.md · 前端样式盘点（To Be Creator → apps/web）

> 扫描范围：`前端样式参考/tobecreator-ui/`（`styles.css` / `styles-p1.css` / `styles-p2.css` / `app.js` / `pages-*.js` / `data.js`）。
> `design/` 目录当前不存在；`apps/web/` 在本次之前为空目录。样式源**只有** `前端样式参考/tobecreator-ui`。
> 本文是"动手写页面前"的盘点结论：**现有视觉语言照抄成 token，缺的组件按同一语言补齐，不引入第二套视觉。**

---

## 1. 结论先行

| 项 | 结论 |
|---|---|
| 视觉基调 | 浅色玻璃拟态 + 紫罗兰主色 + 桃/玫瑰/天蓝/薄荷/奶黄点缀；衬线标题 + 无衬线正文 |
| 设计系统成熟度 | 令牌层（颜色/字体/阴影/缓动）已具备，但**全部散落在 3 个 CSS 里，没有间距/字号/圆角/断点令牌** |
| 组件覆盖 | 外壳、按钮、标签、表单、分段控件、开关、画框、对话气泡、时间轴、成本卡、表格、设置行已具备；**确认卡片三态、澄清选项卡、播放器控件、上传区、积分明细缺口** |
| 响应式 | **参考稿没有任何断点**，只有 `prefers-reduced-motion`；画框靠 `aspect-ratio` 自适应。这是最大缺口 |
| 结论 | 保留 1 套视觉；把散值收敛为 `tokens.css`，新增组件全部复用现有类名与几何（圆角/阴影/字号档位） |

---

## 2. 色板（来自 `:root`，逐值保留）

### 2.1 语义色

| Token（本次命名） | 值 | 原文用途 |
|---|---|---|
| `--bg` | `#F3F0F7` | 页面底色、顶栏渐变的锚点 |
| `--surface` | `rgba(255, 255, 255, 0.72)` | 玻璃卡片默认底 |
| `--surface-solid` | `#FFFFFF` | 实心卡、选中态底 |
| `--ink` | `#1E1A2E` | 主文字、深色按钮、cost-card 底 |
| `--ink-2` | `#5C5670` | 次级文字 |
| `--ink-3` | `#9893A8` | 弱化文字、占位符、刻度 |
| `--line` | `rgba(30, 26, 46, 0.08)` | 常规分隔线 |
| `--line-2` | `rgba(30, 26, 46, 0.15)` | 强分隔线、虚线边框 |
| `--violet` | `#6C56E6` | 主色（焦点环、选中、进度） |
| `--violet-hi` | `#8A79F2` | 渐变高光端 |
| `--violet-ink` | `#4B38C4` | 紫色底上的文字 |
| `--violet-soft` | `#E9E4FD` | 紫色浅底（tag / 选中块） |
| `--peach` | `#F4B9A0` | 点缀 1 / 渐变暖端 |
| `--rose` | `#F2C4D5` | 点缀 2 / 头像渐变 |
| `--sky` | `#BFDDF5` | 点缀 3 / 图标底 |
| `--mint` | `#C5E8D6` | 点缀 4 / 成功 |
| `--butter` | `#F5E0A8` | 点缀 5 / 积分币 |
| `--danger` | `#C9485F` | 危险、错误、负数 |

### 2.2 参考稿里的"散装色"（必须收敛，不许再散落）

| 值 | 出现处 | 收敛为 |
|---|---|---|
| `#DDF2E7` `#2E6B4E` | `.tag.mint` | `--tint-mint` / `--tint-mint-ink` |
| `#FBE0D3` `#8A4A2E` | `.tag.peach` | `--tint-peach` / `...-ink` |
| `#F8DCE7` `#8A3D60` | `.tag.rose` | `--tint-rose` / `...-ink` |
| `#FBEFCB` `#7A5A12` | `.tag.amber` | `--tint-amber` / `...-ink` |
| `#DCEEFB` `#285E86` | `.tag.sky` | `--tint-sky` / `...-ink` |
| `#2A2440` | `.frame` 底 | `--frame-ink` |
| `#211D33` / `#D9D3F2` / `#8F87B3` | `.json` `.code` | `--code-bg` / `--code-ink` / `--code-dim` |
| `#7A4A1E` | `.credit i` | `--coin-ink` |
| `#2E2843` | `.btn-ink:hover` | `--ink-hover` |
| `#7C69F0` `#5B45DC` | `.btn-violet` 渐变 | `--violet-grad-a` / `--violet-grad-b` |
| `#F7F4FB` `#EEE9F6` | `.preview-zone` | `--zone-top` / `--zone-bottom` |
| `#FBE3E8` | `.danger-ico` | `--danger-soft` |
| `#9C8AF2` `#B9B1D3` | `.wire.vert` / `.port` | `--wire` / `--port` |
| `#2E6B4E` `#C9485F` | `.pos` `.neg` | 复用 `--tint-mint-ink` / `--danger` |

> 规则：以上全部进 `src/styles/tokens.css`；其它 CSS 文件里**不允许出现 hex 字面量**（由 `scripts/check-tokens.mjs` 强制）。

---

## 3. 字体

| 项 | 值 |
|---|---|
| 显示字体 `--f-display` | `"TBC Serif", "Noto Serif SC", "Songti SC", "SimSun", serif` |
| 界面字体 `--f-ui` | `"TBC Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif` |
| 等宽 | `Consolas, "Cascadia Mono", monospace`（`.json` / `.code` / `.mono`） |
| 字重 | 标题 400–500（衬线），正文 400，强调 600；**参考稿没有 700 以上使用** |
| 行高 | 正文 1.65 / 1.7 / 1.8 / 1.85；标题 1.08–1.1 |
| 数字 | `.num` = `font-variant-numeric: tabular-nums`（时间码、积分、帧号必须带） |

### 3.1 字号档位（实测，收敛为 `--fs-*`）

| 原值 | 出现处 | 收敛 token |
|---|---|---|
| 11px | 刻度、题注、时间轴时刻 | `--fs-2xs` |
| 12px | tag、hint、faint、timeline 时刻 | `--fs-xs` |
| 13px | 按钮小号、chip、桌面行 | `--fs-sm` |
| 13.5px | `.tl-card p` | 归入 `--fs-sm`+行高 |
| 14px | 正文按钮、表格、侧栏 | `--fs-base` |
| 15px | body、输入、气泡 | `--fs-md` |
| 16–17px | 提词、段落标题 | `--fs-lg` / `--fs-lg2` |
| 18px | 卡片标题 | `--fs-xl` |
| 20–22px | 顶栏标题 | `--fs-2xl` / `--fs-3xl` |
| 24px | 侧栏标题 | `--fs-4xl` |
| 28–30px | cost 数字、用户详情 | `--fs-5xl` / `--fs-5xl2` |
| 34–40px | 页标题、区块标题 | `--fs-6xl` / `--fs-7xl` |
| 44–46px | KPI 大数字 | `--fs-8xl` |
| `clamp(46px,6.2vw,88px)` | hero 标题 | `--fs-hero` |

> 响应式尺度原则（design §14「模板必须响应式」）：**画幅内的字号一律用 `cqw`/`clamp()` 相对单位**，屏幕 UI 才用 px 档位。
> 新增的 `container-type: size` 画幅容器让 9:16 / 16:9 共用一套排版，不写死像素。

---

## 4. 间距

参考稿没有间距令牌，实际取值集合是：

```
2 4 6 8 10 12 14 16 18 20 22 24 26 28 30 40 64 86 110 120
```

收敛为 4px 基线（保留 2px 半步），并保留 18/22/26/30 这些**已有视觉值**的对应档：

| Token | 值 | 典型用途（摘自原文） |
|---|---|---|
| `--sp-05` | 2px | 圆点间隙、`gap:2px` |
| `--sp-1` | 4px | seg 内边距、缩放条内边距 |
| `--sp-15` | 6px | 图标与文字、tip 间距 |
| `--sp-2` | 8px | 按钮 gap、字段 gap |
| `--sp-25` | 10px | row gap、卡片 gap |
| `--sp-3` | 12px | 卡片内边距、tl-card 内距 |
| `--sp-35` | 14px | 画框内缩、tl gap |
| `--sp-4` | 16px | 输入内边距、卡片 padding |
| `--sp-45` | 18px | 侧栏块间距、分区间距 |
| `--sp-5` | 20px | 卡片 padding、输入 padding |
| `--sp-55` | 22px | rail padding、大卡 padding |
| `--sp-6` | 24px | 页面 gutter、卡片 padding |
| `--sp-65` | 26px | 侧栏 padding、网格 gap |
| `--sp-7` | 28px | 大卡 padding、网格 gap |
| `--sp-75` | 30px | thread 间距、区块间距 |
| `--sp-8` | 40px | 页面左右 padding |
| `--sp-9` | 64px | 设置页列间距 |
| `--sp-10` | 110px | 首页区块间距（营销页专用，工作台不用） |
| `--sp-11` | 120px | 内容底部留白 |

---

## 5. 圆角

实测：`3 6 8 10 11 12 13 14 16 17 18 19 20 22 24 26 28 30 32 36 999`

收敛为 8 档 + 胶囊：

| Token | 值 | 对上原文 |
|---|---|---|
| `--r-xs` | 6px | `kbd`、小徽标 |
| `--r-sm` | 10px | 时间轴缩略、`.pg`、`.thumb-sm` |
| `--r-md` | 14px | `.input`、`.thumb`、小图标底 |
| `--r-lg` | 16px | `.frame`、`.ratio`、`.proj-new`、`.hist li` |
| `--r-xl` | 20px | `.tl-card`、`.cost-card`、`.reel-item .frame` |
| `--r-2xl` | 22px | `.bubble`、`.node`、`.proj .frame` |
| `--r-3xl` | 24px | `.result`、`.card`、`.sec-card`、`.auth-float` |
| `--r-4xl` | 28px | `.dock-box`、`.inspector`、`.hero-composer` |
| `--r-5xl` | 32–36px | `.auth-card`、`.hero`、`.banner` |
| `--r-pill` | 999px | 所有按钮、tag、chip、seg、switch |

---

## 6. 阴影

| Token | 值（原文） | 用途 |
|---|---|---|
| `--shadow-1` | `0 1px 2px rgba(40,30,80,.05), 0 10px 26px -14px rgba(40,30,80,.22)` | 常规卡片、chip、搜索框 |
| `--shadow-2` | `0 2px 6px rgba(40,30,80,.06), 0 40px 80px -36px rgba(60,40,120,.42)` | 浮层、输入坞、结果卡 |
| `--shadow-violet` | `0 16px 30px -16px rgba(91,69,220,.95), inset 0 1px 0 rgba(255,255,255,.28)` | 主按钮 |
| `--shadow-ink` | `0 14px 26px -16px rgba(30,26,46,.9)` | 深色主按钮 |
| `--shadow-frame` | `0 26px 50px -34px rgba(40,30,80,.55)` | 画框/封面 |
| `--shadow-inset` | `inset 0 1px 0 rgba(255,255,255,.95)` | 玻璃高光 |
| `--glass-blur` | `blur(22px) saturate(140%)` | `.glass` |

新增（同语言，只是把已有手写阴影命名）：`--shadow-pop`（弹层/素材预览）取自 `.auth-card` 的 `0 50px 100px -40px rgba(50,36,100,.5)`。

---

## 7. 已有组件清单（可直接复用，禁止重画）

| 类别 | 类名 | 备注 |
|---|---|---|
| 外壳 | `.app` `.rail` `.rail-link` `.main` `.topbar` `.crumb` `.search` `.credit` `.plan-pill` `.content` `.wrap` | 88px 侧栏 + 76px 顶栏 |
| 玻璃 | `.glass` | 全站唯一浮层材质 |
| 按钮 | `.btn` `.btn-ink` `.btn-violet` `.btn-glass` `.btn-line` `.btn-danger` `.btn-sm` `.btn-icon` `.btn-block` `.btn-lg` `.send` | 44px 高、胶囊、hover 上浮 1px |
| 标签 | `.tag` + `.violet/.mint/.peach/.rose/.amber/.sky` + `.dot` | 24px 高 |
| 选择 | `.chip` | 34px 高 |
| 表单 | `.field` `.input` `textarea.input` `select.input` `.hint` `.seg` `.seg-full` `.switch` `.range` `.ticks` | 48px 输入、999 胶囊分段 |
| 画框 | `.frame` `.r916 .r169 .r43 .r45 .r11 .r21` `.plain` `.tc` `.play` `.badge` | 全站内容画框，统一 16px 圆角 + 底部压暗 |
| 对话 | `.msg.me` `.msg.ai` `.bubble` `.mark` `.lead` `.typing` `.day-sep` `.thread` `.thread-head` `.dock` `.dock-box` `.composer-bar` | 760px 栏宽 |
| 时间轴（内容） | `.timeline` `.tl` `.tl-time` `.tl-dot` `.tl-card` `.thumb` | 分镜条目的既有语言 |
| 结果 | `.result` `.result-bar` `.preview-zone` `.preview` `.ratio` `.ratios` `.cost-card` `.json` | 成本卡 = 深色 + 衬线大数字 |
| 侧栏 | `.agent-side` `.side-head` `.side-lead` `.side-block` `.side-row` | 372px |
| 设置 | `.set-layout` `.set-side` `.set-me` `.set-nav` `.sec-head` `.sec-card` `.set-row` `.set-ctl` `.bili` `.mv-row` `.danger` | 260 + 680 双列 |
| 数据 | `.card` `.kpi` `.kpi-num` `.tbl` `.pg` `.pager` `.empty` `.legend` `.rank` `.bar` | 管理后台语言，可用于额度明细 |
| 列表 | `.hist` `.proj-grid` `.proj` `.proj-meta` `.proj-new` `.pfeature` `.pf-stats` | 项目/历史 |
| 其他 | `.toast` `.back` `.empty-card` `.ico-lg` `.pos` `.neg` `.thumb-sm` | |

### 7.1 缺失但必须的组件（本次按同一语言补齐）

| 新组件 | 复用几何 / 语汇 | 说明 |
|---|---|---|
| 澄清卡 `ClarifyCard` | `.tl-card` 容器 + `.chip` 选项 + `.tag` | ≤3 问，每问 2 个建议 + "你定" |
| 确认卡外壳 `ConfirmCard` | `.result` 外框 + `.result-bar` 底栏 | 三种 `interrupt.kind` 共用外壳，标题由 kind 决定 |
| 预计消耗条 `CostLine` | `.cost-card`（缩小版）+ `.num` | 确认前必显"预计消耗 X 积分" |
| 充值闸门 `RechargeGate` | `.danger` 卡片语言 + `.btn-violet` | 余额不足：草稿保留、原地续跑 |
| 播放器 `Player` | `.frame` + `.toolbar`/`.zoom` 胶囊 + `.range` | 半分辨率预览、时间轴、镜头跳转 |
| 时间轴检视 `TimelineInspector` | `.shot-list` + `.kv2` + `.hist` | 点镜头看 narration / words / 起止帧 |
| 证据帧 `IssueRow` | `.tag` 严重度 + `.frame` 缩略 | 点 issue 定位证据帧 |
| 上传区 `Uploader` | `.proj-new` 虚线语言 + `.set-row` | 图片（参考/插图）/ BGM / logo；授权勾选 |
| 积分明细表 `UsageTable` | `.tbl` + `.tbl-card` | 时间、模型、tokens、积分、余额 |
| 音色选择 `VoicePicker` | `.mv-row` + `.avatar` | 1080p / 9:16 与音色同页 |
| 画幅切换 `RatioPicker` | `.ratio` / `.ratios` | 只保留 16:9 与 9:16（design §14 v1 矩阵） |
| 数据图 `ChartView` | `.stage` 内的 cqw 柱状图 | spec 的 `data-viz` 版式；渲染层暂未实现，预览自己画 |
| 代码演示 `CodeView` | `.stage-code` + `--f-mono` | spec 的 `code-demo` 版式；同上 |

---

## 8. 断点

参考稿：**0 个媒体查询**（只有 `@media (prefers-reduced-motion: reduce)`）。

本次补齐（写进 `tokens.css`，全部断点用同一套令牌，不改视觉）：

| Token | 值 | 行为 |
|---|---|---|
| `--bp-xs` | 480px | 按钮/表单堆叠，画幅预览等比缩小 |
| `--bp-sm` | 720px | rail 收成 64px 图标栏，隐藏搜索框，gutter 24→20 |
| `--bp-md` | 1024px | 对话页右侧栏改为下方抽屉（tabs 不变），时间轴表格横向滚动 |
| `--bp-lg` | 1280px | 侧栏 372→340，设置页列宽 260→220 |
| `--bp-xl` | 1440px | `--wrap: 1180px` 生效，多余空间留白 |

画幅相关（不靠屏幕断点，靠容器）：
- `.frame` 已有 `aspect-ratio` 档位 → 9:16 / 16:9 共用；
- 新增 `.stage` 容器 `container-type: size`，内部字号/间距一律 `cqw` 派生，**保证 9:16 与 16:9 都不溢出**（`scripts/check-tokens.mjs` 同时禁止画幅内写 px 字号）。

---

## 9. 交互与动效语汇（照抄，不新增）

| Token | 值 |
|---|---|
| `--ease` | `cubic-bezier(0.2, 0.7, 0.2, 1)` |
| hover | `translateY(-1px)`；按下 `scale(.99)` |
| 选中 | 白底 + `--shadow-1`（seg）/ 紫底 `--violet-soft`（ratio） |
| 焦点 | `2px solid var(--violet)` + `3px` 偏移 |
| 过渡时长 | 0.2–0.3s（颜色/阴影）、0.35–0.6s（位移/画幅）；减少动效时全部关闭 |

---

## 10. 差距与决策（写给集成方）

1. **没有间距/字号/断点令牌** → 本次收敛，视觉值不变。
2. **没有响应式** → 本次补 5 档 + 容器查询；9:16/16:9 靠容器不靠屏幕。
3. **没有"确认卡"形态** → 用 `.result` 外框 + `.tl-card` 内条目拼，不新造材质。
4. **没有播放器** → 半分辨率预览用 `.frame` 内部合成（mock 阶段无 mp4），控件用 `.toolbar` 胶囊。
5. **字体文件 `TBC Serif/Sans` 不入库** → 回落到 `Noto Serif SC / Noto Sans SC / 系统字体`，字体栈保持不变（见 §3）。
6. **`assets/` 被 .gitignore 忽略** → 占位画面一律用 CSS 渐变/SVG 合成，不新增位图依赖。
7. **禁止第二套 UI 框架** → 只用 React + 本文件定义的 CSS；不引入组件库、图标库（图标沿用参考稿的 24×24 stroke 内联 SVG）。
