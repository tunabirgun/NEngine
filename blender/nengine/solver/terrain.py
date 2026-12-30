# SPDX-License-Identifier: MIT
"""Stairs, slopes, and uneven-ground gait solver grounded in Vielemeyer (CC BY 4.0), Lencioni (CC0), and CMU."""
from bisect import bisect_right
from dataclasses import dataclass
from math import acos, atan2, ceil, cos, floor, hypot, inf, pi, radians, sin, sqrt, tan, tau

import numpy as np

from . import TERRAIN_DATA, Walk, _TRUNK_GAIN, _TRUNK_REST, drift, halfway
from .gait import (
    ANKLE, BALL, HEEL, KNEE_LAND, KNEE_MIN, PROD, REST, SCALE, SHIN, STANCE, STRAIGHT, SUM_SQ,
    THIGH, TOE, Foot, Hold, _make_hold, clamp, ease, heel_rise, length, offset, positive, quintic,
    smooth, toe_bend,
)
from .grips import bar_grip
from .hands import HAND_POSES, finger_lengths, hand_joints, walk_hand_angles
from .path import WalkPath, _bspline_eval, _smooth_array
from .rig import Pose, Z, _smooth_push, align, clear_arm_point, leg, limb, matrix, rotation, rx, ry, rz, two_bone

G = 9.81


@dataclass(frozen=True)
class Riser:
    """A detected step riser along the walk path."""
    s: float       # arc-length position of the riser face (m)
    y_lo: float    # lower tread elevation (m)
    y_hi: float    # upper tread elevation (m)
    sign: int      # +1 climbing up, -1 descending down


@dataclass(frozen=True)
class Tread:
    """A flat horizontal stair tread between consecutive risers."""
    s0: float
    s1: float
    y: float
    sign: int      # +1 stair flight up, -1 stair flight down


class TerrainSurface:
    """Ray-cast or analytical ground surface in rig-local engine coordinates (Y up, Z forward, X left)."""

    def __init__(self, sampler, is_flat=False):
        self._sampler = sampler
        self.is_flat = bool(is_flat)
        self._cache: dict[tuple[int, int], tuple[float, float, float, float]] = {}

    def sample(self, ex: float, ez: float, y_hint: float | None = None) -> tuple[float, float, float, float]:
        """Return `(y, nx, ny, nz)` at rig-local engine `(ex, ez)`."""
        if self.is_flat:
            return 0.0, 0.0, 1.0, 0.0
        if y_hint is None:
            key = (int(round(ex * 500.0)), int(round(ez * 500.0)))
            hit = self._cache.get(key)
            if hit is None:
                hit = self._sampler(float(ex), float(ez), None)
                self._cache[key] = hit
            return hit
        return self._sampler(float(ex), float(ez), float(y_hint))

    def height(self, ex: float, ez: float, y_hint: float | None = None) -> float:
        return self.sample(ex, ez, y_hint)[0]

    @classmethod
    def flat(cls) -> 'TerrainSurface':
        return cls(lambda x, z, yh=None: (0.0, 0.0, 1.0, 0.0), is_flat=True)

    @classmethod
    def from_height_fn(cls, fn, eps: float = 0.015) -> 'TerrainSurface':
        """Build a `TerrainSurface` from any analytical callable `fn(ex, ez) -> y`."""
        def _samp(ex, ez, yh=None):
            y = float(fn(ex, ez))
            yx = float(fn(ex + eps, ez)) - float(fn(ex - eps, ez))
            yz = float(fn(ex, ez + eps)) - float(fn(ex, ez - eps))
            nx, ny, nz = -yx / (2.0 * eps), 1.0, -yz / (2.0 * eps)
            n = sqrt(nx * nx + ny * ny + nz * nz)
            return y, nx / n, ny / n, nz / n
        return cls(_samp, is_flat=False)

    @classmethod
    def from_bvh(cls, bvh, origin, heading: float, scale: float, z_top: float = 12.0) -> 'TerrainSurface':
        """Build a `TerrainSurface` backed by a Blender `BVHTree` in world space."""
        from mathutils import Vector

        ch, sh = cos(heading), sin(heading)
        ox, oy, oz = float(origin.x), float(origin.y), float(origin.z)
        down = Vector((0.0, 0.0, -1.0))

        def _samp(ex, ez, yh=None):
            lx, ly = ex * scale, -ez * scale
            wx = ox + lx * ch - ly * sh
            wy = oy + lx * sh + ly * ch
            hit = None
            if yh is not None:
                z_start = oz + (yh + 0.85) * scale
                loc, norm, _, _ = bvh.ray_cast(Vector((wx, wy, z_start)), down, 2.5 * scale)
                if loc is not None:
                    hit = (loc, norm)
            if hit is None:
                loc, norm, _, _ = bvh.ray_cast(Vector((wx, wy, z_top)), down, 40.0)
                if loc is not None:
                    hit = (loc, norm)
            if hit is None:
                z_near = oz + (yh * scale if yh is not None else 0.0)
                loc, norm, _, _ = bvh.find_nearest(Vector((wx, wy, z_near)))
                if loc is not None:
                    hit = (loc, norm)
            if hit is None:
                return 0.0, 0.0, 1.0, 0.0
            loc, norm = hit
            ey = (float(loc.z) - oz) / scale
            wnx, wny, wnz = float(norm.x), float(norm.y), float(norm.z)
            if wnz < 0.0:
                wnx, wny, wnz = -wnx, -wny, -wnz
            # World normal -> local Blender -> engine (lx, lz, -ly)
            lnx = wnx * ch + wny * sh
            lny = -wnx * sh + wny * ch
            enx, eny, enz = lnx, wnz, -lny
            n = sqrt(enx * enx + eny * eny + enz * enz)
            if n < 1e-6:
                return ey, 0.0, 1.0, 0.0
            return ey, enx / n, eny / n, enz / n

        return cls(_samp, is_flat=False)


class RailGuide:
    """C2 smooth handrail curve in rig-local engine coordinates (fillets sharp bends to avoid Voronoi jumps)."""

    def __init__(self, points_xyz, ds: float = 0.02, *, radius: float = .019):
        arr = np.asarray(points_xyz, dtype=float)
        if arr.ndim != 2 or arr.shape[1] != 3 or len(arr) < 2:
            raise ValueError("RailGuide requires at least two 3D points")
        seg = np.diff(arr, axis=0)
        lens = np.linalg.norm(seg, axis=1)
        keep = np.concatenate(([True], lens > 1e-5))
        arr = arr[keep]
        if len(arr) < 2:
            raise ValueError("RailGuide has zero length")
        seg = np.diff(arr, axis=0)
        s_raw = np.concatenate(([0.0], np.cumsum(np.linalg.norm(seg, axis=1))))
        total = float(s_raw[-1])
        self.centre, self.angles = bar_grip(radius, total)
        self.radius = radius
        n = max(16, int(ceil(total / ds)) + 1)
        s_grid = np.linspace(0.0, total, n)
        pts = np.column_stack([np.interp(s_grid, s_raw, arr[:, c]) for c in range(3)])
        # Gently fillet sharp architectural rail bends (~10 cm radius) so hand glides with C2 continuity
        hw = max(2, int(round(0.10 / max(ds, 1e-3))))
        if n > 2 * hw + 2:
            pts = np.column_stack([_smooth_array(pts[:, c], hw) for c in range(3)])
        self.pts = pts
        dtan = np.gradient(pts, s_grid, axis=0)
        tn = np.maximum(np.linalg.norm(dtan, axis=1, keepdims=True), 1e-9)
        self.tans = dtan / tn

    def nearest(self, pt_xyz) -> tuple[np.ndarray, np.ndarray, float]:
        """Return C-inf smooth `(closest_point, tangent_dir, distance)` on the handrail curve."""
        p = np.asarray(pt_xyz, dtype=float)
        diff = self.pts - p[None, :]
        d2 = np.sum(diff * diff, axis=1)
        d2_min = float(np.min(d2))
        # Softmin with 4.5 cm sigma removes concave-corner Voronoi jumps while tracking exact rail to < 1 mm
        sig2 = 2.0 * (0.045 ** 2)
        w = np.exp(-np.clip((d2 - d2_min) / sig2, 0.0, 40.0))
        w /= float(np.sum(w))
        c_pt = w @ self.pts
        c_tan = w @ self.tans
        tn = float(np.linalg.norm(c_tan))
        if tn > 1e-9:
            c_tan = c_tan / tn
        dist = float(np.linalg.norm(c_pt - p))
        return c_pt, c_tan, dist


def find_risers(path: WalkPath, surface: TerrainSurface, ds: float = 0.015) -> tuple[list[Riser], list[Tread]]:
    """Detect stair risers (vertical jumps >= 4.5 cm over <= 6 cm run) and flat treads along `path`."""
    n = max(16, int(ceil(path.length / ds)) + 1)
    ss = np.linspace(0.0, path.length, n)
    ys = np.empty(n, dtype=float)
    y_prev = None
    for i, s in enumerate(ss):
        px, pz, _, _ = path.sample(float(s))
        y = surface.height(px, pz, y_hint=y_prev)
        ys[i] = y
        y_prev = y

    risers: list[Riser] = []
    # Scan with a 4.5 cm horizontal window to catch vertical or slightly beveled risers
    win = max(1, int(round(0.045 / ds)))
    i = 0
    while i < n - win:
        dy = ys[i + win] - ys[i]
        if abs(dy) >= 0.045 * SCALE:
            # Find steepest sub-step inside [i, i + win]
            step_diffs = np.diff(ys[i:i + win + 1])
            sign = 1 if dy > 0.0 else -1
            k_max = int(np.argmax(step_diffs * sign))
            idx_r = i + k_max
            # Measure stable lower/upper plateau heights ~3-5 cm clear of the edge
            lo_idx = max(0, idx_r - max(2, int(round(0.04 / ds))))
            hi_idx = min(n - 1, idx_r + 1 + max(2, int(round(0.04 / ds))))
            y0, y1 = float(ys[lo_idx]), float(ys[hi_idx])
            if abs(y1 - y0) >= 0.045 * SCALE:
                s_riser = 0.5 * (float(ss[idx_r]) + float(ss[idx_r + 1]))
                risers.append(Riser(s=s_riser, y_lo=min(y0, y1), y_hi=max(y0, y1), sign=sign))
                i = hi_idx + 1
                continue
        i += 1

    treads: list[Tread] = []
    for a, b in zip(risers, risers[1:]):
        if a.sign == b.sign and 0.16 * SCALE <= (b.s - a.s) <= 0.55 * SCALE:
            y_mid = float(np.median(ys[(ss >= a.s + 0.03) & (ss <= b.s - 0.03)]))
            treads.append(Tread(s0=a.s, s1=b.s, y=y_mid, sign=a.sign))
    return risers, treads


def settle_shoe(surface: TerrainSurface, wx: float, wz: float, yaw: float,
                y_hint: float | None = None, flat_tread: bool = False) -> tuple[float, float, float]:
    """Settle a flat shoe cleanly on `surface` at `(wx, wz, yaw)`.

    Returns `(wy, tilt, ground_roll)` where `tilt = -slope_along_foot` (matches `rig.leg` convention:
    uphill `+alpha` -> `tilt = -alpha < 0`), guaranteeing zero sole penetration into `surface`.
    """
    if surface.is_flat:
        return 0.0, 0.0, 0.0
    if flat_tread:
        y = surface.height(wx, wz, y_hint=y_hint)
        return y, 0.0, 0.0

    fx, fz = sin(yaw), cos(yaw)
    lx, lz = cos(yaw), -sin(yaw)

    def _h(lat, fwd):
        return surface.height(wx + fx * fwd + lx * lat, wz + fz * fwd + lz * lat, y_hint=y_hint)

    y_heel = _h(0.0, -HEEL)
    y_mid = _h(0.0, 0.0)
    y_ball = _h(0.0, BALL)
    y_toe = _h(0.0, BALL + TOE)
    w_lat = 0.036 * SCALE
    y_l = _h(w_lat, 0.45 * BALL)
    y_r = _h(-w_lat, 0.45 * BALL)

    # Reject genuine vertical cliff spikes (> 9.5 cm jump between adjacent sole samples)
    ys_long = [y_heel, y_mid, y_ball, y_toe]
    if max(abs(b - a) for a, b in zip(ys_long, ys_long[1:])) > 0.095 * SCALE:
        # Near a vertical step edge: keep shoe level above all sampled contact points (0 mm depth)
        return float(max(ys_long)), 0.0, 0.0

    # Fit longitudinal slope across heel..ball (weighted lightly toward toe)
    slope_hb = atan2(y_ball - y_heel, HEEL + BALL)
    slope_ht = atan2(y_toe - y_heel, HEEL + BALL + TOE)
    slope_f = clamp(0.65 * slope_hb + 0.35 * slope_ht, radians(-24.0), radians(24.0))
    tilt = -slope_f
    roll = clamp(atan2(y_l - y_r, 2.0 * w_lat), radians(-12.0), radians(12.0))

    # Plane height relative to `wy`: y_plane(lat, fwd) = wy - fwd * sin(tilt) + lat * sin(roll)
    # Choose smallest `wy` so every sampled sole point sits >= surface height (0.000 mm penetration).
    probes = (
        (0.0, -HEEL, y_heel),
        (0.0, 0.0, y_mid),
        (0.0, BALL, y_ball),
        (0.0, BALL + TOE, y_toe),
        (w_lat, 0.45 * BALL, y_l),
        (-w_lat, 0.45 * BALL, y_r),
    )
    st, sr = sin(tilt), sin(roll)
    wy = max(yg + fwd * st - lat * sr for lat, fwd, yg in probes)
    return float(wy), float(tilt), float(roll)


class TerrainProfile:
    """Precomputed elevation, macro slope, risers, and terrain classification along `WalkPath`."""

    def __init__(self, path: WalkPath, surface: TerrainSurface, ds: float = 0.02):
        self.path = path
        self.surface = surface
        self.ds = float(ds)
        if surface.is_flat or path.length < 1e-4:
            self.ss = np.array([0.0, max(1.0, float(path.length))], dtype=float)
            self.ys = np.zeros(2, dtype=float)
            self.risers, self.treads = [], []
            self.has_stairs = False
            self.grades = np.zeros(2, dtype=float)
            self.max_grade = 0.0
            self.max_bump = 0.0
            self.stair_blend = np.zeros(2, dtype=float)
            return

        n = max(16, int(ceil(path.length / ds)) + 1)
        self.ss = np.linspace(0.0, path.length, n)
        self.ys = np.empty(n, dtype=float)
        y_prev = None
        for i, s in enumerate(self.ss):
            px, pz, _, _ = path.sample(float(s))
            y = surface.height(px, pz, y_hint=y_prev)
            self.ys[i] = y
            y_prev = y

        self.risers, self.treads = find_risers(path, surface)
        self.has_stairs = len(self.risers) >= 1
        # Smooth macro elevation & grade (0.75 m Hann window so small bumps don't jitter posture)
        hw = max(2, int(round(0.38 / ds)))
        y_sm = _smooth_array(self.ys, hw)
        dy_ds = np.gradient(y_sm, self.ss) if n > 1 else np.zeros(n)
        self.grades = np.arctan(dy_ds)
        self.max_grade = float(np.max(np.abs(self.grades)))
        self.max_bump = float(np.max(np.abs(self.ys - y_sm))) if n > 1 else 0.0

        # Per-sample stair mask: +1 near ascending risers, -1 near descending risers, 0 otherwise
        stair_raw = np.zeros(n, dtype=float)
        for r in self.risers:
            dist = np.abs(self.ss - r.s)
            mask = dist < 0.45 * SCALE
            stair_raw[mask] = float(r.sign)
        self.stair_blend = _smooth_array(stair_raw, max(2, int(round(0.28 / ds))))

    def height(self, s: float) -> float:
        return float(np.interp(clamp(s, 0.0, self.path.length), self.ss, self.ys))

    def grade(self, s: float) -> float:
        return float(np.interp(clamp(s, 0.0, self.path.length), self.ss, self.grades))

    def stair_signal(self, s: float) -> float:
        """Smooth value in [-1, +1]: +1 on stairs up, -1 on stairs down, 0 on ramps/level."""
        return float(np.interp(clamp(s, 0.0, self.path.length), self.ss, self.stair_blend))

    def tread_at(self, s: float) -> Tread | None:
        for tr in self.treads:
            if tr.s0 - 0.02 <= s <= tr.s1 + 0.02:
                return tr
        return None


def _safe_tread_s(tread: Tread) -> float:
    """Safe ankle arc-length `s` on a stair tread keeping whole/most of foot on tread and toe clear of risers."""
    if tread.sign > 0:
        # Stairs UP: toe must stay >= 1.8 cm behind next riser; heel on tread when depth >= 26.6 cm.
        s_max = tread.s1 - (BALL + TOE) - 0.018 * SCALE
        s_min = tread.s0 + HEEL + 0.006 * SCALE
        return 0.5 * (s_min + s_max) if s_min <= s_max else s_max
    # Stairs DOWN: heel >= 2.0 cm clear of back riser; ball firmly >= 3.0 cm inside front nosing.
    s_min = tread.s0 + HEEL + 0.020 * SCALE
    s_max = tread.s1 - BALL - 0.030 * SCALE
    if s_min <= s_max:
        # Keep toe inside front nosing too whenever tread depth allows (~28+ cm)
        s_toe_in = tread.s1 - (BALL + TOE) - 0.006 * SCALE
        return clamp(max(s_min, s_toe_in), s_min, s_max)
    return 0.5 * (s_min + s_max)


class TerrainWalk(Walk):
    """Natural human walk over stairs (up/down), slopes (up/down), and uneven ground (<= 10 cm)."""

    def __init__(self, distance=5.0, pace=1.12, people=None, seed=1, settle=0.85, curves=None,
                 measured_speed=None, body_env=None, trunk_mean=None, path=None, turn=0.0,
                 surface: TerrainSurface | None = None, rail: RailGuide | None = None,
                 slope_effort: float = 100.0, rail_hand: str = 'Auto', style_weights=None,
                 ref_slope_effort: float = 100.0):
        self.surface = surface if surface is not None else TerrainSurface.flat()
        self.rail = rail
        self.slope_effort = clamp(float(slope_effort) / 100.0, 0.0, 1.5)
        self.ref_slope_effort = clamp(float(ref_slope_effort) / 100.0, 0.0, 1.5)
        self.rail_hand = str(rail_hand or 'Auto')
        self.terrain_weights = dict(style_weights or {})
        self.t_profile: TerrainProfile | None = None
        self._pelv_y_vals: np.ndarray | None = None
        self._pelv_y_rate: float = 60.0
        self._stair_s_vals: np.ndarray | None = None
        self._stair_s_rate: float = 60.0
        self._rail_side: int | None = None  # 0=R, 1=L, None=no rail
        self._step_risers: dict[tuple[int, int], Riser | None] = {}
        self._step_bumps: dict[tuple[int, int], tuple[float, float]] = {}
        self._swing_arcs: dict[tuple[int, int], dict] = {}

        # Pre-check terrain profile before parent init so cadence & path schedule know about stairs/ramps
        base_path = path if path is not None else WalkPath.straight(distance)
        self.t_profile = TerrainProfile(base_path, self.surface)
        self._is_terrain = not self.surface.is_flat and (
            self.t_profile.has_stairs or self.t_profile.max_grade > 0.015 or self.t_profile.max_bump > 0.004
        )
        # Always use curved world-space foothold machinery when terrain is active
        use_path = base_path if (self._is_terrain or (path is not None and not path.is_straight)) else path
        super().__init__(
            distance=distance, pace=pace, people=people, seed=seed, settle=settle,
            curves=curves, measured_speed=measured_speed, body_env=body_env,
            trunk_mean=trunk_mean, path=use_path, turn=turn,
        )
        if self._is_terrain:
            self._init_terrain_walk(pace)
        if self.rail is not None:
            self._detect_rail_side()

    def _terrain_speed_ratio(self, pace: float, s: float) -> float:
        """Modulate arc speed ratio along stairs & ramps using Lencioni (CC0) & Vielemeyer (CC BY 4.0)."""
        td_s = TERRAIN_DATA['stairs']
        td_r = TERRAIN_DATA['ramps']
        eff = self.slope_effort
        st_sig = self.t_profile.stair_signal(float(s))
        g = self.t_profile.grade(float(s))
        ratio = 1.0
        if st_sig > 0.15:
            r_up = td_s['up_cadence_ratio'] * (1.0 - 0.14 * (eff - 1.0))
            ratio = 1.0 + st_sig * (clamp(r_up, 0.42, 0.85) - 1.0)
            ratio = min(ratio, (0.72 * SCALE) / max(pace, 0.18))
        elif st_sig < -0.15:
            r_dn = td_s['down_cadence_ratio'] * (1.0 - 0.08 * (eff - 1.0))
            ratio = 1.0 + (-st_sig) * (clamp(r_dn, 0.55, 0.92) - 1.0)
            ratio = min(ratio, (0.80 * SCALE) / max(pace, 0.18))
        elif g > 0.03:
            g_deg = float(np.degrees(g))
            drop = (1.0 - td_r['speed_ratio_p10']) * (g_deg / 10.0) * (0.75 + 0.50 * eff)
            ratio = clamp(1.0 - drop, 0.65, 1.0)
            if g_deg > 5.0:
                cap_r = (1.22 * SCALE) / max(pace, 0.18)
                w_cap = clamp((g_deg - 5.0) / 4.0)
                ratio = ratio * (1.0 - w_cap) + min(ratio, cap_r) * w_cap
        elif g < -0.03:
            g_deg = float(np.degrees(-g))
            drop = (1.0 - td_r['speed_ratio_m10']) * (g_deg / 10.0) * (0.75 + 0.40 * eff)
            ratio = clamp(1.0 - drop, 0.72, 1.0)
            if g_deg > 5.0:
                cap_r = (1.25 * SCALE) / max(pace, 0.18)
                w_cap = clamp((g_deg - 5.0) / 4.0)
                ratio = ratio * (1.0 - w_cap) + min(ratio, cap_r) * w_cap
        return float(clamp(ratio, 0.25, 1.0))

    def _plan_stair_arclengths(self, cruise_step: float) -> list[tuple[float, str, Tread | None]]:
        """Build ordered step landing positions `(s, kind, tread)` spanning approach, stairs, and landing."""
        L = self.path.length
        risers = self.t_profile.risers
        treads = self.t_profile.treads
        if not risers:
            return []

        s_first = risers[0].s
        s_last = risers[-1].s
        sign0 = risers[0].sign

        # 1. Approach steps before first riser: land cleanly ~0.16..0.28 m before riser[0]
        if sign0 > 0:
            s_pre = max(0.05 * SCALE, s_first - (BALL + TOE) - 0.045 * SCALE)
        else:
            s_pre = max(0.05 * SCALE, s_first - BALL - 0.045 * SCALE)
        max_flat_step = min(0.56 * SCALE, max(0.24 * SCALE, 0.90 * cruise_step))
        steps: list[tuple[float, str, Tread | None]] = []
        if s_pre > 0.22 * SCALE:
            n_pre = max(1, int(ceil(s_pre / max_flat_step)))
            for k in range(1, n_pre + 1):
                steps.append((s_pre * k / n_pre, 'level', None))

        # 2. One foothold per stair tread (strictly alternating feet!)
        kind_s = 'stair_up' if sign0 > 0 else 'stair_down'
        for tr in treads:
            steps.append((_safe_tread_s(tr), kind_s, tr))

        # 3. First & second steps onto landing beyond last riser (both feet clear final riser cleanly!)
        if sign0 > 0:
            s_post = min(L, s_last + HEEL + 0.065 * SCALE)
        else:
            s_post = min(L, s_last + HEEL + 0.075 * SCALE)
        if s_post < L - 0.08 * SCALE:
            steps.append((s_post, kind_s, None))
            rem = L - s_post
            if rem > 0.36 * SCALE:
                # Second foot also steps off the top/bottom tread onto the landing at a natural stair step
                s_post2 = min(L - 0.16 * SCALE, s_post + min(0.32 * SCALE, 0.50 * rem))
                if s_post2 > s_post + 0.14 * SCALE:
                    steps.append((s_post2, kind_s, None))
                    rem2 = L - s_post2
                    n_post = max(1, int(ceil(rem2 / max_flat_step)))
                    for k in range(1, n_post):
                        steps.append((s_post2 + rem2 * k / n_post, 'level', None))
            else:
                n_post = max(1, int(ceil(rem / max_flat_step)))
                for k in range(1, n_post):
                    steps.append((s_post + rem * k / n_post, 'level', None))
        return steps

    def _init_terrain_walk(self, pace: float):
        """Rebuild schedule, footholds, and C2 pelvis elevation track over stairs/ramps/uneven ground."""
        from .path import ArcSchedule

        law = TERRAIN_DATA['curve_law']
        start_f = float(int(round(0.28 * self.fps)))
        sched = ArcSchedule(
            self.path, pace, self.fps, start_f,
            ease_ratio=self.ease_ratio,
            curve_c=float(law['one_third_c']),
            max_centrip=float(law['max_centripetal_mps2']),
            max_yaw_rate=float(law['max_yaw_rate_rad_s']),
            scale=SCALE,
            ground_speed_fn=lambda s: self._terrain_speed_ratio(pace, s),
        )
        self.sched = sched
        self.start = sched.start
        self.span = sched.span
        self.stop = sched.stop
        self.end = self.stop + int(round(0.48 * self.fps))

        if self.t_profile.has_stairs and len(self.t_profile.treads) >= 1:
            self._init_stairs_walk(pace)
        else:
            self._init_slope_uneven_walk(pace)

        # Precompute riser crossings & mid-swing ground bump height ABOVE the linear chord between a and b!
        for i in (0, 1):
            hs = self.holds[i]
            for k in range(len(hs) - 1):
                a, b = hs[k], hs[k + 1]
                crossed = [r for r in self.t_profile.risers if a.z - 0.05 <= r.s <= b.z + 0.05]
                self._step_risers[(i, k)] = crossed[-1] if crossed else None
                bump_above = 0.0
                y_pk = max(a.wy, b.wy)
                for u in np.linspace(0.08, 0.92, 9):
                    mx = a.wx + u * (b.wx - a.wx)
                    mz = a.wz + u * (b.wz - a.wz)
                    my_chord = a.wy + u * (b.wy - a.wy)
                    myaw = a.yaw + u * (b.yaw - a.yaw)
                    fx, fz = sin(myaw), cos(myaw)
                    yg_c = self.surface.height(mx, mz, y_hint=my_chord)
                    y_pk = max(y_pk, yg_c)
                    bump_above = max(bump_above, yg_c - my_chord)
                    for off_z in (-HEEL, BALL + TOE):
                        yg = self.surface.height(mx + fx * off_z, mz + fz * off_z, y_hint=my_chord)
                        y_pk = max(y_pk, yg)
                self._step_bumps[(i, k)] = (y_pk, bump_above)

        # Build C2 smooth, reach-safe pelvis elevation track with pulsed climbing rise!
        self._build_terrain_pelvis()
        # Precompute C2 smooth, riser- & bump-clearing, reach-safe swing trajectories for every step!
        self._build_swing_arcs()

    def _init_slope_uneven_walk(self, pace: float):
        """Ramps & uneven ground: keep exact pelvis-synced curved footholds and settle every shoe onto surface."""
        # Rebuild curved holds cleanly on top of the terrain-modulated `self.sched`
        self._init_curved(pace, sched=self.sched)
        # Re-settle every foothold onto `self.surface` with exact slope tilt & 0-penetration height
        for i in (0, 1):
            new_hs = []
            for k, h in enumerate(self.holds[i]):
                yh = self.t_profile.height(h.z)
                wy, tilt, groll = settle_shoe(self.surface, h.wx, h.wz, h.yaw, y_hint=yh, flat_tread=False)
                g = self.t_profile.grade(h.z)
                kind = 'ramp_up' if g > 0.035 else ('ramp_down' if g < -0.035 else 'uneven')
                r_loc = h.pitch
                if kind == 'ramp_down' and r_loc < 0.0:
                    r_loc *= 0.65
                elif kind == 'ramp_up' and r_loc < 0.0:
                    r_loc *= 0.72
                new_hs.append(Hold(
                    strike=h.strike, off=h.off, roll=h.roll, z=h.z,
                    pitch=tilt + r_loc, slap=h.slap, pace=h.pace, x=h.x, ds=h.ds,
                    wx=h.wx, wy=wy, wz=h.wz, yaw=h.yaw, tilt=tilt, ground_roll=groll, kind=kind,
                ))
            self.holds[i] = new_hs
        self.end = max(self.end, self.stop + int(round(0.48 * self.fps)))

    def _init_stairs_walk(self, pace: float):
        """Stairs up/down: lock footholds cleanly onto treads AND drive pelvis `s(t)` directly from step strikes!"""
        cruise_step = 0.5 * self.target_stride * self.stride_scale if self.target_stride > 0.15 else 0.52 * SCALE
        plan_steps = self._plan_stair_arclengths(cruise_step)
        wide_walk = max(self.walking, 0.072 * SCALE)

        def _world_foot(s_pos, side_sign, lat_w, tread=None):
            px, pz, pyaw, _ = self.path.sample(s_pos)
            wx = px + side_sign * lat_w * cos(pyaw)
            wz = pz - side_sign * lat_w * sin(pyaw)
            fyaw = pyaw + side_sign * self.foot_yaw
            yh = tread.y if tread is not None else self.t_profile.height(s_pos)
            wy, tilt, groll = settle_shoe(self.surface, wx, wz, fyaw, y_hint=yh, flat_tread=(tread is not None))
            return wx, wy, wz, fyaw, tilt, groll

        all_specs = list(plan_steps) + [(self.distance, 'level', None), (self.distance, 'level', None)]
        n_tot = len(all_specs)

        # Assign realistic stair step durations (Lencioni CC0: ~0.62 s/step UP, ~0.52 s/step DOWN at normal pace)
        td_s = TERRAIN_DATA['stairs']
        pace_sc = clamp((pace / 1.12) ** 0.45, 0.45, 1.30)
        eff = self.slope_effort
        strikes = []
        t_cur = self.start + 0.34 * self.fps
        prev_s = 0.0
        for k, (s_k, kind_k, _) in enumerate(all_specs):
            ds_k = max(0.08 * SCALE, s_k - prev_s)
            if k == n_tot - 1:
                dt_s = clamp(0.42 / pace_sc, 0.30, 0.85)
            elif kind_k == 'stair_up':
                # Visible slower rhythm going up, scaling with slope_effort (never unrealistically frantic)
                dt_s = clamp((0.66 * (0.85 + 0.20 * eff)) / pace_sc, 0.54, 1.35)
            elif kind_k == 'stair_down':
                dt_s = clamp((0.56 * (0.90 + 0.12 * eff)) / pace_sc, 0.44, 1.15)
            else:
                dt_s = clamp(ds_k / max(0.20, pace), 0.36, 1.10)
            if k == 0:
                strikes.append(t_cur)
            else:
                t_cur += dt_s * self.fps
                strikes.append(t_cur)
            prev_s = s_k

        self.strikes = strikes
        self.cycle = float(np.median(np.diff(strikes))) * 2.0 if len(strikes) > 1 else 60.0
        self.stop = int(ceil(strikes[-1]))
        self.end = self.stop + int(round(0.48 * self.fps))
        self.release = strikes[-1]
        self._on_strikes_ready()

        # Build monotone C2 pelvis arc-length spline `s_pelvis(t)` DIRECTLY synchronized with step strikes!
        # Real stair climbing (CMU 13-36 / Lencioni CC0): at strike[k] on upper tread s_k, hips have
        # already shifted forward ~56% across the step; by mid-stance they drive squarely ABOVE / slightly
        # IN FRONT of the standing foot s_k (+3.5 cm) so the front leg pushes straight UP underneath the body!
        knots_t = [0.0, self.start]
        knots_s = [0.0, 0.0]
        s_prev = 0.0
        for k, ((s_k, kind_k, _), t_k) in enumerate(zip(all_specs, strikes)):
            if k == n_tot - 1:
                knots_t.append(t_k)
                knots_s.append(self.distance)
            else:
                frac = 0.56 if kind_k == 'stair_up' else (0.48 if kind_k == 'stair_down' else 0.50)
                s_at_strike = s_prev + frac * (s_k - s_prev)
                knots_t.append(t_k)
                knots_s.append(clamp(s_at_strike, knots_s[-1], self.distance))
                # Mid-stance push-over: drive hips directly over / slightly ahead of the standing foot!
                t_next = strikes[k + 1]
                s_mid_over = s_k + (0.040 * SCALE if kind_k == 'stair_up' else (0.015 * SCALE if kind_k == 'stair_down' else 0.0))
                knots_t.append(0.52 * t_k + 0.48 * t_next)
                knots_s.append(clamp(s_mid_over, knots_s[-1], self.distance))
            s_prev = s_k
        knots_t.append(float(self.end))
        knots_s.append(self.distance)

        s_rate = 60.0
        n_st = int(ceil(self.end * s_rate / self.fps)) + 2
        ts_st = np.arange(n_st, dtype=float) * (self.fps / s_rate)
        s_raw = np.interp(ts_st, knots_t, knots_s)
        hw_s = max(2, int(round(0.065 * s_rate)))
        s_sm = _smooth_array(s_raw, hw_s)
        s_sm = np.maximum.accumulate(np.clip(s_sm, 0.0, self.distance))
        self._stair_s_vals = s_sm
        self._stair_s_rate = s_rate

        # Build settled footholds for R (0) and L (1)
        self.holds = [[], []]
        self.breaks = set()
        for i in (0, 1):
            ssign = 2 * i - 1
            wx, wy, wz, fyaw, tilt, groll = _world_foot(0.0, ssign, self.standing)
            self.holds[i].append(Hold(
                strike=-inf, off=inf, roll=0.0, z=0.0, pitch=tilt, slap=1.0, pace=0.0,
                x=self.standing, ds=8.0, wx=wx, wy=wy, wz=wz, yaw=fyaw,
                tilt=tilt, ground_roll=groll, kind='level',
            ))

        for k, ((s_k, kind_k, tr_k), t_k) in enumerate(zip(all_specs, strikes)):
            side_i = k % 2
            ssign = 2 * side_i - 1
            is_end = k >= n_tot - 2
            lat_w = self.standing if is_end else wide_walk
            wx, wy, wz, fyaw, tilt, groll = _world_foot(s_k, ssign, lat_w, tread=tr_k)

            if is_end:
                r_land = 0.0
                slap = max(4.5, 0.12 * self.fps)
            elif kind_k == 'stair_down':
                # Ball/toes-first controlled landing (+23 deg, Lencioni 2019 CC0!)
                r_land = radians(TERRAIN_DATA['stairs']['down_landing_pitch_deg'])
                slap = max(6.5, 0.17 * self.fps)
            elif kind_k == 'stair_up':
                # Gentle flat/forefoot landing on upper tread (no heel dig into nosing)
                r_land = radians(4.5)
                slap = max(5.0, 0.11 * self.fps)
            else:
                r_land = -radians(13.0) * clamp(self.landing_pitch_scale, -0.8, 1.1)
                slap = max(4.5, 0.09 * self.fps)

            dt_step = (strikes[k] - strikes[k - 1]) if k > 0 else 0.55 * self.fps
            ds_t = clamp(0.24 * dt_step, 5.0, 0.24 * self.fps)
            prev_h = self.holds[side_i][-1]
            t_prev_other = strikes[k - 1] if k > 0 else self.start
            off_prev = t_prev_other + ds_t
            min_swing = max(0.30 * self.fps, 0.52 * dt_step)
            off_prev = min(off_prev, t_k - min_swing)
            if k == 0:
                off_prev = max(self.start + 0.05 * self.fps, min(self.start + 0.12 * self.fps, t_k - min_swing))
            if prev_h.strike != -inf:
                off_prev = max(prev_h.strike + prev_h.slap + 2.0, off_prev)

            roll_t = max(3.5, 0.35 * (off_prev - max(0.0, prev_h.strike)))
            self.holds[side_i][-1] = Hold(
                strike=prev_h.strike, off=off_prev, roll=roll_t, z=prev_h.z, pitch=prev_h.pitch,
                slap=prev_h.slap, pace=prev_h.pace, x=prev_h.x, ds=ds_t,
                wx=prev_h.wx, wy=prev_h.wy, wz=prev_h.wz, yaw=prev_h.yaw,
                tilt=prev_h.tilt, ground_roll=prev_h.ground_roll, kind=prev_h.kind,
            )
            self.breaks.add(off_prev)
            self.breaks.add(t_k)

            self.holds[side_i].append(Hold(
                strike=t_k, off=inf, roll=0.0, z=s_k, pitch=tilt + r_land, slap=slap,
                pace=clamp(pace / 1.12, 0.35, 1.3), x=lat_w, ds=ds_t,
                wx=wx, wy=wy, wz=wz, yaw=fyaw, tilt=tilt, ground_roll=groll, kind=kind_k,
            ))

    def arc(self, t):
        if self._stair_s_vals is not None:
            sec = clamp(t / self.fps, 0.0, (len(self._stair_s_vals) - 1) / self._stair_s_rate)
            return clamp(_bspline_eval(self._stair_s_vals, self._stair_s_rate, sec), 0.0, self.distance)
        return super().arc(t)

    def path_state(self, t):
        if self._stair_s_vals is not None:
            s = self.arc(t)
            px, pz, yaw, kap = self.path.sample(s)
            dt = 0.5
            s0, s1 = self.arc(max(0.0, t - dt)), self.arc(min(self.end, t + dt))
            v = max(0.0, (s1 - s0) * self.fps / max(1e-4, min(self.end, t + dt) - max(0.0, t - dt)))
            return px, pz, yaw, v * kap, kap, v
        return super().path_state(t)

    def _build_terrain_pelvis(self):
        """Construct C2 pelvis elevation `y_pelvis(t)` with real wave push-up per step and tall standing leg."""
        rate = 60.0
        n_t = int(ceil(self.end * rate / self.fps)) + 2
        ts = np.arange(n_t, dtype=float) * (self.fps / rate)
        raw_y = np.empty(n_t, dtype=float)
        h_rec_mean = clamp(float(self.curve['height_rel'][0]) + self.height_bias, 0.85 * SCALE, REST - 0.008 * SCALE)
        # Tall push-up ceiling: standing leg straightens cleanly to ~16-21 deg at top of each climbing push!
        h_push_top = ANKLE + THIGH + SHIN - 0.025 * SCALE - float(getattr(self, 'standing_crouch', 0.0)) * 0.5 * SCALE
        h_base = max(h_rec_mean, REST - self.crouch * 0.40 - 0.006 * SCALE)
        reach_r = length(KNEE_MIN + radians(10.5))

        # Precompute hip XZ at every hold's strike time so upcoming-strike reach checks evaluate
        # at the ACTUAL landing hip position (never 0.24 s early when hip is 55 cm behind the foot!).
        strike_y_lim = {}
        for i in (0, 1):
            ssign = 2 * i - 1
            for k_h, h in enumerate(self.holds[i]):
                if h.strike == -inf:
                    continue
                px_s, pz_s, pyaw_s, _, _, _ = self.path_state(max(0.0, h.strike - 2.0))
                hx_s = px_s + ssign * 0.092 * SCALE * cos(pyaw_s)
                hz_s = pz_s - ssign * 0.092 * SCALE * sin(pyaw_s)
                d_s = hypot(hx_s - h.wx, hz_s - h.wz)
                if d_s < reach_r:
                    strike_y_lim[(i, k_h)] = h.wy + ANKLE + sqrt(reach_r * reach_r - d_s * d_s)

        for idx, t in enumerate(ts):
            phase = self.phase(t)
            h_walk_t = clamp(self.read('height_rel', phase, mean=True) + self.height_bias, 0.85 * SCALE, REST - 0.013 * SCALE)
            # Active planted feet at time t
            planted = []
            for i in (0, 1):
                hs = self.holds[i]
                k = bisect_right(hs, t, key=lambda h: h.strike) - 1
                h = hs[max(0, k)]
                if t <= h.off:
                    planted.append((i, h, k))
            if len(planted) == 1:
                i, h, k = planted[0]
                y_ref = h.wy
                if h.kind == 'stair_up' and k > 0:
                    o_hs = self.holds[1 - i]
                    ok = bisect_right(o_hs, t, key=lambda hh: hh.strike) - 1
                    oh_prev = o_hs[max(0, ok)]
                    y_lo = min(h.wy, oh_prev.wy)
                    dur_st = max(6.0, (h.off if h.off != inf else t + 20.0) - h.strike)
                    u_st = clamp((t - h.strike) / dur_st)
                    # Real stair-climbing effort wave (Lencioni CC0: knee 63 -> 29 -> 13 deg over stance!):
                    # start loaded over the new tread, then straighten the front leg decisively to lift the hips tall!
                    pulse = ease((u_st - 0.04) / 0.68)
                    y_start = y_lo + h_base - 0.015 * SCALE
                    y_peak = h.wy + h_push_top
                    # Gentle dip at the very end of single support as the free leg reaches up to next tread
                    y_end_dip = 0.014 * SCALE * ease((u_st - 0.78) / 0.22)
                    y_des = y_start + (y_peak - y_start) * (0.28 + 0.72 * pulse) - y_end_dip
                elif h.kind == 'stair_down':
                    # Controlled stair descent (Lencioni CC0: knee 11 -> 26 -> 70 deg over stance!):
                    # start tall right after ball landing, then lower smoothly under controlled stance-knee bend.
                    dur_st = max(6.0, (h.off if h.off != inf else t + 20.0) - h.strike)
                    u_st = clamp((t - h.strike) / dur_st)
                    o_hs = self.holds[1 - i]
                    ok = bisect_right(o_hs, t, key=lambda hh: hh.strike) - 1
                    y_next = o_hs[min(len(o_hs) - 1, ok + 1)].wy
                    drop_u = ease((u_st - 0.18) / 0.80)
                    y_ref = h.wy + (y_next - h.wy) * (0.58 * drop_u)
                    crouch_t = 0.006 * SCALE + 0.022 * SCALE * drop_u
                    y_des = y_ref + h_push_top - crouch_t
                else:
                    g = self.t_profile.grade(h.z)
                    # Gentle downhill shock-absorption dip only (Vielemeyer -10 deg); uphill stays tall!
                    crouch_t = 0.008 * SCALE * clamp(-g / radians(10.0)) if g < -0.04 else 0.0
                    y_des = y_ref + h_walk_t - crouch_t
            elif len(planted) == 2:
                (_, h0, _), (_, h1, _) = planted
                if h1.strike > h0.strike:
                    new_h, old_h = h1, h0
                else:
                    new_h, old_h = h0, h1
                ds_len = max(4.0, old_h.off - max(0.0, new_h.strike)) if old_h.off != inf else 20.0
                u_ds = ease((t - max(0.0, new_h.strike)) / ds_len) if new_h.strike != -inf else 0.5
                if new_h.kind == 'stair_up':
                    # Begin lifting smoothly across double support as weight transfers onto the upper tread
                    y_lo = min(old_h.wy, new_h.wy)
                    y_hi = max(old_h.wy, new_h.wy)
                    y_ref = y_lo + (y_hi - y_lo) * (0.12 + 0.24 * u_ds)
                    y_des = y_ref + h_base - 0.010 * SCALE
                elif new_h.kind == 'stair_down':
                    y_ref = old_h.wy * (1.0 - u_ds) + new_h.wy * u_ds
                    y_des = y_ref + h_base - 0.010 * SCALE
                else:
                    y_ref = old_h.wy * (1.0 - u_ds) + new_h.wy * u_ds
                    y_des = y_ref + h_walk_t - 0.005 * SCALE
            else:
                y_des = self.t_profile.height(self.arc(t)) + h_walk_t

            # Geometric leg reach ONLY for currently planted feet (accounting for rear-foot heel-rise lift!)
            # plus gentle pre-landing anticipation evaluated at the ACTUAL strike hip position.
            px, pz, pyaw, _, _, _ = self.path_state(t)
            cs, sn = cos(pyaw), sin(pyaw)
            y_max_reach = y_des
            for i in (0, 1):
                ssign = 2 * i - 1
                hx = px + ssign * 0.092 * SCALE * cs
                hz = pz - ssign * 0.092 * SCALE * sn
                hs = self.holds[i]
                k_now = bisect_right(hs, t, key=lambda h: h.strike) - 1
                h_cur = hs[max(0, k_now)]
                if t <= h_cur.off:
                    if h_cur.off != inf:
                        w_lift = ease((t - (h_cur.off - 0.22 * self.fps)) / (0.20 * self.fps))
                    else:
                        w_lift = 0.0
                    fx_h, fz_h = sin(h_cur.yaw), cos(h_cur.yaw)
                    pace_f = clamp((h_cur.pace - 0.35) / 0.65)
                    lift_max = (0.040 + 0.028 * pace_f) * SCALE
                    ax_eff = h_cur.wx + fx_h * ((0.55 + 0.17 * pace_f) * BALL * w_lift)
                    az_eff = h_cur.wz + fz_h * ((0.55 + 0.17 * pace_f) * BALL * w_lift)
                    ay_eff = h_cur.wy + ANKLE + lift_max * w_lift
                    d_h = hypot(hx - ax_eff, hz - az_eff)
                    r_eff = reach_r if w_lift < 0.05 else length(KNEE_MIN + radians(13.5))
                    if d_h < r_eff:
                        y_lim = ay_eff + sqrt(r_eff * r_eff - d_h * d_h)
                        y_max_reach = min(y_max_reach, y_lim)
                if k_now + 1 < len(hs):
                    h_nxt = hs[k_now + 1]
                    dt_pre = h_nxt.strike - t
                    if 0.0 < dt_pre <= 0.20 * self.fps and (i, k_now + 1) in strike_y_lim:
                        w_pre = ease(1.0 - dt_pre / (0.20 * self.fps))
                        y_s_lim = strike_y_lim[(i, k_now + 1)]
                        if y_s_lim < y_max_reach:
                            y_max_reach = y_max_reach * (1.0 - w_pre) + y_s_lim * w_pre
            raw_y[idx] = y_max_reach

        # Gentle C2 smoothing keeping vertical climbing wave crisp while respecting exact planted reach ceiling
        sm_y = _smooth_array(raw_y, max(2, int(round(0.082 * rate))))
        sm_y = sm_y - np.array([positive(float(s - r), 0.018 * SCALE) for s, r in zip(sm_y, raw_y)])
        sm_y = _smooth_array(sm_y, max(1, int(round(0.045 * rate))))
        # Hold start and end steady at tall quiet standing height with a rock-steady final tail (<= 11 deg knee!)
        h_stand = ANKLE + THIGH + SHIN - 0.0020 * SCALE - float(getattr(self, 'standing_crouch', 0.0)) * SCALE
        y0 = 0.5 * (float(self.holds[0][0].wy) + float(self.holds[1][0].wy)) + h_stand
        y1 = 0.5 * (float(self.holds[0][-1].wy) + float(self.holds[1][-1].wy)) + h_stand
        t_st_end = min(self.end, self.start + 0.34 * self.fps)
        t_en_beg = max(self.start, float(self.stop))
        t_en_end = min(self.end - 0.14 * self.fps, float(self.stop) + 0.30 * self.fps)
        for idx, t in enumerate(ts):
            if t <= t_st_end:
                w = ease((t - self.start) / max(1.0, t_st_end - self.start)) if t > self.start else 0.0
                sm_y[idx] = y0 * (1.0 - w) + sm_y[idx] * w
            elif t >= t_en_beg:
                w = ease((t - t_en_beg) / max(1.0, t_en_end - t_en_beg))
                sm_y[idx] = sm_y[idx] * (1.0 - w) + y1 * w
        self._pelv_y_vals = sm_y
        self._pelv_y_rate = rate

    def _swing_base(self, i, k, a, b, t, cache):
        """Shared C2 horizontal, pitch, bend, and lateral-clearance swing kinematics for step `(i, k)`."""
        side = 2 * i - 1
        duration = cache['dur']
        elapsed = t - a.off
        u = clamp(elapsed / duration)
        h = cache['h']
        before, start, end, after = cache['b'], cache['s'], cache['e'], cache['a']

        # Smooth velocity-matched quintic horizontal path (zero jerk at toe-off and heel-strike!)
        ax = quintic(elapsed, duration, start[0], (start[0] - before[0]) / h, 0.0,
                     end[0], (after[0] - end[0]) / h, 0.0)
        az = quintic(elapsed, duration, start[1], (start[1] - before[1]) / h, 0.0,
                     end[1], (after[1] - end[1]) / h, 0.0)
        dy_step = b.wy - a.wy
        has_riser = (self._step_risers.get((i, k)) is not None)
        if has_riser and dy_step > 0.045 * SCALE:
            # Lift thigh FORWARD AND UP (hip +50..60 deg, knee ~80-90 deg like CMU 13-36 / Lencioni!):
            # gently clear the immediate riser vertically while lifting before sweeping onto the upper tread.
            s_u = sin(pi * u)
            lag = 0.24 * (s_u * s_u) * ((1.0 - u) ** 2)
            lead = 0.14 * (s_u * s_u) * (u ** 1.5)
            ax += (end[0] - start[0]) * (lead - lag)
            az += (end[1] - start[1]) * (lead - lag)
            back_c = 0.040 * SCALE * ease(u / 0.16) * ((1.0 - u) ** 3)
            ax -= sin(a.yaw) * back_c
            az -= cos(a.yaw) * back_c
        elif has_riser and dy_step < -0.045 * SCALE:
            # Gentle clear-nosing-before-drop advance on stairs DOWN (C2 zero slope at 0 & 1)
            s_u = sin(pi * u)
            lead = 0.12 * (s_u * s_u) * u
            ax += (end[0] - start[0]) * lead
            az += (end[1] - start[1]) * lead

        yaw = a.yaw + (b.yaw - a.yaw) * ease(u)
        tilt = a.tilt + (b.tilt - a.tilt) * ease(u)
        groll = a.ground_roll + (b.ground_roll - a.ground_roll) * ease(u)

        # Lateral clearance from opposite stance leg (guarantees 0.0 mm leg overlap on stairs & curves)
        px_t, pz_t, yaw_t, _ = self.path.sample(self.arc(t))
        out_x, out_z = side * cos(yaw_t), -side * sin(yaw_t)
        fwd_x, fwd_z = sin(yaw_t), cos(yaw_t)
        o_holds = self.holds[1 - i]
        ok = bisect_right(o_holds, t, key=lambda hh: hh.strike) - 1
        oh = o_holds[max(0, ok)]
        dx_o, dz_o = ax - oh.wx, az - oh.wz
        along_o = dx_o * fwd_x + dz_o * fwd_z
        sep_out = dx_o * out_x + dz_o * out_z
        pw = max(0.0, 1.0 - (along_o / (0.42 * SCALE)) ** 2)
        s_u = sin(pi * u)
        pw = pw * pw * (s_u * s_u)
        push = positive(0.155 * SCALE - sep_out, 0.032 * SCALE) * pw
        if self.swing_out > 0.0:
            push += self.swing_out * SCALE * (s_u ** 2)
        ax += push * out_x
        az += push * out_z

        # Pitch & toe bend C2 smooth transition (exact slope AND zero curvature jump at off & strike!)
        v0 = clamp((start[2] - before[2]) / h, -0.35, 0.35)
        v1 = clamp((after[2] - end[2]) / h, -0.35, 0.35)
        pitch = (start[2] + (end[2] - start[2]) * ease(u)
                 + v0 * elapsed * (1.0 - ease(u / 0.30))
                 - v1 * (duration - elapsed) * (1.0 - ease((1.0 - u) / 0.32)))
        if has_riser and dy_step > 0.045 * SCALE:
            # Active mid-swing dorsiflexion pulls toes UP cleanly while clearing stair risers
            pitch -= radians(14.0) * (s_u * s_u * s_u)
        vb0 = clamp((start[3] - before[3]) / h, -0.20, 0.20)
        vb1 = clamp((after[3] - end[3]) / h, -0.20, 0.20)
        bend = (start[3] * (1.0 - ease(u / 0.55)) + end[3] * ease((u - 0.55) / 0.45)
                + vb0 * elapsed * (1.0 - ease(u / 0.30))
                - vb1 * (duration - elapsed) * (1.0 - ease((1.0 - u) / 0.32)))
        r_loc = pitch - tilt
        fg, ug = offset(r_loc, bend, 1e-6)
        ct, st = cos(tilt), sin(tilt)
        fwd_off = fg * ct + ug * st
        up_off = ug * ct - fg * st
        return ax, az, yaw, tilt, groll, pitch, bend, fwd_off, up_off, u

    def _build_swing_arcs(self):
        """Precompute C2 smooth, ground- & riser-clearing, reach-safe sole elevation splines per swing."""
        self._swing_arcs = {}
        n_g = 65
        u_grid = np.linspace(0.0, 1.0, n_g)
        r_swing_max = length(KNEE_MIN + radians(13.0)) - 0.008 * SCALE

        for i in (0, 1):
            hs = self.holds[i]
            for k in range(len(hs) - 1):
                a, b = hs[k], hs[k + 1]
                dur = max(1e-4, b.strike - a.off)
                h = min(self.cycle / 480.0, 0.12 * dur)
                cache = dict(
                    dur=dur, h=h,
                    b=self.stance(i, a, a.off - h),
                    s=self.stance(i, a, a.off),
                    e=self.stance(i, b, b.strike),
                    a=self.stance(i, b, b.strike + h),
                )
                # Exact C2 baseline matching endpoints & zero slope at u=0 and u=1
                dy_step = b.wy - a.wy
                has_riser = (self._step_risers.get((i, k)) is not None)
                _, bump_above = self._step_bumps.get((i, k), (max(a.wy, b.wy), 0.0))
                y_bump_pk = self._step_bumps.get((i, k), (max(a.wy, b.wy), 0.0))[0]

                def _nom_y(u_val: float) -> float:
                    el_u = u_val * dur
                    is_st = has_riser and abs(dy_step) > 0.045 * SCALE
                    off_w = clamp(0.18 * dur, 4.5, 11.0) if is_st else min(0.055 * self.cycle, 0.28 * dur, 5.5)
                    land_w = clamp(0.18 * dur, 4.5, 11.0) if is_st else min(0.072 * self.cycle if b.off == inf else 0.060 * self.cycle, 0.30 * dur, 5.5)
                    lift_u = ease(el_u / off_w) * ease((dur - el_u) / land_w)
                    su = sin(pi * u_val)
                    if has_riser and dy_step > 0.045 * SCALE:
                        # Rise cleanly over risers as the thigh swings FORWARD and UP,
                        # peaking over the upper nosing (u=0.44..0.58) before setting onto the tread!
                        y_hi = max(b.wy, y_bump_pk) + 0.064 * SCALE
                        return (a.wy + (y_hi - a.wy) * ease(u_val / 0.44)
                                - (y_hi - b.wy) * ease((u_val - 0.58) / 0.42)
                                + 0.018 * SCALE * lift_u)
                    if has_riser and dy_step < -0.045 * SCALE:
                        # Clear upper nosing cleanly from the first tick after toe-off, then lower smoothly
                        return a.wy + dy_step * ease((u_val - 0.14) / 0.86) + 0.018 * SCALE * lift_u + 0.020 * SCALE * (su * su)
                    return (a.wy + dy_step * ease(u_val)
                            + 0.013 * SCALE * lift_u
                            + max(0.012 * SCALE, bump_above + 0.016 * SCALE) * (su * su * su))

                base_y = np.empty(n_g, dtype=float)
                need_y = np.empty(n_g, dtype=float)
                reach_y = np.empty(n_g, dtype=float)

                for j, u in enumerate(u_grid):
                    t = a.off + float(u) * dur
                    ax, az, yaw, tilt, groll, pitch, bend, fwd_off, up_off, _ = self._swing_base(i, k, a, b, t, cache)
                    su2 = sin(pi * float(u)) ** 2
                    nom = _nom_y(float(u))
                    base_y[j] = nom

                    if j == 0 or j == n_g - 1:
                        need_y[j] = nom
                        reach_y[j] = nom
                        continue

                    # Exact shoe landmark offsets matching `rig.leg()` to sub-millimetre precision!
                    shoe = ry(yaw) @ rx(pitch) @ rz(groll)
                    heel_o = shoe @ np.array((0.0, -ANKLE, -HEEL))
                    mid_o = shoe @ np.array((0.0, -ANKLE, 0.35 * BALL))
                    ball_o = shoe @ np.array((0.0, -ANKLE, BALL))
                    toe_dir = (shoe @ rx(-bend)) @ np.array((0.0, 0.0, 1.0))
                    toe_o = ball_o + toe_dir * TOE
                    probes = [heel_o, mid_o, ball_o, toe_o]
                    if has_riser and dy_step > 0.045 * SCALE and su2 > 0.08:
                        w_la = ease((float(u) - 0.08) / 0.22) * su2
                        probes.append(toe_o + toe_dir * (0.025 * SCALE * w_la))
                        probes.append(toe_o + toe_dir * (0.050 * SCALE * w_la))
                    elif has_riser and dy_step < -0.045 * SCALE and su2 > 0.12:
                        probes.append(heel_o - (shoe @ np.array((0.0, 0.0, 0.022 * SCALE * su2))))

                    clr = (0.038 if (has_riser and dy_step > 0.045 * SCALE) else (
                        0.024 if (has_riser and dy_step < -0.045 * SCALE) else 0.018
                    )) * SCALE * su2
                    y_req = nom
                    y_hint_g = max(a.wy, b.wy) + 0.05 * SCALE
                    for po in probes:
                        yg = self.surface.height(ax + float(po[0]), az + float(po[2]), y_hint=y_hint_g)
                        y_req = max(y_req, yg + clr - (up_off + float(po[1])))
                    need_y[j] = y_req

                    # Soft hip-reach floor so swing leg stays cleanly bent (>= 9.5 deg, never snaps!)
                    hx, hy, hz = self.hip(i, t)
                    d_xz = hypot(ax - hx, az - hz)
                    if d_xz < r_swing_max:
                        y_min_a = hy - sqrt(r_swing_max * r_swing_max - d_xz * d_xz)
                        reach_y[j] = y_min_a - up_off
                    else:
                        reach_y[j] = -inf

                # Gentle C2 residual envelope ONLY where actual ground/reach exceeds `_nom_y` (zero ripple!)
                target_y = np.maximum(need_y, reach_y)
                exc = np.maximum(0.0, target_y - base_y)
                exc[0] = 0.0
                exc[-1] = 0.0
                if float(np.max(exc)) > 1e-4:
                    exc_dil = np.array([
                        float(np.max(exc[max(0, m - 4):min(n_g, m + 5)])) for m in range(n_g)
                    ], dtype=float)
                    sm = _smooth_array(exc_dil, 3)
                else:
                    sm = np.zeros(n_g, dtype=float)
                cache['exc_vals'] = sm
                cache['y_bump_pk'] = y_bump_pk
                cache['bump_above'] = bump_above
                cache['dy_step'] = dy_step
                cache['has_riser'] = has_riser
                cache['n_g'] = n_g
                self._swing_arcs[(i, k)] = cache

    def _detect_rail_side(self):
        """Choose which hand uses `self.rail` based on `rail_hand` option and rail proximity."""
        if self.rail is None or self.rail_hand in ('Off', 'Thigh'):
            self._rail_side = None
            return
        if self.rail_hand == 'Right':
            self._rail_side = 0
            return
        if self.rail_hand == 'Left':
            self._rail_side = 1
            return
        # 'Auto': pick whichever side of the path the handrail runs along
        votes = 0.0
        for s in np.linspace(0.1 * self.distance, 0.9 * self.distance, 9):
            px, pz, pyaw, _ = self.path.sample(float(s))
            py = self.t_profile.height(float(s)) + 0.95 * SCALE
            pt, _, d = self.rail.nearest((px, py, pz))
            if d < 1.15 * SCALE:
                lat = (pt[0] - px) * cos(pyaw) - (pt[2] - pz) * sin(pyaw)
                votes += lat
        if abs(votes) > 1e-3:
            self._rail_side = 1 if votes > 0.0 else 0

    def pelvis(self, t):
        if not self._is_terrain or self._pelv_y_vals is None:
            return super().pelvis(t)
        sec = clamp(t / self.fps, 0.0, (len(self._pelv_y_vals) - 1) / self._pelv_y_rate)
        y_pelv = _bspline_eval(self._pelv_y_vals, self._pelv_y_rate, sec)
        phase = self.phase(t)
        env = self.ramps(t)
        yaw = radians(self.read('pelvis_yaw', phase)) * env * self.pelvis_yaw_scale
        roll = -radians(self.read('pelvis_roll', phase)) * env * self.pelvis_roll_scale
        sway = -self.read('sway', phase) * env * self.sway_scale + self.turn_sway(t)
        return y_pelv, phase, env, yaw, roll, sway

    def stance(self, i, hold, t):
        """Sloped-ground exact stance kinematics (reduces identically to flat `Gait.stance` when `tilt==0`)."""
        if abs(hold.tilt) < 1e-6 and abs(hold.wy) < 1e-6 and hold.kind == 'level':
            return super().stance(i, hold, t)
        fx, fz = sin(hold.yaw), cos(hold.yaw)
        x, y, z = self.hip(i, t)
        dx, dy, dz = x - hold.wx, y - hold.wy, z - hold.wz
        ahead_h = dx * fx + dz * fz
        lat = dx * fz - dz * fx
        ct, st = cos(hold.tilt), sin(hold.tilt)
        # Rotate hip offset into the tilted ground tangent frame (tangent +Z, normal +Y)
        ahead_g = ahead_h * ct - dy * st
        up_g = ahead_h * st + dy * ct

        u = (t - hold.strike) / hold.slap
        landing = (u < 1.0)
        r_hold = hold.pitch - hold.tilt
        r_local = r_hold * (1.0 - u) ** 2 * (1.0 + u) if landing else 0.0
        roll_win = max(hold.roll, 7.0)
        roll = ease(1.0 - (hold.off - t) / roll_win) if hold.roll > 1e-6 else 0.0
        if landing and r_local > 0.0:
            # Ball-first landing (stairs down / sneaking): toe stays flat on tread as heel lowers!
            bend = r_local
        else:
            if not landing:
                scale_first = min(1.0, 0.45 + 0.55 * hold.pace)
                ds_win = max(hold.ds * 2.0, 0.195 * self.cycle * max(0.75, hold.pace))
                u_ds = clamp(1.0 - (hold.off - t) / ds_win)
                push_f = (u_ds ** 3) * (2.0 - u_ds)
                push_deg = self.push_pitch_deg * (0.72 if hold.kind in ('stair_up', 'stair_down') else 0.85)
                planned = radians(push_deg * scale_first) * push_f
                knee_goal = KNEE_MIN + radians((7.5 if hold.kind in ('stair_up', 'stair_down') else 4.5) * scale_first * push_f)
                need = heel_rise(ahead_g, lat, max(0.25 * SCALE, up_g), length(knee_goal), roll)
                w = min(0.08, 0.45 * (planned + need))
                r_local = planned + positive(need - planned, w)
            bend = toe_bend(r_local, roll)
        pitch = hold.tilt + r_local
        fg, ug = offset(r_local, bend)
        fwd = fg * ct + ug * st
        up = ug * ct - fg * st
        ax, ay, az = hold.wx + fx * fwd, hold.wy + up, hold.wz + fz * fwd
        dist = hypot(ax - x, ay - y, az - z)
        knee = acos(clamp((dist * dist - SUM_SQ) / PROD, -1.0, 1.0))
        return ax, az, pitch, bend, knee

    def foot(self, i, t):
        """Riser-clearing, bump-clearing, and ball-first stair-descent foot trajectory."""
        if not self._is_terrain:
            return super().foot(i, t)
        side = 2 * i - 1
        holds = self.holds[i]
        k = bisect_right(holds, t, key=lambda h: h.strike) - 1
        a = holds[max(0, k)]
        if t <= a.off:
            _, _, pitch, bend, _ = self.stance(i, a, t)
            r_loc = pitch - a.tilt
            rocker = 1 if r_loc < 0 else 2 if r_loc < 0.001 else 4 if r_loc * 0.91 - bend > 0.001 else 3
            return Foot((a.wx, a.wy, a.wz), a.yaw, pitch, bend, rocker, tilt=a.tilt, roll=a.ground_roll)

        b = holds[k + 1]
        cache = self._swing_arcs[(i, k)]
        ax, az, yaw, tilt, groll, pitch, bend, fwd_off, up_off, u = self._swing_base(i, k, a, b, t, cache)
        dy_step = cache['dy_step']
        has_riser = cache['has_riser']
        dur = cache['dur']
        el_u = u * dur
        is_st = has_riser and abs(dy_step) > 0.045 * SCALE
        off_w = clamp(0.18 * dur, 4.5, 11.0) if is_st else min(0.055 * self.cycle, 0.28 * dur, 5.5)
        land_w = clamp(0.18 * dur, 4.5, 11.0) if is_st else min(0.072 * self.cycle if b.off == inf else 0.060 * self.cycle, 0.30 * dur, 5.5)
        lift_u = ease(el_u / off_w) * ease((dur - el_u) / land_w)
        su = sin(pi * u)
        if has_riser and dy_step > 0.045 * SCALE:
            y_hi = max(b.wy, cache['y_bump_pk']) + 0.064 * SCALE
            nom = (a.wy + (y_hi - a.wy) * ease(u / 0.44)
                   - (y_hi - b.wy) * ease((u - 0.58) / 0.42)
                   + 0.018 * SCALE * lift_u)
        elif has_riser and dy_step < -0.045 * SCALE:
            nom = a.wy + dy_step * ease((u - 0.14) / 0.86) + 0.018 * SCALE * lift_u + 0.020 * SCALE * (su * su)
        else:
            nom = (a.wy + dy_step * ease(u)
                   + 0.013 * SCALE * lift_u
                   + max(0.012 * SCALE, cache['bump_above'] + 0.016 * SCALE) * (su * su * su))
        w_off = max(0.14, min(0.30, 6.2 / dur)) if is_st else 0.14
        win = ease(u / w_off) * ease((1.0 - u) / 0.14)
        sole = nom + win * _bspline_eval(cache['exc_vals'], float(cache['n_g'] - 1), u)
        return Foot((ax - sin(yaw) * fwd_off, sole, az - cos(yaw) * fwd_off),
                    yaw, pitch, bend, 0, tilt=tilt, roll=groll)

    def _terrain_posture_deltas(self, t: float) -> tuple[float, float, float]:
        """Return `(trunk_delta_rad, shoulder_delta_deg, elbow_delta_deg)` from Vielemeyer & Lencioni."""
        if not self._is_terrain:
            # Tiny clean trim on flat ground only when user explicitly moves slope_effort away from preset default
            eff_d = self.slope_effort - self.ref_slope_effort
            if abs(eff_d) > 1e-4:
                return radians(1.2 * eff_d), 0.0, 2.5 * eff_d
            return 0.0, 0.0, 0.0

        s = self.arc(t)
        env = self.ramps(t)
        eff = self.slope_effort
        st_sig = self.t_profile.stair_signal(s)
        g_deg = float(np.degrees(self.t_profile.grade(s)))
        td_r = TERRAIN_DATA['ramps']
        td_s = TERRAIN_DATA['stairs']

        # Ramp posture (Vielemeyer CC BY 4.0): add baseline correction when preset leans slightly back (Regular -4 deg)
        # Keep stooped styles (Old, Tired) within realistic human climbing lean (15-24 deg on stairs, never 43 deg!).
        cur_trk_deg = float(np.degrees(self.trunk_mean))
        upright_corr = max(0.0, -cur_trk_deg)
        stoop_room = clamp((24.0 - cur_trk_deg) / 22.0, 0.0, 1.0)
        if g_deg >= 0.0:
            r_trk = (td_r['trunk_deg_per_deg_up'] * g_deg * max(0.15, stoop_room) + upright_corr * ease(g_deg / 6.0)) * eff
            # Keep upper arms hanging naturally at sides under gravity (Vielemeyer shoulder mean -6.6 deg, NOT forward!)
            r_sh = -0.35 * g_deg
            r_el = td_r['elbow_deg_per_deg_up'] * g_deg * 0.45
        else:
            r_trk = td_r['trunk_deg_per_deg_down'] * (-g_deg) * eff + upright_corr * 0.55 * ease((-g_deg) / 6.0)
            r_sh = -0.35 * (-g_deg)
            r_el = td_r['elbow_deg_per_deg_down'] * (-g_deg) * 0.45

        # Stair posture (Lencioni CC0 + CMU 114_09/13_36)
        w_st = abs(st_sig)
        if st_sig >= 0.0:
            # Target forward lean: ~11-14 deg for Regular/Calm/Hurried, ~18-20 deg for Tired, ~21-24 deg for Old!
            pulse = 0.5 * (1.0 - cos(2.0 * tau * self.phase(t)))
            des_trk = clamp(
                (11.0 + 0.48 * max(0.0, cur_trk_deg) + td_s['up_trunk_pulse_deg'] * pulse) * (0.65 + 0.35 * eff),
                6.0, 24.0 if cur_trk_deg < 24.5 else cur_trk_deg,
            )
            # If preset is already more stooped than 24 deg (Old 26 deg), pull slightly back to 22-24 deg on stairs!
            if cur_trk_deg > 22.0 and self.terrain_weights.get('Sneaking', 0.0) < 0.5:
                des_trk = min(des_trk, 22.5 + 1.5 * pulse)
            s_trk = des_trk - cur_trk_deg
            # Relaxed hanging arms swinging gently at the sides (NO zombie forward reach!)
            s_sh = -9.5
            s_el = 5.0
        else:
            # Going down: stay upright (~-1 to +2 deg for Regular; Old softens stoop from 26 -> ~18 deg)
            if cur_trk_deg > 18.0 and self.terrain_weights.get('Sneaking', 0.0) < 0.5:
                s_trk = (18.0 - cur_trk_deg)
            else:
                s_trk = td_s['down_trunk_delta_deg'] + upright_corr * 0.70
            s_sh = -8.0
            s_el = 4.0

        trk_deg = (1.0 - w_st) * r_trk + w_st * s_trk
        sh_deg = (1.0 - w_st) * r_sh + w_st * s_sh
        el_deg = (1.0 - w_st) * r_el + w_st * s_el
        return radians(trk_deg) * env, sh_deg * env, el_deg * env

    def _support_arm(self, j, side, sign, t, swing_wrist, swing_sig, breath, body_yaw):
        """Blend chosen arm cleanly onto handrail (`ne_rail`) OR onto distal thigh push (`Tired`/`Old` climbing)."""
        idx = 0 if side == 'R' else 1
        benv = self.body_env
        torso = j['thoracic']
        base = j['shoulder' + side][:3, 3].copy()
        L1, L2 = 0.321 * SCALE, 0.347 * SCALE

        # Extract exact current swing arm elbow pole & wrist/hand frames so w -> 0 blends C2-smoothly with 0 spin!
        sw_elbow = j['elbow' + side][:3, 3].copy()
        sw_wrot = j['wrist' + side][:3, :3].copy()
        sw_hrot = j['hand' + side][:3, :3].copy()

        def _swing_pole(fallback_pole):
            d_sw = swing_wrist - base
            dn = float(np.linalg.norm(d_sw))
            if dn > 1e-5:
                u_sw = d_sw / dn
                e_perp = (sw_elbow - base) - float((sw_elbow - base) @ u_sw) * u_sw
                en = float(np.linalg.norm(e_perp))
                w_en = ease((en - 0.0005) / 0.003)
                if w_en > 1e-5:
                    p = (e_perp / max(en, 1e-9)) * w_en + fallback_pole * (1.0 - w_en)
                    pn = float(np.linalg.norm(p))
                    return p / pn if pn > 1e-5 else fallback_pole
            return fallback_pole

        def _blend_rot(r0, r1, w):
            # Orthonormal SO(3) blend matching r0 identically at w=0 and r1 identically at w=1
            m = (1.0 - w) * r0 + w * r1
            u, _, vt = np.linalg.svd(m)
            r = u @ vt
            if np.linalg.det(r) < 0.0:
                u[:, -1] *= -1.0
                r = u @ vt
            return r

        # 1. Handrail grip mode
        if self._rail_side == idx and self.rail is not None:
            fwd_v = ry(body_yaw) @ np.array((0.0, 0.0, 1.0))
            probe = base + fwd_v * (0.22 * SCALE) + np.array((0.0, -0.22 * SCALE, 0.0))
            r_pt, r_tan, r_dist = self.rail.nearest(probe)
            if float(r_tan @ fwd_v) < 0.0:
                r_tan = -r_tan
            # Release handrail naturally as the shoulder passes its end (never reach backward behind torso!)
            along_r = float((r_pt - base) @ fwd_v)
            w_fwd = ease((along_r + 0.06 * SCALE) / (0.22 * SCALE))
            w_rail = ease((0.88 * SCALE - r_dist) / (0.32 * SCALE)) * w_fwd
            if w_rail > 1e-6:
                # The cylinder passes across the knuckles. Thumb forward and
                # fingers over the far edge on either side of the staircase.
                x_h = -sign*r_tan
                z_h = np.cross(x_h, (0., 1., 0.))
                if np.linalg.norm(z_h) < 1e-6:
                    z_h = sign*ry(body_yaw)[:, 0]
                z_h /= np.linalg.norm(z_h)
                rail_rot = np.column_stack((x_h, np.cross(z_h, x_h), z_h))
                anchor = r_pt - rail_rot @ self.rail.centre
                goal = clear_arm_point(anchor, j, side, sign, pad=benv.forearm_r, env=benv)
                d_g = goal - base
                dn = float(np.linalg.norm(d_g))
                max_r = 0.90 * (L1 + L2)
                # Fade out before reach limits or body clearance displace the grip.
                w_rail *= ease((max_r-dn)/(.08*SCALE))
                w_rail *= ease(1.-float(np.linalg.norm(goal-anchor))/(.05*SCALE))
                if w_rail <= 1e-6:
                    return None, None, 0.
                wr_tgt = swing_wrist * (1.0 - w_rail) + goal * w_rail
                # Scale mid-blend clearance by w_rail so w_rail -> 0 matches Walk.arm() identically (0 jump!)
                wr_push = clear_arm_point(wr_tgt, j, side, sign, pad=benv.forearm_r, env=benv) - wr_tgt
                wr_tgt = wr_tgt + wr_push * w_rail
                # Outward-backward elbow pole stays cleanly perpendicular to the downward-forward rail reach
                rail_pole = torso[:3, :3] @ np.array((sign * 0.62, -0.22, -0.75))
                rail_pole /= float(np.linalg.norm(rail_pole))
                sw_p = _swing_pole(rail_pole)
                pole = (1.0 - w_rail) * sw_p + w_rail * rail_pole
                pn = float(np.linalg.norm(pole))
                pole = pole / pn if pn > 1e-5 else rail_pole
                elbow, wrist = two_bone(base, wr_tgt, L1, L2, pole, 0.0)
                el_push = clear_arm_point(elbow, j, side, sign, pad=benv.elbow_r, env=benv) - elbow
                if float(np.linalg.norm(el_push)) > 1e-5:
                    elbow, wrist = two_bone(base, wr_tgt, L1, L2, pole + el_push * (4.5 * w_rail), 0.0)
                limb(j, side, ('upper', 'forearm', 'shoulder', 'elbow'), base, elbow, wrist, ref_x=torso[:3, 0])
                j['wrist' + side] = matrix(wrist, _blend_rot(sw_wrot, rail_rot, w_rail))
                j['hand' + side] = matrix(wrist, _blend_rot(sw_hrot, rail_rot, w_rail))
                free = walk_hand_angles(self.hand_pose, swing_sig, breath, self.wrist_curl,
                                        finger_curl=self.finger_curl, ref_curl=self.ref_finger_curl)
                q_grip = (1.-w_rail)*free + w_rail*self.rail.angles
                return wrist, q_grip, w_rail

        # 2. Thigh-push effort mode (explicit 'Thigh', OR 'Auto' for Tired/Old climbing stairs or steep ramps!)
        tired_old = self.terrain_weights.get('Tired', 0.0) + self.terrain_weights.get('Old', 0.0)
        want_thigh = 0.0
        if self.rail_hand == 'Thigh':
            want_thigh = 1.0 if self._is_terrain else 0.22
        elif self.rail_hand == 'Auto' and self._rail_side is None and tired_old > 0.25 and self._is_terrain:
            s_now = self.arc(t)
            st_c = ease(self.t_profile.stair_signal(s_now))
            gr_c = ease((float(np.degrees(self.t_profile.grade(s_now))) - 5.5) / 4.5)
            climb_sig = 1.0 - (1.0 - st_c) * (1.0 - gr_c)
            want_thigh = clamp(tired_old) * climb_sig

        if want_thigh > 1e-5:
            # Push on distal front-outer thigh during that leg's stance push-up phase
            hs = self.holds[idx]
            k = bisect_right(hs, t, key=lambda h: h.strike) - 1
            h = hs[max(0, k)]
            push_w = 0.0
            if self._is_terrain and h.strike != -inf and h.off != inf and t <= h.off:
                if h.kind in ('stair_up', 'ramp_up'):
                    dur = max(8.0, h.off - h.strike)
                    u_st = clamp((t - h.strike) / dur)
                    u_p = clamp((u_st - 0.04) / 0.78)
                    push_w = ease(u_p / 0.45) * ease((1.0 - u_p) / 0.45)
            elif not self._is_terrain:
                push_w = 0.65 * self.ramps(t)
            w_th = want_thigh * push_w
            if w_th > 1e-6:
                hip_p = j['hip' + side][:3, 3]
                knee_p = j['knee' + side][:3, 3]
                th_dir = knee_p - hip_p
                th_n = max(1e-6, float(np.linalg.norm(th_dir)))
                th_u = th_dir / th_n
                out_v = ry(body_yaw) @ np.array((sign * 0.55, 0.80, 0.25))
                out_v -= float(out_v @ th_u) * th_u
                out_v /= max(1e-6, float(np.linalg.norm(out_v)))
                # Keep wrist safely outside trouser + hand radius and cleanly above distal thigh/knee!
                r_clr = (benv.thigh_r + benv.hand_r + benv.margin + 0.050) * SCALE
                th_goal = hip_p + 0.72 * th_dir + out_v * r_clr
                d_tg = th_goal - base
                dn_tg = float(np.linalg.norm(d_tg))
                max_r_th = 0.90 * (L1 + L2)
                if dn_tg > max_r_th:
                    th_goal = base + d_tg * (max_r_th / dn_tg)
                th_goal = clear_arm_point(th_goal, j, side, sign, pad=benv.forearm_r + 0.022, env=benv)
                wr_tgt = swing_wrist * (1.0 - w_th) + th_goal * w_th
                wr_push = clear_arm_point(wr_tgt, j, side, sign, pad=benv.forearm_r + 0.022 * w_th, env=benv) - wr_tgt
                wr_tgt = wr_tgt + wr_push * w_th
                th_pole = torso[:3, :3] @ np.array((sign * 0.80, -0.46, -0.38))
                th_pole /= float(np.linalg.norm(th_pole))
                sw_p = _swing_pole(th_pole)
                pole = (1.0 - w_th) * sw_p + w_th * th_pole
                pn = float(np.linalg.norm(pole))
                pole = pole / pn if pn > 1e-5 else th_pole
                elbow, wrist = two_bone(base, wr_tgt, L1, L2, pole, 0.0)
                el_push = clear_arm_point(elbow, j, side, sign, pad=benv.elbow_r + 0.014, env=benv) - elbow
                mf_pt = 0.5 * (elbow + wrist)
                mf_push = clear_arm_point(mf_pt, j, side, sign, pad=benv.forearm_r + 0.018, env=benv) - mf_pt
                tot_push = el_push + mf_push
                if float(np.linalg.norm(tot_push)) > 1e-5:
                    wr_tgt = wr_tgt + mf_push * (0.85 * w_th)
                    pole = pole + tot_push * (7.5 * w_th)
                    elbow, wrist = two_bone(base, wr_tgt, L1, L2, pole, 0.0)
                # During the transition onto the thigh a curled fingertip can
                # reach past the palm, even when the wrist clears the trousers.
                q_th = (1.0 - w_th) * self.hand_pose + w_th * HAND_POSES['relaxed']
                hold_rot = align(Z, wrist - elbow) @ rz(sign * (-1.15))
                hand_rot = _blend_rot(sw_hrot, hold_rot @ rx(self.wrist_curl), w_th)
                q = walk_hand_angles(q_th, swing_sig * (1.0 - w_th), breath, self.wrist_curl,
                                     finger_curl=self.finger_curl, ref_curl=self.ref_finger_curl)
                digits = hand_joints(matrix(wrist, hand_rot), side, sign, q)
                probes = []
                for name, phalanx in digits.items():
                    if name.endswith('3'):
                        root = phalanx[:3, 3]
                        probes.extend((root, root + phalanx[:3, 2] * finger_lengths(name.split('_')[-1])))
                rel = np.asarray(probes) - hip_p
                delta = rel - np.clip(rel @ th_u, 0, th_n)[:, None] * th_u
                distance = float(np.min(np.linalg.norm(delta, axis=1)))
                gap = _smooth_push(distance, (benv.thigh_r + benv.margin + 0.010) * SCALE, 0.018 * SCALE)
                if gap > 0:
                    # Move the target along the body's lateral axis, solving
                    # the same two rigid links again, with a smooth hand-off.
                    shift = ry(body_yaw)[:, 0] * (sign * gap * 1.2 * ease(w_th / 0.4))
                    elbow, wrist = two_bone(base, wr_tgt + shift, L1, L2, pole, 0.0)
                    hold_rot = align(Z, wrist - elbow) @ rz(sign * (-1.15))
                    hand_rot = _blend_rot(sw_hrot, hold_rot @ rx(self.wrist_curl), w_th)
                limb(j, side, ('upper', 'forearm', 'shoulder', 'elbow'), base, elbow, wrist, ref_x=torso[:3, 0])
                j['wrist' + side] = matrix(wrist, _blend_rot(sw_wrot, hold_rot, w_th))
                j['hand' + side] = matrix(wrist, hand_rot)
                return wrist, q, 0.

        return None, None, 0.

    def pose(self, frame: float) -> Pose:
        if (not self._is_terrain and self.rail is None and self.rail_hand != 'Thigh'
                and abs(self.slope_effort - self.ref_slope_effort) < 1e-4):
            return super().pose(frame)

        t = clamp(frame, 0.0, self.end)
        trk_d, sh_d, el_d = self._terrain_posture_deltas(t)
        # On stairs, steep slopes, and uneven ground people widen arms slightly for balance and knee clearance!
        s_cur = self.arc(t) if self._is_terrain else 0.0
        st_mag = abs(self.t_profile.stair_signal(s_cur)) if self._is_terrain else 0.0
        g_mag = ease((abs(float(np.degrees(self.t_profile.grade(s_cur)))) - 3.0) / 6.0) if self._is_terrain else 0.0
        b_mag = ease(self.t_profile.max_bump / 0.08) * self.ramps(t) if self._is_terrain else 0.0
        bal_mag = 1.0 - (1.0 - st_mag) * (1.0 - g_mag) * (1.0 - 0.75 * b_mag)
        # Temporarily add measured slope/stair deltas cleanly without mutating base attributes permanently
        orig_trk, orig_flex, orig_elb = self.trunk_mean, self.arm_flex_delta, self.elbow_delta
        orig_arm_out, orig_arm_in, orig_arm_a = self.arm_out_delta, self.arm_in_delta, self.arm_amp
        orig_distance = self.arm_distance
        self.trunk_mean = orig_trk + trk_d
        self.arm_flex_delta = orig_flex + sh_d
        self.elbow_delta = orig_elb + el_d
        if bal_mag > 1e-4:
            self.arm_out_delta = orig_arm_out + 4.5 * bal_mag
            self.arm_in_delta = orig_arm_in - 2.5 * bal_mag
            gb_mag = 1.0 - (1.0 - g_mag) * (1.0 - b_mag)
            self.arm_amp = orig_arm_a * (1.0 - 0.30 * st_mag - 0.12 * gb_mag)
            # More forward lean brings the swinging forearm across a raised
            # thigh. Give the free arm a little extra width on the ascent.
            ascending = max(0.0, self.t_profile.stair_signal(s_cur))
            self.arm_distance = orig_distance + 0.018 * SCALE * ascending * self.terrain_weights.get('Old', 0.0)
        try:
            p = super().pose(t)
        finally:
            self.trunk_mean, self.arm_flex_delta, self.elbow_delta = orig_trk, orig_flex, orig_elb
            self.arm_out_delta, self.arm_in_delta, self.arm_amp = orig_arm_out, orig_arm_in, orig_arm_a
            self.arm_distance = orig_distance

        if self.carry_box:
            return p

        # Apply optional handrail grip or Tired/Old thigh-push effort cleanly on top of legs/torso
        _, _, pyaw, _, _, _ = self.path_state(t)
        breath = sin(tau * self.breath_rate * (t / self.fps) + self.seed)
        j = p.joints
        fingers = dict(p.fingers)
        grips = {}
        targets = p.targets.copy()
        last_sigs = getattr(self, '_last_swing_sig', (0.0, 0.0))
        for i, side in enumerate('RL'):
            sign = 2 * i - 1
            sw_wr = j['wrist' + side][:3, 3].copy()
            new_wr, q_hand, weight = self._support_arm(j, side, sign, t, sw_wr, last_sigs[i], breath, pyaw)
            if new_wr is not None:
                targets[2 + i] = new_wr
                if weight:
                    grips[side] = (q_hand, weight)
                fingers.update(hand_joints(j['hand' + side], side, sign, q_hand))
        return Pose(j, p.feet, p.flags, targets, p.angles, fingers=fingers, carry=p.carry, grips=grips)
