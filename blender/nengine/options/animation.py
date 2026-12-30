# SPDX-License-Identifier: GPL-3.0-or-later
"""Native preview curves, separate correction keys and adaptive final bake."""
import json
from math import atan2, cos, pi, sin
from types import SimpleNamespace

import bpy
from bpy_extras.anim_utils import action_ensure_channelbag_for_slot
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
import numpy as np

from .. import own
from ..checks import check_walk
from ..scene.rig import CONVERT, object_in, skeleton, skin
from ..solver import Walk
from ..solver.path import WalkPath, wrap_angle
from ..solver.rig import classic_rest
from ..solver.terrain import RailGuide, TerrainSurface
from . import WALK
from .models import body_envelope, body_of, ensure_person_rig, person
from .walk import StyledWalk

TRACK = "Generated Walk"


def connect(rig, body, start, finish):
    rig.ne_start, rig.ne_finish = start, finish
    rig['ne_kind'] = 'person'
    body['ne_body'] = True
    if rig.animation_data and rig.animation_data.action:
        rig.animation_data.action['ne_walk'] = True
    person(rig)


def new_person(context, movement='idle'):
    """A person at the 3D cursor, who stands and breathes, or walks five metres between two markers."""
    from .sequence import step, update
    collection = context.collection
    rest = classic_rest()
    rig = skeleton(context, collection, rest.joints)
    body, _ = skin(collection, rig, rest)
    needs = {}
    if movement == 'walk':
        needs = {'ne_start': marker(collection, 'Start', context.scene.cursor.location)}
        needs['ne_finish'] = marker(collection, 'Finish', context.scene.cursor.location)
        needs['ne_finish'].location.y -= 5
    else:
        rig.location = context.scene.cursor.location
    connect(rig, body, None, None)
    ensure_person_rig(rig, context)
    context.view_layer.update()
    update(context, rig, [step(movement, needs=needs)], 0)
    return rig


def marker(collection, name, place):
    point = object_in(collection, name, None)
    point.location = place
    point.empty_display_type = 'CIRCLE'
    point.empty_display_size = 0.15
    point.matrix_world = Matrix.Translation(place)  # known before the next update of the scene
    return point


def curve_to_path(curve_obj, scale, depsgraph=None):
    """Sample any Blender Curve object (Bezier, NURBS, Poly) into `(origin, heading, WalkPath)`.

    Returns the world start point `origin` (Blender Vector), initial Z heading `heading` (rad),
    and a `WalkPath` in rig-local engine coordinates starting at `(0, 0)` facing `+Z`.
    """
    if curve_obj is None or curve_obj.type != 'CURVE':
        raise ValueError("Choose a Curve object for Path")
    ev = curve_obj.evaluated_get(depsgraph) if depsgraph is not None else curve_obj
    mesh = ev.to_mesh()
    try:
        if len(mesh.vertices) < 2:
            raise ValueError("Path curve must have at least two points")
        # Order vertices along connected edges starting from an endpoint (or vertex 0 if closed).
        adj = {i: [] for i in range(len(mesh.vertices))}
        for e in mesh.edges:
            a, b = e.vertices[0], e.vertices[1]
            adj[a].append(b)
            adj[b].append(a)
        ends = [i for i, nb in adj.items() if len(nb) == 1]
        start_v = ends[0] if ends else 0
        order = [start_v]
        seen = {start_v}
        cur = start_v
        while True:
            nxt = next((v for v in adj[cur] if v not in seen), None)
            if nxt is None:
                break
            order.append(nxt)
            seen.add(nxt)
            cur = nxt
        if not ends and len(order) >= 3 and start_v in adj[cur]:
            order.append(start_v)
        mw = curve_obj.matrix_world
        pts_world = [mw @ mesh.vertices[i].co for i in order]
    finally:
        ev.to_mesh_clear()

    # Drop duplicate consecutive points
    pts = [pts_world[0]]
    for p in pts_world[1:]:
        if (p - pts[-1]).xy.length > 1e-4:
            pts.append(p)
    if len(pts) < 2:
        raise ValueError("Path curve has zero horizontal length")

    origin = pts[0].copy()
    d0 = (pts[1] - pts[0]).xy
    # Blender local -Y is engine +Z forward, so heading = atan2(dx, -dy).
    heading = atan2(d0.x, -d0.y)
    ch, sh = cos(heading), sin(heading)
    # Transform Blender world (x, y) relative to origin into rig-local engine (ex, ez):
    # Blender local = Rz(-heading) @ (p - origin); Engine X = local.x, Engine Z = -local.y.
    eng_pts = []
    for p in pts:
        dx = (p.x - origin.x) / scale
        dy = (p.y - origin.y) / scale
        lx = dx * ch + dy * sh
        ly = -dx * sh + dy * ch
        eng_pts.append((lx, -ly))
    path = WalkPath.from_points(eng_pts)
    if not 0.3 <= path.length <= 60.0:
        raise ValueError("Set a curve path of 0.3 to 60 m")
    return origin, heading, path


def world_bvh_of(mesh_obj, depsgraph=None):
    """Build a world-space Blender `BVHTree` from any evaluated Mesh object (including modifiers & transforms)."""
    if mesh_obj is None or mesh_obj.type != 'MESH':
        raise ValueError("Choose a Mesh object for Ground")
    ev = mesh_obj.evaluated_get(depsgraph) if depsgraph is not None else mesh_obj
    me = ev.to_mesh()
    try:
        if len(me.polygons) == 0:
            raise ValueError("Ground mesh has no faces")
        mw = ev.matrix_world
        verts = [mw @ v.co for v in me.vertices]
        polys = [tuple(p.vertices) for p in me.polygons]
        z_top = max(float(v.z) for v in verts) + 1.5
    finally:
        ev.to_mesh_clear()
    return BVHTree.FromPolygons(verts, polys), z_top


def mesh_to_ground(ground_obj, origin, heading, scale, depsgraph=None):
    """Build `(TerrainSurface, world_bvh, origin_on_ground)` from a Blender Mesh object."""
    bvh, z_top = world_bvh_of(ground_obj, depsgraph=depsgraph)
    # Snap rig origin Z onto the ground mesh right beneath `(origin.x, origin.y)`
    loc, _, _, _ = bvh.ray_cast(Vector((origin.x, origin.y, z_top)), Vector((0.0, 0.0, -1.0)), 40.0)
    origin_g = origin.copy()
    if loc is not None:
        origin_g.z = float(loc.z)
    surface = TerrainSurface.from_bvh(bvh, origin_g, heading, scale, z_top=z_top)
    return surface, bvh, z_top, origin_g


def obj_to_rail(rail_obj, origin, heading, scale, depsgraph=None):
    """Sample a Curve or Mesh handrail object into a rig-local engine `RailGuide`."""
    if rail_obj is None:
        return None
    if rail_obj.type not in ('CURVE', 'MESH'):
        raise ValueError("Choose a Curve or Mesh object for Handrail")
    ev = rail_obj.evaluated_get(depsgraph) if depsgraph is not None else rail_obj
    me = ev.to_mesh()
    try:
        if len(me.vertices) < 2:
            raise ValueError("Handrail object must have at least two points")
        mw = ev.matrix_world
        radius = None
        if rail_obj.type == 'CURVE' and not me.polygons:
            adj = {i: [] for i in range(len(me.vertices))}
            for e in me.edges:
                a, b = e.vertices[0], e.vertices[1]
                adj[a].append(b)
                adj[b].append(a)
            ends = [i for i, nb in adj.items() if len(nb) == 1]
            cur = ends[0] if ends else 0
            order = [cur]
            seen = {cur}
            while True:
                nxt = next((v for v in adj[cur] if v not in seen), None)
                if nxt is None:
                    break
                order.append(nxt)
                seen.add(nxt)
                cur = nxt
            pts_w = [mw @ me.vertices[i].co for i in order]
        else:
            # Mesh rails and bevelled curves have a solid cross section. Estimate
            # its centreline and width in world units before converting to rig space.
            pts_all = np.array([list(mw @ v.co) for v in me.vertices], dtype=float)
            mean_xy = pts_all[:, :2].mean(axis=0)
            _, _, vh = np.linalg.svd(pts_all[:, :2] - mean_xy, full_matrices=False)
            axis = vh[0]
            proj = (pts_all[:, :2] - mean_xy) @ axis
            lo, hi = float(proj.min()), float(proj.max())
            bins = np.linspace(lo, hi, 24)
            pts_w = []
            widths = []
            for a, b in zip(bins[:-1], bins[1:]):
                m = (proj >= a) & (proj <= b)
                if np.any(m):
                    sub = pts_all[m]
                    widths.append(np.ptp(sub[:, :2] @ (-axis[1], axis[0])))
                    pts_w.append(Vector((sub.min(axis=0)+sub.max(axis=0))*.5))
            if len(pts_w) < 2:
                raise ValueError("Handrail mesh is degenerate")
            if np.median(widths) > 1e-6:
                radius = float(np.median(widths))/(2*scale)
    finally:
        ev.to_mesh_clear()

    ch, sh = cos(heading), sin(heading)
    eng_pts = []
    for p in pts_w:
        dx = (float(p.x) - origin.x) / scale
        dy = (float(p.y) - origin.y) / scale
        dz = (float(p.z) - origin.z) / scale
        lx = dx * ch + dy * sh
        ly = -dx * sh + dy * ch
        eng_pts.append((lx, dz, -ly))
    return RailGuide(eng_pts) if radius is None else RailGuide(eng_pts, radius=radius)


def plan_for(rig, depsgraph=None, o=None, needs=None):
    needs = needs or {n: getattr(rig, n) for n in ('ne_start', 'ne_finish', 'ne_path')}
    # RNA floats are single precision. Restore exact decimal defaults at the solver boundary.
    o = o or SimpleNamespace(**{f.name: getattr(rig.ne_walk, f.name) for f in WALK})
    if rig.get('ne_retarget'):
        from ..solver.rig import DEFAULT_ENVELOPE
        from .retarget import measure_rig_proportions
        scale = measure_rig_proportions(rig).leg_scale
        benv = DEFAULT_ENVELOPE
    else:
        scale = round(rig.ne_person.height, 5) / 1.72
        benv = body_envelope(rig)
    speed = round(o.speed, 5) / scale
    path_obj = needs.get('ne_path')
    ground_obj = getattr(rig, 'ne_ground', None)
    rail_obj = getattr(rig, 'ne_rail', None)
    turn_override = None

    if path_obj is not None:
        origin, heading, path = curve_to_path(path_obj, scale, depsgraph=depsgraph)
        distance = path.length
    else:
        start, finish = needs.get('ne_start') or rig, needs.get('ne_finish')
        if not finish:
            raise ValueError("Choose Finish, or a Path curve")
        a, b = (p.matrix_world.translation for p in (start, finish))
        delta = b - a
        if delta.xy.length < 0.05:
            # Start and Finish at the same spot -> turn on the spot using rotation delta or `turn` option.
            ya = start.matrix_world.to_euler('XYZ').z
            yb = finish.matrix_world.to_euler('XYZ').z
            dyaw = wrap_angle(yb - ya)
            if abs(dyaw) < 0.03:
                dyaw = float(getattr(o, 'turn', 0.0))
            if abs(dyaw) < 0.03:
                raise ValueError("Set a path of 0.5 to 20 m, or rotate Finish for a turn on the spot")
            origin, heading = a.copy(), ya
            distance = 0.0
            path = WalkPath.straight(0.0)
            turn_override = dyaw
        else:
            if abs(delta.z) > 0.0001 and ground_obj is None:
                raise ValueError("Set a level path of 0.5 to 20 m, or choose a Ground mesh")
            if not 0.5 <= delta.xy.length <= 20:
                raise ValueError("Set a path of 0.5 to 20 m")
            origin, heading = a.copy(), atan2(delta.x, -delta.y)
            distance = delta.xy.length / scale
            path = WalkPath.straight(distance)

    surface = None
    rail = None
    if ground_obj is not None:
        surface, _, _, origin = mesh_to_ground(ground_obj, origin, heading, scale, depsgraph=depsgraph)
    if rail_obj is not None:
        rail = obj_to_rail(rail_obj, origin, heading, scale, depsgraph=depsgraph)

    use_plain = (
        path.is_straight
        and distance > 0.0
        and turn_override is None
        and surface is None
        and rail is None
        and all(getattr(o, f.name) == f.default for f in WALK if f.name != 'speed')
    )
    if use_plain:
        plan = Walk(distance, speed, body_env=benv)
    else:
        plan = StyledWalk(
            distance, speed, o, body_env=benv,
            path=None if path.is_straight else path,
            turn=turn_override,
            surface=surface,
            rail=rail,
        )
    return plan, origin, heading


def walk_strips(rig):
    """The NLA strips that play a generated walk, whatever their track is called."""
    tracks = rig.animation_data.nla_tracks if rig.animation_data else ()
    strips = [(s, t.mute or s.mute) for t in tracks for s in t.strips if s.action and s.action.get('ne_walk')]
    return [s for s, mute in strips if not mute] or [s for s, _ in strips]


def generated(rig):
    """The strip under the corrections, if any, and the Action of the generated walk."""
    strips, anim = walk_strips(rig), rig.animation_data
    if len({t.name for t in (anim.nla_tracks if anim else ()) for s in t.strips if s in strips}) > 1:
        raise ValueError("Mute all tracks with generated movements but one")
    if strips:
        strips.sort(key=lambda s: s.frame_start)
        strip = strips[min(max(rig.ne_step, 0), len(strips)-1)]
        return strip, strip.action
    if anim and anim.nla_tracks.get(TRACK):
        raise ValueError("Restore the generated walk strip")
    if anim and anim.action and not anim.action.get('ne_walk'):
        raise ValueError("Put the generated walk back on a track below this Action")
    return None, anim.action if anim else None


def _blank(name, owner, old=None):
    """An empty Action for `owner`. Refills `old` if that is our own untouched one of the same name."""
    if old and old.get(own.MARK, '').endswith(' ' + name) and own.free(old):
        bag = action_ensure_channelbag_for_slot(old, old.slots[0])
        bag.fcurves.clear()
        return old, bag
    action = bpy.data.actions.new(name)
    return action, action_ensure_channelbag_for_slot(action, action.slots.new('OBJECT', owner.name))


def _key_carry_box(box, frames, matrices, times):
    """Key local location and quaternion rotation of the carried crate in sync with `rig`."""
    if box is None:
        return
    keys = np.empty((len(frames), 7), 'f')
    prev = None
    conv_inv = CONVERT.inverted()
    for k, m in enumerate(matrices):
        loc, rot, _ = (CONVERT @ Matrix(m) @ conv_inv).decompose()
        if prev is not None and rot.dot(prev) < 0:
            rot.negate()
        prev = rot
        keys[k] = (*loc, *rot)
    anim = box.animation_data_create()
    old = anim.action
    action, bag = _blank("Carry Crate Motion", box, old)
    linear = bpy.types.Keyframe.bl_rna.properties['interpolation'].enum_items['LINEAR'].value
    for j, values in enumerate(keys.T):
        prop, index = ('location', j) if j < 3 else ('rotation_quaternion', j - 3)
        points = bag.fcurves.new(prop, index=index).keyframe_points
        n = 1 if np.ptp(values) < 1e-6 else len(times)
        points.add(n)
        points.foreach_set('co', np.column_stack((times[:n], values[:n])).ravel())
        points.foreach_set('interpolation', np.full(n, linear, 'i'))
    own.stamp(action)
    if action != old:
        anim.action = action
        anim.action_slot = action.slots[0]
        own.let_go(old)


def preview(rig, plan, bind, rate, first=1, old=None, carry_box=None, place=None, name="Walk Preview"):
    """`place` is where the movement begins, as a matrix of the engine in the space of the person."""
    convert = CONVERT @ Matrix(place) if place is not None else CONVERT
    bones = list(rig.data.bones)
    axes = {b.name: Matrix(bind[b.name]).inverted() @ CONVERT.inverted() @ b.matrix_local for b in bones}
    local = [b.matrix_local.inverted() @ b.parent.matrix_local if b.parent else b.matrix_local.inverted()
             for b in bones]
    is_finger = ['_' in b.name for b in bones]
    # Interpolate smoothly while preserving every explicit contact key without redundant near-duplicate samples.
    base_step = getattr(plan, 'gap', max(14.0, plan.end / 18.0))
    breaks = sorted({0.0, float(plan.end), *(float(b) for b in plan.breaks)})
    frames = list(breaks)
    for a, b in zip(breaks, breaks[1:]):
        if b - a > base_step:
            n_seg = int((b - a) // base_step) + 1
            for k in range(1, n_seg):
                frames.append(a + (b - a) * k / n_seg)
    frames = sorted(set(frames))
    keys = np.zeros((len(bones), len(frames), 7), 'f')
    carry_mats = []
    for k, t in enumerate(frames):
        pose = plan.pose(t)
        all_j = pose.all_joints()
        world = {name: convert @ Matrix(all_j[name]) @ axes[name] for name in axes}
        world_inv = {}
        for i, b in enumerate(bones):
            m = world[b.name]
            if b.parent:
                p_name = b.parent.name
                pinv = world_inv.get(p_name)
                if pinv is None:
                    pinv = world[p_name].inverted()
                    world_inv[p_name] = pinv
                m = pinv @ m
            rel = local[i] @ m
            if is_finger[i]:
                # Finger phalanges pivot at fixed rest offsets (zero local translation).
                rot = rel.to_quaternion()
                keys[i, k, 3:] = (rot.w, rot.x, rot.y, rot.z)
            else:
                pos, rot, _ = rel.decompose()
                keys[i, k] = (*pos, *rot)
        if carry_box and pose.carry is not None:
            carry_mats.append(pose.carry)
    quats = keys[:, :, 3:]
    flips = (quats[:, 1:] * quats[:, :-1]).sum(axis=2) < 0
    quats[:, 1:] *= np.cumprod(np.where(flips, -1, 1), axis=1)[:, :, None]
    times = first + np.asarray(frames, 'f') * rate / plan.fps
    action, bag = _blank(name, rig, old)
    linear = bpy.types.Keyframe.bl_rna.properties['interpolation'].enum_items['LINEAR'].value
    for i, (bone, channels) in enumerate(zip(bones, keys)):
        start_ch = 3 if is_finger[i] else 0
        for j in range(start_ch, 7):
            values = channels[:, j]
            prop, index = ('location', j) if j < 3 else ('rotation_quaternion', j - 3)
            path = rig.pose.bones[bone.name].path_from_id(prop)
            points = bag.fcurves.new(path, index=index, group_name=bone.name).keyframe_points
            n = 1 if np.ptp(values) < 1e-6 else len(times)
            points.add(n)
            points.foreach_set('co', np.column_stack((times[:n], values[:n])).ravel())
            points.foreach_set('interpolation', np.full(n, linear, 'i'))
    if carry_box and carry_mats:
        _key_carry_box(carry_box(), frames, carry_mats, times)
    return action


def bake_walk(rig, plan, bind, bounds, rate=60, first=1, old=None, carry_box=None, place=None, name="Walk Through Room"):
    """Adaptive bake at 60 poses per second + midpoints for all 60 bones and optional carried crate."""
    convert = CONVERT @ Matrix(place) if place is not None else CONVERT

    def at(t):
        return first + t * (rate / plan.fps)

    bones = list(rig.data.bones)
    axes = {b.name: Matrix(bind[b.name]).inverted() @ CONVERT.inverted() @ b.matrix_local for b in bones}
    local = {b.name: b.matrix_local.inverted() @ b.parent.matrix_local if b.parent else
             b.matrix_local.inverted() for b in bones}
    rest = {name: m.inverted() for name, m in local.items()}
    parents = {b.name: b.parent.name if b.parent else None for b in bones}

    def sample(t):
        pose = plan.pose(t)
        all_j = pose.all_joints()
        world = {n: convert @ Matrix(all_j[n]) @ axes[n] for n in parents}
        channels = {}
        for name, parent in parents.items():
            rel = world[parent].inverted() @ world[name] if parent else world[name]
            loc, rot, _ = (local[name] @ rel).decompose()
            channels[name] = (loc, rot)
        return channels, world, pose.carry

    def needs_key(left, right, target):
        predicted = {}
        for name, parent in parents.items():
            a, qa = left[name]
            b, qb = right[name]
            basis = Matrix.LocRotScale(a.lerp(b, 0.5), qa.slerp(qb, 0.5), None)
            m = rest[name] @ basis
            if parent:
                m = predicted[parent] @ m
            predicted[name] = m
            delta = m - target[name]
            error = delta.translation.length
            if name in bounds:
                x, y, z = bounds[name]
                error += x * delta.col[0].length + y * delta.col[1].length + z * delta.col[2].length
            if error > 0.00012:
                return True
        return False

    jumps = set()

    def refine(a, left, b, right, depth=0):
        t = (a + b) / 2.0
        middle, target, carry_m = sample(t)
        if depth < 8 and needs_key(left, right, target):
            if b - a < 0.001:
                if not needs_key(left, left, target):
                    jumps.add(a)
                    yield b, right, carry_m
                    return
                if np.float32(at(t)) in (np.float32(at(a)), np.float32(at(b))):
                    yield b, right, carry_m
                    return
                if not needs_key(right, right, target):
                    jumps.add(a)
                    yield t, middle, carry_m
                    yield b, right, carry_m
                    return
            yield from refine(a, left, t, middle, depth + 1)
            yield from refine(t, middle, b, right, depth + 1)
        else:
            yield b, right, carry_m

    grid = sorted({k / 2.0 for k in range(2 * plan.end + 1)} | plan.breaks)
    left, _, carry0 = sample(grid[0])
    keys = [(grid[0], left, carry0)]
    for a, b in zip(grid, grid[1:]):
        right, _, carry_b = sample(b)
        for item in refine(a, left, b, right):
            keys.append(item)
        # Ensure exact carry matrix on endpoint
        if keys[-1][0] == b:
            keys[-1] = (b, keys[-1][1], carry_b)
        left = right

    times = np.array([at(t) for t, _, _ in keys], np.float32)
    values = {name: np.empty((len(times), 7), np.float32) for name in parents}
    previous = {}
    for k, (_, channels, _) in enumerate(keys):
        for name, (loc, rot) in channels.items():
            if k and rot.dot(previous[name]) < 0:
                rot.negate()
            previous[name] = rot
            values[name][k] = (*loc, *rot)
    modes = bpy.types.Keyframe.bl_rna.properties["interpolation"].enum_items
    interpolation = [modes["CONSTANT" if t in jumps else "LINEAR"].value for t, _, _ in keys]
    action, bag = _blank(name, rig, old)
    for name, data in values.items():
        for i, channel in enumerate(data.T):
            prop, index = ('location', i) if i < 3 else ('rotation_quaternion', i - 3)
            path = rig.pose.bones[name].path_from_id(prop)
            points = bag.fcurves.new(path, index=index, group_name=name).keyframe_points
            count = 1 if np.ptp(channel) < 1e-6 else len(times)
            points.add(count)
            points.foreach_set("co", np.column_stack((times[:count], channel[:count])).ravel())
            points.foreach_set("interpolation", interpolation[:count])
    if carry_box and carry0 is not None:
        _key_carry_box(carry_box(), [t for t, _, _ in keys], [c for _, _, c in keys], times)
    return action


def corrections(rig):
    anim = rig.animation_data
    if anim and anim.action and not anim.action.get('ne_walk'):
        return
    if not walk_strips(rig):
        if not anim or not anim.action:
            raise ValueError("Select a generated walk first")
        base = anim.action
        track = anim.nla_tracks.new()
        track.name = TRACK
        track.strips.new(TRACK, int(base.curve_frame_range[0]), base)
        track.lock = True
    action = bpy.data.actions.new('Walk Corrections')
    slot = action.slots.new('OBJECT', rig.name)
    anim.action = action
    anim.action_slot = slot
    anim.action_blend_type = 'COMBINE'


def part_bounds(rig):
    body = body_of(rig)
    groups = {group.index: [] for group in body.vertex_groups}
    for vertex in body.data.vertices:
        for weight in vertex.groups:
            groups[weight.group].append(tuple(vertex.co))
    bounds = {}
    for index, points in groups.items():
        name = body.vertex_groups[index].name
        if points and name in rig.data.bones:
            rest = np.array(rig.data.bones[name].matrix_local)
            local = (np.asarray(points) - rest[:3, 3]) @ rest[:3, :3]
            bounds[name] = tuple(np.abs(local).max(axis=0))
    return bounds


def check(context, rig, frames=None):
    """Check the movements as they play now, within `frames`, and keep one report for all of them."""
    for _ in checks(context, rig, frames):
        pass


def checks(context, rig, frames=None):
    """The same in steps. Yields (Action, its number, how many there are) before it looks at the next one."""
    _, action = generated(rig)
    if not action:
        raise ValueError("Make a walk first")
    strips = sorted(walk_strips(rig), key=lambda s: s.frame_start)
    parts = [(s.frame_start, s.frame_end, s.action) for s in strips] or [(*action.curve_frame_range, action)]
    tenth = context.scene.render.fps/context.scene.render.fps_base/10
    reports = []
    for k, (start, end, action) in enumerate(parts):
        a, b = max(start, frames[0]) if frames else start, min(end, frames[1]) if frames else end
        if b-a < tenth:
            continue
        yield action, k, len(parts)
        limits = action['ne_check'].to_dict() if 'ne_check' in action else {}
        if a > start or b < end:
            limits['stand_knee_limit_deg'] = None  # the ends of a part are in the middle of a step
        depsgraph = context.evaluated_depsgraph_get()
        ground_obj = getattr(rig, 'ne_ground', None)
        ground_fn = None
        ground_bvh = None
        if ground_obj is not None:
            ground_bvh, z_top = world_bvh_of(ground_obj, depsgraph=depsgraph)
            down = Vector((0.0, 0.0, -1.0))

            def _ground_world(ex, ez, y_hint=None):
                wx, wy = float(ex), -float(ez)
                if y_hint is not None:
                    loc, _, _, _ = ground_bvh.ray_cast(Vector((wx, wy, float(y_hint) + 0.35)), down, 1.5)
                    if loc is not None:
                        return float(loc.z)
                loc, _, _, _ = ground_bvh.ray_cast(Vector((wx, wy, z_top)), down, 40.0)
                if loc is not None:
                    return float(loc.z)
                loc, _, _, _ = ground_bvh.find_nearest(Vector((wx, wy, float(y_hint) if y_hint is not None else 0.0)))
                return float(loc.z) if loc is not None else 0.0

            ground_fn = _ground_world
        report = check_walk(context, rig, body_of(rig), frames=(a, b), ground=ground_fn,
                            ground_bvh=ground_bvh, **limits)
        if action.get('ne_movement') == 'idle':
            report['codes'] = [c for c in report['codes'] if c != 'ZERO_GAIT_COVERAGE']
        reports.append(report)
    if not reports:
        raise ValueError("Choose a range of at least a tenth of a second")
    rig['ne_status'] = json.dumps(joined(reports))


def joined(reports):
    """One report with the worst of each number, where it is, and all problems."""
    out = dict(reports[0])
    for report in reports[1:]:
        for key, value in report.items():
            if key == 'codes':
                out[key] = [*out[key], *(c for c in value if c not in out[key])]
            elif key == 'strides':
                out[key] += value
            elif not key.endswith('Detail') and value > out[key]:
                out[key] = value
                if key+'Detail' in report:
                    out[key+'Detail'] = report[key+'Detail']
    return out


def update_walk(context, rig, final=False, *, replace=False, live=False, every=False):
    """Preview or bake the chosen movement of a person with the present settings, see `sequence.update`."""
    if rig.get('ne_retarget'):
        scene = context.scene
        rate = scene.render.fps / scene.render.fps_base
        from .retarget import measure_rig_proportions, retarget_walk_action
        depsgraph = context.evaluated_depsgraph_get()
        prof = measure_rig_proportions(rig)
        plan, origin, heading = plan_for(rig, depsgraph=depsgraph)
        anim = rig.animation_data_create()
        track = anim.nla_tracks.get(TRACK)
        if track and (len(track.strips) != 1 or not track.strips[0].action.get('ne_walk')):
            raise ValueError("Restore the generated walk strip")
        if not track and anim.action and not anim.action.get('ne_walk'):
            raise ValueError("Keep the original walk on its own track")
        action = retarget_walk_action(rig, plan, prof, rate=rate, final=final)
        rig.location = origin
        rig.rotation_euler.z = heading + (0.0 if prof.facing_sign > 0.0 else pi)
        if track:
            strip = track.strips[0]
            strip.action = action
            strip.action_slot = action.slots[0]
            strip.action_frame_end = action.frame_range[1]
            strip.frame_end = strip.frame_start + action.frame_range[1] - 1
        else:
            anim.action = action
            anim.action_slot = action.slots[0]
        if scene.get("ne_starter") or final:
            scene.frame_end = round(action.frame_range[1])
        rig['ne_status'] = f"Retargeted ({len(prof.mapping)} bones)" if final else 'Preview'
        rig.update_tag()
        return
    from .sequence import update
    update(context, rig, final=final, replace=replace, live=live, every=every)
    if final:
        check(context, rig)
