# @video/web · 前端

对话 → 三个确认点 → 半分辨率预览 → 时间轴检视 → 导出。视觉语言完全沿用
`前端样式参考/tobecreator-ui`（见 `STYLE-INVENTORY.md`），没有引入第二套 UI。

- 权威文档：`docs/design-v1.0.md` §8.5 / §12 / §13 / §14 / §15、`docs/PRD-v0.1.md` §6.3
- 契约：`apps/agent/src/contracts.ts`（interrupt / resume）、`packages/spec`（VideoSpec v0.4.0）
- 铁律：时间只用整数采样点；前端不推导时间轴，只展示后端给的采样点与帧号

---

## 1. 运行

```bash
pnpm install
pnpm --filter @video/web dev        # http://localhost:5173
pnpm --filter @video/web build      # tsc --noEmit + vite build
pnpm --filter @video/web preview    # 预览构建产物（4173）
```

测试与守卫：

```bash
pnpm --filter @video/web typecheck
pnpm --filter @video/web test:with-spec  # 先构建一次 @video/spec，再跑 33 条测试
pnpm --filter @video/web check           # 令牌守卫 + 文案守卫 + 契约双向断言（自带 spec 构建）
pnpm --filter @video/web exec node scripts/demo-shots.mjs http://localhost:4173
```

故事板 fixture（mock 的 `storyboard@1`）由脚本生成；改了 scene / 镜头时长后必须重跑：

```bash
pnpm build:spec
pnpm --filter @video/web gen:storyboard
```

`test/render-parity.test.ts` 会用同一份物理 props 重新调 render 的
`buildStoryboardManifest`，fixture 过期会直接红。

根目录 `pnpm test / typecheck / build` 会统一先 `build:spec` 一次（根 `.npmrc` 关闭各包
pre/post 脚本），所以 CI 里直接用根命令；单独跑 web 用上面的 `test:with-spec`。

`demo-shots.mjs` 用本机 Edge 无头模式真实点击按钮，走完三个确认点，截图写到
`apps/web/screenshots/`（该目录不入库）。

演示种子（仅 mock）：

| URL | 状态 |
|---|---|
| `?reset=1&seed=brief#/agent/th_rain_neon` | 第 ① 个确认点 |
| `?reset=1&seed=outline#/agent/th_rain_neon` | 第 ② 个确认点 |
| `?reset=1&seed=render#/agent/th_rain_neon` | 第 ③ 个确认点（预览 + 评审） |
| `?reset=1&seed=done#/agent/th_rain_neon` | 已完成 |
| `?reset=1&seed=wide#/agent/th_rain_neon` | 16:9 成片 |
| `?reset=1&seed=low#/agent/th_rain_neon` | 低余额（点「确认需求」触发充值闸门） |

`#/dev/overflow` 是排版自检页：用同一套 cqw 排版渲染 12 镜 × 2 画幅，逐镜测量
标题/正文/要点/字幕/图表/代码块是否越界或被截断，结果同时挂到 `window.__overflowReport`。
当前 **24/24 通过**。

---

## 2. 目录

```
apps/web/
├─ STYLE-INVENTORY.md        # 样式盘点（先读这个）
├─ index.html
├─ vite.config.ts
├─ scripts/
│  ├─ check-tokens.mjs       # 颜色/字号只许走令牌
│  ├─ check-copy.mjs         # 用户可见文案不含内部节点名
│  ├─ demo-shots.mjs         # 三个确认点的端到端点击 + 截图
│  └─ dom-probe.mjs          # 布局排查
├─ src/
│  ├─ main.tsx / App.tsx     # 入口与 hash 路由
│  ├─ styles/
│  │  ├─ tokens.css          # 唯一允许颜色字面量 + 间距/字号/圆角/阴影/断点
│  │  ├─ base.css            # 外壳 + 控件 + 画框（移植 styles.css）
│  │  └─ app.css             # 工作台（移植 p1/p2 + 新组件）
│  ├─ lib/
│  │  ├─ contracts.ts        # 前端消费的契约（interrupt / spec 0.4.0 / storyboard / issue）
│  │  ├─ labels.ts           # 后端字段 → 界面文案（stage / severity / recipe）
│  │  ├─ scene-info.ts       # block / 图层名的只读展示（不做版式映射）
│  │  ├─ render-adapter.ts   # 唯一换算点：Spec 投影 → @video/render 物理 props
│  │  ├─ format.ts           # 积分 / 帧 / 时间码 / 相对时间
│  │  ├─ meStore.ts          # 余额单一来源（顶栏、确认卡、闸门共用）
│  │  ├─ toast.ts
│  │  └─ api/
│  │     ├─ index.ts         # 门面：默认 mock，VITE_API_BASE 存在时切真接口
│  │     ├─ mock.ts          # mock 图：interrupt 状态机 + 幂等扣费 + 草稿持久化
│  │     ├─ http.ts          # 真接口适配（node 名只在这里映射成 stage）
│  │     ├─ scene-fixtures.ts # 12 镜的 M1 scene（6 种 block，只有 atWord）
│  │     ├─ storyboard-916.json # 预生成的 storyboard@1（mock 后端产物）
│  │     └─ fixtures.ts      # 12 镜 / 词流 / 评审 / 项目 / 音色（brand palette 数据）
│  ├─ components/
│  │  ├─ Shell.tsx           # 88px 图标栏 + 顶栏 + 余额胶囊
│  │  ├─ Icon.tsx            # 沿用参考稿的 24×24 stroke 图标
│  │  ├─ ConfirmCards.tsx    # 三个确认点（按 interrupt.kind 分流）+ 成本条 + 充值闸门
│  │  ├─ ScenePreview.tsx    # 复用 render 的 ChapterScene / ShotScene（Player 只做壳）
│  │  ├─ StoryboardView.tsx  # 只读故事板：每镜 3 still + 静帧 Issue
│  │  ├─ Player.tsx          # 半分辨率播放器：时间轴 / 镜头跳转 / 同引擎预览
│  │  ├─ TimelineInspector.tsx # 镜头元数据 / 图层摘要 / 起止帧 / 证据帧
│  │  ├─ Uploader.tsx        # 图片（参考/插图）、BGM、logo + 授权勾选
│  │  └─ StageView.tsx       # 旧版合成舞台（渲染失败时的可见回退 + 16:9 旧路径）
│  └─ pages/
│     ├─ AgentPage.tsx       # 对话 + 确认点 + 预览 + 检视 + 素材 + 设置
│     ├─ ProjectsPage.tsx    # 历史列表 + 余额 + 消耗明细
│     ├─ SettingsPage.tsx    # 9:16 / 16:9 / 1080p / 音色
│     └─ OverflowPage.tsx    # 排版自检
└─ test/                     # node:test + tsx
```

---

## 3. 三个确认点怎么落地

| 点 | interrupt.kind | 卡片 | 确认时发的 resume |
|---|---|---|---|
| ① 需求 | `confirm_brief` | 摘要（主题/时长/口吻/受众）+ ≤3 个澄清问题（每题两个建议 + 你定） | `{ kind: "brief", approved, edits, idempotencyKey }` |
| ② 大纲 | `confirm_outline` | 3–6 节 + 每节要点 + 时长，可逐节改或写一句话重排 | `{ kind: "outline", approved, edits, idempotencyKey }` |
| ③ 成片 | `await_render` | 进度 → 预览（0.5 分辨率）+ 机检结论 + 证据帧 | 由 worker 回调；用户动作是「确认成片 / 指出问题」 |

- 卡片只由 `kind` 决定，**没有任何节点名字符串**（`check-copy.mjs` 守）。
- 每张卡底栏都有「确认后预计消耗 X 积分」+ 拆项（来自 `estimates`）。
- 余额不足：`resume` 返回 `status: "insufficient"`，卡片原地出现「充值后继续」；
  草稿、消息、已确认内容都不动，充值后拿同一个 `resume` 续跑（幂等键不变）。
- 每条 AI 消息带 token 与积分；顶栏余额实时刷新。

### 3.1 契约对齐（与 `apps/agent/src/contracts.ts` 一致）

| 前端 | 后端来源 | 校验方式 |
|---|---|---|
| `AgentInterrupt`（3 个 kind） | `contracts.ts` 判别联合 | `test/contracts.parity.ts` 双向赋值（`pnpm check:contract`）+ `AgentInterruptSchema.parse` |
| `Resume` = brief / outline / **render** | `ResumeSchema` | 同上；render 只收 worker 形状（done 必带 mp4+timeline） |
| `Brief` / `Question` / `Outline` / `*Edits` | `schemas.ts` 的 `z.infer` | 同上（含 `options: string[]` 与 `idempotencyKey` 必填） |
| `TimelineEntry` | `contracts.ts` | 双向赋值（shotId + 整数采样点） |

> 类型等价由 tsc 断言，样例载荷由 zod 严格校验（`strictObject` 拒绝多余字段、`superRefine` 拒绝
> “done 却没 mp4/timeline”）。任一后端契约变化，`pnpm check` 会直接红。

### 3.2 Recipe：映射唯一来源是 D 的 `@video/render/m1-demo`

spec 有 4 种版式（`talking-card` / `keyword` / `data-viz` / `code-demo`），`packages/render`
只实现 2 种。前端**不再保留任何映射表**，逐镜调用 D 的 `m1RenderRecipe`：

| spec.recipe | 出片模板（D 的 m1RenderRecipe） |
|---|---|
| `talking-card` | `talking-card` |
| `keyword` | `keyword` |
| `data-viz` | `keyword` |
| `code-demo` | **`talking-card`**（不是 keyword，I-1 重点） |

- **同源**：`shot.renderRecipe` 在 spec 生成时由 `m1RenderRecipe(shot.recipe)` 定死，
  `shot.degraded = renderRecipe !== recipe`；预览与出片（mock 入队 / 真接口适配）
  都读这两个字段，不存在“预览 keyword、出片 talking-card”。
- **未知 recipe**：D 的函数直接抛错（不猜映射）；前端 `RecipeUnsupportedError` 仅作为类型化错误出口。
- **UI**：画幅内、播放器、时间轴检视显示「M1 暂不支持，已降级」。
- **trace**：出片时记 `RECIPE_DEGRADED`（`src/lib/trace.ts`，含 jobId / shotId / from / to / policy），
  `to` 与 D 的映射逐条一致；评测面板列出降级镜头。

测试覆盖：4 条映射逐条对齐 D（含 `code-demo → talking-card`）、未知 recipe 抛错、
每镜 `renderRecipe` 与 `m1RenderRecipe(recipe)` 一致、`degraded` 标记、trace 条数与 `to` 字段。

### 3.3 预览与故事板（M1，同引擎）

- **预览**：`Player` 不再用 CSS 合成舞台，而是把同一份物理 props 交给
  `@video/render` 的 `ChapterScene` / `ShotScene`（`src/components/ScenePreview.tsx`）。
  转场是 `SceneRenderer` 里按帧驱动的 `transitionIn`，不是 CSS transition。
- **唯一换算点**：`src/lib/render-adapter.ts` 负责 Spec 投影 → `ShotProps`
  （`motion.atWord → atFrame`、`words.f/n`、`startFrame`）。`test/render-parity.test.ts`
  用同一份 Spec 调 render 的 `specToProps` 做深度相等断言。
- **旧 Spec**：`shots[].scene` 缺失时保留 legacy recipe（`ShotScene` 自带的
  `talking-card` / `keyword` 分支），不猜 block；16:9 也不生成 scene。
- **故事板**：`StoryboardView` 只读 `ThreadSnapshot.storyboard`（`storyboard@1`）：
  每镜 3 个 still（fraction / frame / file 全部来自 manifest）、锚点面积、pass/errors；
  still 画面用同一个 `ShotScene` 现渲，所以没有 PNG 也能看到同一帧。M1 不做编辑。
- **静帧 Issue**：`VerifyIssue.stage` 区分 `still` / `video`；检视与故事板都会标出
  静帧问题，`error` 阻断、`warn` 提示（M1 只展示，不在这里改稿）。

---

## 4. mock → 真接口

`src/lib/api/index.ts` 是唯一切换点：

```ts
const baseUrl = import.meta.env.VITE_API_BASE ?? "";
export const api = baseUrl ? createHttpApi(baseUrl) : wrapMock();
```

- `VITE_API_BASE`：真实服务根地址（不含末尾 `/` 也行，代码会去掉）。未设置时 100% 走 mock。
- 目前**没有**可联调的服务端：`apps/agent` 只有进程内 `AgentRuntime`，HTTP 层等 J 的 server。
  前端只提供适配层 `src/lib/api/http.ts`，页面代码不感知 mock/live。

### 4.1 `/threads` 端点清单（适配层已按此实现）

| 方法 | 路径 | 用途 | 请求 / 响应要点 |
|---|---|---|---|
| `POST` | `/threads` | 开新会话（首轮对话） | `{ input: string }` → `RunResult` |
| `GET` | `/threads/:id` | 拉会话快照（含消息、interrupt、spec、issues、estimates） | `ThreadSnapshot` |
| `POST` | `/threads/:id/resume` | 三个确认点的 resume | `{ resume: Resume }` → `RunResult`（`insufficient` 时带 required/balance） |
| `POST` | `/threads/:id/render/confirm` | 用户确认成片（收尾） | `RunResult` |
| `POST` | `/threads/:id/fix` | 「指出问题」→ 定点修复 | `{ prompt, issueId? }` → `RunResult` |

配套端点：

```
GET   /me                 GET  /settings      PATCH /settings
GET   /usage              POST /billing/topup
GET   /projects           GET  /assets        POST /assets (multipart)   DELETE /assets/:id
GET   /voices
```

后端 ledger 里的 `node` 只在这里映射成对外的 `stage`（`understand/outline/script/shots/review/fix`），
组件层拿不到节点名。渲染进度目前轮询 `GET /threads/:id`；换成 SSE/WebSocket 只改 `AgentPage` 的一个 effect。

---

## 5. 样式与令牌

- 颜色字面量**只能**出现在 `src/styles/tokens.css`（brand palette 属于内容数据，例外在
  `src/lib/api/fixtures.ts`）。其它地方一律 `var(--*)` 或 `color-mix(in srgb, var(--x) N%, transparent)`。
- 字号一律 `var(--fs-*)`（屏幕 UI）或 `cqw/cqh`（画幅内）。`check-tokens.mjs` 会拦下 hex、rgb、写死 px 字号。
- 画幅内排版用容器查询：`--stage-title: min(7.2cqw, 9.5cqh)`，所以 9:16 与 16:9 共用一套样式，
  窄画幅会自动缩小而不是溢出。`#/dev/overflow` 给出逐镜测量结果（当前 24/24 通过）。
- 断点：480 / 720 / 1024 / 1280 / 1440（参考稿原本没有断点，见 STYLE-INVENTORY §8）。

---

## 6. 依赖说明（AGENTS.md 铁律 7）

| 依赖 | 类型 | 为什么标准库不够 |
|---|---|---|
| `react` / `react-dom` 19.2 | runtime | 消息流、确认卡、播放器是高频局部更新的状态树；原生 DOM 手写会让「interrupt → 卡片 → 幂等 resume」的时序散落在字符串模板里。React 与 `packages/render` 同版本，避免仓库里出现第二套组件模型 |
| `vite` 8 | dev | TSX + CSS + 静态资源打包；标准库没有模块图与 HMR，手写构建脚本会与 render 包的小工具重复 |
| `@vitejs/plugin-react` | dev | JSX 转换与 Fast Refresh；无此插件 vite 只能跑纯 TS |
| `typescript` | dev | 契约必须编译期校验（interrupt 判别联合、spec 字段） |
| `@types/react` / `@types/react-dom` | dev | 同上 |
| `@types/node` | dev | 契约测试里构造 `Chapter` 需要 node 类型；`check:contract` 的 tsconfig 用它 |
| `@video/spec` | dev | 契约测试直接用官方 `resolveChapterShots` 复核 mock 帧号（铁律 1），不自己重算；`src` 里只 `import type`（Scene / BeatType / VideoSpec），不进浏览器产物 |
| `@video/render` | runtime | M1 的 recipe 映射与画面唯一来源：`m1RenderRecipe` 是纯函数；预览直接 import 它的 `ChapterScene` / `ShotScene` / `SceneRenderer`（源码是 TS，Vite 一起打包）。**不 import 它的包入口**（会带出 Node / ffmpeg / node:crypto） |
| `@remotion/player` | runtime | 在普通 React 页面里提供 Remotion 的 composition 上下文，才能原样复用出片的 `ChapterScene` / `ShotScene`；自写帧上下文会绕过 `useCurrentFrame` / `Sequence`，与出片不一致。版本与 render 的 `remotion@4.0.547` 对齐 |
| `tsx` | dev | `node --test` 直接跑 `.ts` 测试，与 `packages/*` 一致，不额外引入测试框架 |

**没有**引入 UI 组件库、图标库、状态管理库、请求库、日期库：视觉来自自有 CSS 令牌，
图标复用参考稿的 24×24 stroke path，状态用 `useState` + 一个 `useSyncExternalStore` 的余额源，
请求用 `fetch`。

---

## 7. 已知边界

- mock 不产生 mp4：预览是「同一套 Remotion 组件 + 半分辨率标注」，真实播放器接 `<video>` 时
  只需把 `ScenePlayer` 换成成片地址（帧号、时间轴、镜头跳转已经按 spec 驱动）。
- 预览没有加载 `@fontsource/noto-sans-sc`（字体会把上百个 woff2 打进 web 产物）：
  Windows 上可能回退到 Microsoft YaHei，布局逻辑一致、字形不完全一致。见根 `ISSUE.md`。
- 故事板 still 在 mock 里按 manifest 的 frame 现渲，不读 PNG；真实接口给了 `still.src` 时可直接显示文件。
- 渲染进度是轮询；真实环境建议 SSE。
- 上传做了格式/体积/授权的前端校验，真正的权威校验仍在服务端。
- `screenshots/` 与 `dist/` 是本地产物，不入库。
