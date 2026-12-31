# SPDX-License-Identifier: GPL-3.0-or-later
"""A* and prioritized reservations (Cooperative Pathfinding, doi:10.1609/aiide.v1i1.18726).
Plan in metres on the XZ plane and test rounded paths at their actual gait timing in seconds.
"""
from copy import copy
from heapq import heappop, heappush
from math import hypot, sqrt
from zlib import crc32

import numpy as np

from .gait import SHIN, THIGH
from .idle import attach_idle
from .natural_pose import load_library
from .posture import Route, Sit, Stand, Still


class Pace:
    """Cruise m/s, step metres and steps/min from CMU and age/height norms
    (PMID 9143432, doi:10.1016/j.physio.2010.12.004, PMC7388584 table 2).
    Combine outdoor pace (PMID 33030707), bags (doi:10.1016/j.trip.2024.101199)
    and groups (TRB 2006, Recommended Walking Speeds for Pedestrian Clearance
    Timing) heuristically. Supply a seed for an individual draw.
    """

    def __init__(self, age=35, height=None, hurry=0., load='none', company=1, *, leg_length=None, seed=None):
        youth = (5.5, 7.5, 9.5, 12, 17.5)
        if height is None:
            height = np.interp(age, youth, (1.15, 1.28, 1.42, 1.57, 1.67)) if age < 18 else 1.72
        if not (5 <= age <= 99 and 0.9 <= height <= 2.4 and -1 <= hurry <= 1
                and isinstance(company, int) and company >= 1):
            raise ValueError('Expected age 5–99, height 0.9–2.4 m, hurry -1–1 and a positive group size')
        self.scale = height / 1.72
        self.age_group = 'child' if age < 18 else 'older' if age >= 65 else 'adult'
        if age < 18:
            normal = height * np.interp(age, youth, (.9641, .927, .8787, .8523, .7657))
        else:
            normal = sqrt(self.scale) * np.interp(age, (25, 35, 45, 55, 65, 75, 90),
                                                  (1.35, 1.385, 1.41, 1.37, 1.29, 1.195, .955))
        # Body proportions can differ even at equal height. Use dynamic similarity.
        reference = (THIGH + SHIN) * self.scale
        self.leg = reference if leg_length is None else leg_length
        if not 0 < self.leg < height:
            raise ValueError('Expected hip-to-ankle length in metres')
        normal *= sqrt(self.leg / reference)
        losses = dict(none=0., light=.025, medium=.065, heavy=.12, cart=.055)
        if load not in losses:
            raise ValueError(f'Expected one of {tuple(losses)} for load')
        speed = normal * np.interp(hurry, (-1, 0, 1), (.82, 1.31, 1.72)) / 1.31
        speed = speed * (1 - losses[load]) - .3048 * (0 if company == 1 else .4 if company < 5 else .6)
        if speed/self.scale < .18:
            raise ValueError('Pace below walking range for these proportions and load')
        # Usual-speed SD in PMC7388584 table 2. Keep 70–150 steps/min within reach.
        spread = np.random.default_rng(seed).normal(0., .17) if seed is not None else 0.
        self._cruise(float(np.clip(speed+spread, .6, min(1.92, .86*reference*2.5))))

    @staticmethod
    def family(*members):
        """One cruise speed for the group, with individual steps and cadence."""
        group = tuple(map(copy, members))
        for person in group:
            person._cruise(min(p.speed for p in members))
        return group

    def _cruise(self, speed):
        self.speed = speed
        # Invert the two dimensionless fits at the same speed, reconcile to one step.
        h = 2 * self.leg
        x = self.speed / sqrt(9.81 * h)
        gait = load_library()['gait']
        fit = gait['regression']
        length = h * np.polyval(fit['stride'], x) / 2
        period = sqrt(h / 9.81) / np.polyval(fit['cadence'], x)
        # Straight-leg chord for a slow step between P10 and median hip excursion.
        excursion = np.mean(gait['limits']['hip_range'][1:3])
        minimum = h * np.sin(np.radians(excursion/2))
        maximum = min(.86*(THIGH+SHIN)*self.scale, speed*60/70)
        self.step = float(np.clip((length + speed * period) / 2, max(minimum, speed*.4), maximum))
        self.cadence = float(np.clip(60 * self.speed / self.step, 70., 150.))


def _clear(a, b, boxes):
    # Separating axes of a segment and an axis-aligned box.
    low, high = boxes[:, 0], boxes[:, 1]
    hit = (low <= np.maximum(a, b)).all(1) & (high >= np.minimum(a, b)).all(1)
    if not hit.any():
        return True
    d = b - a
    n = np.array([-d[1], d[0]])
    return (abs((low[hit] + high[hit] - 2*a) @ n) > (high[hit] - low[hit]) @ abs(n)).all()


def _way(a, b, boxes, cell, margin):
    if _clear(a, b, boxes):
        return [a, b]
    if not _clear(a, a, boxes) or not _clear(b, b, boxes):
        raise ValueError('Start or goal is blocked')
    lo = np.floor((np.minimum(a, b) - a - margin) / cell).astype(int)
    hi = np.ceil((np.maximum(a, b) - a + margin) / cell).astype(int)
    size = hi - lo + 1
    if float(size[0]) * size[1] > 4e6:
        raise ValueError('Search grid too large. Increase cell size or split the trip')
    blocked = np.zeros(size, bool)
    # A blocked cell covers its whole square, including diagonally crossed corners.
    for low, high in (boxes - a) / cell - lo:
        i, j = np.maximum(0, np.ceil(low - .5).astype(int))
        k, l = np.maximum(0, np.floor(high + .5).astype(int) + 1)
        blocked[i:k, j:l] = True
    origin = tuple(map(int, -lo))
    goal = (b - a) / cell - lo
    prev, cost = {origin: None}, {origin: 0.}
    queue = [(0., 0., origin)]
    moves = [(i, j, hypot(i, j)) for i in (-1, 0, 1) for j in (-1, 0, 1) if i or j]
    while queue:
        _, g, u = heappop(queue)
        if g > cost[u]:
            continue
        if hypot(*(goal - u)) <= 1.5 and _clear(a + (lo + u)*cell, b, boxes):
            points = [b]
            while u is not None:
                points.append(a + (lo + u)*cell)
                u = prev[u]
            result = [a]
            i = len(points) - 1
            while i:
                i = next(j for j in range(i) if _clear(result[-1], points[j], boxes))
                result.append(points[i])
            return result
        for dx, dz, length in moves:
            v = x, z = u[0] + dx, u[1] + dz
            if not (0 <= x < size[0] and 0 <= z < size[1]) or blocked[v]:
                continue
            if u == origin and not _clear(a, a + (lo + v)*cell, boxes):
                continue
            if g + length < cost.get(v, np.inf):
                prev[v], cost[v] = u, g + length
                heappush(queue, (cost[v] + hypot(goal[0]-x, goal[1]-z), cost[v], v))
    raise ValueError('No clear walk in search area')


def _conflict(track, width, others):
    """Exact closest approach on every overlapping pair of linear time intervals."""
    for name, (other, size) in others.items():
        lo, hi = max(track[0, 0], other[0, 0]), min(track[-1, 0], other[-1, 0])
        if hi < lo:
            continue
        times = np.union1d(track[:, 0], other[:, 0])
        t = times[(times >= lo) & (times <= hi)]
        p, q = [np.column_stack([np.interp(t, a[:, 0], col) for col in a[:, 1:].T]) for a in (track, other)]
        r = p - q
        d = np.diff(r, axis=0, append=r[-1:])
        u = np.clip(-(d*r).sum(1) / np.maximum((d*d).sum(1), 1e-16), 0, 1)
        dist = np.linalg.norm(r + d*u[:, None], axis=1)
        i = dist.argmin()
        if dist[i] < (size + width)/2:
            point = q[i] + u[i]*(q[min(i+1, len(q)-1)] - q[i])
            return name, np.array([point - size/2, point + size/2])


class Traffic:
    """Reserve full widths including arms, baggage and companions in priority order."""

    def __init__(self, boxes=()):
        """Boxes are pairs of (x, z) corners, minimum first."""
        self.boxes = np.asarray(boxes, float) if len(boxes) else np.empty((0, 2, 2))
        if (self.boxes.shape[1:] != (2, 2) or not np.isfinite(self.boxes).all()
                or (self.boxes[:, 0] > self.boxes[:, 1]).any()):
            raise ValueError('Invalid ground boxes')
        self.sources, self.skipped, self.tracks, self._queue = [], [], {}, {}

    @classmethod
    def from_scene(cls, depsgraph, *, floor=0., height=2., exclude=()):
        """Snapshot evaluated bounds. Exclude movers explicitly and supply tracks via reserve()."""
        if not np.isfinite([floor, height]).all() or height <= 0:
            raise ValueError('Invalid height interval')
        boxes, sources, skipped = [], [], []
        for inst in depsgraph.object_instances:
            obj = inst.object
            name = obj.name_full
            if obj.original in exclude:
                skipped.append((name, 'excluded'))
            elif obj.type in {'EMPTY', 'ARMATURE', 'CAMERA', 'LIGHT', 'SPEAKER', 'LIGHT_PROBE', 'LATTICE'}:
                skipped.append((name, obj.type))
            else:
                m, bounds = np.array(inst.matrix_world), np.array(obj.bound_box)
                if (bounds == -1).all():
                    raise ValueError(f'No evaluated bounds for {name}')
                p = bounds @ m[:3, :3].T + m[:3, 3]
                if p[:, 2].max() <= floor or p[:, 2].min() >= floor + height:
                    skipped.append((name, 'outside height interval'))
                    continue
                ground = p[:, :2] * (1., -1.)
                boxes.append([ground.min(0), ground.max(0)])
                sources.append(name)
        scene = cls(boxes)
        scene.sources, scene.skipped = sources, skipped
        return scene

    def reserve(self, name, track, width):
        """Add an existing piecewise linear [(second, x, z), ...] way over its active window."""
        v = np.array(track, float)
        if (name in self.tracks or v.ndim != 2 or v.shape[1] != 3 or len(v) < 2
                or not np.isfinite(v).all() or (np.diff(v[:, 0]) <= 0).any() or not 0 < width < np.inf):
            raise ValueError(f'Invalid or duplicate reservation for {name}')
        self.tracks[name] = v, width

    def _fit(self, name, job):
        # In a file, choose departures front to back regardless of insertion
        # order. Only same-time walks with wait budgets may move. Commit together.
        _, path, width, _, at = job
        a, b = path[[0, -1], 1:]
        behind = []
        for key, (_, p, size, budget, start) in self._queue.items():
            d = a-p[0, 1:]
            if (start == at and budget and d@(b-a) > 0 and np.allclose(p[-1, 1:]+d, b)
                    and abs(d@np.array([b[1]-a[1], a[0]-b[0]])) < (width+size)/2*hypot(*(b-a))):
                behind.append((d@(b-a), key))
        jobs = {name: job, **{k: self._queue[k] for _, k in sorted(behind)}}
        others = {k: v for k, v in self.tracks.items() if k not in jobs}
        changes = []
        for key, (r, base, size, budget, start) in jobs.items():
            for delay in np.linspace(0., budget, int(np.ceil(budget*8))+1):
                track = base.copy()
                track[:, 0] += delay
                if delay and np.isfinite(base[0, 0]):
                    track = np.vstack((base[0], track))
                conflict = _conflict(track, size, others)
                if not conflict:
                    others[key] = track, size
                    changes.append((r, start+delay-r.legs[0][0]))
                    break
                blocker = others[conflict[0]][0]
                if (len(blocker) == 2 and np.array_equal(blocker[0, 1:], blocker[-1, 1:])
                        and blocker[0, 0] <= start and blocker[-1, 0] >= base[-1, 0]+budget):
                    return conflict  # waiting cannot help against a bystander present for the entire trip
            else:
                return conflict
        for r, dt in changes:
            t, walk = r.legs[0]
            r.legs[0] = t+dt, walk
            r.end += dt
            r.pivots = [(k, u+dt, v+dt, x, z) for k, u, v, x, z in r.pivots]
        self.tracks.update(others)
        self._queue[name] = job

    def _check_places(self, boxes, reason, *points):
        for point in points:
            hit = np.flatnonzero(((boxes[:, 0] <= point) & (point <= boxes[:, 1])).all(1))
            if len(hit):
                raise ValueError(reason + ' by ' + ', '.join(self.sources[i] if self.sources else str(i) for i in hit))

    def still(self, name, point, *, yaw=0., seated=False, at=0., duration=60., width=.8,
              pace=None, busy_hands=(), **options):
        """Reserve a bystander and give free hands, gaze and weight their own idle plan."""
        point = np.asarray(point, float)
        if (point.shape != (2,) or not np.isfinite([*point, at, duration, yaw, width]).all()
                or min(duration, width) <= 0):
            raise ValueError('Invalid idle position, interval or width')
        track = np.array([(at, *point), (at+duration, *point)])
        if not seated:
            self._check_places(self.boxes + np.array([[-1.], [1.]])*(width/2), f'Blocked standing place for {name}', point)
        if _conflict(track, width, self.tracks):
            raise ValueError(f'Occupied standing place for {name}')
        pace = pace or Pace()
        act = (Sit if seated else Stand)(seed=crc32(name.encode()), **options)
        attach_idle(act, name=name, duration=max(duration, at+duration), age_group=pace.age_group, busy_hands=busy_hands)
        self.reserve(name, track, width)
        mover = Still(act, *point, yaw, scale=pace.scale)
        mover.end = at + duration
        return mover

    def walk(self, name, start, goal, *, at=0., pace=None, width=.8, wait=3., linger=None,
             appear=False, cell=.2, margin=6., **options):
        """Stand at both ends unless appear=True or linger is finite, respectively.
        Walks in a file may be delayed by up to wait seconds until all are planned.
        """
        a, b = np.asarray([start, goal], float)
        if (a.shape != (2,) or not np.isfinite([*a, *b, at, width, wait, linger or 0., cell, margin]).all()
                or min(width, cell, margin) <= 0 or min(wait, linger or 0.) < 0 or name in self.tracks):
            raise ValueError('Invalid walk dimensions or timing')
        seed = crc32(name.encode())
        pace = pace or Pace(seed=seed)
        padding = np.array([[-1.], [1.]]) * (width/2)
        boxes = self.boxes + padding
        self._check_places(boxes, 'Start or goal is blocked', a, b)
        near = ((boxes[:, 0] <= np.maximum(a, b)+margin+cell).all(1)
                & (boxes[:, 1] >= np.minimum(a, b)-margin-cell).all(1))
        boxes = boxes[near]
        for _ in range(8):
            for step, extra in ((cell, .06), (cell/4, .015), (cell/4, 0.)):
                try:
                    points = _way(a, b, boxes+np.array([[-extra], [extra]]), step, margin)
                    break
                except ValueError:
                    if not extra:
                        raise
            for rounding in (.55, .22, .06, .015):
                route = Route([(points, pace.speed, at)], pace.scale, seed, step_length=pace.step,
                              smooth_m=rounding, **options)
                walk = route.legs[0][1]
                path = walk.path
                line = np.column_stack((path.xs, path.zs)) * pace.scale
                if len(points) == 2 or all(_clear(x, z, boxes) for x, z in zip(line, line[1:])):
                    break
            else:
                raise ValueError(f'Rounded path is blocked for {name}')
            frames = np.arange(walk.end + 1)
            xz = np.array([path.sample(walk.arc(t))[:2] for t in frames]) * pace.scale
            track = np.column_stack((at + frames/walk.fps, xz))
            if not appear:
                track = np.vstack(((-np.inf, *a), track))
            if linger is None or linger:
                track = np.vstack((track, (np.inf if linger is None else track[-1, 0]+linger, *b)))
            conflict = self._fit(name, (route, track, width, wait, at))
            if conflict is None:
                if 'stay' not in options and all(v is None for v in route.arm_tracks):
                    route.act = Stand(seed)
                    attach_idle(route.act, name=name, duration=max(60., route.end+(linger or 60.)),
                                age_group=pace.age_group, allow_steps=False)
                route.traffic, route.name = self, name
                return route
            other, area = conflict
            if ((area[0]-width/2 <= b) & (b <= area[1]+width/2)).all():
                pace = copy(pace)
                pace._cruise(pace.speed*.9)
                continue
            if ((area[0]-width/2 <= a) & (a <= area[1]+width/2)).all():
                raise ValueError(f'Start blocked by {other} during walk')
            boxes = np.concatenate((boxes, [area + padding]))
        raise ValueError(f'Cannot separate {name} from {other}')
