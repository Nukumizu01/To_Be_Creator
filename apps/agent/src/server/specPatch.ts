import {
  applyPatch,
  SpecPatchError,
  SpecValidationError,
  type SpecPatch,
  type VideoSpec,
} from "@video/spec";

/**
 * PATCH /threads/:id/spec 的业务边界：
 * - 没有 timed Spec → 409 SPEC_NOT_READY
 * - patch 不是数组 / expectRevision 非法 → 400
 * - revision 不匹配 → 409 PATCH_REVISION_CONFLICT
 * - 其它 patch / 校验失败 → 400
 */
export class SpecPatchHttpError extends Error {
  override readonly name = "SpecPatchHttpError";
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface SpecPatchRequest {
  patch?: unknown;
  expectRevision?: unknown;
}

export function applySpecPatch(
  spec: VideoSpec | null,
  body: SpecPatchRequest,
): { spec: VideoSpec; revision: number } {
  if (!spec) {
    throw new SpecPatchHttpError(409, "SPEC_NOT_READY", "当前会话还没有 timed Spec，无法 patch");
  }
  if (!Array.isArray(body.patch)) {
    throw new SpecPatchHttpError(400, "PATCH_REQUIRED", "patch 必须是数组");
  }
  let expectRevision: number | undefined;
  if (body.expectRevision !== undefined) {
    if (
      typeof body.expectRevision !== "number" ||
      !Number.isInteger(body.expectRevision) ||
      body.expectRevision < 1
    ) {
      throw new SpecPatchHttpError(400, "EXPECT_REVISION_INVALID", "expectRevision 必须是正整数");
    }
    expectRevision = body.expectRevision;
  }

  try {
    const next = applyPatch(
      spec,
      body.patch as SpecPatch,
      expectRevision === undefined ? {} : { expectRevision },
    );
    return { spec: next, revision: next.revision };
  } catch (error) {
    if (error instanceof SpecPatchError) {
      const status = error.code === "PATCH_REVISION_CONFLICT" ? 409 : 400;
      throw new SpecPatchHttpError(status, error.code, error.message);
    }
    if (error instanceof SpecValidationError) {
      throw new SpecPatchHttpError(400, "SPEC_INVALID", error.message);
    }
    throw error;
  }
}
