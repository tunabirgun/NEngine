# SPDX-License-Identifier: GPL-3.0-or-later
"""Tells what the add-on made from what the user made or changed.

Every piece made here carries a fingerprint of its content. A piece may be refilled or removed only while it still
matches, keeps its name and has no other user. Everything else belongs to the user: it stays in the file, and a new
piece takes Blender's own suffix. The mark is a custom property, so undo, saved files and appended copies keep it.
"""
from hashlib import blake2b
import json
import re

import bpy
import numpy as np

MARK, INPUTS = 'ne_made', 'ne_from'
FIELDS = {'FLOAT': ('value', 1), 'INT': ('value', 1), 'INT32_2D': ('value', 2), 'BOOLEAN': ('value', 1),
          'FLOAT2': ('vector', 2), 'FLOAT_VECTOR': ('vector', 3), 'FLOAT_COLOR': ('color', 4),
          'BYTE_COLOR': ('color', 4)}
LAYOUT = {'location', 'location_absolute', 'width', 'height', 'select', 'show_options', 'show_preview', 'hide',
          'show_texture', 'label', 'warning_propagation', 'color', 'use_custom_color'}
DERIVED = {'material_index', 'sharp_face', '.corner_edge', 'Turn per pixel'}  # read elsewhere, or measured from the rest


def _read(items, field, width=1, kind='f'):
    values = np.empty(len(items)*width, kind)
    items.foreach_get(field, values)
    return values


def _curve(c):
    yield f'{c.data_path} {c.array_index} {c.mute} {c.extrapolation} {len(c.modifiers)}'.encode()
    yield _read(c.keyframe_points, 'co', 2)
    yield _read(c.keyframe_points, 'interpolation', 1, 'i')


def _action(action):
    for bag in (b for layer in action.layers for strip in layer.strips for b in strip.channelbags):
        for c in bag.fcurves:
            yield from _curve(c)


def _mesh(mesh):
    yield _read(mesh.polygons, 'loop_total', 1, 'i')
    yield _read(mesh.polygons, 'material_index', 1, 'i')
    yield _read(mesh.polygons, 'use_smooth', 1, '?')
    # Positions, edges and corners are attributes too. Edit Mode reorders them and adds internal ones for the selection.
    for a in sorted(mesh.attributes, key=lambda a: a.name):
        if a.is_internal and not a.is_required or a.name in DERIVED:
            continue
        yield f'{a.name} {a.domain} {a.data_type}'.encode()
        if a.data_type in FIELDS:
            field, width = FIELDS[a.data_type]
            yield _read(a.data, field, width, '?' if a.data_type == 'BOOLEAN' else 'i' if a.data_type.startswith('INT') else 'f')
    if mesh.shape_keys:
        yield b'shape keys'


def _tree(tree):
    # A driven value changes with the frame, not by hand.
    driven = {d.data_path: d.driver.expression for d in tree.animation_data.drivers} if tree.animation_data else {}
    yield str(sorted(driven.items())).encode()
    for n in tree.nodes:
        yield f'{n.bl_idname} {n.name} {n.mute}'.encode()
        for p in n.bl_rna.properties:
            if p.identifier not in LAYOUT and not p.is_readonly and p.type in ('BOOLEAN', 'INT', 'FLOAT', 'STRING', 'ENUM'):
                value = getattr(n, p.identifier)
                yield f'{p.identifier} {tuple(value) if getattr(p, "is_array", False) else value}'.encode()
        for s in (*n.inputs, *n.outputs):
            if not hasattr(s, 'default_value') or s.is_linked and not s.is_output:
                continue
            value = s.default_value
            if not isinstance(value, bpy.types.ID) and s.path_from_id('default_value') not in driven:
                yield f'{s.identifier} {tuple(value) if hasattr(value, "__len__") else value}'.encode()
        ramp = getattr(n, 'color_ramp', None)
        for e in ramp.elements if ramp else ():
            yield f'{e.position} {tuple(e.color)}'.encode()
    for link in tree.links:
        yield f'{link.from_node.name} {link.from_socket.identifier} {link.to_node.name} {link.to_socket.identifier}'.encode()


def energy_curve(light):
    """A procedural light can have a different power on every frame."""
    animation = light.animation_data
    if animation:
        return animation.drivers.find('energy')
    return None


def _content(piece):
    if isinstance(piece, bpy.types.Object):  # vertex groups are named on the object
        yield from _mesh(piece.data)
        if piece.vertex_groups:
            yield ' '.join(g.name for g in piece.vertex_groups).encode()
            yield np.array([x for v in piece.data.vertices for g in v.groups for x in (v.index, g.group, g.weight)], 'f')
    elif isinstance(piece, bpy.types.Action):
        yield from _action(piece)
    elif isinstance(piece, bpy.types.Mesh):
        yield from _mesh(piece)
    elif isinstance(piece, bpy.types.Image):
        pixels = np.empty(len(piece.pixels), 'f')
        piece.pixels.foreach_get(pixels)
        yield pixels
    elif isinstance(piece, bpy.types.NodeTree):
        yield from _tree(piece)
    elif isinstance(piece, (bpy.types.World, bpy.types.Material)):
        yield from _tree(piece.node_tree)
    elif isinstance(piece, bpy.types.FCurve):
        yield from _curve(piece)
    elif isinstance(piece, bpy.types.Light):
        curve = energy_curve(piece)
        energy = piece.energy
        if curve is not None and piece.get('ne_power_curve'):
            driver = curve.driver
            yield from _curve(curve)
            yield repr((driver.type, driver.expression, driver.use_self, len(driver.variables))).encode()
            if not curve.mute:
                energy = 'driven'
        yield f'{piece.type} {energy} {tuple(piece.color)} {piece.use_shadow} {getattr(piece, "angle", 0)}'.encode()
    elif isinstance(piece, bpy.types.ShapeKey):
        yield _read(piece.points, 'co', 3)
    elif isinstance(piece, bpy.types.Collection):
        for link in piece.collection_objects:
            yield link.light_linking.link_state.encode()
        yield ' '.join(o.name for o in piece.objects).encode()


def digest(*pieces):
    stamp = blake2b(digest_size=16)
    for piece in pieces:
        for part in _content(piece):
            stamp.update(part)
    return stamp.hexdigest()


def _base(name):
    return re.sub(r'\.\d{3,}$', '', name)


def stamp(piece, inputs=None):
    """Mark a finished piece as made here, with the inputs it was made from. For an object the mark is on its data."""
    data = piece.data if isinstance(piece, bpy.types.Object) else piece
    data[MARK] = f'{digest(piece)} {_base(data.name)}'
    if inputs is not None:
        data[INPUTS] = json.dumps(inputs)
    return piece


def inputs(data):
    """What `data` was last made from, as `stamp` or `note` wrote it."""
    return json.loads(data.get(INPUTS, 'null'))


def note(data, values):
    data[INPUTS] = json.dumps(values)


def changed(piece):
    """True if somebody edited the content, or if it was not made here at all."""
    data = piece.data if isinstance(piece, bpy.types.Object) else piece
    return data.get(MARK, '').partition(' ')[0] != digest(piece)


def free(piece, users=1):
    """True if the piece may be refilled or removed: made here, untouched, not renamed and used by nobody else."""
    data = piece.data if isinstance(piece, bpy.types.Object) else piece
    return bool(data and data.users <= users and data.is_editable and not data.asset_data
                and data.get(MARK, '').partition(' ')[2] == _base(data.name) and not changed(piece))


def let_go(data, remove=False):
    """After a piece was replaced: keep it in the file if it is the user's. Only operators may remove the others."""
    if data is None or data.users or data.library:
        return
    if not free(data, 0):
        data.use_fake_user = True
    elif remove:
        bpy.data.batch_remove((data,))


def find(blocks, name):
    """Our own untouched piece of that name, whatever suffix it has, for data that several owners share."""
    return next((b for b in blocks if not b.library and b.get(MARK, '').partition(' ')[2] == _base(b.name) == name
                 and not changed(b)), None)
