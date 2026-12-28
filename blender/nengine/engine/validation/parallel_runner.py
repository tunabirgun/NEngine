# SPDX-License-Identifier: MIT
# Translated from src/validation/parallel_runner.js. Do not edit.
"""NEngine Parallel P-Core Validation Runner (`node:worker_threads`)

Uses `probeHardware()` from `../runtime/silicon.js` (`12` audit workers on
Apple M5 Pro, P-core count on M1..M4, portable fallback on Linux/Windows)
to shard frame-range spatial/physics audits with 2-frame overlap halos and
run 3-order Forward / Reverse / LCG-1729 Shuffled 64-bit FNV-1a seek parity
concurrently into a single SharedArrayBuffer.
"""
import math
from ..js import (Obj, RangeError, default, div, iround, is_finite, is_integer, max_pair, min_pair, nil, rem as js_rem,
    text, undefined)

def splitFrameChunks(startFrame, endFrame, workerCount, haloFrames=undefined, step=undefined):
    """Partitions `[startFrame, endFrame)` into contiguous worker chunks with
    `haloFrames` overlap on both sides so finite-difference velocities,
    accelerations, resting-skate, and foot-skate match single-threaded execution.
    """
    if haloFrames is undefined:
        haloFrames = 2
    if step is undefined:
        step = 1
    if not is_finite(startFrame) or not is_finite(endFrame):
        raise RangeError(f"splitFrameChunks: startFrame ({text(startFrame)}) and endFrame ({text(endFrame)}) must be finite numbers")
    if not is_integer(step) or step < 1:
        raise RangeError(f"splitFrameChunks: step must be a positive integer >= 1 (got {text(step)})")
    if not is_integer(haloFrames) or haloFrames < 0:
        raise RangeError(f"splitFrameChunks: haloFrames must be a non-negative integer (got {text(haloFrames)})")
    if not nil(workerCount) and (not is_finite(workerCount) or workerCount < 1):
        raise RangeError(f"splitFrameChunks: workerCount must be a finite number >= 1 (got {text(workerCount)})")
    start = math.floor(startFrame)
    end = math.floor(endFrame)
    stride = step
    halo = haloFrames
    if not end > start:
        raise RangeError(f"splitFrameChunks: endFrame ({end}) must be strictly greater than startFrame ({start})")

    totalSteps = math.ceil(div(end - start, stride))
    count = max_pair(1, min_pair(math.floor(default(workerCount, 1)), totalSteps))
    baseSteps = math.floor(totalSteps / count)
    rem = js_rem(totalSteps, count)

    chunks = []
    cursor = start
    for i in range(count):
        stepsForChunk = baseSteps + (1 if i < rem else 0)
        coreStart = cursor
        coreEnd = min_pair(end, coreStart + stepsForChunk * stride)
        haloStart = max_pair(start, coreStart - halo * stride)
        haloEnd = min_pair(end, coreEnd + halo * stride)
        chunks.append(Obj(index=i, coreStart=coreStart, coreEnd=coreEnd, haloStart=haloStart, haloEnd=haloEnd,
            haloLeft=iround(div(coreStart - haloStart, stride)), haloRight=iround(div(haloEnd - coreEnd, stride))))
        cursor = coreEnd
    return chunks

