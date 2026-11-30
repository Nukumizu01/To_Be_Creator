import { Config } from "@remotion/cli/config";

/**
 * Remotion 全局配置。
 * - concurrency 2：AGENTS.md 的机器约束（16GB 内存）
 * - PNG 帧：无损，逐帧哈希才可信
 * - h264 / crf 18 / yuv420p：平台通用
 */
Config.setConcurrency(2);
Config.setVideoImageFormat("png");
Config.setCodec("h264");
Config.setCrf(18);
Config.setPixelFormat("yuv420p");
Config.setEntryPoint("./src/entry.tsx");
