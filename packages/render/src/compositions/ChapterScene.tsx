import { AbsoluteFill, Audio, Sequence, staticFile } from "remotion";
import { ShotScene } from "./ShotScene";
import type { ChapterSceneProps } from "../types";

/**
 * 整章预览用 Composition。
 * 正式出片是「逐镜头 mp4 → concat -c copy → mux 章音频」，
 * 这个 Composition 只用于 Studio 预览与整章兜底渲染。
 */
export const ChapterScene: React.FC<ChapterSceneProps> = (props) => {
  return (
    <AbsoluteFill style={{ backgroundColor: "#000" }}>
      {props.shots.map((shot) => (
        <Sequence
          key={shot.id}
          from={shot.from}
          durationInFrames={shot.durationInFrames}
          layout="none"
        >
          <ShotScene
            fps={props.fps}
            size={props.size}
            theme={props.theme}
            chapterDurationInFrames={props.durationInFrames}
            shot={shot}
          />
        </Sequence>
      ))}
      {props.audio ? <Audio src={staticFile(props.audio.src)} /> : null}
    </AbsoluteFill>
  );
};
