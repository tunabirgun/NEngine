# SPDX-License-Identifier: GPL-3.0-or-later
"""The movements of a person, one after the other as strips on one NLA track.

Each Action carries what it was made from: the settings, the markers and the place where it begins. A change is planned
as a whole before anything is written, so a refusal leaves everything as it was. The movements around a changed one
follow: they begin where the last one ends, and Idle leads from one pose to the next.
"""
from hashlib import blake2b
import json
from math import atan2, ceil
from types import SimpleNamespace

import bpy
from bpy_extras.anim_utils import action_get_channelbag_for_slot
from mathutils import Matrix, Quaternion
import numpy as np

from .. import own
from ..checks import STAND_KNEE_LIMIT_DEG
from ..scene.rig import CONVERT
from ..solver.rig import matrix, ry
from . import LABELS, OPTION_TABLES, preset
from .models import _ENV_CACHE, _carry_of, bind_pose_for, ensure_person_rig, sync_carry_box
from .movements import MOVEMENTS, Aside

LONGEST = 120  # seconds that the last rest is drawn out to the end of the scene
FAR = 1e6      # frames, to make room on the track
EDITED = "The keys were edited by hand. Update Movement makes new ones"
_poses = {}


def plain(values):
    return json.loads(json.dumps(values))


class Step(SimpleNamespace):
    """One movement with its settings, markers, strip and Action. Two of them are never the same."""
    __eq__, __hash__ = object.__eq__, object.__hash__


def step(kind, values=None, needs=None, strip=None, old=None):
    return Step(kind=kind, values=plain({**preset(kind), **(values or {})}), needs=dict(needs or {}), strip=strip,
                           old=old, preset=old.get('ne_preset') if old else None, auto=bool(old and old.get('ne_auto')), plan=None, origin=None)


def read(rig):
    """The movements in their order, and the number of the chosen one."""
    from .animation import generated, walk_strips
    strip, action = generated(rig)
    if not action:
        return [], 0
    strips = sorted(walk_strips(rig), key=lambda s: s.frame_start) or [None]
    out = []
    for s in strips:
        a = s.action if s else action
        kind = a.get('ne_movement', 'walk')
        # Nothing is noted in the walk of the starter room. Its markers are those of the person.
        needs = {n: a.get(n) if 'ne_movement' in a else getattr(rig, n) for n in MOVEMENTS[kind].needs}
        made = (own.inputs(a) or {}).get('values') or {f.name: getattr(getattr(rig, 'ne_'+kind), f.name) for f in OPTION_TABLES[kind]}
        out.append(step(kind, made, needs, s, a))
    return out, strips.index(strip)


def show(rig, chosen):
    """Take the settings and markers of the chosen movement from the person."""
    group = getattr(rig, 'ne_'+chosen.kind)
    chosen.values = plain({f.name: tuple(v) if f.unit == 'rgb' else v for f in OPTION_TABLES[chosen.kind] for v in [getattr(group, f.name)]})
    chosen.needs = {n: getattr(rig, n) for n in MOVEMENTS[chosen.kind].needs}
    chosen.auto = False
    known = json.loads(rig.get('ne_presets', '{}')).get(chosen.kind)
    chosen.preset = json.dumps(known) if known else None


def _options(s):
    return SimpleNamespace(**s.values)


def _place(p):
    return matrix(p[:3], ry(p[3]))


def _numbers(m):
    return [float(x) for x in (*m[:3, 3], atan2(m[0, 2], m[2, 2]))]


def _seen(obj):
    """What a movement depends on when it goes by another object."""
    if obj is None:
        return None
    points = [list(p.co) for s in obj.data.splines for p in (*s.points, *s.bezier_points)] if obj.type == 'CURVE' else []
    return json.dumps([obj.name, [[round(x, 4) for x in row] for row in (*obj.matrix_world, *points)]])


def pose_at(rig, action, frame, bind, whole=False):
    """The joints that the keys of `action` give at `frame`, in the frame of the root there, or `whole` in that of the person."""
    curves = {(c.data_path, c.array_index): c for c in action_get_channelbag_for_slot(action, action.slots[0]).fcurves}
    world, out = {}, {}
    for b in rig.data.bones:
        path = f'pose.bones["{b.name}"].'
        loc = [c.evaluate(frame) if (c := curves.get((path+'location', i))) else 0 for i in range(3)]
        rot = [c.evaluate(frame) if (c := curves.get((path+'rotation_quaternion', i))) else float(i == 0) for i in range(4)]
        rest = b.parent.matrix_local.inverted() @ b.matrix_local if b.parent else b.matrix_local
        m = rest @ Matrix.LocRotScale(loc, Quaternion(rot).normalized(), None)
        world[b.name] = world[b.parent.name] @ m if b.parent else m
        out[b.name] = np.array(CONVERT.inverted() @ world[b.name] @ b.matrix_local.inverted() @ CONVERT @ Matrix(bind[b.name]))
    root = np.eye(4) if whole else np.linalg.inv(out['root'])
    return {n: root @ m for n, m in out.items()}


def _shift(rig, action, move):
    """Let the whole movement begin elsewhere. Edits by hand go along."""
    clean = not own.changed(action)
    bag = action_get_channelbag_for_slot(action, action.slots[0])
    rest = rig.data.bones['root'].matrix_local
    turn = rest.inverted() @ CONVERT @ Matrix(move) @ CONVERT.inverted() @ rest
    q = turn.to_quaternion()
    path = 'pose.bones["root"].'
    for prop, width in (('location', 3), ('rotation_quaternion', 4)):
        curves = [bag.fcurves.find(path+prop, index=i) for i in range(width)]
        times = {k.co.x for c in curves for k in c.keyframe_points}
        if any(k.interpolation == 'BEZIER' for c in curves for k in c.keyframe_points):
            times |= {float(x) for x in range(ceil(min(times)), int(max(times)))}
        times = sorted(times)
        old = np.array([[c.evaluate(t) for c in curves] for t in times])
        if width == 3:
            new = old @ np.array(turn.to_3x3()).T + np.array(turn.translation)
        else:
            w, x, y, z = q
            new = old @ np.array(((w, -x, -y, -z), (x, w, -z, y), (y, z, w, -x), (z, -y, x, w))).T
        linear = bpy.types.Keyframe.bl_rna.properties['interpolation'].enum_items['LINEAR'].value
        for c, values in zip(curves, new.T):
            c.keyframe_points.clear()
            c.keyframe_points.add(len(times))
            c.keyframe_points.foreach_set('co', np.column_stack((times, values)).astype('f').ravel())
            c.keyframe_points.foreach_set('interpolation', [linear]*len(times))
            c.update()
    if clean:
        own.stamp(action)


def _base(rig):
    """The place of the person, also before Blender has updated the scene."""
    return rig.parent.matrix_world @ rig.matrix_parent_inverse @ rig.matrix_basis if rig.parent else rig.matrix_basis


def _end(rig, action):
    """Where a movement ends, seen from where it begins. Nothing is noted about the walk of the starter room: its keys tell."""
    if 'ne_end' in action:
        return list(action['ne_end'])
    return _numbers(pose_at(rig, action, action.curve_frame_range[1], bind_pose_for(rig).all_joints(), whole=True)['root'])


def _plan(context, rig, steps, chosen, every, replace, first_frame):
    """Plan every movement that changes, except the rests between them. Nothing is written here."""
    graph = context.evaluated_depsgraph_get()
    here = np.eye(4)
    base = _base(rig)
    size = round(rig.ne_person.height, 5), round(rig.ne_person.build, 3)
    for k, s in enumerate(steps):
        s.first, s.place, s.plan = k == 0, here, None
        if s.kind == 'idle':
            continue
        s.world = base @ CONVERT @ Matrix(here) @ CONVERT.inverted()
        seen = {n: _seen(o) for n, o in s.needs.items()}
        s.recipe = json.dumps([s.kind, s.values, seen, size, [[round(x, 4) for x in row] for row in s.world] if any(s.needs.values()) else 0])
        known = s.old is not None and s.old.get('ne_recipe')
        if k == chosen or every or not known or known != s.recipe:
            asked = k == chosen or every
            if s.old is not None and not (replace and asked) and own.changed(s.old):
                if asked:
                    raise ValueError(EDITED)
            else:
                try:
                    s.plan, s.origin = MOVEMENTS[s.kind].plan(rig, s, _options(s), graph)
                except Aside:
                    raise
                except ValueError as error:
                    raise ValueError(str(error) if k <= chosen else f'The {LABELS[s.kind]} that follows: {error}')
                if len(steps) > 1 and getattr(s.plan, 'carry_box', False):
                    raise ValueError('The crate cannot be put down yet, so carrying works only as the single movement')
                if s.origin:
                    origin, heading = s.origin
                    base = Matrix.Translation(origin) @ Matrix.Rotation(heading, 4, 'Z') @ Matrix.Scale(size[0]/1.72, 4)
        end = _numbers(s.plan.pose(s.plan.end).joints['root']) if s.plan else _end(rig, s.old)
        s.end = end
        here = here @ _place(end)


def _write(context, rig, s, bind, final, live):
    from .animation import bake_walk, part_bounds, preview
    scene, old = context.scene, s.old
    rate = scene.render.fps/scene.render.fps_base
    carried = getattr(s.plan, 'carry_box', False)
    first = old.curve_frame_range[0] if old and old.curve_frame_range[1] else 1 if s.strip or not s.alone else scene.frame_start
    how = dict(first=first, old=old, carry_box=carried and (lambda: sync_carry_box(rig, True, scene)), place=s.place)
    label = LABELS[s.kind]
    if final:
        action = bake_walk(rig, s.plan, bind, part_bounds(rig), rate, name='Walk Through Room' if s.kind == 'walk' else label, **how)
    else:
        action = preview(rig, s.plan, bind, rate, name=label+' Preview', **how)
    if not carried and s.kind != 'idle':
        sync_carry_box(rig, False, scene)
    action['ne_walk'], action['ne_movement'], action['ne_recipe'] = True, s.kind, s.recipe
    action['ne_place'], action['ne_end'] = _numbers(s.place), s.end
    for name, obj in s.needs.items():
        action[name] = obj
    steps = getattr(s.plan, 'steps', s.plan)
    # Crouched styles stand with bent knees on purpose.
    knee = 36.0 if getattr(steps, 'standing_crouch', 0.0) > 0.01 else STAND_KNEE_LIMIT_DEG
    action['ne_check'] = dict(allow_in_place=s.kind == 'idle' or bool(getattr(steps, 'in_place_only', False)), stand_knee_limit_deg=knee)
    action['ne_final'], action['ne_auto'] = final, s.auto
    if s.preset:
        action['ne_preset'] = s.preset
    elif 'ne_preset' in action:
        del action['ne_preset']
    own.stamp(action, {'values': s.values})
    if s.strip and action != old:
        s.strip.action = action
        s.strip.action_slot = action.slots[0]
    s.action, s.made = action, True


def _rests(context, rig, steps, bind, chosen, every, replace, final, live, start, rate):
    """Lead from the pose before each rest to the pose after it."""
    def pose(s, last):
        return pose_at(rig, s.action, s.action.curve_frame_range[last], bind)

    at = start
    for k, s in enumerate(steps):
        if s.kind == 'idle':
            before = pose(steps[k-1], 1) if k else None
            after = pose(steps[k+1], 0) if k+1 < len(steps) else None
            s.before = before or after or _standing()
            s.after = after or s.before
            s.until = 0 if k+1 < len(steps) else min(LONGEST, max(0, (context.scene.frame_end+1-at)/rate))
            print_ = blake2b(b''.join(np.round(j[n], 4).tobytes() for j in (s.before, s.after) for n in sorted(j)), digest_size=12)
            s.recipe, s.end = json.dumps([s.values, round(s.until, 3), print_.hexdigest()]), [0, 0, 0, 0]
            if k == chosen or every or s.old is None or s.old.get('ne_recipe') != s.recipe:
                if s.old is None or replace and (k == chosen or every) or not own.changed(s.old):
                    s.plan, _ = MOVEMENTS['idle'].plan(rig, s, _options(s), None)
                    _write(context, rig, s, bind, final, live)
        a, b = s.action.curve_frame_range
        at += ceil(b-a-1e-3)


def _standing():
    """How a person stands who has not moved yet."""
    if not _poses:
        from ..solver import Walk
        _poses.update(Walk().pose(0).all_joints())
    return _poses


def update(context, rig, steps=None, chosen=None, *, final=False, replace=False, live=False, every=False):
    """Preview or bake the chosen movement, or `every` one, and let the others follow. If it is refused, nothing has changed.

    Keys edited by hand are only exchanged with `replace`, and then stay in the file. `live` is for sliders,
    where Blender allows no change of mode and no deletion.
    """
    from .animation import TRACK
    scene = context.scene
    rate = scene.render.fps/scene.render.fps_base
    if steps is None:
        steps, chosen = read(rig)
        steps = steps or [step('walk')]
        show(rig, steps[chosen])
    gone = [s for s in read(rig)[0] if s.old not in [x.old for x in steps]]
    alone = len(steps) == 1 and not steps[0].strip
    _track(rig.animation_data)
    start = steps[0].strip.frame_start if steps[0].strip else steps[0].old.curve_frame_range[0] if steps[0].old else scene.frame_start
    box = _carry_of(rig)
    crate = box.animation_data.action if box and box.animation_data and alone else None
    if not live:
        _ENV_CACHE.clear()  # it cannot see changed weights
    _plan(context, rig, steps, chosen, every, replace, start)
    if crate and getattr(steps[0].plan, 'carry_box', False) and not replace and own.changed(crate):
        raise ValueError(EDITED)
    if steps[chosen].kind == 'idle' and steps[chosen].old and not replace and own.changed(steps[chosen].old):
        raise ValueError(EDITED)
    if not live and rig.get('ne_rig_ver') != 2:
        ensure_person_rig(rig, context)
        _plan(context, rig, steps, chosen, every, replace, start)

    bind = bind_pose_for(rig).all_joints()
    for s in steps:
        s.alone, s.action, s.made = alone, s.old, False
        if s.plan:
            _write(context, rig, s, bind, final, live)
    for s in steps:
        if s.action and not s.made and np.abs(np.subtract(s.action.get('ne_place', (0, 0, 0, 0)), _numbers(s.place))).max() > 1e-6:
            _shift(rig, s.action, s.place @ np.linalg.inv(_place(s.action.get('ne_place', (0, 0, 0, 0)))))
            s.action['ne_place'] = _numbers(s.place)
    _rests(context, rig, steps, bind, chosen, every, replace, final, live, start, rate)

    anim = rig.animation_data_create()
    if alone:
        action = steps[0].action
        if anim.action != action:
            anim.action = action
            anim.action_slot = action.slots[0]
        last = action.curve_frame_range[1]
    else:
        last = _lay_out(rig, anim, steps, gone, start, TRACK)
    if steps[0].origin:
        rig.location, rig.rotation_euler.z = steps[0].origin
    for s in (*steps, *gone):
        if s.old is not None and s.old != getattr(s, 'action', None):
            own.let_go(s.old, remove=not live)
    if rig.get('ne_range') == scene.frame_end:  # the starter room, while nobody set another end
        rig['ne_range'] = scene.frame_end = round(last)
    rig['ne_status'] = 'Preview'
    rig.ne_step = chosen
    for s in steps:
        s.action.update_tag()
    rig.update_tag()


def _track(anim):
    tracks = anim.nla_tracks if anim else ()
    track = next((t for t in tracks if any(s.action and s.action.get('ne_walk') for s in t.strips)), None)
    if track and any(s.action is None or not s.action.get('ne_walk') for s in track.strips):
        raise ValueError('Move your own strips to another track first')
    return track


def _lay_out(rig, anim, steps, gone, start, name):
    """Put the movements on the track in their order, each one after the other."""
    track = _track(anim)
    if track is None:
        track = anim.nla_tracks.new()
        track.name = name
        if anim.action and anim.action.get('ne_walk'):
            anim.action = None
    track.lock = True
    strips = sorted(track.strips, key=lambda s: s.frame_start)
    for strip in reversed(strips):
        strip.frame_end_raw += FAR
        strip.frame_start_raw += FAR
    for strip in strips[len(steps):]:
        track.strips.remove(strip)
    at = start
    for k, s in enumerate(steps):
        a, b = s.action.curve_frame_range
        if k < len(strips):
            strip = strips[k]
            strip.action = s.action
        else:
            strip = track.strips.new(s.action.name, round(at), s.action)
        strip.action_slot = s.action.slots[0]
        strip.name = LABELS[s.kind]
        strip.action_frame_start, strip.action_frame_end = a, b
        strip.frame_start_raw, strip.frame_end_raw = at, at+b-a
        strip.scale, strip.repeat = 1, 1
        s.strip, last = strip, at+b-a
        at += ceil(b-a-1e-3)
    return last


def end_of(rig):
    """Where the person stands after the last movement, as a matrix in the world. They face its -Y."""
    steps, _ = read(rig)
    here = np.eye(4)
    if steps:
        here = _place(steps[-1].old.get('ne_place', (0, 0, 0, 0))) @ _place(_end(rig, steps[-1].old))
    return _base(rig) @ CONVERT @ Matrix(here) @ CONVERT.inverted()


def add(context, rig, kind, values=None, needs=None, name=''):
    """A new movement after the last one, with a rest before and after it, and a turn if a walk begins to another side."""
    steps, _ = read(rig)
    known = json.dumps([name, plain({**preset(kind), **(values or {})})]) if name else None
    if steps and steps[-1].kind == kind == 'idle':
        steps[-1] = step('idle', values, strip=steps[-1].strip, old=steps[-1].old)
        steps[-1].preset = known
        update(context, rig, steps, len(steps)-1)
        return
    if steps and steps[-1].kind != 'idle' != kind:
        steps.append(step('idle'))
    steps.append(step(kind, values, needs))
    steps[-1].preset = known
    chosen = len(steps)-1
    if kind != 'idle':
        steps.append(step('idle'))
    _facing(context, rig, steps, chosen)


def _facing(context, rig, steps, chosen):
    """Update, with a turn of our own before each walk that would begin to another side, and without the older ones."""
    kept = steps[chosen]
    for k in reversed(range(len(steps)-1)):
        if steps[k].auto and steps[k+1].auto and not any(own.changed(s.old) for s in steps[k:k+2]):
            del steps[k:k+2]
    chosen = steps.index(kept) if kept in steps else min(chosen, len(steps)-1)
    for _ in range(len(steps)):
        try:
            return update(context, rig, steps, chosen)
        except Aside as error:
            k = steps.index(error.step)
            steps[k:k] = [step('turn', needs={'ne_face': steps[k].needs['ne_finish']}), step('idle', {'time': 0.5})]
            steps[k].auto = steps[k+1].auto = True
            chosen += 2*(chosen >= k)
    update(context, rig, steps, chosen)


def remove(context, rig, k):
    """Take a movement away together with one of the rests beside it."""
    steps, _ = read(rig)
    if len(steps) == 1:
        raise ValueError('A person needs at least one movement')
    if steps[k].kind == 'idle' and 0 < k < len(steps)-1:
        raise ValueError('A person needs this rest between two movements. Make its Time shorter')
    if steps[k].auto:
        raise ValueError('The next walk begins to this side, so it needs the turn')
    double = 0 < k < len(steps)-1 and steps[k-1].kind == steps[k+1].kind == 'idle'
    del steps[k:k+1+double]
    _facing(context, rig, steps, max(0, min(k, len(steps)-1)-double))


def move(context, rig, k, by):
    """Let a movement change places with the one before (-1) or after it (1). The rests stay where they are."""
    steps, _ = read(rig)
    others = [i for i, s in enumerate(steps) if s.kind != 'idle' and (i-k)*by > 0]
    if steps[k].kind == 'idle' or not others:
        raise ValueError('There is no other movement to change places with')
    to = min(others, key=lambda i: abs(i-k))
    steps[k].auto = False
    steps[k], steps[to] = steps[to], steps[k]
    _facing(context, rig, steps, to)
