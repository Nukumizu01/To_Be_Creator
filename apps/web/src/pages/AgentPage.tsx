/**
 * 对话页：消息流 + 三个确认点 + 预览 + 时间轴检视 + 素材 + 设置。
 *
 * 约定：
 *  - 确认卡只由 interrupt.kind 决定渲染哪种（见 ConfirmCards）
 *  - 每个确认点都显示“预计消耗 X 积分”
 *  - 余额不足时停在原地：草稿、消息、已确认内容全部保留
 */

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type {
  Asset,
  ChatMessage,
  PipelineSettings,
  Resume,
  ThreadSnapshot,
  TraceEvent,
  VerifyIssue,
  VoiceProfile,
} from "../lib/contracts";
import { api } from "../lib/api";
import { formatCredits, formatFrames, formatRelative, formatTokens, idempotencyKey } from "../lib/format";
import { refreshMe, useMe } from "../lib/meStore";
import { isAffirmative, wantsStart } from "../lib/intent";
import { toast } from "../lib/toast";
import type { BlockedState } from "../components/ConfirmCards";
import { ConfirmCard, CostLine, RechargeGate } from "../components/ConfirmCards";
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
  const [pendingStart, setPendingStart] = useState<string | null>(null);
  const [sideOpen, setSideOpen] = useState(false);
  const [resultOpen, setResultOpen] = useState(true);
  const [traceOpen, setTraceOpen] = useState(true);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const { me } = useMe();

  /**
   * 轮询/请求返回的快照可能比本地刚拿到的旧（典型：确认后长耗时节点结束时，
   * 一个在途轮询把“仍待确认”的旧快照盖回来）。同一会话只接受更新的 savedAt，
   * 避免用户看到旧卡片后又点了一次，发出与当前中断不匹配的 resume。
   */
  const applySnapshot = useCallback((next: ThreadSnapshot) => {
    setSnapshot((current) => {
      if (!current || current.id !== next.id) return next;
      return next.savedAt < current.savedAt ? current : next;
    });
  }, []);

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
        if (alive) applySnapshot(next);
      })
      .catch((cause: unknown) => {
        if (alive) setError(cause instanceof Error ? cause.message : "会话不存在");
      });
    return () => {
      alive = false;
    };
  }, [threadId, applySnapshot]);

  /* 渲染中轮询（真实接口这里换成 SSE/WebSocket，页面代码不变） */
  const isRendering = snapshot?.status === "rendering" && !snapshot.render;
  useEffect(() => {
    if (!threadId || !isRendering) return;
    const timer = setInterval(() => {
      void api.getThread(threadId).then((next) => {
        applySnapshot(next);
        void refreshMe();
      });
    }, 700);
    return () => clearInterval(timer);
  }, [threadId, isRendering, applySnapshot]);

  /* 运行过程：busy 时轮询快照，服务端每完成一个节点就更新 trace。 */
  useEffect(() => {
    if (!threadId || !busy) return;
    const timer = setInterval(() => {
      void api.getThread(threadId).then((next) => applySnapshot(next)).catch(() => undefined);
    }, 800);
    return () => clearInterval(timer);
  }, [threadId, busy, applySnapshot]);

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
      applySnapshot(result.thread);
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
    [applySnapshot],
  );

  /** 先把用户这句话画进对话流，服务端返回后再用真实快照替换。 */
  const pushLocalUserMessage = useCallback((text: string) => {
    setSnapshot((current) =>
      current
        ? {
            ...current,
            messages: [
              ...current.messages,
              {
                id: `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
                role: "me",
                text,
                at: Date.now(),
              },
            ],
          }
        : current,
    );
  }, []);

  const start = async () => {
    const text = idea.trim();
    if (busy) return;
    if (!text) {
      toast("先写一句话，哪怕只有半句");
      return;
    }
    setIdea("");
    setPendingStart(text);
    setBusy(true);
    setError(null);
    try {
      const result = await api.createThread(text);
      if (result.status === "insufficient") {
        setPendingStart(null);
        setIdea(text);
        setBlocked({ required: result.required ?? 0, balance: result.balance ?? 0 });
        toast(result.message ?? "积分不足");
        return;
      }
      applySnapshot(result.thread);
      setPendingStart(null);
      onNavigate(`#/agent/${result.thread.id}`);
      await refreshMe();
    } catch (cause) {
      setPendingStart(null);
      setIdea(text);
      setError(cause instanceof Error ? cause.message : "创建失败");
    } finally {
      setBusy(false);
    }
  };

  const resume = async (next: Resume) => {
    // 防重复提交：连点两下会让第二份 resume 落到下一步骤上。
    if (!threadId || busy) return;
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

  /** 卡片里的讨论回复也先画进对话流，再发请求。 */
  const handleResume = (next: Resume) => {
    if (next.kind === "discuss") pushLocalUserMessage(next.text);
    void resume(next);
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
      applySnapshot(result.thread);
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
      applySnapshot(result.thread);
      toast(result.message ?? "已提交修改");
    } finally {
      setBusy(false);
    }
  };

  const sendFollowUp = async () => {
    const text = idea.trim();
    if (!text || !threadId || busy) return;
    setIdea("");
    pushLocalUserMessage(text);
    // 只认最后一个待确认点：旧卡片即使因为快照延迟还留在列表里，也不能再被当成当前步骤。
    const pendingInterrupt = snapshot
      ? [...snapshot.messages]
          .reverse()
          .find((message) => message.interrupt && message.interruptState === "pending")?.interrupt
      : undefined;

    // 讨论阶段：聊天框就是主入口。
    if (pendingInterrupt?.kind === "discuss") {
      await resume({
        kind: "discuss",
        text,
        start: wantsStart(text),
        idempotencyKey: idempotencyKey("discuss"),
      });
      return;
    }

    // 成片阶段：聊天框说「确认」等价于确认成片。
    if (pendingInterrupt?.kind === "await_render" && (wantsStart(text) || isAffirmative(text))) {
      await confirmRender();
      return;
    }

    // 在卡片上等确认时，聊天框说「确认 / 开始」也等价于点确认。
    if (pendingInterrupt && (wantsStart(text) || isAffirmative(text))) {
      if (pendingInterrupt.kind === "confirm_brief") {
        await resume({ kind: "brief", approved: true, idempotencyKey: idempotencyKey("brief") });
      } else if (pendingInterrupt.kind === "confirm_outline") {
        await resume({ kind: "outline", approved: true, idempotencyKey: idempotencyKey("outline") });
      }
      return;
    }

    // 其余待确认状态：聊天框仍可补充，后端记下并给出下一步提示。
    if (pendingInterrupt) {
      setBusy(true);
      try {
        const result = await api.chat(threadId, text);
        applyResult(result);
        toast(result.message ?? "已收到补充");
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "发送失败");
      } finally {
        setBusy(false);
      }
      return;
    }

    // 没有待确认点时：成片/渲染阶段也走普通对话，不把每句话都当“定点修复”。
    setBusy(true);
    try {
      const result = await api.chat(threadId, text);
      applyResult(result);
      toast(result.message ?? "已收到");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "发送失败");
    } finally {
      setBusy(false);
    }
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

  const downloadCover = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) {
      toast("视频还没加载好，稍后再试");
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext("2d");
    if (!context) {
      toast("封面导出失败");
      return;
    }
    try {
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
    } catch {
      toast("封面导出失败：浏览器阻止了跨域画面读取");
      return;
    }
    canvas.toBlob((blob) => {
      if (!blob) {
        toast("封面导出失败");
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${snapshot?.title ?? "cover"}-封面.png`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    }, "image/png");
  };

  const spec = snapshot?.spec ?? null;
  const degradedShots = spec ? spec.chapters.flatMap((chapter) => chapter.shots).filter((shot) => shot.degraded) : [];
  const totalFrames = spec ? totalFramesOf(spec) : 0;
  const hasResult = Boolean(snapshot && (snapshot.render || snapshot.status === "done"));
  const pending = snapshot
    ? [...snapshot.messages].reverse().find((message) => message.interrupt && message.interruptState === "pending") ?? null
    : null;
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
      <div className={`agent${sideOpen ? " side-open" : ""}`}>
        <section className="agent-main">
          <header className="thread-head">
            <div className="thread-head-in">
              <div style={{ minWidth: 0 }}>
                <h2 className="display">{snapshot?.title ?? "新的一段"}</h2>
                <p className="faint">
                  {snapshot
                    ? snapshot.brief
                      ? `第 ${snapshot.spec?.revision ?? 1} 版 · ${snapshot.brief.durationSec} 秒 · ${settings?.ratio ?? "9:16"}`
                      : "还在对齐需求"
                    : "说出想法，我来拆"}
                </p>
              </div>
              <span className="spacer" />
              {api.mode === "mock" ? <span className="tag">Mock 接口</span> : <span className="tag mint dot">已连真实接口</span>}
              {snapshot?.status === "rendering" ? (
                <span className="tag amber num">渲染 {Math.round(snapshot.renderProgress * 100)}%</span>
              ) : null}
              <button className="btn btn-glass btn-sm" onClick={() => setSideOpen((open) => !open)}>
                <Icon name="settings" size={16} /> {sideOpen ? "收起工作台" : "工作台"}
              </button>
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
                <>
                  {pendingStart ? (
                    <div className="msg me">
                      <div className="bubble">{pendingStart}</div>
                    </div>
                  ) : null}
                  {!busy && !pendingStart ? (
                    <p className="faint" style={{ textAlign: "center", fontSize: "var(--fs-sm)" }}>
                      在下方输入一句话开始，我会先和你把需求聊清楚。
                    </p>
                  ) : null}
                </>
              ) : null}

              {snapshot?.messages.map((message) => (
                <MessageRow
                  key={message.id}
                  message={message}
                  snapshot={snapshot}
                  busy={busy}
                  blocked={pending?.id === message.id ? blocked : null}
                  onRecharge={recharge}
                  onResume={handleResume}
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
            {blocked && !hasPending ? (
              <div style={{ maxWidth: "var(--thread-w)", margin: "0 auto var(--sp-3)" }}>
                <RechargeGate blocked={blocked} onRecharge={recharge} />
              </div>
            ) : null}
            {snapshot?.trace && snapshot.trace.length > 0 ? (
              <TracePanel
                events={snapshot.trace}
                busy={busy}
                open={traceOpen}
                onToggle={() => setTraceOpen((open) => !open)}
              />
            ) : null}
            {snapshot && hasResult ? (
              <ResultDock
                snapshot={snapshot}
                frame={frame}
                playing={playing}
                onFrame={setFrame}
                onPlaying={setPlaying}
                selectedShot={selectedShot}
                onSelectShot={setSelectedShot}
                logoName={assets.find((asset) => asset.kind === "logo")?.name ?? null}
                videoRef={videoRef}
                open={resultOpen}
                onToggle={() => setResultOpen((open) => !open)}
                onDownloadCover={downloadCover}
              />
            ) : null}
            <div className="composer glass dock-box">
              <textarea
                rows={1}
                placeholder={
                  !snapshot
                    ? "例如：雨夜的小镇车站，一个女孩等一封迟到的信"
                    : hasPending
                      ? pending?.interrupt?.kind === "discuss"
                        ? "继续聊，说清楚后我会问你是否开始"
                        : "可以补充说明，或直接说「确认」继续"
                      : snapshot.status === "done"
                        ? "还想改哪里？说一句，只重渲相关的镜头"
                        : "可以补充要求，例如：第二镜再慢一点"
                }
                value={idea}
                onChange={(event) => setIdea(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    if (busy) return;
                    if (!snapshot) void start();
                    else void sendFollowUp();
                  }
                }}
              />
              <div className="composer-bar">
                <div className="row gap-s">
                  {snapshot?.spec
                    ? [
                        { label: "让这一镜再慢一点", text: "这一镜慢一点，停留久一些" },
                        { label: "字幕断成两行", text: "这一镜字幕太长，断成两行" },
                        { label: "换一个更暖的配色", text: "把主色换得暖一点" },
                      ].map((item) => (
                        <button key={item.label} className="chip" onClick={() => setIdea(item.text)}>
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
                  disabled={busy || !idea.trim()}
                  onClick={() => (snapshot ? void sendFollowUp() : void start())}
                >
                  <Icon name={snapshot ? "up" : "spark"} size={20} stroke={2} />
                </button>
              </div>
            </div>
          </div>
        </section>

        {sideOpen ? (
        <aside className="agent-side">
          <div className="side-head">
            <h3 className="display">工作台</h3>
            <span className="tag violet dot">{api.mode === "mock" ? "Mock" : "Live"}</span>
            <span className="spacer" />
            <button className="mini-link" onClick={() => setSideOpen(false)} aria-label="收起工作台">
              收起
            </button>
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
                <div className={`frame plain preview ${settings?.ratio === "9:16" ? "r916" : settings?.ratio === "1:1" ? "r11" : "r169"}`} style={{ width: settings?.ratio === "9:16" ? 116 : settings?.ratio === "1:1" ? 116 : 206 }}>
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
                <div className="ratios three">
                  {(
                    [
                      { value: "9:16", w: 9, h: 16, label: "竖屏" },
                      { value: "16:9", w: 16, h: 9, label: "横屏" },
                      { value: "1:1", w: 1, h: 1, label: "方形" },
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
        ) : null}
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
 * 运行过程
 * ------------------------------------------------------------------ */

function TracePanel({
  events,
  busy,
  open,
  onToggle,
}: {
  events: TraceEvent[];
  busy: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const element = listRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [events.length, open]);

  return (
    <section className="trace-dock" aria-label="运行过程">
      <header className="trace-head">
        <span className={`trace-dot ${busy ? "is-live" : ""}`} />
        <b>运行过程</b>
        <span className="tag num">{events.length}</span>
        {busy ? <span className="tag amber dot">进行中</span> : null}
        <span className="spacer" />
        <button className="mini-link" onClick={onToggle}>
          {open ? "收起" : "展开"}
        </button>
      </header>
      {open ? (
        <div className="trace-list" ref={listRef}>
          {events.slice(-60).map((event) => (
            <div key={event.id} className={`trace-item is-${event.status}`}>
              <span className="trace-time num">
                {new Date(event.at).toLocaleTimeString("zh-CN", { hour12: false })}
              </span>
              <span className="trace-kind">
                {event.kind === "llm"
                  ? "LLM"
                  : event.kind === "render"
                    ? "渲染"
                    : event.kind === "run"
                      ? "流程"
                      : "步骤"}
              </span>
              <b>{event.title}</b>
              {event.detail ? <span className="trace-detail">{event.detail}</span> : null}
              {event.credits ? (
                <span className="trace-credits">{formatCredits(event.credits)} 积分</span>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

/* ------------------------------------------------------------------ *
 * 成片展示：独立的播放窗口 + 下载
 * ------------------------------------------------------------------ */

function ResultDock({
  snapshot,
  frame,
  playing,
  onFrame,
  onPlaying,
  selectedShot,
  onSelectShot,
  logoName,
  videoRef,
  open,
  onToggle,
  onDownloadCover,
}: {
  snapshot: ThreadSnapshot;
  frame: number;
  playing: boolean;
  onFrame: (frame: number) => void;
  onPlaying: (playing: boolean) => void;
  selectedShot: string | null;
  onSelectShot: (shotId: string) => void;
  logoName: string | null;
  videoRef: RefObject<HTMLVideoElement | null>;
  open: boolean;
  onToggle: () => void;
  onDownloadCover: () => void;
}) {
  const preview = snapshot.spec?.preview ?? null;
  const downloadUrl = snapshot.render?.downloadUrl ?? null;
  const total = snapshot.spec ? totalFramesOf(snapshot.spec) : 0;
  const [downloading, setDownloading] = useState(false);

  const downloadVideo = async () => {
    if (!downloadUrl) return;
    setDownloading(true);
    try {
      const response = await fetch(downloadUrl, { credentials: "include" });
      if (!response.ok) throw new Error(`下载失败（${response.status}）`);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${snapshot.title || snapshot.id}.mp4`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
      toast("已开始下载成片");
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : "下载失败");
    } finally {
      setDownloading(false);
    }
  };

  return (
    <section className="result-dock" aria-label="成片">
      <header className="result-dock-head">
        <span className="tag mint dot">成片</span>
        <b>视频已生成</b>
        {snapshot.spec ? (
          <>
            <span className="tag num">{total} 帧</span>
            <span className="tag num">
              {snapshot.spec.size.width}×{snapshot.spec.size.height}
            </span>
          </>
        ) : null}
        <span className="spacer" />
        <button className="mini-link" onClick={onToggle}>
          {open ? "收起" : "展开"}
        </button>
      </header>

      {open ? (
        <div className="result-dock-body">
          <div className="result-video">
            {preview?.src ? (
              <video
                ref={videoRef}
                src={preview.src}
                controls
                crossOrigin="anonymous"
                playsInline
                preload="metadata"
              />
            ) : snapshot.spec ? (
              <Player
                spec={snapshot.spec}
                frame={Math.min(frame, Math.max(0, total - 1))}
                playing={playing}
                onFrame={onFrame}
                onPlaying={onPlaying}
                selectedShotId={selectedShot}
                onSelectShot={onSelectShot}
                logoName={logoName}
              />
            ) : null}
          </div>

          <div className="result-dock-info">
            <div className="row gap-s" style={{ flexWrap: "wrap" }}>
              <span className="tag">时长 {snapshot.spec ? timecode(total, snapshot.spec.size.fps) : "—"}</span>
              <span className="tag num">{snapshot.spec?.size?.fps ?? 30} fps</span>
            </div>
            <div className="row gap-s" style={{ flexWrap: "wrap" }}>
              {downloadUrl ? (
                <button className="btn btn-violet btn-sm" onClick={() => void downloadVideo()} disabled={downloading}>
                  <Icon name="download" size={16} /> {downloading ? "下载中…" : "下载成片"}
                </button>
              ) : (
                <button
                  className="btn btn-line btn-sm"
                  disabled
                  title={api.mode === "mock" ? "Mock 模式不产生真实视频文件" : "成片文件还没就绪"}
                >
                  <Icon name="download" size={16} /> 下载成片
                </button>
              )}
              <button className="btn btn-line btn-sm" onClick={onDownloadCover} disabled={!preview?.src}>
                <Icon name="download" size={16} /> 下载封面
              </button>
            </div>
            <p className="faint" style={{ fontSize: "var(--fs-xs)" }}>
              {api.mode === "mock"
                ? "Mock 模式展示预览播放器；连接真实接口后可下载 mp4，封面从视频首帧截取。"
                : "下载为最终 mp4；封面从视频首帧截取为 PNG。"}
            </p>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/* ------------------------------------------------------------------ *
 * 通用工具
 * ------------------------------------------------------------------ */

export { STAGE_LABEL, formatFrames };

function collapseLabel(interrupt: ChatMessage["interrupt"], state: ChatMessage["interruptState"]): string {
  if (!interrupt) return "";
  if (state === "expired") return "这一轮没有完成，确认已失效";
  if (state === "revised") return "已按你的修改重排";
  if (interrupt.kind === "discuss") return "已记录你的回复";
  if (interrupt.kind === "confirm_brief") return "需求已确认";
  if (interrupt.kind === "confirm_outline") return "大纲已确认";
  return "成片已确认";
}
