/**
 * 最小 XML 读取器：只解析 ListObjectsV2 的响应，不引 XML 依赖。
 * 只做"取标签文本"，不构建 DOM —— 契约是 S3 兼容接口的固定结构。
 */

export interface ListedObject {
  key: string;
  size: number;
  etag: string;
  lastModified: number;
}

export interface ListObjectsV2Result {
  objects: ListedObject[];
  truncated: boolean;
  nextToken?: string;
}

export function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&");
}

function tag(body: string, name: string): string | undefined {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(body);
  return match ? decodeXmlEntities(match[1]!) : undefined;
}

export function parseListObjectsV2(xml: string): ListObjectsV2Result {
  const objects: ListedObject[] = [];
  const contentsRe = /<Contents>([\s\S]*?)<\/Contents>/g;
  let match: RegExpExecArray | null;
  while ((match = contentsRe.exec(xml)) !== null) {
    const block = match[1]!;
    const key = tag(block, "Key");
    if (key === undefined) continue;
    objects.push({
      key,
      size: Number(tag(block, "Size") ?? "0"),
      etag: (tag(block, "ETag") ?? "").replace(/^"|"$/g, ""),
      lastModified: Date.parse(tag(block, "LastModified") ?? "") || 0,
    });
  }
  const truncated = (tag(xml, "IsTruncated") ?? "false").toLowerCase() === "true";
  const nextToken = tag(xml, "NextContinuationToken");
  return { objects, truncated, ...(nextToken ? { nextToken } : {}) };
}
