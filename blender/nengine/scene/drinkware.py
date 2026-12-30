# SPDX-License-Identifier: GPL-3.0-or-later
"""Tabletop drinkware and moving-vessel level liquid. Design dimensions in mm, native Blender meshes in metres."""
from dataclasses import dataclass
from functools import lru_cache
from math import ceil, cos, isfinite, pi, sin, tau

import bpy
import numpy as np

from ..engine.core import atelier, three as T
from ..engine.js import Obj
from ..engine.kinematics.fluid_dynamics import DEFAULT_GRAVITY, EPSILON_11
from ..engine.library.vessels.forms import smoothProfile, sweepGeometry
from .drinks import DRINKS, drink_label
from .materials import material
from .translated import _translated_material


@dataclass(frozen=True)
class _Form:
    label: str
    glaze: str | None
    foot: float
    wall: float
    # Outer (radius, height) from the heel to the spring of the rolled rim.
    outline: tuple
    # Handle width, depth, upper attachment height, control points, lower attachment height.
    handle: tuple = ()
    spout: float = 0.
    # Height of the inside bottom where it is not just above the foot (a stemmed glass).
    floor: float = 0.


VESSELS = {
    'demitasse': _Form('Demitasse', '#495F69', 19, 4,
        ((21, 4), (24, 6), (27, 10), (29, 17), (31, 32), (31.5, 48), (31.5, 52)),
        (10, 6, 43, ((42, 45), (50, 42), (51, 35), (46, 27), (37, 21)), 19)),
    'teacup': _Form('Flared Teacup', '#A5BCB1', 24, 2.6,
        ((25, 5), (30, 7), (36, 11), (41, 19), (45, 32), (47, 42), (49, 48), (52, 53)),
        (8, 5, 43, ((57, 47), (66, 45), (69, 38), (66, 30), (57, 23)), 20)),
    'mug': _Form('Stoneware Mug', '#955235', 33, 4.8,
        ((35, 3), (39, 5), (41, 10), (41.5, 20), (41, 63), (40, 83), (40.5, 92)),
        (16, 10, 78, ((58, 79), (71, 75), (75, 62), (74, 40), (67, 25), (53, 21)), 21)),
    'teaGlass': _Form('Waisted Tea Glass', None, 20, 1.7,
        ((21, 3), (23, 6), (25, 12), (26, 22), (25, 31), (21, 47), (20.5, 55),
         (22, 66), (26, 77), (29, 83))),
    'latte': _Form('Latte Cup', '#364F49', 28, 4.3,
        ((29, 5), (35, 7), (42, 12), (48, 21), (52, 33), (54, 47), (54.5, 63)),
        (14, 8, 51, ((69, 54), (79, 50), (81, 41), (76, 31), (63, 23)), 21)),
    'pitcher': _Form('Handled Pitcher', None, 48, 3.6,
        ((50, 4), (54, 7), (56, 14), (56, 29), (51, 123), (47, 161), (47, 179),
         (49, 193), (52, 202)),
        (21, 13, 172, ((71, 174), (91, 166), (97, 145), (95, 98), (85, 67), (68, 55)), 52),
        spout=19),
    'waterCarafe': _Form('Flared Water Carafe', None, 41, 2.8,
        ((43, 4), (47, 8), (48, 20), (46, 101), (42, 132), (32, 164), (29, 181),
         (30, 198), (36, 218), (42, 227)), spout=7),
    'wineCarafe': _Form('Wine Carafe', None, 54, 2.7,
        ((56, 4), (66, 8), (73, 16), (75, 27), (72, 42), (62, 59), (40, 85),
         (26, 110), (22, 135), (21, 180), (23, 206), (30, 223), (34, 228))),
    # Tall, narrow and nearly straight; the smaller one for water stands beside it.
    'rakiGlass': _Form('Rakı Glass', None, 21, 1.6,
        ((22.5, 3), (24, 7), (24.3, 20), (24.8, 80), (25.6, 138))),
    'waterGlass': _Form('Water Glass', None, 20.5, 1.5,
        ((22, 3), (23.6, 6), (24, 16), (24.6, 50), (25.6, 88))),
    'tumbler': _Form('Tumbler', None, 27, 2,
        ((29, 3), (30.6, 7), (31, 20), (32, 70), (33.4, 122))),
    'beerGlass': _Form('Beer Glass', None, 27, 2.2,
        ((29, 4), (30, 9), (30, 30), (32.5, 80), (37, 130), (37.5, 168))),
    'wineGlass': _Form('Wine Glass', None, 31, 1.2,
        ((32.5, 1.5), (30, 3), (9, 7), (4, 14), (3.6, 30), (3.8, 62), (10, 74), (27, 90),
         (36.5, 112), (37, 130), (31, 165)), floor=78),
    'rakiCarafe': _Form('Small Carafe', None, 33, 2,
        ((35, 3), (40, 6), (44, 12), (45, 20), (42, 34), (30, 54), (17, 74), (13.5, 90),
         (13.5, 116), (16, 132), (20, 140))),
    'waterBottle': _Form('Water Bottle', None, 26, .7,
        ((30, 3), (32, 8), (32.4, 60), (31, 72), (32.4, 84), (32, 138), (25, 162), (14, 180), (12.6, 186), (12.6, 200))),
    'paperCup': _Form('Paper Cup', '#EDE8DD', 25.5, .8,
        ((27.4, 1.6), (28, 6), (33, 54), (38, 102))),
    'plasticCup': _Form('Plastic Cup', None, 25.5, .8,
        ((27.4, 1.6), (28, 6), (33, 54), (38, 102))),
}

_SIDES, _ROWS = 72, 42


@lru_cache
def _round(sides):
    """Directions of one ring, the two shapes of the lip and their areas."""
    angle = np.arange(sides) * (tau / sides)
    xy = np.column_stack((np.cos(angle), np.sin(angle)))
    # Deform both sides of the lip opposite the handle. At any height the polygon
    # radii are a linear combination of the round bowl and the pulled spout.
    basis = np.array([np.ones(sides), np.maximum(0., -xy[:, 0]) ** 24])
    return xy, basis, .5 * sin(tau / sides) * (basis @ np.roll(basis.T, -1, axis=0))


def _volume(a, b, sides=_SIDES):
    """Integrate the quadratic polygon area between linearly lofted rings, in mL."""
    p, q, area = a[..., :2], b[..., :2], _round(sides)[2]
    return ((p @ area * (p + q) + q @ area * q).sum(axis=-1)
            * (b[..., 2] - a[..., 2]) / 3000)


def _fewer(points, off):
    """Leave out the points of an outline that a straight line meets within `off` mm."""
    a, b, d = np.array(points[0]), np.array(points[-1]), np.array(points)
    way = (b - a) / np.linalg.norm(b - a)
    away = abs((d - a) @ (-way[1], way[0]))
    i = int(away.argmax())
    return [points[0], points[-1]] if away[i] < off else _fewer(points[:i+1], off)[:-1] + _fewer(points[i:], off)


@lru_cache
def _profile(form, sides=_SIDES, rows=_ROWS):
    radius, height = form.outline[-1]
    wall, foot = form.wall, form.foot
    outer = [(r, z) for r, z, *_ in smoothProfile(form.outline, step=height / rows)]
    if rows < 24:
        outer = _fewer(outer, 4. / rows)

    def pull(z):
        return form.spout * min(1., max(0., 1 + (z-height)/30))**2

    if form.spout:
        # Blender can split facing non-planar quads on opposite diagonals.
        # Limit the pull per row so either split stays inside the air gap.
        refined = [outer[0]]
        for (r, z), (r1, z1) in zip(outer, outer[1:]):
            count = max(1, ceil((pull(z1) - pull(z)) / .4 * rows / _ROWS))
            refined.extend((r+(r1-r)*i/count, z+(z1-z)*i/count) for i in range(1, count+1))
        outer = refined
    # Flat contact annulus, recessed underside and rounded heel.
    base = [(foot-4, 1.6), (foot-2, .3), (foot-1, 0), (foot+1, 0), (foot+1.5, .6)]
    turn = 8 if rows >= 24 else 3
    lip = [(radius + wall * (cos(i*pi/turn) - 1) / 2, height + wall * sin(i*pi/turn) / 2)
           for i in range(1, turn)]
    floor = form.floor or form.outline[0][1] + wall + (3 if form.glaze is None else 1)
    inner = [(r-wall, z) for r, z in outer if z >= floor + 3]
    radii, heights = np.array(outer).T
    inner[:0] = [(np.interp(z, heights, radii) - wall - inset, z)
                 for z, inset in ((floor, 5), (floor+.6, 2), (floor+1.8, .6))]

    def rings(points):
        return np.array([(r, pull(z), z) for r, z in points])

    shell = rings(base + outer + lip + inner[::-1])
    cavity = rings(inner)
    # Keep a small air gap so the liquid never shares faces with the glass.
    cavity[0] += (cavity[1] - cavity[0]) * (.06 / (cavity[1, 2] - floor))
    cavity[:, 0] -= .08
    volumes = np.r_[0., np.cumsum(_volume(cavity[:-1], cavity[1:], sides))]
    return shell, slice(len(base), len(base) + len(outer)), cavity, volumes


def capacity_ml(kind):
    """Usable volume below the rounded lip."""
    return float(_profile(VESSELS[kind])[-1][-1])


def _filled(cavity, volumes, fill, sides=_SIDES):
    if fill == 1:
        return cavity
    target = fill * volumes[-1]
    i = np.searchsorted(volumes, target)
    a, b = cavity[i-1:i+1]
    low, high = 0., 1.
    for _ in range(36):
        t = (low + high) / 2
        if _volume(a, a + (b-a)*t, sides) < target - volumes[i-1]:
            low = t
        else:
            high = t
    return np.vstack((cavity[:i], a + (b-a)*high))


def _loft(name, rings, sides=_SIDES):
    xy, basis, _ = _round(sides)
    radii = rings[:, :2] @ basis
    points = np.empty((len(rings), sides, 3))
    points[:, :, :2] = radii[:, :, None] * xy
    points[:, :, 2] = rings[:, 2, None]
    indices = np.arange(radii.size).reshape(radii.shape)
    a = indices[:-1].ravel()
    b = np.roll(indices[:-1], -1, axis=1).ravel()
    faces = np.column_stack((a, b, b + sides, a + sides)).tolist()
    faces.extend((indices[0, ::-1].tolist(), indices[-1].tolist()))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata((points.reshape(-1, 3) / 1000).tolist(), [], faces)
    mesh.shade_smooth()
    mesh.polygons[-2].use_smooth = mesh.polygons[-1].use_smooth = False
    return mesh


def _handle(form, outer, sides=16):
    width, depth, top, points, bottom = form.handle

    def anchor(z):
        return np.interp(z, outer[:, 2], outer[:, 0]) - form.wall * .5, z

    path = [(x, z, 0) for x, z in (anchor(top), *points, anchor(bottom))]
    geo = sweepGeometry(atelier, path, Obj(width=width, radial=sides,
                        thick=lambda u: depth * (1 + .3 * (2*u-1)**6)))
    xyz = np.asarray(geo.attributes.position.array).reshape(-1, 3)
    # Seat both ends halfway into the curved wall, blending back to the free sweep.
    sections = xyz[:-2].reshape(-1, sides, 3)
    for end in (sections[:6], sections[::-1][:6]):
        x, z, y = end[0].T
        r = np.interp(z, outer[:, 2], outer[:, 0]) - form.wall * .5
        end[:, :, 0] += np.linspace(1., 0., len(end))[:, None] * (np.sqrt(r*r-y*y) - x)
    faces = np.asarray(geo.index.array).reshape(-1, 3)
    mesh = bpy.data.meshes.new(form.label + ' Handle')
    mesh.from_pydata((xyz[:, [0, 2, 1]] * [.001, -.001, .001]).tolist(), [], faces.tolist())
    mesh.shade_smooth()
    return mesh


def _finish(key, color, roughness, opacity):
    if opacity >= .85:
        return material('coffee', color=color, roughness=roughness, label=key)
    look = T.MeshStandardMaterial(Obj(color=color, roughness=roughness, metalness=0,
                                      opacity=opacity, transparent=True))
    look.name = key
    return _translated_material(look, key)


def _thin_glass():
    """Clear in the middle and bright along its edges so a light vessel never turns the drink pale."""
    paint = bpy.data.materials.get('glass.thin')
    if paint:
        return paint
    paint = bpy.data.materials.new('glass.thin')
    paint.use_nodes = True
    paint.surface_render_method = 'BLENDED'
    tree = paint.node_tree
    skin = tree.nodes['Principled BSDF']
    skin.inputs['Base Color'].default_value = (.72, .80, .79, 1)
    skin.inputs['Roughness'].default_value = .06
    edge = tree.nodes.new('ShaderNodeLayerWeight')
    edge.inputs['Blend'].default_value = .5
    power = tree.nodes.new('ShaderNodeMath')
    power.operation = 'POWER'
    power.inputs[1].default_value = 3.
    reach = tree.nodes.new('ShaderNodeMapRange')
    reach.inputs['To Min'].default_value, reach.inputs['To Max'].default_value = .035, .5
    tree.links.new(edge.outputs['Facing'], power.inputs[0])
    tree.links.new(power.outputs[0], reach.inputs['Value'])
    tree.links.new(reach.outputs[0], skin.inputs['Alpha'])
    return paint


def _bubbles(gas, rings, ceiling):
    unit = T.IcosahedronGeometry(1, 0)
    xyz, ids = np.unique(np.asarray(unit.attributes.position.array).reshape(-1, 3),
                         axis=0, return_inverse=True)
    # Keep every trail inside the narrowest section, including a carafe neck.
    site, bead = np.divmod(np.arange(gas.trails * gas.beads), gas.beads)
    u = ((site * .618034 + bead / gas.beads) % 1) * .90 + .05
    angle = site * 2.399963
    radius = .78 * rings[:, 0].min() * np.sqrt((site * .73) % 1)
    z = rings[0, 2] + u * (ceiling - rings[0, 2])
    centers = np.column_stack((radius*np.cos(angle), radius*np.sin(angle), z))
    sizes = np.minimum(gas.radius * 1000 * (.34 + .66*u), .04 * (ceiling - rings[0, 2]))
    vertices = centers[:, None, :] + sizes[:, None, None] * xyz
    faces = ids.reshape(1, -1, 3) + np.arange(len(site))[:, None, None] * len(xyz)
    mesh = bpy.data.meshes.new('Bubbles')
    mesh.from_pydata((vertices.reshape(-1, 3) / 1000).tolist(), [], faces.reshape(-1, 3).tolist())
    mesh.shade_smooth()
    return mesh


def add_vessel(kind='demitasse', *, fluid='espresso', fill=.72, location=None, collection=None,
               sides=_SIDES, rows=_ROWS):
    """Add an upright vessel with separately editable contents. Return the shell.

    Fewer sides and rows make a light copy for the distance: 24 and 10 keep the shape at a few pixels."""
    if kind not in VESSELS or fluid not in DRINKS:
        raise ValueError('Choose a known vessel and drink')
    if not isfinite(fill) or not 0 <= fill <= 1:
        raise ValueError('Fill must be between zero and one')
    collection = collection or bpy.context.collection
    if location is None:
        location = bpy.context.scene.cursor.location
    if len(location) != 3 or not all(map(isfinite, location)) or not collection.is_editable:
        raise ValueError('Choose a finite location and an editable collection')

    def link(mesh, finish, parent=None):
        mesh.materials.append(finish)
        part = bpy.data.objects.new(mesh.name, mesh)
        part.parent = parent
        collection.objects.link(part)
        return part

    form = VESSELS[kind]
    shell, outer, cavity, volumes = _profile(form, sides, rows)
    if form.glaze:
        paint = material('porcelain', color=form.glaze, roughness=.38 if kind == 'mug' else .24,
                         label=form.label + ' Glaze')
    else:
        paint = _finish('glass.clear', '#D1E4E2', .09, .18) if rows >= 24 else _thin_glass()
    root = link(_loft(form.label, shell, sides), paint)
    root.location = location
    root['ne_vessel'], root['ne_capacity_ml'] = kind, float(volumes[-1])
    root['ne_fill'], root['ne_fluid'] = fill, fluid
    if form.glaze:
        root.data.materials.append(material('porcelain', color='#F4ECDA', label='Ivory Lining'))
        for face in root.data.polygons[(outer.stop-1)*sides:-2]:
            face.material_index = 1
        root.data.polygons[-1].material_index = 1
    if form.handle:
        link(_handle(form, shell[outer], 16 if sides > 32 else 6), paint, root)
    if fill == 0:
        return root

    drink = DRINKS[fluid]
    rings = _filled(cavity, volumes, fill, sides)
    ceiling = rings[-1, 2]
    if drink.foam:
        ceiling -= min(drink.foam.depth * 1000, .45 * (ceiling - rings[0, 2]))
        edge = np.searchsorted(rings[:, 2], ceiling)
        a, b = rings[edge-1:edge+1]
        if b[2] - ceiling > 1e-5:
            rings = np.insert(rings, edge, a + (b-a) * ((ceiling-a[2])/(b[2]-a[2])), axis=0)
    mesh = _loft(drink_label(fluid) + '.liquid', rings, sides)
    liquid = link(mesh, _finish('liquid.' + fluid, drink.color, drink.roughness, drink.opacity), root)
    liquid['ne_volume_ml'] = float(volumes[-1] * fill)
    if drink.foam:
        mesh.materials.append(material('coffee', color=drink.foam.color, roughness=.78,
                                       label=drink_label(fluid) + ' Foam'))
        for face in mesh.polygons[edge*sides:-2]:
            face.material_index = 1
        mesh.polygons[-1].material_index = 1
    if drink.gas and rows >= 24 and ceiling - rings[0, 2] > .1:
        link(_bubbles(drink.gas, rings, ceiling), _finish('glass.bubbles', drink.gas.color, .09, .72), liquid)
    return root


def add_saucer(radius=54., well=36., *, spoon=True, sugar=2, sides=_SIDES, location=(0., 0., 0.), collection=None,
               color='#F1EFE8'):
    """Saucer with a teaspoon lying across its rim and sugar in the well. `ne_seat` is the height a vessel stands at, in metres."""
    collection = collection or bpy.context.collection
    foot = well * .72
    rings = np.array([(r, 0., z) for r, z in (
        (foot-3, 1.2), (foot-2, 0), (foot+1, 0), (foot+2.5, 1.4), (well+3, 2.2), (radius-.8, 10.6), (radius, 11.6),
        (radius-1, 12.2), (well+2, 4.6), (well, 4.))])
    parts = [(_loft('Saucer', rings, sides), material('porcelain', color=color, roughness=.24, label='Saucer'))]
    if spoon:
        # Straight from the well over the rim, touching the rim only.
        start, end = np.array((-20., -(well-3.), 6.8)), np.array((52., -(well-1.), 14.6))
        along = end - start
        length = np.linalg.norm(along)
        x = along / length
        y = np.cross((0, 0, 1.), x)
        y /= np.linalg.norm(y)
        z = np.cross(x, y)
        u = np.array((0., .06, .14, .22, .30, .6, 1.))
        half = np.array((1., 5., 6.4, 5., 1.6, 1.4, 2.6))
        side = np.array(((1, .5), (-1, .5), (-1, -.5), (1, -.5)))
        points = (start + (u*length)[:, None, None]*x + side[None, :, :1]*half[:, None, None]*y
                  + side[None, :, 1:]*1.1*z).reshape(-1, 3)
        faces = [(4*i+k, 4*i+(k+1) % 4, 4*i+4+(k+1) % 4, 4*i+4+k) for i in range(len(u)-1) for k in range(4)]
        n = len(points)
        mesh = bpy.data.meshes.new('Teaspoon')
        mesh.from_pydata((points/1000).tolist(), [], faces + [(3, 2, 1, 0), (n-4, n-3, n-2, n-1)])
        parts.append((mesh, material('stainless', roughness=.38, metalness=.55, label='Teaspoon')))
    if sugar:
        cube = np.array([(i, j, k) for i in (-1, 1) for j in (-1, 1) for k in (0, 2)], float)*(4.4, 4.4, 3.6)
        points = []
        for i in range(sugar):
            a = 1.75 + .42*i
            c, s = cos(a), sin(a)
            points.append(cube@np.array(((c, s, 0), (-s, c, 0), (0, 0, 1))) + ((well-6.4)*c, (well-6.4)*s, 4.1))
        q = ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3))
        mesh = bpy.data.meshes.new('Sugar')
        mesh.from_pydata((np.vstack(points)/1000).tolist(), [], [[8*i+k for k in f] for i in range(sugar) for f in q])
        parts.append((mesh, material('coffee', color='#F7F5F0', roughness=.8, label='Sugar')))
    root = None
    for mesh, finish in parts:
        mesh.materials.append(finish)
        part = bpy.data.objects.new(mesh.name, mesh)
        part.parent = root
        collection.objects.link(part)
        root = root or part
    root.location = location
    root['ne_seat'] = .0042
    return root


# ---- level liquid in a moving or tilted vessel -------------------------------------------------------------
def level_liquid_nodes(name='Level liquid'):
    """Geometry Nodes group that cuts a full cavity mesh by a world-horizontal plane.

    Inputs: Geometry, Level (metres along vessel axis), Sway X, Sway Y (world tilt slope), Surface (material).
    """
    group = bpy.data.node_groups.get(name)
    if group is not None:
        return group
    group = bpy.data.node_groups.new(name, 'GeometryNodeTree')
    iface = group.interface
    iface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
    for key in ('Level', 'Sway X', 'Sway Y'):
        iface.new_socket(key, in_out='INPUT', socket_type='NodeSocketFloat')
    iface.new_socket('Surface', in_out='INPUT', socket_type='NodeSocketMaterial')
    iface.new_socket('Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')

    nodes, link = group.nodes, group.links.new
    a, z = nodes.new('NodeGroupInput'), nodes.new('NodeGroupOutput')
    me, info = nodes.new('GeometryNodeSelfObject'), nodes.new('GeometryNodeObjectInfo')
    link(me.outputs[0], info.inputs[0])

    up = nodes.new('ShaderNodeCombineXYZ')
    up.inputs[2].default_value = 1.
    link(a.outputs['Sway X'], up.inputs[0])
    link(a.outputs['Sway Y'], up.inputs[1])

    inv = nodes.new('FunctionNodeInvertRotation')
    turn = nodes.new('FunctionNodeRotateVector')
    align = nodes.new('FunctionNodeAlignRotationToVector')
    align.axis = 'Z'
    link(info.outputs['Rotation'], inv.inputs[0])
    link(up.outputs[0], turn.inputs['Vector'])
    link(inv.outputs[0], turn.inputs['Rotation'])
    link(turn.outputs[0], align.inputs['Vector'])

    cube = nodes.new('GeometryNodeMeshCube')
    cube.inputs['Size'].default_value = (.5, .5, .5)
    down = nodes.new('GeometryNodeTransform')
    down.inputs['Translation'].default_value = (0., 0., -.25)
    at = nodes.new('ShaderNodeCombineXYZ')
    link(a.outputs['Level'], at.inputs[2])
    set_mat = nodes.new('GeometryNodeSetMaterial')
    tr = nodes.new('GeometryNodeTransform')
    link(cube.outputs[0], down.inputs[0])
    link(down.outputs[0], set_mat.inputs[0])
    link(a.outputs['Surface'], set_mat.inputs['Material'])
    link(set_mat.outputs[0], tr.inputs[0])
    link(at.outputs[0], tr.inputs['Translation'])
    link(align.outputs[0], tr.inputs['Rotation'])

    boolean = nodes.new('GeometryNodeMeshBoolean')
    boolean.operation = 'INTERSECT'
    boolean.solver = 'MANIFOLD'
    link(a.outputs[0], boolean.inputs['Mesh 2'])
    link(tr.outputs[0], boolean.inputs['Mesh 2'])
    link(boolean.outputs[0], z.inputs[0])
    return group


class CavityVolume:
    """Volume (mL) of a vessel cavity below a plane crossing its axis at `level` (m) with slope `tan`."""

    def __init__(self, kind, sides=24, rows=10):
        if kind not in VESSELS:
            raise ValueError(f'Unknown vessel {kind!r}')
        cavity = _profile(VESSELS[kind], sides, rows)[2] / 1000.
        self.lo, self.hi, self.rim = float(cavity[0, 2]), float(cavity[-1, 2]), float(cavity[-1, 0])
        edges = np.linspace(self.lo, self.hi, 161)
        self.z = .5 * (edges[1:] + edges[:-1])
        self.r = np.interp(self.z, cavity[:, 2], cavity[:, 0])
        self.dz = (self.hi - self.lo) / 160. * 1e6
        self.shape = sin(tau / sides) * sides / tau
        self.wide = float(cavity[:, 0].max())

    def volume(self, level, tan_tilt):
        d = np.asarray(level, float)[..., None] - self.z
        t = np.maximum(np.asarray(tan_tilt, float)[..., None], 1e-6)
        u = np.clip(d / t / self.r, -1., 1.)
        return ((np.arccos(-u) + u * np.sqrt(1. - u * u)) * self.r ** 2).sum(-1) * self.dz * self.shape

    def max_volume(self, tan_tilt):
        t = np.asarray(tan_tilt, float)
        return self.volume(self.hi - self.rim * t, t)

    def level(self, ml, tan_tilt):
        ml_a, t_a = np.broadcast_arrays(np.asarray(ml, float), np.asarray(tan_tilt, float))
        low = self.lo - self.wide * t_a - 1e-5
        high = np.full(low.shape, self.hi + self.wide * float(np.max(t_a)) + 1e-5)
        for _ in range(26):
            mid = .5 * (low + high)
            below = self.volume(mid, t_a) < ml_a
            low = np.where(below, mid, low)
            high = np.where(below, high, mid)
        return .5 * (low + high)


def solve_liquid_level(matrices, kind, fluid, fill, *, scale=1.0, sips=None, fps=24.0, sides=24, rows=10):
    """Solve level, volume (mL) and damped surface sway for a moving vessel trajectory.

    `matrices` has shape `(N, 4, 4)` of world transforms (Blender Z-up). `sips` is an
    optional sequence of `(lift, contact, leave, down, share_before, share_after)` tuples
    in seconds. Returns `(volumes_ml, levels_m, sway_xy, full_ml)`.
    """
    if kind not in VESSELS or fluid not in DRINKS:
        raise ValueError('Choose a known vessel and drink')
    M = np.asarray(matrices, float)
    if M.ndim != 3 or M.shape[1:] != (4, 4) or len(M) == 0:
        raise ValueError('matrices must have shape (N, 4, 4) with N >= 1')
    if not isfinite(fill) or not 0 < fill <= 1 or not isfinite(scale) or scale <= 0 or not isfinite(fps) or fps <= 0:
        raise ValueError('Check fill, scale and fps')

    bowl = CavityVolume(kind, sides=sides, rows=rows)
    n = len(M)
    rot = M[:, :3, :3].copy()
    col_norm = np.maximum(np.linalg.norm(rot, axis=1, keepdims=True), 1e-9)
    rot /= col_norm
    up = rot[:, :, 2]
    p = M[:, :3, 3]
    tan_tilt = np.hypot(up[:, 0], up[:, 1]) / np.maximum(up[:, 2], .2)
    full = float(bowl.volume(bowl.hi + 1., 0.))
    lean = tan_tilt > .30
    volumes = np.empty(n, float)
    runs = np.split(np.flatnonzero(lean), np.flatnonzero(np.diff(np.flatnonzero(lean)) > 1) + 1) if lean.any() else []

    if sips:
        t = np.arange(n) / float(fps)
        share = np.full(n, float(sips[0][4]))
        for _, contact, leave, _, before, after in sorted(sips, key=lambda q: q[1]):
            u = np.clip((t - contact) / max(leave - contact, 1e-3), 0., 1.)
            share = np.where(t > contact, np.minimum(share, before + (after - before) * u * u * (3. - 2. * u)), share)
        share = np.minimum.accumulate(share / max(share[0], 1e-6))
        volumes = share * min(fill * full, float((.985 * bowl.max_volume(tan_tilt) / np.maximum(share, 1e-3)).min()))
    else:
        candidates = [fill * full]
        if (~lean).any():
            candidates.append(float(.985 * bowl.max_volume(tan_tilt[~lean]).min()))
        if runs:
            candidates.append(float(bowl.max_volume(tan_tilt[runs[0]]).min()) + DRINKS[fluid].sip_ml)
        v = min(candidates)
        take = np.zeros(n, float)
        for run in runs:
            take[run] = DRINKS[fluid].sip_ml * .55 / len(run)
        for i in range(n):
            v = min(v - (take[i] if v > .12 * full else 0.), max(float(.992 * bowl.max_volume(tan_tilt[i])), .5))
            volumes[i] = max(0., v)

    out = np.zeros((n, 2), float)
    if n >= 3:
        fine = 4
        dt = 1. / float(fps) / fine
        x = np.arange(n)
        q = np.linspace(0, n - 1, (n - 1) * fine + 1)
        kernel = np.hanning(9)[1:-1]
        kernel /= kernel.sum()
        smooth_p = np.column_stack([np.convolve(np.pad(p[:, a], 3, 'edge'), kernel, 'valid') for a in (0, 1)])
        acc = np.gradient(np.gradient(smooth_p, 1. / float(fps), axis=0), 1. / float(fps), axis=0)
        accel = np.column_stack([np.interp(q, x, acc[:, a]) for a in (0, 1)]) / DEFAULT_GRAVITY
        radius = bowl.rim * scale
        depth = max(1e-4, (float(np.interp(volumes[0], [0., full], [bowl.lo, bowl.hi])) - bowl.lo) * scale)
        omega = min((EPSILON_11 * DEFAULT_GRAVITY / radius * np.tanh(EPSILON_11 * depth / radius)) ** .5, 22.)
        zeta = max(DRINKS[fluid].damping, .06)
        sway = np.zeros(2)
        rate = np.zeros(2)
        for i in range(len(q)):
            if i % fine == 0:
                out[i // fine] = sway
            rate += dt * (omega * omega * (accel[i] - sway) - 2. * zeta * omega * rate)
            sway = sway + dt * rate
        out = np.clip(out, -.10, .10)

    def total_tan(sway_xy):
        world_n = np.column_stack((sway_xy, np.ones(n)))
        local_n = np.einsum('nij,ni->nj', rot, world_n)
        return np.hypot(local_n[:, 0], local_n[:, 1]) / np.maximum(local_n[:, 2], 1e-3)

    for _ in range(12):
        bad = bowl.max_volume(total_tan(out)) < volumes
        if not bad.any():
            break
        out[bad] *= .6
    out[bowl.max_volume(total_tan(out)) < volumes] = 0.
    levels = bowl.level(volumes, total_tan(out))
    return volumes, levels, out, full


def _mod_inputs(mod):
    return {item.name: item.identifier for item in mod.node_group.interface.items_tree if item.in_out == 'INPUT'}


def _set_mod_input(mod, ident, value):
    if hasattr(mod, 'properties') and hasattr(mod.properties, 'inputs') and hasattr(mod.properties.inputs, ident):
        getattr(mod.properties.inputs, ident).value = value
    else:
        mod[ident] = value


def attach_level_liquid(vessel_obj, kind=None, *, fluid=None, fill=None, sides=24, rows=10, collection=None):
    """Attach a Geometry Nodes level-liquid cavity to a vessel shell and return the liquid object.

    Existing static liquid children of `vessel_obj` are replaced so the liquid stays horizontal
    in world space as `vessel_obj` tilts or moves.
    """
    kind = kind or vessel_obj.get('ne_vessel')
    fluid = fluid or vessel_obj.get('ne_fluid') or 'water'
    fill = float(vessel_obj.get('ne_fill', .72) if fill is None else fill)
    if kind not in VESSELS or fluid not in DRINKS:
        raise ValueError('Choose a known vessel and drink')
    if not isfinite(fill) or not 0 < fill <= 1:
        raise ValueError('Fill must be in (0, 1]')

    for child in list(vessel_obj.children):
        if 'ne_volume_ml' in child or child.get('ne_level_liquid'):
            for sub in list(child.children_recursive):
                bpy.data.objects.remove(sub, do_unlink=True)
            bpy.data.objects.remove(child, do_unlink=True)

    drink = DRINKS[fluid]
    _, _, cavity, volumes = _profile(VESSELS[kind], sides, rows)
    mesh = _loft(f'{drink_label(fluid)}.liquid', cavity, sides)
    base_mat = _finish('liquid.' + fluid, drink.color, drink.roughness, drink.opacity)
    mesh.materials.append(base_mat)
    top_mat = base_mat
    if drink.foam:
        top_mat = material('coffee', color=drink.foam.color, roughness=.78, label=drink_label(fluid) + ' Foam')
        mesh.materials.append(top_mat)

    liquid = bpy.data.objects.new(f'{vessel_obj.name} liquid', mesh)
    liquid.parent = vessel_obj
    col = collection or (vessel_obj.users_collection[0] if vessel_obj.users_collection else bpy.context.collection)
    col.objects.link(liquid)
    liquid['ne_level_liquid'] = True
    liquid['ne_vessel'] = kind
    liquid['ne_fluid'] = fluid
    liquid['ne_fill'] = fill
    liquid['ne_sides'] = int(sides)
    liquid['ne_rows'] = int(rows)
    liquid['ne_volume_ml'] = float(volumes[-1] * fill)

    mod = liquid.modifiers.new('Level', 'NODES')
    mod.node_group = level_liquid_nodes()
    sockets = _mod_inputs(mod)
    _set_mod_input(mod, sockets['Surface'], top_mat)

    bowl = CavityVolume(kind, sides=sides, rows=rows)
    rot = np.array(vessel_obj.matrix_world.to_3x3(), float)
    col_norm = np.maximum(np.linalg.norm(rot, axis=0, keepdims=True), 1e-9)
    up = (rot / col_norm)[:, 2]
    tan_tilt = float(np.hypot(up[0], up[1]) / max(up[2], .2))
    target_ml = min(fill * float(bowl.volume(bowl.hi + 1., 0.)), float(.992 * bowl.max_volume(tan_tilt)))
    lvl = float(bowl.level(target_ml, tan_tilt))
    _set_mod_input(mod, sockets['Level'], lvl)
    _set_mod_input(mod, sockets['Sway X'], 0.0)
    _set_mod_input(mod, sockets['Sway Y'], 0.0)
    return liquid


def _thin_samples(y, tol):
    keep = [0]
    n = len(y)
    i = 0
    while i < n - 1:
        j = min(i + 1, n - 1)
        lo, hi = -np.inf, np.inf
        for k in range(i + 1, n):
            s = (y[k] - y[i]) / (k - i)
            if not lo <= s <= hi:
                break
            j = k
            lo = max(lo, (y[k] - tol - y[i]) / (k - i))
            hi = min(hi, (y[k] + tol - y[i]) / (k - i))
        keep.append(j)
        i = j
    return np.array(keep, int)


def bake_level_liquid(liquid_obj, matrices, *, start=1, sips=None, fps=24.0):
    """Solve and key Level, Sway X and Sway Y on a `attach_level_liquid` object over frames."""
    kind = liquid_obj['ne_vessel']
    fluid = liquid_obj['ne_fluid']
    fill = float(liquid_obj['ne_fill'])
    sides = int(liquid_obj.get('ne_sides', 24))
    rows = int(liquid_obj.get('ne_rows', 10))
    scale = float(np.linalg.norm(np.array(matrices[0])[:3, 0])) or 1.0
    volumes, levels, sway, full = solve_liquid_level(
        matrices, kind, fluid, fill, scale=scale, sips=sips, fps=fps, sides=sides, rows=rows,
    )
    mod = liquid_obj.modifiers['Level']
    sockets = _mod_inputs(mod)
    _set_mod_input(mod, sockets['Level'], float(levels[0]))
    _set_mod_input(mod, sockets['Sway X'], float(sway[0, 0]))
    _set_mod_input(mod, sockets['Sway Y'], float(sway[0, 1]))
    liquid_obj['ne_volume_ml'] = float(volumes[0])

    if len(matrices) > 1:
        use_props = hasattr(mod, 'properties') and hasattr(mod.properties, 'inputs')
        act = bpy.data.actions.new(liquid_obj.name)
        liquid_obj.animation_data_create().action = act
        slot = act.slots.new(id_type='OBJECT', name=liquid_obj.name)
        liquid_obj.animation_data.action_slot = slot
        fcurves = act.layers.new('Layer').strips.new(type='KEYFRAME').channelbag(slot, ensure=True).fcurves
        frames = np.arange(start, start + len(matrices), dtype=float)
        for key, vals, tol in (('Level', levels, .00025), ('Sway X', sway[:, 0], .006), ('Sway Y', sway[:, 1], .006)):
            idx = _thin_samples(vals, tol)
            ident = sockets[key]
            path = f'modifiers["Level"].properties.inputs.{ident}.value' if use_props else f'modifiers["Level"]["{ident}"]'
            fc = fcurves.new(path)
            fc.keyframe_points.add(len(idx))
            fc.keyframe_points.foreach_set('co', np.column_stack((frames[idx], vals[idx])).astype('f4').ravel())
            fc.keyframe_points.foreach_set('interpolation', np.ones(len(idx), 'i4'))
            fc.update()
    return volumes, levels, sway, full
