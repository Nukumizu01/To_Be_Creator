# @video/worker — M1 本地渲染队列

单进程 worker + SQLite job 表 + 渲染子进程。M1 不引入 Redis / BullMQ：

- 单机、单 worker、同一时间只允许一个重负载 job；
- `node:sqlite` 是 Node 22 标准库，事务 claim / UNIQUE dedupe / 崩溃恢复已经够用；
- 渲染放子进程，超时可直接 kill，不污染 worker 主循环。

## 命令

```bash
pnpm --filter @video/worker run worker     # 常驻 worker
pnpm --filter @video/worker test
pnpm --filter @video/worker typecheck
```

## 状态机

```
queued → rendering(%) → encoding → done
   ↑          │             │
   └── retry ─┴── retry ────┘   （失败 3 次后 failed）
```

- claim 是 `BEGIN IMMEDIATE` 事务；重启时 `recoverInterrupted()` 把 `rendering/encoding` 放回 queued。
- 失败退避：2s / 4s / 8s（上限 30s）。
- `dedupe_key = specId:revision:scale` 唯一；API 的 render 重放只命中同一个 job。
- 超时：`WORKER_JOB_TIMEOUT_MS`（默认 15 分钟），到点 kill 子进程再按重试规则处理。
- 单线程串行：一个 job 渲染完才 claim 下一条。TTS 在 API 进程执行，渲染在 worker，
  agent 只会在 TTS/对齐/分镜结束后入队，因此 M1 的 TTS 与渲染不重叠。

## 回调

渲染成功后 POST `API_BASE_URL/threads/:id/render/callback`：

```json
{
  "idempotencyKey": "render_<jobId>",
  "resume": { "kind": "render", "status": "done", "mp4": "…", "timeline": [{ "shotId": "sh01", "startSample": 0, "endSample": 96000 }] }
}
```

回调失败会按 10s 退避重试；API 侧按 `idempotencyKey` 去重，重放不重复扣费、不重复渲染。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `WORKER_DB` | `.data/worker/jobs.db` | 与 API 共用的 job 表 |
| `WORKER_OUT_ROOT` | `out/worker/<jobId>` | 渲染产物根目录 |
| `WORKER_RENDER_CACHE` | render 包默认缓存 | bundle / 镜头缓存 |
| `WORKER_JOB_TIMEOUT_MS` | `900000` | 单 job 硬超时 |
| `WORKER_POLL_MS` | `1000` | 空队列轮询 |
| `WORKER_CALLBACK_TOKEN` | `m1-local-worker` | 与 API 共享的回调令牌 |
| `API_BASE_URL` | `http://127.0.0.1:8788` | 回调地址 |

## 依赖与理由

| 依赖 | 为什么标准库不够 |
|---|---|
| `@video/render` | 渲染链（Remotion / ffmpeg / 终混）只在 render 包；worker 不复制 |
| `@video/spec` | 读取 timed Spec 的镜头/词流/音频账本，类型来自唯一契约 |
| `tsx` | 直接跑 TypeScript 子进程；不额外引入构建步骤 |
| `node:sqlite` | 标准库自带；单机 job 表不需要外部服务 |
