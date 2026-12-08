import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

/**
 * 本地资产 Provider v1（Phase 1-6）。
 *
 * - 内容寻址：id = `sha256:<64 hex>`，与 Spec 的 AssetIdSchema 一致；
 * - 落盘：<dir>/index.json + <dir>/files/<hex>.<ext>；
 * - license 是注册的硬前置：user-owned / cc0 / cc-by / licensed；
 * - 不联网、不调模型；只做本地登记、去重、解析。
 */

export const ASSET_LICENSE_TYPES = [
  "user-owned",
  "cc0",
  "cc-by",
  "licensed",
  "ai-generated",
] as const;
export type AssetLicenseType = (typeof ASSET_LICENSE_TYPES)[number];

export interface AssetLicense {
  type: AssetLicenseType;
  /** 授权来源 / 合同 / URL；licensed 必填。 */
  source?: string;
  /** 署名文本；cc-by 必填。 */
  attribution?: string;
}

/** AI 图 provenance：谁、什么模型、什么提示词、什么 seed。 */
export interface AssetProvenance {
  provider: string;
  model: string;
  prompt: string;
  negativePrompt?: string;
  seed: number;
  role: "hero" | "cover";
  shotId?: string;
  generatedAt: number;
}

export type AssetKind = "image" | "bgm" | "logo";

export interface Asset {
  id: string;
  kind: AssetKind;
  name: string;
  bytes: number;
  mimeType: string;
  ext: string;
  /** 资产文件的绝对路径。 */
  file: string;
  license: AssetLicense;
  /** AI 生成图必须记录来源；其他资产为空。 */
  provenance?: AssetProvenance;
  authorized: true;
  createdAt: number;
}

export type AssetErrorCode =
  | "ASSET_FILE_NOT_FOUND"
  | "ASSET_FILE_NOT_A_FILE"
  | "ASSET_KIND_UNSUPPORTED"
  | "ASSET_MIME_UNSUPPORTED"
  | "ASSET_TOO_LARGE"
  | "ASSET_LICENSE_INVALID"
  | "ASSET_ID_INVALID"
  | "ASSET_NOT_FOUND";

export class AssetError extends Error {
  override readonly name = "AssetError";
  readonly code: AssetErrorCode;

  constructor(code: AssetErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

interface IndexEntry {
  id: string;
  kind: AssetKind;
  name: string;
  bytes: number;
  mimeType: string;
  ext: string;
  relFile: string;
  license: AssetLicense;
  provenance?: AssetProvenance;
  createdAt: number;
}

interface IndexFile {
  version: 1;
  assets: IndexEntry[];
}

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
};

const KIND_RULES: Record<AssetKind, { mimes: string[]; maxBytes: number; label: string }> = {
  image: { mimes: ["image/png", "image/jpeg", "image/webp"], maxBytes: 20 * 1024 * 1024, label: "图片" },
  logo: { mimes: ["image/png", "image/svg+xml"], maxBytes: 5 * 1024 * 1024, label: "Logo" },
  bgm: { mimes: ["audio/wav", "audio/mpeg", "audio/mp4"], maxBytes: 50 * 1024 * 1024, label: "BGM" },
};

export interface RegisterAssetInput {
  file: string;
  kind: AssetKind;
  license: AssetLicense;
  provenance?: AssetProvenance;
  name?: string;
}

export interface RegisterAssetResult {
  asset: Asset;
  /** 同一内容重复登记时返回 true，不覆盖第一次的 license / 名称。 */
  deduped: boolean;
}

export interface AssetStoreOptions {
  dir: string;
  now?: () => number;
}

export class AssetStore {
  readonly dir: string;
  private readonly now: () => number;
  private readonly indexPath: string;
  private readonly filesDir: string;
  private entries = new Map<string, IndexEntry>();

  constructor(options: AssetStoreOptions) {
    this.dir = path.resolve(options.dir);
    this.now = options.now ?? Date.now;
    this.indexPath = path.join(this.dir, "index.json");
    this.filesDir = path.join(this.dir, "files");
    this.load();
  }

  list(): Asset[] {
    return [...this.entries.values()]
      .sort((left, right) => right.createdAt - left.createdAt)
      .map((entry) => this.toAsset(entry));
  }

  get(id: string): Asset | undefined {
    const entry = this.entries.get(id);
    return entry ? this.toAsset(entry) : undefined;
  }

  /** render / worker 的 AssetResolver：src 是 store 内的相对路径。 */
  resolve(id: string): { src: string; file: string } {
    const entry = this.entries.get(id);
    if (!entry) throw new AssetError("ASSET_NOT_FOUND", `没有登记 assetId ${id}`);
    return { src: `assets/${path.basename(entry.relFile)}`, file: path.join(this.dir, entry.relFile) };
  }

  register(input: RegisterAssetInput): RegisterAssetResult {
    const file = path.resolve(input.file);
    if (!existsSync(file)) throw new AssetError("ASSET_FILE_NOT_FOUND", `文件不存在：${file}`);
    if (!statSync(file).isFile()) throw new AssetError("ASSET_FILE_NOT_A_FILE", `不是文件：${file}`);

    const rule = KIND_RULES[input.kind];
    if (!rule) throw new AssetError("ASSET_KIND_UNSUPPORTED", `不支持的 kind：${String(input.kind)}`);

    const ext = path.extname(file).toLowerCase();
    const mimeType = MIME_BY_EXT[ext];
    if (!mimeType || !rule.mimes.includes(mimeType)) {
      throw new AssetError(
        "ASSET_MIME_UNSUPPORTED",
        `${rule.label}只接受 ${rule.mimes.join(" / ")}，实际 ${ext || "无扩展名"}`,
      );
    }

    const bytes = statSync(file).size;
    if (bytes > rule.maxBytes) {
      throw new AssetError(
        "ASSET_TOO_LARGE",
        `${rule.label}最大 ${Math.round(rule.maxBytes / 1024 / 1024)}MB，实际 ${(
          bytes / 1024 / 1024
        ).toFixed(1)}MB`,
      );
    }

    validateLicense(input.license);
    if (input.license.type === "ai-generated") validateProvenance(input.provenance);

    const content = readFileSync(file);
    const hex = createHash("sha256").update(content).digest("hex");
    const id = `sha256:${hex}`;
    const existing = this.entries.get(id);
    if (existing) return { asset: this.toAsset(existing), deduped: true };

    const relFile = path.join("files", `${hex}${ext}`);
    const target = path.join(this.dir, relFile);
    mkdirSync(this.filesDir, { recursive: true });
    if (!existsSync(target)) copyFileSync(file, target);

    const entry: IndexEntry = {
      id,
      kind: input.kind,
      name: input.name?.trim() || path.basename(file),
      bytes,
      mimeType,
      ext,
      relFile,
      license: normalizeLicense(input.license),
      ...(input.provenance ? { provenance: { ...input.provenance } } : {}),
      createdAt: this.now(),
    };
    this.entries.set(id, entry);
    this.save();
    return { asset: this.toAsset(entry), deduped: false };
  }

  private load(): void {
    if (!existsSync(this.indexPath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.indexPath, "utf8")) as IndexFile;
      if (parsed.version !== 1 || !Array.isArray(parsed.assets)) return;
      for (const entry of parsed.assets) {
        if (typeof entry.id === "string" && entry.id.startsWith("sha256:")) {
          this.entries.set(entry.id, entry);
        }
      }
    } catch {
      // 坏索引不阻塞启动；下一次 register 会重建。
      this.entries.clear();
    }
  }

  private save(): void {
    mkdirSync(this.dir, { recursive: true });
    const payload: IndexFile = {
      version: 1,
      assets: [...this.entries.values()].sort((left, right) => left.createdAt - right.createdAt),
    };
    const tmp = `${this.indexPath}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    renameSync(tmp, this.indexPath);
  }

  private toAsset(entry: IndexEntry): Asset {
    return {
      id: entry.id,
      kind: entry.kind,
      name: entry.name,
      bytes: entry.bytes,
      mimeType: entry.mimeType,
      ext: entry.ext,
      file: path.join(this.dir, entry.relFile),
      license: { ...entry.license },
      ...(entry.provenance ? { provenance: { ...entry.provenance } } : {}),
      authorized: true,
      createdAt: entry.createdAt,
    };
  }
}

function normalizeLicense(license: AssetLicense): AssetLicense {
  return {
    type: license.type,
    ...(license.source?.trim() ? { source: license.source.trim() } : {}),
    ...(license.attribution?.trim() ? { attribution: license.attribution.trim() } : {}),
  };
}

export function validateLicense(license: AssetLicense | undefined): void {
  if (!license || !ASSET_LICENSE_TYPES.includes(license.type)) {
    throw new AssetError(
      "ASSET_LICENSE_INVALID",
      `license.type 必须是 ${ASSET_LICENSE_TYPES.join(" / ")}`,
    );
  }
  if (license.type === "licensed" && !license.source?.trim()) {
    throw new AssetError("ASSET_LICENSE_INVALID", "licensed 必须填 license.source（合同 / URL）");
  }
  if (license.type === "cc-by" && !license.attribution?.trim()) {
    throw new AssetError("ASSET_LICENSE_INVALID", "cc-by 必须填 license.attribution（署名）");
  }
  if (license.type === "ai-generated" && !license.source?.trim()) {
    throw new AssetError("ASSET_LICENSE_INVALID", "ai-generated 必须填 license.source（provider/model）");
  }
}

export function validateProvenance(provenance: AssetProvenance | undefined): void {
  if (
    !provenance ||
    !provenance.provider?.trim() ||
    !provenance.model?.trim() ||
    !provenance.prompt?.trim() ||
    !Number.isInteger(provenance.seed) ||
    (provenance.role !== "hero" && provenance.role !== "cover") ||
    !Number.isFinite(provenance.generatedAt)
  ) {
    throw new AssetError(
      "ASSET_LICENSE_INVALID",
      "AI 图必须带 provenance：provider / model / prompt / seed / role / generatedAt",
    );
  }
}
