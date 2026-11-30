/**
 * 对一份已存在的 api_v2 启动日志做离线握手。
 *
 * 用法：
 *   pnpm --filter @video/tts gsv:health -- firefly D:\cache\vibe-video\gsv\firefly.log
 *
 * 适合“服务是别人/脚本启的”场景：只读日志，不改进程。
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import {
  DEFAULT_GSV_PARAMS,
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

const logPath =
  process.argv[3] ??
  path.join(process.env["GSV_CACHE_DIR"] ?? "D:\\cache\\vibe-video\\gsv", `${profileName}.log`);

const voice = resolveVoiceProfile(getVoiceProfile(profileName), DEFAULT_GSV_PARAMS);
const expected = expectedHandshake(voice);
const log = readFileSync(logPath, "utf8");

const handshake = verifyHandshake(expected, {
  startup: parseGsvStartup(log),
  logTail: log,
});
console.log(JSON.stringify({ logPath, ...handshakeJson(handshake) }, null, 2));
