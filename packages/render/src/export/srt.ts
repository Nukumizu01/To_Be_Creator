import { roundDiv, type VideoSpec } from "@video/spec";
import { charUnits } from "../text/fit";

/**
 * 导出 SRT（Phase 2-4）。
 *
 * 时间只从 Spec 的整数采样点派生：ms = roundDiv(sample × 1000, sampleRate)，
 * 不反向从帧/毫秒推算采样点。按字幕单行上限切 cue，跨章累加绝对时间。
 */
export interface SrtOptions {
  /** 只导某一章；缺省导全部。 */
  chapterIndex?: number;
  /** 单行字宽上限；缺省用 Spec theme.caption.maxCharsPerLine。 */
  maxCharsPerLine?: number;
}

interface Cue {
  startSample: number;
  endSample: number;
  text: string;
  sampleRate: number;
}

function formatTimestamp(samples: number, sampleRate: number): string {
  const totalMs = Math.max(0, roundDiv(samples * 1000, sampleRate));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hour = Math.floor(totalMin / 60);
  return `${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

export function toSrt(spec: VideoSpec, options: SrtOptions = {}): string {
  const chapters =
    options.chapterIndex === undefined
      ? spec.chapters
      : spec.chapters.slice(options.chapterIndex, options.chapterIndex + 1);
  if (chapters.length === 0) return "";

  const cues: Cue[] = [];
  let chapterOffsetSamples = 0;

  for (const chapter of chapters) {
    const sampleRate = chapter.measurement.asset.sampleRate;
    const maxUnits = Math.max(4, options.maxCharsPerLine ?? spec.theme.caption.maxCharsPerLine);
    let current: Cue | null = null;
    let currentUnits = 0;

    const flush = () => {
      if (!current) return;
      const text = current.text.trim();
      if (text.length > 0) {
        cues.push({
          startSample: chapterOffsetSamples + current.startSample,
          endSample: chapterOffsetSamples + Math.max(current.endSample, current.startSample + 1),
          text,
          sampleRate,
        });
      }
      current = null;
      currentUnits = 0;
    };

    for (const word of chapter.measurement.words) {
      const units = [...word.t].reduce((sum, ch) => sum + charUnits(ch), 0);
      if (current && currentUnits + units > maxUnits) flush();
      if (!current) {
        current = { startSample: word.startSample, endSample: word.endSample, text: word.t, sampleRate };
        currentUnits = units;
      } else {
        current.endSample = word.endSample;
        current.text += word.t;
        currentUnits += units;
      }
    }
    flush();
    chapterOffsetSamples += chapter.measurement.asset.durationSamples;
  }

  return cues
    .map((cue, index) => {
      return `${index + 1}\n${formatTimestamp(cue.startSample, cue.sampleRate)} --> ${formatTimestamp(
        cue.endSample,
        cue.sampleRate,
      )}\n${cue.text}\n`;
    })
    .join("\n");
}
