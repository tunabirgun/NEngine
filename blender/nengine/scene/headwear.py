# SPDX-License-Identifier: GPL-3.0-or-later
"""Attach the engine's procedural head accessories to a GNM head bone."""
from math import isfinite
import re

import bpy
from mathutils import Matrix, Vector
import numpy as np

from ..engine.characters.figures import createFigure, HAT_STYLES
from ..engine.characters.hair import FACE_HAIR, HAIR_STYLES
from ..engine.core.atelier import createAtelier
from ..engine.core.three import Group
from ..engine.js import Obj
from .rig import C, CONVERT
from .translated import objects


_CUTS = {
    'buzz': ('crop', dict(length=.40)),
    'skinFade': ('fade', dict(skinSides=True, length=.80)),
    'fullCurls': ('curly', dict(short=False, volume=1.35)),
    'bluntBob': ('bob', dict(fringe=True, length=.84, side=0)),
    'lowPonytail': ('ponytail', dict(height=-.025, length=.72)),
    'highBun': ('looseBun', dict(height=.123, size=.86)),
    'capCurls': ('underCap', dict(curl=True, length=1.15)),
}
_BEARDS = {
    'pencilMoustache': ('moustache', dict(length=.037, droop=.005, width=.007, depth=.006)),
    'chevron': ('moustache', dict(length=.050, droop=.020, width=.026, depth=.014)),
    'boxedBeard': ('shortBeard', dict(top=-.044, low=-.009)),
}


def _items(keys):
    labels = {'sweptBack1840s': '1840s swept back', 'flatcap': 'Flat cap', 'flatCap': 'Flat cap (alias)',
              'capCurls': 'Curls under a cap', 'scarfChin': 'Scarf tied under chin',
              'scarfNape': 'Scarf tied at nape', 'scarfShawl': 'Shawl', 'rectangle': 'Rectangular'}
    return tuple((key, labels.get(key, re.sub(r'([A-Z])', r' \1', key).capitalize()), '')
                 for key in ('none', *keys))


HAIR_ITEMS = _items((*vars(HAIR_STYLES), *_CUTS))
FACE_ITEMS = _items((*vars(FACE_HAIR), *_BEARDS))
EYEWEAR_ITEMS = _items(('round', 'oval', 'rectangle', 'sunglasses'))
HAT_ITEMS = _items(HAT_STYLES)


def validate_headwear(hair, face, glasses, hat):
    """Check styles before creating scene objects. Keep boolean glasses for older scripts."""
    eyewear = ('round' if glasses else 'none') if isinstance(glasses, bool) else glasses
    for name, value, items in (
        ('hair', hair, HAIR_ITEMS), ('facial hair', 'none' if face is None else face, FACE_ITEMS),
        ('eyewear', eyewear, EYEWEAR_ITEMS), ('hat', 'none' if hat is None else hat, HAT_ITEMS),
    ):
        if not isinstance(value, str) or not any(value == key for key, _, _ in items):
            raise ValueError(f'Unknown {name} style')


def _hair_spec(hair, face, hat, glasses, color, seed):
    model, cut = _CUTS.get(hair, (hair, {}))
    beard, trim = _BEARDS.get(face, (face, {}))
    # A high knot cannot fit inside a crown. Pin it below the brim instead.
    if hat and model == 'looseBun':
        model, cut = 'pinned', dict(height=-.028, size=.85)
    if hat and model == 'ponytail':
        cut = dict(cut, height=-.025)
    if glasses and model == 'bob':
        cut = dict(cut, fringe=False)
    return Obj(model=model, face=beard, faceOptions=Obj(**trim), color=color, seed=seed, **cut)


def _fit_frames(kit, head, style):
    # Retain the engine's hinges, bridge and frame rotation. Dimensions are in head-local metres.
    frames = [part for part in head.children if part.name.endswith('.lensFrame')]
    if style == 'rectangle':
        rim = [[.027, .010], [.024, .016], [.016, .018], [-.016, .018], [-.024, .016], [-.027, .010]]
        loop = [[x, y, 0] for x, y in rim] + [[-x, -y, 0] for x, y in rim]
        geometry = kit.pipe(Group(), frames[0].material, loop, .0026, 8, True).geometry
        for frame in frames:
            frame.geometry = geometry
    elif style == 'oval':
        for frame in frames:
            frame.scale.y = .68
    elif style == 'sunglasses':
        smoke = kit.mat('#192731', .18, .18)
        for frame in frames:
            lens = kit.egg(frame, smoke, 0, 0, 0, .027, .027, .0018, 24)
            lens.name = 'accessory.tintedLens'


def add_headwear(rig, collection, centre, scale, *, hair='crop', face=None, glasses=False,
                 hat=None, color='#3A2D25', seed=3):
    """Create accessories around the Y-up rest centre and bind them to head."""
    if not isinstance(rig, bpy.types.Object) or rig.type != 'ARMATURE' or 'head' not in rig.data.bones:
        raise ValueError('Expected an armature with a head bone')
    validate_headwear(hair, face, glasses, hat)
    if not isfinite(scale) or scale <= 0 or len(centre) != 3 or not all(isfinite(x) for x in centre):
        raise ValueError('Expected a finite centre and positive scale')
    face = None if face == 'none' else face
    hat = None if hat == 'none' else hat
    glasses = False if glasses == 'none' else glasses
    if hair == 'none' and not (face or glasses or hat):
        return []
    kit, root = createAtelier(), Group()
    spec = _hair_spec(hair, face, hat, glasses, color, seed)
    figure = createFigure(kit, root, Obj(name='accessory', hair=spec, glasses=bool(glasses), hat=hat))
    if glasses:
        _fit_frames(kit, figure.head, glasses)
    figure.head.updateWorldMatrix(True, True)
    world = np.array(figure.head.matrixWorld.elements).reshape(4, 4).T
    head_matrix = CONVERT @ Matrix(world.tolist()) @ CONVERT.inverted()
    transform = Matrix.Translation(Vector(C @ np.asarray(centre))) @ Matrix.Scale(scale, 4) @ head_matrix.inverted()
    made = []
    try:
        for part in figure.head.children:
            if not ('.hair' in part.name or part.name.endswith(('.lensFrame', '.temple', '.bridge', '.hat'))):
                continue
            made.extend(objects(part, collection))
        for obj in made:
            obj.data.transform(transform @ obj.matrix_world)
            if '.hair' in obj.name and obj.data.color_attributes and obj.active_material:
                layer = obj.data.color_attributes[0].data
                rgba = np.empty(len(layer)*4, 'f')
                layer.foreach_get('color', rgba)
                obj.active_material.diffuse_color = (*rgba.reshape(-1, 4)[:, :3].mean(0), 1.)
            obj.matrix_world = Matrix.Identity(4)
            obj.vertex_groups.new(name='head').add(list(range(len(obj.data.vertices))), 1.0, 'REPLACE')
            obj.parent = rig
            obj.modifiers.new('Head', 'ARMATURE').object = rig
        return made
    except Exception:
        for obj in made:
            mesh = obj.data
            bpy.data.objects.remove(obj, do_unlink=True)
            bpy.data.meshes.remove(mesh)
        raise
