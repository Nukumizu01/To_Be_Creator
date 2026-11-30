"""验收：跑真实音频，检查单调 / 覆盖 / 段首贴齐 / 命中率 / 90s 耗时。

  python -m scripts.acceptance

输出：
  out/align.report.json        3 段验收的逐段命中率与 estimated 数量
  out/align.3seg.json          3 段 words
  out/align.90s.report.json    90s 性能轨报告
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

from align.text import spoken_text
from align.timing import ms_to_sample

HERE = Path(__file__).resolve().parents[1]
OUT = HERE / "out"
# 报告默认落 out/（已 gitignore）；原始 JSON 作为 CI artifact / PR 附件，不入库。
DEFAULT_REPORT = OUT / "align.report.json"
DEFAULT_REPORT_90S = OUT / "align.90s.report.json"


def run_cli(wav: Path, segments: Path, out_json: Path, report: Path) -> tuple[dict[str, Any], float]:
    cmd = [
        sys.executable,
        "-m",
        "align.cli",
        "--wav",
        str(wav),
        "--segments",
        str(segments),
        "--out",
        str(out_json),
        "--report",
        str(report),
    ]
    t0 = time.perf_counter()
    proc = subprocess.run(cmd, cwd=str(HERE), capture_output=True, text=True, encoding="utf-8")
    wall = time.perf_counter() - t0
    if proc.returncode >= 2 or not out_json.exists():
        print(proc.stdout, file=sys.stderr)
        print(proc.stderr, file=sys.stderr)
        raise SystemExit(f"CLI 失败 (exit={proc.returncode})")
    result = json.loads(out_json.read_text(encoding="utf-8"))
    if not result.get("ok"):
        raise SystemExit(f"对齐失败: {json.dumps(result.get('error'), ensure_ascii=False)}")
    return result, wall


def validate(result: dict[str, Any], meta: dict[str, Any]) -> list[str]:
    problems: list[str] = []
    words = result["words"]
    sr = result["sampleRate"]
    segs = {s["id"]: s for s in meta["segments"]}

    if not words:
        return ["words 为空"]

    # 1) 全局单调不重叠
    for i in range(1, len(words)):
        if words[i]["startSample"] < words[i - 1]["endSample"]:
            problems.append(
                f"词 {i} 重叠：{words[i]['t']} start={words[i]['startSample']} < prev end={words[i - 1]['endSample']}"
            )
            break

    # 2) 每段覆盖完整 + 文本一致 + 落在段窗口
    by_seg: dict[str, list[dict[str, Any]]] = {}
    for word in words:
        by_seg.setdefault(word["segId"], []).append(word)
    for seg_id, seg in segs.items():
        got = by_seg.get(seg_id, [])
        expected_text = spoken_text(seg["text"])
        if not got:
            problems.append(f"{seg_id} 没有任何词")
            continue
        if "".join(w["t"] for w in got) != expected_text:
            problems.append(f"{seg_id} 文本不一致：期望 {expected_text}，实际 {''.join(w['t'] for w in got)}")
        start = seg.get("startSample", ms_to_sample(seg["startMs"], sr))
        end = seg.get("endSample", ms_to_sample(seg["endMs"], sr))
        for word in got:
            if word["startSample"] < start or word["endSample"] > end:
                problems.append(f"{seg_id} 字 {word['t']} 越出段窗口")
                break
        if got and got[0]["startSample"] != start:
            problems.append(f"{seg_id} 首字没有贴段首：{got[0]['startSample']} != {start}")

    first_seg = meta["segments"][0]
    last_seg = meta["segments"][-1]
    if words[0]["startSample"] != first_seg.get("startSample", ms_to_sample(first_seg["startMs"], sr)):
        problems.append("整轨首字没有从段首开始")
    if words[-1]["endSample"] != last_seg.get("endSample", ms_to_sample(last_seg["endMs"], sr)):
        problems.append("末字没有到整轨结尾")

    # 3) 报告自洽
    checks = result.get("checks", {})
    for key in ("wordsMonotonic", "coverageComplete", "firstWordAtSegmentStart", "lastWordAtSegmentEnd"):
        if checks.get(key) is not True:
            problems.append(f"checks.{key} != true")
    return problems


def summarize(result: dict[str, Any], wall: float) -> None:
    print(
        f"  wall {wall:.1f}s | 推理 {result['elapsedMs'] / 1000:.1f}s | "
        f"{result['durationMs'] / 1000:.1f}s 音频 | {len(result['words'])} 字"
    )
    for seg in result["segments"]:
        if seg.get("failed"):
            print(f"  {seg['id']}  FAILED  {seg.get('errorCode')}")
            continue
        print(
            f"  {seg['id']}  hit {seg['hitRate'] * 100:5.1f}%  "
            f"({seg['measured']}/{seg['words']})  est {seg['estimated']:2d}  "
            f"meanScore {seg['meanScore']:.2f}  {seg['elapsedMs']}ms  "
            f"{' '.join(seg['warnings']) or '-'}"
        )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--skip-build", action="store_true")
    args = parser.parse_args()

    if not args.skip_build:
        subprocess.run(
            [sys.executable, "-m", "scripts.build_fixture"], cwd=str(HERE), check=True
        )

    wav3 = OUT / "acceptance_3seg.wav"
    seg3 = OUT / "acceptance_3seg.segments.json"
    wav90 = OUT / "acceptance_90s.wav"
    seg90 = OUT / "acceptance_90s.segments.json"
    for path in (wav3, seg3, wav90, seg90):
        if not path.exists():
            raise SystemExit(f"缺少素材：{path}（先跑 python -m scripts.build_fixture）")

    print("== 3 段真实音频 ==")
    # 报告属于验收产物：默认落 out/（gitignore），不进 git、不带绝对路径入库。
    r3, wall3 = run_cli(wav3, seg3, OUT / "align.3seg.json", DEFAULT_REPORT)
    summarize(r3, wall3)
    problems = validate(r3, json.loads(seg3.read_text(encoding="utf-8")))

    print("== 90s 性能 ==")
    r90, wall90 = run_cli(wav90, seg90, OUT / "align.90s.json", DEFAULT_REPORT_90S)
    summarize(r90, wall90)
    problems += validate(r90, json.loads(seg90.read_text(encoding="utf-8")))

    print()
    if problems:
        print("FAILED:")
        for p in problems:
            print("  -", p)
        return 1
    print(f"ALL GREEN. 90s 推理 {r90['elapsedMs'] / 1000:.1f}s (预算 60s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
