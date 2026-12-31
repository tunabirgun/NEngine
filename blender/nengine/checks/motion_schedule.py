# SPDX-License-Identifier: GPL-3.0-or-later
"""Sampling times and changed frame ranges for the motion check."""
from __future__ import annotations

import math
from typing import Any, Sequence


def _merge_intervals(intervals: Sequence[tuple[float, float]], eps: float = 1e-6) -> list[tuple[float, float]]:
    if not intervals:
        return []
    ordered = sorted((min(float(a), float(b)), max(float(a), float(b))) for a, b in intervals)
    merged: list[tuple[float, float]] = [ordered[0]]
    for a, b in ordered[1:]:
        pa, pb = merged[-1]
        if a <= pb + eps:
            merged[-1] = (pa, max(pb, b))
        else:
            merged.append((a, b))
    return merged


def _plan_schedule(
    frame_start: float,
    frame_end: float,
    step: float,
    *,
    changed_spans: Sequence[tuple[float, float]] | None,
    padding_frames: float,
    transitions: Sequence[float | tuple[float, float]],
    dependent_windows: Sequence[tuple[float | None, float | None]],
    loop: bool,
    jump_window: int,
) -> tuple[list[tuple[int, float]], dict[str, Any]]:
    """Build chronological `(run_id, frame)` sample list and coverage metadata."""
    n_full = int(math.floor((frame_end - frame_start) / step + 1e-9)) + 1
    full_frames = [round(frame_start + k * step, 6) for k in range(n_full)]
    if full_frames[-1] < frame_end - 1e-5:
        full_frames.append(round(frame_end, 6))

    if not changed_spans:
        samples = [(0, f) for f in full_frames]
        return samples, {
            "mode": "full",
            "requested_spans": [[frame_start, frame_end]],
            "evaluated_spans": [[frame_start, frame_end]],
            "sample_count": len(samples),
            "full_sample_count": len(full_frames),
            "skipped_gaps": 0,
            "loop_seam_planned": bool(loop and len(full_frames) >= 2),
        }

    pad = max(float(padding_frames), float(max(6, jump_window + 2)) * step)
    req_clamped = [
        (max(frame_start, min(float(a), float(b))), min(frame_end, max(float(a), float(b))))
        for a, b in changed_spans
        if max(float(a), float(b)) >= frame_start - 1e-6 and min(float(a), float(b)) <= frame_end + 1e-6
    ]
    if not req_clamped:
        # Empty overlap with timeline -> fall back to full pass so edits are never silently missed.
        samples = [(0, f) for f in full_frames]
        return samples, {
            "mode": "full",
            "requested_spans": [[frame_start, frame_end]],
            "evaluated_spans": [[frame_start, frame_end]],
            "sample_count": len(samples),
            "full_sample_count": len(full_frames),
            "skipped_gaps": 0,
            "loop_seam_planned": bool(loop and len(full_frames) >= 2),
        }

    # Expand with padding, neighboring transitions, dependent contact windows, and loop boundary coupling.
    expanded: list[tuple[float, float]] = [
        (max(frame_start, a - pad), min(frame_end, b + pad)) for a, b in req_clamped
    ]
    trans_intervals: list[tuple[float, float]] = []
    for t in transitions:
        if isinstance(t, (tuple, list)):
            trans_intervals.append((float(t[0]), float(t[1])))
        else:
            tf = float(t)
            trans_intervals.append((tf - pad, tf + pad))

    # Fixed-point expansion for overlapping transitions and dependent contacts.
    changed = True
    while changed:
        changed = False
        merged = _merge_intervals(expanded, eps=step + 1e-6)
        extra: list[tuple[float, float]] = []
        for a, b in merged:
            for ta, tb in trans_intervals:
                if ta <= b + pad and tb >= a - pad:
                    na, nb = max(frame_start, ta - pad), min(frame_end, tb + pad)
                    if na < a - 1e-6 or nb > b + 1e-6:
                        extra.append((na, nb))
            for wa, wb in dependent_windows:
                lo_w = frame_start if wa is None else max(frame_start, float(wa))
                hi_w = frame_end if wb is None else min(frame_end, float(wb))
                if lo_w <= b + 1e-6 and hi_w >= a - 1e-6:
                    na, nb = max(frame_start, lo_w - pad), min(frame_end, hi_w + pad)
                    if na < a - 1e-6 or nb > b + 1e-6:
                        extra.append((na, nb))
        if loop:
            touches_start = any(a <= frame_start + pad + 1e-6 for a, _ in merged)
            touches_end = any(b >= frame_end - pad - 1e-6 for _, b in merged)
            if touches_start and not touches_end:
                extra.append((max(frame_start, frame_end - pad), frame_end))
            elif touches_end and not touches_start:
                extra.append((frame_start, min(frame_end, frame_start + pad)))
        if extra:
            before = merged
            expanded = _merge_intervals([*merged, *extra], eps=step + 1e-6)
            changed = expanded != before
        else:
            expanded = merged

    # Snap intervals to the canonical `step` grid.
    runs: list[tuple[int, float]] = []
    eval_spans: list[list[float]] = []
    for run_id, (a, b) in enumerate(expanded):
        sub_frames = [f for f in full_frames if a - 1e-6 <= f <= b + 1e-6]
        if not sub_frames:
            continue
        eval_spans.append([sub_frames[0], sub_frames[-1]])
        for f in sub_frames:
            runs.append((run_id, f))

    covers_both_ends = bool(
        eval_spans
        and abs(eval_spans[0][0] - frame_start) <= 1e-5
        and abs(eval_spans[-1][1] - frame_end) <= 1e-5
    )
    return runs, {
        "mode": "incremental",
        "requested_spans": [[a, b] for a, b in _merge_intervals(req_clamped)],
        "evaluated_spans": eval_spans,
        "sample_count": len(runs),
        "full_sample_count": len(full_frames),
        "skipped_gaps": max(0, len(eval_spans) - 1),
        "loop_seam_planned": bool(loop and covers_both_ends and len(runs) >= 2),
    }
