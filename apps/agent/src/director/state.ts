/**
 * `project.get_state` 的紧凑快照（docs/agent-runtime-v1.0.md §1.3）。
 *
 * 只给决策所需：阶段、artifact revision、未过 Gate、Issue 摘要、预算、计划、
 * 最近结果、能力索引。任何字段超限先截断并标记 truncated。
 */

import type { ArtifactRef, DirectorLimits, DirectorRunState, ProjectSnapshot, ToolIssue } from "./types.js";
import type { ArtifactStore } from "./artifact-store.js";
import type { ToolRegistry } from "./registry.js";
import type { SkillRegistry } from "./skills.js";

export interface SnapshotOptions {
  store: ArtifactStore;
  registry: ToolRegistry;
  skills: SkillRegistry;
  run: DirectorRunState;
  limits: DirectorLimits;
  now: () => number;
}

const MAX_ARTIFACTS = 24;
const MAX_ISSUES = 20;
const MAX_GATES = 5;
const MAX_TOOLS = 30;
const MAX_SKILLS = 12;

export async function buildProjectSnapshot(options: SnapshotOptions): Promise<ProjectSnapshot> {
  const { store, registry, skills, run, limits } = options;
  let truncated = false;

  const allArtifacts = await store.list();
  const artifacts = allArtifacts.slice(0, MAX_ARTIFACTS);
  if (allArtifacts.length > artifacts.length) truncated = true;

  const byKind = new Map(allArtifacts.map((artifact) => [artifact.kind, artifact]));
  const stage = deriveStage(byKind);

  const openGates: ProjectSnapshot["openGates"] = [];
  const spec = byKind.get("spec");
  const stills = byKind.get("verifyStills");
  const video = byKind.get("verifyVideo");
  const render = byKind.get("render");

  if (!spec) {
    openGates.push({ gateId: "spec.validate", pass: false, reason: "timed Spec 尚未生成" });
  }
  const stillContent = stills ? await store.latest("verifyStills") : null;
  if (stills) {
    const pass = isPass(stillContent?.content);
    if (!pass) {
      openGates.push({
        gateId: "verify.stills",
        pass: false,
        reason: "静帧门未通过，render.video 被禁止",
        revision: stills.revision,
      });
    }
  } else if (spec) {
    openGates.push({ gateId: "verify.stills", pass: false, reason: "尚未运行静帧门" });
  }
  if (render) {
    const videoContent = video ? await store.latest("verifyVideo") : null;
    if (!video) {
      openGates.push({ gateId: "verify.video", pass: false, reason: "成片尚未评审", revision: render.revision });
    } else if (!isPass(videoContent?.content)) {
      openGates.push({
        gateId: "verify.video",
        pass: false,
        reason: "成片评审未通过",
        revision: video.revision,
      });
    }
  }
  if (video && isPass((await store.latest("verifyVideo"))?.content)) {
    openGates.push({ gateId: "finish", pass: true, reason: "终验通过，可 finish", revision: video.revision });
  }

  const gateList = openGates.slice(0, MAX_GATES);
  if (openGates.length > gateList.length) truncated = true;

  const issues = await collectIssues(store, run.issues);
  const issueList = issues.slice(0, MAX_ISSUES);
  if (issues.length > issueList.length) truncated = true;

  let skillEntries: Array<{ name: string; description: string; triggers: string[] }> = [];
  try {
    const list = await skills.list();
    skillEntries = list
      .slice(0, MAX_SKILLS)
      .map((skill) => ({ name: skill.name, description: skill.description, triggers: skill.triggers }));
    if (list.length > MAX_SKILLS) truncated = true;
  } catch {
    skillEntries = [];
  }

  const catalog = registry.catalog();
  const tools = catalog.slice(0, MAX_TOOLS).map((tool) => ({ name: tool.name, category: tool.category }));
  if (catalog.length > MAX_TOOLS) truncated = true;

  const nowMs = options.now();
  return {
    projectId: run.projectId,
    runId: run.runId,
    stage,
    artifacts: artifacts.map((artifact) => ({
      kind: artifact.kind,
      latestRevision: artifact.revision,
      status: artifact.status,
      updatedAt: artifact.createdAt,
      summary: artifact.summary,
    })),
    openGates: gateList,
    issues: issueList,
    budget: {
      used: {
        steps: run.budget.steps,
        toolCalls: run.budget.toolCalls,
        llmCalls: run.budget.llmCalls,
        ttsSeconds: round(run.budget.ttsSeconds),
        renderFrames: run.budget.renderFrames,
        fixes: run.budget.fixes,
        wallMinutes: round(Math.max(0, nowMs - run.budget.startedAtMs) / 60_000),
      },
      limits,
    },
    todos: run.plan?.todos ?? [],
    lastResult: run.lastResult,
    capabilities: { tools, skills: skillEntries },
    truncated,
  };
}

function deriveStage(byKind: Map<string, ArtifactRef>): string {
  if (!byKind.has("brief")) return "intake";
  if (!byKind.has("outline")) return "outline";
  if (!byKind.has("script")) return "script";
  if (!byKind.has("audio")) return "tts";
  if (!byKind.has("words")) return "align";
  if (byKind.has("beats") && !byKind.has("shotPlan")) return "beats";
  if (!byKind.has("shotPlan")) return "shots";
  if (byKind.has("shotPlan") && !byKind.has("scenePlan") && byKind.has("beats")) return "scenePlan";
  if (!byKind.has("specProposal")) return "resolve";
  if (!byKind.has("spec")) return "validate";
  if (!byKind.has("storyboard")) return "storyboard";
  if (!byKind.has("verifyStills")) return "still-gate";
  if (!byKind.has("render")) return "render";
  if (!byKind.has("verifyVideo")) return "video-gate";
  return "final";
}

function isPass(content: unknown): boolean {
  return typeof content === "object" && content !== null && (content as { pass?: unknown }).pass === true;
}

async function collectIssues(store: ArtifactStore, existing: ToolIssue[]): Promise<ToolIssue[]> {
  const issues: ToolIssue[] = [...existing];
  for (const kind of ["verifyStills", "verifyVideo"]) {
    const latest = await store.latest(kind);
    if (!latest) continue;
    const record = latest.content as Record<string, unknown>;
    for (const key of ["errors", "warns"] as const) {
      const list = record[key];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (typeof item !== "object" || item === null) continue;
        const issue = item as Partial<ToolIssue>;
        if (typeof issue.code !== "string" || typeof issue.message !== "string") continue;
        issues.push({
          code: issue.code,
          severity: issue.severity ?? (key === "errors" ? "error" : "warn"),
          message: issue.message,
          ...(issue.path ? { path: issue.path } : {}),
          ...(issue.shotId ? { shotId: issue.shotId } : {}),
          ...(issue.suggestion ? { suggestion: issue.suggestion } : {}),
          ...(issue.stage ? { stage: issue.stage } : {}),
          ...(issue.owner ? { owner: issue.owner } : {}),
        });
      }
    }
  }
  const seen = new Set<string>();
  const deduped: ToolIssue[] = [];
  for (const issue of issues) {
    const key = `${issue.code}|${issue.shotId ?? ""}|${issue.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(issue);
  }
  const rank = { error: 0, warn: 1, info: 2 } as const;
  return deduped.sort((left, right) => rank[left.severity] - rank[right.severity]);
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}
