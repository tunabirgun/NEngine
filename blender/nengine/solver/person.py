# SPDX-License-Identifier: MIT
"""A GNM person shaped from body measurements and posed from NEngine joint frames.

Lengths are for the 1.72 m reference body, Y up and Z forward, like `solver.gnm`.
`scene.looks.Head` and `scene.dresser.dress` replace the scanned head and ears with a
plain smooth egg head by default (no eyes, nose, mouth, or ears).
"""
from functools import lru_cache
from math import atan2, cos, remainder, sin, tau
from pathlib import Path

import numpy as np
from numpy.linalg import norm

from .gait import ANKLE, BALL, HEEL, TOE, ease
from .gnm import FINGERS, SIDES, _frame, _swing, _twist, _unit
from .hands import DIGITS, HAND_POSES, hand_joints
from .rig import matrix, ry, two_bone

# Mean widths (x) and depths (z) of the template in metres are measured at these heights of the 1.71 m scan.
MEASURES = ('shoulders', 'chest', 'bust', 'waist', 'belly', 'waist_depth', 'hips', 'seat', 'thigh', 'neck', 'arm', 'calf')
_BODY, _FACE = 60, 70


@lru_cache(maxsize=1)
def _data(path):
    with np.load(path, allow_pickle=False) as m:
        ids = m['identity_names'].tolist()
        groups = dict(zip(m['vertex_group_names'].tolist(), m['vertex_groups']))
        pick = [i for i, n in enumerate(ids) if n.startswith('skel_')
                or n.startswith('body_') and int(n[5:]) < _BODY or n.startswith('face_') and int(n[5:]) < _FACE]
        rig = 'deformation_rig/'
        d = dict(names=m[rig+'joint_names'].tolist(), control=m[rig+'control_joint_indices'],
                 drivers=m[rig+'twist_driver_indices'], fractions=m[rig+'twist_fractions'], parents=m['joint_parent_indices'],
                 weights=m[rig+'skinning_weights'], faces=m['quads'].astype(int), uvs=m['quad_uvs'],
                 vertices=m['template_vertex_positions'].astype(float), joints=m['template_joint_positions'].astype(float),
                 ids=[ids[i] for i in pick], vb=m['vertex_identity_basis'][pick], jb=m['joint_identity_basis'][pick],
                 groups=groups, expressions=m['expression_names'].tolist())
        e = m['expression_basis']
        d['mouth'] = e[[i for i, n in enumerate(d['expressions']) if n.startswith('lower_face')][:40]]
        d['lids'] = e[[i for i, n in enumerate(d['expressions']) if n.startswith(('left_eye_region_00', 'right_eye_region_00'))]]
    return d


def _measure(v, t):
    """Twelve body measures of vertices v, picked on the template t so that they are linear in the shape."""
    x, y, z = t.T
    torso = abs(x) < .235

    def span(h, axis, use=torso, half=.013):
        k = np.flatnonzero(use & (abs(y-h) < half))
        order = np.argsort(t[k, axis])
        n = max(3, len(k)//24)
        return v[k[order[-n:]], axis].mean(0)-v[k[order[:n]], axis].mean(0)

    breast = (abs(abs(x)-.082) < .025) & (abs(y-1.235) < .03) & (z > 0)
    front = (abs(x) < .012) & (abs(y-1.235) < .03) & (z > 0)
    leg = (x > .01) & (x < .26)
    arm = (x > .235) & (x < .30) & (y > 1.2)
    return np.array([span(1.335, 0, abs(x) < .21), span(1.21, 0, abs(x) < .20), v[breast, 2].mean()-v[front, 2].mean(), span(1.06, 0),
                     span(1.0, 2), span(1.06, 2), span(.86, 0), span(.86, 2), span(.70, 0, leg), span(1.44, 0, abs(x) < .1),
                     v[arm, 1].max()-v[arm, 1].min(), span(.34, 0, leg)])


@lru_cache(maxsize=1)
def _shape_space(path):
    d = _data(path)
    body = [i for i, n in enumerate(d['ids']) if n.startswith('body_')]
    base = _measure(d['vertices'], d['vertices'])
    grad = np.array([_measure(d['vertices']+d['vb'][i], d['vertices'])-base for i in body]).T
    return body, base, grad


class Person:
    """Shape: `measures` in metres added to the mean body, `head` size relative to the body."""

    def __init__(self, path, reference, *, measures=None, seed=0, spread=.5, face=0, face_gain=0., brow=0., head=1., keep_mouth=False):
        path = str(Path(path).resolve())
        d = _data(path)
        body, base, grad = _shape_space(path)
        self.names, self.control = d['names'], d['control']
        self.parents = np.r_[d['parents'], self.control[64:]]
        self.twists = [(i, int(self.control[i]), int(k), float(d['fractions'][i])) for i, k in enumerate(d['drivers']) if k >= 0]
        ids, z = d['ids'], np.zeros(len(d['ids']))
        rng = np.random.default_rng(1000+seed)
        z[body] = spread*rng.standard_normal(len(body))*np.linspace(1, .4, len(body))
        want = np.array([(measures or {}).get(k, 0.) for k in MEASURES])
        # Smallest change of shape that gives the wanted measures.
        gap = want-grad@z[body]
        z[body] += grad.T@np.linalg.solve(grad@grad.T+1e-7*np.eye(len(want)), gap)
        z[body] = np.clip(z[body], -4.5, 4.5)
        rng = np.random.default_rng(5000+face)
        faces = [i for i, n in enumerate(ids) if n.startswith('face_')]
        z[faces] = np.clip(face_gain*rng.standard_normal(len(faces)), -2., 2.)
        parents, joints = d['parents'], d['joints']+np.tensordot(z, d['jb'], 1)
        for side, s, _ in SIDES:
            for child, a, b in (('elbow', 'upper', 'forearm'), ('hand', 'forearm', 'hand'), ('knee', 'thigh', 'shin'), ('foot', 'shin', 'ankle')):
                i = self.names.index(f'{side}_{child}')
                goal = norm(reference[b+s][:3, 3]-reference[a+s][:3, 3])
                z[ids.index(f'skel_{side}_{child}')] = (goal-norm(joints[i]-joints[parents[i]]))/norm(d['joints'][i]-d['joints'][parents[i]])
        self.z = z
        joints = d['joints']+np.tensordot(z, d['jb'], 1)
        verts = d['vertices']+np.tensordot(z, d['vb'], 1)
        g = d['groups']
        drop = (g['tongue'] > .5) | (g['gums'] > .5)
        if not keep_mouth:
            drop |= (g['teeth'] > .5) | (g['mouth_sock'] > .5)
        use = ~drop[d['faces']].any(1)
        kept, index = np.unique(d['faces'][use], return_inverse=True)
        self.kept, self.faces, self.uvs = kept, index.reshape(-1, 4), d['uvs'][use]
        self.weights = d['weights'][:, kept].copy()
        self.vertices = verts[kept]
        self.template = d['vertices'][kept]
        self.groups = {k: v[kept] > .5 for k, v in g.items()}
        self.brow = {k: v[kept] for k, v in g.items() if 'brow' in k or k in ('upper_lip', 'lower_lip', 'nose_region', 'left_cheek_region', 'right_cheek_region')}
        self.rest = dict(zip(self.names[:64], joints))
        self._head_size(head)
        self.basis = d
        joints = np.array([self.rest[n] for n in self.names[:64]])
        self.origins = joints[self.control]
        self.palms, self.soles, self.axes = {}, {}, {}
        for side, s, sign in SIDES:
            p, j = side+'_', self.rest
            self.palms[s] = _frame(j[p+'hand_middle_1']-j[p+'hand'], -sign*(j[p+'hand_index_1']-j[p+'hand_pinky_1']))
            for a, b in (('arm', 'elbow'), ('elbow', 'hand'), ('leg', 'knee'), ('knee', 'foot')):
                self.axes[self.names.index(p+a)] = _unit(j[p+b]-j[p+a])
            foot, toe = j[p+'foot'], j[p+'toe_base']-j[p+'foot']
            flat = ry(-atan2(toe[0], toe[2]))
            v = self.vertices
            idx = (sign*v[:, 0] > 0) & (v[:, 1] < foot[1]+.045)
            local = (v[idx]-foot)@flat.T
            _, y, zz = local.T
            w = np.clip((.04-y)/.07, 0, 1)
            zz += w*(np.interp(zz, [zz.min(), 0, (flat@toe)[2], zz.max()], [-HEEL, 0, BALL, BALL+TOE])-zz)
            y += w*(-ANKLE-y.min())
            v[idx] = local@flat+foot
            self.soles[s] = flat
        self._soften()
        self.clavicle = {s: None for _, s, _ in SIDES}
        self.normals = self.vertex_normals(self.vertices)

    def _head_size(self, head):
        """Scale the head about the top of the neck. Children and small people have larger heads for their height."""
        if head == 1.:
            return
        at = .5*(self.rest['neck']+self.rest['head'])
        t = np.clip((self.vertices[:, 1]-at[1]+.05)/.12, 0., 1.)*(abs(self.vertices[:, 0]) < .12)
        self.vertices += (head-1)*(t*t*(3-2*t))[:, None]*(self.vertices-at)
        for k in ('head', 'left_eye', 'right_eye'):
            self.rest[k] = at+head*(self.rest[k]-at)

    def vertex_normals(self, v):
        a, b, c, d = (v[self.faces[:, i]] for i in range(4))
        n = np.cross(c-a, d-b)
        out = np.column_stack([sum(np.bincount(self.faces[:, i], n[:, k], len(v)) for i in range(4)) for k in range(3)])
        return out/np.maximum(norm(out, axis=1), 1e-12)[:, None]

    def _soften(self):
        """Spread skin weights at the armpits, elbows, groin and knees so that bends stay full."""
        v = self.vertices
        _, y, z = (v-self.rest['left_arm']).T
        x = abs(v[:, 0])-self.rest['left_arm'][0]
        self._smooth(np.clip(1.6-1.6*(((x-.02)/.09)**2+((y+.11)/.12)**2+(z/.10)**2), 0., 1.), 110)
        for side, _, _ in SIDES:
            self._smooth(np.clip((.115-norm(v-self.rest[side+'_elbow'], axis=1))/.06, 0., 1.), 60)
            self._smooth(np.clip((.13-norm(v-self.rest[side+'_knee'], axis=1))/.07, 0., 1.), 40)
        hip = .5*(self.rest['left_leg']+self.rest['right_leg'])
        self._smooth(np.clip((.17-abs(v[:, 1]-hip[1]+.01))/.08, 0., 1.)*(abs(v[:, 0]) < .24), 45)

    def _smooth(self, ease_, passes):
        use = np.flatnonzero(ease_)
        near = self.faces[(ease_[self.faces] > 0).any(axis=1)]
        around, index = np.unique(near, return_inverse=True)
        index = index.reshape(near.shape)
        a, b = index.ravel(), np.roll(index, -1, axis=1).ravel()
        n = len(around)
        count = (np.bincount(a, minlength=n)+np.bincount(b, minlength=n)).clip(1)
        k = .5*ease_[around]
        bones = np.flatnonzero(self.weights[:, around].any(axis=1))
        w = self.weights[np.ix_(bones, around)].astype(float)
        for _ in range(passes):
            for i in range(len(bones)):
                w[i] += k*((np.bincount(a, w[i, b], n)+np.bincount(b, w[i, a], n))/count-w[i])
        self.weights[np.ix_(bones, around)] = w/np.maximum(w.sum(0), 1e-9)*self.weights[np.ix_(bones, around)].sum(0).clip(1e-9)

    # ---- pose -------------------------------------------------------------------------------------------------
    def anchor(self, joints):
        """Remember how the source figure carries its shoulders when it stands, so that only their movement is copied."""
        t = joints['thoracic']
        for _, s, _ in SIDES:
            self.clavicle[s] = t[:3, :3].T@(joints['upper'+s][:3, 3]-t[:3, 3])

    def pose(self, j, *, previous=None, arm_room=.0):
        """Joint origins and rotations relative to the rest shape, name -> 4x4."""
        r, pos, rest = {}, {}, self.rest
        r['hips'] = j['hips'][:3, :3]
        pos['hips'] = j['hips'][:3, 3]+r['hips']@(rest['hips']-(rest['left_leg']+rest['right_leg'])/2)
        for name, bone in (('spine_1', 'lumbar'), ('spine_2', 'thoracic'), ('spine_3', 'thoracic'), ('neck', 'cervical'), ('head', 'head')):
            r[name] = j[bone][:3, :3]
        # Share the bend of the chest over two joints.
        r['spine_2'] = _half(r['spine_1'], r['spine_3'])
        for a, b in (('hips', 'spine_1'), ('spine_1', 'spine_2'), ('spine_2', 'spine_3'), ('spine_3', 'neck'), ('neck', 'head')):
            pos[b] = pos[a]+r[a]@(rest[b]-rest[a])
        chest = j['thoracic']
        for side, s, sign in SIDES:
            p = side+'_'
            r[p+'shoulder'] = r['spine_3']
            pos[p+'shoulder'] = pos['spine_3']+r['spine_3']@(rest[p+'shoulder']-rest['spine_3'])
            moved = np.zeros(3)
            if self.clavicle[s] is not None:
                moved = chest[:3, :3].T@(j['upper'+s][:3, 3]-chest[:3, 3])-self.clavicle[s]
                moved *= min(1., .05/max(norm(moved), 1e-9))
            # The scan stands with raised arms. Shoulders sink as the arm comes down.
            hang = np.clip(-(_unit(j['hand'+s][:3, 3]-j['upper'+s][:3, 3])@r['spine_3'][:, 1])-.35, 0., .65)/.65
            down = hang*hang*(3-2*hang)
            moved = moved+down*np.array((-sign*.006, -.020, .004))
            base = pos['spine_3']+r['spine_3']@(rest[p+'arm']-rest['spine_3']+moved)
            if norm(moved) > 1e-4:
                r[p+'shoulder'] = _swing(_unit(r['spine_3']@(rest[p+'arm']-rest[p+'shoulder'])), _unit(base-pos[p+'shoulder']))@r['spine_3']
            for (a, b, c), (start, mid, end) in ((('arm', 'elbow', 'hand'), ('upper', 'forearm', 'hand')), (('leg', 'knee', 'foot'), ('thigh', 'shin', 'ankle'))):
                if a == 'leg':
                    base = pos['hips']+r['hips']@(rest[p+'leg']-rest['hips'])
                tip = j[end+s][:3, 3]
                upper, lower = norm(rest[p+b]-rest[p+a]), norm(rest[p+c]-rest[p+b])
                pole = j[mid+s][:3, 3]-j[start+s][:3, 3]
                line = j[end+s][:3, 3]-j[start+s][:3, 3]
                if norm(np.cross(_unit(line), pole)) < .004:
                    pole = pole+.01*(-j[mid+s][:3, 2] if a == 'arm' else j[mid+s][:3, 2])
                if a == 'arm':
                    # A hanging hand follows its own shoulder. A raised one keeps its target.
                    tip = tip+down*(base-j['upper'+s][:3, 3])
                    reach = tip-base
                    base = base+reach*max(0., 1-(upper+lower-.004)/max(norm(reach), 1e-6))*.6
                    if arm_room:
                        pole = pole+sign*r['spine_3'][:, 0]*arm_room
                elbow, end_ = two_bone(base, tip, upper, lower, pole, soft_k=.0002)
                pos[p+a], pos[p+b], pos[p+c] = base, elbow, end_ if a == 'arm' else tip
                for name, child, bone in ((a, b, start), (b, c, mid)):
                    bind = _frame(rest[p+child]-rest[p+name], (1., 0., 0.))
                    # The hinge is perpendicular to the plane of the bend. A straight limb keeps the source hinge.
                    r[p+name] = _frame(pos[p+child]-pos[p+name], j[bone+s][:3, 0])@bind.T
            r[p+'foot'], r[p+'toe_base'] = j['ankle'+s][:3, :3]@self.soles[s], j['toe'+s][:3, :3]@self.soles[s]
            pivot = self.soles[s].T@(0, -ANKLE, BALL)
            pos[p+'toe_base'] = pos[p+'foot']+r[p+'foot']@pivot+r[p+'toe_base']@(rest[p+'toe_base']-rest[p+'foot']-pivot)
            hand = j['hand'+s].copy()
            hand[:3, 3] = pos[p+'hand']
            r[p+'hand'] = hand[:3, :3]@self.palms[s].T
            finger = f'hand{s}_'
            digits = j if finger+'index1' in j else hand_joints(hand, s, sign, HAND_POSES['rest'])
            for digit in DIGITS:
                stem, parent = p+'hand_'+('pinky' if digit == 'little' else digit)+'_', p+'hand'
                for k in (1, 2, 3):
                    name = stem+str(k)
                    r[name] = _swing(r[parent]@_unit(rest[stem+str(k+1)]-rest[name]), digits[f'{finger}{digit}{k}'][:3, 2])@r[parent]
                    parent = name
        for i, name in enumerate(self.names[1:64], 1):
            parent = self.names[self.parents[i]]
            r.setdefault(name, r[parent])
            if name not in pos:
                pos[name] = pos[parent]+r[parent]@(rest[name]-rest[parent])
        rot = np.array([r[n] for n in self.names[:64]])
        loc = np.array([pos[n] for n in self.names[:64]])
        turns, angles = rot[self.control], {}
        for i, base, driver, fraction in self.twists:
            if base not in angles:
                near = driver == base
                parent = self.parents[base] if near else base
                k, kk, angle = _twist(self.axes[base], rot[parent].T@rot[driver])
                if previous is not None and self.names[base].endswith(('_arm', '_elbow')):
                    last = previous.get(base, angle)
                    previous[base] = angle = last+remainder(angle-last, tau)
                angles[base] = k, kk, angle
            k, kk, angle = angles[base]
            a = angle*(fraction-1 if driver == base else fraction)
            turns[i] = rot[base]@(np.eye(3)+sin(a)*k+(1-cos(a))*kk)
        return np.array([matrix(loc[c], turn) for c, turn in zip(self.control, turns)])

    def bones(self, frames):
        """Turn pose frames into 4x4 maps from rest points to world points, one for each of the 88 bones."""
        out = np.array(frames)
        out[:, :3, 3] -= np.einsum('nij,nj->ni', out[:, :3, :3], self.origins)
        return out


def _half(a, b):
    """Rotation halfway between two."""
    from mathutils import Matrix
    return np.array(Matrix(a.tolist()).to_quaternion().slerp(Matrix(b.tolist()).to_quaternion(), .5).to_matrix())


def skin(points, weights, maps):
    """Linear blend: points (n,3), weights (bones,n), maps (bones,4,4)."""
    m = np.tensordot(weights.T, maps, 1)
    return np.einsum('nij,nj->ni', m[:, :3, :3], points)+m[:, :3, 3], m
