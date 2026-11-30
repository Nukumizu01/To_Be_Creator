/** 对外标签：后端字段（node / severity / recipe）不直接出现在界面上。 */

import type { Recipe, StageId, VerifyIssue } from "./contracts";

export const STAGE_LABEL: Record<StageId, string> = {
  understand: "理解需求",
  outline: "列大纲",
  script: "写旁白",
  shots: "排分镜",
  review: "机检与评审",
  fix: "定点修复",
};

export const SEVERITY_LABEL: Record<VerifyIssue["severity"], string> = {
  error: "阻断",
  warn: "提醒",
  info: "参考",
};

export const SEVERITY_TAG: Record<VerifyIssue["severity"], string> = {
  error: "rose",
  warn: "amber",
  info: "sky",
};

export const RECIPE_LABEL: Record<Recipe, string> = {
  "talking-card": "口播大字",
  keyword: "关键词",
  "data-viz": "数据图",
  "code-demo": "代码演示",
};
