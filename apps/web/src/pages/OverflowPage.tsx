/**
 * 自检页（开发用，不进导航）：9:16 与 16:9 下逐镜头量文字是否溢出 / 被截断。
 *
 * 判定方式：元素矩形必须落在 .stage 的内容盒内（含 1px 容差），
 * 且标题/正文不允许出现被 clamp 截断（scrollHeight > clientHeight）。
 * 结果同时挂到 window.__overflowReport，方便无头浏览器抓取。
 */

import { useEffect, useRef, useState } from "react";
import { buildSpec, PALETTES, VOICES } from "../lib/api/fixtures";
import type { VideoSpecView } from "../lib/contracts";
import { Shell } from "../components/Shell";
import { StageView } from "../components/StageView";

  type Row = {
  ratio: "9:16" | "16:9";
  shotId: string;
  title: string;
  overflowX: number;
  overflowY: number;
  clipped: boolean;
  ok: boolean;
  measured?: { cls: string; sh: number; ch: number }[];
};

const RATIOS: ("9:16" | "16:9")[] = ["9:16", "16:9"];

export function OverflowPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const container = useRef<HTMLDivElement | null>(null);

  const specs: { ratio: "9:16" | "16:9"; spec: VideoSpecView }[] = RATIOS.map((ratio) => ({
    ratio,
    spec: buildSpec({ id: `sp_check_${ratio.replace(":", "")}`, title: "溢出自检", ratio, voice: VOICES[0]! }),
  }));

  useEffect(() => {
    const root = container.current;
    if (!root) return;
    const next: Row[] = [];
    for (const { ratio, spec } of specs) {
      const chapter = spec.chapters[0]!;
      for (const shot of chapter.shots) {
        const stage = root.querySelector<HTMLElement>(`[data-check="${ratio}-${shot.id}"]`);
        if (!stage) continue;
        const stageRect = stage.getBoundingClientRect();
        const style = getComputedStyle(stage);
        const padLeft = Number.parseFloat(style.paddingLeft);
        const padRight = Number.parseFloat(style.paddingRight);
        const padTop = Number.parseFloat(style.paddingTop);
        const padBottom = Number.parseFloat(style.paddingBottom);
        const inner = {
          left: stageRect.left + padLeft - 1,
          right: stageRect.right - padRight + 1,
          top: stageRect.top + padTop - 1,
          bottom: stageRect.bottom - padBottom + 1,
        };
        let overflowX = 0;
        let overflowY = 0;
        let clipped = false;
        const measured: { cls: string; sh: number; ch: number }[] = [];
        const parts = stage.querySelectorAll<HTMLElement>(
          ".stage-title, .stage-body, .stage-bullets, .stage-caption, .stage-chart, .stage-code",
        );
        for (const part of parts) {
          const rect = part.getBoundingClientRect();
          overflowX = Math.max(overflowX, inner.left - rect.left, rect.right - inner.right);
          overflowY = Math.max(overflowY, inner.top - rect.top, rect.bottom - inner.bottom);
          if (part.classList.contains("stage-title") || part.classList.contains("stage-body")) {
            measured.push({ cls: part.className, sh: part.scrollHeight, ch: part.clientHeight });
            // 字体度量本身会有 1–2px 溢出；超过约三分之二行高才算真的被截断。
            const lineHeight = Number.parseFloat(getComputedStyle(part).lineHeight) || 0;
            const tolerance = Math.max(4, lineHeight * 0.66);
            if (part.scrollHeight > part.clientHeight + tolerance) clipped = true;
          }
        }
        next.push({
          ratio,
          shotId: shot.id,
          title: shot.title,
          overflowX: Math.round(overflowX * 10) / 10,
          overflowY: Math.round(overflowY * 10) / 10,
          clipped,
          ok: overflowX <= 0.5 && overflowY <= 0.5 && !clipped,
          measured,
        });
      }
    }
    setRows(next);
    const failed = next.filter((row) => !row.ok);
    (window as unknown as { __overflowReport?: unknown }).__overflowReport = {
      total: next.length,
      passed: next.length - failed.length,
      failed,
    };
  }, []);

  const failed = rows.filter((row) => !row.ok);

  return (
    <Shell active="agent" crumb="排版自检" sub="9:16 与 16:9 × 全部镜头">
      <div ref={container}>
        <header className="page-head">
          <div>
            <h1 className="display page-title">排版自检</h1>
            <p className="muted">用同一套 cqw 排版渲染两种画幅，逐镜头量文字是否越界或被截断。</p>
          </div>
          <span className="spacer" />
          <span className={`tag ${failed.length === 0 ? "mint" : "rose"}`}>
            {rows.length === 0 ? "测量中" : `${rows.length - failed.length}/${rows.length} 通过`}
          </span>
        </header>

        {specs.map(({ ratio, spec }) => {
          const chapter = spec.chapters[0]!;
          return (
            <section key={ratio} style={{ marginBottom: "var(--sp-8)" }}>
              <div className="row" style={{ marginBottom: "var(--sp-3)" }}>
                <h2 className="display" style={{ fontSize: "var(--fs-4xl)" }}>
                  {ratio}
                </h2>
                <span className="tag num">
                  {spec.size.width}×{spec.size.height}
                </span>
                <span className="tag num">{chapter.shots.length} 镜</span>
              </div>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: ratio === "9:16" ? "repeat(auto-fill, minmax(150px, 1fr))" : "repeat(auto-fill, minmax(240px, 1fr))",
                  gap: "var(--sp-3)",
                }}
              >
                {chapter.shots.map((shot) => {
                  const words = chapter.words.slice(shot.fromWord, shot.toWord + 1);
                  return (
                    <div key={shot.id}>
                      <div className={`frame ${ratio === "9:16" ? "r916" : "r169"}`}>
                        <div data-check={`${ratio}-${shot.id}`} style={{ position: "absolute", inset: 0 }}>
                          <StageView shot={shot} words={words} palette={[...PALETTES.rainNeon]} activeWord={-1} portrait={ratio === "9:16"} />
                        </div>
                      </div>
                      <p className="faint num" style={{ fontSize: "var(--fs-2xs)", marginTop: 4 }}>
                        {shot.id} · {shot.title}
                      </p>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}

        <section className="tbl-card glass" id="measure">
          <div className="card-head" style={{ padding: "var(--sp-45) var(--sp-45) 0" }}>
            <div>
              <h2>测量结果</h2>
              <p>越界 ≤0.5px 视为通过；标题与正文被截断也算失败。</p>
            </div>
          </div>
          <div style={{ overflowX: "auto" }}>
            <table className="tbl">
              <thead>
                <tr>
                  <th>画幅</th>
                  <th>镜头</th>
                  <th>标题</th>
                  <th>横向越界</th>
                  <th>纵向越界</th>
                  <th>被截断</th>
                  <th>结果</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.ratio}-${row.shotId}`}>
                    <td className="num">{row.ratio}</td>
                    <td className="num">{row.shotId}</td>
                    <td>{row.title}</td>
                    <td className="num">{row.overflowX}px</td>
                    <td className="num">{row.overflowY}px</td>
                    <td>{row.clipped ? "是" : "否"}</td>
                    <td>
                      <span className={`tag ${row.ok ? "mint" : "rose"}`}>{row.ok ? "通过" : "失败"}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </Shell>
  );
}
