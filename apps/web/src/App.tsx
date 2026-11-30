import { useEffect, useState } from "react";
import { AgentPage } from "./pages/AgentPage";
import { ProjectsPage } from "./pages/ProjectsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { OverflowPage } from "./pages/OverflowPage";

function currentHash(): string {
  return window.location.hash || "#/agent";
}

export function App() {
  const [hash, setHash] = useState(currentHash());

  useEffect(() => {
    const onChange = () => {
      setHash(currentHash());
      // 路由切换回到顶部：参考稿对非工作台页面也是这个行为
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  /* 演示种子：?seed=... 直接落到预置会话 */
  useEffect(() => {
    const seed = new URLSearchParams(window.location.search).get("seed");
    if (seed && (hash === "#/agent" || hash === "")) {
      window.location.hash = "#/agent/th_rain_neon";
    }
  }, [hash]);

  const navigate = (next: string) => {
    window.location.hash = next;
  };

  if (hash.startsWith("#/projects")) return <ProjectsPage onNavigate={navigate} />;
  if (hash.startsWith("#/settings")) return <SettingsPage onNavigate={navigate} />;
  if (hash.startsWith("#/dev/overflow")) return <OverflowPage />;

  const match = /^#\/agent\/([^/?]+)/.exec(hash);
  return <AgentPage threadId={match?.[1] ?? null} onNavigate={navigate} />;
}
