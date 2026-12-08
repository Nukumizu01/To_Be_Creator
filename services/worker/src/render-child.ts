/**
 * 渲染子进程：单独进程跑 Remotion，父 worker 超时可直接 kill。
 *
 * 只更新本 job 的状态；失败由父进程统一走重试/退避。
 */

import { openJobStore, type JobStatus } from "./jobs.js";
import { renderChapteredJob } from "./chapter-jobs.js";

const id = process.argv[2];
if (!id) {
  console.error("用法：tsx src/render-child.ts <jobId>");
  process.exit(2);
}

const store = openJobStore();
const job = store.get(id);
if (!job) {
  console.error(`job 不存在：${id}`);
  process.exit(2);
}
if (job.status !== "rendering" && job.status !== "encoding") {
  console.error(`job ${id} 状态是 ${job.status}，不是 rendering/encoding`);
  process.exit(2);
}

try {
  const result = await renderChapteredJob(job, {
    outRoot: process.env["WORKER_OUT_ROOT"] ?? undefined,
    cacheDir: process.env["WORKER_RENDER_CACHE"] ?? undefined,
    log: (message) => console.error(message),
    onProgress: (status: "rendering" | "encoding", progress: number) => {
      store.setProgress(id, status as JobStatus, progress);
    },
  });
  store.succeed(id, result);
  console.log(JSON.stringify({ ok: true, jobId: id, mp4: result.mp4, manifest: result.manifest }));
  process.exit(0);
} catch (error) {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
}
