/**
 * 预览播放器：半分辨率、时间轴、镜头跳转。
 *
 * 播放头只认**整数帧**（spec 里的 startFrame / durationInFrames）；
 * 采样点按 round(帧 × 采样率 / fps) 反查，仅用于定位词高亮，不参与排版。
 */

import { useCallback, useEffect, useMemo, useRef } from "react";
import type { SpecShot, SpecWord, VideoSpecView } from "../lib/contracts";
import { clamp } from "../lib/format";
import { buildChapterPreview } from "../lib/render-adapter";
import { Icon } from "./Icon";
import { ScenePlayer } from "./ScenePreview";
import { StageView } from "./StageView";

export interface PlayerProps {
  spec: VideoSpecView;
  frame: number;
  playing: boolean;
  onFrame: (frame: number) => void;
  onPlaying: (playing: boolean) => void;
  selectedShotId: string | null;
  onSelectShot: (shotId: string) => void;
  logoName?: string | null;
}

interface ShotSpan {
  shot: SpecShot;
  chapterWords: SpecWord[];
  words: SpecWord[];
}

export function totalFramesOf(spec: VideoSpecView): number {
  let total = 0;
  for (const chapter of spec.chapters) {
    for (const shot of chapter.shots) {
      total = Math.max(total, shot.startFrame + shot.durationInFrames);
    }
  }
  return total;
}

export function shotAt(spec: VideoSpecView, frame: number): SpecShot | null {
  for (const chapter of spec.chapters) {
    for (const shot of chapter.shots) {
      if (frame >= shot.startFrame && frame < shot.startFrame + shot.durationInFrames) return shot;
    }
  }
  const firstChapter = spec.chapters[0];
  return firstChapter?.shots[0] ?? null;
}

export function Player({
  spec,
  frame,
  playing,
  onFrame,
  onPlaying,
  selectedShotId,
  onSelectShot,
  logoName,
}: PlayerProps) {
  const fps = spec.size.fps;
  const sampleRate = spec.sampleRate;
  const total = useMemo(() => totalFramesOf(spec), [spec]);
  const chapter = spec.chapters[0];
  const shots = chapter?.shots ?? [];
  const current = shotAt(spec, frame) ?? shots[0] ?? null;
  const scoped = useMemo<ShotSpan | null>(() => {
    if (!chapter || !current) return null;
    const words = chapter.words.slice(current.fromWord, current.toWord + 1);
    return { shot: current, chapterWords: chapter.words, words };
  }, [chapter, current]);

  const frameRef = useRef(frame);
  frameRef.current = frame;
  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;

  /* 预览与出片同引擎：同一份物理 props 直接交给 ChapterScene。 */
  const preview = useMemo(() => {
    if (!chapter) return { value: null, error: null as string | null };
    try {
      return { value: buildChapterPreview(spec, chapter), error: null as string | null };
    } catch (cause) {
      return {
        value: null,
        error: cause instanceof Error ? cause.message : String(cause),
      };
    }
  }, [spec, chapter]);

  useEffect(() => {
    if (!playing) return;
    let handle = 0;
    let previous = performance.now();
    let accumulator = frameRef.current;
    let emitted = frameRef.current;
    const tick = (now: number) => {
      const elapsed = now - previous;
      previous = now;
      // 外部 seek（点时间轴、点镜头）时跟随外部值，不要被内部累加器覆盖。
      if (frameRef.current !== emitted) accumulator = frameRef.current;
      accumulator += (elapsed / 1000) * fps;
      if (accumulator >= total) accumulator = 0;
      emitted = Math.floor(accumulator);
      onFrameRef.current(emitted);
      handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(handle);
  }, [playing, fps, total]);

  /* 预览音频：外部 <audio> 跟随播放头，避免改 render 的静态资源假设。 */
  const audioRef = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const target = frame / fps;
    const duration = Number.isFinite(audio.duration) ? audio.duration : target;
    if (playing) {
      if (Math.abs(audio.currentTime - target) > 0.35) {
        try {
          audio.currentTime = Math.min(Math.max(0, target), duration);
        } catch {
          // 元数据未加载完成时忽略这次 seek
        }
      }
      if (audio.paused) void audio.play().catch(() => undefined);
    } else {
      audio.pause();
      try {
        audio.currentTime = Math.min(Math.max(0, target), duration);
      } catch {
        // 同上
      }
    }
  }, [playing, frame, fps, spec.audioUrl]);

  const sample = Math.round((frame * sampleRate) / fps);
  const activeWord = useMemo(() => {
    if (!scoped) return -1;
    return scoped.words.findIndex((word) => sample >= word.startSample && sample < word.endSample);
  }, [scoped, sample]);

  const seekFromEvent = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      const ratio = clamp((event.clientX - rect.left) / rect.width, 0, 1);
      onFrame(Math.min(total - 1, Math.round(ratio * (total - 1))));
    },
    [onFrame, total],
  );

  const jumpShot = (delta: number) => {
    if (!current) return;
    const index = shots.findIndex((shot) => shot.id === current.id);
    const next = shots[clamp(index + delta, 0, shots.length - 1)];
    if (next) {
      onFrame(next.startFrame);
      onSelectShot(next.id);
    }
  };

  const progress = total > 0 ? frame / total : 0;

  return (
    <section className="player" aria-label="预览播放器">
      {spec.audioUrl ? (
        <audio ref={audioRef} src={spec.audioUrl} preload="auto" style={{ display: "none" }} />
      ) : null}
      <div className="player-stage-wrap">
        <div className={`player-stage ${spec.size.height > spec.size.width ? "is-portrait" : ""}`}>
          <div className={`frame ${spec.size.height > spec.size.width ? "r916" : "r169"}`}>
            {preview.value ? (
              <ScenePlayer preview={preview.value} frame={frame} />
            ) : scoped ? (
              <StageView
                shot={scoped.shot}
                words={scoped.words}
                palette={spec.theme.palette}
                activeWord={activeWord}
                logo={logoName ? { name: logoName } : null}
                portrait={spec.size.height > spec.size.width}
                shotLabel={`${shots.findIndex((shot) => shot.id === scoped.shot.id) + 1} / ${shots.length}`}
              />
            ) : null}
            {preview.error ? (
              <span className="badge tag rose" title={preview.error}>
                场景渲染失败，已回退旧预览
              </span>
            ) : (
              <span className="badge tag">
                半分辨率 {spec.preview ? `${spec.preview.width}×${spec.preview.height}` : "0.5×"}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="player-bar">
        <button
          className="player-btn is-primary"
          onClick={() => onPlaying(!playing)}
          aria-label={playing ? "暂停" : "播放"}
          aria-pressed={playing}
        >
          <Icon name={playing ? "pause" : "play"} size={18} />
        </button>
        <button className="player-btn" onClick={() => jumpShot(-1)} aria-label="上一镜">
          <Icon name="skipBack" size={16} />
        </button>
        <button className="player-btn" onClick={() => jumpShot(1)} aria-label="下一镜">
          <Icon name="skipFwd" size={16} />
        </button>
        <span className="player-time">
          {timecode(frame, fps)} / {timecode(total, fps)}
        </span>
        <span className="spacer" />
        {current?.degraded ? <span className="tag amber">M1 暂不支持，已降级</span> : null}
        <span className="tag">{current ? `第 ${shots.findIndex((shot) => shot.id === current.id) + 1} 镜` : "—"}</span>
        <span className="tag num">
          {current?.startFrame ?? 0}–{(current?.startFrame ?? 0) + (current?.durationInFrames ?? 0)} 帧
        </span>
      </div>

      <div
        className="scrub"
        role="slider"
        aria-label="播放进度"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={frame}
        tabIndex={0}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          seekFromEvent(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) seekFromEvent(event);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight") onFrame(Math.min(total - 1, frame + 1));
          if (event.key === "ArrowLeft") onFrame(Math.max(0, frame - 1));
        }}
      >
        <div className="scrub-track">
          <div className="scrub-fill" style={{ width: `${progress * 100}%` }} />
          {shots.slice(1).map((shot) => (
            <span
              key={shot.id}
              className="scrub-mark is-shot"
              style={{ left: `${(shot.startFrame / total) * 100}%` }}
              title={`${shot.title} · 第 ${shot.startFrame} 帧`}
            />
          ))}
          <span className="scrub-head" style={{ left: `${progress * 100}%` }} />
        </div>
      </div>

      <div className="shot-chips">
        {shots.map((shot, index) => (
          <button
            key={shot.id}
            className={`shot-chip ${shot.id === selectedShotId ? "is-on" : ""}`}
            onClick={() => {
              onFrame(shot.startFrame);
              onSelectShot(shot.id);
            }}
          >
            <span className="num">{String(index + 1).padStart(2, "0")}</span>
            <span>{shot.title}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

export function timecode(frames: number, fps: number): string {
  const seconds = Math.max(0, Math.floor(frames / fps));
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
