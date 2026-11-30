/**
 * 节点从闭包拿依赖；state 里只放可序列化数据。
 */

import type { CreditPricing, Ledger } from "./ledger/ledger.js";
import type { ChatModel } from "./llm/provider.js";
import type {
  CreativeBriefTool,
  RenderTool,
  TtsTool,
  VerifyTool,
} from "./tools/index.js";

export interface AgentTools {
  tts: TtsTool;
  render: RenderTool;
  verify: VerifyTool;
  goodVido: CreativeBriefTool;
}

export interface AgentDeps {
  model: ChatModel;
  ledger: Ledger;
  tools: AgentTools;
  creditPricing?: CreditPricing;
  now?: () => number;
}
