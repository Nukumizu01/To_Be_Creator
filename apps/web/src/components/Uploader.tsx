/**
 * 素材上传：图片（参考 / 插图）、BGM、logo。
 *
 * 每类都必须先勾选“我有使用权”才允许上传（design §12）。
 * 校验在本地先做一遍（格式 / 体积），失败给出行内提示，不打服务端。
 */

import { useRef, useState } from "react";
import type { Asset, AssetKind, ImageUsage } from "../lib/contracts";
import { formatBytes } from "../lib/format";
import { Icon } from "./Icon";

const LIMITS: Record<AssetKind, { accept: string; maxBytes: number; label: string; hint: string }> = {
  image: { accept: "image/jpeg,image/png,image/webp", maxBytes: 10 * 1024 * 1024, label: "图片", hint: "JPG / PNG / WebP，单张 ≤10MB，单条 ≤20 张" },
  bgm: { accept: "audio/mpeg,audio/wav,audio/x-wav,audio/mp4", maxBytes: 20 * 1024 * 1024, label: "背景音乐", hint: "MP3 / WAV / M4A，≤20MB，自动循环到片长" },
  logo: { accept: "image/png,image/svg+xml,image/webp", maxBytes: 5 * 1024 * 1024, label: "Logo", hint: "PNG / SVG / WebP，≤5MB，可放片头、片尾或常驻水印" },
};

export function Uploader({
  assets,
  onUpload,
  onRemove,
}: {
  assets: Asset[];
  onUpload: (input: {
    kind: AssetKind;
    name: string;
    bytes: number;
    mimeType: string;
    authorized: boolean;
    usage?: ImageUsage;
    placement?: Asset["placement"];
    previewUrl?: string;
    file?: File;
  }) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
}) {
  const [authorized, setAuthorized] = useState<Record<AssetKind, boolean>>({ image: false, bgm: false, logo: false });
  const [usage, setUsage] = useState<ImageUsage>("illustration");
  const [placement, setPlacement] = useState<Asset["placement"]>("watermark");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<AssetKind | null>(null);

  const imageInput = useRef<HTMLInputElement | null>(null);
  const bgmInput = useRef<HTMLInputElement | null>(null);
  const logoInput = useRef<HTMLInputElement | null>(null);

  const inputs: Record<AssetKind, React.RefObject<HTMLInputElement | null>> = {
    image: imageInput,
    bgm: bgmInput,
    logo: logoInput,
  };

  const pick = (kind: AssetKind) => {
    setError(null);
    if (!authorized[kind]) {
      setError(`请先勾选「${LIMITS[kind].label}我有使用权」`);
      return;
    }
    inputs[kind].current?.click();
  };

  const handleFile = async (kind: AssetKind, file: File | undefined) => {
    if (!file) return;
    const limit = LIMITS[kind];
    if (file.size > limit.maxBytes) {
      setError(`${file.name} 超过 ${formatBytes(limit.maxBytes)}`);
      return;
    }
    if (!limit.accept.split(",").includes(file.type) && !(kind === "bgm" && file.type.startsWith("audio/"))) {
      setError(`${file.name} 的格式不在允许范围（${limit.hint}）`);
      return;
    }
    setBusy(kind);
    try {
      const previewUrl = kind === "image" || kind === "logo" ? URL.createObjectURL(file) : undefined;
      await onUpload({
        kind,
        name: file.name,
        bytes: file.size,
        mimeType: file.type,
        authorized: true,
        ...(kind === "image" ? { usage } : {}),
        ...(kind === "logo" ? { placement } : {}),
        ...(previewUrl ? { previewUrl } : {}),
        file,
      });
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "上传失败");
    } finally {
      setBusy(null);
    }
  };

  const grouped = (kind: AssetKind) => assets.filter((asset) => asset.kind === kind);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--sp-45)" }}>
      <div className="up-grid">
        {(["image", "bgm"] as AssetKind[]).map((kind) => (
          <div key={kind}>
            <button
              className={`drop ${busy === kind ? "is-over" : ""}`}
              onClick={() => pick(kind)}
              disabled={busy !== null}
              type="button"
            >
              <span className="up-thumb" style={{ width: 34, height: 34, borderRadius: "var(--r-sm)" }}>
                <Icon name={kind === "image" ? "image" : "music"} size={18} />
              </span>
              <strong>{busy === kind ? "上传中…" : `上传${LIMITS[kind].label}`}</strong>
              <span>{LIMITS[kind].hint}</span>
            </button>
            <input
              ref={inputs[kind]}
              type="file"
              accept={LIMITS[kind].accept}
              onChange={(event) => {
                void handleFile(kind, event.target.files?.[0]);
                event.target.value = "";
              }}
            />
            {kind === "image" ? (
              <div className="seg" style={{ marginTop: "var(--sp-2)", width: "100%" }}>
                <button className={usage === "illustration" ? "is-on" : ""} onClick={() => setUsage("illustration")}>
                  作为插图
                </button>
                <button className={usage === "reference" ? "is-on" : ""} onClick={() => setUsage("reference")}>
                  只作参考
                </button>
              </div>
            ) : null}
          </div>
        ))}

        <div>
          <button className={`drop ${busy === "logo" ? "is-over" : ""}`} onClick={() => pick("logo")} disabled={busy !== null} type="button">
            <span className="up-thumb" style={{ width: 34, height: 34, borderRadius: "var(--r-sm)" }}>
              <Icon name="layers" size={18} />
            </span>
            <strong>{busy === "logo" ? "上传中…" : "上传 Logo"}</strong>
            <span>{LIMITS.logo.hint}</span>
          </button>
          <input
            ref={inputs.logo}
            type="file"
            accept={LIMITS.logo.accept}
            onChange={(event) => {
              void handleFile("logo", event.target.files?.[0]);
              event.target.value = "";
            }}
          />
          <div className="seg" style={{ marginTop: "var(--sp-2)", width: "100%" }}>
            {(["intro", "outro", "watermark"] as const).map((value) => (
              <button key={value} className={placement === value ? "is-on" : ""} onClick={() => setPlacement(value)}>
                {value === "intro" ? "片头" : value === "outro" ? "片尾" : "常驻"}
              </button>
            ))}
          </div>
        </div>

        <div className="drop" style={{ cursor: "default", justifyContent: "flex-start", textAlign: "left" }}>
          <strong>授权说明</strong>
          <span>
            参考图只提取配色与构图，不入画；插图会出现在镜头里。
            <br />
            修图/修音的中间产物保留 7 天后清理。
          </span>
        </div>
      </div>

      <label className="agree-row">
        <input
          type="checkbox"
          className="check"
          checked={authorized.image && authorized.bgm && authorized.logo}
          onChange={(event) => {
            const next = event.target.checked;
            setAuthorized({ image: next, bgm: next, logo: next });
          }}
        />
        我确认以上图片、音乐与 Logo 均拥有使用权或已获得授权，并愿意为此承担相应责任。
      </label>

      {error ? <div className="banner-inline">{error}</div> : null}

      <div>
        {(["image", "bgm", "logo"] as AssetKind[]).map((kind) =>
          grouped(kind).length === 0 ? null : (
            <ul className="up-list" key={kind}>
              {grouped(kind).map((asset) => (
                <li className="up-item" key={asset.id}>
                  <span className="up-thumb">
                    {asset.previewUrl ? <img src={asset.previewUrl} alt="" /> : <Icon name={kind === "bgm" ? "music" : kind === "logo" ? "layers" : "image"} size={18} />}
                  </span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <b>{asset.name}</b>
                    <span>
                      {LIMITS[kind].label} · {formatBytes(asset.bytes)}
                      {asset.usage ? ` · ${asset.usage === "reference" ? "只作参考" : "作为插图"}` : ""}
                      {asset.placement ? ` · ${asset.placement === "intro" ? "片头" : asset.placement === "outro" ? "片尾" : "常驻水印"}` : ""}
                    </span>
                  </div>
                  <span className="tag mint">{asset.authorized ? "已授权" : "未授权"}</span>
                  <button className="up-remove" onClick={() => void onRemove(asset.id)} aria-label={`移除 ${asset.name}`}>
                    <Icon name="x" size={14} />
                  </button>
                </li>
              ))}
            </ul>
          ),
        )}
        {assets.length === 0 ? <p className="hint">还没有素材。上传后会出现在这里，并带上授权状态。</p> : null}
      </div>
    </div>
  );
}
