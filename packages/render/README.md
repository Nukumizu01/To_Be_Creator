# @video/render

物理 props → 逐镜头 Remotion 渲染 → 章内拼接 → 终混（-14 LUFS）。

输入只有 `Props`（帧、像素、dB、颜色），不查库、不调模型、不回写 Spec。设计依据：`docs/design-v1.0.md` §9。

## 命令

```bash
pnpm --filter @video/render typecheck
pnpm --filter @video/render test
pnpm --filter @video/render test:exports      # 验证 @video/render/m1-demo 子路径可解析

# fixture → 物理 props → 9:16 / 16:9 两版成片（默认读 A 的 fixture 音频，不调 TTS）
pnpm --filter @video/render demo
pnpm --filter @video/render demo -- --seconds 2 --ratio 9x16   # 冒烟

# 需要换人声时显式覆盖默认 A fixture
pnpm --filter @video/render demo -- --voice public/assets/voice-15s.wav

pnpm --filter @video/render still -- --shot sh01 --frame 42    # 单帧 PNG
pnpm --filter @video/render render:shot -- --shot sh01         # 单镜头 video-only
pnpm --filter @video/render verify:frames                      # 重渲一遍逐帧比对
pnpm --filter @video/render verify:overflow                    # 文案越界体检
pnpm --filter @video/render lint:hardcoded-time                # 禁止写死秒数/毫秒
pnpm --filter @video/render kit -- validate                    # M1 六镜 scene + 锚点
pnpm --filter @video/render kit -- storyboard                  # 每镜 3 still + manifest
pnpm --filter @video/render kit -- video                       # 只渲染 stills 通过的章
pnpm --filter @video/render kit -- storyboard --timeout-ms 120000  # 超时中止
```

`demo` 的产物落在 `out/demo/<ratio>/`：`props.json`、`ch01-video.mp4`、`ch01.mp4`、`<name>-final.mp4`、`manifest.json`。
`out/` 与 `public/assets/` 都是本机中间产物，不入库；不要把生成的 wav / logo 提交。

人声默认读 `packages/spec/fixtures/audio/demo-15s.wav`（32k / mono / 16bit / 480000 样本），
BGM 默认读 `packages/spec/fixtures/audio/demo-bgm-15s.wav`；`--voice <path>` 可显式覆盖人声。
demo 不再合成占位人声；没有真实素材时直接报错，`summary.json` 记录 `voice.source`
与 `finalAcceptance`（默认 A fixture 为 `true`）。

`fixtures/assets.json` 只是 fixture/demo 的扁平映射（`sha256 → 相对路径`），
不是生产 resolver 契约；需要元数据时另起 `assets.v2.json`，不原地改结构。
生产素材解析以 infra 的 `resolveAsset` 为准（见 `ISSUE.md` #3）。
demo 通过 `AssetResolver` 把 fixture assetId 映射到本地 public 路径，不写回 spec。

## 验收（本机 RTX 4060 Laptop / 16GB）

`demo` 默认渲 fixture 前 450 帧（15s @ 30fps），两版都跑：

| 比例 | 总耗时 | 逐镜头渲染 | 终混 | 成片 |
|---|---|---|---|---|
| 9:16 1080×1920 | 51.0s（bundle 5.1s） | 43.4s（6 镜，平均 7.1s，最慢 8.3s） | 1.2s | `out/demo/9x16/demo-9x16-final.mp4` |
| 16:9 1920×1080 | 43.6s（bundle 命中） | 41.0s（6 镜，平均 6.7s，最慢 8.4s） | 1.3s | `out/demo/16x9/demo-16x9-final.mp4` |

CI / 快速冒烟仍用 2s 切片：`pnpm --filter @video/render demo -- --seconds 2 --ratio 9x16`。

- 单镜头重渲：warm 6–10s（bundle 命中缓存，< 20s）。
- 逐帧一致性：`verify:frames` 重渲 450 帧，**450/450 一致**（重渲 46.5s / 39.5s）；digest 9:16 `f1a5feba…396970`，16:9 `869d1c4d…519a8`（`out/frame-proof.json`）。
- 响度：两版均 **−14.21 LUFS**，TP −11.45 dB。
- 文字溢出：`verify:overflow` 40 项全绿（最紧 924/946px）。
- 截图：`out/demo/9x16/screenshots/9x16-keyword.png`、`out/demo/16x9/screenshots/16x9-keyword.png`。
- 人声：**A 的 fixture** `packages/spec/fixtures/audio/demo-15s.wav`
  （`sha256:2793f1f8…5824d1`，960044 bytes，32kHz mono，15.0s，已随 A 合入）；
  demo 默认路径自动命中并标记 `finalAcceptance: true`，`--voice` 覆盖时标记 `false`。

> 首次渲染会下载 Chrome Headless Shell（约 150MB）。建议先跑
> `pnpm --filter @video/render exec remotion browser ensure`，否则第一次 demo 要多等几分钟。

## 输入契约

```ts
{
  fps, durationInFrames, size: { width, height },
  theme: { palette, font, logo?, caption, motion? },
  audio: { src, file? } | null,          // 整章人声轨
  bgm: { src, file?, gainDb, loop, duckingDb } | null,
  targetLufs,
  shots: [{
    id, from, durationInFrames, recipe: "talking-card" | "keyword",
    title, kicker?, bullets?,
    words: [{ t, f, n }],                // f = 镜内相对帧，n = 持续帧
    cues: [{ atFrame, action }],         // highlight / reveal / zoom / emphasize
    scene?: Scene                          // 物理 Scene：motion.atFrame，image.src
  }]
}
```

`scene` 是 Spec 0.4 `shots[].scene` 的物理形态：Spec 只写 `motion.atWord`，适配器换算成
`motion.atFrame`；`ImageLayer` 的 `assetId` 由 `AssetResolver` 换成 `src`。物理 props 里
出现 `atWord` / `assetId` 会被直接拒绝。

`assertPhysicalProps` 会拒掉任何非物理字段（`*Ms`、`*Millis`、`*Sample`、`*Seconds`、`script`、`segments`、`fromWord`/`toWord`、`anchor`、`chars`、`score`），并对镜空档、Σ 帧不闭合、字越过镜头结尾报错。换稿只改 props，不改 TSX。

### 素材解析（AssetResolver）

`specToProps(spec, chapter, { assets })` 不再接受 `audio/bgm/logo` 直传路径，而是要求注入：

```ts
type AssetResolver = (assetId: string) => { src: string; file?: string };

specToProps(spec, chapter, {
  maxFrames: 450,
  assets: (assetId) => ({ src: "assets/voice.wav", file: "D:/assets/voice.wav" }),
});
```

- `src`：`staticFile()` 可读的 public 相对路径；`file`：ffmpeg 可读的绝对路径（可选）。
- 渲染层**不实现存储**：对象存储 / 本地目录 / URL 的解析由基础设施（F）或前端注入。
- 缺失 resolver、resolver 抛错、返回空 `src` 都会抛 `AssetResolverError`
  （`ASSET_RESOLVER_MISSING` / `ASSET_NOT_RESOLVED`，带 `assetId`），不会静默回退到某个默认路径。
- `chapter.measurement.asset.id`、`spec.audio.bgm.assetId`、`spec.theme.logo.assetId` 都经过 resolver。

#### eval / Agent 接入（最小示例）

```ts
import { runProject, specToProps } from "@video/render";
import path from "node:path";

const publicDir = path.resolve("eval/out/probe/public");      // 调用方自己的素材目录
const assets = (assetId: string) => ({
  src: `assets/${assetId.replace("sha256:", "")}.wav`,         // Remotion staticFile 读
  file: path.join(publicDir, "assets", `${assetId.replace("sha256:", "")}.wav`), // ffmpeg 读
});

const props = specToProps(spec, chapter, { maxFrames: 450, assets });
await runProject({
  name: "probe",
  chapters: [props],
  outDir: path.resolve("eval/out/probe"),
  publicDir,                                                   // 显式传：不存在会抛错
});
```

- `src` 必须落在 `publicDir` 下，Remotion 才能 `staticFile()`；
- `file` 省略时，渲染侧按 `publicDir + src` 拼 ffmpeg 路径；
- 同一份 `publicDir` 必须同时传给 `ensureBundle` / `runProject` / `renderShotFile` / `renderShotStill`，
  否则 bundle 元数据校验会拒绝。

### publicDir 规则（fresh checkout / CI）

- `packages/render/public/assets` 是本机 demo 产物，**不入库**；不要把生成的 wav / logo 提交。
- 生产 / CI / eval **必须显式传 `publicDir`**，缺失即报错，不掩盖配置错误。
- 未传 `publicDir` 时使用默认 `packages/render/public`：目录不存在会自动 `mkdir` 空目录后继续，
  因此 fresh worktree / CI 可以直接 bundle（空 public 合法，音频可用 `assets.file` 绝对路径）。
- `publicDir` 内容指纹进入 bundle 缓存键，换素材即换 bundle；`render-bundle.json` 记录 `publicDir`，
  `renderShotFile` / `renderShotStill` 渲染前会校验。

### M1 recipe 边界

M1 只实现 `talking-card` / `keyword` 两套模板。`data-viz` / `code-demo` 在 `specToProps` 阶段
直接抛 `RecipeNotImplementedError`（`code = "RECIPE_NOT_IMPLEMENTED"`，带 `shotId` 与 `recipe`），
没有 fallback 映射；M2 再补两套模板。

映射表以 `m1RenderRecipe` 为唯一来源（G 已删除自写映射）：

| spec recipe | M1 渲染 recipe |
|---|---|
| `talking-card` | `talking-card` |
| `keyword` | `keyword` |
| `data-viz` | `keyword` |
| `code-demo` | `talking-card` |

未知 recipe 直接抛错，不猜。需要跑 M1 demo / 预览时，显式调用共享函数：

```ts
import { m1RenderRecipe } from "@video/render/m1-demo"; // 纯子路径：无 Remotion / Node / ffmpeg
import { applyM1DemoSubstitution, M1_DEMO_ONLY } from "@video/render";

m1RenderRecipe("code-demo"); // "talking-card"

const { spec, substitutions } = applyM1DemoSubstitution(rawSpec);
// mode = M1_DEMO_ONLY
// substitutions = [{ marker: "M1_RECIPE_SUBSTITUTED", shotId: "sh03", from: "data-viz", to: "keyword" }, ...]
```

- `scripts/m1-fixture.ts` 只是该函数的 demo 入口，保留到 M2；实现完成后删除。
- 每次替换都记录 `M1_RECIPE_SUBSTITUTED` + `shotId`，demo 日志逐条打印，不静默。
- **G 的预览与 D 的出片必须调用同一个 `applyM1DemoSubstitution`**，不得各端自写映射；
  这样预览与成片是同一份降级结果。
- 生产路径不传这个函数，`specToProps` 默认继续拒绝未实现 recipe。

## 合成链（design §9.2）

```
逐镜头 video-only（缓存键 = 镜头 props hash + 渲染版本）
  → 章内 concat -c copy
  → mux 章音频（AAC 48k）
  → 章与章 concat
  → 终混：-c:v copy -af loudnorm=I=-14:TP=-1.5，BGM 按 duckingDb 避让人声
```

- 渲染并发固定 **2**（16GB 内存约束），在 `remotion.config.ts` 与 `pipeline/render.ts` 双处体现；
- 帧图用 PNG、h264 / crf 18 / yuv420p；
- 同一 `runProject` 内所有章必须 fps / size / theme / bgm / targetLufs 一致，否则直接报错；
- **bundle 键包含 publicDir 内容指纹**；`renderShotFile` / `renderShotStill` 会校验
  `render-bundle.json` 中的 `publicDir` 与内容指纹，素材变化必须重新 `ensureBundle`，
  不再读 bundle 缓存目录里的副本（eval ISSUE #1）；
- 镜头缓存键同时包含 publicDir 指纹：换 logo / 插图 / 人声即换镜头文件；
- 输出 `manifest.json` 记录 bundle 键、publicDir 指纹、逐镜耗时/命中缓存、实测 LUFS 与真峰值，便于复现与对账。

## 目录

| 路径 | 内容 |
| --- | --- |
| `src/types.ts` | `Props` 物理层类型（唯一输入） |
| `src/assets.ts` | `AssetResolver` 接口与显式失败（不实现存储） |
| `src/m1-demo.ts` | `M1_DEMO_ONLY` 显式 recipe 替换（仅 demo / 预览） |
| `src/props.ts` | `validateProps` / `assertPhysicalProps`，禁语义字段 |
| `src/adapters/fromSpec.ts` | Spec → Props；`withSize` 切画幅 |
| `src/recipes/` | `talking-card` 与 `keyword` 两套版式 |
| `src/text/` | 断行/字号自适应、字幕分页 |
| `src/pipeline/` | bundle 缓存、单镜渲染、章拼接、终混、ffmpeg 封装 |
| `src/kit/` | 视觉模块：Scene 物理模型、12 运动、6 个 M1 block、锚点几何、注册表/校验、图层、背景 |
| `cli/` | demo / still / render-shot / 两个验收脚本 / `kit` |
| `scripts/` | 硬编码时间检查、demo 素材合成、M1 夹具显式替换 |

## Motion Kit（M1：6 blocks + 故事板门）

设计：`docs/visual-system-v1.0.md`。一句话：Agent 不写 TSX，而是选「block + 槽位 + 图层 + 运动」；
帧由代码派生，模块由注册表统一暴露给工具和 Skill。

M1 只做 **9:16 × 1080p / 6 个 block**：

| block | 锚点路径（样例） |
|---|---|
| `hero-statement` | 大圆环 / 大色块（single 19.4%） |
| `stat-slam` | chart counter（chart 28.8%） |
| `split-compare` | 两侧色块（single 21.7%） |
| `list-reveal` | ≥3 编号圆点组（group 20.2%） |
| `data-chart` | 图表本身（chart 48.0%） |
| `title-card` | 大色块 / 章节数字（single 20.1%） |

`process / diagram / image-focus / quote` 是 M2；M1 不注册、不渲染，遇到直接
`BLOCK_NOT_IMPLEMENTED` / `SCENE_BLOCK_NOT_IMPLEMENTED`，不静默降级。

```bash
pnpm --filter @video/render kit -- list          # 模块目录（block / motion / transition / backdrop）
pnpm --filter @video/render kit -- describe stat-slam
pnpm --filter @video/render kit -- validate      # 6 个 M1 镜头：scene + slots + 锚点
pnpm --filter @video/render kit -- storyboard    # 每镜 3 still（10% / 50% / 85%）+ manifest
pnpm --filter @video/render kit -- video         # 只读 storyboard manifest 通过的章
pnpm --filter @video/render kit -- storyboard --timeout-ms 120000   # 超时中止
pnpm --filter @video/render kit -- video --timeout 120                # 秒；也支持 --timeout-ms
pnpm --filter @video/render kit -- skill         # 由注册表生成 SKILL.md → out/kit/SKILL.md
pnpm --filter @video/render kit -- stills        # 旧接触表入口
pnpm --filter @video/render kit -- video --film  # 旧 32s 样片
pnpm --filter @video/render kit -- video --reference  # 12s 参考级样片（月亮/轨道/聚光灯人物）
pnpm --filter @video/render kit -- caption       # 字幕高亮 char/phrase/line/none 对比
```

产物：

- `out/kit/storyboard/stills/shNN-fNNNN.png`：每镜恰好 3 张；
- `out/kit/storyboard/storyboard.json`：`schemaVersion=storyboard@1`、`propsHash`、
  `blockManifestVersion`、逐镜 `anchorPct / anchorPath / errors / warnings / pass`；
- `out/kit/video/kit-m1.mp4`：只有在 manifest 全部 pass、`propsHash` 与当前 props 一致、
  18 张 still 都存在时才允许渲染。

### 中止 / 超时（AbortSignal）

渲染入口统一支持 `AbortSignal`：

```ts
renderShotStill({ ..., signal });
renderShotFile({ ..., signal });
renderChapter({ ..., signal });
runProject({ ..., signal });
renderStoryboard(manifest, props, { signal, renderStill, ... }); // 纯循环 + 注入 I/O
```

- Remotion 只认 `cancelSignal`；渲染层用 `makeCancelSignal()` 把 `AbortSignal` 桥接过去。
- `AbortSignal.timeout()` 归类为 `TIMEOUT`，其他取消为 `ABORTED`；抛 `RenderAbortError`，
  带 `stage / shotId / output / reason`，`toJSON()` 可直接给工具层。
- CLI 超时退出码：`TIMEOUT=124`，`ABORTED=130`，并输出结构化 JSON。
- `kit -- storyboard` 中止后：不再调用后续 `renderStill`，删除本轮未完成 / 已写出的 still，
  开跑前删除旧 manifest，只有全部成功后才写新的 `storyboard.json`；不会留下 pass=true 半成品。
- `kit -- video` 中止后：删除未完成的章视频 / concat 列表，已完成镜头缓存保留。
- 正常路径不受影响：不传 `signal` 时行为与旧版一致。

### Scene 契约与适配边界

- **Scene 唯一 schema 在 `@video/spec`**（`packages/spec/src/scene.ts`）；
  `packages/render/src/kit/schema.ts` 只做兼容再导出，不再有第二份字段表。
- Spec 只写 `motion.atWord`；`src/adapters/fromSpec.ts` 是唯一把 `atWord → atFrame`
  的地方，帧由 `sampleToFrame()` 派生。
- `shots[].scene` 存在时以 scene 为唯一视觉契约，recipe/title/bullets 只作 legacy 标签；
  无 scene 才走 legacy recipe。
- 未知 block / slot / preset / 越界 atWord 直接失败，不 clamp、不降级。
- `ImageLayer` 在 Spec 里只有 `assetId`；适配器必须经 `AssetResolver` 得到 `src`，
  物理 props 里出现 `assetId` / `atWord` 会被 `assertPhysicalProps` 拒绝。

### 视觉锚点（硬规则）

满足任意一条：

1. 单个非文字层与安全区交集 ≥ 6%（安全区 x∈[6%,94%]，y∈[8%,87.5%]）；
2. 可见 `chart` / `image`；
3. ≥3 个独立形状/箭头，各自 ≥0.3% 安全区，联合 bbox ≥6%。

不计：text、字幕、背景/backdrop、单独 logo、ghost/label、1px 细线。
纯文字 **0 容忍**。

- `ShotProps.scene?` 存在时走 `SceneRenderer`；缺失时走原 `talking-card` / `keyword`，旧行为不变。
- 已实现 6 个 M1 block、12 个运动、4 个背景母题、镜头内入场转场；bridge 与 16:9 在 M2。
- `skills/motion-director.md` 是 `kit -- skill` 的提交版产物，**不要手改**；改注册表后重新生成。
- 字幕高亮：`theme.caption.highlight = "char" | "phrase" | "line" | "none"`，默认 `char`；
  kit 样片用 `phrase`（标点 / 最多 4 字一组）。分组只发生在显示层，不改词流。

## 依赖与理由

标准库不够的地方：

- `remotion` / `@remotion/bundler` / `@remotion/renderer` / `@remotion/cli`：逐帧确定性渲染与 Chromium 打包，自研等于重写一遍合成器；
- `react` / `react-dom` 19：Remotion 4 的组件运行时；
- `zod`：props 结构校验与严格对象（未知字段直接拒），与 `@video/spec` 同版本；
- `@fontsource/noto-sans-sc`：中文字体随包自带，避免依赖系统字体导致跨机渲染不一致；
- `@fontsource/noto-serif-sc`：参考片式大字号 serif 标题；同样随 bundle 打包，跨机一致；
- `tsx`：直接跑 TS 测试与 CLI，不引入额外构建链；
- `@video/spec`（workspace）：Scene 唯一 schema 来源（`SceneSchema`）+ fixture / 类型；
  只在 Node 侧校验与适配，不进浏览器组件；
- `@video/tts`（workspace）：demo/CLI 的占位音轨需要 16-bit mono WAV，统一用它的
  `encodeWav`，避免在 render 里维护第三份 RIFF 头。**只在 CLI/scripts/test 引用，
  不进 Remotion 浏览器组件**。

## 不变量

1. 时间只有整数帧，毫秒是派生量；不给 props 写入毫秒字段。
2. 渲染只读 Spec 与物理 props，不写回任何文件（`out/` 除外）。
3. 渲染结果可复现：`verify:frames` 比对 PNG 解码后的逐帧字节，而不是 mp4 容器哈希。
4. 章节边界靠停顿切分保证，渲染层不改时间轴。

## 测试

`test/` 覆盖：props 守卫、字幕断行与镜头布局、Spec → Props 适配（含 0.4 scene /
`atWord → atFrame` / ImageLayer resolver）、终混参数（ducking 表达式、两章后移、无写死秒数）、
scene schema（唯一来源 @video/spec）、slots、视觉锚点（single/chart/group/纯文字/1px/logo）、
文本溢出、storyboard manifest 与出片门、中止/超时（ABORTED/TIMEOUT、停止后续 still、
清理半成品与旧 manifest）、确定性、6 block golden、集成边界
（AssetResolver 缺失/失败、RECIPE_NOT_IMPLEMENTED、`m1RenderRecipe` 四类映射与未知 recipe、
M1_DEMO_ONLY marker + shotId、`@video/render/m1-demo` 纯子路径、bundle 键纳入 publicDir）。
共 90 项，均为纯计算 + 两次临时目录 bundle（不依赖 `public/assets`），不需要 GPU。
