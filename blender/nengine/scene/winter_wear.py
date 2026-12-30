# SPDX-License-Identifier: GPL-3.0-or-later
"""Winter accessories for NEngine armatures, in the 1.72 m Blender bind space."""
from math import cos, pi, sin, tau
from random import Random

import bmesh
import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
import numpy as np

from ..engine.characters.figures import HAND_PRESETS
from ..solver.gait import SCALE
from ..solver.grips import bar_grip
from .rig import CONVERT, material, object_in
from .translated import rest_pose


class _Sew:
    def __init__(self):
        self.vertices, self.faces, self.slots = [], [], []

    def loft(self, rows, slot=0, loop=False, caps=True):
        start, n = len(self.vertices), len(rows[0])
        self.vertices.extend(p for row in rows for p in row)
        last = start + (len(rows)-1)*n
        count = len(self.faces)
        for a in range(start, last + int(loop), n):
            b = start if a == last else a+n
            for i in range(n):
                j = (i+1) % n
                self.faces.append((a+i, a+j, b+j, b+i))
        if caps and not loop:
            self.faces.extend((tuple(reversed(range(start, start+n))), tuple(range(last, last+n))))
        self.slots.extend([slot]*(len(self.faces)-count))

    def rod(self, a, b, radius, slot):
        axis = (Vector(b)-Vector(a)).to_track_quat('Z', 'Y')
        offsets = [axis @ Vector((radius*cos(i*pi/5), radius*sin(i*pi/5), 0)) for i in range(10)]
        self.loft([[Vector(p)+v for v in offsets] for p in (a, b)], slot)

    def finish(self, rig, name, mats, pivot, bone='thoracic'):
        data = bpy.data.meshes.new(name)
        for mat in mats:
            data.materials.append(mat)
        data.from_pydata(self.vertices, [], self.faces)
        data.polygons.foreach_set('material_index', self.slots)
        bm = bmesh.new()
        bm.from_mesh(data)
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        bm.to_mesh(data)
        bm.free()
        data.shade_smooth()
        obj = object_in(rig.users_collection[0], name, data)
        _pin(obj, rig, bone, pivot)
        return obj


def _pin(obj, rig, name, pivot):
    bone = rig.data.bones[name]
    obj.parent, obj.parent_type, obj.parent_bone = rig, 'BONE', name
    tail = bone.matrix_local @ Matrix.Translation((0, bone.length, 0))
    obj.matrix_parent_inverse = tail.inverted() @ pivot


def _scarf(rig, out, style, rng, neck, depth):
    colour = rng.choice(((.32, .034, .025), (.03, .15, .175), (.54, .31, .11), (.155, .064, .12)))
    mats = [material('Wool', tuple(c*k for c in colour), .92) for k in (1, .76)]
    wind, phase = rng.choice((-1, 1)), rng.uniform(0, tau)
    collar = _Sew()
    for layer in range(2):
        rows = []
        for i in range(48):
            a = tau*i/48
            z = .023 + .034*layer - .021*cos(a) + wind*(2*layer-1)*.011*sin(a)
            r = .129 - layer*.007 + .005*sin(3*a+phase)
            row = []
            for j in range(16):
                t = tau*j/16
                radius = r + .018*cos(t) + .002*sin(5*t+2*a)
                row.append((radius*sin(a), -radius*cos(a)-.009, z+.022*sin(t)))
            rows.append(row)
        collar.loft(rows, 1-layer, loop=True)
    out['scarf'] = collar.finish(rig, 'Scarf', mats, Matrix.Translation((0, 0, neck)))
    if style == 'wrap':
        return
    cloth = _Sew()
    length = {'long': .29, 'double': .27, 'tucked': .144}[style]*rng.uniform(.92, 1.08)
    for layer in range(1 + (style == 'double')):
        def edge(t, u, back):
            x = wind*(.047-.142*layer)*sin(1.64*t) + u*(.035+.021*sin(2*t))
            y = -(.024+.012*sin(pi*t))*(1-(1-t)**5) + .006*sin(6*u+phase+2*t)
            z = -length*t*(1-.25*layer) + .012*u*wind*t + .004*t*sin(6*u+phase)
            return x, y+.017*layer+back, z

        rows = []
        for i in range(19):
            row = [edge(i/18, j/5-1, 0) for j in range(11)]
            rows.append(row+[edge(i/18, j/5-1, .011) for j in reversed(range(11))])
        cloth.loft(rows, layer)
        if style != 'tucked':
            for j in range(9):
                x, y, z = edge(1, (j-4)/4.5, .005)
                cloth.rod((x, y, z+.004), (x+.005*sin(j), y-.004, z-rng.uniform(.018, .033)), .003, j%2)
    pivot = Matrix.Translation((wind*.025, -max(.149, depth+.006), neck+.006))
    out['tails'] = cloth.finish(rig, 'Scarf ends', mats, pivot)


def _bag(rig, out, style, rng, hip, neck, depth, width, coat):
    rear = style == 'messenger'
    side = 1 if rear else -1
    half = rng.uniform(.142, .165) if rear else rng.uniform(.097, .112)
    height = half * (1.44 if rear else 1.57)
    shade = rng.choice(((.152, .067, .031), (.072, .044, .027), (.048, .049, .066)))
    mats = [material('Leather', shade, .59),
            material('Facing', tuple(c*1.48 for c in shade), .5),
            material('Brass', (.59, .32, .094), .31)]
    centre = Vector((.025 if rear else .069, side*(depth+.044), hip+(.132 if rear else .028)))
    pivot = Matrix.Translation(centre) @ Matrix.Rotation(.25 if rear else .045, 4, 'Y')
    bag = _Sew()

    def rounded(x):
        return np.sign(x)*abs(x)**(.39 if rear else .62)

    for flap in (False, True):
        rows = []
        for t, taper in ((0, .84), (.05, .97), (.19, 1), (.58, .99), (.82, .94), (.96, .79), (1, .53)):
            row = []
            for i in range(32):
                a = tau*i/32
                u = rounded(cos(a))
                x = half*u*(1-(1-taper)*(.35 if rear else 1))
                y = .037+.009*rounded(sin(a)) if flap else (.031+.006*sin(pi*t))*rounded(sin(a))
                y += .004*sin(5*u+3*t) - .008*u*u
                z = -height*t*(.54 if flap else 1) - .009*(1-u*u)*(1-t)
                row.append((x, side*y, z))
            rows.append(row)
        bag.loft(rows, int(flap))
    for u in ((-.56, .56) if rear else (0,)):
        x = u*half
        bag.rod((x, side*.038, -height*.45), (x, side*.04, -height*.68), .012, 0)
        bag.rod((x, side*.045, -height*.58), (x, side*.057, -height*.58), .009, 2)
    anchors = []
    for x in (-.82*half, .82*half):
        bag.rod((x, 0, -.025), (x, 0, .007), .012, 2)
        anchors.append(pivot @ Vector((x, 0, 0)))
    out['bag'] = bag.finish(rig, style.title(), mats, pivot)

    # The pivot's X axis runs through both eyelets. Swing leaves both ends pinned.
    a, b = anchors
    d, w = depth+.018, width+.019
    knots = [a, (-.105, side*d, neck-.17), (-.149, side*.89*d, neck-.046),
             (-.153, side*.52*d, neck+.021), (-.151, 0, neck+.049),
             (-.149, -side*.58*d, neck+.023), (-.13, -side*.89*d, neck-.039),
             (-.036, -side*d, neck-.124), (.105, -side*d, neck-.21),
             (.85*w, -side*.73*d, neck-.297), (w, 0, hip+.118),
             (.91*w, side*.76*d, b.z+.034), b]
    path = []
    knots = [Vector(p) for p in knots]
    for i in range(len(knots)-1):
        p, q = knots[i:i+2]
        v, u = (q-knots[max(0, i-1)])/2, (knots[min(len(knots)-1, i+2)]-p)/2
        for t in (0, .25, .5, .75):
            path.append(p+(q-p)*(t*t*(3-2*t))+t*(1-t)*((1-t)*v-t*u))
    path.append(b)
    # Ease off the fabric near the brass eyelets. Follow the shoulder and
    # flank of the bound coat, including the taper below the ribs.
    if coat:
        for i, p in enumerate(path):
            surface, _, _, distance = coat.find_nearest(p)
            weight = min(1, i/6, (len(path)-1-i)/6)
            spacing = .005 if 36 <= i <= 44 else .014
            if distance > spacing:
                path[i] = p.lerp(surface, weight*(1-spacing/distance))
    rows = []
    for i, p in enumerate(path):
        tangent = path[min(i+1, len(path)-1)]-path[max(i-1, 0)]
        normal = Vector((.56*p.x, p.y, 2*max(0, p.z-neck+.047))).normalized()
        if 37 <= i <= 43:
            if i == 37:
                # Turn the strip edge-on under the arm. Extra sections let the
                # leather follow the ribs where the sleeve leaves little room.
                for y in np.linspace(-.058, .058, 17):
                    rows.append([Vector((p.x+v*.00045, side*y, hip+.116+side*u*.012))
                                 for u, v in ((-1,-1), (1,-1), (1,1), (-1,1))])
            continue
        across = normal.cross(tangent).normalized()*(.019 if rear else .014)
        thickness = .002 if 36 <= i <= 44 else .004
        rows.append([p+x*across+y*thickness*normal for x, y in ((-1,-1), (1,-1), (1,1), (-1,1))])
    strap = _Sew()
    strap.loft(rows)
    for row in rows[27:30:2]:
        strap.rod(row[2], row[3], .003, 2)
    out['strap'] = strap.finish(rig, 'Shoulder strap', mats, Matrix.Identity(4))


def _hold(rig, side, rest, angles):
    """Pose just the carrying arm. Muting the constraints restores its action."""
    from ..solver.hands import hand_joints
    from ..solver.rig import limb, matrix, two_bone

    sign = 1 if side == 'L' else -1
    base, bend, wrist = (rest[key+side][:3, 3] for key in ('upper', 'forearm', 'wrist'))
    # Thumb up, palm inward. Keep the forearm outside the coat and bag.
    orientation = np.array(((0, sign, 0), (-sign, 0, 0), (0, 0, 1)))
    goal = base + (sign*.085, -.14, .347)
    elbow, tip = two_bone(base, goal, np.linalg.norm(bend-base), np.linalg.norm(wrist-bend),
                          np.array((sign*.36, -1, -.25)))
    pose = {}
    limb(pose, side, ('upper', 'forearm', 'shoulder', 'elbow'), base, elbow, tip)
    hand = matrix(tip, orientation)
    pose['wrist'+side] = pose['hand'+side] = hand
    pose.update(hand_joints(hand, side, sign, angles))
    for name in sorted(pose.keys() & rest.keys()):
        bone = rig.data.bones[name]
        control = object_in(rig.users_collection[0], 'Umbrella '+name, None)
        control.empty_display_size = .009
        transform = CONVERT @ Matrix(pose[name]) @ Matrix(rest[name]).inverted() @ CONVERT.inverted()
        _pin(control, rig, 'thoracic', transform @ bone.matrix_local)
        constraint = rig.pose.bones[name].constraints.new('COPY_TRANSFORMS')
        constraint.name = 'Umbrella grip'
        constraint.target = control


def _umbrella(rig, out, side, rng, pose_arm):
    rest = rest_pose(rig)
    name = 'hand'+side
    handle_radius, bottom, top = .016, -.095, .083
    if pose_arm:
        centre, angles = bar_grip(handle_radius, top-bottom)
        _hold(rig, side, rest, angles)
    else:
        centre = Vector(HAND_PRESETS.handle_grip.grasp)*SCALE
    pivot = CONVERT @ Matrix(rest[name]) @ Matrix.Translation(Vector(centre))
    grip = object_in(rig.users_collection[0], 'Palm contact', None)
    grip.empty_display_size = .015
    _pin(grip, rig, name, pivot)
    out['grip'] = grip
    fabric = rng.choice(((.025, .05, .08), (.18, .034, .046), (.035, .088, .065)))
    mats = [material('Canopy', fabric, .67), material('Frame', (.12, .135, .14), .34),
            material('Bent wood', (.125, .056, .029), .43)]
    shade = _Sew()
    crown, radius = .856, .55
    shade.rod((0, 0, .066), (0, 0, crown+.044), .009, 1)
    shade.rod((0, 0, bottom), (0, 0, top), handle_radius, 2)
    hook = [(0, .042*(1-cos(t)), bottom-.042*sin(t)) for t in np.linspace(0, pi, 15)]
    for a, b in zip(hook, hook[1:]):
        shade.rod(a, b, .015, 2)
    rows = []
    for t in np.linspace(.01, 1, 10):
        row = []
        for j in range(60):
            a = tau*j/60
            sag = sin(5*a)**2
            r = radius*t*(1-.033*t*sag)
            row.append((r*cos(a), r*sin(a), crown-.207*t*t+.017*sag*t))
        rows.append(row)
    shade.loft(rows, caps=False)
    for i in range(0, 60, 6):
        for a, b in zip(rows, rows[1:]):
            shade.rod(a[i], b[i], .003, 1)
        shade.rod((0, 0, crown-.22), rows[5][i], .003, 1)
    obj = shade.finish(rig, 'Umbrella', mats, Matrix.Identity(4))
    obj.parent = None
    obj.matrix_parent_inverse = Matrix.Identity(4)
    obj.constraints.new('COPY_LOCATION').target = grip
    obj.constraints.new('COPY_SCALE').target = rig
    out['umbrella'] = obj


def _animate(rig, out, start, end, style):
    scene = bpy.context.scene
    frame, fraction = scene.frame_current, scene.frame_subframe
    stride, thigh = [], []
    try:
        for f in range(start, end+1):
            scene.frame_set(f)
            bones = rig.pose.bones
            chest = bones['thoracic']
            local = chest.bone.matrix_local @ chest.matrix.inverted()
            stride.append((local.to_3x3() @ (bones['ankleL'].head-bones['ankleR'].head)).y)
            thigh.append(max(-(local @ bones['shin'+s].head).y for s in 'LR'))
        fps = scene.render.fps/scene.render.fps_base
        times = np.arange(len(stride))/fps
        delayed = np.interp(times-.116, times, stride)
        smooth = np.convolve(np.pad(delayed, 2, mode='edge'), np.array([1, 4, 6, 4, 1])/16, 'valid')
        for i, gait in enumerate(np.tanh(smooth*2)):
            if 'tails' in out:
                tails = out['tails']
                tails.rotation_euler = (-.028*abs(gait), .085*gait, 0)
                tails.keyframe_insert('rotation_euler', frame=start+i)
            if 'bag' in out:
                bag = out['bag']
                direction = 1 if style == 'messenger' else -1
                lift = 0 if direction > 0 else min(.32, max(0, thigh[i]-.115)*1.65)
                bag.rotation_euler.x = direction*(.037+.033*gait+lift)
                bag.keyframe_insert('rotation_euler', index=0, frame=start+i)
    finally:
        scene.frame_set(frame, subframe=fraction)


def _face_ranges(body):
    parts = body.data.get('ne_parts', {})
    hidden = {'eye', 'eyes', 'eyel', 'eyer', 'nose', 'nostril', 'pupil', 'iris'}
    return [(a, n) for name, (a, n) in parts.items() if hidden.intersection(name.lower().split('.'))]


def _neutral(body):
    ranges = _face_ranges(body)
    if not ranges:
        return
    # The movement fitter treats every vertex group as a bone. Mask by part index instead.
    tree = bpy.data.node_groups.new('Neutral face', 'GeometryNodeTree')
    for direction in ('INPUT', 'OUTPUT'):
        tree.interface.new_socket(name='Geometry', in_out=direction, socket_type='NodeSocketGeometry')
    nodes, link = tree.nodes, tree.links.new
    geometry = nodes.new('NodeGroupInput').outputs[0]
    index = nodes.new('GeometryNodeInputIndex').outputs[0]
    selection = None
    for a, n in ranges:
        compare = nodes.new('ShaderNodeMath')
        compare.operation = 'COMPARE'
        link(index, compare.inputs[0])
        compare.inputs[1].default_value = a+(n-1)/2
        compare.inputs[2].default_value = n/2
        if selection is None:
            selection = compare.outputs[0]
        else:
            combine = nodes.new('FunctionNodeBooleanMath')
            combine.operation = 'OR'
            link(selection, combine.inputs[0])
            link(compare.outputs[0], combine.inputs[1])
            selection = combine.outputs[0]
    mask = nodes.new('GeometryNodeDeleteGeometry')
    mask.domain = 'POINT'
    link(geometry, mask.inputs['Geometry'])
    link(selection, mask.inputs['Selection'])
    link(mask.outputs[0], nodes.new('NodeGroupOutput').inputs[0])
    body.modifiers.new('Neutral face', 'NODES').node_group = tree


def attach_winter_wear(rig, *, scarf=None, bag=None, umbrella=None, seed=0, start=None, end=None,
                       neutral_face=False, pose_arm=True):
    """Attach to an NEngine rig after movement. Pass inclusive frame bounds to bake secondary motion.

    Choose wrap, tucked, long or double for scarf, saddle or messenger for bag, and L or R
    for umbrella. Set pose_arm=False to preserve a pre-posed carrying arm.
    """
    if scarf not in (None, 'wrap', 'tucked', 'long', 'double') or bag not in (None, 'saddle', 'messenger'):
        raise ValueError('Unknown scarf or bag style')
    if umbrella not in (None, 'L', 'R'):
        raise ValueError('Choose L or R for the umbrella')
    if (start, end) != (None, None) and (not isinstance(start, int) or not isinstance(end, int) or end < start):
        raise ValueError('Provide both start and end in ascending order')
    if getattr(rig, 'type', None) != 'ARMATURE' or 'ne_rest' not in rig.data:
        raise ValueError('Expected an NEngine armature')
    body = next((o for o in rig.children if o.get('ne_body')), None)
    depth, width, coat = .139, .186, None
    if body:
        if umbrella and pose_arm and not body.vertex_groups:
            raise ValueError('Apply a movement to bind the body before posing the umbrella arm')
        parts = body.data.get('ne_parts', {})
        if 'garment' in parts:
            first, count = parts['garment']
            vertices = body.data.vertices[first:first+count]
            coords = np.array([v.co[:] for v in vertices])
            waist = rig.data.bones['hips'].head_local.z
            torso = coords[coords[:, 2] > waist-.075]
            if len(torso):
                width, depth = np.max(np.abs(torso[:, :2]), axis=0)
            if bag:
                faces = [tuple(i-first for i in p.vertices) for p in body.data.polygons
                         if first <= p.vertices[0] < first+count]
                if faces:
                    coat = BVHTree.FromPolygons(coords, faces)
    out = {}
    rng = Random(seed)
    hip, neck = (rig.data.bones[n].head_local.z for n in ('hips', 'cervical'))
    if scarf:
        _scarf(rig, out, scarf, rng, neck, depth)
    if bag:
        _bag(rig, out, bag, rng, hip, neck, depth, width, coat)
    if umbrella:
        _umbrella(rig, out, umbrella, rng, pose_arm)
    if start is not None and ('bag' in out or 'tails' in out):
        _animate(rig, out, start, end, bag)
    bpy.context.view_layer.update()
    if body and (bag or scarf) and 'garment' in parts:
        from .wear_fit import fit_layers
        fit_layers(rig, body, out, bag, start, end)
    if body and neutral_face:
        _neutral(body)
    bpy.context.view_layer.update()
    return out
