import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_THEME } from "../src/spec/draft.js";
import {
  applyArtDirectionToTheme,
  artDirectionPrompt,
  chooseMood,
  deriveArtDirection,
} from "../src/generation/artDirection.js";

test("ArtDirection：关键词选 mood，未知内容回落到 night-gold", () => {
  assert.equal(chooseMood({ brief: { topic: "三万年前的人类", tone: "史诗", audience: "大众", durationSec: 60 } }), "dusk-chronicle");
  assert.equal(chooseMood({ brief: { topic: "论语与纸墨", tone: "安静", audience: "学生", durationSec: 60 } }), "parchment-ink");
  assert.equal(chooseMood({ brief: { topic: "为什么天空是蓝色", tone: "反常识", audience: "大众", durationSec: 60 } }), "void-spotlight");
  assert.equal(chooseMood({ brief: { topic: "普通人如何开始跑步", tone: "鼓励", audience: "新手", durationSec: 60 } }), "night-gold");
});

test("ArtDirection：主题映射只写 Spec 已有字段，字幕改 plain", () => {
  const direction = deriveArtDirection({ mood: "void-spotlight" });
  const theme = applyArtDirectionToTheme(DEFAULT_THEME, direction);
  assert.deepEqual(theme.palette, [
    direction.palette.bg[1],
    direction.palette.ink,
    direction.palette.accent,
  ]);
  assert.equal(theme.caption.style, "plain");
  assert.equal(theme.caption.maxCharsPerLine, 14);
  assert.equal(theme.caption.maxLines, 1);
  assert.equal(theme.motion, "void-spotlight-slow");
});

test("ArtDirection prompt 带母题与视觉预算，不带帧/毫秒/像素", () => {
  const prompt = artDirectionPrompt(deriveArtDirection({ mood: "night-gold" }));
  assert.match(prompt, /night-gold/u);
  assert.match(prompt, /母题/u);
  assert.match(prompt, /视觉预算/u);
  assert.doesNotMatch(prompt, /atFrame|毫秒|startFrame|durationInFrames/u);
});

test("Style Pack：parchment 编译到 theme/scene，字幕仍单行", () => {
  const direction = deriveArtDirection({ stylePack: "parchment" });
  assert.equal(direction.styleId, "parchment");
  assert.equal(direction.backdrop, "grid");
  assert.equal(direction.camera, "none");
  const theme = applyArtDirectionToTheme(DEFAULT_THEME, direction);
  assert.deepEqual(theme.palette, ["#E9DCC0", "#1D2B53", "#B3321F"]);
  assert.equal(theme.font, "Noto Serif SC");
  assert.equal(theme.motion, "parchment-ink");
  assert.equal(theme.caption.maxLines, 1);
});

test("Style Pack：未知 id 回落到 mood 预设", () => {
  const direction = deriveArtDirection({ stylePack: "nope", mood: "void-spotlight" });
  assert.equal(direction.styleId, undefined);
  assert.equal(direction.mood, "void-spotlight");
});

test("Style Pack：内容自动选型，AGENT_STYLE_AUTO=0 回落到 mood", () => {
  const previous = process.env["AGENT_STYLE_AUTO"];
  delete process.env["AGENT_STYLE_AUTO"];
  try {
    const historical = deriveArtDirection({
      brief: { topic: "古代战争与编年史", tone: "史诗", audience: "大众", durationSec: 60 },
    });
    assert.equal(historical.styleId, "parchment");
    const tutorial = deriveArtDirection({
      brief: { topic: "如何三步学会跑步", tone: "鼓励", audience: "新手", durationSec: 60 },
    });
    assert.equal(tutorial.styleId, "whiteboard-handdrawn");

    process.env["AGENT_STYLE_AUTO"] = "0";
    const fallback = deriveArtDirection({
      brief: { topic: "古代战争与编年史", tone: "史诗", audience: "大众", durationSec: 60 },
    });
    assert.equal(fallback.styleId, undefined);
    assert.equal(fallback.mood, "dusk-chronicle");
  } finally {
    if (previous === undefined) delete process.env["AGENT_STYLE_AUTO"];
    else process.env["AGENT_STYLE_AUTO"] = previous;
  }
});
