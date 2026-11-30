/**
 * 启动 GPT-SoVITS 并完成握手。
 *
 * 用法：
 *   pnpm --filter @video/tts gsv:serve -- firefly
 *   pnpm --filter @video/tts gsv:serve -- silverwolf 9880
 *
 * 做的事：
 * 1. 读 `packages/tts/config/tts_infer.<profile>.yaml` 并算 configHash；
 * 2. 用该配置启动 `api_v2.py -c <repo>/packages/tts/config/...`；
 * 3. 解析启动日志的 `TTS Config` 块，校验 device/is_half/version/权重路径；
 * 4. CUDA 不可用导致 CPU 回退、权重不符、端口没起来 → 杀进程并 exit 1；
 * 5. 通过后把 health JSON 写到 `D:\cache\vibe-video\gsv\<profile>.health.json`，继续前台运行。
 */

import { spawn } from "node:child_process";
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import {
  DEFAULT_GSV_PARAMS,
  engineRoot,
  expectedHandshake,
  getVoiceProfile,
  handshakeJson,
  parseGsvStartup,
  resolveVoiceProfile,
  verifyHandshake,
} from "../src/index.js";

const profileName = (process.argv[2] ?? "firefly").trim();
if (profileName !== "firefly" && profileName !== "silverwolf") {
  console.error(`profile 必须是 firefly 或 silverwolf，实际：${profileName}`);
  process.exit(2);
}
const port = (process.argv[3] ?? process.env["GSV_PORT"] ?? "9880").trim();
if (!/^\d+$/.test(port)) {
  console.error(`端口必须是整数，实际：${port}`);
  process.exit(2);
}

const cacheRoot = process.env["GSV_CACHE_DIR"] ?? "D:\\cache\\vibe-video\\gsv";
mkdirSync(cacheRoot, { recursive: true });
const logPath = path.join(cacheRoot, `${profileName}.log`);
const healthPath = path.join(cacheRoot, `${profileName}.health.json`);
// 防止启动失败时读到上一轮 health，误判为已就绪。
rmSync(healthPath, { force: true });

const voice = resolveVoiceProfile(getVoiceProfile(profileName), DEFAULT_GSV_PARAMS);
const expected = expectedHandshake(voice);

const root = engineRoot();
const pythonPath = process.env["GSV_PYTHON"]?.trim() || path.join(root, "runtime", "python.exe");
const python = existsSync(pythonPath) ? pythonPath : "python";
const configPath = voice.configPath;
// api_v2 的 TTS_Config.save_configs() 会在启动时**原地重写** -c 指向的文件
// （init_t2s_weights / init_vits_weights 都会调用）。为了不污染仓库配置，
// 用一份字节相同的运行副本；repo 文件保持为唯一真相源。
const runConfigPath = path.join(cacheRoot, `${profileName}.run.yaml`);
copyFileSync(configPath, runConfigPath);

console.log(
  JSON.stringify(
    {
      action: "start",
      profileId: voice.profileId,
      configPath,
      runConfigPath,
      configHash: voice.configHash,
      weights: {
        gpt: voice.hashes.gpt.sha256,
        sovits: voice.hashes.sovits.sha256,
      },
      logPath,
      healthPath,
      command: `${python} -I api_v2.py -c ${runConfigPath} -a 127.0.0.1 -p ${port}`,
      cwd: root,
    },
    null,
    2,
  ),
);

const logStream = createWriteStream(logPath, { flags: "w" });
const child = spawn(
  python,
  ["-I", "api_v2.py", "-c", runConfigPath, "-a", "127.0.0.1", "-p", port],
  {
    cwd: root,
    env: {
      ...process.env,
      PYTHONIOENCODING: "utf-8",
      // 8GB 显存 + 桌面/游戏占用：减少碎片，避免 decode 时 OOM。
      PYTORCH_CUDA_ALLOC_CONF:
        process.env["PYTORCH_CUDA_ALLOC_CONF"] ?? "expandable_segments:True",
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);

let logTail = "";
let verified = false;
let finished = false;

const startupTimer = setTimeout(() => {
  if (verified) return;
  console.error(`启动握手超时（180s）：${logPath}`);
  child.kill();
  process.exit(1);
}, 180_000);

function appendLog(chunk: Buffer): void {
  logStream.write(chunk);
  logTail = (logTail + chunk.toString("utf8")).slice(-262_144);
  if (verified || !/Uvicorn running on http/i.test(logTail)) return;

  verified = true;
  clearTimeout(startupTimer);
  try {
    const handshake = verifyHandshake(expected, {
      startup: parseGsvStartup(logTail),
      logTail,
    });
    const health = handshakeJson(handshake);
    writeFileSync(healthPath, `${JSON.stringify(health, null, 2)}\n`, "utf8");
    console.log(JSON.stringify({ action: "health", ...health }, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    child.kill();
    process.exit(1);
  }
}

child.stdout?.on("data", appendLog);
child.stderr?.on("data", appendLog);

child.on("error", (error) => {
  console.error(`启动失败：${error.message}`);
  process.exit(1);
});

child.on("close", (code) => {
  finished = true;
  clearTimeout(startupTimer);
  logStream.end();
  if (!verified) {
    console.error(`api_v2 在握手完成前退出（code=${String(code)}），日志：${logPath}`);
    process.exit(1);
  }
  console.log(JSON.stringify({ action: "exit", code, healthPath }, null, 2));
  process.exit(code ?? 0);
});

function shutdown(): void {
  if (finished) return;
  console.log(JSON.stringify({ action: "shutdown" }));
  child.kill();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
