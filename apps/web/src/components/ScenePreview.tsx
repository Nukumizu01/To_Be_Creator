/**
 * 预览舞台：直接复用 @video/render 的出片组件。
 *
 * - 整章预览用 `ChapterScene`（与 Remotion Studio / 出片同一条渲染路径）；
 * - 故事板 still 用同一 `ShotScene`，只固定到 stillFrame；
 * - 转场是 SceneRenderer 里按帧驱动的 transitionIn，不用 CSS transition 模拟。
 *
 * Player 只负责播放器壳与 Remotion 上下文；这里不写任何 block → 组件映射。
 */

import { Player, type PlayerRef } from "@remotion/player";
import { useEffect, useRef } from "react";
import { ChapterScene } from "../../../../packages/render/src/compositions/ChapterScene.tsx";
import { ShotScene } from "../../../../packages/render/src/compositions/ShotScene.tsx";
import type { ShotProps, SizeProps, ThemeProps } from "../../../../packages/render/src/types.ts";
import type { ChapterPreviewProps } from "../lib/render-adapter";

const PLAYER_STYLE = { width: "100%", height: "100%" } as const;

function clampFrame(frame: number, durationInFrames: number): number {
  return Math.max(0, Math.min(Math.max(0, durationInFrames - 1), Math.round(frame)));
}

/** 整章预览：一个 Player，内部按 shot.from 排列 Sequence。 */
export function ScenePlayer({
  preview,
  frame,
  className,
}: {
  preview: ChapterPreviewProps;
  frame: number;
  className?: string;
}) {
  const player = useRef<PlayerRef>(null);
  const { props, chapter } = preview;

  useEffect(() => {
    player.current?.seekTo(clampFrame(frame, props.durationInFrames));
  }, [frame, props.durationInFrames]);

  return (
    <Player
      ref={player}
      component={ChapterScene}
      inputProps={chapter}
      durationInFrames={Math.max(1, props.durationInFrames)}
      compositionWidth={props.size.width}
      compositionHeight={props.size.height}
      fps={props.fps}
      initialFrame={clampFrame(frame, props.durationInFrames)}
      controls={false}
      clickToPlay={false}
      doubleClickToFullscreen={false}
      spaceKeyToPlayOrPause={false}
      allowFullscreen={false}
      numberOfSharedAudioTags={0}
      acknowledgeRemotionLicense
      style={PLAYER_STYLE}
      className={className}
    />
  );
}

/** 单镜 still：同一 ShotScene，固定到镜内相对帧。 */
export function SceneStill({
  shot,
  theme,
  size,
  fps,
  chapterDurationInFrames,
  frame,
  className,
}: {
  shot: ShotProps;
  theme: ThemeProps;
  size: SizeProps;
  fps: number;
  chapterDurationInFrames: number;
  /** 镜内相对帧。 */
  frame: number;
  className?: string;
}) {
  return (
    <Player
      key={`${shot.id}-${frame}`}
      component={ShotScene}
      inputProps={{ fps, size, theme, chapterDurationInFrames, shot }}
      durationInFrames={Math.max(1, shot.durationInFrames)}
      compositionWidth={size.width}
      compositionHeight={size.height}
      fps={fps}
      initialFrame={clampFrame(frame, shot.durationInFrames)}
      controls={false}
      clickToPlay={false}
      doubleClickToFullscreen={false}
      spaceKeyToPlayOrPause={false}
      allowFullscreen={false}
      numberOfSharedAudioTags={0}
      acknowledgeRemotionLicense
      style={PLAYER_STYLE}
      className={className}
    />
  );
}
