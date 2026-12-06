/**
 * Skill registry（M1）：
 * - `skill.list` 只读 frontmatter，返回一行索引；
 * - `skill.load` 加载整份 Markdown；
 * - `skill.read` 只取一个 section（渐进披露）。
 *
 * 不引入 YAML 依赖：frontmatter 只支持本文件需要的标量 / 行内数组 / `-` 列表。
 */

import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { toolError } from "./errors.js";

export interface SkillMetadata {
  name: string;
  version: string;
  status: "draft" | "active" | "deprecated";
  description: string;
  triggers: string[];
  requires?: string[];
  stages: string[];
  gates: string[];
  maxContextTokens: number;
  compatible: string;
  owner: string;
  updatedAt: string;
}

export interface SkillIndexEntry extends SkillMetadata {
  path: string;
}

export interface LoadedSkill {
  meta: SkillMetadata;
  content: string;
  tokensEstimate: number;
  warnings: string[];
}

export interface SkillRegistryOptions {
  dir?: string;
}

const REQUIRED_FIELDS = [
  "name",
  "version",
  "status",
  "description",
  "triggers",
  "stages",
  "gates",
  "maxContextTokens",
  "compatible",
  "owner",
  "updatedAt",
] as const;

function defaultSkillsDir(): string {
  return fileURLToPath(new URL("../../skills/", import.meta.url));
}

function estimateTokens(text: string): number {
  // 中文约 1 字 ≈ 1 token 的保守估算；英文/JSON 约 4 字符 1 token。
  let tokens = 0;
  for (const char of text) {
    tokens += /[\u4e00-\u9fff]/u.test(char) ? 1 : 0.25;
  }
  return Math.ceil(tokens);
}

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseArray(value: string): string[] {
  const trimmed = value.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (inner.length === 0) return [];
    return inner.split(",").map((item) => stripQuotes(item)).filter(Boolean);
  }
  return trimmed.length > 0 ? [stripQuotes(trimmed)] : [];
}

interface ParsedFrontmatter {
  meta: Record<string, string | string[]>;
  body: string;
}

function parseFrontmatter(text: string): ParsedFrontmatter {
  const normalized = text.replace(/\r\n/gu, "\n");
  if (!normalized.startsWith("---\n")) {
    throw toolError({
      code: "PRECONDITION_FAILED",
      message: "Skill 缺少 YAML frontmatter",
      path: "skill.frontmatter",
      expected: "文件以 --- 开头",
      actual: "未找到 frontmatter",
      suggestion: "补 frontmatter 或检查文件编码",
      nextActions: ["修复 Skill 文件"],
    });
  }
  const end = normalized.indexOf("\n---\n", 4);
  if (end < 0) {
    throw toolError({
      code: "PRECONDITION_FAILED",
      message: "Skill frontmatter 没有闭合",
      path: "skill.frontmatter",
      expected: "存在结束的 ---",
      actual: "未找到",
      suggestion: "补结束分隔线",
      nextActions: ["修复 Skill 文件"],
    });
  }

  const header = normalized.slice(4, end);
  const body = normalized.slice(end + 5);
  const meta: Record<string, string | string[]> = {};
  let currentListKey: string | null = null;

  for (const rawLine of header.split("\n")) {
    if (rawLine.trim().length === 0) continue;
    const listItem = /^\s+-\s+(.*)$/u.exec(rawLine);
    if (listItem && currentListKey) {
      const existing = meta[currentListKey];
      const list = Array.isArray(existing) ? existing : [];
      list.push(stripQuotes(listItem[1] ?? ""));
      meta[currentListKey] = list;
      continue;
    }
    const pair = /^([A-Za-z][A-Za-z0-9_]*):\s*(.*)$/u.exec(rawLine);
    if (!pair) continue;
    const key = pair[1]!;
    const value = (pair[2] ?? "").trim();
    if (value.length === 0) {
      currentListKey = key;
      meta[key] = [];
    } else {
      currentListKey = null;
      meta[key] = value.startsWith("[") ? parseArray(value) : stripQuotes(value);
    }
  }

  return { meta, body };
}

function asString(meta: Record<string, string | string[]>, key: string): string {
  const value = meta[key];
  return typeof value === "string" ? value : Array.isArray(value) ? value.join(", ") : "";
}

function asList(meta: Record<string, string | string[]>, key: string): string[] {
  const value = meta[key];
  if (Array.isArray(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    return value.split(",").map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

function toMetadata(meta: Record<string, string | string[]>): SkillMetadata {
  const missing = REQUIRED_FIELDS.filter((field) => {
    const value = meta[field];
    if (Array.isArray(value)) return value.length === 0;
    return typeof value !== "string" || value.trim().length === 0;
  });
  if (missing.length > 0) {
    throw toolError({
      code: "PRECONDITION_FAILED",
      message: `Skill frontmatter 缺少字段：${missing.join(", ")}`,
      path: "skill.frontmatter",
      expected: REQUIRED_FIELDS.join(", "),
      actual: missing.join(", "),
      suggestion: "补全 frontmatter",
      nextActions: ["修复 Skill 文件"],
    });
  }
  const status = asString(meta, "status");
  if (status !== "draft" && status !== "active" && status !== "deprecated") {
    throw toolError({
      code: "PRECONDITION_FAILED",
      message: `Skill status 非法：${status}`,
      path: "skill.status",
      expected: "draft / active / deprecated",
      actual: status,
      suggestion: "改成合法状态",
      nextActions: ["修复 Skill 文件"],
    });
  }
  return {
    name: asString(meta, "name"),
    version: asString(meta, "version"),
    status,
    description: asString(meta, "description"),
    triggers: asList(meta, "triggers"),
    requires: asList(meta, "requires"),
    stages: asList(meta, "stages"),
    gates: asList(meta, "gates"),
    maxContextTokens: Number(asString(meta, "maxContextTokens")) || 3000,
    compatible: asString(meta, "compatible"),
    owner: asString(meta, "owner"),
    updatedAt: asString(meta, "updatedAt"),
  };
}

export class SkillRegistry {
  readonly dir: string;
  private readonly cache = new Map<string, { meta: SkillMetadata; body: string; content: string; path: string }>();
  private names: Promise<string[]> | null = null;

  constructor(options: SkillRegistryOptions = {}) {
    this.dir = resolve(options.dir ?? defaultSkillsDir());
  }

  async list(): Promise<SkillIndexEntry[]> {
    const files = await this.files();
    const entries: SkillIndexEntry[] = [];
    for (const name of files) {
      const loaded = await this.readSkill(name);
      entries.push({ ...loaded.meta, path: loaded.path });
    }
    return entries.sort((left, right) => left.name.localeCompare(right.name));
  }

  async load(name: string): Promise<LoadedSkill> {
    const skill = await this.readSkill(name);
    const tokensEstimate = estimateTokens(skill.content);
    const warnings: string[] = [];
    if (tokensEstimate > skill.meta.maxContextTokens) {
      warnings.push(
        `Skill ${name} 约 ${tokensEstimate} tokens，超过 maxContextTokens=${skill.meta.maxContextTokens}；请用 skill.read 取切片`,
      );
    }
    return { meta: skill.meta, content: skill.content, tokensEstimate, warnings };
  }

  async read(name: string, section: string): Promise<{ meta: SkillMetadata; section: string; content: string; tokensEstimate: number }> {
    const skill = await this.readSkill(name);
    const sections = splitSections(skill.body);
    const wanted = normalizeSection(section);
    const match = sections.find(
      (item) => normalizeSection(item.title).includes(wanted) || wanted.includes(normalizeSection(item.title)),
    );
    if (!match) {
      throw toolError({
        code: "PRECONDITION_FAILED",
        message: `Skill ${name} 没有 section：${section}`,
        path: `skill.${name}.${section}`,
        expected: `可用 section：${sections.map((item) => item.title).join(" / ")}`,
        actual: section,
        suggestion: "用 skill.list / skill.load 查看可用 section",
        nextActions: ["skill.load 查看目录"],
      });
    }
    return {
      meta: skill.meta,
      section: match.title,
      content: `## ${match.title}\n\n${match.content}`.trim(),
      tokensEstimate: estimateTokens(match.content),
    };
  }

  async has(name: string): Promise<boolean> {
    try {
      await this.readSkill(name);
      return true;
    } catch {
      return false;
    }
  }

  private async files(): Promise<string[]> {
    if (!this.names) {
      this.names = (async () => {
        const entries = await readdir(this.dir, { withFileTypes: true });
        return entries
          .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
          .map((entry) => entry.name.slice(0, -3))
          .filter((name) => /^[a-z0-9-]+$/u.test(name))
          .sort();
      })();
    }
    return this.names;
  }

  private async readSkill(name: string): Promise<{
    meta: SkillMetadata;
    body: string;
    content: string;
    path: string;
  }> {
    if (!/^[a-z0-9-]+$/u.test(name)) {
      throw toolError({
        code: "PRECONDITION_FAILED",
        message: `非法 Skill 名：${name}`,
        path: "skill.name",
        expected: "kebab-case",
        actual: name,
        suggestion: "使用小写字母、数字与连字符",
        nextActions: ["skill.list 查看可用 Skill"],
      });
    }
    const cached = this.cache.get(name);
    if (cached) return cached;

    const filePath = join(this.dir, `${name}.md`);
    let content: string;
    try {
      content = await readFile(filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw toolError({
          code: "PRECONDITION_FAILED",
          message: `Skill 不存在：${name}`,
          path: filePath,
          expected: "已注册的 Skill",
          actual: "未找到",
          suggestion: "用 skill.list 查看可用 Skill",
          nextActions: ["skill.list"],
        });
      }
      throw error;
    }

    const parsed = parseFrontmatter(content);
    const meta = toMetadata(parsed.meta);
    if (meta.name !== name) {
      throw toolError({
        code: "PRECONDITION_FAILED",
        message: `Skill 名与文件名不一致：frontmatter=${meta.name}，文件=${name}`,
        path: filePath,
        expected: name,
        actual: meta.name,
        suggestion: "统一 frontmatter.name 与文件名",
        nextActions: ["修复 Skill 文件"],
      });
    }
    const loaded = { meta, body: parsed.body, content, path: filePath };
    this.cache.set(name, loaded);
    return loaded;
  }
}

function normalizeSection(value: string): string {
  const aliases: Record<string, string> = {
    examples: "完整示例",
    example: "完整示例",
    tools: "工具速查",
    tool: "工具速查",
    workflow: "工作流",
    gates: "质量门槛",
    failures: "失败playbook",
  };
  const trimmed = value.trim().toLowerCase();
  return aliases[trimmed] ?? trimmed;
}

function splitSections(body: string): Array<{ title: string; content: string }> {
  const lines = body.replace(/\r\n/gu, "\n").split("\n");
  const sections: Array<{ title: string; content: string[] }> = [];
  let current: { title: string; content: string[] } | null = null;
  for (const line of lines) {
    const heading = /^##\s+(.+)$/u.exec(line);
    if (heading) {
      if (current) sections.push(current);
      current = { title: heading[1]!.trim(), content: [] };
    } else if (current) {
      current.content.push(line);
    }
  }
  if (current) sections.push(current);
  return sections.map((section) => ({ title: section.title, content: section.content.join("\n").trim() }));
}
