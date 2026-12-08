/**
 * 节点从闭包拿依赖；state 里只放可序列化的中间态。
 *
 * PCM 与最终 timed VideoSpec 不放进 LangGraph state：
 * - PCM 放在 pcmCache（按 specId::segmentId）
 * - timed spec 放在 validatedSpecs（只存 parseSpec 通过的对象）
 */

import type { Size, VideoSpec, Voice } from "@video/spec";import type { CreditPricing, Ledger } from "./ledger/ledger.js";
import type { ChatModel } from "./llm/provider.js";
import type {
  AlignTool,
  CreativeBriefTool,
  RenderTool,
  TtsTool,
  VerifyTool,
} from "./tools/index.js";

export interface AgentTools {
  tts: TtsTool;
  align: AlignTool;
  render: RenderTool;
  verify: VerifyTool;
  goodVido: CreativeBriefTool;
}

export interface AgentDeps {
  model: ChatModel;
  ledger: Ledger;
  tools: AgentTools;
  /** 中间产物 wav 的落盘根目录。 */
  assetDir: string;
  /** 一个视频只用一个 voice。 */
  voice: Voice;
  sampleRate: number;
  /** 输出画幅；不传按 9:16。 */
  size?: Size;
  pcmCache: Map<string, Int16Array>;
  validatedSpecs: Map<string, VideoSpec>;
  /** M1 E2E / demo：validate 后只保留 talking-card / keyword。 */
  m1Demo?: boolean;
  /** 正式 1，预览 0.5。 */
  renderScale?: number;
  creditPricing?: CreditPricing;
  now?: () => number;
}
