/**
 * 时间轴检视：点镜头看 narration / words / 起止帧；点 issue 看证据帧。
 *
 * 帧号全部来自 spec（派生量），这里只做展示与定位，绝不重新换算时间轴。
 */

import { useMemo } from "react";

import type { Scene, SpecShot, VideoSpecView, VerifyIssue } from "../lib/contracts";
import { Icon } from "./Icon";
import { StageView } from "./StageView";
import { SceneStill } from "./ScenePreview";
import { shotAt, timecode } from "./Player";
import { RECIPE_LABEL } from "../lib/labels";
import { blockLabel, layerSummaryLine, STAGE_LABEL, summarizeLayers } from "../lib/scene-info";
import { buildChapterPreview } from "../lib/render-adapter";

const SEVERITY_TAG: Record<VerifyIssue["severity"], { cls: string; label: string }> = {
  error: { cls: "rose", label: "阻断" },
  warn: { cls: "amber", label: "提醒" },
  info: { cls: "sky", label: "参考" },
};

export function TimelineInspector({
  spec,
  frame,
  issues,
  selectedShotId,
  onSelectShot,
  onSeekFrame,
}: {
  spec: VideoSpecView;
  frame: number;
  issues: VerifyIssue[];
  selectedShotId: string | null;
  onSelectShot: (shotId: string) => void;
  onSeekFrame: (frame: number) => void;
}) {
  const chapter = spec.chapters[0];
  if (!chapter) return null;
  const fps = spec.size.fps;
  const shots = chapter.shots;
  const active = shots.find((shot) => shot.id === selectedShotId) ?? shotAt(spec, frame) ?? shots[0]!;
  const words = chapter.words.slice(active.fromWord, active.toWord + 1);
  const sample = Math.round((frame * spec.sampleRate) / fps);
  const activeWord = words.findIndex((word) => sample >= word.startSample && sample < word.endSample);
  const startSample = words[0]?.startSample ?? 0;
  const endSample = words.at(-1)?.endSample ?? 0;
  const sceneSummary = summarizeLayers(active.scene as Scene | undefined);

  return (
    <section className="inspect" aria-label="时间轴检视">
      <header className="inspect-head">
        <Icon name="scissors" size={16} />
        <h4>时间轴检视</h4>
        <span className="tag num">{shots.length} 镜</span>
        <span className="tag num">
          {chapter.shots[0]?.startFrame ?? 0}–{lastFrame(chapter.shots)} 帧
        </span>
        <span className="spacer" />
        <span className="faint" style={{ fontSize: "var(--fs-xs)" }}>
          点镜头定位播放头，点问题看证据帧
        </span>
      </header>

      <div className="inspect-body">
        <ul className="inspect-list">
          {shots.map((shot, index) => (
            <li key={shot.id}>
              <button
                className={`inspect-shot ${shot.id === active.id ? "is-on" : ""}`}
                onClick={() => {
                  onSelectShot(shot.id);
                  onSeekFrame(shot.startFrame);
                }}
              >
                <span className="no num">{String(index + 1).padStart(2, "0")}</span>
                <span className="ttl">{shot.title}</span>
                <span className="fr num">
                  {shot.startFrame}–{shot.startFrame + shot.durationInFrames}
                </span>
              </button>
            </li>
          ))}
        </ul>

        <div className="inspect-detail">
          <div>
            <h4>
              {active.id} · {active.title}
            </h4>
            <p className="inspect-narr">{words.map((word) => word.t).join("")}</p>
          </div>

          <div className="words" aria-label="词级时间">
            {words.map((word, index) => (
              <span key={`${word.startSample}-${index}`} className={`word ${index === activeWord ? "is-now" : ""}`}>
                {word.t}
                <i>{Math.round((word.startSample * fps) / spec.sampleRate)}</i>
              </span>
            ))}
          </div>

          <dl className="kv2">
            <div>
              <dt>起止帧</dt>
              <dd>
                {active.startFrame} → {active.startFrame + active.durationInFrames}
              </dd>
            </div>
            <div>
              <dt>时长</dt>
              <dd>
                {active.durationInFrames} 帧 ·{" "}
                {(active.durationInFrames / fps).toFixed(2)} 秒 ·{" "}
                {timecode(active.durationInFrames, fps)}
              </dd>
            </div>
            <div>
              <dt>采样点</dt>
              <dd className="num">
                {startSample} → {endSample}
              </dd>
            </div>
            <div>
              <dt>词区间</dt>
              <dd>
                {active.fromWord} → {active.toWord}（{words.length} 字）
              </dd>
            </div>
            <div>
              <dt>版式</dt>
              <dd>
                {active.scene ? blockLabel(active.scene.archetype) : RECIPE_LABEL[active.recipe]}
                {active.scene ? <span className="faint"> · 场景</span> : <span className="faint"> · 旧版</span>}
                {active.degraded ? (
                  <span className="tag amber" style={{ marginLeft: "var(--sp-2)" }}>
                    M1 暂不支持，已降级
                  </span>
                ) : null}
              </dd>
            </div>
            {active.visualClaim ? (
              <div>
                <dt>画面主张</dt>
                <dd>{active.visualClaim}</dd>
              </div>
            ) : null}
            {active.textRole ? (
              <div>
                <dt>文字角色</dt>
                <dd>{active.textRole}</dd>
              </div>
            ) : null}
            <div>
              <dt>字幕上限</dt>
              <dd>
                {spec.theme.caption.maxCharsPerLine} 字 × {spec.theme.caption.maxLines} 行
              </dd>
            </div>
          </dl>

          {sceneSummary ? (
            <div className="scene-layers">
              <div className="scene-layers-head">
                <b>画面图层</b>
                <span className="faint num">{layerSummaryLine(sceneSummary)}</span>
                <span className="tag">非文字 {sceneSummary.nonText}</span>
              </div>
              <ul className="layer-list">
                {sceneSummary.items.map((item) => (
                  <li key={item.id} className={`layer-row kind-${item.kind}`}>
                    <span className="layer-id num">{item.id}</span>
                    <span className="layer-kind">{item.kindLabel}</span>
                    <span className="layer-slot">{item.slot}</span>
                    <span className="layer-detail">{item.detail}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="faint" style={{ fontSize: "var(--fs-xs)" }}>
              这一镜没有 scene，按旧 Spec 的 recipe 出片（不猜新场景）。
            </p>
          )}
        </div>
      </div>

      <div className="inspect-issues">
        <IssueList
          issues={issues}
          activeId={active.id}
          onPick={(issue) => {
            if (issue.shotId) onSelectShot(issue.shotId);
            const target =
              issue.evidenceFrame ??
              (issue.timeMs ? Math.round((issue.timeMs * fps) / 1000) : shotAt(spec, frame)?.startFrame ?? 0);
            onSeekFrame(target);
          }}
        />
      </div>
    </section>
  );
}

export function IssueList({
  issues,
  activeId,
  onPick,
}: {
  issues: VerifyIssue[];
  activeId?: string | null;
  onPick: (issue: VerifyIssue) => void;
}) {
  if (issues.length === 0) return null;
  return (
    <div>
      <h4 style={{ marginBottom: "var(--sp-2)" }}>评审结论 · {issues.length} 条</h4>
      <ul className="issues">
        {issues.map((issue) => {
          const tag = SEVERITY_TAG[issue.severity];
          return (
            <li key={issue.id}>
              <button className={`issue ${issue.shotId && issue.shotId === activeId ? "is-on" : ""}`} onClick={() => onPick(issue)}>
                <span className={`tag ${tag.cls}`} title={issue.rule ?? issue.code}>
                  {issue.stage ? `${STAGE_LABEL[issue.stage]} ` : ""}
                  {tag.label}
                </span>
                <span>
                  <b>{issue.message}</b>
                  <p>{issue.suggestion}</p>
                </span>
                <span className="go">
                  {issue.evidenceFrame !== undefined ? `${issue.evidenceFrame} 帧` : "定位"}
                  <Icon name="chevRight" size={12} />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** 证据帧缩略图：按 issue.evidenceFrame 反查镜头与词，用同一套舞台渲染。 */
export function EvidenceFrame({
  spec,
  issue,
}: {
  spec: VideoSpecView;
  issue: VerifyIssue;
}) {
  const chapter = spec.chapters[0];
  const frame = issue.evidenceFrame ?? 0;
  const shot = shotAt(spec, frame);
  const preview = useMemo(() => {
    if (!chapter) return null;
    try {
      return buildChapterPreview(spec, chapter);
    } catch {
      return null;
    }
  }, [spec, chapter]);

  if (!chapter || !shot) return null;
  const physical = preview?.props.shots.find((item) => item.id === shot.id) ?? null;
  const localFrame = physical
    ? Math.max(0, Math.min(physical.durationInFrames - 1, frame - physical.from))
    : 0;
  const words = chapter.words.slice(shot.fromWord, shot.toWord + 1);
  const sample = Math.round((frame * spec.sampleRate) / spec.size.fps);
  const activeWord = words.findIndex((word) => sample >= word.startSample && sample < word.endSample);
  return (
    <div className="evidence">
      <div className="frame plain">
        {physical && preview ? (
          <SceneStill
            shot={physical}
            theme={preview.props.theme}
            size={preview.props.size}
            fps={preview.props.fps}
            chapterDurationInFrames={preview.props.durationInFrames}
            frame={localFrame}
          />
        ) : (
          <StageView
            shot={shot}
            words={words}
            palette={spec.theme.palette}
            activeWord={activeWord}
            showCaption={false}
            portrait={spec.size.height > spec.size.width}
          />
        )}
      </div>
      <p>
        证据帧 {frame} · {shot.id}
        <br />
        {timecode(frame, spec.size.fps)}
      </p>
    </div>
  );
}

function lastFrame(shots: SpecShot[]): number {
  const last = shots.at(-1);
  return last ? last.startFrame + last.durationInFrames : 0;
}
