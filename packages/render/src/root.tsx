import type { CalculateMetadataFunction } from "remotion";
import { Composition } from "remotion";
import { ChapterScene } from "./compositions/ChapterScene";
import { ShotScene } from "./compositions/ShotScene";
import { defaultChapter, defaultShot } from "./defaults";
import type { ChapterSceneProps, ShotSceneProps } from "./types";

/**
 * 两个 Composition：
 * - Shot：单镜头（缓存与重渲的最小单元），durationInFrames 由 calculateMetadata 从 props 推导
 * - Chapter：整章预览（Studio 用），正式出片走逐镜头渲染 + ffmpeg 拼接
 */

const shotMetadata: CalculateMetadataFunction<ShotSceneProps> = ({ props }) => {
  if (!props.size || !props.shot) throw new Error("Shot composition 需要 size 与 shot");
  if (props.shot.durationInFrames < 1) throw new Error("shot.durationInFrames 必须 ≥ 1");
  return {
    durationInFrames: props.shot.durationInFrames,
    fps: props.fps,
    width: props.size.width,
    height: props.size.height,
  };
};

const chapterMetadata: CalculateMetadataFunction<ChapterSceneProps> = ({ props }) => {
  if (!props.size || !props.shots) throw new Error("Chapter composition 需要 size 与 shots");
  if (props.durationInFrames < 1) throw new Error("chapter.durationInFrames 必须 ≥ 1");
  return {
    durationInFrames: props.durationInFrames,
    fps: props.fps,
    width: props.size.width,
    height: props.size.height,
  };
};

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="Shot"
        component={ShotScene}
        durationInFrames={defaultShot.shot.durationInFrames}
        fps={defaultShot.fps}
        width={defaultShot.size.width}
        height={defaultShot.size.height}
        defaultProps={defaultShot}
        calculateMetadata={shotMetadata}
      />
      <Composition
        id="Chapter"
        component={ChapterScene}
        durationInFrames={defaultChapter.durationInFrames}
        fps={defaultChapter.fps}
        width={defaultChapter.size.width}
        height={defaultChapter.size.height}
        defaultProps={defaultChapter}
        calculateMetadata={chapterMetadata}
      />
    </>
  );
};
