# SPDX-License-Identifier: GPL-3.0-or-later
"""Standing on the spot and alive: breath, weight shifts and gaze of the engine's idle profiles, on feet that stay put."""
from math import atan2, sin, pi

from mathutils import Matrix
import numpy as np

from ..engine.characters.idle_engine import IDLE_PRESETS, evalIdleProfile
from ..engine.characters.standing import supportSide
from ..engine.js import Obj
from ..solver.gait import SCALE, SHIN, THIGH, clamp, ease
from ..solver.rig import Pose, limb, matrix, rotation, ry, two_bone

WAYS = {'Relaxed': 'standing_relaxed_shift', 'Waiting': 'standing_waiting', 'Thinking': 'standing_contemplative',
        'Explaining': 'standing_lecturer', 'Watching': 'standing_observant'}
HIP = 0.092*SCALE
REACH = (THIGH+SHIN)*0.9985  # a standing knee is never quite straight
LIFT, AIR, SHIFT = 0.022, 0.38, 0.32  # m and s of a small step that puts a foot right


def holder(name):
    """The joint that carries `name`, for everything above the legs."""
    if '_' in name:
        return name.split('_')[0] if name[-1] == '1' else name[:-1]+str(int(name[-1])-1)
    chain = dict(hips='root', lumbar='hips', thoracic='lumbar', cervical='thoracic', head='cervical', upper='thoracic',
                 shoulder='upper', forearm='upper', elbow='forearm', wrist='forearm', hand='wrist')
    up = chain.get(name) or chain.get(name[:-1])
    return up+name[-1] if up in ('upper', 'forearm', 'wrist') else up


class Idle:
    """A plan like `Walk`, from the standing pose `first` to the standing pose `last`: joints in the frame of the place."""
    fps = 60
    carry_box = False

    def __init__(self, first, last, options, until=0):
        self.first, self.last, self.o = first, last, options
        self.legs = [n for n in first if n[:-1] in ('thigh', 'shin', 'hip', 'knee', 'ankle', 'toe')]
        self.upper = [n for n in first if n != 'root' and n not in self.legs]
        far = {s: np.linalg.norm(first['ankle'+s][:3, 3]-last['ankle'+s][:3, 3]) for s in 'RL'}
        steps = [s for s in sorted('RL', key=far.get, reverse=True) if far[s] > 0.012]
        turned = max(np.abs(first[n][:3, :3]-last[n][:3, :3]).max() for n in self.upper)
        need = SHIFT+len(steps)*(AIR+SHIFT) if steps else 0.9 if turned > 0.02 else 0
        self.end = round(max(options.time, need, until)*self.fps)
        self.change = self.end/self.fps-need, need
        self.steps = {s: self.change[0]+SHIFT+k*(AIR+SHIFT) for k, s in enumerate(steps)}
        self.breaks = {round(x*self.fps) for t in self.steps.values() for x in (t, t+AIR)}
        self.gap = int(clamp(self.end//25, 6, 30))
        self.same = not need and all(np.abs(first[n]-last[n]).max() < 1e-7 for n in first)

    def _between(self, t):
        """The joints without any life in them."""
        start, need = self.change
        if self.same or t <= start:
            return {n: m.copy() for n, m in self.first.items()}
        if t >= start+need:
            return {n: m.copy() for n, m in self.last.items()}
        u, out = ease((t-start)/need), {'root': self.first['root'].copy()}

        def mix(a, b, amount):
            return np.array(Matrix(a).lerp(Matrix(b), amount))

        def place(name):
            if name not in out:
                up = holder(name)
                a, b = (np.linalg.inv(j[up]) @ j[name] for j in (self.first, self.last))
                out[name] = place(up) @ mix(a, b, u)
            return out[name]

        for name in self.upper:
            place(name)
        for s in 'RL':
            begin = self.steps.get(s)
            k = u if begin is None else ease((t-begin)/AIR)
            for name in ('ankle'+s, 'toe'+s):
                out[name] = mix(self.first[name], self.last[name], k)
                if begin is not None:
                    out[name][1, 3] += LIFT*sin(pi*clamp((t-begin)/AIR))**2
        return out

    def pose(self, frame):
        t, o = clamp(frame, 0, self.end)/self.fps, self.o
        look, shift, breath = o.look/100, o.shift/100, o.breath/100
        way, total = WAYS[o.way], self.end/self.fps
        j = self._between(t)
        live = ease(t/min(1.2, total/2)) * ease((total-t)/min(1.2, total/2))
        p = evalIdleProfile(way, t, Obj(seed=o.variation+1))
        lean = IDLE_PRESETS[way].torsoPitch+p.persona.pitchBias
        pitch = live*(lean+(p.torso.pitch-lean)*breath)
        yaw, roll = live*p.torso.yaw*look, live*p.torso.roll*shift
        nod, gaze, tilt = (live*getattr(p.head, k)*look for k in ('pitch', 'yaw', 'roll'))
        load = live*shift*supportSide(t, 6/p.persona.weightShiftAmp, None, o.variation+1)
        for s, begin in self.steps.items():  # the other leg takes the weight before this foot leaves the ground
            k = ease((t-begin+SHIFT)/SHIFT)*(1-ease((t-begin-AIR)/SHIFT))
            load += ((1 if s == 'R' else -1)-load)*k

        old = {n: j[n].copy() for n in ('hips', 'lumbar', 'thoracic', 'cervical', 'head')}
        tip = 0.041*load
        j['hips'][:3, 3] += SCALE*np.array((0.043*load+0.31*live*shift*p.weightShift, -0.004*load*load-0.003*live*shift, 0.006*live*p.slow))
        j['hips'][:3, :3] = rotation(0, 0, tip) @ j['hips'][:3, :3]
        for name, turn in (('lumbar', (0.42*pitch, 0.14*yaw, 0.35*(roll-0.8*tip))), ('thoracic', (0.58*pitch, 0.86*yaw, 0.65*(roll-0.8*tip))),
                           ('cervical', (0.35*nod-0.32*pitch, 0.35*gaze, 0.35*(tilt-0.2*tip))), ('head', (0.65*nod, 0.65*gaze, 0.65*(tilt-0.2*tip)))):
            up = holder(name)
            m = j[up] @ np.linalg.inv(old[up]) @ old[name]
            m[:3, :3] = rotation(*turn) @ m[:3, :3]
            j[name] = m
        for s in 'RL':  # arms hang from the shoulder and turn with the chest, but do not tip with it
            joint = j['upper'+s][:3, 3].copy()
            to = (j['thoracic'] @ np.linalg.inv(old['thoracic']) @ (*joint, 1))[:3]
            to[1] += live*breath*p.shoulderBreath
            move = matrix(to, ry(yaw)) @ matrix(-joint)
            for name in self.upper:
                if name[:-1] in ('upper', 'shoulder', 'forearm', 'elbow', 'wrist', 'hand') and name[-1] == s or name.startswith(f'hand{s}_'):
                    j[name] = move @ j[name]
        self._stand(j)
        return Pose(j, None, [], None, [])

    def _stand(self, j):
        """Legs from the pelvis to the feet. The pelvis comes down if a leg were too short."""
        def far(s, sign):
            d = j['ankle'+s][:3, 3]-(j['hips'] @ (sign*HIP, 0, 0, 1))[:3]
            return d, max(0, -d[1]-max(0, REACH**2-d[0]**2-d[2]**2)**0.5)

        j['hips'][1, 3] -= max(far('R', -1)[1], far('L', 1)[1])
        for s, sign in (('R', -1), ('L', 1)):
            base, foot = (j['hips'] @ (sign*HIP, 0, 0, 1))[:3], j['ankle'+s]
            out = ry(atan2(foot[0, 2], foot[2, 2])) @ (sign*0.08, 0, 1)
            knee, ankle = two_bone(base, foot[:3, 3], THIGH, SHIN, out, soft_k=1e-5)
            limb(j, s, ('thigh', 'shin', 'hip', 'knee'), base, knee, ankle)
