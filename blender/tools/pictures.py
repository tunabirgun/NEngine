# SPDX-License-Identifier: GPL-3.0-or-later
"""Draw the small pictures of the sidebar: Blender -b --factory-startup --python tools/pictures.py -- [cycles] [name ...]

They show the objects, the materials ("material oak") and the lights ("light Calm") of the tables. The pictures are kept
with the source, so an installed add-on renders nothing. Without names only missing ones are made. With `cycles` the
processor draws them.
"""
from pathlib import Path
import sys

import bpy
from mathutils import Vector
import numpy as np

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
import nengine
from nengine.options import LIGHT_PRESETS, MATERIAL_CATALOG, OBJECTS
from nengine.options.catalogs import render_preview
from nengine.scene.materials import material

SIZE, PLACE = 160, root / 'nengine/library/pictures'


def save(name, pixels):
    image = bpy.data.images.new(name, SIZE, SIZE, alpha=True)
    image.pixels.foreach_set(pixels)
    image.file_format, image.filepath_raw = 'PNG', str(PLACE / f'{name}.png')
    image.save()


def shapes(mat):
    """A block and a ball, 30 and 18 cm high, so that boards, bricks and weave show at their real size."""
    bpy.ops.mesh.primitive_cube_add(location=(0, 0, 0.15))
    block = bpy.context.object
    block.scale = 0.22, 0.13, 0.15
    bpy.ops.object.transform_apply(location=False, rotation=False)
    block.modifiers.new('Bevel', 'BEVEL').width = 0.006
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.09, location=(0.2, -0.25, 0.09), segments=48, ring_count=24)
    bpy.ops.object.shade_smooth()
    for obj in (block, bpy.context.object):
        obj.data.materials.append(mat)


def picture(name, cycles):
    bpy.ops.wm.read_homefile(use_empty=True, use_factory_startup=True)
    if name.startswith('light '):
        return light(name, cycles)
    if name.startswith('material '):
        shapes(material(name.removeprefix('material ')))
    else:
        bpy.ops.nengine.add(kind=name)
    made = bpy.data.collections.new('Picture')
    for obj in [o for o in bpy.context.scene.objects if o.type == 'MESH']:
        made.objects.link(obj)
    render_preview(made, OBJECTS[name].home if name in OBJECTS else '', SIZE, transparent=True, cycles=cycles)
    pixels = np.empty(SIZE*SIZE*4, 'f')
    made.preview.image_pixels_float.foreach_get(pixels)
    save(name, pixels)


def light(name, cycles):
    """An armchair in the corner of a room."""
    scene = bpy.context.scene
    bpy.ops.nengine.add(kind='armchair')
    bpy.context.object.rotation_euler.z = 0.5
    for place, size, mat in (((0, 0, -0.05), (6, 4, 0.1), 'floorboard'), ((0, 1.0, 1.5), (6, 0.1, 3.2), 'ink')):
        bpy.ops.mesh.primitive_cube_add(size=1, location=place)
        bpy.context.object.scale = size
        bpy.context.object.data.materials.append(material(mat))
    camera = bpy.data.objects.new('Camera', bpy.data.cameras.new('Camera'))
    scene.collection.objects.link(camera)
    camera.location = 1.3, -3.1, 1.7
    camera.rotation_euler = (Vector((0, 0, 0.5))-camera.location).to_track_quat('-Z', 'Y').to_euler()
    camera.data.lens = 62
    scene.camera = camera
    bpy.ops.nengine.choose(kind='light', choice=name.removeprefix('light '))
    r, scene.cycles.samples, scene.cycles.device, scene.cycles.denoising_use_gpu = scene.render, 64, 'CPU', False
    r.engine = 'CYCLES' if cycles else 'BLENDER_EEVEE'
    r.resolution_x = r.resolution_y = SIZE
    r.filepath = str(PLACE / 'drawing.png')
    bpy.ops.render.render(write_still=True)
    image = bpy.data.images.load(r.filepath)
    pixels = np.empty(SIZE*SIZE*4, 'f')
    image.pixels.foreach_get(pixels)
    save(name, pixels)
    Path(r.filepath).unlink()


PLACE.mkdir(exist_ok=True)
nengine.register()
wanted = sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else []
cycles = 'cycles' in wanted
wanted = [n for n in wanted if n != 'cycles']
names = 'person', 'bookcase', *OBJECTS, *('material '+k for k in MATERIAL_CATALOG), *('light '+k for k in LIGHT_PRESETS)
for name in wanted or [n for n in names if not (PLACE / f'{n}.png').exists()]:
    picture(name, cycles)
