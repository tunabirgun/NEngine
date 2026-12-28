# SPDX-License-Identifier: MIT
"""Use DIMOS Z-up waypoint arrays with the native Y-up walking solver."""
from pathlib import Path

import numpy as np

from . import Walk
from .path import WalkPath


def waypoint_walk(waypoints, *, pace=1.12, seed=1):
    """Make a Walk from DIMOS (N, 3) metre waypoints on the z=0 floor."""
    points = np.asarray(waypoints)
    if points.ndim != 2 or points.shape[1] != 3 or len(points) < 2:
        raise ValueError('waypoints must have shape (N, 3), N >= 2')
    if points.dtype.kind not in 'iuf' or not np.isfinite(points).all():
        raise ValueError('waypoints must contain finite real numbers')
    if np.any(np.abs(points[:, 2]) > 1e-5):
        raise ValueError('waypoints must lie on the DIMOS z=0 floor')
    if not np.isfinite(pace) or pace <= 0:
        raise ValueError('pace must be finite and positive')
    # Preserve handedness when mapping Z-up to Y-up: (x, y, z) -> (x, z, -y).
    path = WalkPath.from_points(np.column_stack((points[:, 0], -points[:, 1])))
    return Walk(path=path, pace=float(pace), seed=seed)


def load_waypoint_walk(path, *, pace=1.12, seed=1):
    """Load a numeric .npy array or a .npz containing `wpath`, without pickle."""
    path = Path(path)
    if path.suffix.lower() not in ('.npy', '.npz'):
        raise ValueError('expected a .npy or .npz waypoint file')
    data = np.load(path, allow_pickle=False)
    if isinstance(data, np.lib.npyio.NpzFile):
        with data:
            if 'wpath' not in data.files:
                raise ValueError('archive must contain wpath')
            points = data['wpath']
    else:
        points = data
    return waypoint_walk(points, pace=pace, seed=seed)


def _unit(v):
    n = float(np.linalg.norm(v))
    if not np.isfinite(n) or n < 1e-8:
        raise ValueError('degenerate joint frame')
    return v / n


def _basis(across, up):
    x = _unit(across)
    y = _unit(up - x * (up @ x))
    return np.column_stack((x, y, np.cross(x, y)))


def _forward_frame(forward, up):
    z = _unit(forward)
    y = _unit(up - z * (up @ z))
    return np.column_stack((np.cross(y, z), y, z))


def _motion_pose(p):
    from .rig import Pose, limb, matrix

    hips = _basis(p[1] - p[2], p[3] - p[0])
    chest = _basis(p[16] - p[17], p[12] - p[9])
    neck = _basis(p[16] - p[17], p[15] - p[12])
    j = {'root': matrix(p[0], hips), 'hips': matrix(p[0], hips),
         'lumbar': matrix(p[3], hips), 'thoracic': matrix(p[9], chest),
         'cervical': matrix(p[12], neck), 'head': matrix(p[15], neck)}
    for side, hip, knee, ankle, foot, shoulder, elbow, wrist, middle, index, pinky, sign in (
        ('R', 2, 5, 8, 11, 17, 19, 21, 43, 40, 46, -1),
        ('L', 1, 4, 7, 10, 16, 18, 20, 28, 25, 31, 1),
    ):
        for names, ids, ref in ((('thigh', 'shin', 'hip', 'knee'), (hip, knee, ankle), hips[:, 0]),
                                (('upper', 'forearm', 'shoulder', 'elbow'), (shoulder, elbow, wrist), chest[:, 0])):
            a, b, c = (p[i] for i in ids)
            _unit(b - a)
            _unit(c - b)
            limb(j, side, names, a, b, c, ref_x=ref)
        foot_rot = _forward_frame(p[foot] - p[ankle], hips[:, 1])
        hand_rot = _forward_frame(p[middle] - p[wrist],
                                  np.cross(p[middle] - p[wrist], -sign * (p[index] - p[pinky])))
        j['ankle' + side] = matrix(p[ankle], foot_rot)
        j['toe' + side] = matrix(p[foot], foot_rot)
        j['wrist' + side] = matrix(p[wrist], hand_rot)
        j['hand' + side] = matrix(p[wrist], hand_rot)
    if not all(np.isfinite(m).all() for m in j.values()):
        raise ValueError('degenerate joint frame')
    return Pose(j, np.array([p[8], p[7]]), [[False, 0], [False, 0]],
                np.array([p[8], p[7], p[21], p[20]]), [])


class JointMotion:
    """World-space SMPL-X joint positions, sampled in source-frame units."""

    def __init__(self, joints, fps):
        a = np.asarray(joints)
        f = np.asarray(fps)
        if a.ndim != 3 or a.shape[0] < 1 or a.shape[1:] != (55, 3) or a.dtype.kind not in 'fiu' or not np.isfinite(a).all():
            raise ValueError('joints must be finite numeric (frames, 55, 3)')
        if f.ndim != 0 or f.dtype.kind not in 'fiu' or not np.isfinite(f) or not 0 < f <= 1000:
            raise ValueError('fps must be a positive finite scalar')
        self.fps = float(f)
        self.end = len(a) - 1
        self._points = np.array(a[:, :, [0, 2, 1]], dtype=float)
        self._points[:, :, 2] *= -1
        for points in self._points:
            _motion_pose(points)

    def pose(self, frame):
        if not np.isfinite(frame):
            raise ValueError('frame must be finite')
        t = min(self.end, max(0.0, float(frame)))
        i = int(t)
        u = t - i
        points = self._points[i] if i == self.end else (1 - u) * self._points[i] + u * self._points[i + 1]
        return _motion_pose(points)


def load_joint_motion(path):
    """Load a numeric NPZ containing world-space `joints` and scalar `fps`."""
    if Path(path).suffix.lower() != '.npz':
        raise ValueError('expected a numeric .npz joint archive')
    with np.load(path, allow_pickle=False) as data:
        if not {'joints', 'fps'} <= set(data.files):
            raise ValueError('archive requires joints and fps')
        return JointMotion(data['joints'], data['fps'])
