# @video/style

Style Pack：整片视觉规格的唯一来源。Agent 只写语义，渲染层按 pack 展开。

## 6 个内置 Pack

| id | 定位 | 字体 | 背景 / 运动 |
|---|---|---|---|
| `noir-cinema` | 认知反差、悬念解释 | Noto Sans SC | atmosphere / noir-cinema-slow |
| `parchment` | 历史、人文、引用 | Noto Serif SC | paper / parchment-ink |
| `whiteboard-handdrawn` | 教程、步骤拆解 | Noto Sans SC | grid / hand-drawn |
| `vox-collage` | 观点、热点、社会现象 | Noto Sans SC | collage / vox-collage |
| `blueprint` | 技术、架构、代码 | Noto Sans SC | grid / blueprint |
| `minimal-editorial` | 品牌、产品发布、人物 | Noto Serif SC | paper / editorial-minimal |

每个 pack 含：palette、字体层级、背景语法、母题白名单、运动、硬约束、参考帧、prompt。

## 参考帧

`references/<id>.png` 由 `style:baseline` 生成（360×640，同一镜同一帧），
与 `packages/render/fixtures/style-baseline.json` 的 hash 一起作为 golden still 基线。

## 使用

```ts
import { chooseStylePack, compileStyle, getStylePack } from "@video/style";

const pack = chooseStylePack({ brief: { topic: "后端架构与接口设计" } }); // blueprint
const compiled = compileStyle(pack); // → theme + scene 默认值
```

选择优先级：显式 `stylePack` > `AGENT_STYLE_PACK` > 内容推断（`AGENT_STYLE_AUTO=0` 可关闭）。

## 命令

```bash
pnpm --filter @video/render style:compare   # 6 风格抽帧 + contact-sheet
pnpm --filter @video/render style:baseline  # 重写 baseline + 参考帧
pnpm --filter @video/render style:check     # 重新渲染并比对 hash / 字体 / motion / palette
```
