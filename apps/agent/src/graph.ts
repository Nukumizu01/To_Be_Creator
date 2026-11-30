/**
 * 图拓扑（design §8.1 前半段）。
 *
 * START → intake → confirmBrief ⟲ → outline → confirmOutline ⟲ → script → END
 *
 * 图里只有 addNode/addEdge/addConditionalEdges；所有判断在 routes.ts。
 */

import { END, MemorySaver, START, StateGraph } from "@langchain/langgraph";
import type { AgentDeps } from "./deps.js";
import { createConfirmBriefNode } from "./nodes/confirmBrief.js";
import { createConfirmOutlineNode } from "./nodes/confirmOutline.js";
import { createIntakeNode } from "./nodes/intake.js";
import { createOutlineNode } from "./nodes/outline.js";
import { createScriptNode } from "./nodes/script.js";
import {
  afterConfirmBrief,
  afterConfirmOutline,
  afterIntake,
  afterOutline,
  afterScript,
} from "./routes.js";
import { AgentState } from "./state.js";

export function buildAgentGraph(deps: AgentDeps) {
  // 节点名不能与 state 字段同名（LangGraph 限制）；outline/script 字段已占用，
  // 所以写入节点用 writeOutline / writeScript，语义不变。
  const workflow = new StateGraph(AgentState)
    .addNode("intake", createIntakeNode(deps))
    .addNode("confirmBrief", createConfirmBriefNode())
    .addNode("writeOutline", createOutlineNode(deps))
    .addNode("confirmOutline", createConfirmOutlineNode())
    .addNode("writeScript", createScriptNode(deps))
    .addEdge(START, "intake")
    .addConditionalEdges("intake", afterIntake, ["confirmBrief", END])
    .addConditionalEdges("confirmBrief", afterConfirmBrief, ["writeOutline", "confirmBrief", END])
    .addConditionalEdges("writeOutline", afterOutline, ["confirmOutline", END])
    .addConditionalEdges("confirmOutline", afterConfirmOutline, ["writeScript", "writeOutline", END])
    .addConditionalEdges("writeScript", afterScript, [END]);

  return workflow.compile({ checkpointer: new MemorySaver() });
}

export type AgentGraph = ReturnType<typeof buildAgentGraph>;
