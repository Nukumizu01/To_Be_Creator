/**
 * 只读故事板：每镜 3 张 still（storyboard@1）+ 静帧门 Issue。
 *
 * still 点来自 manifest（fraction / frame / file），前端不重算；
 * 画面用与出片相同的 `ShotScene` 现渲，所以没有 PNG 也能看到同一帧。
 * 点击任意 still 会把播放头定位到该帧；Issue 面板只读。
 */

import { useMemo } from "react";
import type {
  StoryboardManifestView,
  StoryboardShotView,
  VideoSpecView,
  VerifyIssue,
} from "../lib/contracts";
import { buildChapterPreview, type ChapterPreviewProps } from "../lib/render-adapter";
import { blockLabel } from "../lib/scene-info";
import { Icon } from "./Icon";
import { SceneStill } from "./ScenePreview";
import { IssueList } from "./TimelineInspector";

function stillIndexForIssue(
  record: StoryboardShotView,
  shotStart: number,
  issue: VerifyIssue,
): number {
  if (issue.evidenceFrame === undefined) return 1;
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  record.stills.forEach((still, index) => {
    const distance = Math.abs(shotStart + still.frame - issue.evidenceFrame!);
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
}

export function StoryboardView({
  spec,
  manifest,
  issues,
  selectedShotId,
  onSelectShot,
  onSeekFrame,
  onPickIssue,
}: {
  spec: VideoSpecView;
  manifest: StoryboardManifestView | null;
  issues: VerifyIssue[];
  selectedShotId: string | null;
  onSelectShot: (shotId: string) => void;
  onSeekFrame: (frame: number) => void;
  onPickIssue: (issue: VerifyIssue) => void;
}) {
  const chapter = spec.chapters[0];
  const stillIssues = useMemo(
    () => issues.filter((issue) => (issue.stage ?? "video") === "still"),
    [issues],
  );

  const preview = useMemo<{ value: ChapterPreviewProps | null; error: string | null }>(() => {
    if (!chapter) return { value: null, error: "没有章节，无法渲染故事板" };
    try {
      return { value: buildChapterPreview(spec, chapter), error: null };
    } catch (cause) {
      return {
        value: null,
        error: cause instanceof Error ? cause.message : String(cause),
      };
    }
  }, [spec, chapter]);

  if (!manifest) {
    return (
      <section className="storyboard" aria-label="故事板">
        <div className="storyboard-empty">
          <Icon name="film" size={22} />
          <div>
            <b>还没有静帧产物</b>
            <p>M1 只做 9:16 × 1080p；这个画幅仍走旧版预览，故事板在 16:9 暂不可用。</p>
          </div>
        </div>
      </section>
    );
  }

  const passShots = manifest.shots.filter((record) => record.pass).length;
  const failShots = manifest.shots.length - passShots;
  const selectedRecord = manifest.shots.find((record) => record.shotId === selectedShotId) ?? null;
  const selectedIssues = stillIssues.filter((issue) => !selectedShotId || issue.shotId === selectedShotId);

  return (
    <section className="storyboard" aria-label="故事板">
      <header className="storyboard-head">
        <Icon name="film" size={16} />
        <h4>故事板 · 每镜 3 张静帧</h4>
        <span className={`tag ${failShots > 0 ? "rose" : "mint"}`}>
          {passShots}/{manifest.shots.length} 镜通过
        </span>
        {manifest.acceptedWithWarnings && manifest.acceptedWithWarnings.length > 0 ? (
          <span className="tag amber">{manifest.acceptedWithWarnings.length} 条提醒</span>
        ) : null}
        <span className="spacer" />
        <span className="faint" style={{ fontSize: "var(--fs-xs)" }}>
          只读 · 点静帧定位，点问题看证据
        </span>
      </header>

      {preview.error ? <div className="banner-inline">{preview.error}</div> : null}

      <div className="sb-grid">
        {manifest.shots.map((record, index) => {
          const shot = preview.value?.props.shots.find((item) => item.id === record.shotId) ?? null;
          const shotIssues = stillIssues.filter((issue) => issue.shotId === record.shotId);
          const markerIndexes = new Set(shotIssues.map((issue) => stillIndexForIssue(record, shot?.from ?? 0, issue)));
          const selected = record.shotId === selectedShotId;
          return (
            <article key={record.shotId} className={`sb-shot ${selected ? "is-on" : ""}`}>
              <header className="sb-shot-head">
                <button
                  className="sb-shot-title"
                  onClick={() => {
                    onSelectShot(record.shotId);
                    if (shot) onSeekFrame(shot.from + (record.stills[1]?.frame ?? 0));
                  }}
                >
                  <span className="no num">{String(index + 1).padStart(2, "0")}</span>
                  <span className="ttl">{shot?.title ?? record.shotId}</span>
                </button>
                <span className="tag violet">{blockLabel(record.block)}</span>
                {record.anchorPct !== null ? (
                  <span className="tag num" title={record.anchorPath ?? undefined}>
                    锚点 {record.anchorPct.toFixed(1)}%
                  </span>
                ) : null}
                <span className={`tag ${record.pass ? "mint" : "rose"}`}>{record.pass ? "通过" : "阻断"}</span>
                {shotIssues.length > 0 ? <span className="tag amber">{shotIssues.length} 条</span> : null}
              </header>

              {record.errors.length > 0 ? (
                <ul className="sb-errors">
                  {record.errors.map((error) => (
                    <li key={`${error.code}-${error.path}`}>
                      <b>{error.code}</b> {error.message}
                    </li>
                  ))}
                </ul>
              ) : null}

              <div className="sb-stills">
                {record.stills.map((still, stillIndex) => (
                  <button
                    key={`${record.shotId}-${still.frame}`}
                    className={`sb-still ${markerIndexes.has(stillIndex) ? "has-issue" : ""}`}
                    title={`${still.file} · ${still.frame} 帧`}
                    onClick={() => {
                      onSelectShot(record.shotId);
                      if (shot) onSeekFrame(shot.from + still.frame);
                    }}
                  >
                    <span className="sb-frame">
                      {still.src ? (
                        <img src={still.src} alt={`${record.shotId} 静帧 ${still.frame}`} />
                      ) : shot && preview.value ? (
                        <SceneStill
                          shot={shot}
                          theme={preview.value.props.theme}
                          size={preview.value.props.size}
                          fps={preview.value.props.fps}
                          chapterDurationInFrames={preview.value.props.durationInFrames}
                          frame={still.frame}
                        />
                      ) : (
                        <span className="sb-frame-missing">{record.shotId}</span>
                      )}
                      {markerIndexes.has(stillIndex) ? <span className="sb-issue-dot" aria-hidden="true" /> : null}
                    </span>
                    <span className="sb-cap num">
                      {Math.round(still.fraction * 100)}% · {still.frame} 帧
                    </span>
                  </button>
                ))}
              </div>

              {record.warnings.length > 0 ? (
                <p className="sb-warn">{record.warnings.join(" · ")}</p>
              ) : null}
            </article>
          );
        })}
      </div>

      <div className="sb-issues">
        {selectedIssues.length > 0 ? (
          <IssueList issues={selectedIssues} activeId={selectedShotId} onPick={onPickIssue} />
        ) : (
          <p className="faint" style={{ fontSize: "var(--fs-xs)" }}>
            {selectedRecord ? `${selectedRecord.shotId} 没有静帧问题。` : "点一个镜头查看静帧问题。"}
          </p>
        )}
      </div>
    </section>
  );
}
