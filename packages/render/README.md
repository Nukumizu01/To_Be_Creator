# @video/render

物理 props → 逐镜头 Remotion 渲染 → 章内拼接 → 终混（-14 LUFS）。

输入只有 `Props`（帧、像素、dB、颜色），不查库、不调模型、不回写 Spec。设计依据：`docs/design-v1.0.md` §9。

## 命令

```bash
pnpm --filter @video/render typecheck
pnpm --filter @video/render test

# fixture → 物理 props → 9:16 / 16:9 两版成片（读 spec fixtures 的 15s 真实音轨，不调 TTS）
pnpm --filter @video/render demo
pnpm --filter @video/render demo -- --seconds 2 --ratio 9x16   # 冒烟

pnpm --filter @video/render still -- --shot sh01 --frame 42    # 单帧 PNG
pnpm --filter @video/render render:shot -- --shot sh01         # 单镜头 video-only
pnpm --filter @video/render verify:frames                      # 重渲一遍逐帧比对
pnpm --filter @video/render verify:overflow                    # 文案越界体检
pnpm --filter @video/render lint:hardcoded-time                # 禁止写死秒数/毫秒
```

`demo` 的产物落在 `out/demo/<ratio>/`：`props.json`、`ch01-video.mp4`、`ch01.mp4`、`<name>-final.mp4`、`manifest.json`。
`out/` 是本机中间产物，不入库。

音轨来自 `packages/spec/fixtures/audio/demo-15s.wav` 与 `demo-bgm-15s.wav`
（32k / mono / 16bit / 480000 样本），demo 通过 `fixtures/assets.json`
的 sha256 清单定位并校验，不再在运行时合成占位音频。

`fixtures/assets.json` 只是 fixture/demo 的扁平映射（`sha256 → 相对路径`），
不是生产 resolver 契约；需要元数据时另起 `assets.v2.json`，不原地改结构。
生产素材解析以 infra 的 `resolveAsset` 为准（见 `ISSUE.md` #3）。

## 验收（本机 RTX 4060 Laptop / 16GB）

`demo` 默认渲 fixture 前 450 帧（15s @ 30fps），两版都跑：

| 比例 | 总耗时 | 逐镜头渲染 | 终混 | 成片 |
|---|---|---|---|---|
| 9:16 1080×1920 | 71.9s | 61.9s（6 镜，平均 10.1s，最慢 11.8s） | 1.8s | `out/demo/9x16/demo-9x16-final.mp4` |
| 16:9 1920×1080 | 64.3s | 60.7s（平均 9.9s，最慢 11.7s） | 1.8s | `out/demo/16x9/demo-16x9-final.mp4` |

- 单镜头重渲：`sh03` 83 帧 **11.7s**（bundle 命中缓存，< 20s）。
- 逐帧一致性：重渲 450 帧，**450/450 一致**；digest 9:16 `f1a5feba…396970`，16:9 `869d1c4d…519a8`（`out/frame-proof.json`）。
- 响度：两版均 **−14.16 LUFS**，TP −11.41 dB。
- 文字溢出：`verify:overflow` 40 项全绿（最紧 924/946px）。
- 截图：`out/demo/9x16/screenshots/9x16-keyword.png`、`out/demo/16x9/screenshots/16x9-keyword.png`。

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
- 输出 `manifest.json` 记录 bundle 键、逐镜耗时/命中缓存、实测 LUFS 与真峰值，便于复现与对账。

## 目录

| 路径 | 内容 |
| --- | --- |
| `src/types.ts` | `Props` 物理层类型（唯一输入） |
| `src/props.ts` | `validateProps` / `assertPhysicalProps`，禁语义字段 |
| `src/adapters/fromSpec.ts` | Spec → Props；`withSize` 切画幅 |
| `src/recipes/` | `talking-card` 与 `keyword` 两套版式 |
| `src/text/` | 断行/字号自适应、字幕分页 |
| `src/pipeline/` | bundle 缓存、单镜渲染、章拼接、终混、ffmpeg 封装 |
| `cli/` | demo / still / render-shot / 两个验收脚本 |
| `scripts/` | 硬编码时间检查、demo logo 生成（音频已改为 spec fixtures） |

## 依赖与理由

标准库不够的地方：

- `remotion` / `@remotion/bundler` / `@remotion/renderer` / `@remotion/cli`：逐帧确定性渲染与 Chromium 打包，自研等于重写一遍合成器；
- `react` / `react-dom` 19：Remotion 4 的组件运行时；
- `zod`：props 结构校验与严格对象（未知字段直接拒），与 `@video/spec` 同版本；
- `@fontsource/noto-sans-sc`：中文字体随包自带，避免依赖系统字体导致跨机渲染不一致；
- `tsx`：直接跑 TS 测试与 CLI，不引入额外构建链；
- `@video/spec`（workspace）：只作为 fixture 与 `Spec → Props` 的类型来源，运行时不读库。

## 不变量

1. 时间只有整数帧，毫秒是派生量；不给 props 写入毫秒字段。
2. 渲染只读 Spec 与物理 props，不写回任何文件（`out/` 除外）。
3. 渲染结果可复现：`verify:frames` 比对 PNG 解码后的逐帧字节，而不是 mp4 容器哈希。
4. 章节边界靠停顿切分保证，渲染层不改时间轴。

## 测试

`test/` 覆盖四类：props 守卫、字幕断行与镜头布局、Spec → Props 适配、终混参数（ducking 表达式、两章后移、无写死秒数）。均为纯计算，不需要 GPU。
