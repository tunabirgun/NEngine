# SPDX-License-Identifier: MIT
"""Z-up snow in metres, seconds and millimetres of flake diameter.

Regular-grid adaptation of the exposure and local avalanche ideas in
P. Fearing, Computer Modelling of Fallen Snow, SIGGRAPH 2000.
https://www.cs.ubc.ca/labs/imager/th/2000/Fearing2000/
"""
from dataclasses import dataclass
import math

import numpy as np

from ..engine.kinematics.fallout import REPOSE_ANGLE, SNOW_TYPES, snowFallSpeed
from ..engine.kinematics.wind_field import createWindField
from ..engine.js import Obj, keys


def _grid(base, spacing):
    ground = np.asarray(base, dtype=float)
    cell = np.broadcast_to(np.asarray(spacing, dtype=float), (2,))
    if ground.ndim != 2 or not ground.size or not np.isfinite(ground).all():
        raise ValueError('Expected a finite, nonempty elevation grid')
    if not np.isfinite(cell).all() or min(cell) <= 0:
        raise ValueError('Grid pitch must be positive')
    return ground, cell


def sky_exposure(base, spacing, *, wind=(0., 0.), spread=.32, steps=24):
    """Fraction of unobstructed upwind rays per cell, arrays indexed [y,x].

    Wind is horizontal drift per metre fallen. Outside the grid is open sky.
    """
    ground, (dx, dy) = _grid(base, spacing)
    wx, wy = wind
    if (not np.isfinite([wx, wy, spread]).all() or spread < 0
            or not isinstance(steps, (int, np.integer)) or steps < 1):
        raise ValueError('Invalid drift, spread or number of sky samples')
    exposed = np.zeros_like(ground)
    for a in range(9):
        r = spread * math.sqrt(a / 8)
        angle = a * math.pi * (3-math.sqrt(5))
        u, v = r * math.cos(angle)-wx, r * math.sin(angle)-wy
        rate = max(abs(u)/dx, abs(v)/dy)
        clear = np.ones_like(ground, dtype=bool)
        if rate:
            for k in range(1, steps+1):
                h = k/rate
                x, y = round(u*h/dx), round(v*h/dy)
                if abs(y) >= len(ground) or abs(x) >= ground.shape[1]:
                    break
                dst = np.s_[max(-y, 0):len(ground)-max(y, 0),
                            max(-x, 0):ground.shape[1]-max(x, 0)]
                src = np.s_[max(y, 0):len(ground)+min(y, 0),
                            max(x, 0):ground.shape[1]+min(x, 0)]
                clear[dst] &= ground[src] <= ground[dst]+h
        exposed += clear
    return exposed / 9


def settle_snow(base, depth, spacing, *, repose=REPOSE_ANGLE.snow, iterations=24):
    """Relax snow over immovable ground. Equal-area cells, closed edges.

    Transfers use the same input surface in each sweep. A donor divides at
    most its available depth between the downhill neighbours.
    """
    ground, cell = _grid(base, spacing)
    layer = np.broadcast_to(np.asarray(depth, dtype=float), ground.shape).copy()
    if (not np.isfinite(layer).all() or layer.min() < 0 or not 0 <= repose < 90
            or not isinstance(iterations, (int, np.integer)) or iterations < 0):
        raise ValueError('Invalid depth, repose angle or iteration count')
    limit = cell * math.tan(math.radians(repose))
    edges = [(np.s_[:, :-1], np.s_[:, 1:], limit[0]),
             (np.s_[:-1, :], np.s_[1:, :], limit[1])]
    for _ in range(iterations):
        surface = ground + layer
        change = np.zeros_like(layer)
        for a, b, threshold in edges:
            drop = surface[a]-surface[b]
            flux = np.maximum(0, np.abs(drop)-threshold)*.24
            flow = np.where(drop > 0, np.minimum(layer[a]*.25, flux),
                            -np.minimum(layer[b]*.25, flux))
            change[a] -= flow
            change[b] += flow
        layer += change
        if np.abs(change).max() < 1e-7:
            break
    return layer


@dataclass
class Snowfall:
    """Independent ballistic paths. End times include the first surface hit."""

    start: np.ndarray
    end: np.ndarray
    origin: np.ndarray
    velocity: np.ndarray
    phase: np.ndarray
    frequency: np.ndarray
    sway: np.ndarray
    diameter: np.ndarray

    def position(self, time, ids=slice(None)):
        age = np.asarray(time) - self.start[ids]
        angle = self.phase[ids] + self.frequency[ids]*age
        p = self.origin[ids] + age[..., None]*self.velocity[ids]
        p[..., 0] += self.sway[ids]*np.sin(angle)
        p[..., 1] += self.sway[ids]*.63*np.cos(.83*angle)
        return p

    def sample(self, time):
        """Return live indices and positions in any frame order."""
        ids, = np.nonzero((self.start <= time) & (time < self.end))
        return ids, self.position(time, ids)


def snowfall(bounds, duration, rate, *, surface=None, wind=None, seed=0,
             kind='aggregate', step=1/24):
    """Generate a finite precipitation volume including a preroll.

    bounds is ((xmin,ymin,zmin),(xmax,ymax,zmax)), rate is visible flakes
    emitted per second. surface(x,y,time) returns a vector of top heights.
    Sample moving receivers at a step shorter than their crossing time.
    """
    box = np.asarray(bounds, dtype=float)
    if box.shape != (2, 3) or not np.isfinite(box).all() or np.any(box[0] >= box[1]):
        raise ValueError('Invalid precipitation bounds')
    if not np.isfinite([duration,rate,step]).all() or duration <= 0 or rate <= 0 or step <= 0:
        raise ValueError('Duration, emission rate and step must be positive')
    wind = (getattr(wind, 'field', None) or wind) if wind is not None else createWindField(Obj(speed=.35, seed=seed))
    if not isinstance(kind, str) or kind not in keys(SNOW_TYPES):
        raise ValueError(f'Unknown snow type {kind!r}')
    law = SNOW_TYPES[kind]
    lo, hi = box
    height = hi[2]-lo[2]
    pre = height/snowFallSpeed(law.size[0], kind)
    rng = np.random.default_rng(seed)
    start = np.arange(-pre, duration, 1/rate)
    start += rng.uniform(0, 1/rate, len(start))
    start = start[start < duration]
    n = len(start)
    origin = rng.uniform(lo, hi, (n,3))
    origin[:,2] = hi[2]
    size = rng.uniform(*law.size, n)
    speed = law.a * size**law.b
    velocity = np.empty_like(origin)
    for i, (x, y, z) in enumerate(origin):
        # NEngine uses Y-up and positive Z towards the viewer.
        w = wind.sample(float(x), float(z-height*.5), -float(y), float(start[i]))
        velocity[i] = (w.x, -w.z, -speed[i])
    paths = Snowfall(start, start+height/speed, origin, velocity,
                     rng.uniform(0, math.tau, n), rng.uniform(1.6, 4.3, n),
                     rng.uniform(.25, 1., n)*law.sway, size)
    if surface is not None:
        # Locate the first hit, then refine its time without a frame-sized penetration.
        active = np.arange(n)
        def intersects(ids, elapsed):
            when = start[ids]+elapsed
            x, y, z = paths.position(when, ids).T
            elevation = np.asarray(surface(x, y, when), dtype=float)
            if np.any(np.isnan(elevation) | np.isposinf(elevation)):
                raise ValueError('Invalid surface height')
            return z <= np.broadcast_to(elevation, z.shape)

        for age in np.arange(0., pre+step, step):
            if not active.size:
                break
            hit = intersects(active, age)
            ids = active[hit]
            if ids.size:
                left = np.full(ids.size, max(0., age-step))
                right = np.full(ids.size, age)
                for _ in range(9):
                    mid = (left+right)*.5
                    below = intersects(ids, mid)
                    right = np.where(below, mid, right)
                    left = np.where(below, left, mid)
                paths.end[ids] = np.minimum(paths.end[ids], start[ids]+left)
            active = active[~hit]
    return paths
