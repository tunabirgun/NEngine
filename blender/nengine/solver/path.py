# SPDX-License-Identifier: MIT
"""Arc-length parameterized walk paths with human curvature-speed law (one-third power law)."""
from math import atan2, ceil, cos, floor, hypot, pi, sin, sqrt, tau

import numpy as np

from .gait import clamp, ease


def wrap_angle(rad: float) -> float:
    """Wrap angle to (-pi, pi]."""
    a = (rad + pi) % tau
    return a - pi


def _smooth_array(arr: np.ndarray, half_win: int) -> np.ndarray:
    """Two-pass Hann smoothing with edge padding (C2 smooth, zero phase lag)."""
    n = len(arr)
    if half_win < 1 or n < 3:
        return arr.copy()
    r = min(half_win, n - 1)
    k = np.arange(-r, r + 1, dtype=float)
    w = 1.0 + np.cos(pi * k / (r + 1.0))
    w /= w.sum()
    out = arr.astype(float).copy()
    for _ in range(2):
        pad = np.pad(out, r, mode='edge')
        out = np.convolve(pad, w, mode='valid')
    return out


def _bspline_eval(vals: np.ndarray, rate: float, t: float) -> float:
    """Constant-time C2 uniform cubic B-spline evaluation at time `t` (seconds)."""
    n = len(vals)
    if n <= 1:
        return float(vals[0]) if n == 1 else 0.0
    x = clamp(t * rate, 0.0, n - 1.0)
    i = min(n - 2, int(floor(x)))
    u = x - i
    a = float(vals[max(0, i - 1)])
    b = float(vals[i])
    c = float(vals[i + 1])
    d = float(vals[min(n - 1, i + 2)])
    v = 1.0 - u
    u2 = u * u
    u3 = u2 * u
    return (v * v * v * a + (3.0 * u3 - 6.0 * u2 + 4.0) * b
            + (-3.0 * u3 + 3.0 * u2 + 3.0 * u + 1.0) * c + u3 * d) / 6.0


class WalkPath:
    """Horizontal walk path `(x(s), z(s), yaw(s), kappa(s))` in engine axes (Y-up, Z-forward, X-left).

    Positive `yaw` rotates from +Z toward +X (left turn); positive `kappa = d(yaw)/ds` bends left.
    """

    def __init__(self, xs, zs, yaws, kappas, ds, length, is_straight=False):
        self.xs = np.asarray(xs, dtype=float)
        self.zs = np.asarray(zs, dtype=float)
        self.yaws = np.asarray(yaws, dtype=float)
        self.kappas = np.asarray(kappas, dtype=float)
        self.ds = float(ds)
        self.length = float(length)
        self.is_straight = bool(is_straight)

    @classmethod
    def straight(cls, distance: float) -> 'WalkPath':
        d = max(0.0, float(distance))
        return cls([0.0, 0.0], [0.0, d], [0.0, 0.0], [0.0, 0.0], max(d, 1.0), d, is_straight=True)

    @classmethod
    def from_points(cls, points_xz, ds: float = 0.02, smooth_m: float = 0.06) -> 'WalkPath':
        """Build a C2 arc-length path from 2D `(x, z)` or 3D `(x, y, z)` engine points."""
        raw = []
        for pt in points_xz:
            x, z = (float(pt[0]), float(pt[2])) if len(pt) >= 3 else (float(pt[0]), float(pt[1]))
            if not raw or hypot(x - raw[-1][0], z - raw[-1][1]) > 1e-4:
                raw.append((x, z))
        if len(raw) < 2:
            raise ValueError("Path must have at least two distinct points")

        pts = np.asarray(raw, dtype=float)
        seg = np.hypot(np.diff(pts[:, 0]), np.diff(pts[:, 1]))
        s_raw = np.concatenate(([0.0], np.cumsum(seg)))
        total = float(s_raw[-1])
        if total < 0.05:
            raise ValueError("Path is too short (at least 0.05 m)")

        n = max(16, int(ceil(total / ds)) + 1)
        s_grid = np.linspace(0.0, total, n)
        step = total / (n - 1)
        xs = np.interp(s_grid, s_raw, pts[:, 0])
        zs = np.interp(s_grid, s_raw, pts[:, 1])

        # Gently round sharp polyline corners while keeping smooth Bezier/NURBS curves true (< 2 mm).
        dx0 = np.gradient(xs, step)
        dz0 = np.gradient(zs, step)
        yaw0 = np.unwrap(np.arctan2(dx0, dz0))
        kap0 = np.gradient(yaw0, step)
        if np.max(np.abs(kap0)) < 1e-3:
            # Straight path -> keep exact linearity without end drift.
            return cls(xs, zs, np.full(n, float(yaw0[0])), np.zeros(n), step, total,
                       is_straight=(abs(yaw0[0]) < 1e-4 and abs(xs[0]) < 1e-4 and abs(zs[0]) < 1e-4))

        hw = max(1, int(round(smooth_m / step)))
        # Keep endpoints pinned while smoothing interior curvature cleanly.
        x_s = _smooth_array(xs, hw)
        z_s = _smooth_array(zs, hw)
        x_s[0], z_s[0] = xs[0], zs[0]
        x_s[-1], z_s[-1] = xs[-1], zs[-1]
        # Re-parameterize the smoothed curve by exact arc length.
        seg_s = np.hypot(np.diff(x_s), np.diff(z_s))
        s_s = np.concatenate(([0.0], np.cumsum(seg_s)))
        total_s = float(s_s[-1])
        n2 = max(16, int(ceil(total_s / ds)) + 1)
        step2 = total_s / (n2 - 1)
        sg2 = np.linspace(0.0, total_s, n2)
        xf = np.interp(sg2, s_s, x_s)
        zf = np.interp(sg2, s_s, z_s)

        dx = np.gradient(xf, step2)
        dz = np.gradient(zf, step2)
        yaws = np.unwrap(np.arctan2(dx, dz))
        kappas = _smooth_array(np.gradient(yaws, step2), max(1, int(round(0.10 / step2))))
        return cls(xf, zf, yaws, kappas, step2, total_s, is_straight=False)

    def sample(self, s: float) -> tuple[float, float, float, float]:
        """Return `(x, z, yaw, kappa)` at arc length `s` with straight tangential extrapolation."""
        if self.is_straight:
            return 0.0, float(s), 0.0, 0.0
        if s <= 0.0:
            y0 = float(self.yaws[0])
            return float(self.xs[0] + sin(y0) * s), float(self.zs[0] + cos(y0) * s), y0, 0.0
        if s >= self.length:
            y1 = float(self.yaws[-1])
            over = s - self.length
            return float(self.xs[-1] + sin(y1) * over), float(self.zs[-1] + cos(y1) * over), y1, 0.0
        u = s / self.ds
        i = min(len(self.xs) - 2, int(floor(u)))
        f = u - i
        x = float(self.xs[i] + f * (self.xs[i + 1] - self.xs[i]))
        z = float(self.zs[i] + f * (self.zs[i + 1] - self.zs[i]))
        yaw = float(self.yaws[i] + f * (self.yaws[i + 1] - self.yaws[i]))
        kap = float(self.kappas[i] + f * (self.kappas[i + 1] - self.kappas[i]))
        return x, z, yaw, kap

    def max_curvature(self) -> float:
        return 0.0 if self.is_straight else float(np.max(np.abs(self.kappas)))


class ArcSchedule:
    """Time-parameterized arc-length schedule `s(t)` honoring the human one-third power law
    `v(kappa) = v0 * (1 + c * |kappa|)^(-1/3)` and smooth start/stop acceleration ramps."""

    def __init__(self, path: WalkPath, pace: float, fps: float, start_frame: float,
                 ease_ratio: float = 0.5, curve_c: float = 0.95,
                 max_centrip: float = 1.85, max_yaw_rate: float = 2.35,
                 scale: float = 1.0, ground_speed_fn=None, planned=False):
        self.path = path
        self.fps = float(fps)
        self.start = float(start_frame)
        self.rate = 120.0
        v0 = max(0.18, float(pace))
        ds = path.ds
        n_s = len(path.xs)
        if ground_speed_fn is not None and path.length > 0.05 and n_s < int(ceil(path.length / 0.05)) + 1:
            n_s = max(16, int(ceil(path.length / 0.05)) + 1)
            ds = path.length / (n_s - 1)
            s_grid = np.linspace(0.0, path.length, n_s)
            kap_raw = np.zeros(n_s, dtype=float) if path.is_straight else np.interp(
                s_grid, np.linspace(0.0, path.length, len(path.kappas)), np.abs(path.kappas)
            )
            kap_mag = _smooth_array(kap_raw, max(1, int(round(0.35 / max(ds, 1e-3)))))
        else:
            s_grid = np.linspace(0.0, path.length, n_s)
            # Smooth curvature magnitude over ~0.35 m anticipatory window so the walker slows into bends.
            kap_mag = _smooth_array(np.abs(path.kappas), max(1, int(round(0.35 / max(ds, 1e-3)))))
        v_lim = np.empty(n_s, dtype=float)
        for i in range(n_s):
            k = float(kap_mag[i])
            # One-third power law fit to ACCAD WalkTurn* + 100STYLE curved arcs
            vk = v0 * ((1.0 + curve_c * k) ** (-1.0 / 3.0))
            if k > 1e-4:
                vk = min(vk, sqrt(max_centrip * scale / k), max_yaw_rate / k)
            if ground_speed_fn is not None:
                vk *= float(ground_speed_fn(float(s_grid[i])))
            v_lim[i] = max(0.16 * sqrt(scale), min(v0, vk))

        if planned:
            v_lim = np.minimum(v_lim, max_yaw_rate / np.maximum(.01, abs(path.kappas)))
        # Forward and backward acceleration limits (<= 1.35 m/s^2) so speed drops smoothly before bends.
        a_max = 1.35 * max(0.7, sqrt(scale))
        for i in range(1, n_s):
            v_lim[i] = min(v_lim[i], sqrt(v_lim[i - 1] ** 2 + 2.0 * a_max * ds))
        for i in range(n_s - 2, -1, -1):
            v_lim[i] = min(v_lim[i], sqrt(v_lim[i + 1] ** 2 + 2.0 * a_max * ds))
        v_lim = _smooth_array(v_lim, max(1, int(round(0.20 / max(ds, 1e-3)))))

        # Compute raw cruise travel time along the curved velocity profile.
        dt_seg = np.diff(s_grid) / np.maximum(0.12, 0.5 * (v_lim[:-1] + v_lim[1:]))
        t_raw = np.concatenate(([0.0], np.cumsum(dt_seg)))
        raw_dur = float(t_raw[-1])

        ease_k = 0.60 + 0.80 * clamp(ease_ratio)
        ramp_t = clamp(0.95 * ease_k, 0.35, 0.28 * max(raw_dur, 0.8))
        self.ramp_u = clamp(ramp_t / max(0.8, raw_dur + ramp_t), 0.05, 0.26)
        total_dur = raw_dur / max(0.4, 1.0 - self.ramp_u)
        self.span = max(12, int(floor(total_dur * self.fps + 0.5)))
        self.stop = int(round(self.start)) + self.span
        self.duration = self.span / self.fps
        self.v_nominal = v0
        self.mean_cruise_speed = path.length / max(raw_dur, 1e-4)

        # Build dense C2 120 Hz track s(t) by warping normalized time through the exact C2 start/stop ramp.
        n_t = int(ceil(self.duration * self.rate)) + 3
        s_track = np.empty(n_t, dtype=float)
        r = self.ramp_u

        def ramp_area(u):
            def rm(x):
                return 0.5 * x - r / tau * sin(pi * x / r)
            return rm(u) if u < r else (u - 0.5 * r) if u <= 1.0 - r else (1.0 - r) - rm(1.0 - u)

        for k in range(n_t):
            u = clamp((k / self.rate) / max(self.duration, 1e-6))
            prog_t = raw_dur * (ramp_area(u) / (1.0 - r))
            s_track[k] = float(np.interp(prog_t, t_raw, s_grid))

        # Light C2 smoothing preserving endpoints strictly
        s_sm = _smooth_array(s_track, max(1, int(round(0.04 * self.rate))))
        s_sm[0] = 0.0
        s_sm[-1] = path.length
        # Guarantee monotone non-decreasing arc length
        s_sm = np.maximum.accumulate(s_sm)
        s_sm = np.minimum(s_sm, path.length)
        self._s_vals = s_sm

        # Precompute smooth yaw(t), speed(t), omega(t), kappa(t) at 120 Hz for fast frame-pure lookup.
        yaws = np.empty(n_t, dtype=float)
        kaps = np.empty(n_t, dtype=float)
        for k in range(n_t):
            _, _, yw, kp = path.sample(float(s_sm[k]))
            yaws[k] = yw
            kaps[k] = kp
        self._yaw_vals = _smooth_array(yaws, max(1, int(round(0.08 * self.rate))))
        # Cap peak body turn on tight corners (PMC7388584, self-selected pace).
        while planned and abs(np.diff(self._yaw_vals)).max()*self.rate > np.radians(221.):
            self._yaw_vals = _smooth_array(self._yaw_vals, round(.16*self.rate))
        self._v_vals = np.gradient(s_sm, 1.0 / self.rate)
        self._omega_vals = _smooth_array(np.gradient(self._yaw_vals, 1.0 / self.rate),
                                         max(1, int(round(0.10 * self.rate))))
        self._kappa_vals = _smooth_array(kaps, max(1, int(round(0.08 * self.rate))))

    def arc(self, frame: float) -> float:
        sec = clamp((frame - self.start) / self.fps, 0.0, self.duration)
        if sec <= 0.0:
            return 0.0
        if sec >= self.duration:
            return self.path.length
        return clamp(_bspline_eval(self._s_vals, self.rate, sec), 0.0, self.path.length)

    def speed_at(self, frame: float) -> float:
        sec = clamp((frame - self.start) / self.fps, 0.0, self.duration)
        return max(0.0, _bspline_eval(self._v_vals, self.rate, sec))

    def yaw_at(self, frame: float) -> float:
        sec = clamp((frame - self.start) / self.fps, 0.0, self.duration)
        return _bspline_eval(self._yaw_vals, self.rate, sec)

    def omega_at(self, frame: float) -> float:
        sec = clamp((frame - self.start) / self.fps, 0.0, self.duration)
        return _bspline_eval(self._omega_vals, self.rate, sec)

    def kappa_at(self, frame: float) -> float:
        sec = clamp((frame - self.start) / self.fps, 0.0, self.duration)
        return _bspline_eval(self._kappa_vals, self.rate, sec)

    def time_for_s(self, s_goal: float) -> float:
        """Inverse lookup: frame at which `arc(frame) == s_goal`."""
        s_c = clamp(s_goal, 0.0, self.path.length)
        idx = int(np.searchsorted(self._s_vals, s_c))
        if idx <= 0:
            return self.start
        if idx >= len(self._s_vals):
            return self.stop
        s0, s1 = float(self._s_vals[idx - 1]), float(self._s_vals[idx])
        frac = (s_c - s0) / max(s1 - s0, 1e-9)
        sec = (idx - 1 + frac) / self.rate
        return self.start + sec * self.fps
