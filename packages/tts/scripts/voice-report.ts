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

import { roundDiv } from "@video/spec";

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
    defaultRef: profile.defaultRef,
    refs: Object.values(profile.refs).map((ref) => ({
      emotion: ref.emotion,
      version: ref.version,
      path: ref.path,
      sha256: ref.sha256,
      sampleRate: ref.sampleRate,
      durationMs: roundDiv(ref.durationSamples * 1000, ref.sampleRate),
      peak: ref.peak,
      promptText: ref.promptText,
    })),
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
  warnings: [],
};

const problems: string[] = [];
const warnings: string[] = [];
const profiles: Record<string, unknown>[] = [];

for (const name of ["firefly", "silverwolf"] as const) {
  try {
    const resolved = resolveVoiceProfile(getVoiceProfile(name), DEFAULT_GSV_PARAMS);
    profiles.push(summarize(resolved));
    if (Object.keys(resolved.refs).length < 2) {
      warnings.push(`${name}: 只有一条参考音，所有句子会共用同一语气`);
    }
    for (const ref of Object.values(resolved.refs)) {
      const durationMs = roundDiv(ref.durationSamples * 1000, ref.sampleRate);
      if (ref.sampleRate !== 32_000) {
        warnings.push(
          `${name}/${ref.emotion}: 参考音采样率 ${ref.sampleRate}Hz，建议统一为 32kHz`,
        );
      }
      if (durationMs < 3_000 || durationMs > 8_000) {
        warnings.push(`${name}/${ref.emotion}: 参考音 ${durationMs}ms，建议 3–8s`);
      }
      if (ref.peak >= 32_000) {
        warnings.push(`${name}/${ref.emotion}: 峰值 ${ref.peak}，可能削波`);
      }
    }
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
report["warnings"] = warnings;

console.log(JSON.stringify(report, null, 2));
if (problems.length > 0) process.exitCode = 1;
