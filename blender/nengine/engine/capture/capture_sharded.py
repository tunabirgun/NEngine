# SPDX-License-Identifier: MIT
# Translated from src/capture/capture_sharded.mjs. Do not edit.
import math
from ..js import Obj, RangeError, div, fields, is_integer, nil, number, rem, text, undefined
# /usr/bin/env node
# NEngine Apple Silicon Sharded Metal WebGL2 + VideoToolbox Capture Orchestrator
#
# Features:
#   - Hardware-aware automatic M1-M5 worker sizing via `../runtime/silicon.js` (`recommendSchedule`)
#   - Resumable 120-frame GOP-aligned shards executed in bounded concurrency waves (`runParallelPool`)
#   - Isolated temporary browser profiles reclaimed after each shard (flat RSS across 100k+ frames)
#   - `--stills-only` mode for crisp PNG keyframe capture
#   - Per-shard & final `ffprobe` verification asserting exact frame count, rate, and `has_b_frames === 0`
#   - Lossless `ffmpeg -f concat -c copy` assembly and `-c:a copy` audio muxing with BT.709 color tags
#
# Usage:
#   Stills: node src/capture/capture_sharded.mjs --scene <path> --stills-only --frames 0,240 --dir out
#   Video:  node src/capture/capture_sharded.mjs --scene <path> --total 1200 --out out/render.mp4
GOP = 120
FPS = 60
# Fixed unit length (multiple of GOP). Measured at 2160x2880 (32 Mbit/s vs 150 Mbit/s
# reference) on lively scenes: sweeping min 51.83 dB, ball_play min 53.39 dB after seam
# (both well above 45 dB, no visible pulse; quantizer: 20 stays within 0.52 dB).
DEFAULT_UNIT_FRAMES = 240

def planShards(from_, to, workerCount=1, gop=undefined, maxShardFrames=4800):
    """Plans GOP-aligned shard descriptors covering `[from, to)`.
    Every shard starts on an exact multiple of `gop` frames.
    """
    if gop is undefined:
        gop = GOP
    start = math.floor(from_)
    end = math.floor(to)
    if not end > start:
        raise RangeError(f"planShards requires end ({end}) > start ({start})")
    if rem(start, gop) != 0:
        raise RangeError(f"planShards requires start ({start}) aligned to GOP ({text(gop)})")
    total = end - start
    workers = max(1, math.floor(workerCount))
    minBalanced = math.ceil(div(total / workers, gop)) * gop
    maxSpan = max(gop, math.floor(div(maxShardFrames, gop)) * gop)
    perShard = max(gop, min(minBalanced, maxSpan))

    shards = []
    s = start
    index = 0
    while s < end:
        count = min(perShard, end - s)
        shards.append(Obj(index=index, start=s, end=s + count, count=count))
        s += perShard
        index += 1
    return shards

def planUnits(from_, to, opts=undefined):
    """Plans fixed GOP-aligned capture units covering `[from, to)` without depending
    on worker count. Every unit starts on an exact multiple of `gop` frames so
    outputs and resumed runs keep identical borders for any number of workers.
    """
    gop, unitFrames = fields(opts, gop=GOP, unitFrames=None)
    g = math.floor(number(gop))
    if not is_integer(g) or g <= 0:
        raise RangeError(f"planUnits requires a positive integer gop (got {text(gop)})")
    start = math.floor(from_)
    end = math.floor(to)
    if not end > start:
        raise RangeError(f"planUnits requires end ({end}) > start ({start})")
    if rem(start, g) != 0:
        raise RangeError(f"planUnits requires start ({start}) aligned to GOP ({g})")
    span = undefined
    if nil(unitFrames):
        span = DEFAULT_UNIT_FRAMES if rem(DEFAULT_UNIT_FRAMES, g) == 0 else math.ceil(div(DEFAULT_UNIT_FRAMES, g)) * g
    else:
        span = number(unitFrames)
        if not is_integer(span) or span <= 0 or rem(span, g) != 0:
            raise RangeError(f"planUnits requires unitFrames ({text(unitFrames)}) to be a positive multiple of GOP ({g})")
    units = []
    s = start
    index = 0
    while s < end:
        count = min(span, end - s)
        units.append(Obj(index=index, start=s, end=s + count, count=count))
        s += span
        index += 1
    return units

def isCaptureSize(width, height):
    """Even UHD frames in either orientation, plus 3:4 and 4:3 masters
    with a long edge up to 4096. Video also requires encoder support.
    """
    return all(is_integer(n) and n > 0 and rem(n, 2) == 0 for n in [width, height]) and (max(width,
        height) <= 3840 and min(width, height) <= 2160 or max(width, height) <= 4096 and max(width,
        height) * 3 == min(width, height) * 4)

