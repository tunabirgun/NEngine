# SPDX-License-Identifier: MIT
"""Retarget NEngine joint frames to the Google GNM Body 4.0 deformation rig."""
from functools import lru_cache
from math import atan2, cos, remainder, sin, tau
from pathlib import Path

import numpy as np
from numpy.linalg import norm

from .gait import ANKLE, BALL, HEEL, TOE, ease
from .hands import DIGITS, HAND_POSES, hand_joints
from .rig import matrix, ry, two_bone

SIDES = (('right', 'R', -1), ('left', 'L', 1))
CORE = ('hips', 'lumbar', 'thoracic', 'cervical', 'head')
LIMBS = ('upper', 'forearm', 'hand', 'thigh', 'shin', 'ankle', 'toe')
REQUIRED = CORE + tuple(bone+s for _, s, _ in SIDES for bone in LIMBS)
FINGERS = tuple(f'hand{s}_{d}{k}' for s in 'RL' for d in DIGITS for k in (1, 2, 3))


def _unit(v):
    length = norm(v)
    if not np.isfinite(length) or length < 1e-8:
        raise ValueError('Degenerate body segment')
    return v/length


def _frame(forward, across):
    z = _unit(forward)
    y = _unit(np.cross(z, across))
    return np.column_stack((np.cross(y, z), y, z))


def _swing(a, b):
    """Shortest rotation between unit vectors, including a folded-back limb."""
    v = np.cross(a, b)
    d = float(a @ b)
    if d < -1 + 1e-8:
        axis = _unit(np.cross(a, np.eye(3)[np.argmin(abs(a))]))
        return 2*np.outer(axis, axis)-np.eye(3)
    x, y, z = v
    k = np.array(((0, -z, y), (z, 0, -x), (-y, x, 0)))
    return np.eye(3)+k+k@k/(1+d)


def _twist(axis, r):
    """Signed axial part of a relative rotation, in the rest frame."""
    x, y, z = axis
    k = np.array(((0, -z, y), (z, 0, -x), (-y, x, 0)))
    angle = atan2((k*r).sum(), np.trace(r)-axis@r@axis)
    return k, k@k, angle


def _array(model, key, shape, kind='f'):
    a = model[key]
    if a.shape != shape or a.dtype.kind not in kind or (kind == 'f' and not np.isfinite(a).all()):
        raise ValueError(f'Invalid GNM array {key}')
    return a


@lru_cache(maxsize=1)
def _template(path, modified, size):
    # Retain only the ten axial shape controls used by the retargeter. Each fit
    # takes its own writable vertices, joints and weights from this one template.
    with np.load(path, allow_pickle=False) as m:
        if str(m['variant']) != 'body' or str(m['version']) != '4.0':
            raise ValueError('Choose Google GNM Body v4.0 (gnm_body.npz)')
        keys = ('joint_names', 'joint_parent_indices', 'quads', 'quad_uvs',
                'template_vertex_positions', 'template_joint_positions')
        data = {k: m[k] for k in keys}
        for field in ('joint_names', 'control_joint_indices', 'twist_driver_indices',
                      'twist_fractions', 'skinning_weights'):
            key = 'deformation_rig/'+field
            data[key] = m[key]
        ids = m['identity_names'].tolist()
        names = [f'skel_{side}_{part}' for side, _, _ in SIDES
                 for part in ('arm', 'elbow', 'hand', 'knee', 'foot')]
        indices = [ids.index(name) for name in names]
        data['identity_names'] = np.array(names)
        for key, n in [('joint_identity_basis', 64), ('vertex_identity_basis', 37105)]:
            data[key] = _array(m, key, (len(ids), n, 3))[indices]
    for a in data.values():
        a.setflags(write=False)
    return data


class GNMBody:
    """An offline GNM Body template, fitted once to the source limb lengths."""

    def __init__(self, path, reference, *, chest=1., waist=1., hips=1., reach=1.):
        if not all(.85 <= x <= 1.15 for x in (chest, waist, hips, reach)):
            raise ValueError('Body ratios must be between 0.85 and 1.15')
        self.reach, self.chest = reach, chest
        path = Path(path).resolve()
        stat = path.stat()
        m = _template(path, stat.st_mtime_ns, stat.st_size)
        rig = 'deformation_rig/'
        self.names = _array(m, rig+'joint_names', (88,), 'U').tolist()
        if len(set(self.names)) != 88 or self.names[:64] != m['joint_names'].tolist():
            raise ValueError('Invalid GNM joint order')
        self.control = _array(m, rig+'control_joint_indices', (88,), 'iu').copy()
        drivers = _array(m, rig+'twist_driver_indices', (88,), 'i')
        fractions = _array(m, rig+'twist_fractions', (88,))
        parents = _array(m, 'joint_parent_indices', (64,), 'i')
        if (parents[0] != -1 or (parents[1:] < 0).any() or (parents[1:] >= np.arange(1, 64)).any()
                or (self.control < 0).any() or (self.control >= 64).any()
                or not np.array_equal(self.control[:64], np.arange(64))
                or (drivers < -1).any() or (drivers > 63).any() or (fractions < 0).any() or (fractions > 1).any()):
            raise ValueError('Invalid GNM deformation hierarchy')
        self.parents = np.r_[parents, self.control[64:]]
        self.twists = [(i, int(self.control[i]), int(driver), float(fractions[i]))
                       for i, driver in enumerate(drivers) if driver >= 0]
        self.weights = _array(m, rig+'skinning_weights', (88, 37105))
        self.faces = _array(m, 'quads', (37000, 4), 'iu')
        self.uvs = _array(m, 'quad_uvs', (37000, 4, 2))
        if (self.weights.min() < 0 or not np.allclose(self.weights.sum(0), 1, atol=1e-6)
                or self.faces.min() < 0 or self.faces.max() >= self.weights.shape[1]):
            raise ValueError('Invalid GNM skin weights or face indices')
        self.vertices = _array(m, 'template_vertex_positions', (37105, 3)).astype(float)
        joints = _array(m, 'template_joint_positions', (64, 3)).astype(float)
        # Keep a stable clothing surface across builds. Cut below the chin before fitting.
        keep = self.vertices[:, 1] < joints[self.names.index('head'), 1]-.061
        use = keep[self.faces].all(axis=1)
        self.uvs = self.uvs[use]
        kept, indices = np.unique(self.faces[use], return_inverse=True)
        self.faces = indices.reshape(-1, 4)
        self.weights = self.weights[:, kept]
        ids = m['identity_names'].tolist()
        delta = np.zeros(len(ids), 'f')
        for side, s, _ in SIDES:
            delta[ids.index('skel_'+side+'_arm')] = chest-1
            for child, a, b in [('elbow', 'upper', 'forearm'), ('hand', 'forearm', 'hand'),
                                ('knee', 'thigh', 'shin'), ('foot', 'shin', 'ankle')]:
                name = side+'_'+child
                i = self.names.index(name)
                length = norm(reference[b+s][:3, 3]-reference[a+s][:3, 3])
                if child in ('elbow', 'hand'):
                    length *= reach
                delta[ids.index('skel_'+name)] = length/norm(joints[i]-joints[parents[i]])-1
        if not np.isfinite(delta).all() or np.max(abs(delta)) > 0.65:
            raise ValueError('Expected NEngine limb lengths at 1.72 m reference height')
        # Use the official axial bases to change bone length without scaling limb girth.
        for key, target in [('joint_identity_basis', joints), ('vertex_identity_basis', self.vertices)]:
            basis = _array(m, key, (len(ids), *target.shape))
            for i in np.flatnonzero(delta):
                target += delta[i]*basis[i]
        self.vertices = self.vertices[kept]

        # Shape each cross-section in the bind pose. Keep arms and hands independent of the waist.
        y = self.vertices[:, 1]-joints[0, 1]
        factor = np.interp(y, [-.35, -.04, .15, .38, .55], [1., hips, waist, chest, 1.])
        torso = self.weights[:4].sum(axis=0)
        thighs = sum(w for w, name in zip(self.weights, self.names) if '_leg' in name)
        # A relaxed silhouette in the proportions of NEngine's dressed figures.
        width = 1+(.89*factor-1)*torso+(.94*factor-1)*thighs
        self.vertices[:, 0] *= width
        self.vertices[:, 2] = joints[0, 2]+(self.vertices[:, 2]-joints[0, 2])*(width-.11*torso)

        self.rest = dict(zip(self.names[:64], joints))
        # Extend the cut neck into the oval. The upper ring follows the head on turns.
        head = self.rest['head']
        self.centre = head+np.array((0., .073, -.005))
        neck = np.clip((self.vertices[:, 1]-head[1]+.094)/.028, 0., 1.)
        neck *= np.clip((.095-abs(self.vertices[:, 0]))/.033, 0, 1)
        neck = neck**2*(3-2*neck)
        shoulders = np.clip((abs(self.vertices[:, 0])-.05)/.085, 0, 1)*np.clip((y-.40)/.115, 0, 1)
        self.vertices[:, 1] += .085*neck-.024*shoulders
        self.vertices[:, 0] *= 1-.29*neck-.06*shoulders
        self.vertices[:, 2] += neck*.27*(self.centre[2]-self.vertices[:, 2])
        self.weights *= 1-neck
        self.weights[self.names.index('head')] += neck
        self.origins = joints[self.control]
        self.palms, self.soles = {}, {}
        self.axes = {}
        for side, s, sign in SIDES:
            p = side+'_'
            j = self.rest
            palm = j[p+'hand']
            knuckles = j[p+'hand_index_1']-j[p+'hand_pinky_1']
            self.palms[s] = _frame(j[p+'hand_middle_1']-palm, -sign*knuckles)
            for a, b in [('arm', 'elbow'), ('elbow', 'hand'), ('leg', 'knee'), ('knee', 'foot')]:
                self.axes[self.names.index(p+a)] = _unit(j[p+b]-j[p+a])
                # Reduce bulging at the biceps and calves without moving a joint.
                start = j[p+a]
                axis = self.axes[self.names.index(p+a)]
                amount = sum(w for w, name in zip(self.weights, self.names)
                             if name == p+a or name.startswith(p+a+'_twist_'))
                offset = self.vertices-start
                radial = offset-np.outer(offset@axis, axis)
                self.vertices -= radial*amount[:, None]*(.16 if a in ('arm', 'elbow') else .10)
            foot = j[p+'foot']
            toe = j[p+'toe_base']-foot
            flat = ry(-atan2(toe[0], toe[2]))
            # Align the sole to the engine's heel, ball and toe rocker in foot space.
            v = self.vertices
            idx = (sign*v[:, 0] > 0) & (v[:, 1] < foot[1]+0.045)
            local = (v[idx]-foot)@flat.T
            _, y, z = local.T
            weight = np.clip((0.04-y)/0.07, 0, 1)
            back, front, ball = -z.min(), z.max(), (flat@toe)[2]
            fitted = np.interp(z, [-back, 0, ball, front], [-HEEL, 0, BALL, BALL+TOE])
            z += weight*(fitted-z)
            y += weight*(-ANKLE-y.min())
            v[idx] = local@flat+foot
            self.soles[s] = flat
        self._ease_underarms()
        # Spread a deep elbow bend over the surrounding skin, stopping well
        # before the wrist so the hand and finger weights stay unchanged.
        for side, _, _ in SIDES:
            distance = norm(self.vertices-self.rest[side+'_elbow'], axis=1)
            self._smooth_weights(np.clip((.115-distance)/.06, 0., 1.), 95)

    def _ease_underarms(self):
        """Spread the skin weights below each shoulder so that a lowered arm does not fold into the chest."""
        _, y, z = (self.vertices-self.rest['left_arm']).T
        x = abs(self.vertices[:, 0])-self.rest['left_arm'][0]
        ease = np.clip(1.6-1.6*(((x-.02)/.09)**2+((y+.11)/.12)**2+(z/.10)**2), 0., 1.)
        self._smooth_weights(ease, 150)

    def _smooth_weights(self, ease, passes):
        use = np.flatnonzero(ease)
        if not use.size:
            return
        near = self.faces[(ease[self.faces] > 0).any(axis=1)]
        around, index = np.unique(near, return_inverse=True)
        index = index.reshape(near.shape)
        # Each quad gives every corner its next one. The weights keep summing to one.
        step = np.zeros((len(around), len(around)), 'f')
        np.add.at(step, (index.ravel(), np.roll(index, -1, axis=1).ravel()), 1.)
        row = np.searchsorted(around, use)
        step = step[row]/step[row].sum(axis=1, keepdims=True)
        bones = np.flatnonzero(self.weights[:, around].any(axis=1))
        w = self.weights[np.ix_(bones, around)].T
        strength = .5*ease[use, None].astype('f')
        for _ in range(passes):
            w[row] += strength*(step@w-w[row])
        self.weights[np.ix_(bones, around)] = w.T

    def _sleeve(self, pos, r, prefix, sign):
        """Give the inner arm room to swing alongside the dressed chest. Keep the wrist target."""
        rest = self.rest
        centre = pos['hips']
        for parent, child in (('hips', 'spine_1'), ('spine_1', 'spine_2'), ('spine_2', 'spine_3')):
            centre = centre+r[parent]@(rest[child]-rest[parent])
        axis = sign*r['spine_3'][:, 0]
        base, elbow, wrist = (pos[prefix+part] for part in ('arm', 'elbow', 'hand'))
        # Lateral envelope in metres for the 1.72 m reference body, including fabric.
        socket = .207+.12*(self.chest-1)
        sleeve = .264+.10*(self.chest-1)
        shift = min(.042, max(0., socket-axis@(base-centre)))
        bend = min(.075, max(0., sleeve-axis@(elbow-centre)))
        if not shift and not bend:
            return
        upper, lower = norm(elbow-base), norm(wrist-elbow)
        # Let the shoulder follow a long reach instead of pulling the hand
        # off its target. Keep a slight bend to stabilize the elbow plane.
        base_fit = base+axis*shift
        delta = wrist-base_fit
        distance = norm(delta)
        excess = max(0., distance-upper-lower+min(.008, shift))
        base_fit += delta*(excess/max(distance, 1e-8))
        # Never steer through the reach axis. Crossing it reverses the
        # bend plane even when consecutive wrist targets barely differ.
        pole = elbow-base
        radial = pole-delta*((pole@delta)/max(distance**2, 1e-16))
        opposition = -axis@radial
        if opposition > 0:
            bend = min(bend, .75*(radial@radial)/opposition)
        mid, _ = two_bone(base_fit, wrist, upper, lower, pole+axis*bend, soft_k=.0001)
        # A straight arm has no reliable bend plane. Fade back to its
        # captured pose before the IK solver switches to a fallback pole.
        weight = ease(norm(radial)/.010)
        pos[prefix+'arm'] = base+weight*(base_fit-base)
        pos[prefix+'elbow'] = elbow+weight*(mid-elbow)

    def poses(self, samples, *, lock_grip=False, sleeves=False):
        """Unwrap twist in playback order, with no history shared between bakes."""
        previous = {}
        for sample in samples:
            yield self.pose(sample, lock_grip=lock_grip, sleeves=sleeves, _previous=previous)

    def pose(self, source, *, lock_grip=False, sleeves=False, _previous=None):
        """World-space joint origins and rotations relative to the GNM A-pose."""
        j = source.all_joints() if hasattr(source, 'all_joints') else source
        r, pos = {}, {}
        rest = self.rest
        r['hips'] = j['hips'][:3, :3]
        pos['hips'] = j['hips'][:3, 3] + r['hips'] @ (rest['hips']-(rest['left_leg']+rest['right_leg'])/2)
        for name, bone in [('spine_1', 'lumbar'), ('spine_2', 'thoracic'), ('spine_3', 'thoracic'),
                           ('neck', 'cervical'), ('head', 'head')]:
            r[name] = j[bone][:3, :3]
        for side, s, sign in SIDES:
            p = side+'_'
            r[p+'shoulder'] = r['spine_3']
            for a, b, c, start, mid, end in (
                    ('arm', 'elbow', 'hand', 'upper', 'forearm', 'hand'),
                    ('leg', 'knee', 'foot', 'thigh', 'shin', 'ankle')):
                for name, bone in [(a, start), (b, mid), (c, end)]:
                    pos[p+name] = j[bone+s][:3, 3]
                if a == 'arm' and (self.reach != 1. or self.chest != 1.):
                    base, elbow, wrist = (pos[p+k] for k in (a, b, c))
                    base = base + r['spine_3'][:, 0]*sign*.16*(self.chest-1)
                    upper, lower = (norm(rest[p+end_]-rest[p+start_]) for start_, end_ in ((a, b), (b, c)))
                    pole = elbow-base
                    if norm(np.cross(wrist-base, pole)) < 1e-6:
                        pole = r['spine_3']@(sign*.4, -.8, -.5)
                    elbow, tip = two_bone(base, wrist, upper, lower, pole, soft_k=.0001)
                    if norm(tip-wrist) > .0001:
                        if lock_grip:
                            raise ValueError('Load outside this build’s reach')
                        wrist = tip
                    pos[p+a], pos[p+b], pos[p+c] = base, elbow, wrist
                if a == 'arm' and sleeves:
                    self._sleeve(pos, r, p, sign)
                for name, child, bone in [(a, b, start), (b, c, mid)]:
                    # Use the solver's hinge axis to retain upper-arm and thigh roll.
                    bind = _frame(rest[p+child]-rest[p+name], (1., 0., 0.))
                    target = _frame(pos[p+child]-pos[p+name], j[bone+s][:3, 0])
                    r[p+name] = target@bind.T
            r[p+'foot'] = j['ankle'+s][:3, :3]@self.soles[s]
            r[p+'toe_base'] = j['toe'+s][:3, :3]@self.soles[s]
            pivot = self.soles[s].T @ (0, -ANKLE, BALL)
            pos[p+'toe_base'] = pos[p+'foot']+r[p+'foot']@pivot+r[p+'toe_base']@(
                rest[p+'toe_base']-rest[p+'foot']-pivot)
            hand = j['hand'+s]
            r[p+'hand'] = hand[:3, :3]@self.palms[s].T
            finger = 'hand'+s+'_'
            digits = j if finger+'index1' in j else hand_joints(hand, s, sign, HAND_POSES['rest'])
            for digit in DIGITS:
                stem = p+'hand_'+('pinky' if digit == 'little' else digit)+'_'
                parent = p+'hand'
                for k in (1, 2, 3):
                    name = stem+str(k)
                    axis = _unit(rest[stem+str(k+1)]-rest[name])
                    direction = digits[finger+digit+str(k)][:3, 2]
                    r[name] = _swing(r[parent]@axis, direction)@r[parent]
                    parent = name

        for i, name in enumerate(self.names[1:64], 1):
            parent = self.names[self.parents[i]]
            if name not in r:
                r[name] = r[parent]
            if name not in pos:
                pos[name] = pos[parent]+r[parent]@(rest[name]-rest[parent])
        rotations = np.array([r[n] for n in self.names[:64]])
        locations = np.array([pos[n] for n in self.names[:64]])
        turns = rotations[self.control]
        angles = {}
        for i, base, driver, fraction in self.twists:
            if base not in angles:
                proximal = driver == base
                parent = self.parents[base] if proximal else base
                k, kk, angle = _twist(self.axes[base], rotations[parent].T@rotations[driver])
                # Unwrap before distributing the turn. Fractional turns of
                # +179 and -181 degrees differ even though the wrists agree.
                if _previous is not None and self.names[base].endswith(('_arm', '_elbow')):
                    last = _previous.get(base, angle)
                    angle = last+remainder(angle-last, tau)
                    _previous[base] = angle
                angles[base] = k, kk, angle
            k, kk, angle = angles[base]
            a = angle*(fraction-1 if driver == base else fraction)
            turns[i] = rotations[base]@(np.eye(3)+sin(a)*k+(1-cos(a))*kk)
        return {n: matrix(locations[c], turn) for n, c, turn in zip(self.names, self.control, turns)}


def motion_frames(clip):
    """Read a sampleBodyMotion export before touching the Blender scene."""
    if not isinstance(clip, dict) or clip.get('format') != 'nengine-motion-1':
        raise ValueError('Expected an NEngine body motion clip')
    fps, frames = clip.get('fps'), clip.get('frames')
    if type(fps) not in (float, int) or not 0 < fps <= 1000 or not isinstance(frames, list) or not frames:
        raise ValueError('Expected a positive frame rate and nonempty motion frames')
    result = []
    keys = REQUIRED
    if isinstance(frames[0], dict) and any(n in frames[0] for n in FINGERS):
        keys += FINGERS
    for index, frame in enumerate(frames):
        if not isinstance(frame, dict) or frame.keys() != set(keys):
            raise ValueError(f'Incomplete joint set at frame {index}')
        a = np.asarray([frame[n] for n in keys])
        if a.shape != (len(keys), 16) or a.dtype.kind not in 'fiu' or not np.isfinite(a).all():
            raise ValueError(f'Invalid joint matrix at frame {index}')
        a = a.reshape(-1, 4, 4).astype(float)
        r = a[:, :3, :3]
        if (not np.allclose(a[:, 3], [0, 0, 0, 1], atol=1e-7)
                or not np.allclose(r.transpose(0, 2, 1)@r, np.eye(3), atol=1e-5)
                or np.min(np.linalg.det(r)) < 0):
            raise ValueError(f'Non-rigid joint matrix at frame {index}')
        result.append(dict(zip(keys, a)))
    return fps, result
