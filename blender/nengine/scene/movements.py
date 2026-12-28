# SPDX-License-Identifier: GPL-3.0-or-later
"""Movements of the engine's own figure. Background Blenders plan and play them (`prepare`, `play`, `fit`); the visible
one only makes the person and writes finished keys (`Movement`)."""
import json
from math import radians
from types import SimpleNamespace
from uuid import uuid4

import bpy
from bpy_extras.anim_utils import action_ensure_channelbag_for_slot
from mathutils import Matrix
import numpy as np

from .. import own
from ..engine.characters import index as M
from ..engine.core import three as T
from ..engine.core.atelier import createAtelier
from ..engine.js import Obj
from ..engine.library.hospitality import createTumbler
from ..engine.library.seating.chairs import createKlismos
from ..job import Job, Refused, processes, running
from ..keep import Keeper, load
from . import figure as F
from .rig import C, CONVERT, join_keys, sample_keys, write_keys
from .translated import Act, joints, objects, size, whole

LOOK = dict(height=1.72, coat='shirt', hands='articulated', upperBody='articulated', armPosture='relaxed',
            hair=dict(model='crop', color='#3A2D25', seed=3))
DRAPES = 48  # clothes a second that are enough; between them the shapes change evenly, the bones do not
GROUND = dict(x=0, y=0, z=0, yaw=0)


def _engine(value):
    return Obj(**{k: _engine(v) for k, v in value.items()}) if isinstance(value, dict) else value


def _rest(figure, **more):
    return figure.restPose(_engine(GROUND), _engine({'posture': 'standing', **more}))


def turn(figure, thing):
    plan = M.planTurnInPlace(figure, _rest(figure), radians(109))
    return lambda t: figure.applyPose(plan.pose(t)), plan.duration


def drink(figure, thing):
    base, end = _rest(figure), 5.4
    how = dict(preset='tumbler', vessel=thing, surfaceY=base.hips.dy+0.06*figure.dims.scale, hold='wrap_body',
               sloshTaps=1)  # the waves in the glass are not shown, and they cost more than the arm
    return lambda t: M.applyDrinkSequence(figure, base, Obj(u=min(1, t/end), **how)), end


def sit_down(figure, thing):
    visit = M.planSeatVisit(figure, thing, _engine({'from': [0, 2], 'way': 'feet_down', 'stay': 1.5, 'changes': False}))
    lower = next(p for p in visit.phases if p.name == 'lower')
    start = lower.start-1.25
    return lambda t: figure.applyPose(visit.pose(start+t)), lower.end+1-start


MOVEMENTS = {'turn': ('Turn on the Spot', turn, None),
             'drink': ('Drink', drink, createTumbler),
             'sit_down': ('Sit Down', sit_down, createKlismos)}


def _stage(look, movement=None):
    """Figure and thing of a movement in an engine scene of their own."""
    K, root = createAtelier(), T.Group()
    figure = M.createFigure(K, root, _engine({'name': 'person', **look}))
    make = movement and MOVEMENTS[movement][2]
    return figure, make and make(K, root)


def _pieces(thing):
    """The meshes of a thing in the order in which `objects` makes them."""
    found = []
    if thing:
        thing.traverseVisible(lambda o, *_: found.append(o) if getattr(o, 'isMesh', False) and o.geometry.attributes.position else None)
    return found


# In the background

def _person(folder):
    with np.load(folder/'person.npz') as data:
        it = SimpleNamespace(**data)
    it.table = {str(n): (str(p) or None, Matrix(m.tolist())) for n, p, m in zip(it.bones, it.parents, it.matrices)}
    it.bind = {str(n): m for n, m in zip(it.bones, it.rest)}
    if (folder/'weights.npz').exists():
        with np.load(folder/'weights.npz') as data:
            it.names, it.weights = data['names'], data['weights']
    it.names = [str(n) for n in it.names]
    return it


def _same(figure, it):
    meshes, _, points = F.standing(figure)
    if points.shape != it.points.shape or np.abs(points*size(figure)-it.points*it.size).max() > F.NEAR/10:
        raise Refused('This person was made by another version of NEngine or was edited. Add a new person for this movement.')
    return meshes


def prepare(inputs, part, parts, folder, say):
    """Plan the movement and, for a new person, fit the weights. With two processes both at once."""
    if inputs['new'] and part == parts-1:
        weigh(inputs, folder, say)
    if part == 0:
        plan(inputs, folder, say)


def weigh(inputs, folder, say):
    """The weights of a new person, from a mix of poses: standing, half and fully seated, turning, drinking."""
    figure, glass = _stage(inputs['look'], 'drink')
    it = _person(folder)
    meshes = _same(figure, it)
    shows = [lambda h=h: figure.applyPose(figure.restPose(_engine(GROUND), Obj(posture='seated', seatHeight=h*size(figure)))) for h in (0.42, 0.46, 0.52, 0.6, 0.7)]
    for movement, count in ((drink, 14), (turn, 14)):
        show, end = movement(figure, glass)
        shows += [lambda show=show, t=t: show(t) for t in np.linspace(0, end, count).tolist()]
    poses, want = [], []
    for k, show in enumerate(shows):
        show()
        poses.append(joints(figure))
        want.append(F.shape(figure, meshes))
        say('Fitting the clothes to the bones', k+1, len(shows))
    listed = [(mesh.name, int(mesh.geometry.attributes.position.count), bone) for mesh, bone in meshes]
    names, w = F.fit_weights(it.points, it.bind, listed, poses, np.array(want))
    np.savez(folder/'weights.npz', names=np.array(names), weights=w)


def plan(inputs, folder, say):
    """Everything the engine has to decide. The processes that play the frames go on from the file."""
    keeper = Keeper()
    say('Planning')
    figure, thing = _stage(inputs['look'], inputs['movement'])
    meshes, pieces = _same(figure, _person(folder)), _pieces(thing)
    apply, tried = figure.applyPose, [0]

    def watched(*pose):
        tried[0] += 1
        say('Planning', tried[0])
        return apply(*pose)

    figure.applyPose = watched
    show, end = MOVEMENTS[inputs['movement']][1](figure, thing)
    figure.applyPose = apply
    keeper.save(folder/'plan.keep', (figure, meshes, thing, pieces, show, end))


def play(inputs, part, parts, folder, say):
    """A share of the frames of a movement: first the bones and the thing, then the body and its clothes."""
    it = _person(folder)
    figure, meshes, thing, pieces, show, end = load(folder/'plan.keep')
    act = Act(figure, show, 0, end, inputs['fps'])
    step = 1 if inputs['fps'] >= DRAPES else 0.5
    edges = np.round(np.linspace(0, act.end/step, parts+1))*step
    first, last = edges[part], edges[part+1]
    pose, places = whole(act, it.bind, {n: p for n, (p, _) in it.table.items()}, map(str, it.engine)), {}

    def watched(frame):
        say('Placing the bones', max(0, int(2*(frame-first))), int(2*(last-first)))
        now = pose(frame)
        if thing and 2*frame % 1 == 0:
            thing.updateWorldMatrix(True, True)
            places[frame] = [p.matrixWorld.elements[:] for p in pieces]
        return now

    bones = SimpleNamespace(end=act.end, breaks=act.breaks, pose=watched)
    times, values, jumps = M.restClothes(figure, lambda *_: sample_keys(it.table, bones, it.bind, _bounds(it), first, last))
    way = sorted(places)
    np.savez(folder/f'bones_{part}.npz', times=times, jumps=np.array(sorted(jumps)), way=np.array(way),
             places=np.array([places[k] for k in way]).reshape(len(way), len(pieces), 4, 4), **{'bone '+n: v for n, v in values.items()})
    say('Draping the clothes', 0, 1, ready=['bones'])
    back, left = np.linalg.inv([it.bind[n] for n in it.names]), {}

    def drape(samples):
        whole_ = len(left) + len(samples)
        for k in samples:
            now = act.read(k)
            left[k] = F.unbent(it.points, it.weights, np.array([now[n] for n in it.names]) @ back, F.shape(figure, meshes)).astype('f')
            say('Draping the clothes', len(left), whole_)

    drape(np.arange(first, last+step*(part == parts-1), step).tolist())
    # Between two samples the shapes change evenly. Where the clothes do not, by the look of their neighbours, comes one more.
    times = sorted(left)
    bend = [np.linalg.norm(left[a]-2*left[b]+left[c], axis=1).max()/8 for a, b, c in zip(times, times[1:], times[2:])]
    drape([(a+b)/2 for a, b, *near in zip(times, times[1:], [0, *bend], [*bend, 0]) if max(near) > F.NEAR/4])
    np.savez(folder/f'left_{part}.npz', times=sorted(left), left=np.array([left[k] for k in sorted(left)]))


def _bounds(it):
    """How far the points of each bone reach from it, along its axes."""
    out, points = {}, it.points @ C.T
    for n, w in zip(it.names, it.weights.T):
        rest = np.array(it.table[n][1])
        out[n] = tuple(np.abs((points[w > 0]-rest[:3, 3]) @ rest[:3, :3]).max(axis=0))
    return out


def _joined(folder, name, *keys):
    """The shares of all processes as one."""
    out = []
    for part in range(len(list(folder.glob(f'{name}_*.npz')))):
        with np.load(folder/f'{name}_{part}.npz') as data:
            out.append([data[key] for key in keys])
    return [np.concatenate(x) for x in zip(*out)]


def fit(inputs, part, parts, folder, say):
    """The shape keys that bring every point to where the engine has it."""
    say('Fitting the shapes of the clothes')
    times, left = _joined(folder, 'left', 'times', 'left')
    shapes, loose, shares = F.fit_shapes(left, _person(folder).known)
    np.savez(folder/'fit.npz', times=times, shapes=shapes, loose=loose, shares=shares)


# In the visible Blender

def add_person(collection, look=None):
    """The engine's figure as armature and body, standing at rest. Its weights come with the first movement."""
    look = {**LOOK, **(look or {})}
    figure, _ = _stage(look)
    rig, _ = F.person(figure, collection)
    rig['ne_look'] = json.dumps(look)
    return rig


class Movement(Job):
    """A movement on its way to a person: `poll` until it returns False, then `finish`.

    The person takes up the new Action as soon as its bones are there; the clothes follow the bones until their own
    shapes come. `close` before the end brings the Action of before back.
    """

    def __init__(self, rig, movement, most=1):
        body = F.body_of(rig)
        if not rig.get('ne_look') or not body:
            raise Refused('Choose a person of the engine first.')
        if not rig.is_editable or not rig.data.is_editable or not body.is_editable or not body.data.is_editable:
            raise Refused('This person comes from another file. Make it local first.')
        if any(isinstance(job, Movement) and job.person == rig.session_uid for job in running):
            raise Refused('This person is still learning another movement.')
        self.person, self.movement, self.action, self.before, self.shapes = rig.session_uid, movement, None, None, len(F.cloth(body))
        _part_from_copies(rig)
        render, data = bpy.context.scene.render, F.known(rig)
        new = not len(data['names'])
        inputs = dict(look=json.loads(rig['ne_look']), movement=movement, fps=render.fps/render.fps_base, new=new)
        stages = [('scene.movements:prepare', processes(min(most, 1+new))),
                  ('scene.movements:play', processes(most)), ('scene.movements:fit', 1)]
        super().__init__(stages, inputs, {'person.npz': lambda path: np.savez(path, **data)})

    def poll(self):
        going = super().poll()
        try:
            if self.state in ('running', 'done') and 'bones' in self.ready and not self.action:
                self._show()
            elif going:
                self._rig()
        except Refused as error:
            self.error = str(error)
            self.close('failed')
            return False
        return going

    def _rig(self):
        rig = next((o for o in bpy.data.objects if o.session_uid == self.person), None)
        if rig is None or F.body_of(rig) is None:
            raise Refused('The person was removed, so its movement was dropped.')
        return rig

    def _find(self, uid):
        return next((a for a in bpy.data.actions if a.session_uid == uid), None)

    def _show(self):
        rig = self._rig()
        body = F.body_of(rig)
        if len(F.cloth(body)) != self.shapes:
            raise Refused('The clothes of this person were changed meanwhile. Start the movement again.')
        if (self.folder/'weights.npz').exists() and not body.vertex_groups:
            with np.load(self.folder/'weights.npz') as data:
                F.add_weights(body, data['names'].tolist(), data['weights'])
        before = rig.animation_data_create().action
        if before:
            self.before = before.session_uid, before.use_fake_user
            before.use_fake_user = True  # nobody uses it now, and it must be there if the user saves the file
        action = _write_bones(rig, MOVEMENTS[self.movement][0], self.folder)
        action.use_fake_user, action['ne_person'] = True, rig['ne_person']
        F.quiet_cloth(rig, action)
        self.action = action.session_uid
        return action

    def finish(self, context=None):
        """Put the clothes and the thing that is used into the scene. Returns the Action.

        An Action of the same name is replaced if it is our own and nobody has changed it. Otherwise it stays, and the
        new one takes Blender's suffix.
        """
        try:
            rig, title = self._rig(), MOVEMENTS[self.movement][0]
            action = self._find(self.action) or self._show()  # gone after an undo
            with np.load(self.folder/'fit.npz') as data:
                F.add_cloth(rig, action, *(data[k] for k in ('times', 'shapes', 'loose', 'shares')))
            old = bpy.data.actions.get(title)
            things = [o for o in rig.children if o.get('ne_thing') and o.animation_data and o.animation_data.action == old]
            if self.before and (before := self._find(self.before[0])):
                before.use_fake_user = self.before[1]
            if old and old != action and old.get('ne_person') == rig['ne_person'] and own.free(old, len(things)+old.use_fake_user):
                bpy.data.batch_remove([old, *(o for o in things if own.free(o))])
                action.name = title
            elif self.before:
                own.let_go(before)
            times, places = _joined(self.folder, 'bones', 'way', 'places')
            if places.shape[1]:
                thing = MOVEMENTS[self.movement][2](createAtelier(), T.Group())
                kind = thing.name.partition('.')[0]  # the engine counts: Tumbler.1.liquid
                for piece in _pieces(thing):
                    piece.name = f'{kind} {piece.name.rpartition(".")[2]}'.strip().title()
                for obj, way in zip(objects(thing, rig.users_collection[0]), places.swapaxes(0, 1)):
                    obj['ne_thing'], obj.parent = True, rig
                    obj.matrix_parent_inverse = Matrix.Scale(1/rig.scale.x, 4)
                    _key(obj, action, times, way.swapaxes(1, 2))
                    own.stamp(obj)
            own.stamp(action)
            self.action, rig['ne_plays'] = None, action.name  # so that checks/missing.py can name it once it is gone
        finally:
            super().close()
        return action

    def close(self, state='cancelled'):
        unfinished = self._find(self.action) if self.action else None
        super().close(state)
        if not unfinished:
            return
        rig = next((o for o in bpy.data.objects if o.session_uid == self.person), None)
        before = self.before and self._find(self.before[0])
        if before:
            if rig:
                rig.animation_data.action = before
            before.use_fake_user = self.before[1]
        bpy.data.actions.remove(unfinished)
        self.action = None


def _part_from_copies(rig):
    """A duplicate of a person has the mark of the first one. It gets its own, and its own copy of the Action in use."""
    if not any(o != rig and o.get('ne_person') == rig['ne_person'] for o in bpy.data.objects):
        return
    rig['ne_person'] = uuid4().hex
    anim = rig.animation_data
    if anim and anim.action and anim.action.get('ne_person'):
        slot = anim.action_slot.identifier if anim.action_slot else None
        anim.action = anim.action.copy()
        anim.action['ne_person'] = rig['ne_person']
        anim.action_slot = anim.action.slots.get(slot) if slot else None


def _write_bones(rig, name, folder):
    shares = []
    for part in range(len(list(folder.glob('bones_*.npz')))):
        with np.load(folder/f'bones_{part}.npz') as data:
            shares.append((data['times'], {n[5:]: data[n] for n in data.files if n.startswith('bone ')}, set(data['jumps'].tolist())))
    return write_keys(rig, name, *join_keys(shares))


def _key(obj, action, times, way):
    """Keys for the place, turn and size of an object from the engine's matrices, in a slot of its own."""
    way = np.array(CONVERT) @ way @ np.linalg.inv(np.array(CONVERT))
    wide = np.linalg.norm(way[:, :3, :3], axis=1)
    quats = F.quaternions(way[:, :3, :3]/wide[:, None])
    quats[1:] *= np.cumprod(np.where((quats[1:]*quats[:-1]).sum(axis=1) < 0, -1, 1))[:, None]
    obj.rotation_mode = 'QUATERNION'
    slot = action.slots.new(obj.id_type, obj.name)
    bag = action_ensure_channelbag_for_slot(action, slot)
    for path, table in (('location', way[:, :3, 3]), ('rotation_quaternion', quats), ('scale', wide)):
        for index, values in enumerate(table.T):
            F.curve(bag, path, index, 1+times, values if np.ptp(values) > 1e-7 else values[:1])
    anim = obj.animation_data_create()
    anim.action, anim.action_slot = action, slot
