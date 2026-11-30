import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { ffmpegPath } from "./ffmpeg";

/**
 * 逐帧哈希（证明「同 props 两次渲染逐帧一致」）。
 *
 * Remotion 自带 ffmpeg 没编译 framemd5 复用器，所以把视频解成 PNG 流，
 * 在 Node 里按 PNG 块边界切帧，再对每帧字节做 sha256。
 * PNG 无损：字节相同 ⇔ 像素相同。
 */

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface FrameDigest {
  frames: number;
  hashes: string[];
  /** 所有帧哈希再哈希一遍，方便一眼比较。 */
  digest: string;
}

export async function frameDigest(file: string): Promise<FrameDigest> {
  const hashes: string[] = [];

  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      ffmpegPath(),
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        file,
        "-map",
        "0:v:0",
        "-vsync",
        "0",
        "-c:v",
        "png",
        "-f",
        "image2pipe",
        "-",
      ],
      { windowsHide: true },
    );

    let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    const stderr: Buffer[] = [];

    const drain = () => {
      for (;;) {
        if (buffer.length < 8) return;
        if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
          const found = buffer.indexOf(PNG_SIGNATURE);
          if (found < 0) {
            buffer = buffer.subarray(Math.max(0, buffer.length - 7));
            return;
          }
          buffer = buffer.subarray(found);
          continue;
        }

        let offset = 8;
        let end = -1;
        while (offset + 8 <= buffer.length) {
          const length = buffer.readUInt32BE(offset);
          const type = buffer.toString("latin1", offset + 4, offset + 8);
          const next = offset + 12 + length;
          if (next > buffer.length) break;
          offset = next;
          if (type === "IEND") {
            end = offset;
            break;
          }
        }
        if (end < 0) return;

        const frame = buffer.subarray(0, end);
        hashes.push(createHash("sha256").update(frame).digest("hex"));
        buffer = buffer.subarray(end);
      }
    };

    child.stdout.on("data", (chunk: Buffer) => {
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      drain();
    });
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(
          new Error(
            `逐帧解码失败（code=${code}）\n${Buffer.concat(stderr).toString("utf8").trim()}`,
          ),
        );
        return;
      }
      if (buffer.length > 0) {
        reject(new Error(`PNG 流结尾有 ${buffer.length} 字节残留，帧边界解析不完整`));
        return;
      }
      resolve();
    });
  });

  return {
    frames: hashes.length,
    hashes,
    digest: createHash("sha256").update(hashes.join("\n")).digest("hex"),
  };
}

export interface FrameComparison {
  equal: boolean;
  framesA: number;
  framesB: number;
  firstMismatch: number | null;
  equalFrames: number;
}

export function compareFrames(a: FrameDigest, b: FrameDigest): FrameComparison {
  const total = Math.min(a.frames, b.frames);
  let equalFrames = 0;
  let firstMismatch: number | null = null;
  for (let i = 0; i < total; i += 1) {
    if (a.hashes[i] === b.hashes[i]) equalFrames += 1;
    else if (firstMismatch === null) firstMismatch = i;
  }
  return {
    equal: a.frames === b.frames && firstMismatch === null,
    framesA: a.frames,
    framesB: b.frames,
    firstMismatch: firstMismatch ?? (a.frames === b.frames ? null : total),
    equalFrames,
  };
}
