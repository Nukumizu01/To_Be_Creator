# @video/web · 前端

对话 → 三个确认点 → 半分辨率预览 → 时间轴检视 → 导出。视觉语言完全沿用
`前端样式参考/tobecreator-ui`（见 `STYLE-INVENTORY.md`），没有引入第二套 UI。

- 权威文档：`docs/design-v1.0.md` §8.5 / §12 / §13 / §14 / §15、`docs/PRD-v0.1.md` §6.3
- 契约：`apps/agent/src/contracts.ts`（interrupt / resume）、`packages/spec`（VideoSpec v0.3）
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
pnpm --filter @video/web test:with-spec  # 先构建一次 @video/spec，再跑 23 条测试
pnpm --filter @video/web check           # 令牌守卫 + 文案守卫 + 契约双向断言（自带 spec 构建）
pnpm --filter @video/web exec node scripts/demo-shots.mjs http://localhost:4173
```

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
│  │  ├─ contracts.ts        # 前端消费的契约（interrupt / spec / usage / asset）
│  │  ├─ labels.ts           # 后端字段 → 界面文案（stage / severity / recipe）
│  │  ├─ format.ts           # 积分 / 帧 / 时间码 / 相对时间
│  │  ├─ meStore.ts          # 余额单一来源（顶栏、确认卡、闸门共用）
│  │  ├─ toast.ts
│  │  └─ api/
│  │     ├─ index.ts         # 门面：默认 mock，VITE_API_BASE 存在时切真接口
│  │     ├─ mock.ts          # mock 图：interrupt 状态机 + 幂等扣费 + 草稿持久化
│  │     ├─ http.ts          # 真接口适配（node 名只在这里映射成 stage）
│  │     └─ fixtures.ts      # 12 镜 / 词流 / 评审 / 项目 / 音色（brand palette 数据）
│  ├─ components/
│  │  ├─ Shell.tsx           # 88px 图标栏 + 顶栏 + 余额胶囊
│  │  ├─ Icon.tsx            # 沿用参考稿的 24×24 stroke 图标
│  │  ├─ ConfirmCards.tsx    # 三个确认点（按 interrupt.kind 分流）+ 成本条 + 充值闸门
│  │  ├─ Player.tsx          # 半分辨率播放器：时间轴 / 镜头跳转 / 词高亮
│  │  ├─ TimelineInspector.tsx # 点镜头看 narration/words/起止帧；点 issue 看证据帧
│  │  ├─ Uploader.tsx        # 图片（参考/插图）、BGM、logo + 授权勾选
│  │  └─ StageView.tsx       # 画幅内合成舞台（容器查询，9:16 与 16:9 同一套排版）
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
  `shot.degraded = renderRecipe !== recipe`；预览（`StageView`）与出片（mock 入队 / 真接口适配）
  都读这两个字段，不存在“预览 keyword、出片 talking-card”。
- **未知 recipe**：D 的函数直接抛错（不猜映射）；前端 `RecipeUnsupportedError` 仅作为类型化错误出口。
- **UI**：画幅内、播放器、时间轴检视显示「M1 暂不支持，已降级」。
- **trace**：出片时记 `RECIPE_DEGRADED`（`src/lib/trace.ts`，含 jobId / shotId / from / to / policy），
  `to` 与 D 的映射逐条一致；评测面板列出降级镜头。

测试覆盖：4 条映射逐条对齐 D（含 `code-demo → talking-card`）、未知 recipe 抛错、
每镜 `renderRecipe` 与 `m1RenderRecipe(recipe)` 一致、`degraded` 标记、trace 条数与 `to` 字段。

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
| `@video/spec` | dev | 契约测试直接用官方 `resolveChapterShots` 复核 mock 帧号（铁律 1），不自己重算；仅测试与生成器使用，运行时不打包 |
| `@video/render` | runtime | M1 的 recipe 映射唯一来源：只 import `@video/render/m1-demo` 这个纯子路径（仅 `import type` + 纯函数），**不引入 Remotion / Node / ffmpeg**；Vite 产物里没有 remotion 相关代码 |
| `tsx` | dev | `node --test` 直接跑 `.ts` 测试，与 `packages/*` 一致，不额外引入测试框架 |

**没有**引入 UI 组件库、图标库、状态管理库、请求库、日期库：视觉来自自有 CSS 令牌，
图标复用参考稿的 24×24 stroke path，状态用 `useState` + 一个 `useSyncExternalStore` 的余额源，
请求用 `fetch`。

---

## 7. 已知边界

- mock 不产生 mp4：预览是「按 spec 合成舞台 + 半分辨率标注」，真实播放器接 `<video>` 时只需替换
  `Player` 里的舞台部分（帧号、时间轴、镜头跳转已经按 spec 驱动）。
- 渲染进度是轮询；真实环境建议 SSE。
- 上传做了格式/体积/授权的前端校验，真正的权威校验仍在服务端。
- `screenshots/` 与 `dist/` 是本地产物，不入库。
