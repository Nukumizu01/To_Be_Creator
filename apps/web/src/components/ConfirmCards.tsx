/**
 * 三个确认点：只按 interrupt.kind 分流（confirm_brief / confirm_outline / await_render），
 * 不读节点名、不出现节点名字符串。
 *
 * 共用外壳保证三张卡视觉一致：`.confirm` + 步骤徽标 + 成本条 + 底栏。
 */

import { useMemo, useState } from "react";
import type {
  AgentInterrupt,
  Brief,
  BriefEdits,
  CardKind,
  Estimates,
  Outline,
  OutlineEdits,
  Resume,
  VideoSpecView,
  VerifyIssue,
} from "../lib/contracts";
import { cardKindOf } from "../lib/contracts";
import { formatCredits, idempotencyKey } from "../lib/format";
import { EvidenceFrame } from "./TimelineInspector";
import { Icon } from "./Icon";

const STEP: Record<Exclude<CardKind, "discuss">, string> = { brief: "1", outline: "2", render: "3" };
const TITLE: Record<Exclude<CardKind, "discuss">, { title: string; sub: string }> = {
  brief: { title: "确认需求", sub: "主题、时长、口吻、受众。越早确认越省返工。" },
  outline: { title: "确认大纲", sub: "章节与要点。可以逐节改，再交给后面的流程。" },
  render: { title: "确认成片", sub: "半分辨率预览 + 机检结论。确认后就可以导出。" },
};
const FIELD_LABEL = { topic: "主题", duration: "时长", tone: "口吻", audience: "受众" } as const;
type FieldKey = keyof typeof FIELD_LABEL;

export interface BlockedState {
  required: number;
  balance: number;
}

/* ------------------------------------------------------------------ *
 * 外壳
 * ------------------------------------------------------------------ */

function ConfirmShell({
  kind,
  busy,
  estimates,
  blocked,
  onRecharge,
  costLabel,
  children,
  actions,
}: {
  kind: Exclude<CardKind, "discuss">;
  busy: boolean;
  estimates: Estimates;
  blocked?: BlockedState | null;
  onRecharge?: () => void;
  costLabel?: string;
  children: React.ReactNode;
  actions: React.ReactNode;
}) {
  const meta = TITLE[kind];
  // 卡片是辅助：需求/大纲默认收起，需要改时再展开；成片卡保留进度/评审信息。
  const [collapsed, setCollapsed] = useState(kind !== "render");
  return (
    <section className={`confirm is-${kind}${collapsed ? " is-collapsed" : ""}`} aria-label={meta.title}>
      <header className="confirm-head">
        <span className="confirm-step num">{STEP[kind]}</span>
        <div>
          <h3>{meta.title}</h3>
          <p className="faint">{meta.sub}</p>
        </div>
        <span className="spacer" />
        {busy ? <span className="tag amber dot">处理中</span> : <span className="tag violet dot">待确认</span>}
        <button className="mini-link" onClick={() => setCollapsed((value) => !value)}>
          {collapsed ? "展开" : "收起"}
        </button>
      </header>

      {collapsed ? null : <div className="confirm-body">{children}</div>}

      {blocked ? <RechargeGate blocked={blocked} onRecharge={onRecharge} /> : null}

      <footer className="confirm-foot">
        <CostLine estimates={estimates} label={costLabel} />
        <span className="spacer" />
        {actions}
      </footer>
    </section>
  );
}

export function CostLine({ estimates, label }: { estimates: Estimates; label?: string }) {
  const hasCost = estimates.next > 0;
  return (
    <div className="cost-line" aria-live="polite">
      <div>
        <span className="cost-label">{label ?? (hasCost ? "确认后预计消耗" : "费用")}</span>
        <b className="num">{hasCost ? formatCredits(estimates.next) : "0"} 积分</b>
      </div>
      <span className="spacer" />
      <span className="cost-split">
        {estimates.nextLabel}
        {estimates.breakdown.length > 0 ? (
          <>
            <br />
            {estimates.breakdown.map((item) => `${item.label} ${formatCredits(item.credits)}`).join(" · ")}
          </>
        ) : null}
      </span>
    </div>
  );
}

export function RechargeGate({ blocked, onRecharge }: { blocked: BlockedState; onRecharge?: () => void }) {
  return (
    <div className="gate" role="alert">
      <span className="gate-ico">
        <Icon name="warn" size={22} />
      </span>
      <div>
        <b>积分不足，已停在安全边界</b>
        <p>
          这一步需要 {formatCredits(blocked.required)} 积分，当前余额 {formatCredits(blocked.balance)}。
          草稿、消息和已确认的内容都保留着，充值后从断点继续。
        </p>
      </div>
      <div className="gate-actions">
        <button className="btn btn-violet btn-sm" onClick={onRecharge} disabled={!onRecharge}>
          充值后继续
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * 讨论：轻量提示，主输入仍在下方聊天框
 * ------------------------------------------------------------------ */

export function DiscussCard({
  interrupt,
  busy,
  onResume,
}: {
  interrupt: Extract<AgentInterrupt, { kind: "discuss" }>;
  busy: boolean;
  onResume: (resume: Resume) => void;
}) {
  const [selected, setSelected] = useState<Partial<Record<FieldKey, string>>>({});
  const selectedCount = Object.values(selected).filter(Boolean).length;
  const hasSelection = selectedCount > 0;

  const resume = (text: string, start: boolean) =>
    onResume({
      kind: "discuss",
      text,
      start,
      idempotencyKey: idempotencyKey("discuss"),
    });

  const selectedText = () =>
    interrupt.questions
      .filter((question) => selected[question.field])
      .map((question) => `${FIELD_LABEL[question.field]}：${selected[question.field]}`)
      .join("；");

  const send = (start: boolean) => {
    const text = selectedText() || (start ? "开始生成" : "");
    if (!text) return;
    resume(text, start);
  };

  const choose = (field: FieldKey, option: string) => {
    setSelected((current) => ({
      ...current,
      [field]: current[field] === option ? undefined : option,
    }));
  };

  return (
    <section className="discuss-card" aria-label="讨论">
      <div className="discuss-head">
        <span className="tag violet dot">讨论 · 第 {interrupt.round} 轮</span>
        {interrupt.ready ? <span className="tag mint dot">需求已清楚</span> : null}
      </div>

      {interrupt.questions.length > 0 ? (
        <div className="clarify">
          {interrupt.questions.map((question) => (
            <div className="clarify-q" key={question.field}>
              <p>
                <span className="tag violet">{FIELD_LABEL[question.field]}</span> {question.question}
              </p>
              <div className="clarify-opts">
                {question.options.map((option) => (
                  <button
                    key={option}
                    className={`chip ${selected[question.field] === option ? "is-on" : ""}`}
                    disabled={busy}
                    onClick={() => choose(question.field, option)}
                  >
                    {option}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="faint" style={{ fontSize: "var(--fs-sm)" }}>
          继续在下方聊天框补充；说清楚后我会问你是否开始。
        </p>
      )}

      {interrupt.questions.length > 0 || interrupt.ready ? (
        <div className="discuss-actions">
          {interrupt.questions.length > 0 ? (
            <button className="btn btn-violet btn-sm" disabled={busy || !hasSelection} onClick={() => send(false)}>
              发送选择{selectedCount > 0 ? `（${selectedCount}）` : ""}
            </button>
          ) : null}
          {interrupt.ready && !hasSelection ? (
            <button className="btn btn-line btn-sm" disabled={busy} onClick={() => send(true)}>
              按这个方向开始生成
            </button>
          ) : null}
          <span className="faint" style={{ fontSize: "var(--fs-xs)" }}>
            选好后点发送；也可以直接在下方聊天框补充。
          </span>
        </div>
      ) : null}
    </section>
  );
}

/* ------------------------------------------------------------------ *
 * ① 需求
 * ------------------------------------------------------------------ */

interface BriefQuestion {
  field: FieldKey;
  question: string;
  options: string[];
}

export function BriefCard({
  brief,
  questions,
  estimates,
  busy,
  blocked,
  onRecharge,
  onResume,
}: {
  brief: Brief;
  questions: BriefQuestion[];
  estimates: Estimates;
  busy: boolean;
  blocked?: BlockedState | null;
  onRecharge?: () => void;
  onResume: (resume: Resume) => void;
}) {
  const [draft, setDraft] = useState<Brief>(brief);
  const [edits, setEdits] = useState<BriefEdits>({});
  const [answers, setAnswers] = useState<Partial<Record<FieldKey, string>>>({});
  const [freeFor, setFreeFor] = useState<FieldKey | null>(null);
  const [freeText, setFreeText] = useState("");

  const mergeEdits = (patch: BriefEdits) => {
    setEdits((current) => ({ ...current, ...patch }));
  };

  const applyAnswer = (field: FieldKey, value: string) => {
    setAnswers((current) => ({ ...current, [field]: value }));
    if (field === "tone" || field === "audience" || field === "topic") {
      setDraft((current) => ({ ...current, [field]: value }));
      mergeEdits({ [field]: value });
    }
    setFreeFor(null);
    setFreeText("");
  };

  const pending = questions.slice(0, 3);

  return (
    <ConfirmShell
      kind="brief"
      busy={busy}
      estimates={estimates}
      blocked={blocked}
      onRecharge={onRecharge}
      actions={
        <>
          <button
            className="btn btn-line btn-sm"
            disabled={busy}
            onClick={() => onResume({ kind: "brief", approved: false, edits, idempotencyKey: idempotencyKey("brief") })}
          >
            修改后再生成
          </button>
          <button
            className="btn btn-violet btn-sm"
            disabled={busy}
            onClick={() => onResume({ kind: "brief", approved: true, edits, idempotencyKey: idempotencyKey("brief") })}
          >
            确认需求
          </button>
        </>
      }
    >
      {pending.length > 0 ? (
        <div className="clarify">
          {pending.map((question) => {
            const answer = answers[question.field];
            return (
              <div className="clarify-q" key={question.field}>
                <p>
                  <span className="tag violet">{FIELD_LABEL[question.field]}</span> {question.question}
                </p>
                {answer ? (
                  <div className="clarify-answered" style={{ marginTop: "var(--sp-25)" }}>
                    <Icon name="check" size={14} />
                    已选：{answer}
                    <button
                      className="chip"
                      style={{ height: 24 }}
                      onClick={() => setAnswers((current) => ({ ...current, [question.field]: undefined }))}
                    >
                      改一下
                    </button>
                  </div>
                ) : freeFor === question.field ? (
                  <div className="clarify-opts">
                    <input
                      className="input"
                      style={{ height: 34, flex: 1, minWidth: 160 }}
                      placeholder="写你自己的答案"
                      value={freeText}
                      onChange={(event) => setFreeText(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && freeText.trim()) applyAnswer(question.field, freeText.trim());
                      }}
                      autoFocus
                    />
                    <button className="btn btn-ink btn-xs" disabled={!freeText.trim()} onClick={() => applyAnswer(question.field, freeText.trim())}>
                      用这个
                    </button>
                  </div>
                ) : (
                  <div className="clarify-opts">
                    {question.options.map((option) => (
                      <button key={option} className="chip" disabled={busy} onClick={() => applyAnswer(question.field, option)}>
                        {option}
                      </button>
                    ))}
                    <button className="chip" onClick={() => setFreeFor(question.field)}>
                      你定
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : null}

      <div>
        <h4>需求摘要</h4>
        <div className="brief-grid" style={{ marginTop: "var(--sp-25)" }}>
          <div className="brief-cell">
            <dt>主题</dt>
            <dd>
              <input
                className="input"
                style={{ height: 36, marginTop: 4 }}
                value={draft.topic}
                disabled={busy}
                onChange={(event) => {
                  setDraft((current) => ({ ...current, topic: event.target.value }));
                  mergeEdits({ topic: event.target.value });
                }}
                aria-label="主题"
              />
            </dd>
          </div>
          <div className="brief-cell">
            <dt>时长</dt>
            <dd>
              <div className="seg" style={{ marginTop: 4 }}>
                {[30, 60, 90].map((seconds) => (
                  <button
                    key={seconds}
                    className={draft.durationSec === seconds ? "is-on" : ""}
                    disabled={busy}
                    onClick={() => {
                      setDraft((current) => ({ ...current, durationSec: seconds }));
                      mergeEdits({ durationSec: seconds });
                    }}
                  >
                    {seconds} 秒
                  </button>
                ))}
              </div>
            </dd>
          </div>
          <div className={`brief-cell ${draft.tone ? "" : "is-empty"}`}>
            <dt>口吻</dt>
            <dd>{draft.tone || "待定"}</dd>
          </div>
          <div className={`brief-cell ${draft.audience ? "" : "is-empty"}`}>
            <dt>受众</dt>
            <dd>{draft.audience || "待定"}</dd>
          </div>
        </div>
        <p className="confirm-note" style={{ marginTop: "var(--sp-2)" }}>
          时长区间 15–600 秒；旁白按每秒约四字规划，不裁剪也不加速音频。
        </p>
      </div>
    </ConfirmShell>
  );
}

/* ------------------------------------------------------------------ *
 * ② 大纲
 * ------------------------------------------------------------------ */

export function OutlineCard({
  outline,
  estimates,
  busy,
  blocked,
  onRecharge,
  onResume,
}: {
  outline: Outline;
  estimates: Estimates;
  busy: boolean;
  blocked?: BlockedState | null;
  onRecharge?: () => void;
  onResume: (resume: Resume) => void;
}) {
  const [edits, setEdits] = useState<OutlineEdits>({ sections: [] as { id: string; title?: string; points?: string[] }[] });
  const [instruction, setInstruction] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState("");
  const [pointsDraft, setPointsDraft] = useState("");

  const totalSeconds = useMemo(() => outline.sections.reduce((sum, section) => sum + section.durationSec, 0), [outline]);

  const saveSection = (id: string) => {
    const patch = {
      id,
      title: titleDraft.trim() || undefined,
      points: pointsDraft
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 5),
    };
    setEdits((current) => {
      const sections = (current.sections ?? []).filter((item) => item.id !== id);
      return { ...current, sections: [...sections, patch] };
    });
    setEditing(null);
  };

  return (
    <ConfirmShell
      kind="outline"
      busy={busy}
      estimates={estimates}
      blocked={blocked}
      onRecharge={onRecharge}
      actions={
        <>
          <button
            className="btn btn-line btn-sm"
            disabled={busy}
            onClick={() =>
              onResume({
                kind: "outline",
                approved: false,
                edits: { ...edits, ...(instruction.trim() ? { instruction: instruction.trim() } : {}) },
                idempotencyKey: idempotencyKey("outline"),
              })
            }
          >
            换一版
          </button>
          <button
            className="btn btn-violet btn-sm"
            disabled={busy}
            onClick={() => onResume({ kind: "outline", approved: true, edits, idempotencyKey: idempotencyKey("outline") })}
          >
            确认大纲
          </button>
        </>
      }
    >
      <div className="row" style={{ flexWrap: "wrap" }}>
        <h4>《{outline.title}》</h4>
        <span className="tag num">{outline.sections.length} 节</span>
        <span className="tag num">共 {totalSeconds} 秒</span>
      </div>

      <div className="outline">
        {outline.sections.map((section, index) => {
          const patch = edits.sections?.find((item) => item.id === section.id);
          const title = patch?.title ?? section.title;
          const points = patch?.points?.length ? patch.points : section.points;
          return (
            <div className="outline-sec" key={section.id}>
              <span className="idx num">{index + 1}</span>
              <div style={{ minWidth: 0 }}>
                {editing === section.id ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: "var(--sp-2)" }}>
                    <input
                      className="input"
                      style={{ height: 36 }}
                      value={titleDraft}
                      onChange={(event) => setTitleDraft(event.target.value)}
                      aria-label="小节标题"
                    />
                    <textarea
                      className="input"
                      rows={3}
                      value={pointsDraft}
                      onChange={(event) => setPointsDraft(event.target.value)}
                      aria-label="小节要点（每行一条）"
                    />
                    <div className="row">
                      <button className="btn btn-ink btn-xs" onClick={() => saveSection(section.id)}>
                        保存这一节
                      </button>
                      <button className="btn btn-line btn-xs" onClick={() => setEditing(null)}>
                        取消
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <h5>{title}</h5>
                    <ul>
                      {points.map((point) => (
                        <li key={point}>{point}</li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
              <div style={{ textAlign: "right" }}>
                <span className="dur num">{section.durationSec} 秒</span>
                <br />
                <button
                  className="mini-link"
                  style={{ fontSize: "var(--fs-xs)", marginTop: "var(--sp-1)" }}
                  disabled={busy}
                  onClick={() => {
                    setEditing(section.id);
                    setTitleDraft(title);
                    setPointsDraft(points.join("\n"));
                  }}
                >
                  改这一节
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <div className="field">
        <label htmlFor="outline-instruction">或者写一句话让它重排</label>
        <input
          id="outline-instruction"
          className="input"
          placeholder="例如：第二节换个角度，从信的内容讲起"
          value={instruction}
          onChange={(event) => setInstruction(event.target.value)}
          disabled={busy}
        />
      </div>
      <p className="confirm-note">改完点「保存这一节」，再确认；确认后才会写旁白与排分镜。</p>
    </ConfirmShell>
  );
}

/* ------------------------------------------------------------------ *
 * ③ 成片
 * ------------------------------------------------------------------ */

export function RenderCard({
  spec,
  issues,
  critique,
  progress,
  estimates,
  busy,
  blocked,
  onRecharge,
  onConfirm,
  onFix,
  onPickIssue,
}: {
  spec: VideoSpecView | null;
  issues: VerifyIssue[];
  critique: { score: number | null } | null;
  progress: number;
  estimates: Estimates;
  busy: boolean;
  blocked?: BlockedState | null;
  onRecharge?: () => void;
  onConfirm: () => void;
  onFix: (prompt: string, issueId?: string) => void;
  onPickIssue: (issue: VerifyIssue) => void;
}) {
  const [fixOpen, setFixOpen] = useState(false);
  const [fixText, setFixText] = useState("");
  const [focusIssue, setFocusIssue] = useState<string | undefined>(undefined);

  const ready = progress >= 1 && spec !== null;

  return (
    <ConfirmShell
      kind="render"
      busy={busy}
      estimates={estimates}
      blocked={blocked}
      onRecharge={onRecharge}
      costLabel={ready ? "如需修复，预计消耗" : "评审与修复，预计消耗"}
      actions={
        ready ? (
          <>
            <button
              className="btn btn-line btn-sm"
              disabled={busy}
              onClick={() => {
                setFixOpen((open) => !open);
              }}
            >
              指出问题
            </button>
            <button className="btn btn-violet btn-sm" disabled={busy} onClick={onConfirm}>
              确认成片
            </button>
          </>
        ) : (
          <span className="confirm-note">渲染完成后才能确认</span>
        )
      }
    >
      {!ready ? (
        <>
          <div className="row" style={{ flexWrap: "wrap" }}>
            <span className="tag amber dot">渲染中</span>
            <span className="faint" style={{ fontSize: "var(--fs-sm)" }}>
              半分辨率预览 · 已完成 {Math.round(progress * 100)}%
            </span>
          </div>
          <div className="bar" aria-hidden="true">
            <i style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
          <div className="skeleton" style={{ height: 160, borderRadius: "var(--r-lg)" }} />
          <p className="confirm-note">渲染完成前不会有副作用；关掉页面也不会丢草稿。</p>
        </>
      ) : (
        <>
          <div className="row" style={{ flexWrap: "wrap" }}>
            <span className="tag mint dot">预览已就绪</span>
            <span className="tag num">
              {spec.size.width}×{spec.size.height}
            </span>
            <span className="tag num">{spec.size.fps} fps</span>
            {critique?.score !== null && critique?.score !== undefined ? (
              <span className="tag violet">评审 {critique.score}/30</span>
            ) : null}
          </div>

          {issues.length > 0 ? (
            <div>
              <h4>评审结论 · {issues.length} 条</h4>
              <ul className="issues" style={{ marginTop: "var(--sp-2)" }}>
                {issues.map((issue) => (
                  <li key={issue.id}>
                    <button
                      className={`issue ${focusIssue === issue.id ? "is-on" : ""}`}
                      onClick={() => {
                        setFocusIssue(issue.id);
                        onPickIssue(issue);
                      }}
                    >
                      <span
                        className={`tag ${issue.severity === "warn" ? "amber" : issue.severity === "error" ? "rose" : "sky"}`}
                      >
                        {issue.severity === "warn" ? "提醒" : issue.severity === "error" ? "阻断" : "参考"}
                      </span>
                      <span>
                        <b>{issue.message}</b>
                        <p>{issue.suggestion}</p>
                      </span>
                      <span className="go">
                        {issue.evidenceFrame} 帧
                        <Icon name="chevRight" size={12} />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="confirm-note">机检全部通过，没有需要修的镜头。</p>
          )}

          {focusIssue && issues.find((issue) => issue.id === focusIssue) ? (
            <EvidenceFrame spec={spec} issue={issues.find((issue) => issue.id === focusIssue)!} />
          ) : null}

          {fixOpen ? (
            <div className="field">
              <label htmlFor="fix-text">想改哪一镜、怎么改？只会重渲这一镜。</label>
              <textarea
                id="fix-text"
                className="input"
                rows={2}
                placeholder="例如：第五镜字幕太长，断成两行"
                value={fixText}
                onChange={(event) => setFixText(event.target.value)}
              />
              <div className="row">
                <button
                  className="btn btn-ink btn-sm"
                  disabled={!fixText.trim() || busy}
                  onClick={() => {
                    onFix(fixText.trim(), focusIssue);
                    setFixText("");
                    setFixOpen(false);
                  }}
                >
                  提交修改
                </button>
                <button className="btn btn-line btn-sm" onClick={() => setFixOpen(false)}>
                  取消
                </button>
              </div>
            </div>
          ) : null}
        </>
      )}
    </ConfirmShell>
  );
}

/* ------------------------------------------------------------------ *
 * 分流
 * ------------------------------------------------------------------ */

export function ConfirmCard({
  interrupt,
  ...rest
}: {
  interrupt: AgentInterrupt;
  estimates: Estimates;
  busy: boolean;
  blocked?: BlockedState | null;
  onRecharge?: () => void;
  onResume: (resume: Resume) => void;
  spec: VideoSpecView | null;
  issues: VerifyIssue[];
  critique: { score: number | null } | null;
  progress: number;
  onConfirm: () => void;
  onFix: (prompt: string, issueId?: string) => void;
  onPickIssue: (issue: VerifyIssue) => void;
}) {
  const kind = cardKindOf(interrupt);

  if (interrupt.kind === "discuss") {
    return <DiscussCard interrupt={interrupt} busy={rest.busy} onResume={rest.onResume} />;
  }

  if (interrupt.kind === "confirm_brief") {
    return (
      <BriefCard
        brief={interrupt.brief}
        questions={interrupt.questions}
        estimates={rest.estimates}
        busy={rest.busy}
        blocked={rest.blocked}
        onRecharge={rest.onRecharge}
        onResume={rest.onResume}
      />
    );
  }

  if (interrupt.kind === "confirm_outline") {
    return (
      <OutlineCard
        outline={interrupt.outline}
        estimates={rest.estimates}
        busy={rest.busy}
        blocked={rest.blocked}
        onRecharge={rest.onRecharge}
        onResume={rest.onResume}
      />
    );
  }

  return (
    <RenderCard
      spec={rest.spec}
      issues={rest.issues}
      critique={rest.critique}
      progress={rest.progress}
      estimates={rest.estimates}
      busy={rest.busy}
      blocked={rest.blocked}
      onRecharge={rest.onRecharge}
      onConfirm={rest.onConfirm}
      onFix={rest.onFix}
      onPickIssue={rest.onPickIssue}
    />
  );
}

export { STEP, TITLE };
export type { CardKind };
