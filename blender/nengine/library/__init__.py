# SPDX-License-Identifier: GPL-3.0-or-later
"""Turn a library GLB into an editable collection asset."""
import json
import math
from pathlib import Path
from struct import unpack_from
from uuid import uuid5, NAMESPACE_URL

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

from .motion import animate, instances
from .nodes import Graph, drive
from .shading import attach_rain_panes, order_glass, special, weighted_normals

# Blender's glTF SPEC mode converts punctual lights from candela to radiant watts.
LUMENS_PER_WATT = 683


def catalogue(directory, name):
    path = Path(directory) / 'blender_assets.cats.txt'
    text = path.read_text() if path.exists() else 'VERSION 1\n'
    for line in text.splitlines():
        fields = line.split(':')
        if len(fields) == 3 and fields[1] == name:
            return fields[0]
    key = str(uuid5(NAMESPACE_URL, 'nengine/' + name))
    with path.open('a' if path.exists() else 'x') as out:
        if out.tell() == 0:
            out.write('VERSION 1\n')
        out.write(f'\n{key}:{name}:{name.split("/")[-1]}\n')
    return key


def bump_map(tree, shader, ext, doc, binary):
    # The bundled importer does not read EXT_materials_bump.
    info = ext['bumpTexture']
    source = doc['textures'][info['index']]['source']
    view = doc['bufferViews'][doc['images'][source]['bufferView']]
    start = view.get('byteOffset', 0)
    pixels = binary[start:start + view['byteLength']]
    image = bpy.data.images.new(tree.id_data.name + ' height', 8, 8)
    image.pack(data=pixels.tobytes(), data_len=len(pixels))
    image.source = 'FILE'
    image.colorspace_settings.name = 'Non-Color'
    tex = tree.nodes.new('ShaderNodeTexImage')
    tex.image = image
    tex.location = -880, -920
    tf = info.get('extensions', {}).get('KHR_texture_transform')
    if tf:
        uv = tree.nodes.new('ShaderNodeTexCoord')
        uv.location = -1360, -920
        mapping = tree.nodes.new('ShaderNodeMapping')
        mapping.location = -1140, -920
        x, y = tf.get('offset', (0, 0))
        sx, sy = tf.get('scale', (1, 1))
        a = tf.get('rotation', 0)
        mapping.inputs['Scale'].default_value = sx, sy, 1
        mapping.inputs['Rotation'].default_value[2] = a
        mapping.inputs['Location'].default_value = x + sy * math.sin(a), 1 - y - sy * math.cos(a), 0
        tree.links.new(uv.outputs['UV'], mapping.inputs['Vector'])
        tree.links.new(mapping.outputs[0], tex.inputs[0])
    bump = tree.nodes.new('ShaderNodeBump')
    bump.location = -520, -920
    bump.invert = ext['bumpFactor'] < 0
    bump['height'] = abs(ext['bumpFactor'])
    bump.inputs['Distance'].default_value = abs(ext['bumpFactor'])
    bump.inputs['Filter Width'].default_value = 1.0
    normal = shader.inputs['Normal']
    if normal.is_linked:
        tree.links.new(normal.links[0].from_socket, bump.inputs['Normal'])
    tree.links.new(tex.outputs[0], bump.inputs['Height'])
    tree.links.new(bump.outputs[0], normal)


def float_colors(objects, doc, binary):
    # The importer always quantizes COLOR_0 to bytes. Reuse its vertex order.
    def read(index):
        a = doc['accessors'][index]
        view = doc['bufferViews'][a['bufferView']]
        dtype = np.dtype({5121: 'u1', 5123: '<u2', 5125: '<u4', 5126: '<f4'}[a['componentType']])
        width = {'SCALAR': 1, 'VEC3': 3, 'VEC4': 4}[a['type']]
        offset = view.get('byteOffset', 0) + a.get('byteOffset', 0)
        stride = view.get('byteStride', width * dtype.itemsize)
        return np.ndarray((a['count'], width), dtype, binary, offset, (stride, dtype.itemsize))

    lookup = {n['extras']['part']: n['mesh'] for n in doc['nodes'] if 'mesh' in n}
    done = set()
    for obj in objects:
        if obj.type != 'MESH' or obj.data in done or 'Color' not in obj.data.color_attributes:
            continue
        mesh = obj.data
        done.add(mesh)
        owner = obj if 'part' in obj else obj.parent
        rows = []
        for prim in doc['meshes'][lookup[owner['part']]]['primitives']:
            color = read(prim['attributes']['COLOR_0'])
            if 'indices' in prim:
                color = color[np.unique(read(prim['indices']))]
            rgba = np.ones((len(color), 4), dtype=np.float32)
            rgba[:, :color.shape[1]] = color
            if color.dtype.kind == 'u':
                rgba[:, :color.shape[1]] /= np.iinfo(color.dtype).max
            rows.append(rgba)
        values = np.concatenate(rows)
        if len(values) != len(mesh.vertices):
            raise ValueError(f'Vertex color count mismatch on {obj.name}')
        mesh.color_attributes.remove(mesh.color_attributes['Color'])
        layer = mesh.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT')
        layer.data.foreach_set('color', values.ravel())


def surfaces(path, materials, objects):
    data = path.read_bytes()
    size = unpack_from('<I', data, 12)[0]
    doc = json.loads(data[20:20 + size])
    binary = memoryview(data)[28 + size:]
    def view(index):
        record = doc['bufferViews'][index]
        start = record.get('byteOffset', 0)
        return binary[start:start + record['byteLength']]

    float_colors(objects, doc, binary)
    effects = {}
    tinted = set()
    for obj in sorted(objects, key=lambda o: o.name):
        if 'motion' in obj:
            spec = json.loads(obj['motion'])
            animate(obj, spec, np.frombuffer(view(spec['view']), '<f4'))
            if obj.type == 'MESH':
                effects[obj.active_material] = spec['kind']
            del obj['motion']
        if 'tints' in obj:
            colors = np.array(json.loads(obj['tints'])).reshape(-1, 3)
            for child, color in zip(instances(obj), colors, strict=True):
                child.color = *color, 1
                tinted.add(child.active_material)
            del obj['tints']
    records = {m['extras']['surface']: m for m in doc.get('materials', []) if 'surface' in m.get('extras', {})}
    for mat in materials:
        tree = mat.node_tree
        shader = next((n for n in tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
        if not shader:
            continue
        rec = records[mat['surface']]
        mat['ne_surface'] = mat.name.split('.')[0].lower()
        extras = rec.get('extras', {})
        ext = rec.get('extensions', {}).get('EXT_materials_bump', {})
        if 'bumpTexture' in ext:
            bump_map(tree, shader, ext, doc, binary)
        # Preserve non-zero emission colour even when the glTF importer dropped it at strength 0.
        emissive = extras.get('emissive') or rec.get('emissiveFactor')
        if emissive and any(float(c) > 1e-6 for c in emissive[:3]) and not shader.inputs['Emission Color'].is_linked:
            shader.inputs['Emission Color'].default_value = (float(emissive[0]), float(emissive[1]), float(emissive[2]), 1.0)
        # Depth-writing transparent glass should cover back faces cleanly without self-overlap haze.
        if extras.get('transparent') and extras.get('depthWrite'):
            mat['transparent'] = True
            mat['depthWrite'] = True
            mat.use_transparency_overlap = False
        # Apply the same unit change to self-lit surfaces as to punctual lights.
        shader.inputs['Emission Strength'].default_value /= LUMENS_PER_WATT
        if mat in tinted:
            g = Graph(tree)
            socket = shader.inputs['Base Color']
            value = socket.links[0].from_socket if socket.is_linked else tuple(socket.default_value)[:3]
            g.connect(g.vec('MULTIPLY', value, g.node('ShaderNodeObjectInfo').outputs['Color']), socket)
        special(mat, shader, extras, view, effects.get(mat), 1/LUMENS_PER_WATT)
        if mat.get('wick'):
            shader.inputs['Specular IOR Level'].default_value = 0
            uv = tree.nodes.new('ShaderNodeTexCoord')
            split = tree.nodes.new('ShaderNodeSeparateXYZ')
            ramp = tree.nodes.new('ShaderNodeValToRGB')
            uv.location, split.location, ramp.location = (-960, 0), (-740, 0), (-520, 0)
            stops = ramp.color_ramp.elements
            stops[0].color = (0.08, 0.12, 0.5, 1)
            stops[1].color = (0.05, 0.002, 0, 1)
            stops.new(0.24).color = (1, 0.64, 0.14, 1)
            stops.new(0.62).color = (0.37, 0.075, 0.002, 1)
            tree.links.new(uv.outputs['UV'], split.inputs[0])
            g = Graph(tree)
            height = g.math('SUBTRACT', 1, split.outputs['Y'])
            g.connect(height, ramp.inputs[0])
            edge = g.node('ShaderNodeLayerWeight', {'Blend': 0.5}).outputs['Facing']
            opacity = g.math('SUBTRACT', 1, g.math('POWER', edge, 2))
            tip = g.math('MINIMUM', 1, g.math('MULTIPLY', 4, split.outputs['Y']))
            g.connect(g.math('MULTIPLY', opacity, tip), shader.inputs['Alpha'])
            mat.surface_render_method = 'BLENDED'
            tree.links.new(ramp.outputs[0], shader.inputs['Emission Color'])


def preview(collection, size=128):
    """A small orthographic relief made from the actual triangles, offline."""
    points, faces = [], []
    eye = Vector((0.48, -1, 0.38)).normalized()
    right = Vector((-eye.y, eye.x, 0)).normalized()
    up = eye.cross(right)
    for obj in collection.objects:
        if obj.type != 'MESH' or obj.hide_render:
            continue
        start = len(points)
        for v in obj.data.vertices:
            p = obj.matrix_world @ v.co
            points.append((p.dot(right), p.dot(up), p.dot(eye)))
        faces.extend(tuple(start + i for i in f.vertices) for f in obj.data.polygons)
    if not faces:
        raise ValueError('Asset has no visible triangles')
    tree = BVHTree.FromPolygons(points, faces, all_triangles=True)
    x, y, z = zip(*points)
    pitch = max(max(x) - min(x), max(y) - min(y)) / (size - 10)
    cx, cy, top = (min(x) + max(x)) / 2, (min(y) + max(y)) / 2, max(z) + pitch
    pixels = []
    for j in range(size):
        for i in range(size):
            _, n, _, _ = tree.ray_cast((cx + (i-size/2)*pitch, cy + (j-size/2)*pitch, top), (0, 0, -1))
            if n is None:
                pixels.extend((0, 0, 0, 0))
            else:
                tone = 0.48 + 0.48 * n.dot(Vector((-0.4, 0.7, 0.56)))
                pixels.extend((tone, tone, tone, 1))
    thumb = collection.preview_ensure()
    thumb.image_size = (size, size)
    thumb.image_pixels_float = pixels


def _is_hidden(obj):
    return bool(obj.get('hidden')) or (obj.get('visible') is False)


def import_asset(path, catalog_id, *, thumbnail=True, pixel=None):
    path = Path(path)
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(path), import_pack_images=True, import_scene_as_collection=False,
                              import_shading='NORMALS', merge_vertices=False, export_import_convert_lighting_mode='SPEC')
    objects = set(bpy.data.objects) - before
    root = next(o for o in objects if o.get('part') == 0)
    root_hidden = _is_hidden(root)
    collection = bpy.data.collections.new(path.stem)
    bpy.context.scene.collection.children.link(collection)
    materials = set()
    for obj in sorted(objects, key=lambda o: o.name):
        for link in list(obj.users_collection):
            link.objects.unlink(obj)
        collection.objects.link(obj)
        parent = obj
        while parent and not _is_hidden(parent):
            parent = parent.parent
        obj.hide_render = root_hidden or (parent is not None)
        obj.hide_viewport = obj.hide_render
        obj.visible_shadow = obj.get('shadow', True)
        if obj.type == 'EMPTY':
            obj.empty_display_size = 0.015
            if obj.get('anchor'):
                obj.empty_display_type = 'ARROWS'
        elif obj.type == 'LIGHT':
            if obj.get('fixture'):
                spec = json.loads(obj['fixture'])
                if spec['area']:
                    obj.data.type = 'AREA'
                    obj.data.shape = 'DISK' if spec['shape'] == 'disc' else 'RECTANGLE'
                    obj.data.size, obj.data.size_y = spec['size']
                    obj.data.energy = spec['flux'] / LUMENS_PER_WATT
                else:
                    energy = obj.data.energy
                    obj.data.type = 'SPOT'
                    obj.data.energy = energy
                    if spec['beam']:
                        obj.data.spot_size = 2 * spec['beam']['angle']
                        obj.data.spot_blend = spec['beam']['penumbra']
            if obj.data.type in ('POINT', 'SPOT'):
                if obj.get('flame'):
                    obj['radius'] = max(obj['radius'], 0.1)
                    scene = bpy.context.scene
                    period = scene.frame_end - scene.frame_start + 1
                    seconds = period * scene.render.fps_base / scene.render.fps
                    phase = f'(2*pi*(frame-{scene.frame_start})/{period})'
                    beat = max(1, round((11 + int(obj['part']) % 5)*seconds/6))
                    fast = max(1, round(31*seconds/6))
                    drive(obj.data, f'{obj.data.energy}*(1+0.055*sin({beat}*{phase})+0.03*sin({fast}*{phase}))', 'energy')
                obj.data.shadow_soft_size = obj.get('radius', 0.01)
            obj.data.use_shadow = obj.get('shadow', True)
        elif obj.type == 'MESH':
            materials.update(m for m in obj.data.materials if m)
    surfaces(path, materials, objects)
    # Apply face-area weighted normals after any bending deformation (shape keys, caches or benders).
    for obj in objects:
        if obj.type == 'MESH' and (obj.get('bends') or obj.data.shape_keys or any(m.type in ('MESH_CACHE', 'ARMATURE') for m in obj.modifiers)):
            weighted_normals(obj)
    # Optionally scale imported Three.js pixel-unit bump heights into metres.
    if pixel is not None:
        for mat in materials:
            for n in mat.node_tree.nodes if mat.node_tree else ():
                if n.type == 'BUMP':
                    n['height'] = n.get('height', n.inputs['Distance'].default_value)
                    n.inputs['Distance'].default_value = n['height'] * float(pixel)
                    n.inputs['Filter Width'].default_value = 1.0
    collection.asset_mark()
    asset = collection.asset_data
    asset.catalog_id = catalog_id
    asset.description = root['builder'] + ' in metres'
    for tag in ('NEngine', root['builder'], 'Metric'):
        asset.tags.new(tag)
    collection['options'] = root['options']
    bpy.context.view_layer.update()
    if thumbnail:
        preview(collection)
    return collection
