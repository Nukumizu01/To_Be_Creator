/**
 * 设置：9:16 / 16:9、1080p、音色选择。
 * design §14 的 v1 矩阵只有 9:16 与 16:9 × 1080p；1:1 与 1440p 放 M3。
 */

import { useEffect, useState } from "react";
import type { PipelineSettings, VoiceProfile } from "../lib/contracts";
import { api } from "../lib/api";
import { refreshMe, useMe } from "../lib/meStore";
import { toast } from "../lib/toast";
import { Shell } from "../components/Shell";
import { Icon } from "../components/Icon";
import { formatCredits } from "../lib/format";

type Section = "ratio" | "voice" | "assets" | "billing";

const NAV: { key: Section; label: string }[] = [
  { key: "ratio", label: "画幅与分辨率" },
  { key: "voice", label: "音色" },
  { key: "assets", label: "素材规范" },
  { key: "billing", label: "计费口径" },
];

export function SettingsPage({ onNavigate }: { onNavigate: (hash: string) => void }) {
  const [section, setSection] = useState<Section>("ratio");
  const [settings, setSettings] = useState<PipelineSettings | null>(null);
  const [voices, setVoices] = useState<VoiceProfile[]>([]);
  const { me } = useMe();

  useEffect(() => {
    void (async () => {
      const [nextSettings, nextVoices] = await Promise.all([api.getSettings(), api.listVoices()]);
      setSettings(nextSettings);
      setVoices(nextVoices);
      await refreshMe();
    })();
  }, []);

  const update = async (patch: Partial<PipelineSettings>) => {
    const next = await api.updateSettings(patch);
    setSettings(next);
    toast("已保存，下次渲染生效");
  };

  return (
    <Shell active="settings" crumb="设置" sub="画幅、音色与计费口径">
      <div className="set-layout">
        <aside className="set-side">
          <div className="set-me glass">
            <span className="avatar" style={{ width: 56, height: 56, fontSize: "var(--fs-lg)" }}>
              {(me?.name ?? "我").slice(0, 1)}
            </span>
            <div>
              <b>{me?.name ?? "未登录"}</b>
              <p className="faint">{me ? `${formatCredits(me.credits)} 积分可用` : ""}</p>
            </div>
            <span className="tag violet">{me?.plan ?? "Origin"}</span>
          </div>

          <nav className="set-nav" aria-label="设置分区">
            {NAV.map((item) => (
              <a
                key={item.key}
                href={`#/settings`}
                className={section === item.key ? "is-on" : ""}
                onClick={(event) => {
                  event.preventDefault();
                  setSection(item.key);
                }}
              >
                {item.label}
              </a>
            ))}
            <a
              className=""
              href="#/projects"
              onClick={(event) => {
                event.preventDefault();
                onNavigate("#/projects");
              }}
            >
              额度与明细
            </a>
          </nav>
        </aside>

        <section className="set-main">
          {section === "ratio" ? (
            <>
              <header className="sec-head">
                <h2 className="display">画幅与分辨率</h2>
                <p className="muted">v1 只保证 9:16 与 16:9 × 1080p 两套；模板全部用相对单位排版。</p>
              </header>

              <div className="sec-card glass pad">
                <div className="set-row" style={{ alignItems: "flex-start" }}>
                  <div>
                    <b>画幅</b>
                    <span>竖屏给抖音、视频号、Shorts；横屏给 B 站与 YouTube。</span>
                  </div>
                  <div className="set-ctl">
                    <div className="ratios two" style={{ width: 280 }}>
                      {(
                        [
                          { value: "9:16", w: 1080, h: 1920, label: "竖屏" },
                          { value: "16:9", w: 1920, h: 1080, label: "横屏" },
                        ] as const
                      ).map((ratio) => (
                        <button
                          key={ratio.value}
                          className={`ratio ${settings?.ratio === ratio.value ? "is-on" : ""}`}
                          style={{ height: 118 }}
                          onClick={() => void update({ ratio: ratio.value })}
                        >
                          <i
                            style={{
                              width: ratio.w > ratio.h ? 44 : 24,
                              height: ratio.h > ratio.w ? 44 : 24,
                            }}
                          />
                          <span>
                            {ratio.value} · {ratio.label}
                          </span>
                          <span className="faint num" style={{ fontSize: "var(--fs-2xs)" }}>
                            {ratio.w}×{ratio.h}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="set-row">
                  <div>
                    <b>分辨率</b>
                    <span>1080p 是 v1 的唯一档位；720p 与 1440p 放到 M3。</span>
                  </div>
                  <div className="set-ctl">
                    <div className="seg">
                      <button className="is-on">1080p</button>
                      <button disabled title="M3 再开放">
                        720p
                      </button>
                      <button disabled title="M3 再开放">
                        1440p
                      </button>
                    </div>
                  </div>
                </div>

                <div className="set-row">
                  <div>
                    <b>帧率</b>
                    <span>预览 0.5 倍分辨率；成片 30fps / H.264。</span>
                  </div>
                  <div className="set-ctl">
                    <div className="seg">
                      <button className="is-on">30 fps</button>
                      <button disabled title="v1 固定 30fps">
                        24 / 60
                      </button>
                    </div>
                  </div>
                </div>

                <div className="banner-inline is-info">
                  <Icon name="warn" size={14} />
                  切换画幅不会重渲已有成片；下一次渲染才生效，预览会按新画幅重排。
                </div>
              </div>

              <div className="preview-zone glass" style={{ marginTop: "var(--sp-5)" }}>
                <div
                  className={`frame plain ${settings?.ratio === "9:16" ? "r916" : "r169"}`}
                  style={{ width: settings?.ratio === "9:16" ? 150 : 300 }}
                >
                  <div
                    className="stage-bg"
                    style={{ background: "linear-gradient(150deg, var(--frame-ink), var(--violet-grad-b))" }}
                  />
                  <div className="stage">
                    <p className="stage-kicker">预览 · 安全区</p>
                    <h3 className="stage-title">标题与字幕都按画幅高度缩放</h3>
                    <p className="stage-caption">字幕单行不超过十四个字，最多两行。</p>
                  </div>
                </div>
                <span className="faint num">
                  {settings?.ratio ?? "9:16"} · 1080p · 30 fps
                </span>
              </div>
            </>
          ) : null}

          {section === "voice" ? (
            <>
              <header className="sec-head">
                <h2 className="display">音色</h2>
                <p className="muted">音色只影响旁白；换音色会让已合成的音频重新生成，画面不重渲。</p>
              </header>
              <div className="sec-card glass">
                {voices.map((voice) => (
                  <div className="set-row" key={voice.id}>
                    <div className="row" style={{ gap: "var(--sp-3)", minWidth: 0 }}>
                      <span className="voice-av">{voice.name.slice(0, 1)}</span>
                      <div style={{ minWidth: 0 }}>
                        <b>{voice.name}</b>
                        <span>
                          {voice.description} · 版本 {voice.version} · seed {voice.seed}
                        </span>
                      </div>
                    </div>
                    <div className="set-ctl row">
                      <button
                        className="btn btn-glass btn-sm"
                        onClick={() => toast(`试听「${voice.name}」（示意，本地不计费）`)}
                      >
                        <Icon name="play" size={14} /> 试听
                      </button>
                      <button
                        className={`btn btn-sm ${settings?.voiceProfileId === voice.id ? "btn-ink" : "btn-line"}`}
                        onClick={() => void update({ voiceProfileId: voice.id })}
                      >
                        {settings?.voiceProfileId === voice.id ? "已选" : "选用"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <p className="hint" style={{ marginTop: "var(--sp-3)" }}>
                重放同一条旁白必须同音色、同 seed；版本或参数变了会写进新的音频资产。
              </p>
            </>
          ) : null}

          {section === "assets" ? (
            <>
              <header className="sec-head">
                <h2 className="display">素材规范</h2>
                <p className="muted">上传前必须勾选使用权；内容寻址保存，重复文件不会存两份。</p>
              </header>
              <div className="sec-card glass">
                <div className="set-row">
                  <div>
                    <b>图片</b>
                    <span>JPG / PNG / WebP，单张 ≤10MB，单条 ≤20 张。</span>
                  </div>
                  <span className="tag">参考 / 插图</span>
                </div>
                <div className="set-row">
                  <div>
                    <b>背景音乐</b>
                    <span>MP3 / WAV / M4A，≤20MB；铺底 −18dB，人声段自动避让 −8dB。</span>
                  </div>
                  <span className="tag">自动循环</span>
                </div>
                <div className="set-row">
                  <div>
                    <b>Logo</b>
                    <span>PNG / SVG / WebP，≤5MB；片头、片尾或常驻水印，可调不透明度。</span>
                  </div>
                  <span className="tag">品牌套件</span>
                </div>
                <div className="set-row">
                  <div>
                    <b>参考图与主色</b>
                    <span>参考图只提取配色与构图，不进画面；主色最多三种，参与机检。</span>
                  </div>
                  <button className="btn btn-glass btn-sm" onClick={() => onNavigate("#/agent")}>
                    去上传
                  </button>
                </div>
              </div>
            </>
          ) : null}

          {section === "billing" ? (
            <>
              <header className="sec-head">
                <h2 className="display">计费口径</h2>
                <p className="muted">对话即计费：调用完成即扣，导出不额外收费。</p>
              </header>
              <div className="sec-card glass">
                <div className="set-row">
                  <div>
                    <b>换算</b>
                    <span>1 积分 ≈ 1000 tokens；按模型分别配置输入/输出系数。</span>
                  </div>
                  <span className="tag num">{formatCredits(me?.credits ?? 0)} 可用</span>
                </div>
                <div className="set-row">
                  <div>
                    <b>预检</b>
                    <span>每次调用前检查余额 ≥ 预估上限；不足就停在安全边界。</span>
                  </div>
                  <span className="tag amber">不中途断</span>
                </div>
                <div className="set-row">
                  <div>
                    <b>取消与关页</b>
                    <span>已消耗不退，但明细与版本都保留。</span>
                  </div>
                  <span className="tag">可对账</span>
                </div>
                <div className="set-row">
                  <div>
                    <b>渲染与 TTS</b>
                    <span>本地不计费；记录 GPU 秒与帧数，上云后折算。</span>
                  </div>
                  <span className="tag mint">本地</span>
                </div>
                <div className="set-row">
                  <div>
                    <b>低余额提醒</b>
                    <span>余额低于 {me?.lowWaterMark ?? 0} 积分时顶栏变色，到 0 只停新调用。</span>
                  </div>
                  <button className="btn btn-glass btn-sm" onClick={() => onNavigate("#/projects")}>
                    查看明细
                  </button>
                </div>
              </div>
            </>
          ) : null}
        </section>
      </div>
    </Shell>
  );
}
