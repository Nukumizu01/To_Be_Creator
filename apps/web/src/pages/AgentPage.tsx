/**
 * 对话页：消息流 + 三个确认点 + 预览 + 时间轴检视 + 素材 + 设置。
 *
 * 约定：
 *  - 确认卡只由 interrupt.kind 决定渲染哪种（见 ConfirmCards）
 *  - 每个确认点都显示“预计消耗 X 积分”
 *  - 余额不足时停在原地：草稿、消息、已确认内容全部保留
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  Asset,
  ChatMessage,
  PipelineSettings,
  Resume,
  ThreadSnapshot,
  VerifyIssue,
  VoiceProfile,
} from "../lib/contracts";
import { api } from "../lib/api";
import { formatCredits, formatFrames, formatRelative, formatTokens } from "../lib/format";
import { refreshMe, useMe } from "../lib/meStore";
import { toast } from "../lib/toast";
import type { BlockedState } from "../components/ConfirmCards";
import { ConfirmCard, CostLine } from "../components/ConfirmCards";
import { Icon, BrandMark } from "../components/Icon";
import { Player, timecode, totalFramesOf } from "../components/Player";
import { EvidenceFrame, IssueList, TimelineInspector } from "../components/TimelineInspector";
import { StoryboardView } from "../components/StoryboardView";
import { SceneStill } from "../components/ScenePreview";
import { buildChapterPreview } from "../lib/render-adapter";
import { Uploader } from "../components/Uploader";
import { StageView } from "../components/StageView";
import { Shell } from "../components/Shell";

type SideTab = "settings" | "assets" | "review";

const STAGE_LABEL: Record<string, string> = {
  understand: "理解需求",
  outline: "列大纲",
  script: "写旁白",
  shots: "排分镜",
  review: "机检与评审",
  fix: "定点修复",
};

export function AgentPage({ threadId, onNavigate }: { threadId: string | null; onNavigate: (hash: string) => void }) {
  const [snapshot, setSnapshot] = useState<ThreadSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<SideTab>("settings");
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selectedShot, setSelectedShot] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<BlockedState | null>(null);
  const [blockedResume, setBlockedResume] = useState<Resume | null>(null);
  const [settings, setSettings] = useState<PipelineSettings | null>(null);
  const [voices, setVoices] = useState<VoiceProfile[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [idea, setIdea] = useState("");
  const threadRef = useRef<HTMLDivElement | null>(null);
  const { me } = useMe();

  /* ---------------- 加载 ---------------- */
  useEffect(() => {
    void (async () => {
      try {
        const [nextSettings, nextVoices, nextAssets] = await Promise.all([
          api.getSettings(),
          api.listVoices(),
          api.listAssets(),
        ]);
        setSettings(nextSettings);
        setVoices(nextVoices);
        setAssets(nextAssets);
        await refreshMe();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "加载失败");
      }
    })();
  }, []);

  useEffect(() => {
    if (!threadId) {
      setSnapshot(null);
      return;
    }
    let alive = true;
    void api
      .getThread(threadId)
      .then((next) => {
        if (alive) setSnapshot(next);
      })
      .catch((cause: unknown) => {
        if (alive) setError(cause instanceof Error ? cause.message : "会话不存在");
      });
    return () => {
      alive = false;
    };
  }, [threadId]);

  /* 渲染中轮询（真实接口这里换成 SSE/WebSocket，页面代码不变） */
  useEffect(() => {
    if (!threadId || !snapshot) return;
    if (snapshot.status !== "rendering" || snapshot.spec) return;
    const timer = setInterval(() => {
      void api.getThread(threadId).then((next) => {
        setSnapshot(next);
        void refreshMe();
      });
    }, 700);
    return () => clearInterval(timer);
  }, [threadId, snapshot]);

  /* 新消息自动滚到底 */
  const messageCount = snapshot?.messages.length ?? 0;
  useEffect(() => {
    const element = threadRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [messageCount, busy]);

  /* spec 变化时把播放头归零 */
  const specId = snapshot?.spec?.id ?? null;
  useEffect(() => {
    setFrame(0);
    setPlaying(false);
    setSelectedShot(null);
  }, [specId]);

  const applyResult = useCallback(
    (result: Awaited<ReturnType<typeof api.resume>>, resume?: Resume) => {
      setSnapshot(result.thread);
      void refreshMe();
      if (result.status === "insufficient") {
        setBlocked({ required: result.required ?? 0, balance: result.balance ?? 0 });
        setBlockedResume(resume ?? null);
        toast(result.message ?? "积分不足，草稿已保留");
      } else {
        setBlocked(null);
        setBlockedResume(null);
      }
      if (result.interrupt) {
        setPlaying(false);
      }
    },
    [],
  );

  const start = async () => {
    const text = idea.trim();
    if (!text) {
      toast("先写一句话，哪怕只有半句");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api.createThread(text);
      if (result.status === "insufficient") {
        setBlocked({ required: result.required ?? 0, balance: result.balance ?? 0 });
        toast(result.message ?? "积分不足");
        return;
      }
      setSnapshot(result.thread);
      onNavigate(`#/agent/${result.thread.id}`);
      await refreshMe();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "创建失败");
    } finally {
      setBusy(false);
    }
  };

  const resume = async (next: Resume) => {
    if (!threadId) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.resume(threadId, next);
      applyResult(result, next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "提交失败");
    } finally {
      setBusy(false);
    }
  };

  const recharge = async () => {
    if (!blocked) return;
    setBusy(true);
    try {
      const topUp = Math.ceil(blocked.required - blocked.balance + 20);
      await api.topUp(Math.max(20, topUp));
      await refreshMe();
      if (threadId && blockedResume) {
        const result = await api.resume(threadId, blockedResume);
        applyResult(result, blockedResume);
        toast("已充值，从断点继续");
      } else {
        setBlocked(null);
        toast("已充值，可以继续了");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "充值失败");
    } finally {
      setBusy(false);
    }
  };

  const confirmRender = async () => {
    if (!threadId) return;
    setBusy(true);
    try {
      const result = await api.confirmRender(threadId);
      setSnapshot(result.thread);
      toast("已确认成片，保存到项目");
    } finally {
      setBusy(false);
    }
  };

  const fix = async (prompt: string, issueId?: string) => {
    if (!threadId) return;
    setBusy(true);
    try {
      const result = await api.requestFix(threadId, prompt, issueId);
      setSnapshot(result.thread);
      toast(result.message ?? "已提交修改");
    } finally {
      setBusy(false);
    }
  };

  const sendFollowUp = async () => {
    const text = idea.trim();
    if (!text || !threadId) return;
    setIdea("");
    await fix(text);
  };

  const pickIssue = (issue: VerifyIssue) => {
    const spec = snapshot?.spec;
    if (!spec) return;
    setTab("review");
    if (issue.shotId) setSelectedShot(issue.shotId);
    if (issue.evidenceFrame !== undefined) setFrame(issue.evidenceFrame);
    setPlaying(false);
  };

  const updateSettings = async (patch: Partial<PipelineSettings>) => {
    const next = await api.updateSettings(patch);
    setSettings(next);
    toast(patch.ratio ? `画幅改为 ${patch.ratio}，下次渲染生效` : "设置已保存");
  };

  const upload = async (input: Parameters<typeof api.uploadAsset>[0]) => {
    const asset = await api.uploadAsset(input);
    setAssets((current) => [asset, ...current]);
    toast("已上传，授权状态已记录");
  };

  const removeAsset = async (id: string) => {
    await api.removeAsset(id);
    setAssets((current) => current.filter((asset) => asset.id !== id));
  };

  const spec = snapshot?.spec ?? null;
  const degradedShots = spec ? spec.chapters.flatMap((chapter) => chapter.shots).filter((shot) => shot.degraded) : [];
  const totalFrames = spec ? totalFramesOf(spec) : 0;
  const pending = snapshot?.messages.find((message) => message.interrupt && message.interruptState === "pending") ?? null;
  const hasPending = pending !== null;
  const draftIdea = snapshot?.brief?.topic ?? "";

  const sidePreviewShot = spec?.chapters[0]?.shots[0] ?? null;
  const sidePreviewWords = spec?.chapters[0]
    ? spec.chapters[0].words.slice(spec.chapters[0].shots[0]?.fromWord ?? 0, (spec.chapters[0].shots[0]?.toWord ?? 0) + 1)
    : [];
  const sidePreview = useMemo(() => {
    const chapter = spec?.chapters[0];
    if (!spec || !chapter) return null;
    try {
      return buildChapterPreview(spec, chapter);
    } catch {
      return null;
    }
  }, [spec]);
  const sidePhysicalShot =
    sidePreview && sidePreviewShot
      ? sidePreview.props.shots.find((shot) => shot.id === sidePreviewShot.id) ?? null
      : null;

  return (
    <Shell
      active="agent"
      crumb={snapshot?.title ?? "新建创作"}
      sub={
        snapshot
          ? `${snapshot.status === "done" ? "已完成" : snapshot.status === "rendering" ? "渲染中" : "草稿"} · 已自动保存 ${formatRelative(snapshot.savedAt)}`
          : "从一句话开始"
      }
      flush
    >
      <div className="agent">
        <section className="agent-main">
          <header className="thread-head">
            <div className="thread-head-in">
              <div style={{ minWidth: 0 }}>
                <h2 className="display">{snapshot?.title ?? "新的一段"}</h2>
                <p className="faint">
                  {snapshot ? `第 ${snapshot.spec?.revision ?? 1} 版 · ${snapshot.brief?.durationSec ?? 60} 秒 · ${settings?.ratio ?? "9:16"}` : "说出想法，我来拆"}
                </p>
              </div>
              <span className="spacer" />
              {api.mode === "mock" ? <span className="tag">Mock 接口</span> : <span className="tag mint dot">已连真实接口</span>}
              <button
                className="btn btn-glass btn-sm"
                onClick={() => {
                  void navigator.clipboard?.writeText(location.href);
                  toast("链接已复制");
                }}
              >
                <Icon name="link" size={16} /> 分享
              </button>
            </div>
          </header>

          <div className="thread" ref={threadRef}>
            <div className="thread-in">
              <div className="day-sep">
                <span>今天 · {new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}</span>
              </div>

              {!snapshot ? (
                <StartCard idea={idea} setIdea={setIdea} onStart={start} busy={busy} error={error} blocked={blocked} onRecharge={recharge} />
              ) : null}

              {snapshot?.messages.map((message) => (
                <MessageRow
                  key={message.id}
                  message={message}
                  snapshot={snapshot}
                  busy={busy}
                  blocked={pending?.id === message.id ? blocked : null}
                  onRecharge={recharge}
                  onResume={resume}
                  onConfirm={confirmRender}
                  onFix={fix}
                  onPickIssue={pickIssue}
                  frame={frame}
                  playing={playing}
                  onFrame={(next) => {
                    // 播放 tick 与手动静止帧共用这个回调：只移动播放头，
                    // 不在这里停播/清选中，否则播放会在第一帧被自己打断。
                    setFrame(next);
                  }}
                  onPlaying={setPlaying}
                  selectedShot={selectedShot}
                  onSelectShot={setSelectedShot}
                  logoName={assets.find((asset) => asset.kind === "logo")?.name ?? null}
                />
              ))}

              {busy ? (
                <div className="msg ai">
                  <span className="mark">
                    <BrandMark size={16} />
                  </span>
                  <div className="body">
                    <div className="typing" aria-label="正在处理">
                      <i />
                      <i />
                      <i />
                    </div>
                  </div>
                </div>
              ) : null}

              {error ? (
                <div className="banner-inline" role="alert">
                  {error}
                </div>
              ) : null}
            </div>
          </div>

          <div className="dock">
            <div className="composer glass dock-box">
              <textarea
                rows={1}
                placeholder={
                  !snapshot
                    ? "例如：雨夜的小镇车站，一个女孩等一封迟到的信"
                    : hasPending
                      ? "先在卡片上确认或修改，再继续对话"
                      : snapshot.status === "done"
                        ? "还想改哪里？说一句，只重渲相关的镜头"
                        : "可以补充要求，例如：第二镜再慢一点"
                }
                value={idea}
                disabled={hasPending}
                onChange={(event) => setIdea(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    if (!snapshot) void start();
                    else if (!hasPending) void sendFollowUp();
                  }
                }}
              />
              <div className="composer-bar">
                <div className="row gap-s">
                  {snapshot
                    ? [
                        { label: "让这一镜再慢一点", text: "这一镜慢一点，停留久一些" },
                        { label: "字幕断成两行", text: "这一镜字幕太长，断成两行" },
                        { label: "换一个更暖的配色", text: "把主色换得暖一点" },
                      ].map((item) => (
                        <button key={item.label} className="chip" disabled={hasPending} onClick={() => setIdea(item.text)}>
                          {item.label}
                        </button>
                      ))
                    : ["雨夜的车站", "海边黄昏", "冬日市集"].map((item) => (
                        <button key={item} className="chip" onClick={() => setIdea(`一段关于${item}的短片`)}>
                          {item}
                        </button>
                      ))}
                </div>
                <span className="faint num" aria-live="polite">
                  {me ? `余额 ${formatCredits(me.credits)} 积分` : ""}
                </span>
                <button
                  className="send"
                  aria-label={snapshot ? "发送" : "开始创作"}
                  disabled={busy || hasPending || !idea.trim()}
                  onClick={() => (snapshot ? void sendFollowUp() : void start())}
                >
                  <Icon name={snapshot ? "up" : "spark"} size={20} stroke={2} />
                </button>
              </div>
            </div>
          </div>
        </section>

        <aside className="agent-side">
          <div className="side-head">
            <h3 className="display">工作台</h3>
            <span className="tag violet dot">{api.mode === "mock" ? "Mock" : "Live"}</span>
          </div>
          <p className="side-lead">画幅、音色与素材会同步给后面的流程。</p>

          <div className="seg seg-full side-tabs" role="tablist">
            {(
              [
                ["settings", "视频设置"],
                ["assets", "素材"],
                ["review", "评测"],
              ] as [SideTab, string][]
            ).map(([key, label]) => (
              <button key={key} role="tab" aria-selected={tab === key} className={tab === key ? "is-on" : ""} onClick={() => setTab(key)}>
                {label}
              </button>
            ))}
          </div>

          {tab === "settings" ? (
            <>
              <div className="preview-zone">
                <div className={`frame plain preview ${settings?.ratio === "9:16" ? "r916" : "r169"}`} style={{ width: settings?.ratio === "9:16" ? 116 : 206 }}>
                  {sidePreview && sidePhysicalShot ? (
                    <SceneStill
                      shot={sidePhysicalShot}
                      theme={sidePreview.props.theme}
                      size={sidePreview.props.size}
                      fps={sidePreview.props.fps}
                      chapterDurationInFrames={sidePreview.props.durationInFrames}
                      frame={Math.round(sidePhysicalShot.durationInFrames * 0.5)}
                    />
                  ) : sidePreviewShot && spec ? (
                    <StageView
                      shot={sidePreviewShot}
                      words={sidePreviewWords}
                      palette={spec.theme.palette}
                      activeWord={-1}
                      showCaption={false}
                      portrait={settings?.ratio === "9:16"}
                    />
                  ) : (
                    <>
                      <div
                        className="stage-bg"
                        style={{ background: "linear-gradient(150deg, var(--frame-ink), var(--violet-grad-b))" }}
                      />
                      <div
                        className="stage"
                        style={{ justifyContent: "center", alignItems: "center", textAlign: "center", gap: "var(--sp-2)" }}
                      >
                        <p className="stage-kicker" style={{ color: "var(--surface-solid)" }}>
                          画幅预览
                        </p>
                        <p className="stage-body" style={{ color: "var(--surface-solid)" }}>
                          {snapshot?.brief?.topic ?? "一句话，拍成一部短片"}
                        </p>
                      </div>
                    </>
                  )}
                </div>
                <span className="faint num">
                  {settings?.ratio ?? "9:16"} · {settings?.resolution ?? "1080p"} · {settings?.fps ?? 30} fps
                </span>
              </div>

              <div className="side-block">
                <div className="side-row">
                  <label>画幅</label>
                  <b>{settings?.ratio ?? "9:16"}</b>
                </div>
                <div className="ratios two">
                  {(
                    [
                      { value: "9:16", w: 9, h: 16, label: "竖屏" },
                      { value: "16:9", w: 16, h: 9, label: "横屏" },
                    ] as const
                  ).map((ratio) => (
                    <button
                      key={ratio.value}
                      className={`ratio ${settings?.ratio === ratio.value ? "is-on" : ""}`}
                      onClick={() => void updateSettings({ ratio: ratio.value })}
                    >
                      <i style={{ width: ratio.w > ratio.h ? 26 : Math.round((26 * ratio.w) / ratio.h), height: ratio.h > ratio.w ? 26 : Math.round((26 * ratio.h) / ratio.w) }} />
                      <span>
                        {ratio.value} · {ratio.label}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="side-block">
                <div className="side-row">
                  <label>分辨率</label>
                  <b>1080p</b>
                </div>
                <div className="seg seg-full">
                  <button className="is-on">1080p</button>
                  <button disabled title="v1 只开放 1080p">
                    720p
                  </button>
                  <button disabled title="v1 只开放 1080p">
                    1440p
                  </button>
                </div>
              </div>

              <div className="side-block">
                <div className="side-row">
                  <label>音色</label>
                  <b>{voices.find((voice) => voice.id === settings?.voiceProfileId)?.name ?? "—"}</b>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "var(--sp-2)" }}>
                  {voices.map((voice) => (
                    <button
                      key={voice.id}
                      className={`voice-row ${settings?.voiceProfileId === voice.id ? "is-on" : ""}`}
                      onClick={() => void updateSettings({ voiceProfileId: voice.id })}
                    >
                      <span className="voice-av">{voice.name.slice(0, 1)}</span>
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <b>{voice.name}</b>
                        <span>{voice.description}</span>
                      </span>
                      {settings?.voiceProfileId === voice.id ? <Icon name="check" size={16} /> : null}
                    </button>
                  ))}
                </div>
              </div>

              <div className="side-block">
                <CostLine estimates={snapshot?.estimates ?? { next: 0, nextLabel: "等待确认点", breakdown: [] }} />
                <div className="json-wrap">
                  <span className="faint">后续流程读取的参数</span>
                  <pre className="json">
                    {`{
  "ratio": "${settings?.ratio ?? "9:16"}",
  "resolution": "${settings?.resolution ?? "1080p"}",
  "fps": ${settings?.fps ?? 30},
  "voice": "${settings?.voiceProfileId ?? "vp_night_radio"}"
}`}
                  </pre>
                </div>
              </div>
            </>
          ) : null}

          {tab === "assets" ? (
            <Uploader assets={assets} onUpload={upload} onRemove={removeAsset} />
          ) : null}

          {tab === "review" ? (
            <>
              {degradedShots.length > 0 ? (
                <div className="side-block" style={{ borderTop: 0 }}>
                  <div className="banner-inline">
                    M1 暂不支持 {degradedShots.length} 镜（
                    {degradedShots.map((shot) => shot.id).join("、")}
                    ），已按 D 的 m1 映射替换模板出片；trace 记 RECIPE_DEGRADED。
                  </div>
                </div>
              ) : null}
              {snapshot?.critique ? (
                <div className="side-block" style={{ borderTop: 0 }}>
                  <div className="side-row">
                    <label>评审总分</label>
                    <b className="num">{snapshot.critique.score}/30</b>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--sp-15)" }}>
                    {snapshot.critique.dimensions.map((dimension) => (
                      <span key={dimension.key} className="tag">
                        {dimension.label} {dimension.score}
                      </span>
                    ))}
                  </div>
                  <p className="hint" style={{ marginTop: "var(--sp-25)" }}>
                    机检是硬门槛，六维分只做参考。
                  </p>
                </div>
              ) : (
                <div className="banner-inline is-info">渲染完成后这里会出现机检与评审结论。</div>
              )}

              {snapshot?.issues && snapshot.issues.length > 0 ? (
                <IssueList issues={snapshot.issues} activeId={selectedShot} onPick={pickIssue} />
              ) : null}

              {snapshot?.spec && snapshot.issues[0] ? (
                <div className="side-block">
                  <span className="faint">证据帧</span>
                  <EvidenceFrame spec={snapshot.spec} issue={snapshot.issues.find((issue) => issue.shotId === selectedShot) ?? snapshot.issues[0]!} />
                </div>
              ) : null}
            </>
          ) : null}
        </aside>
      </div>
    </Shell>
  );
}

/* ------------------------------------------------------------------ *
 * 单条消息
 * ------------------------------------------------------------------ */

function MessageRow({
  message,
  snapshot,
  busy,
  blocked,
  onRecharge,
  onResume,
  onConfirm,
  onFix,
  onPickIssue,
  frame,
  playing,
  onFrame,
  onPlaying,
  selectedShot,
  onSelectShot,
  logoName,
}: {
  message: ChatMessage;
  snapshot: ThreadSnapshot;
  busy: boolean;
  blocked: BlockedState | null;
  onRecharge: () => void;
  onResume: (resume: Resume) => void;
  onConfirm: () => void;
  onFix: (prompt: string, issueId?: string) => void;
  onPickIssue: (issue: VerifyIssue) => void;
  frame: number;
  playing: boolean;
  onFrame: (frame: number) => void;
  onPlaying: (playing: boolean) => void;
  selectedShot: string | null;
  onSelectShot: (shotId: string) => void;
  logoName: string | null;
}) {
  const [resultTab, setResultTab] = useState<"preview" | "storyboard">("preview");
  if (message.role === "me") {
    return (
      <div className="msg me">
        <div className="bubble">{message.text}</div>
      </div>
    );
  }

  const interrupt = message.interrupt;
  const state = message.interruptState ?? "pending";
  const collapsedText = collapseLabel(interrupt, state);

  return (
    <div className="msg ai">
      <span className="mark">
        <BrandMark size={16} />
      </span>
      <div className="body">
        <p className="lead">{message.text}</p>
        {message.usage ? (
          <div className="msg-meta">
            <Icon name="spark" size={12} />
            <span className="num">
              {formatTokens(message.usage.tokensIn)} in · {formatTokens(message.usage.tokensOut)} out
            </span>
            <span>·</span>
            <span className="num">{formatCredits(message.usage.credits)} 积分</span>
          </div>
        ) : null}

        {interrupt && state === "pending" ? (
          <div style={{ marginTop: "var(--sp-45)" }}>
            <ConfirmCard
              interrupt={interrupt}
              estimates={snapshot.estimates}
              busy={busy}
              blocked={blocked}
              onRecharge={onRecharge}
              onResume={onResume}
              spec={snapshot.spec}
              issues={snapshot.issues}
              critique={snapshot.critique}
              progress={snapshot.renderProgress}
              onConfirm={onConfirm}
              onFix={onFix}
              onPickIssue={onPickIssue}
            />
          </div>
        ) : null}

        {interrupt && state !== "pending" ? (
          <div className="msg-meta">
            <Icon name="check" size={13} />
            <span>{collapsedText}</span>
          </div>
        ) : null}

        {/* 成片之后就地把播放器与检视接在这条消息下面 */}
        {interrupt?.kind === "await_render" && snapshot.spec ? (
          <div style={{ marginTop: "var(--sp-45)", display: "flex", flexDirection: "column", gap: "var(--sp-45)" }}>
            <div className="result-switch">
              <div className="seg" role="tablist" aria-label="预览视图">
                <button
                  role="tab"
                  aria-selected={resultTab === "preview"}
                  className={resultTab === "preview" ? "is-on" : ""}
                  onClick={() => setResultTab("preview")}
                >
                  预览
                </button>
                <button
                  role="tab"
                  aria-selected={resultTab === "storyboard"}
                  className={resultTab === "storyboard" ? "is-on" : ""}
                  onClick={() => setResultTab("storyboard")}
                >
                  故事板
                </button>
              </div>
              <span className="faint" style={{ fontSize: "var(--fs-xs)" }}>
                预览与出片共用同一个渲染组件
              </span>
            </div>

            {resultTab === "preview" ? (
              <Player
                spec={snapshot.spec}
                frame={Math.min(frame, totalFramesOf(snapshot.spec) - 1)}
                playing={playing}
                onFrame={onFrame}
                onPlaying={onPlaying}
                selectedShotId={selectedShot}
                onSelectShot={onSelectShot}
                logoName={logoName}
              />
            ) : (
              <StoryboardView
                spec={snapshot.spec}
                manifest={snapshot.storyboard ?? null}
                issues={snapshot.issues}
                selectedShotId={selectedShot}
                onSelectShot={onSelectShot}
                onSeekFrame={(next) => {
                  onFrame(Math.max(0, Math.min(next, totalFramesOf(snapshot.spec!) - 1)));
                  onPlaying(false);
                }}
                onPickIssue={onPickIssue}
              />
            )}

            <TimelineInspector
              spec={snapshot.spec}
              frame={frame}
              issues={snapshot.issues}
              selectedShotId={selectedShot}
              onSelectShot={onSelectShot}
              onSeekFrame={(next) => {
                onFrame(Math.max(0, Math.min(next, totalFramesOf(snapshot.spec!) - 1)));
                onPlaying(false);
              }}
            />
            <div className="result-bar" style={{ padding: 0 }}>
              <span className="tag">时长 {timecode(totalFramesOf(snapshot.spec), snapshot.spec.size.fps)}</span>
              <span className="tag num">{totalFramesOf(snapshot.spec)} 帧</span>
              <span className="tag num">
                {snapshot.spec.size.width}×{snapshot.spec.size.height}
              </span>
              <span className="spacer" />
              <button className="btn btn-line btn-sm" onClick={() => onFix("按评审结论修一遍，只改有问题的镜头")}>
                按评审结论修一遍
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * 起始卡
 * ------------------------------------------------------------------ */

function StartCard({
  idea,
  setIdea,
  onStart,
  busy,
  error,
  blocked,
  onRecharge,
}: {
  idea: string;
  setIdea: (value: string) => void;
  onStart: () => Promise<void>;
  busy: boolean;
  error: string | null;
  blocked: BlockedState | null;
  onRecharge: () => void;
}) {
  return (
    <section className="confirm" aria-label="开始创作">
      <header className="confirm-head">
        <span className="confirm-step">
          <BrandMark size={16} />
        </span>
        <div>
          <h3>一句话，拍成一部短片</h3>
          <p className="faint">写下想法，我来拆需求、列大纲、写旁白、排分镜，再出半分辨率预览。</p>
        </div>
      </header>
      <div className="confirm-body">
        <div className="field">
          <label htmlFor="idea">你的想法</label>
          <textarea
            id="idea"
            className="input"
            rows={3}
            value={idea}
            onChange={(event) => setIdea(event.target.value)}
            placeholder="例如：雨夜的小镇车站，一个女孩等一封迟到的信。六十秒，克制一点。"
          />
          <span className="hint">时长 15–600 秒；不确定的地方我会问你，最多三个问题。</span>
        </div>
        {blocked ? (
          <div className="gate" role="alert">
            <span className="gate-ico">
              <Icon name="warn" size={22} />
            </span>
            <div>
              <b>积分不足</b>
              <p>
                需要 {formatCredits(blocked.required)} 积分，当前余额 {formatCredits(blocked.balance)}。想法已经留在输入框里。
              </p>
            </div>
            <div className="gate-actions">
              <button className="btn btn-violet btn-sm" onClick={onRecharge}>
                充值后继续
              </button>
            </div>
          </div>
        ) : null}
        {error ? <div className="banner-inline">{error}</div> : null}
      </div>
      <footer className="confirm-foot">
        <span className="confirm-note">确认后先理解需求，再进第一个确认点。</span>
        <span className="spacer" />
        <button className="btn btn-violet" onClick={() => void onStart()} disabled={busy || !idea.trim()}>
          开始创作
        </button>
      </footer>
    </section>
  );
}

export { STAGE_LABEL, formatFrames };

function collapseLabel(interrupt: ChatMessage["interrupt"], state: ChatMessage["interruptState"]): string {
  if (!interrupt) return "";
  if (state === "revised") return "已按你的修改重排";
  if (interrupt.kind === "confirm_brief") return "需求已确认";
  if (interrupt.kind === "confirm_outline") return "大纲已确认";
  return "成片已确认";
}
