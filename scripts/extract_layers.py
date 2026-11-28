#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
AeroFlow Sky — 从完整 AFLW 切出分层文件
==========================================

为什么需要
----------
完整风场文件 3.34 MB（5 时效 × 3 层 × 121×241 RGBA float16），是首屏
最大的单项成本。而首屏其实只需要「当前层」——三层里的任意一层约 1.11 MB。

原本的计划是用 HTTP Range 只取一帧（228 KB），但实测 Cloudflare Pages
的静态资源**不支持 Range**：带 `Range: bytes=0-7` 仍然返回 200 + 全量。
所以改成把每一层切成独立文件，前端按需加载。

产出
----
    wind-...-200hPa.bin
    wind-...-250hPa.bin
    wind-...-300hPa.bin
并更新 wind-manifest.json 的 `layers` 字段（version → 2）。

每个分层文件的 header 里 `levels` 只保留自己那一层，`layout` 为
「step-major, then lat, then lon」，所以前端可以按层的 stride 直接解析，
不需要知道全局的层序。

用法
----
    python scripts/extract_layers.py
    python scripts/extract_layers.py --dry-run
"""

from __future__ import annotations

import argparse
import json
import os
import sys

import numpy as np


def read_aflw(path: str) -> tuple[dict, np.ndarray]:
    with open(path, "rb") as f:
        raw = f.read()
    if raw[:4] != b"AFLW":
        raise ValueError(f"{path} 不是 AFLW 文件")
    hdr_len = int.from_bytes(raw[4:8], "little")
    header = json.loads(raw[8 : 8 + hdr_len].decode("utf-8"))
    payload = np.frombuffer(raw, dtype="<f2", offset=8 + hdr_len)
    return header, payload


def write_aflw(path: str, header: dict, payload: np.ndarray) -> int:
    h = json.dumps(header, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    with open(path, "wb") as f:
        f.write(b"AFLW")
        f.write(len(h).to_bytes(4, "little"))
        f.write(h)
        f.write(payload.astype("<f2").tobytes())
    return os.path.getsize(path)


def main() -> int:
    ap = argparse.ArgumentParser(description="把完整 AFLW 切成每层一个文件")
    ap.add_argument("--dir", default=None, help="包含 wind-manifest.json 的目录")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    data_dir = args.dir or os.path.join(root, "public", "data")
    manifest_path = os.path.join(data_dir, "wind-manifest.json")
    if not os.path.exists(manifest_path):
        print(f"[layers] 找不到 {manifest_path}")
        return 1

    manifest = json.load(open(manifest_path, encoding="utf-8"))
    src = os.path.join(data_dir, manifest["file"])
    header, payload = read_aflw(src)

    g = header["grid"]
    n_lat, n_lon = g["nLat"], g["nLon"]
    n_levels = len(header["levels"])
    n_steps = len(header["steps"])
    frame = n_lat * n_lon * 4

    expect = frame * n_levels * n_steps
    if payload.size != expect:
        print(f"[layers] payload 长度不符：{payload.size} != {expect}")
        return 1

    # 布局是 step-major → level → lat → lon
    flat = payload.reshape(n_steps, n_levels, frame)

    base = manifest["file"][:-4]  # 去掉 .bin
    layer_entries = []

    for li, lv in enumerate(header["levels"]):
        layer_data = np.ascontiguousarray(flat[:, li, :]).reshape(-1)
        lheader = {
            **header,
            "levels": [lv],
            "layout": "step-major, then lat (asc), then lon (asc), RGBA float16",
            "subset": {"level": lv["hPa"], "ofLevels": n_levels},
        }
        fname = f"{base}-{lv['hPa']}hPa.bin"
        fpath = os.path.join(data_dir, fname)

        if args.dry_run:
            est = 8 + len(json.dumps(lheader, ensure_ascii=False, separators=(",", ":")).encode()) + layer_data.size * 2
            print(f"[layers] (dry) {fname}  约 {est/1e6:.2f} MB")
        else:
            size = write_aflw(fpath, lheader, layer_data)
            print(f"[layers] {fname}  {size/1e6:.2f} MB")
            layer_entries.append(
                {"hPa": lv["hPa"], "file": fname, "bytes": size, "frames": n_steps}
            )

    if not args.dry_run:
        manifest["version"] = 2
        manifest["layers"] = layer_entries
        with open(manifest_path, "w", encoding="utf-8") as f:
            json.dump(manifest, f, ensure_ascii=False, indent=1)
        print(f"[layers] 清单已更新：{len(layer_entries)} 个分层文件")

    return 0


if __name__ == "__main__":
    sys.exit(main())
