/**
 * 历史与额度：项目列表、余额、消耗明细。
 * 明细的计量口径来自 design §15.2（token → 积分），不展示节点名。
 */

import { useEffect, useMemo, useState } from "react";
import type { ProjectSummary, UsageEventView } from "../lib/contracts";
import { api } from "../lib/api";
import { formatCredits, formatDateTime, formatRelative, formatTokens } from "../lib/format";
import { STAGE_LABEL } from "../lib/labels";
import { refreshMe, useMe } from "../lib/meStore";
import { toast } from "../lib/toast";
import { Shell } from "../components/Shell";
import { Icon } from "../components/Icon";

const STATUS_TAG: Record<ProjectSummary["status"], string> = {
  已完成: "mint",
  渲染中: "violet",
  草稿: "",
};

export function ProjectsPage({ onNavigate }: { onNavigate: (hash: string) => void }) {
  const { me } = useMe();
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [usage, setUsage] = useState<UsageEventView[]>([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const [nextProjects, nextUsage] = await Promise.all([api.listProjects(), api.listUsage()]);
      setProjects(nextProjects);
      setUsage(nextUsage);
      await refreshMe();
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : "加载失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const monthSpent = useMemo(() => {
    const now = new Date();
    return usage
      .filter((event) => {
        const date = new Date(event.createdAt);
        return date.getMonth() === now.getMonth() && date.getFullYear() === now.getFullYear();
      })
      .reduce((sum, event) => sum + event.credits, 0);
  }, [usage]);

  const doneCount = projects.filter((project) => project.status === "已完成").length;
  const low = me ? me.credits < me.lowWaterMark : false;

  const removeProject = async (project: ProjectSummary) => {
    if (!window.confirm(`删除「${project.title}」？删除后不可恢复。`)) return;
    try {
      await api.deleteProject(project.threadId);
      setProjects((current) => current.filter((item) => item.id !== project.id));
      toast("项目已删除");
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : "删除失败");
    }
  };

  return (
    <Shell active="projects" crumb="项目" sub={`全部作品 · ${projects.length} 个`}>
      <header className="page-head">
        <div>
          <h1 className="display page-title">项目与额度</h1>
          <p className="muted">每个项目都是一组镜头；积分按调用扣，导出不额外收费。</p>
        </div>
        <span className="spacer" />
        <button className="btn btn-violet" onClick={() => onNavigate("#/agent")}>
          <Icon name="plus" size={16} /> 新建项目
        </button>
      </header>

      <section className="kpi-row">
        <div className="kpi glass">
          <span>可用积分</span>
          <b className={`kpi-num ${low ? "neg" : ""}`}>{me ? formatCredits(me.credits) : "—"}</b>
          <div className="kpi-foot">
            <span>{low ? "低于提醒线，充点更稳" : `提醒线 ${me?.lowWaterMark ?? 0}`}</span>
            <button
              className="btn btn-glass btn-sm"
              onClick={async () => {
                await api.topUp(100);
                await refreshMe();
                toast("已充值 100 积分");
              }}
            >
              充值 100
            </button>
          </div>
        </div>

        <div className="kpi glass">
          <span>本月消耗</span>
          <b className="kpi-num">{formatCredits(monthSpent)}</b>
          <div className="kpi-foot">
            <span>1 积分 ≈ 1000 tokens</span>
            <span className="tag">按模型分别计价</span>
          </div>
        </div>

        <div className="kpi glass">
          <span>已完成成片</span>
          <b className="kpi-num">{doneCount}</b>
          <div className="kpi-foot">
            <span>草稿不占用额度</span>
            <span className="tag mint">可随时继续</span>
          </div>
        </div>
      </section>

      <section className="card glass" style={{ marginBottom: "var(--sp-5)" }}>
        <div className="card-head">
          <div>
            <h2>最近的成片</h2>
            <p>点开继续编辑；画幅在设置里切换，下次渲染生效。</p>
          </div>
          <span className="spacer" />
          <a className="btn btn-line btn-sm" href="#/settings">
            画幅与音色
          </a>
        </div>

        {loading ? (
          <div className="skeleton" style={{ height: 200 }} />
        ) : (
          <div className="proj-grid">
            {projects.map((project) => (
              <div className="proj-wrap" key={project.id}>
                <a className="proj" href={`#/agent/${project.threadId}`}>
                  <div className={`frame plain r169`}>
                    <div
                      className="stage-bg"
                      style={{
                        background: [
                          `radial-gradient(110% 80% at 20% 10%, ${project.poster.palette[2] ?? project.poster.palette[1]}66, transparent 62%)`,
                          `linear-gradient(150deg, ${project.poster.palette[0]}, ${project.poster.palette[2] ?? project.poster.palette[1]})`,
                        ].join(", "),
                      }}
                    />
                    <div className="stage" style={{ justifyContent: "flex-end" }}>
                      <p className="stage-kicker" style={{ color: project.poster.palette[1] }}>
                        {project.poster.kicker}
                      </p>
                      <h3 className="stage-title" style={{ color: project.poster.palette[1] }}>
                        {project.poster.title}
                      </h3>
                    </div>
                    <span className="badge tag">
                      {project.ratio} · {project.durationSec}s
                    </span>
                  </div>
                  <div className="proj-meta">
                    <h3>{project.title}</h3>
                    <span className={`tag ${STATUS_TAG[project.status]}`}>{project.status}</span>
                  </div>
                  <p>
                    {project.shots} 个镜头 · {formatRelative(project.updatedAt)}编辑
                  </p>
                </a>
                <button
                  className="proj-del"
                  title="删除项目"
                  aria-label={`删除 ${project.title}`}
                  onClick={() => void removeProject(project)}
                >
                  <Icon name="trash" size={15} />
                </button>
              </div>
            ))}
            <button className="proj-new drop" style={{ minHeight: 230 }} onClick={() => onNavigate("#/agent")}>
              <span className="up-thumb" style={{ width: 52, height: 52, borderRadius: "50%" }}>
                <Icon name="plus" size={22} />
              </span>
              <strong>新建空白项目</strong>
              <span>从一句话或一段剧本开始</span>
            </button>
          </div>
        )}
      </section>

      <section className="tbl-card glass" id="ledger">
        <div className="card-head" style={{ padding: "var(--sp-45) var(--sp-45) 0" }}>
          <div>
            <h2>消耗明细</h2>
            <p>每次调用完成即扣，余额不允许透支；系统重试记 0 积分。</p>
          </div>
          <span className="spacer" />
          <button className="btn btn-glass btn-sm" onClick={() => void load()}>
            <Icon name="refresh" size={15} /> 刷新
          </button>
        </div>

        <div style={{ overflowX: "auto" }}>
          <table className="tbl">
            <thead>
              <tr>
                <th>时间</th>
                <th>环节</th>
                <th>模型</th>
                <th>输入</th>
                <th>输出</th>
                <th>积分</th>
                <th>余额</th>
                <th>原因</th>
              </tr>
            </thead>
            <tbody>
              {usage.length === 0 ? (
                <tr>
                  <td colSpan={8}>
                    <div className="empty">还没有消耗记录。开始一次创作就会出现在这里。</div>
                  </td>
                </tr>
              ) : (
                usage.map((event) => (
                  <tr key={event.id}>
                    <td className="num">{formatDateTime(event.createdAt)}</td>
                    <td>{event.reason === "grant" ? "充值" : STAGE_LABEL[event.stage]}</td>
                    <td className="mono">{event.model}</td>
                    <td className="num">{formatTokens(event.tokensIn)}</td>
                    <td className="num">{formatTokens(event.tokensOut)}</td>
                    <td className={event.credits > 0 ? "neg" : "pos"}>
                      {event.credits > 0 ? `-${formatCredits(event.credits)}` : "0.0"}
                    </td>
                    <td className="num">{formatCredits(event.balanceAfter)}</td>
                    <td>
                      <span className={`tag ${event.reason === "grant" ? "mint" : event.reason === "platform" ? "amber" : ""}`}>
                        {event.reason === "grant" ? "充值" : event.reason === "platform" ? "系统重试" : event.reason === "refund" ? "退款" : "模型调用"}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="tbl-foot">
          <span>共 {usage.length} 条 · 展示 1 位小数，内部保留 4 位</span>
          <span className="tag">取消或关页已消耗不退，但明细可查</span>
        </div>
      </section>
    </Shell>
  );
}
