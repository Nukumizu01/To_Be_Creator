import path from "node:path";
import { AssetError, AssetStore, ASSET_LICENSE_TYPES, type AssetKind, type AssetLicenseType } from "../src/assets/index.js";

/**
 * 本地资产库 CLI（Phase 1-6）：
 *   pnpm --filter @video/agent assets -- list
 *   pnpm --filter @video/agent assets -- register --file cover.png --kind image --license user-owned
 *   pnpm --filter @video/agent assets -- register --file bgm.wav --kind bgm --license licensed --source https://...
 *
 * 目录：AGENT_ASSET_DIR，缺省 <cwd>/.data/assets。
 */

function arg(name: string, fallback = ""): string {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return fallback;
  const value = process.argv[index + 1];
  return value !== undefined && !value.startsWith("--") ? value : fallback;
}

const command = process.argv[2] ?? "list";
const dir = path.resolve(process.env["AGENT_ASSET_DIR"] ?? path.join(process.cwd(), ".data", "assets"));
const store = new AssetStore({ dir });

function isKind(value: string): value is AssetKind {
  return value === "image" || value === "bgm" || value === "logo";
}

function isLicense(value: string): value is AssetLicenseType {
  return (ASSET_LICENSE_TYPES as readonly string[]).includes(value);
}

if (command === "list") {
  const assets = store.list();
  if (assets.length === 0) {
    console.log(`no assets in ${dir}`);
  } else {
    for (const asset of assets) {
      console.log(
        `${asset.id}  ${asset.kind.padEnd(5)}  ${String(asset.bytes).padStart(9)}B  ${asset.license.type.padEnd(9)}  ${asset.name}`,
      );
    }
  }
} else if (command === "register") {
  const file = arg("file");
  const kind = arg("kind");
  const licenseType = arg("license");
  if (!file) throw new Error("缺少 --file");
  if (!isKind(kind)) throw new Error("--kind 必须是 image / bgm / logo");
  if (!isLicense(licenseType)) throw new Error(`--license 必须是 ${ASSET_LICENSE_TYPES.join(" / ")}`);
  try {
    const result = store.register({
      file: path.resolve(file),
      kind,
      license: {
        type: licenseType,
        ...(arg("source") ? { source: arg("source") } : {}),
        ...(arg("attribution") ? { attribution: arg("attribution") } : {}),
      },
      ...(arg("name") ? { name: arg("name") } : {}),
    });
    console.log(`${result.deduped ? "exists" : "registered"} ${result.asset.id}  ${result.asset.name}`);
    console.log(`file: ${result.asset.file}`);
  } catch (error) {
    if (error instanceof AssetError) {
      console.error(`${error.code}: ${error.message}`);
      process.exitCode = 1;
    } else {
      throw error;
    }
  }
} else {
  console.error(`未知命令：${command}（list / register）`);
  process.exitCode = 1;
}
