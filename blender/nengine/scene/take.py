# SPDX-License-Identifier: GPL-3.0-or-later
"""Sample a procedural NEngine stage into native Blender objects, keys and deforming surfaces."""
from dataclasses import dataclass
from math import isfinite

import bpy
from bpy_extras.anim_utils import action_ensure_channelbag_for_slot
from mathutils import Matrix
import numpy as np

from ..engine.core import three as T
from ..engine.js import undefined
from .rig import C, CONVERT, object_in
from .translated import objects


@dataclass
class Take:
    """One independently editable action. The evaluator receives elapsed seconds."""
    root: object
    evaluate: object
    seconds: float
    title: str = 'Action'

    def __post_init__(self):
        if not callable(self.evaluate) or not isfinite(self.seconds) or self.seconds < 0:
            raise ValueError('Give the take an evaluator and a finite nonnegative duration')


def _curve(block, path, times, values, axis=0, *, step=False):
    """Write sampled keys directly and keep both ends of every still interval."""
    values = np.asarray(values, dtype=np.float32)
    if not np.isfinite(values).all():
        raise ValueError(f'Non-finite samples for {block.name} {path}')
    if len(times) != len(values):
        raise ValueError('Sample counts differ')
    anim = block.animation_data_create()
    if not anim.action:
        act = bpy.data.actions.new(block.name)
        anim.action = act
        anim.action_slot = act.slots.new(block.id_type, block.name)
    bag = action_ensure_channelbag_for_slot(anim.action, anim.action_slot)
    keep = np.ones(len(times), bool)
    keep[1:-1] = (values[1:-1] != values[:-2]) | (values[1:-1] != values[2:])
    curve = bag.fcurves.new(path, index=axis)
    points = curve.keyframe_points
    count = int(keep.sum())
    points.add(count)
    points.foreach_set('co', np.column_stack((np.asarray(times)[keep],values[keep])).astype('f4').ravel())
    mode = bpy.types.Keyframe.bl_rna.properties['interpolation'].enum_items['CONSTANT' if step else 'LINEAR'].value
    points.foreach_set('interpolation', np.full(count, mode, 'i4'))
    curve.update()


def _pose(node):
    if node.matrixAutoUpdate is False:
        return _matrix_pose(node.matrix)
    p, q, s = node.position, node.quaternion, node.scale
    return (p.x, -p.z, p.y, q.w, q.x, -q.z, q.y, s.x, s.z, s.y)


def _matrix_pose(matrix):
    m = np.asarray(matrix.elements).reshape(4, 4).T
    p, q, s = (CONVERT @ Matrix(m.tolist()) @ CONVERT.inverted()).decompose()
    return (*p, *q, *s)


def _place(obj, values, times):
    poses = np.asarray(values, dtype='f4')
    if not np.isfinite(poses).all():
        raise ValueError(f'Non-finite transform for {obj.name}')
    obj.rotation_mode = 'QUATERNION'
    q = poses[:, 3:7]
    q[1:] *= np.cumprod(np.where((q[:-1] * q[1:]).sum(1) < 0, -1, 1))[:, None]
    for name, first, last in [('location', 0, 3), ('rotation_quaternion', 3, 7), ('scale', 7, 10)]:
        setattr(obj, name, poses[0, first:last])
        for i, series in enumerate(poses[:, first:last].T):
            if np.ptp(series) > 1e-7:
                _curve(obj, name, times, series, i)


def _draw_range(obj, starts, ends, times):
    """Animate the inclusive/exclusive triangle range of e.g. a line of handwriting."""
    if min(starts)==max(starts)==0 and min(ends)>=len(obj.data.polygons):
        return
    tree = bpy.data.node_groups.new(obj.name+' • Reveal', 'GeometryNodeTree')
    for direction in ('INPUT', 'OUTPUT'):
        tree.interface.new_socket(name='Geometry', in_out=direction, socket_type='NodeSocketGeometry')
    nodes, link = tree.nodes, tree.links.new
    source, result = nodes.new('NodeGroupInput'), nodes.new('NodeGroupOutput')
    index = nodes.new('GeometryNodeInputIndex')
    delete = nodes.new('GeometryNodeDeleteGeometry')
    delete.domain = 'FACE'
    compare = nodes.new('FunctionNodeBooleanMath')
    compare.operation = 'OR'
    for i, (op, values) in enumerate([('LESS_THAN', starts), ('GREATER_EQUAL', ends)]):
        test = nodes.new('FunctionNodeCompare')
        test.data_type, test.operation = 'INT', op
        a, b = [socket for socket in test.inputs if socket.enabled and socket.type=='INT'][:2]
        link(index.outputs[0], a)
        b.default_value = values[0]
        if min(values) != max(values):
            _curve(tree, b.path_from_id('default_value'), times, values, step=True)
        link(test.outputs[0], compare.inputs[i])
        test.location = (-280, -100-i*200)
    link(source.outputs[0], delete.inputs['Geometry'])
    link(compare.outputs[0], delete.inputs['Selection'])
    link(delete.outputs[0], result.inputs[0])
    source.location, index.location = (-480, 120), (-480, -150)
    compare.location, delete.location, result.location = (-60, -100), (170, 120), (390, 120)
    modifier = obj.modifiers.new('Reveal', 'NODES')
    modifier.node_group = tree
    obj.modifiers.move(len(obj.modifiers)-1, 0)


class _Surface:
    """Record only new vertex states. The relative keys are local to this mesh."""
    def __init__(self, obj, part):
        self.obj, self.part = obj, part
        self.source = np.asarray(part.geometry.attributes.position.array).copy()
        self.index = None if not part.geometry.index else np.asarray(part.geometry.index.array).copy()
        self.states = [(0, None)]
        self.starts, self.ends, self.hidden = [], [], []
        self.volumes = [] if getattr(part.userData, 'neVolumeMl', undefined) is not undefined else None

    def read(self, i, visible):
        geometry = self.part.geometry
        points = np.asarray(geometry.attributes.position.array)
        if (self.index is None) != (not geometry.index) or (
                self.index is not None and not np.array_equal(self.index, geometry.index.array)):
            raise ValueError(f'Topology changed on {self.obj.name}. Split the take at the change')
        if points.shape != self.source.shape or not np.isfinite(points).all():
            raise ValueError(f'Invalid vertex track on {self.obj.name}')
        draw = geometry.drawRange
        self.starts.append(max(0, int(draw.start)//3))
        n = len(self.obj.data.polygons)
        end = min(n, int(draw.start + draw.count)//3) if isfinite(draw.count) else n
        self.ends.append(max(0, end))
        self.hidden.append(not visible)
        if self.volumes is not None:
            self.volumes.append(self.part.userData.neVolumeMl)
        if not np.array_equal(points, self.source):
            if not self.obj.data.shape_keys:
                self.obj.shape_key_add(name='Basis', from_mix=False)
            block = self.obj.shape_key_add(name=f'Pose {i:04d}', from_mix=False)
            coords = np.asarray(points.reshape(-1,3) @ C.T, dtype='f4', order='C')
            block.data.foreach_set('co', coords.ravel())
            self.states.append((i, block))
            self.source[:] = points

    def finish(self, times):
        obj = self.obj
        if self.volumes:
            obj['ne_volume_ml'] = float(self.volumes[0])
            _curve(obj, '["ne_volume_ml"]', times, self.volumes)
        for path in ('hide_render', 'hide_viewport'):
            setattr(obj, path, self.hidden[0])
            if any(self.hidden) and not all(self.hidden):
                _curve(obj, path, times, self.hidden, step=True)
        _draw_range(obj, self.starts, self.ends, times)
        for k, (i, key) in enumerate(self.states[1:], 2):
            frames = [times[i-1], times[i]]
            values = [0, 1]
            if k < len(self.states):
                j = self.states[k][0]
                if j-i>1:
                    frames.append(times[j-1])
                    values.append(1)
                frames.append(times[j])
                values.append(0)
            _curve(obj.data.shape_keys, key.path_from_id('value'), frames, values)


def _paths(root):
    found = []
    root.traverse(lambda obj, *_: found.append(obj))
    return found


def bake_take(take, *, scene=None, collection=None, start=None, location=None, fps=None, step=1,
              first_second=0, last_second=None, progress=None):
    """Create a self-contained collection. Sample source transforms in metres, with Blender Z up.

    The stage must have stable node membership and topology. Split a shot at a change of topology.
    Half-frame, frame and coarser preview intervals are supported. The end pose is always keyed.
    """
    scene = scene or bpy.context.scene
    rate = float(fps or scene.render.fps/scene.render.fps_base)
    until = take.seconds if last_second is None else float(last_second)
    if not 0 <= first_second <= until <= take.seconds or not 0 < step <= 60 or not 0 < rate <= 1000:
        raise ValueError('Choose a valid interval, frame rate and sample spacing')
    start = scene.frame_current if start is None else start
    duration = (until-first_second)*rate
    if abs(duration-round(duration)) < 1e-6:
        duration = round(duration)
    frames = np.append(np.arange(0, duration, step, dtype=float), duration)
    times = frames+start
    target = collection or scene.collection
    root = take.root
    take.evaluate(first_second)
    root.updateMatrixWorld(True)
    nodes = _paths(root)
    hierarchy = [(part, part.parent) for part in nodes]
    result = bpy.data.collections.new(take.title)
    result['ne_duration'] = float(duration)
    result['ne_start'] = float(start)
    origin = object_in(result, take.title, None)
    origin.empty_display_type = 'PLAIN_AXES'
    origin.empty_display_size = 0.25
    origin.location = location if location is not None else scene.cursor.location
    origin['ne_take'] = True
    try:
        pairs = []
        objects(root, result, include_hidden=True, pairs=pairs)
        mesh_of = {id(item): obj for obj,item in pairs}
        mapped, channels, surfaces, instances = {}, {}, {}, []
        for part, parent in hierarchy:
            key = id(part)
            parent_obj = mapped.get(id(parent), origin)
            obj = mesh_of.get(key)
            if obj is not None and getattr(part,'isInstancedMesh',False):
                holder = object_in(result, part.name or 'Instances', None)
                count = int(part.count)
                if count < 1:
                    raise ValueError('An instanced object requires a fixed positive count')
                group = [obj] + [obj.copy() for _ in range(1,count)]
                for j, instance in enumerate(group):
                    if j:
                        result.objects.link(instance)
                    instance.parent = holder
                instances.append((part, group, [[] for _ in group]))
                surfaces[key] = _Surface(obj, part)
                obj = holder
            elif obj is not None:
                surfaces[key] = _Surface(obj, part)
            else:
                obj = object_in(result, part.name or 'Transform', None)
            if obj.type == 'EMPTY':
                obj.empty_display_size = 0.025
            obj.parent = parent_obj
            mapped[key] = obj
            channels[key] = []
        matrix = T.Matrix4()
        for i, frame in enumerate(frames):
            if i:
                take.evaluate(min(until, first_second+float(frame)/rate))
                root.updateMatrixWorld(True)
            if len(_paths(root)) != len(nodes):
                raise ValueError('The number of parts changed. Keep hidden parts in the stage throughout the take')
            shown = {}
            for part,parent in hierarchy:
                if part.parent is not parent:
                    raise ValueError('The parent of a part changed. Use a world-space constraint')
                key = id(part)
                shown[key] = shown.get(id(parent), True) and bool(part.visible)
                channels[key].append(_pose(part))
                if key in surfaces:
                    surfaces[key].read(i, shown[key])
            for part,group,tracks in instances:
                if int(part.count) != len(group):
                    raise ValueError('Instance count changed during the take')
                for j,track in enumerate(tracks):
                    part.getMatrixAt(j, matrix)
                    track.append(_matrix_pose(matrix))
            if progress:
                progress(i+1, len(frames))
        for key,obj in mapped.items():
            _place(obj, channels[key], times)
        for surface in surfaces.values():
            surface.finish(times)
        for part,group,tracks in instances:
            for obj,track in zip(group,tracks):
                _place(obj,track,times)
                if obj is not group[0]:
                    hide = surfaces[id(part)].hidden
                    obj.hide_viewport = obj.hide_render = hide[0]
                    if any(hide) and not all(hide):
                        for path in ('hide_viewport', 'hide_render'):
                            _curve(obj,path,times,hide,step=True)
        target.children.link(result)
        return result
    except Exception:
        for obj in list(result.objects):
            bpy.data.objects.remove(obj,do_unlink=True)
        bpy.data.collections.remove(result)
        raise
