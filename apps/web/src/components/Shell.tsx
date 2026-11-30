/** 外壳：88px 图标栏 + 76px 顶栏（复用参考稿 .app/.rail/.topbar 语言）。 */

import { Icon, BrandMark } from "./Icon";
import { useMe } from "../lib/meStore";
import { formatCredits } from "../lib/format";

export interface ShellProps {
  active: "agent" | "projects" | "settings";
  crumb: string;
  sub?: string;
  flush?: boolean;
  children: React.ReactNode;
}

function RailLink({
  href,
  label,
  icon,
  active,
}: {
  href: string;
  label: string;
  icon: string;
  active: boolean;
}) {
  return (
    <a className={`rail-link ${active ? "is-on" : ""}`} href={href} aria-current={active ? "page" : undefined}>
      <span className="ico">
        <Icon name={icon} size={20} />
      </span>
      <span>{label}</span>
    </a>
  );
}

export function Shell({ active, crumb, sub, flush, children }: ShellProps) {
  const { me } = useMe();
  const low = me ? me.credits < me.lowWaterMark : false;

  return (
    <div className="app">
      <aside className="rail">
        <a className="brand" href="#/agent" aria-label="VibeVideo 首页">
          <BrandMark size={24} />
        </a>
        <nav className="rail-nav" aria-label="主导航">
          <RailLink href="#/agent" label="创作" icon="spark" active={active === "agent"} />
          <RailLink href="#/projects" label="项目" icon="folder" active={active === "projects"} />
          <RailLink href="#/settings" label="设置" icon="settings" active={active === "settings"} />
        </nav>
        <div className="rail-foot">
          <a className="rail-link" href="#/projects" title="积分明细">
            <span className="ico">
              <Icon name="coin" size={20} />
            </span>
            <span>额度</span>
          </a>
          <span className="avatar" title={me?.name ?? "我"}>
            {(me?.name ?? "我").slice(0, 1)}
          </span>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="crumb">
            <h2>{crumb}</h2>
            {sub ? <span>{sub}</span> : null}
          </div>
          <label className="search">
            <Icon name="search" size={18} />
            <input placeholder="搜索项目、镜头或灵感" readOnly aria-label="搜索（示意）" />
            <kbd>⌘ K</kbd>
          </label>
          <div className="top-right">
            <a className={`credit ${low ? "is-low" : ""}`} href="#/projects" title="查看额度明细">
              <i>
                <Icon name="spark" size={13} stroke={2} />
              </i>
              <b className="num">{me ? formatCredits(me.credits) : "—"}</b>
              <span className="faint">积分</span>
            </a>
            <span className="plan-pill">{me?.plan ?? "Origin"}</span>
            <span className="avatar" title={me?.name ?? "我"}>
              {(me?.name ?? "我").slice(0, 1)}
            </span>
          </div>
        </header>
        <main className={`content ${flush ? "flush" : ""}`}>
          {flush ? children : <div className="wrap">{children}</div>}
        </main>
      </div>
    </div>
  );
}
