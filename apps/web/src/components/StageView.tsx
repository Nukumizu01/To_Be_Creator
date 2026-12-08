/**
 * 画幅内的合成舞台（mock 阶段没有 mp4，用内容数据实时合成）。
 *
 * 所有字号/间距走 cqw（容器查询），所以 9:16 与 16:9 共用一套排版；
 * 颜色来自 spec.theme.palette（内容），不是 UI 令牌。
 */

import type { CSSProperties } from "react";
import type { SpecShot, SpecWord } from "../lib/contracts";
import { Icon } from "./Icon";

function rgbaLike(hex: string, alpha: number): string {
  const value = hex.replace("#", "");
  if (value.length !== 6) return hex;
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export interface StageViewProps {
  shot: SpecShot;
  words: SpecWord[];
  palette: string[];
  /** 当前高亮词在镜头内的下标；-1 表示不高亮。 */
  activeWord: number;
  showCaption?: boolean;
  logo?: { name: string } | null;
  playing?: boolean;
  shotLabel?: string;
  /** 竖屏时放大字号档位（由调用方按画幅传）。 */
  portrait?: boolean;
}

export function StageView({
  shot,
  words,
  palette,
  activeWord,
  showCaption = true,
  logo = null,
  shotLabel,
  portrait = false,
}: StageViewProps) {
  const bg = palette[0] ?? "var(--frame-ink)";
  const fg = palette[1] ?? "var(--surface-solid)";
  const accent = palette[2] ?? fg;

  const style = {
    "--stage-ink": fg,
    "--stage-accent": accent,
  } as CSSProperties;

  return (
    <>
      <div
        className="stage-bg"
        style={{
          background: [
            `radial-gradient(120% 90% at 18% 12%, ${rgbaLike(accent, 0.55)}, transparent 62%)`,
            `radial-gradient(90% 70% at 82% 96%, ${rgbaLike(palette[1] ?? accent, 0.18)}, transparent 60%)`,
            `linear-gradient(155deg, ${rgbaLike(bg, 1)}, ${rgbaLike(accent, 0.32)})`,
          ].join(", "),
        }}
      />
      {shotLabel ? <span className="stage-badge num">{shotLabel}</span> : null}
      {logo ? <span className="stage-logo">{logo.name}</span> : null}
      <div className="stage-scrim" />
      <div className={`stage ${portrait ? "is-portrait" : ""}`} style={style}>
        {shot.kicker ? <p className="stage-kicker">{shot.kicker}</p> : null}
        {shot.degraded ? <span className="stage-degrade">M1 暂不支持，已降级</span> : null}
        <h3 className="stage-title">{shot.title}</h3>
        {shot.renderRecipe === "keyword" && shot.bullets && shot.bullets.length > 0 ? (
          <ul className="stage-bullets">
            {shot.bullets.map((bullet) => (
              <li key={bullet}>{bullet}</li>
            ))}
          </ul>
        ) : null}
        {showCaption ? (
          <p className="stage-caption" aria-label="字幕">
            {words.map((word, index) => (
              <span key={`${word.startSample}-${index}`} className={index === activeWord ? "w is-now" : "w"}>
                {word.t}
              </span>
            ))}
          </p>
        ) : null}
      </div>
    </>
  );
}

export function StagePlaceholder({ label, ratio }: { label: string; ratio: string }) {
  return (
    <div className={`frame ${ratio === "9:16" ? "r916" : ratio === "1:1" ? "r11" : "r169"}`} aria-hidden="true">
      <div className="stage-bg" style={{ background: "linear-gradient(160deg, var(--frame-ink), var(--code-bg))" }} />
      <div className="stage" style={{ justifyContent: "center", alignItems: "center", textAlign: "center" }}>
        <span className="stage-kicker" style={{ color: "var(--bg)" }}>
          {label}
        </span>
        <Icon name="film" size={28} />
      </div>
    </div>
  );
}
