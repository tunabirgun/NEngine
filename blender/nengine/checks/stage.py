# SPDX-License-Identifier: GPL-3.0-or-later
"""The open scene as the engine sees it, so that the engine's own gates judge what Blender shows.

A person of the engine is built again from its look. In every frame its joints follow the bones and its points the
body in Blender, so changes made by hand are judged too. Every other mesh becomes a thing of the engine.
"""
from array import array
import json

import bpy
from mathutils import Matrix
import numpy as np

from ..job import Refused
from ..engine.characters import hand_model, index as M
from ..engine.core import three as T
from ..engine.core.atelier import createAtelier
from ..engine.js import Float32Array
from ..scene import figure as F
from ..scene.movements import _engine
from ..scene.rig import CONVERT
from ..scene.translated import FINGERS, SPINE, bound, size
from .geometry import world_points
from .motion import _Instancers, _collection_paths, _generates, _instance_id, _instance_sources, _render_members

BACK = np.array(CONVERT.inverted())
FORTH = np.array(CONVERT)
LINKS = 'thigh', 'upper'


def _world(node):
    return np.array(node.matrixWorld.elements).reshape(4, 4).T


def _points(mesh):
    out = np.empty(3*len(mesh.vertices), 'f')
    mesh.vertices.foreach_get('co', out)
    return out.reshape(-1, 3)


def finger_angles(turns):
    """The 21 joint angles of `HAND_JOINTS` from the frames of the 15 finger parts in a right hand, as (root, y, z).

    The way back of `solveDigitFrame`.
    """
    angles = np.zeros(21)
    last = 4  # the little finger moves most with the arch of the palm
    root, home = turns[3*last][0], np.array(hand_model.HAND_FORM.roots).reshape(5, 3)[last]
    pivot = np.array([hand_model.ARCH_Y, hand_model.ARCH_Z])
    (y, z), (y0, z0) = root[1:]-pivot, home[1:]-pivot
    angles[20] = np.arctan2(y0*z-z0*y, y0*y+z0*z)/hand_model.ARCH_SHARE[last-1]
    for digit in range(5):
        (_, y, z), *rest = turns[3*digit:3*digit+3]
        at = 4*digit
        if digit == 0:
            angles[:2] = hand_model.AZ-np.arctan2(z[0], z[2]), np.arcsin(np.clip(-z[1], -1, 1))-hand_model.EL
        else:
            bend = angles[20]*hand_model.ARCH_SHARE[digit-1]
            c, s = np.cos(bend), np.sin(bend)
            ray = np.array(hand_model.RAY[digit-1]).reshape(3, 3) @ np.array(((1, 0, 0), (0, c, s), (0, -s, c)))
            x = ray @ np.cross(y, z)
            angles[at] = np.arctan2(-ray[1] @ z, ray[1] @ y)
            angles[at+1] = np.arctan2(-x[2], x[0])*(1 if digit < 3 else -1)
        for k, (_, _, on) in enumerate(rest, 2):
            angles[at+k] = np.arctan2(-y @ on, z @ on)
            _, y, z = rest[k-2]
    return angles


class Person:
    """A person of Blender as a figure of the engine."""

    def __init__(self, K, root, rig):
        look = json.loads(rig['ne_look'])
        self.rig, self.figure = rig, M.createFigure(K, root, _engine({**look, 'name': rig.name}))
        self.meshes, _, points = F.standing(self.figure)
        body = F.body_of(rig)
        if body is None or len(body.data.vertices) != len(points):
            raise Refused(f'The body of {rig.name} was edited or made by another version of NEngine, so it cannot be checked.')
        self.body, self.count, figure = body, len(points), self.figure
        self.nodes = [(n, getattr(figure, n)) for n in SPINE]
        for side, leg, arm in zip('RL', figure.legs, figure.arms):
            self.nodes += [('thigh'+side, leg.start), ('hip'+side, leg.shoulder), ('knee'+side, leg.joint), ('ankle'+side, leg.end),
                           ('toe'+side, leg.toePivot), ('upper'+side, arm.start), ('shoulder'+side, arm.shoulder),
                           ('elbow'+side, arm.joint), ('wrist'+side, arm.end), ('hand'+side, arm.rig.root)]
        lost = [n for n in bound(rig) if n not in rig.data.bones]
        if lost:
            raise Refused(f'{rig.name} cannot be checked, because bones were renamed or deleted: {", ".join(lost[:3])}.')
        self.rest = {n: np.array(rig.data.bones[n].matrix_local.inverted()) @ FORTH @ m for n, m in bound(rig).items()}

    def follow(self, graph):
        rig, body = self.rig.evaluated_get(graph), self.body.evaluated_get(graph)
        base = BACK @ np.array(rig.matrix_world)
        world = {n: base @ np.array(rig.pose.bones[n].matrix) @ m for n, m in self.rest.items()}
        self.figure.root.scale.setScalar(float(np.cbrt(np.linalg.det(base[:3, :3]))/size(self.figure)))  # a user may scale a person
        for name, node in self.nodes:
            at, turn, _ = Matrix(np.linalg.solve(_world(node.parent), world[name]).tolist()).decompose()
            node.position.set(*at)
            if name[:-1] not in LINKS:  # the engine lets a limb spin about its length, its bone does not
                node.quaternion.set(turn.x, turn.y, turn.z, turn.w)
            node.updateWorldMatrix(False, True)
        self._remember(world)
        points, there, first = _points(body.data), BACK @ np.array(body.matrix_world), 0
        if len(points) != self.count:
            raise Refused(f'{self.body.name} has a modifier that changes the number of its points. Switch it off for the check.')
        points = world_points(points, there)
        for mesh, _ in self.meshes:
            place, there = np.linalg.inv(_world(mesh)), mesh.geometry.attributes.position
            own = points[first:first+int(there.count)]
            first += len(own)
            np.frombuffer(there.array, 'f')[:] = world_points(own, place).ravel()
            there.needsUpdate = True
            mesh.geometry.boundingBox = mesh.geometry.boundingSphere = None

    def _remember(self, world):
        """What the gates read from the pose and not from the joints."""
        figure = self.figure
        heading = [np.arctan2(m[0, 2], m[2, 2]) for m in (world['root'], world['hips'])]
        figure.pose.root.yaw, figure.pose.hips.yaw = float(heading[0]), float(heading[1]-heading[0])
        for hand, (side, state) in enumerate(zip('RL', figure.state.hands)):
            for name, at in (('shoulder', state.shoulder), ('elbow', state.elbow), ('wrist', state.wrist)):
                at.set(*world[name+side][:3, 3].tolist())
            rig = figure.arms[hand].rig
            if rig.articulated:
                flip = np.array((-rig.side, 1, 1))
                own = [np.linalg.solve(_world(rig.root), world[f'hand{side}_{f}']) for f in FINGERS]
                unit = [(p[:3, 3]*flip, p[:3, 1]/np.linalg.norm(p[:3, 1])*flip, p[:3, 2]/np.linalg.norm(p[:3, 2])*flip) for p in own]
                rig.joints.set(finger_angles(unit).tolist())
                hand_model.solveHandFrame(rig.joints, rig.frame)


class Thing:
    """A mesh of Blender as a mesh of the engine."""

    def __init__(self, root, name, material):
        self.mesh = T.Mesh(T.BufferGeometry(), material)
        self.mesh.name, self.mesh.matrixAutoUpdate = name, False
        root.add(self.mesh)

    def shape(self, mesh):
        mesh.calc_loop_triangles()
        corners = np.empty(3*len(mesh.loop_triangles), 'i')
        mesh.loop_triangles.foreach_get('vertices', corners)
        g = self.mesh.geometry
        g.setAttribute('position', T.BufferAttribute(Float32Array(array('f', _points(mesh).tobytes())), 3))
        g.setIndex(corners.tolist())
        g.boundingBox = g.boundingSphere = None

    def place(self, matrix):
        self.mesh.matrix.elements[:] = (BACK @ np.array(matrix)).T.ravel().tolist()


def _drawn(row, graph, collections, members, owners):
    """Return the stable placement key while the evaluated row is still valid."""
    source = row.object.original
    if not row.is_instance:
        return source.name if source in members and not row.object.hide_render else None
    parent = row.parent.original if row.parent else None
    if parent and (parent not in members or row.parent.hide_render):
        return None
    key = _instance_id(row)
    if parent and parent.instance_type == 'COLLECTION' and parent.instance_collection:
        if parent not in collections:
            group = parent.instance_collection
            members_by_source = _instance_sources(group)
            drivers = [(parent, *chain, part) for part, chains in members_by_source.items()
                       if _generates(part) for chain in chains]
            collections[parent] = members_by_source, _instance_sources(group, viewport=True), drivers
        paths, viewport, drivers = collections[parent]
        direct = [(parent, *chain, source) for chain in paths.get(source, ())]
        routes, _ = _collection_paths(key, direct, drivers, viewport.get(source, ()), owners)
        if routes is None:
            raise Refused(f'Cannot identify which collection places {source.name}.')
        visible = {all(not node.evaluated_get(graph).hide_render for node in route) for route in routes}
        if len(visible) > 1:
            raise Refused(f'Conflicting collection visibility for {source.name}.')
        return key if True in visible else None
    if row.object.hide_render and not (row.particle_system or (parent and _generates(parent))):
        return None
    return key


class Stage:
    """`show(frame)` sets the frame in Blender and hands everything that can be rendered over to the engine."""

    def __init__(self, scene):
        self.scene, self.root = scene, T.Group()
        self.K, self.things, self.looks = createAtelier(), {}, {}
        self.people = [Person(self.K, self.root, o) for o in scene.objects if o.get('ne_look') and not o.hide_render]
        self.bodies = {p.body.name for p in self.people}

    def show(self, frame):
        whole = int(np.floor(frame))
        self.scene.frame_set(whole, subframe=frame-whole)
        graph = bpy.context.evaluated_depsgraph_get()
        moved = {u.id.original.name for u in graph.updates if isinstance(u.id, bpy.types.Object) and u.is_updated_geometry}
        for person in self.people:
            person.follow(graph)
        seen = set()
        collections = {}
        owners = _Instancers()
        members = _render_members(bpy.context.view_layer)
        for one in graph.object_instances:
            if one.is_instance:
                owners.remember(one)
            obj = one.object
            if obj.type != 'MESH' or obj.name in self.bodies or not one.show_self or not len(obj.data.polygons):
                continue
            key = _drawn(one, graph, collections, members, owners)
            if key is None:
                continue
            seen.add(key)
            thing, new = self.things.get(key), False
            if thing is None:
                thing, new = Thing(self.root, obj.name, T.MeshStandardMaterial()), True
                self.things[key] = thing
            if new or obj.original.name in moved:
                thing.shape(obj.data)
            thing.place(one.matrix_world)
        for key, thing in self.things.items():
            thing.mesh.visible = key in seen
        self.root.updateMatrixWorld(True)
