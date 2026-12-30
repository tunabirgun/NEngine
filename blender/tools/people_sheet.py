# SPDX-License-Identifier: GPL-3.0-or-later
"""Close pictures of named objects on one sheet, for looking at what a check reported.

blender SCENE.blend -b --python-exit-code 1 -P tools/people_sheet.py -- SHEET.png SIZE SAMPLES 'NAME@FRAME:AZIMUTH:ELEVATION:HALFHEIGHT' ...

The camera follows each object at the given frame. Azimuth 0 looks from Blender's -Y side, 90 from +X; HALFHEIGHT
is half the picture height in metres (1.05 shows a standing person, .6 the upper body). The scene is not saved.
"""
from math import atan, cos, radians, sin
from pathlib import Path
import sys
import tempfile

import bpy
from mathutils import Vector
import numpy as np


def middle(name):
    """Middle of an object as it is shown now: the median of its points across, half its height."""
    e = bpy.data.objects[name].evaluated_get(bpy.context.evaluated_depsgraph_get())
    m = e.to_mesh()
    v = np.empty(3 * len(m.vertices))
    m.vertices.foreach_get('co', v)
    e.to_mesh_clear()
    v = v.reshape(-1, 3) @ np.array(e.matrix_world.to_3x3()).T + np.array(e.matrix_world.translation)
    return Vector((*np.median(v[:, :2], axis=0), (v[:, 2].min() + v[:, 2].max()) / 2))


def main(out, size, samples, *wanted, distance=5.):
    if not wanted:
        raise SystemExit(__doc__)
    size, scene = int(size), bpy.context.scene
    r = scene.render
    r.resolution_x = r.resolution_y = size
    r.resolution_percentage = 100
    r.image_settings.file_format, r.image_settings.color_depth = 'PNG', '8'
    scene.eevee.taa_render_samples = int(samples)
    lens = bpy.data.cameras.new('Sheet')
    camera = bpy.data.objects.new('Sheet', lens)
    scene.collection.objects.link(camera)
    scene.camera, lens.sensor_fit, lens.clip_start, lens.clip_end = camera, 'VERTICAL', .1, 16000
    tiles = []
    with tempfile.TemporaryDirectory() as folder:
        for k, want in enumerate(wanted):
            name, rest = want.rsplit('@', 1)
            frame, azimuth, elevation, half = (float(x) for x in rest.split(':'))
            scene.frame_set(int(frame))
            azimuth, elevation = radians(azimuth), radians(elevation)
            back = Vector((cos(elevation) * sin(azimuth), -cos(elevation) * cos(azimuth), sin(elevation)))
            camera.location = middle(name) + back * distance
            camera.rotation_euler = back.to_track_quat('Z', 'Y').to_euler()
            lens.angle_y = 2 * atan(half / distance)
            r.filepath = str(Path(folder) / f'{k}.png')
            bpy.ops.render.render(write_still=True)
            image = bpy.data.images.load(r.filepath)
            p = np.empty(4 * size * size, 'f4')
            image.pixels.foreach_get(p)
            tiles.append(p.reshape(size, size, 4))
            bpy.data.images.remove(image)
            print('SHEET', want, flush=True)
    wide = min(5, len(tiles))
    rows = -(-len(tiles) // wide)
    sheet = np.zeros((rows * size, wide * size, 4), 'f4')
    sheet[..., 3] = 1.
    for k, tile in enumerate(tiles):
        y, x = (rows - 1 - k // wide) * size, k % wide * size
        sheet[y:y + size, x:x + size] = tile
    image = bpy.data.images.new('Sheet', wide * size, rows * size)
    image.pixels.foreach_set(sheet.ravel())
    image.filepath_raw, image.file_format = str(Path(out).resolve()), 'PNG'
    image.save()


if __name__ == '__main__':
    main(*(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else ('', 0, 0)))
