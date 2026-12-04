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
    cues: [{ atFrame, action }]          // highlight / reveal / zoom / emphasize
  }]
}
```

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
| `src/kit/` | 视觉模块：Scene、12 运动、4 版式、注册表/校验、图层、背景 |
| `cli/` | demo / still / render-shot / 两个验收脚本 / `kit` |
| `scripts/` | 硬编码时间检查、demo 素材合成、M1 夹具显式替换 |

## Motion Kit（v0.2 原型）

设计：`docs/visual-modules-v0.2.md`。一句话：Agent 不写 TSX，而是选「版式 + 图层 + 运动 + 转场」；
帧由代码派生，模块由注册表统一暴露给工具和 Skill。

```bash
pnpm --filter @video/render kit -- list          # 模块目录（block / motion / transition / backdrop）
pnpm --filter @video/render kit -- describe stat-slam
pnpm --filter @video/render kit -- validate      # 4 个演示镜头走同一份 scene 校验
pnpm --filter @video/render kit -- stills        # 每镜 3 帧 → out/kit/stills
pnpm --filter @video/render kit -- video         # 20s 演示片 → out/kit/video/kit-demo.mp4
pnpm --filter @video/render kit -- stills --film # 32s 样片 24 张 still
pnpm --filter @video/render kit -- video --film  # 32.7s / 8 镜 → out/kit/film/video/kit-film.mp4
pnpm --filter @video/render kit -- caption       # 字幕高亮 char/phrase/line/none 对比
pnpm --filter @video/render kit -- video --film --highlight phrase
pnpm --filter @video/render kit -- skill         # 由注册表生成 SKILL.md → out/kit/SKILL.md
```

- `ShotProps.scene?` 存在时走 `SceneRenderer`；缺失时走原 `talking-card` / `keyword`，旧行为不变。
- `scene` 目前是**渲染层物理形态**（`atFrame`）；Spec 层的 `atWord → atFrame` 适配待地基 Agent 落地
  （见 `ISSUE.md` #7）。
- 已实现 4 个版式（`hero-statement` / `stat-slam` / `split-compare` / `list-reveal`）、12 个运动、
  4 个背景母题、5 种入镜转场；bridge 转场与 `data-chart` / `code-walk` 等版式在 P1。
- `skills/motion-director.md` 是 `kit -- skill` 的提交版产物，**不要手改**；改注册表后重新生成。
- 字幕高亮：`theme.caption.highlight = "char" | "phrase" | "line" | "none"`，默认 `char`；
  kit 样片用 `phrase`（标点 / 最多 4 字一组）。分组只发生在显示层，不改词流。

## 依赖与理由

标准库不够的地方：

- `remotion` / `@remotion/bundler` / `@remotion/renderer` / `@remotion/cli`：逐帧确定性渲染与 Chromium 打包，自研等于重写一遍合成器；
- `react` / `react-dom` 19：Remotion 4 的组件运行时；
- `zod`：props 结构校验与严格对象（未知字段直接拒），与 `@video/spec` 同版本；
- `@fontsource/noto-sans-sc`：中文字体随包自带，避免依赖系统字体导致跨机渲染不一致；
- `tsx`：直接跑 TS 测试与 CLI，不引入额外构建链；
- `@video/spec`（workspace）：只作为 fixture 与 `Spec → Props` 的类型来源，运行时不读库；
- `@video/tts`（workspace）：demo/CLI 的占位音轨需要 16-bit mono WAV，统一用它的
  `encodeWav`，避免在 render 里维护第三份 RIFF 头。**只在 CLI/scripts/test 引用，
  不进 Remotion 浏览器组件**。

## 不变量

1. 时间只有整数帧，毫秒是派生量；不给 props 写入毫秒字段。
2. 渲染只读 Spec 与物理 props，不写回任何文件（`out/` 除外）。
3. 渲染结果可复现：`verify:frames` 比对 PNG 解码后的逐帧字节，而不是 mp4 容器哈希。
4. 章节边界靠停顿切分保证，渲染层不改时间轴。

## 测试

`test/` 覆盖五类：props 守卫、字幕断行与镜头布局、Spec → Props 适配、终混参数（ducking 表达式、两章后移、无写死秒数）、
集成边界（AssetResolver 缺失/失败、RECIPE_NOT_IMPLEMENTED、`m1RenderRecipe` 四类映射与未知 recipe、M1_DEMO_ONLY marker + shotId、`@video/render/m1-demo` 纯子路径、bundle 键纳入 publicDir）。
共 45 项，均为纯计算 + 两次临时目录 bundle（不依赖 `public/assets`），不需要 GPU。
