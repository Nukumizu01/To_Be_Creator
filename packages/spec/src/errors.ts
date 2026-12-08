/**
 * 结构化错误：每条错误都带 jsonPath，前端可以直接定位到字段。
 *
 * jsonPath 形如 `$.chapters[0].shots[3].durationInFrames`。
 */

export type PathSegment = string | number;

/** 五条恒等式的编号（design §6.3 / T2 §7）。 */
export type IdentityNo = 1 | 2 | 3 | 4 | 5;

export function toJsonPath(path: readonly PathSegment[]): string {
  let out = "$";
  for (const segment of path) {
    if (typeof segment === "number") {
      out += `[${segment}]`;
    } else if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment)) {
      out += `.${segment}`;
    } else {
      out += `[${JSON.stringify(segment)}]`;
    }
  }
  return out;
}

export interface SpecIssue {
  /** 稳定机器码，例如 IDENTITY_3_FRAME_SUM / SCHEMA_INVALID_TYPE。 */
  code: string;
  /** 人话。包含 expected/actual，便于直接贴进日志。 */
  message: string;
  /** 结构化路径（相对 spec 根）。 */
  path: PathSegment[];
  /** 由 path 派生的 `$.a[0].b`，前端定位用。 */
  jsonPath: string;
  /** 若这条错误属于五条恒等式之一，标注编号。 */
  identity?: IdentityNo;
  expected?: number | string;
  actual?: number | string;
}

export type SpecErrorSource = "schema" | "invariant";

function summarize(issues: readonly SpecIssue[]): string {
  const head = issues
    .slice(0, 3)
    .map((issue) => `${issue.code} at ${issue.jsonPath}: ${issue.message}`)
    .join("; ");
  const rest = issues.length > 3 ? `; …共 ${issues.length} 条` : "";
  return `VideoSpec 校验失败（${issues.length} 条）：${head}${rest}`;
}

export class SpecValidationError extends Error {
  override readonly name = "SpecValidationError";
  readonly issues: readonly SpecIssue[];
  readonly source: SpecErrorSource | "mixed";

  constructor(issues: readonly SpecIssue[], source?: SpecErrorSource | "mixed") {
    super(summarize(issues));
    this.issues = Object.freeze([...issues]);
    const sources = new Set(this.issues.map((issue) => (issue.code.startsWith("SCHEMA_") ? "schema" : "invariant")));
    this.source = source ?? (sources.size > 1 ? "mixed" : (sources.values().next().value ?? "invariant"));
  }

  /** 所有出错的字段路径（去重后保持顺序），前端可批量高亮。 */
  get jsonPaths(): string[] {
    return [...new Set(this.issues.map((issue) => issue.jsonPath))];
  }

  toJSON(): { name: string; message: string; issues: readonly SpecIssue[] } {
    return { name: this.name, message: this.message, issues: this.issues };
  }
}

export type PatchErrorCode =
  | "PATCH_NOT_AN_ARRAY"
  | "PATCH_OP_UNSUPPORTED"
  | "PATCH_PATH_INVALID"
  | "PATCH_PATH_NOT_ALLOWED"
  | "PATCH_TARGET_NOT_FOUND"
  | "PATCH_INDEX_OUT_OF_RANGE"
  | "PATCH_REVISION_CONFLICT";

export class SpecPatchError extends Error {
  override readonly name = "SpecPatchError";
  readonly code: PatchErrorCode;
  readonly path?: string;

  constructor(code: PatchErrorCode, message: string, path?: string) {
    super(path === undefined ? message : `${message}（path=${path}）`);
    this.code = code;
    this.path = path;
  }
}

export type MigrationErrorCode = "MIGRATION_UNKNOWN_VERSION" | "MIGRATION_NOT_IMPLEMENTED" | "MIGRATION_BAD_INPUT";

export class SpecMigrationError extends Error {
  override readonly name = "SpecMigrationError";
  readonly code: MigrationErrorCode;
  readonly fromVersion?: string;
  readonly toVersion: string;

  constructor(code: MigrationErrorCode, message: string, toVersion: string, fromVersion?: string) {
    super(message);
    this.code = code;
    this.toVersion = toVersion;
    this.fromVersion = fromVersion;
  }
}
