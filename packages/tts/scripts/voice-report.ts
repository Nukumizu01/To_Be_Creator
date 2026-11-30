/**
 * 打印当前音色 profile 与权重哈希。
 *
 * 用法：
 *   pnpm --filter @video/tts voice:report
 *
 * 只读：不启动服务、不改 weight.json，只对文件做 SHA-256。
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import {
  DEFAULT_GSV_PARAMS,
  GSV_ENGINE_BUILD,
  assertWeightJsonConsistent,
  dataRoot,
  engineRoot,
  getVoiceProfile,
  resolveVoiceProfile,
  type ResolvedVoiceProfile,
} from "../src/index.js";

function summarize(profile: ResolvedVoiceProfile): Record<string, unknown> {
  return {
    profileId: profile.profileId,
    role: profile.role,
    engineBuild: profile.engineBuild,
    engineVariant: profile.engineVariant,
    voiceVersion: profile.voiceVersion,
    configPath: profile.configPath,
    configHash: profile.configHash,
    refAudioSampleRate: profile.refAudioSampleRate,
    promptText: profile.promptText,
    gpt: profile.hashes.gpt,
    sovits: profile.hashes.sovits,
    refAudio: profile.hashes.refAudio,
  };
}

const report: Record<string, unknown> = {
  engineRoot: engineRoot(),
  dataRoot: dataRoot(),
  engineBuild: GSV_ENGINE_BUILD,
  weightJson: null,
  weightJsonRoles: null,
  profiles: [],
  problems: [],
};

const problems: string[] = [];
const profiles: Record<string, unknown>[] = [];

for (const name of ["firefly", "silverwolf"] as const) {
  try {
    const resolved = resolveVoiceProfile(getVoiceProfile(name), DEFAULT_GSV_PARAMS);
    profiles.push(summarize(resolved));
  } catch (error) {
    problems.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const weightJsonPath = path.join(engineRoot(), "weight.json");
if (existsSync(weightJsonPath)) {
  try {
    const parsed = JSON.parse(readFileSync(weightJsonPath, "utf8")) as unknown;
    report["weightJson"] = parsed;
    report["weightJsonRoles"] = assertWeightJsonConsistent(parsed);
  } catch (error) {
    problems.push(`weight.json: ${error instanceof Error ? error.message : String(error)}`);
  }
} else {
  problems.push(`weight.json 不存在：${weightJsonPath}`);
}

report["profiles"] = profiles;
report["problems"] = problems;

console.log(JSON.stringify(report, null, 2));
if (problems.length > 0) process.exitCode = 1;
