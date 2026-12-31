# SPDX-License-Identifier: GPL-3.0-or-later
"""Footfalls, terrain contact, jumps, rotational continuity and joint acceleration."""
from __future__ import annotations

import math
from typing import Any, Sequence

from mathutils import Vector
import numpy as np

from . import _twist_y_deg
from .geometry import rotation_angle_rad
from .motion_specs import ContinuityConfig, FootConfig, _RangeAccumulator, _fmt_span


def _audit_gait_run(
    frames: np.ndarray,
    hips_eng: np.ndarray,
    feet_eng: np.ndarray,
    ground_heights: np.ndarray,
    fps: float,
    step: float,
    cfg: FootConfig,
    acc: _RangeAccumulator,
    person_name: str,
    whole_walk: bool = True,
    supported_frames=(),
) -> dict[str, Any]:
    """Range-reporting gait slip, sole depth, stride coverage, riser penetration, and tread hover.

    Reuses the exact landmark & terrain formulas from work/blender_movement & work/blender_safe.
    """
    n = len(frames)
    rate_hz = fps / max(step, 1e-9)
    metrics: dict[str, Any] = {
        "samples": n,
        "slip_mm": 0.0,
        "sole_depth_mm": 0.0,
        "strides": 0,
        "riser_penetration_mm": 0.0,
        "tread_hover_mm": 0.0,
        "cruise_m_s": 0.0,
    }
    if n < 1:
        return metrics

    # Missing ground has no height and therefore cannot count as contact.
    clearance = feet_eng[..., 1] - ground_heights

    # A completed stride earlier in the shot does not prove later support.
    # Allow a short flight during a stride and explicit airborne intervals.
    # Seated and kneeling support counts only when measured on this frame.
    supported = np.any(clearance < cfg.touch_m, axis=(1,2))
    if supported_frames:
        supported |= np.array([float(t) in supported_frames for t in frames])
    for first,last in cfg.airborne_windows.get(person_name,()):
        supported |= (frames>=first-1e-6) & (frames<=last+1e-6)
    missing = np.flatnonzero(~supported)
    gaps = []
    for indices in np.split(missing,np.flatnonzero(np.diff(missing)>1)+1):
        if not len(indices):
            continue
        a,b = float(frames[indices[0]]),float(frames[indices[-1]])
        if len(indices)==n or b-a+step >= .20*fps:
            gaps.append([a,b])
    metrics['unsupported_intervals'] = gaps

    # 1. Sole depth (every sample, per foot).
    for ti in range(n):
        for si, side in enumerate(("footR", "footL")):
            depth_mm = float(max(0.0, -clearance[ti, si].min()) * 1000.0)
            if depth_mm > metrics["sole_depth_mm"]:
                metrics["sole_depth_mm"] = round(depth_mm, 3)
            if depth_mm > cfg.sole_depth_limit_mm:
                acc.add(
                    category="contact_and_support",
                    code="GAIT_SOLE_DEPTH",
                    subject=person_name,
                    parts=[side, "ground"],
                    frame=float(frames[ti]),
                    measured=depth_mm / 1000.0,
                    limit=cfg.sole_depth_limit_mm / 1000.0,
                    unit="m",
                    message_fn=lambda m, lim, a, b, w, pn=person_name, s=side: (
                        f"{pn}: {s} sinks {m*1000:.2f} mm below ground (limit {lim*1000:.2f} mm) "
                        f"across {_fmt_span(a, b, w)}"
                    ),
                )

    # 2. Planted foot slip & cruise strides (needs >= 7 samples).
    if n >= 7:
        k = np.arange(n)
        p, q = np.maximum(k - 6, 0), np.minimum(k + 6, n - 1)
        dt_span = np.maximum(frames[q] - frames[p], 1e-6) / fps
        speed = np.linalg.norm((hips_eng[q] - hips_eng[p])[:, ::2], axis=-1) / dt_span
        cruise = float(speed.max(initial=0.0))
        horiz_travel = float(np.linalg.norm((hips_eng[-1] - hips_eng[0])[::2]))
        metrics["cruise_m_s"] = round(cruise, 3)

        down = clearance < cfg.touch_m
        strides = 0
        min_stride_ticks = max(4, int(round(0.20 * rate_hz)))
        for on in down.any(axis=2).T:
            strikes = np.flatnonzero(on[1:] & ~on[:-1]) + 1
            for a_i, b_i in zip(strikes, strikes[1:]):
                if b_i - a_i >= min_stride_ticks and (cfg.allow_in_place or speed[a_i:b_i].mean() >= 0.45 * cruise):
                    strides += 1
            if cfg.allow_in_place and strides == 0 and len(strikes) >= 1:
                strides += len(strikes)
        metrics["strides"] = int(strides)

        # A local edit may be entirely between successive strikes of the same foot.
        # Contacts still have to be observed and measured on every local run.
        metrics['travel_m'] = float(horiz_travel)
        need_strides = cfg.require_strides if cfg.require_strides is not None else (
            whole_walk and horiz_travel > 0.35 and not cfg.allow_in_place)
        if need_strides and (strides == 0 or cruise < 0.05):
            acc.add(
                category="contact_and_support",
                code="ZERO_GAIT_COVERAGE",
                subject=person_name,
                parts=["footR", "footL"],
                frame=float(frames[0]),
                measured=float(strides),
                limit=1.0,
                unit="strides",
                message_fn=lambda m, lim, a, b, w, pn=person_name: (
                    f"{pn}: no steady gait strides detected over frames {frames[0]:g}-{frames[-1]:g}"
                ),
            )

        # 7-sample planted contact window [k-4 .. k+2], comparing k against k-2 (1 full frame at step=0.5).
        held = np.lib.stride_tricks.sliding_window_view(down, 7, axis=0).all(axis=-1)  # (n-6, 2, 3)
        metrics['planted_samples'] = int(held.any(axis=(1, 2)).sum())
        delta_idx = max(1, int(round(1.0 / max(step, 1e-6))))
        if delta_idx == 2:
            movement = np.linalg.norm((feet_eng[4:-2] - feet_eng[2:-4])[..., ::2], axis=-1)
        else:
            movement = np.linalg.norm((feet_eng[4:-2] - feet_eng[3:-3])[..., ::2], axis=-1) * (1.0 / max(step, 1e-6))
        for idx in range(len(held)):
            f_val = float(frames[idx + 4])
            for si, side in enumerate(("footR", "footL")):
                if np.any(held[idx, si]):
                    slip_mm = float(movement[idx, si][held[idx, si]].max() * 1000.0)
                    if slip_mm > metrics["slip_mm"]:
                        metrics["slip_mm"] = round(slip_mm, 3)
                    if slip_mm > cfg.slip_limit_mm:
                        acc.add(
                            category="contact_and_support",
                            code="GAIT_SLIP",
                            subject=person_name,
                            parts=[side, "ground"],
                            frame=f_val,
                            measured=slip_mm / 1000.0,
                            limit=cfg.slip_limit_mm / 1000.0,
                            unit="m",
                            message_fn=lambda m, lim, a, b, w, pn=person_name, s=side: (
                                f"{pn}: planted {s} slides {m*1000:.2f} mm/frame (limit {lim*1000:.2f} mm/frame) "
                                f"across {_fmt_span(a, b, w)}"
                            ),
                        )

    return metrics


def _measure_terrain(feet_bl, f_val, ground_bvh, ground_origin, cfg, acc, person_name, metrics):
    """Check the tread and riser while this sample's actual floor geometry is available."""
    down_v = Vector((0., 0., -1.))
    orig_v = Vector(ground_origin)
    for si, side in enumerate(("footR", "footL")):
        heel = Vector(feet_bl[si, 0].tolist()) - orig_v
        ball = Vector(feet_bl[si, 1].tolist()) - orig_v
        toe = Vector(feet_bl[si, 2].tolist()) - orig_v

        seg = toe - heel
        seg_len = seg.length
        if seg_len > 0.05:
            d_dir = seg / seg_len
            hit = ground_bvh.ray_cast(heel + Vector((0.0, 0.0, 0.018)), d_dir, seg_len)
            if hit[0] is not None and abs(float(hit[1].z)) < 0.35:
                pen_mm = max(0.0, (seg_len - float(hit[3])) * 1000.0)
                if pen_mm > metrics["riser_penetration_mm"]:
                    metrics["riser_penetration_mm"] = round(pen_mm, 2)
                if pen_mm > cfg.riser_pen_limit_mm:
                    acc.add(
                        category="contact_and_support",
                        code="RISER_PENETRATION",
                        subject=person_name,
                        parts=[side, "ground"],
                        frame=f_val,
                        measured=pen_mm / 1000.0,
                        limit=cfg.riser_pen_limit_mm / 1000.0,
                        unit="m",
                        message_fn=lambda m, lim, a, b, w, pn=person_name, s=side: (
                            f"{pn}: {s} toe penetrates stair riser by {m*1000:.2f} mm "
                            f"(limit {lim*1000:.2f} mm) across {_fmt_span(a, b, w)}"
                        ),
                    )

        h_hit = ground_bvh.ray_cast(heel + Vector((0.0, 0.0, 0.12)), down_v, 0.60)
        b_hit = ground_bvh.ray_cast(ball + Vector((0.0, 0.0, 0.12)), down_v, 0.60)
        if h_hit[0] is not None and b_hit[0] is not None:
            c_h = (heel.z - float(h_hit[0].z)) * 1000.0
            c_b = (ball.z - float(b_hit[0].z)) * 1000.0
            on_flat = (
                abs(heel.z - ball.z) < 0.005
                and abs(float(h_hit[1].z)) > 0.996
                and abs(float(b_hit[1].z)) > 0.996
            )
            flat_slope = abs(c_h - c_b) < 4.0 and max(c_h, c_b) < 4.5
            if (on_flat or flat_slope) and min(c_h, c_b) < 3.0:
                mid = heel.lerp(ball, 0.35)
                m_hit = ground_bvh.ray_cast(mid + Vector((0.0, 0.0, 0.12)), down_v, 0.60)
                c_m = (mid.z - float(m_hit[0].z)) * 1000.0 if m_hit[0] is not None else 999.0
                both_grounded = c_h < 4.5 and c_b < 4.5
                hov = max(c_b, 0.0 if (both_grounded and c_m < 18.0) else c_m)
                if hov > metrics["tread_hover_mm"]:
                    metrics["tread_hover_mm"] = round(hov, 2)
                if hov > cfg.stair_hover_limit_mm:
                    acc.add(
                        category="contact_and_support",
                        code="STAIR_HOVER",
                        subject=person_name,
                        parts=[side, "ground"],
                        frame=f_val,
                        measured=hov / 1000.0,
                        limit=cfg.stair_hover_limit_mm / 1000.0,
                        unit="m",
                        message_fn=lambda m, lim, a, b, w, pn=person_name, s=side: (
                            f"{pn}: {s} hovers {m*1000:.2f} mm off tread/ground "
                            f"(limit {lim*1000:.2f} mm) across {_fmt_span(a, b, w)}"
                        ),
                    )


class _SlidingJumpDetector:
    """O(1)-memory streaming `odd_steps` detector (exact match to tests/jumps.py)."""

    def __init__(
        self,
        subject: str,
        code: str,
        part_names: Sequence[str],
        *,
        jump_min_m: float,
        jump_ratio: float,
        window: int,
    ) -> None:
        self.subject = subject
        self.code = code
        self.part_names = list(part_names)
        self.jump_min_m = float(jump_min_m)
        self.jump_ratio = float(jump_ratio)
        self.window = max(2, int(window))
        self.frames: list[float] = []
        self.places: list[np.ndarray] = []
        self.head_frames: list[float] = []
        self.head_places: list[np.ndarray] = []
        self.tail_frames: list[float] = []
        self.tail_places: list[np.ndarray] = []
        self._evaluated_steps: int = 0
        self.peak_m: float = 0.0
        self.peak_detail: tuple[float, str] | None = None

    def push(self, frame: float, pts: np.ndarray, acc: _RangeAccumulator) -> None:
        arr = np.asarray(pts, dtype=np.float64)
        self.frames.append(frame)
        self.places.append(arr)
        keep_end = self.window + 3
        if len(self.head_frames) < keep_end:
            self.head_frames.append(frame)
            self.head_places.append(arr)
        self.tail_frames.append(frame)
        self.tail_places.append(arr)
        if len(self.tail_frames) > keep_end:
            self.tail_frames.pop(0)
            self.tail_places.pop(0)

        # Once we have enough lookahead (`window + 2` samples after step k+1), evaluate oldest pending step.
        if len(self.places) >= 2 * self.window + 6:
            self._eval_up_to(len(self.places) - self.window - 3, acc)
            trim = max(0, self._evaluated_steps - self.window - 2)
            if trim > 0:
                del self.frames[:trim]
                del self.places[:trim]
                self._evaluated_steps -= trim

    def flush(self, acc: _RangeAccumulator) -> None:
        """Evaluate all remaining steps in the current contiguous run and clear run buffer."""
        if len(self.places) >= 4:
            self._eval_up_to(len(self.places) - 3, acc)
        self.frames.clear()
        self.places.clear()
        self._evaluated_steps = 0

    def _eval_up_to(self, max_k: int, acc: _RangeAccumulator) -> None:
        if len(self.places) < 4 or self._evaluated_steps >= max_k:
            return
        pts = np.stack(self.places, axis=0)  # (T, P, 3)
        step = np.diff(pts, axis=0)          # (T-1, P, 3)
        size = np.linalg.norm(step, axis=2)  # (T-1, P)
        # odd[k] judges transition step[k+1] (between frame k+1 and frame k+2)
        odd = np.linalg.norm(step[1:-1] - 0.5 * (step[:-2] + step[2:]), axis=2)  # (T-3, P)
        n_steps = len(size)
        for k in range(self._evaluated_steps, min(max_k, len(odd))):
            row = odd[k]
            row_max = float(row.max(initial=0.0))
            if row_max <= self.jump_min_m:
                continue
            pts_bad = np.flatnonzero(row > self.jump_min_m)
            around = [i for i in range(max(0, k + 1 - self.window), min(n_steps, k + 2 + self.window)) if i != k + 1]
            usual = np.median(size[np.ix_(around, pts_bad)], axis=0) if around else np.zeros(len(pts_bad))
            by_part: dict[str, tuple[float, float]] = {}
            for p_idx, typ in zip(pts_bad.tolist(), usual.tolist()):
                val = float(row[p_idx])
                lim = max(self.jump_min_m, self.jump_ratio * typ)
                if val > lim:
                    pname = self.part_names[p_idx]
                    prev = by_part.get(pname)
                    if prev is None or val > prev[0]:
                        by_part[pname] = (val, lim)
            f_at = float(self.frames[k + 2])
            for pname, (val, lim) in by_part.items():
                if val > self.peak_m:
                    self.peak_m = val
                    self.peak_detail = (f_at, pname)
                acc.add(
                    category="continuity",
                    code=self.code,
                    subject=self.subject,
                    parts=[pname],
                    frame=f_at,
                    measured=val,
                    limit=lim,
                    unit="m",
                    message_fn=lambda m, l, a, b, w, sub=self.subject, pn=pname: (
                        f"{sub}: {pn} jumps {m*1000:.2f} mm (limit {l*1000:.2f} mm) across {_fmt_span(a, b, w)}"
                    ),
                )
        self._evaluated_steps = min(max_k, len(odd))

    def check_loop_seam(self, loop_mode: str, step_frames: float, acc: _RangeAccumulator) -> dict[str, Any]:
        """Verify continuity across the `last -> first` loop boundary."""
        out = {"checked": False, "max_seam_jump_mm": 0.0}
        if len(self.tail_places) < 2 or len(self.head_places) < 2:
            return out
        out["checked"] = True
        if loop_mode == "closed_endpoints":
            # Expect frame_end pose == frame_start pose, and matching velocities.
            diff = np.linalg.norm(self.tail_places[-1] - self.head_places[0], axis=1)
            step_before = self.tail_places[-1] - self.tail_places[-2]
            step_after = self.head_places[1] - self.head_places[0]
            vel_diff = np.linalg.norm(step_after - step_before, axis=1)
            worst_arr = np.maximum(diff, vel_diff)
            out["max_seam_jump_mm"] = round(float(worst_arr.max(initial=0.0) * 1000.0), 3)
            typical = np.maximum(np.linalg.norm(step_before, axis=1), np.linalg.norm(step_after, axis=1))
            by_part: dict[str, tuple[float, float]] = {}
            for idx in np.flatnonzero(worst_arr > self.jump_min_m).tolist():
                val = float(worst_arr[idx])
                lim = max(self.jump_min_m, self.jump_ratio * float(typical[idx]))
                if val > lim:
                    pn = self.part_names[idx]
                    if pn not in by_part or val > by_part[pn][0]:
                        by_part[pn] = (val, lim)
            for pn, (val, lim) in by_part.items():
                acc.add(
                    category="continuity",
                    code="LOOP_SEAM_JUMP",
                    subject=self.subject,
                    parts=[pn],
                    frame=float(self.tail_frames[-1]),
                    measured=val,
                    limit=lim,
                    unit="m",
                    details={"loop_seam": True, "seam_to_frame": float(self.head_frames[0])},
                    message_fn=lambda m, l, a, b, w, sub=self.subject, p=pn, f0=self.head_frames[0], f1=self.tail_frames[-1]: (
                        f"{sub}: {p} jumps {m*1000:.2f} mm across loop seam {f1:g}->{f0:g} (limit {l*1000:.2f} mm)"
                    ),
                )
            return out

        # Default `wrap` mode: `frame_end -> frame_start` spans 1 whole frame in Blender loop playback.
        # Compare against matched whole-frame steps on either side so half-frame sampling stays exact!
        stride = max(1, int(round(1.0 / max(step_frames, 1e-6))))
        if len(self.tail_places) <= stride or len(self.head_places) <= stride:
            stride = 1
        tail_w = self.tail_places[::-stride][::-1]  # ends at tail_places[-1]
        head_w = self.head_places[::stride]         # starts at head_places[0]
        if len(tail_w) < 2 or len(head_w) < 2:
            return out
        combined = np.stack([*tail_w, *head_w], axis=0)
        seam_step_idx = len(tail_w) - 1  # step[seam_step_idx] = head_w[0] - tail_w[-1]
        step = np.diff(combined, axis=0)
        size = np.linalg.norm(step, axis=2)
        odd_seam = np.linalg.norm(
            step[seam_step_idx] - 0.5 * (step[seam_step_idx - 1] + step[seam_step_idx + 1]),
            axis=1,
        )
        around = [i for i in range(len(size)) if i != seam_step_idx]
        usual = np.median(size[around], axis=0) if around else np.zeros_like(odd_seam)
        out["max_seam_jump_mm"] = round(float(odd_seam.max(initial=0.0) * 1000.0), 3)
        by_part = {}
        for idx in np.flatnonzero(odd_seam > self.jump_min_m).tolist():
            val = float(odd_seam[idx])
            lim = max(self.jump_min_m, self.jump_ratio * float(usual[idx]))
            if val > lim:
                pn = self.part_names[idx]
                if pn not in by_part or val > by_part[pn][0]:
                    by_part[pn] = (val, lim)
        for pn, (val, lim) in by_part.items():
            acc.add(
                category="continuity",
                code="LOOP_SEAM_JUMP",
                subject=self.subject,
                parts=[pn],
                frame=float(self.tail_frames[-1]),
                measured=val,
                limit=lim,
                unit="m",
                details={"loop_seam": True, "seam_to_frame": float(self.head_frames[0])},
                message_fn=lambda m, l, a, b, w, sub=self.subject, p=pn, f0=self.head_frames[0], f1=self.tail_frames[-1]: (
                    f"{sub}: {p} jumps {m*1000:.2f} mm across loop seam {f1:g}->{f0:g} (limit {l*1000:.2f} mm)"
                ),
            )
        return out


def _check_rotational_continuity(
    frames: np.ndarray,
    rot_map: dict[str, np.ndarray],
    *,
    subject: str,
    step: float,
    fps: float,
    cfg: ContinuityConfig,
    is_limb_map: bool,
    acc: _RangeAccumulator,
    code: str,
) -> dict[str, Any]:
    """Check axial limb spin (whole & half frame) OR sudden orientation flip (lonelySteps)."""
    n = len(frames)
    worst_val = 0.0
    worst_detail = None
    whole_stride = max(1, int(round(1.0 / max(step, 1e-6))))
    rate_scale = max(1.0, 60.0 / max(fps, 1e-6))

    for name, mats in rot_map.items():
        if len(mats) < 3:
            continue
        if is_limb_map:
            # Exact checks/__init__.py limb_spin logic on both half-frame and whole-frame steps.
            lim_whole = cfg.limb_spin_limit_deg * rate_scale
            lim_sub = lim_whole * 0.65 if step < 0.99 else lim_whole
            for k in range(n - 1):
                ang = _twist_y_deg(mats[k], mats[k + 1])
                if ang > worst_val:
                    worst_val = ang
                    worst_detail = (float(frames[k + 1]), name)
                if ang > lim_sub:
                    acc.add(
                        category="continuity",
                        code=code,
                        subject=subject,
                        parts=[name],
                        frame=float(frames[k + 1]),
                        measured=ang,
                        limit=lim_sub,
                        unit="deg",
                        message_fn=lambda m, l, a, b, w, sub=subject, pn=name: (
                            f"{sub}: {pn} axial spin {m:.1f} deg/substep (limit {l:.1f} deg) across {_fmt_span(a, b, w)}"
                        ),
                    )
            if whole_stride > 1:
                for k in range(0, n - whole_stride, whole_stride):
                    ang = _twist_y_deg(mats[k], mats[k + whole_stride])
                    if ang > worst_val:
                        worst_val = ang
                        worst_detail = (float(frames[k + whole_stride]), name)
                    if ang > lim_whole:
                        acc.add(
                            category="continuity",
                            code=code,
                            subject=subject,
                            parts=[name],
                            frame=float(frames[k + whole_stride]),
                            measured=ang,
                            limit=lim_whole,
                            unit="deg",
                            message_fn=lambda m, l, a, b, w, sub=subject, pn=name: (
                                f"{sub}: {pn} axial spin {m:.1f} deg/frame (limit {l:.1f} deg) across {_fmt_span(a, b, w)}"
                            ),
                        )
        else:
            # Sudden orientation flip detection (reusing motion_continuity.js lonelySteps).
            angs = np.array([math.degrees(rotation_angle_rad(mats[k], mats[k + 1])) for k in range(n - 1)], dtype=np.float64)
            lim = cfg.flip_limit_deg * (step if step < 1.0 else 1.0) * rate_scale
            for k in range(len(angs)):
                s = float(angs[k])
                if s > worst_val:
                    worst_val = s
                    worst_detail = (float(frames[k + 1]), name)
                if s <= lim:
                    continue
                prev_s = float(angs[k - 1]) if k > 0 else 0.0
                next_s = float(angs[k + 1]) if k + 1 < len(angs) else 0.0
                stands_alone = s > cfg.flip_ratio * max(prev_s, next_s)
                # Also catch single-sample blip (flips out and back).
                blip = False
                if not stands_alone and k + 1 < len(angs) and next_s > 0.5 * s:
                    back = math.degrees(rotation_angle_rad(mats[k], mats[k + 2]))
                    prev2 = float(angs[k - 1]) if k > 0 else 0.0
                    next2 = float(angs[k + 2]) if k + 2 < len(angs) else 0.0
                    blip = back <= 0.35 * s and s > cfg.flip_ratio * max(prev2, next2)
                if stands_alone or blip or s > 3.0 * lim:
                    acc.add(
                        category="continuity",
                        code=code,
                        subject=subject,
                        parts=[name],
                        frame=float(frames[k + 1]),
                        measured=s,
                        limit=lim,
                        unit="deg",
                        message_fn=lambda m, l, a, b, w, sub=subject, pn=name: (
                            f"{sub}: {pn} orientation flips {m:.1f} deg (limit {l:.1f} deg) across {_fmt_span(a, b, w)}"
                        ),
                    )
    return {"peak_deg": round(worst_val, 2), "detail": list(worst_detail) if worst_detail else None}


def _check_joint_accel_run(
    frames: np.ndarray,
    joint_pos: dict[str, np.ndarray],
    *,
    subject: str,
    step: float,
    fps: float,
    cfg: ContinuityConfig,
    acc: _RangeAccumulator,
) -> dict[str, Any]:
    """Check whole-frame (60 Hz eq.) and half-frame (120 Hz eq.) joint acceleration."""
    n = len(frames)
    worst_whole = 0.0
    worst_sub = 0.0
    dt_sub = step / max(fps, 1e-6)
    whole_stride = max(1, int(round(1.0 / max(step, 1e-6))))
    dt_whole = (whole_stride * step) / max(fps, 1e-6)

    for jname, arr in joint_pos.items():
        if len(arr) < 3:
            continue
        acc_sub = np.linalg.norm((arr[2:] - 2.0 * arr[1:-1] + arr[:-2]) / (dt_sub * dt_sub), axis=1)
        val_sub = float(acc_sub.max(initial=0.0))
        if val_sub > worst_sub:
            worst_sub = val_sub
        for i in np.flatnonzero(acc_sub > cfg.joint_accel_120).tolist():
            acc.add(
                category="continuity",
                code="JOINT_JERK",
                subject=subject,
                parts=[jname],
                frame=float(frames[i + 1]),
                measured=float(acc_sub[i]),
                limit=cfg.joint_accel_120,
                unit="m/s^2",
                message_fn=lambda m, l, a, b, w, sub=subject, jn=jname: (
                    f"{sub}: {jn} acceleration spike {m:.1f} m/s^2 (limit {l:.1f} m/s^2) across {_fmt_span(a, b, w)}"
                ),
            )
        if whole_stride > 1 and n >= 2 * whole_stride + 1:
            p_w = arr[::whole_stride]
            f_w = frames[::whole_stride]
            acc_w = np.linalg.norm((p_w[2:] - 2.0 * p_w[1:-1] + p_w[:-2]) / (dt_whole * dt_whole), axis=1)
            val_w = float(acc_w.max(initial=0.0))
            if val_w > worst_whole:
                worst_whole = val_w
            for i in np.flatnonzero(acc_w > cfg.joint_accel_60).tolist():
                acc.add(
                    category="continuity",
                    code="JOINT_JERK",
                    subject=subject,
                    parts=[jname],
                    frame=float(f_w[i + 1]),
                    measured=float(acc_w[i]),
                    limit=cfg.joint_accel_60,
                    unit="m/s^2",
                    message_fn=lambda m, l, a, b, w, sub=subject, jn=jname: (
                        f"{sub}: {jn} whole-frame acceleration {m:.1f} m/s^2 (limit {l:.1f} m/s^2) across {_fmt_span(a, b, w)}"
                    ),
                )
    return {"accel_60": round(worst_whole, 1), "accel_120": round(worst_sub, 1)}
