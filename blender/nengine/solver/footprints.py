# SPDX-License-Identifier: MIT
"""Time-resolved snow contact on an XY grid. One landing drives both the relief and its sound."""
from dataclasses import dataclass
from math import cos, sin, isfinite

import numpy as np

from .snow import _grid


@dataclass(frozen=True)
class Footfall:
    """Sole centre in metres, seconds from shot start, yaw in radians from -Y toward +X."""
    time: float
    x: float
    y: float
    yaw: float = 0.
    scale: float = 1.
    side: str = ''
    actor: str = ''
    surface: str = 'snow'

    def __post_init__(self):
        if not all(map(isfinite, (self.time, self.x, self.y, self.yaw, self.scale))) or self.scale <= 0:
            raise ValueError('Expected a finite landing with positive scale')
        if self.side not in ('R', 'L', '') or not self.surface:
            raise ValueError('Expected a foot side and a surface')


def walk_footfalls(walk, *, origin=(0., 0.), yaw=0., scale=1., start=0., actor='', surface=None):
    """Convert Walk or StyledWalk holds to Blender XY. Resting feet make no strike.

    surface(x, y) can classify an indoor threshold. Events remain available for
    foley on all materials. The ground mesh only accepts the snow subset.
    """
    plan = getattr(walk, 'walk', walk)
    steps = getattr(plan, 'steps', plan)
    delay = plan.start if steps is not plan else 0.
    x, y = origin
    if not all(map(isfinite, (x, y, yaw, start, scale))) or scale <= 0:
        raise ValueError('Invalid landing transform')
    events = []
    for side, holds in zip('RL', steps.holds, strict=True):
        for h in holds:
            if h.strike == -np.inf:
                continue
            angle = yaw+h.yaw
            # Offset from ankle to the centre of the tread.
            cx = x+scale*(cos(yaw)*h.wx+sin(yaw)*h.wz+.057*sin(angle))
            cy = y+scale*(sin(yaw)*h.wx-cos(yaw)*h.wz-.057*cos(angle))
            kind = 'snow' if surface is None else surface(cx, cy)
            events.append(Footfall(start+(delay+h.strike)/steps.fps, cx, cy, angle,
                                   scale, side, actor, kind))
    return sorted(events, key=lambda hit: hit.time)


@dataclass(frozen=True)
class SnowTracks:
    base: np.ndarray
    depth: np.ndarray
    origin: tuple
    spacing: tuple
    strike: np.ndarray
    relief: np.ndarray
    press_seconds: float

    def height(self, seconds):
        if not isfinite(seconds):
            raise ValueError('Expected a finite time')
        progress = np.clip((seconds-self.strike)/self.press_seconds, 0., 1.)
        return self.base+self.depth+self.relief*progress


def snow_tracks(base, depth, spacing, footfalls, *, origin=(0., 0.), compression=.027,
                rim=.007, roll_seconds=.041, press_seconds=.042):
    """Index the first contact of each cell, retaining prints for arbitrary seeks.

    Use settled depth in metres. A sole has priority over a loose rim. No vertex
    moves before contact or below the underlying stone. Arrays are [y, x].
    """
    ground, pitch = _grid(base, spacing)
    snow = np.broadcast_to(np.asarray(depth, float), ground.shape)
    x0, y0 = origin
    if (not np.isfinite(snow).all() or snow.min() < 0 or
            not all(map(isfinite, (compression, rim, roll_seconds, press_seconds, x0, y0))) or
            min(compression, rim, roll_seconds) < 0 or press_seconds <= 0):
        raise ValueError('Invalid snow layer or contact settings')
    dx, dy = pitch
    rows, cols = ground.shape
    strike = np.full(ground.shape, np.inf)
    relief = np.zeros(ground.shape)
    for hit in sorted(footfalls, key=lambda event: event.time):
        if hit.surface != 'snow':
            continue
        # Visit only the local patch, even on long streets.
        size = .27*hit.scale
        x = (hit.x-x0)/dx
        y = (hit.y-y0)/dy
        i, j = max(0, int(np.floor(x-size/dx))), max(0, int(np.floor(y-size/dy)))
        u, v = min(cols, int(np.ceil(x+size/dx))+1), min(rows, int(np.ceil(y+size/dy))+1)
        if u <= i or v <= j:
            continue
        patch = np.s_[j:v, i:u]
        px = (np.arange(i, u)-x)*dx/hit.scale
        py = (np.arange(j, v)[:, None]-y)*dy/hit.scale
        lateral = px*cos(hit.yaw)+py*sin(hit.yaw)
        forward = px*sin(hit.yaw)-py*cos(hit.yaw)
        sole = np.minimum(np.hypot(lateral/.070, (forward+.073)/.065),
                          np.hypot(lateral/.077, (forward-.052)/.101))
        layer = snow[patch]
        tread = np.clip((1.2-sole)/.3, 0, 1)
        loose = np.minimum(rim, layer*.25)*np.exp(-((sole-1.43)/.27)**2)
        offset = -np.minimum(compression, layer)*tread + loose*(1-tread)
        impact = hit.time + roll_seconds*np.clip((forward+.11)/.26, 0, 1)
        # Earliest compression wins over overlapping puffs of displaced snow.
        old, when = relief[patch], strike[patch]
        better = ((offset < 0) & (old >= 0)) | (((offset < 0) == (old < 0)) & (impact < when))
        accept = (sole < 1.94) & (layer > 0) & better
        old[accept], when[accept] = offset[accept], impact[accept]
    return SnowTracks(ground.copy(), snow.copy(), (x0, y0), tuple(pitch), strike, relief, press_seconds)
