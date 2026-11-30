/**
 * good-vido 创作契约工具（design §3.2）。
 *
 * outline 节点先拿“三层时间轴 / ASL / 常见死法”，再让模型在这个约束下分节。
 * 这里只留接口 + fake；真实现由 MCP client 接入。
 */

import { allocateDurations } from "../lib/outline.js";

export interface CreativeContractLayer {
  fromSec: number;
  toSec: number;
  focus: string;
}

export interface CreativeContract {
  durationSec: number;
  layers: CreativeContractLayer[];
  /** 平均镜头长度建议（秒）。 */
  aslSec: number;
  commonFailures: string[];
}

export interface CreativeBriefRequest {
  intent: string;
  durationSec: number;
  platform?: string;
}

export interface CreativeBriefTool {
  brief(request: CreativeBriefRequest): Promise<CreativeContract>;
}

export class FakeCreativeBriefTool implements CreativeBriefTool {
  calls = 0;

  async brief(request: CreativeBriefRequest): Promise<CreativeContract> {
    this.calls += 1;
    const [open, body, close] = allocateDurations([20, 60, 20], request.durationSec);
    return {
      durationSec: request.durationSec,
      layers: [
        { fromSec: 0, toSec: open!, focus: "开场就给出反常识结论或具体问题" },
        { fromSec: open!, toSec: open! + body!, focus: "逐层解释机制，每节只推进一个信息增量" },
        { fromSec: open! + body!, toSec: request.durationSec, focus: "收束到可执行的结论或下次观察方法" },
      ],
      aslSec: 2.5,
      commonFailures: [
        "开场铺陈太久，前几秒没有主题",
        "一节的要点过多，口播跟不上画面",
        "结尾没有可截图的结论帧",
      ],
    };
  }
}
