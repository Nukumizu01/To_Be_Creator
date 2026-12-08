import { AbsoluteFill } from "remotion";
import { FontGate } from "../components/FontGate";
import { SceneRenderer } from "../kit/SceneRenderer";
import { resolveTheme } from "../theme";
import type { ShotSceneProps } from "../types";
import { Keyword } from "../recipes/keyword";
import { TalkingCard } from "../recipes/talking-card";

/**
 * 单镜头画面。
 *
 * recipe → 组件是一张纯映射表；这里没有 if (title.includes(...)) 之类的语义判断。
 * 换稿只换 props，不改 TSX。
 */
const RECIPE_COMPONENTS = {
  "talking-card": TalkingCard,
  keyword: Keyword,
} as const;

export const ShotScene: React.FC<ShotSceneProps> = (props) => {
  const { shot, size, theme } = props;
  const tokens = resolveTheme(theme, size);
  const Recipe = RECIPE_COMPONENTS[shot.recipe];

  return (
    <AbsoluteFill style={{ backgroundColor: tokens.colors.bg, fontFamily: tokens.fontFamily }}>
      <FontGate>
        {shot.scene ? (
          <SceneRenderer
            shot={shot}
            scene={shot.scene}
            tokens={tokens}
            size={size}
            chapterDurationInFrames={props.chapterDurationInFrames}
          />
        ) : (
          <Recipe
            shot={shot}
            tokens={tokens}
            size={size}
            chapterDurationInFrames={props.chapterDurationInFrames}
          />
        )}
      </FontGate>
    </AbsoluteFill>
  );
};
