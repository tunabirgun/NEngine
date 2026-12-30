# SPDX-License-Identifier: MIT
"""Compare connected limb directions in the engine's +X left, +Y up, +Z forward frame."""
from functools import lru_cache
import json
from pathlib import Path

import numpy as np

# Reference excursions from neutral in degrees. See README for sources and populations.
ROM = {
    'shoulder_flexion': 172., 'shoulder_extension': 60., 'shoulder_abduction': 180.,
    'shoulder_internal': 70., 'shoulder_external': 90., 'elbow_flexion': 150., 'pronation': 82., 'supination': 90.6,
    'wrist_extension': 80., 'wrist_flexion': 70., 'ulnar_deviation': 30., 'radial_deviation': 20.,
    'neck_flexion': 45., 'neck_extension': 45., 'neck_side': 45., 'neck_turn': 80.,
    'spine_flexion': 90., 'spine_extension': 30., 'spine_side': 30., 'spine_turn': 30.,
    'hip_flexion': 133.8, 'hip_extension': 18.1, 'knee_flexion': 141.9,
    'ankle_dorsiflexion': 13.8, 'ankle_plantarflexion': 62.1,
}
GROUPS = ('trunk', 'armL', 'armR', 'legL', 'legR')


def unit(v):
    v = np.asarray(v, dtype=float)
    n = np.linalg.norm(v, axis=-1, keepdims=True)
    if v.shape[-1] != 3 or not np.isfinite(n).all() or np.any(n < 1e-8):
        raise ValueError('Expected finite nonzero 3D directions')
    return v/n


def trunk_frame(hips, left, right):
    """Columns are left, up, forward. Use shoulder heads, not collar bones."""
    up = unit((np.asarray(left)+right)*.5-hips)
    forward = unit(np.cross(np.subtract(left, right), up))
    return np.stack((np.cross(up, forward), up, forward), axis=-1)


def features(joints):
    """Engine joint matrices -> unit vector rows. Accept one pose or a batch."""
    pos = lambda key: np.asarray(joints[key])[..., :3, 3]
    rot = lambda key: np.asarray(joints[key])[..., :3, :3]
    trunk = trunk_frame(pos('hips'), pos('upperL'), pos('upperR'))
    pelvis = rot('hips')
    head = rot('head')
    def local(frame, *vectors):
        return unit(np.stack(vectors, axis=-2) @ frame)
    result = {'trunk': local(pelvis, trunk[..., 1], trunk[..., 2], head[..., 1], head[..., 2])}
    for side in 'LR':
        a, b, c = (pos(k+side) for k in ('upper', 'forearm', 'hand'))
        hand = rot('hand'+side)
        result['arm'+side] = local(trunk, b-a, c-b, hand[..., 2], hand[..., 1])
        a, b, c, d = (pos(k+side) for k in ('thigh', 'shin', 'ankle', 'toe'))
        result['leg'+side] = local(pelvis, b-a, c-b, d-c)
    return result


def decode(rotations):
    """Reconstruct limb features from 14 parent-relative rotation matrices."""
    r = np.asarray(rotations, float)
    if r.shape[-3:] != (14, 3, 3) or not np.isfinite(r).all():
        raise ValueError('Invalid pose library')
    chest = r[..., 0, :, :]
    head = chest @ r[..., 1, :, :]
    rows = lambda *v: unit(np.stack(v, axis=-2))
    out = {'trunk': rows(chest[..., 1], chest[..., 2], head[..., 1], head[..., 2])}
    for i, group in enumerate(GROUPS[1:]):
        a, b, c = np.moveaxis(r[..., 2+3*i:5+3*i, :, :], -3, 0)
        b = a @ b
        c = b @ c
        out[group] = rows(a[..., 1], b[..., 1], c[..., 2], c[..., 1]) if i < 2 else rows(
            a[..., 1], b[..., 1], c[..., 2])
    return out


@lru_cache(maxsize=1)
def load_library():
    with Path(__file__).with_name('natural_pose.json').open(encoding='utf-8') as stream:
        data = json.load(stream)
    rotations = np.asarray(data.pop('rotations'), float).reshape(-1, 14, 3, 3)/1000
    # Restore orthogonality after quantization.
    u, _, vh = np.linalg.svd(rotations)
    data['rotations'] = u @ vh
    data['directions'] = decode(data['rotations'])
    data['activity'] = np.asarray(data['activity'])
    if len(data['activity']) != len(rotations) or np.any(np.linalg.det(data['rotations']) < 0):
        raise ValueError('Invalid library rotation or activity')
    return data


def _search(query, bank):
    # Chord RMS expressed as its equivalent angle. Blocks bound peak memory.
    width = bank.shape[1]
    q = query.reshape(-1, width*3)
    b = bank.reshape(-1, width*3)
    ids, angles = [], []
    for start in range(0, len(q), 256):
        similarity = np.einsum('ij,kj->ik', q[start:start+256], b)/width
        idx = similarity.argmax(1)
        ids.append(idx)
        angles.append(np.degrees(np.arccos(np.clip(similarity.max(1), -1., 1.))))
    shape = query.shape[:-2]
    return np.concatenate(angles).reshape(shape), np.concatenate(ids).reshape(shape)


def nearest(group, directions, *, activity=None):
    """Return distance in degrees and matching unit vectors, optionally within an activity."""
    data = load_library()
    bank = data['directions'][group]
    q = unit(directions)
    if q.shape[-2:] != bank.shape[-2:] or not q.size:
        raise ValueError(f'Expected (..., {bank.shape[1]}, 3) for {group}')
    if activity is not None:
        bank = bank[data['activity'] == activity]
        if not len(bank):
            raise ValueError('Unknown activity')
    distance, idx = _search(q, bank)
    return distance, bank[idx]


def distances(joints):
    """Nearest recorded pose distance for each arm, each leg and trunk with head."""
    return {group: nearest(group, q)[0] for group, q in features(joints).items()}


def pull_arm(side, shoulder, elbow, wrist, trunk, *, target=None, activity='walk'):
    """Return elbow, wrist and hand rotation in world space, preserving both lengths.

    Try the target on the two-link circle. A valid pose takes priority over reach.
    Without one, use the closest recorded pair of directions for this activity.
    """
    if side not in ('L', 'R'):
        raise ValueError('Expected L or R')
    s, e, w = np.asarray([shoulder, elbow, wrist], float)
    t = np.asarray(trunk, float)
    if t.shape != (3, 3) or not np.allclose(t.T @ t, np.eye(3), atol=1e-5) or np.linalg.det(t) < 0:
        raise ValueError('Expected a right-handed trunk rotation')
    a, b = np.linalg.norm(e-s), np.linalg.norm(w-e)
    q = unit([e-s, w-e]) @ t
    data = load_library()
    bank = data['directions']['arm'+side]
    if activity is not None:
        bank = bank[data['activity'] == activity]
    bank = bank[_allowed(side, bank[:, :2], activity)]
    if not len(bank):
        raise ValueError('No eligible poses for this activity')
    cost = np.sum((bank[:, :2]-q)**2, axis=(1, 2))
    if target is not None:
        w = np.asarray(target, float)
        d = np.linalg.norm(w-s)
        if w.shape != (3,) or not np.isfinite(d):
            raise ValueError('Invalid wrist target')
        n = (w-s)/max(1e-8, d)
        goal = (w-s) @ t
        cost += 12*np.sum((a*bank[:, 0]+b*bank[:, 1]-goal)**2, axis=1)/(a+b)**2
    upper, lower, fingers, back = bank[cost.argmin()] @ t.T
    reference = np.stack((upper, lower)) @ t
    if target is not None and max(1e-8, abs(a-b)) <= d <= a+b:
        along = (a*a-b*b+d*d)/(2*d)
        pole = upper-n*(upper@n)
        if np.linalg.norm(pole) < 1e-7:
            pole = np.cross(n, np.eye(3)[np.argmin(abs(n))])
        e = s+along*n+np.sqrt(max(0., a*a-along*along))*unit(pole)
        pair = unit([e-s, w-e]) @ t
        # Do not pivot the forearm away from the recorded hand orientation.
        if _allowed(side, pair, activity) and np.min((pair*reference).sum(-1)) >= np.cos(np.radians(15)):
            return e, w, np.column_stack((np.cross(back, fingers), back, fingers))
    e = s+a*upper
    return e, e+b*lower, np.column_stack((np.cross(back, fingers), back, fingers))


def motion_rates(directions, fps):
    """Angular speed and change in angular velocity, degrees/s and degrees/s² per vector."""
    v = unit(directions)
    if v.ndim != 3 or len(v) < 3 or not np.isfinite(fps) or fps <= 0:
        raise ValueError('Expected at least three poses and positive fps')
    axes = np.cross(v[:-1], v[1:])
    norm = np.linalg.norm(axes, axis=-1)
    angle = np.degrees(np.arctan2(norm, (v[:-1]*v[1:]).sum(-1)))
    omega = axes*(angle*fps/np.maximum(norm, 1e-12))[..., None]
    return angle*fps, np.linalg.norm(np.diff(omega, axis=0), axis=-1)*fps


# Rounded outward from P10 and P90 of the 130 recording medians.
CROWD = np.array([[-13., -1., 21., 7.], [0., 9., 36., 18.]])
FREE = {'walk': ((-35., -12., 0., 0.), (30., 26., 75., 40.)),
        'stand': ((-30., -10., 0., 0.), (15., 23., 60., 34.))}


def crowd_check(angles):
    """Compare pooled free walking arm samples, including individual outliers."""
    rows = np.asarray(angles, float)
    if rows.ndim != 2 or rows.shape[1] != 4 or not len(rows) or not np.isfinite(rows).all():
        raise ValueError('Expected finite walking arm samples (N, 4)')
    median = np.median(rows, axis=0)
    return median, (median < CROWD[0]) | (median > CROWD[1])


def arm_angles(side, directions):
    """Forward, outward, bend and lift of one arm or a batch, in degrees."""
    if side not in ('L', 'R'):
        raise ValueError('Expected L or R')
    a, b = np.moveaxis(unit(directions)[..., :2, :], -2, 0)
    return np.degrees(np.stack((np.arctan2(a[..., 2], -a[..., 1]),
                                np.arcsin(a[..., 0]*(1 if side == 'L' else -1)),
                                np.arccos(np.clip((a*b).sum(-1), -1., 1.)),
                                np.arccos(-a[..., 1])), axis=-1))


def bend_limit(group, proximal):
    """Animation guard interpolating the example configurations in Jiang & Liu, figs 4–5."""
    x, y, z = np.moveaxis(unit(proximal), -1, 0)
    if group == 'arm':
        behind = np.clip((-z-.42)/.45, 0., 1.) * np.clip(1.-abs(x), 0., 1.)
        return ROM['elbow_flexion'] - (ROM['elbow_flexion']-35.)*behind
    if group == 'leg':
        return 145.+20.*np.clip(np.maximum(z, 0.)-abs(x), -1., 1.)
    raise ValueError('Expected arm or leg')


def _allowed(side, pair, activity):
    values = arm_angles(side, pair)
    ok = values[..., 2] <= bend_limit('arm', pair[..., 0, :])
    for value, limit, applies in arm_guards(values).values():
        ok &= ~(np.asarray(applies) & (value > limit))
    if activity in FREE:
        low, high = FREE[activity]
        ok &= ((values >= low) & (values <= high)).all(axis=-1)
    return ok


def _dot(a, b):
    return (a*b).sum(-1)


def _angle(a, b):
    return np.degrees(np.arccos(np.clip(_dot(unit(a), unit(b)), -1., 1.)))


def joint_angles(q, pelvis_up):
    """Segment angles in degrees. Gravity is expressed in the pelvis frame."""
    up, front, head_up, head_front = np.moveaxis(q['trunk'], -2, 0)
    left = np.cross(up, front)
    gravity = unit(pelvis_up)
    atan = lambda y, x: np.degrees(np.arctan2(y, x))
    asin = lambda x: np.degrees(np.arcsin(np.clip(x, -1., 1.)))
    result = dict(lean=atan(-_dot(front, gravity), _dot(up, gravity)),
                  side=asin(-_dot(left, gravity)), twist=atan(front[..., 0], front[..., 2]),
                  pitch=asin(-_dot(head_front, up)),
                  yaw=atan(_dot(head_front, left), _dot(head_front, front)))
    for side, sign in [('L', 1), ('R', -1)]:
        a, b, fingers, back = np.moveaxis(q['arm'+side], -2, 0)
        result['wrist'+side] = asin(_dot(b, back))
        # A gravity-referenced thumb axis stays defined when the elbow straightens.
        vertical = np.stack((_dot(left, gravity), _dot(up, gravity), _dot(front, gravity)), axis=-1)
        horizontal = np.cross(vertical, [0., 0., 1.])
        horizontal /= np.maximum(np.linalg.norm(horizontal, axis=-1, keepdims=True), 1e-8)
        ahead = np.cross(horizontal, vertical)
        thumb = sign*np.cross(fingers, back)
        yaw = atan(-sign*_dot(thumb, horizontal), _dot(thumb, ahead))
        relaxed = (_angle(a, b) < 60.) & (_dot((a+b)/np.maximum(np.linalg.norm(a+b, axis=-1, keepdims=True), 1e-8), vertical) < -.78) & (_dot(a, vertical) < -.67)
        result['thumb'+side] = np.where(relaxed & (abs(_dot(thumb, vertical)) < .95), yaw, np.nan)
        result['deviation'+side] = sign*asin(_dot(b, np.cross(back, fingers)))
        # The hinge plane loses its direction near a straight elbow.
        hinge = sign*np.cross(b, a)
        roll = sign*atan(_dot(np.cross(hinge, back), b), _dot(hinge, back))
        result['roll'+side] = np.where(np.linalg.norm(hinge, axis=-1) > .17, roll, np.nan)
        thigh, shin, foot = np.moveaxis(q['leg'+side], -2, 0)
        result['knee'+side] = _angle(thigh, shin)
        result['hip'+side] = atan(thigh[..., 2], -thigh[..., 1])
        result['ankle'+side] = _angle(shin, foot)-90.
    return result


def strides(points, fps, *, vertical=1):
    """Yield level, steady strides as (side, first, last, metrics). Points use engine names."""
    hip = np.asarray(points['hips'], float)
    if fps <= 0 or not np.isfinite(fps) or vertical not in (0, 1, 2):
        raise ValueError('Expected positive sample frequency and a vertical axis')
    if len(hip) < 5:
        return
    ground = [i for i in range(3) if i != vertical]
    track = hip[:, ground]
    forward = trunk_frame(hip, points['upperL'], points['upperR'])[:, :, 2]
    forward[:, vertical] = 0
    forward /= np.maximum(np.linalg.norm(forward, axis=1, keepdims=True), 1e-8)
    v = np.linalg.norm(np.gradient(track, axis=0), axis=1)*fps
    foot_gap = _dot(points['ankleL']-points['ankleR'], forward)
    for side, sign in [('L', 1), ('R', -1)]:
        thigh, knee, foot = (points[k+side] for k in ('thigh', 'shin', 'ankle'))
        a, b = knee-thigh, foot-knee
        height = 2*np.median(np.linalg.norm(a, axis=1)+np.linalg.norm(b, axis=1))
        bend = _angle(a, b)
        hip_angle = np.degrees(np.arctan2(_dot(a, forward), -a[:, vertical]))
        gap = sign*foot_gap
        peaks = np.flatnonzero((gap[1:-1] >= gap[:-2]) & (gap[1:-1] > gap[2:])
                              & (gap[1:-1] > .1*height))+1
        for i, j in zip(peaks, peaks[1:]):
            duration = (j-i)/fps
            if not .55 <= duration <= 1.85 or gap[i:j].min() > -.1*height:
                continue
            length = np.linalg.norm(track[j]-track[i])
            speed = length/duration
            if not .6 <= speed <= 2.2 or v[i:j].min() < .45*speed or v[i:j].max() > 1.6*speed:
                continue
            if abs(foot[i, vertical]-foot[j, vertical]) > .04*length or forward[i]@forward[j] < .85:
                continue
            feet = np.stack([points['ankle'+s][i:j+1, vertical] for s in 'LR'])
            clearance = feet-feet.min(axis=1, keepdims=True)
            # Reject flight and opposite steps on a different tread.
            if (clearance.min(axis=0) > .035*height).any() or abs(np.diff(feet.min(axis=1))[0]) > .04*height:
                continue
            phase = np.arange(j-i+1)/(j-i)
            curve = np.interp(np.arange(101)/100, phase, bend[i:j+1])
            yield side, i, j, dict(stance=curve[20:51].min(), loading=curve[5:31].max(),
                                  swing=curve[60:91].max(), knee=np.median(curve),
                                  hip_range=np.ptp(hip_angle[i:j+1]), speed=speed, height=height,
                                  stride=length, cadence=120/duration)


def gait_summary(joints, fps, *, vertical=1, active=None, pushing=False):
    """One row per leg and posture medians for a contiguous take. Skip transitions."""
    p = {key: np.asarray(value)[..., :3, 3] for key, value in joints.items()}
    if pushing or len(p['hips']) < 5:
        return {}
    gait = load_library()['gait']
    q = features(joints)
    angles = joint_angles(q, np.asarray(joints['hips'])[:, vertical, :3])
    ok = np.zeros(len(p['hips']), bool)
    samples = {'L': [], 'R': []}
    for side, i, j, row in strides(p, fps, vertical=vertical):
        ok[i:j] = True
        h = row['height']
        x = row['speed']/np.sqrt(9.81*h)
        for key, scale in [('stride', 1/h), ('cadence', np.sqrt(h/9.81)/60)]:
            row[key+'_residual'] = row[key]*scale - np.polyval(gait['regression'][key], x)
        samples[side].append(row)
    summary = {}
    for side, rows in samples.items():
        if rows:
            summary[side] = {k: float(np.median([r[k] for r in rows])) for k in rows[0]}
            summary[side]['cycles'] = len(rows)
    if ok.any():
        posture = {}
        for key in gait['posture']:
            mask = ok & np.isfinite(angles[key])
            if key[-1] in 'LR' and active is not None:
                mask &= ~active[key[-1]]
            if mask.sum() >= 4:
                posture[key] = float(np.median(angles[key][mask]))
        summary['posture'] = posture
    # Require a continuous stationary interval and both thighs pointing down.
    v = np.linalg.norm(np.gradient(p['hips'], axis=0), axis=1)*fps
    still = (v < .18) & ~ok & (q['legL'][:, 0, 1] < -.65) & (q['legR'][:, 0, 1] < -.65)
    window = max(1, round(fps))
    if len(v) >= window:
        stable = np.convolve(still.astype(int), np.ones(window), 'valid') == window
        static = np.convolve(stable.astype(int), np.ones(window), 'full') > 0
        if static.any():
            summary['standing'] = {'support': float(np.median(np.minimum(angles['kneeL'], angles['kneeR'])[static]))}
    return summary


def gait_checks(summaries):
    """Return individual and group flags plus population medians for a mapping of actors to rows."""
    gait = load_library()['gait']
    limits = {**gait['limits'], **gait['posture'], 'standing': [0., 0., 0., 12., 12.]}
    singles = {**gait['individual'], 'standing': [0., 12.]}
    group_blocks = {'stance', 'loading', 'knee', 'standing', 'lean', 'thumbL', 'thumbR'}
    samples = {k: [] for k in limits}
    issues = []

    def flag(actor, label, value, band, block):
        if not np.isfinite(value):
            raise ValueError('Invalid gait measurement')
        if not band[0] <= value <= band[1]:
            issues.append(dict(actor=actor, fault=label, value=round(value, 3), limit=list(band), block=block))

    for name, summary in summaries.items():
        for part, row in summary.items():
            for key, value in row.items():
                if part == 'standing':
                    metric, label = 'standing', 'standing knee '+key
                else:
                    metric = key.removesuffix('_residual')
                    if key in ('stride', 'cadence') or metric not in limits:
                        continue
                    label = part+' '+key
                samples[metric].append(value)
                flag(name, label, value, singles[metric],
                     metric in gait['limits'] or metric in {'lean', 'side', 'twist', 'standing'})
    medians = {}
    for key, values in samples.items():
        if values:
            median = float(np.median(values))
            medians[key] = round(median, 3)
            if len(values) >= 5:
                flag('CROWD', key, median, (limits[key][1], limits[key][-2]), key in group_blocks)
    return issues, medians


def arm_guards(angles):
    """Production limits for every arm, including supports and grips. Degrees."""
    forward, outward, bend, lift = np.moveaxis(np.asarray(angles, float), -1, 0)
    return {
        'extension': (-forward, 60., True),
        'bent behind': (-forward, 40., bend > 50.),
        'outward behind': (outward, 50., forward < 0.),
    }


def stiff_arm(frames, angles, fps, step):
    """Flag entire continuous runs beyond two seconds. Do not bridge hidden pictures."""
    frames = np.asarray(frames)
    angles = np.asarray(angles)
    forward, outward, bend, lift = angles.T
    mask = (forward > 0.) & (lift > 50.) & (bend < 3.)
    flagged = np.zeros(len(frames), bool)
    idx = np.flatnonzero(mask)
    if idx.size:
        cuts = (np.diff(idx) != 1) | (np.diff(frames[idx]) != step)
        for group in np.split(idx, np.flatnonzero(cuts)+1):
            if frames[group[-1]]-frames[group[0]] > 2*fps:
                flagged[group] = True
    return flagged
