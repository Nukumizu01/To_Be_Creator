# ISSUE：worker 章节并行渲染（跨目录改动）

## 状态

- 提出：2026-02（Phase 5）
- 涉及目录：`services/worker/`（本文件所在目录）
- 关联：`apps/agent/src/director/chapter-parallel.ts`（拆分/合并契约，只读参考）
- 未改动：根 `ISSUE.md`（并行会话正在修改，避免覆盖）

## 背景

`services/worker/src/render-job.ts` 目前只渲染 `spec.chapters[0]`：

```ts
const chapter = spec.chapters[0];
if (!chapter) throw new Error("render job 的 Spec 没有 chapter");
```

因此多章 Spec 会被静默截断，与 `docs/design-v1.0.md`「章节独立、可并行」冲突。

## 变更

新增 `services/worker/src/chapter-jobs.ts`：

1. `splitChapterSpecs(spec)`：把多章 Spec 拆成每章一个单章 Spec（chapter 内容不变，仅 `chapters` 变为 1 项），并给出稳定 dedupe key；
2. `runChapterQueue(...)`：按章渲染，默认并发 2（RTX 4060 Laptop / 16GB），结果按章序返回，失败隔离；
3. `mergeChapterTimelines(...)` / `mergeChapterResults(...)`：ffmpeg concat（`@video/render` 的 `concatChapters`）合并每章 mp4，时间线按累计 offset 展开；
4. `renderChapteredJob(job)`：单章走原路径；多章走「拆分 → 并行渲染 → 合并」。

`render-child.ts` 改为调用 `renderChapteredJob`，对上层 job 协议与回调格式保持不变。

## 为什么不直接 import `runChaptersParallel`

`apps/agent` 已依赖 `@video/worker`（enqueue / resume）。若 worker 反向依赖 `@video/agent` 会形成包级循环，并让渲染进程拉起整个 Agent 运行时（LangGraph / SQLite 迁移等）。

因此 worker 侧实现同构的调度器，接口与语义对齐 `runChaptersParallel`：

- 默认并发 2；
- 结果按 `index` 稳定排序；
- 失败隔离，支持 `failFast`；
- 预算/时间线合并口径一致。

后续若把该调度器提取到中立包（例如 `packages/render` 的 pipeline 层），可删除 worker 内实现并改为直接引用；届时需 render 目录所有者评审。

## 影响与回滚

- 单章 Spec 行为不变（fast path 直接调用 `renderJob`）。
- 多章 Spec 从「截断」变为「全章渲染 + 合并」。
- 回滚：`render-child.ts` 改回 `renderJob`，删除 `chapter-jobs.ts` 与对应测试即可。

## 验证

- `services/worker`：章节拆分、并发上限、失败隔离、时间线 offset、merge 校验与单章短路。
- 全仓 `pnpm -r test` / `pnpm -r typecheck`。
