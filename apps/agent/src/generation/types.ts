/**
 * Beat → Shot → Scene 的中间契约（进 Spec 的只有 shot/scene 元数据）。
 *
 * 三层写入者（design §4.5 / visual-system §1）：
 * - Beat：LLM 写节拍语义；id / 覆盖 / 拆并由代码派生。
 * - ShotPlan：LLM 写视觉主张与 block；词区间由 beat 派生。
 * - ScenePlan：LLM 只填槽位文本、图表/图标数据、运动预设、atWord、强调锚点；
 *   id / z / region / 字号 / 布局由代码写。
 */

import type { BeatType, IconName, MotionPreset, Scene, TransitionPreset } from "@video/spec";
import { M1_SCENE_ARCHETYPES } from "@video/spec";
import type { SpecDraft } from "../spec/draft.js";

export type M1Archetype = (typeof M1_SCENE_ARCHETYPES)[number];

export type BeatEnergy = "low" | "mid" | "high";

export interface Beat {
  id: string;
  beatType: BeatType;
  fromWord: number;
  toWord: number;
  keyPhrase: string;
  intent: string;
  energy: BeatEnergy;
  /** 由长 beat 拆出的子拍指回父 beat id。 */
  parentBeatId?: string;
}

export interface BeatsArtifact {
  wordsRevision: number;
  scriptRevision: number | null;
  sampleRate: number;
  totalWords: number;
  totalSamples: number;
  /** 代码派生：本词流允许的切点（句边界 / ≥600ms 停顿）。 */
  cutBoundaries: number[];
  beats: Beat[];
  warnings: string[];
}

export type PrimaryCarrier = "text" | "shape" | "icon" | "chart" | "image";

export type RevealPlan = "on-first-word" | "stagger-lines" | "build-up" | "reveal-then-emphasize";

export const TEXT_ROLES = ["标签", "结论", "出处", "对比", "步骤", "数据", "强调"] as const;
export type TextRole = (typeof TEXT_ROLES)[number];

export interface ShotPlanShot {
  id: string;
  /** 模型输入里引用的 beat id。 */
  beatId: string;
  /** Spec / 评审口径：这一镜唯一的主 beat。与 beatId 相同，显式保留别名。 */
  primaryBeatId: string;
  beatType: BeatType;
  fromWord: number;
  toWord: number;
  intent: string;
  visualClaim: string;
  primaryCarrier: PrimaryCarrier;
  block: M1Archetype;
  textRole: TextRole;
  revealPlan: RevealPlan;
  transitionIntent: TransitionPreset;
}

export interface ShotPlanArtifact {
  beatsRevision: number;
  wordsRevision: number;
  blockManifestVersion: string;
  shots: ShotPlanShot[];
  warnings: string[];
}

export interface ScenePlanShotRecord {
  shotId: string;
  beatId: string;
  primaryBeatId: string;
  fromWord: number;
  toWord: number;
  block: M1Archetype;
  visualClaim: string;
  textRole: TextRole;
  /** 渲染用 Scene（@video/spec 形态，只有 atWord）。 */
  scene: Scene;
  /** LLM 填写的语义输入；patch 时只改这份再重建布局。 */
  input: SceneShotDraftInput;
}

export interface ScenePlanArtifact {
  shotPlanRevision: number;
  wordsRevision: number;
  blockManifestVersion: string;
  shots: ScenePlanShotRecord[];
  /** 带 scene 的完整脚本草稿，供 spec.resolve 直接投影帧。 */
  specDraft: SpecDraft;
  warnings: string[];
}

export interface MotionDraft {
  preset: MotionPreset;
  atWord?: number;
  emphasis?: {
    preset: "pop" | "shake" | "glow" | "underline";
    atWord: number;
  };
}

export interface LayerDraft {
  slot: string;
  kind: "text" | "shape" | "icon" | "chart" | "image";
  text?: string;
  icon?: IconName;
  chart?: {
    type: "bar" | "line" | "pie" | "counter";
    unit?: string;
    series: Array<{ label: string; value: number }>;
  };
  motion: MotionDraft;
}

export interface SceneShotDraftInput {
  shotId: string;
  label?: string;
  ghost?: string;
  backdrop?: { variant?: "rings" | "grid" | "bands" | "halo"; intensity?: number };
  camera?: {
    preset: "none" | "push-in" | "pull-out" | "pan-left" | "pan-right";
    intensity?: "subtle" | "normal" | "strong";
  };
  transitionIn?: {
    preset: TransitionPreset;
    direction?: "left" | "right" | "up" | "down";
  };
  layers: LayerDraft[];
}
