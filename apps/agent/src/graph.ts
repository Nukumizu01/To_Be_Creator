/**
 * 图拓扑（design §8.1）。
 *
 * 前半段：intake → confirmBrief → writeOutline → confirmOutline → writeScript
 * 中段：split → synth → concat → align → shots → resolve → validate
 *
 * 图里只有 addNode/addEdge/addConditionalEdges；所有判断在 routes.ts。
 */

import { END, MemorySaver, START, StateGraph } from "@langchain/langgraph";
import type { AgentDeps } from "./deps.js";
import { createAlignNode } from "./nodes/align.js";
import { createConcatNode } from "./nodes/concat.js";
import { createConfirmBriefNode } from "./nodes/confirmBrief.js";
import { createConfirmOutlineNode } from "./nodes/confirmOutline.js";
import { createDiscussNode } from "./nodes/discuss.js";
import { createIntakeNode } from "./nodes/intake.js";
import { createOutlineNode } from "./nodes/outline.js";
import { createResolveNode } from "./nodes/resolve.js";
import { createRenderNode } from "./nodes/render.js";
import { createScenesNode } from "./nodes/scenes.js";
import { createScriptPreviewNode } from "./nodes/scriptPreview.js";
import { createScriptNode } from "./nodes/script.js";
import { createShotsNode } from "./nodes/shots.js";
import { createSplitNode } from "./nodes/split.js";
import { createSynthNode } from "./nodes/synth.js";
import { createValidateNode } from "./nodes/validate.js";
import {
  afterAlign,
  afterConcat,
  afterConfirmBrief,
  afterConfirmOutline,
  afterDiscuss,
  afterIntake,
  afterOutline,
  afterResolve,
  afterRender,
  afterScenes,
  afterScript,
  afterScriptPreview,
  afterShots,
  afterSplit,
  afterSynth,
  afterValidate,
} from "./routes.js";
import { AgentState } from "./state.js";

export function buildAgentGraph(deps: AgentDeps) {
  // 节点名不能与 state 字段同名；outline/script 字段已占用，写入节点用 write*。
  const workflow = new StateGraph(AgentState)
    .addNode("intake", createIntakeNode(deps))
    .addNode("discuss", createDiscussNode())
    .addNode("previewScript", createScriptPreviewNode(deps))
    .addNode("confirmBrief", createConfirmBriefNode())
    .addNode("writeOutline", createOutlineNode(deps))
    .addNode("confirmOutline", createConfirmOutlineNode())
    .addNode("writeScript", createScriptNode(deps))
    .addNode("split", createSplitNode(deps))
    .addNode("synth", createSynthNode(deps))
    .addNode("concat", createConcatNode(deps))
    .addNode("align", createAlignNode(deps))
    .addNode("shots", createShotsNode(deps))
    .addNode("scenes", createScenesNode(deps))
    .addNode("resolve", createResolveNode(deps))
    .addNode("validate", createValidateNode(deps))
    .addNode("render", createRenderNode(deps))
    .addEdge(START, "intake")
    .addConditionalEdges("intake", afterIntake, ["discuss", "previewScript", "confirmBrief", END])
    .addConditionalEdges("discuss", afterDiscuss, ["intake", "previewScript", "confirmBrief", END])
    .addConditionalEdges("previewScript", afterScriptPreview, ["confirmBrief", END])
    .addConditionalEdges("confirmBrief", afterConfirmBrief, ["writeOutline", "confirmBrief", END])
    .addConditionalEdges("writeOutline", afterOutline, ["confirmOutline", END])
    .addConditionalEdges("confirmOutline", afterConfirmOutline, ["writeScript", "writeOutline", END])
    .addConditionalEdges("writeScript", afterScript, ["split", END])
    .addConditionalEdges("split", afterSplit, ["synth", END])
    .addConditionalEdges("synth", afterSynth, ["concat", END])
    .addConditionalEdges("concat", afterConcat, ["align", END])
    .addConditionalEdges("align", afterAlign, ["shots", END])
    .addConditionalEdges("shots", afterShots, ["scenes", END])
    .addConditionalEdges("scenes", afterScenes, ["resolve", END])
    .addConditionalEdges("resolve", afterResolve, ["validate", END])
    .addConditionalEdges("validate", afterValidate, ["render", END])
    .addConditionalEdges("render", afterRender, [END]);

  return workflow.compile({ checkpointer: new MemorySaver() });
}

export type AgentGraph = ReturnType<typeof buildAgentGraph>;
