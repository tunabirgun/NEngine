# SPDX-License-Identifier: GPL-3.0-or-later
"""Fit the native footwear last to the GNM shin, foot and toe bones."""
from functools import lru_cache

import bpy
import numpy as np

from ..engine.js import Obj, entries
from ..engine.library.footwear import LAST_LENGTH, ROWS, SHAFT_ROWS, footwearGeometry, footwearKind
from ..engine.characters.footwear import HEEL_ROOM, TOE_SPRING, WORN_LAST
from ..solver.gait import ANKLE, BALL, HEEL, SCALE, TOE
from .rig import C, material, object_in

SHOE_ITEMS = (
    ('derby', 'Derby', 'Open lacing and a welted sole'),
    ('sneaker', 'Sneakers', 'Lace-up shoes with rubber soles'),
    ('oxford', 'Oxfords', 'Closed lacing and a toe cap'),
    ('loafer', 'Loafers', 'Slip-on shoes with a penny strap'),
    ('monk', 'Monk straps', 'Buckle fastening and a toe cap'),
    ('chelsea', 'Chelsea boots', 'Ankle boots with elastic side panels'),
    ('workBoot', 'Work boots', 'Laced boots with lug soles'),
    ('longBoot', 'Tall boots', 'Calf-high boots with side zips'),
    ('pump', 'Pumps', 'Pointed toes and narrow heels'),
    ('strapShoe', 'Strap shoes', 'Heels with an instep strap'),
    ('slipper', 'Slippers', 'Soft shoes with a low back'),
)
_SEGMENTS = 36
_LENGTH = WORN_LAST.length*SCALE
_RATIO = _LENGTH/LAST_LENGTH


@lru_cache(maxsize=2*len(SHOE_ITEMS))
def _last(kind, side):
    spec = footwearKind(kind)
    measures = Obj(heel=min(spec.heel, HEEL_ROOM*SCALE/_RATIO), spring=min(spec.spring, TOE_SPRING))
    foot = None
    if not spec.shaft:
        foot = Obj(ankle=[0, ANKLE/_RATIO, -WORN_LAST.heel*SCALE/_RATIO],
                   half=[.035/_RATIO, .041/_RATIO], rise=.032/_RATIO)
    return footwearGeometry(Obj(kind=kind, side=side, length=_LENGTH, segments=_SEGMENTS,
                                measures=measures, foot=foot))


def boot_top(kind):
    """Return the boot rim height above the ankle for the trouser cut."""
    if not kind or not footwearKind(kind).shaft:
        return 0.
    return _last(kind, 'right').height-ANKLE


def _smooth(t):
    t = np.clip(t, 0., 1.)
    return t**3*(10+t*(6*t-15))


def _shaft_fit(leather, leg):
    # Match each outer shaft ring to the calf in sole space. Use the same
    # continuous transform for the lining, laces, zip and pull tab.
    rings = leather.reshape(-1, _SEGMENTS, 3)[ROWS:ROWS+SHAFT_ROWS+1]
    heights = rings[:, :, 1].mean(axis=1)
    sections = []
    for h in heights:
        band = leg[abs(leg[:, 1]-max(h, .012)) < .015][:, [0, 2]]
        sections.append((band.min(axis=0), band.max(axis=0)))
    lower, upper = np.array(sections).transpose(1, 0, 2)
    centre = (upper+lower)/2
    radius = (upper-lower)/2+.015
    original = rings[:, :, [0, 2]]
    origin = (original.max(axis=1)+original.min(axis=1))/2
    scale = 2*radius/np.ptp(original, axis=1)
    return heights, scale, centre-origin*scale


def _fit(model, side, short, src):
    foot, flat = model.rest[side+'_foot'], model.soles[short]
    parts = {role: np.array(g.attributes.position.array, float).reshape(-1, 3)
             for role, g in entries(src.parts)}
    # Match the rocker endpoints of the gait solver, including the welt.
    back = min(p[:, 2].min() for p in parts.values())
    front = max(p[:, 2].max() for p in parts.values())
    for pts in parts.values():
        pts[:, 0] *= 1.12
        pts[:, 1] -= ANKLE
        pts[:, 2] = (pts[:, 2]-back)*(HEEL+BALL+TOE)/(front-back)-HEEL
    boot = bool(src.measures.shaft)
    if boot:
        leg = model.vertices[model.vertices[:, 0]*foot[0] > 0]
        heights, scale, shift = _shaft_fit(parts['leather'], (leg-foot)@flat.T)
    for role, pts in parts.items():
        y = pts[:, 1]
        if boot:
            blend = _smooth((y+.032)/.056)
            for i, axis in enumerate((0, 2)):
                pts[:, axis] += blend*(pts[:, axis]*np.interp(y, heights, scale[:, i]-1)
                                      + np.interp(y, heights, shift[:, i]))
        # Match the height-dependent flex zones of createBend in characters/footwear.
        reach = .6*np.clip(y+ANKLE, 0., .06*SCALE)
        toe = _smooth((pts[:, 2]-BALL+.018*SCALE+reach)/(.022*SCALE+2*reach))
        shin = np.zeros_like(toe)
        if boot:
            shin = _smooth((y+.028*SCALE)/(.060*SCALE))
        elif role == 'sock':
            shin = _smooth((y+.012*SCALE)/(.024*SCALE))
        yield role, pts@flat+foot, ((1-toe)*(1-shin), toe*(1-shin), shin)


def _seat_feet(model, body, spec):
    # Keep the original bind mesh available to garment transfer and refitting.
    coords = model.vertices.copy()
    for side, short in (('right', 'R'), ('left', 'L')):
        foot, flat = model.rest[side+'_foot'], model.soles[short]
        ids = (coords[:, 0]*foot[0] > 0) & (coords[:, 1] < foot[1]+.024)
        points = (coords[ids]-foot)@flat.T
        x, y, z = points.T
        blend = _smooth((.024-y)/.05)
        x *= 1-blend*(1-.58*spec.width)
        z *= 1-.21*blend
        # Follow the heel seat and arch of createLast under the foot.
        t = (z+HEEL)/(HEEL+BALL+TOE)
        arch = np.clip((t-.20)/.44, 0., 1.)
        seat = _RATIO*(spec.sole+spec.heel*(1-arch**2*(3-2*arch)))+.003
        y += blend*(seat-.52*(y+ANKLE))
        coords[ids] = points@flat+foot
    if not body.data.shape_keys:
        body.shape_key_add(name='Basis')
    key = body.shape_key_add(name='Shoe fit', from_mix=False)
    key.data.foreach_set('co', (coords@C.T).astype('f').ravel())
    key.value = 1.


def add_shoes(model, rig, collection, kind='derby'):
    """Create a pair of skinned shoes on the active body."""
    colours = {'leather': (.19, .10, .06), 'sole': (.21, .14, .09),
               'edge': (.08, .06, .05), 'rubber': (.72, .70, .65),
               'lace': (.12, .09, .07), 'seam': (.12, .09, .07),
               'trim': (.32, .12, .10), 'metal': (.50, .42, .24),
               'lining': (.35, .28, .20), 'elastic': (.08, .07, .07),
               'sock': (.055, .061, .073)}
    objects, materials = [], {}
    for side, short in (('right', 'R'), ('left', 'L')):
        src = _last(kind, side)
        for role, pts, groups in _fit(model, side, short, src):
            mesh = bpy.data.meshes.new('Shoe')
            faces = np.asarray(src.parts[role].index.array, int).reshape(-1, 3)
            mesh.from_pydata(pts@C.T, [], faces)
            mesh.shade_smooth()
            if role not in materials:
                roughness = src.measures.gloss if role == 'leather' else .7
                materials[role] = material('Shoe '+role, colours.get(role, colours['leather']), roughness)
            mesh.materials.append(materials[role])
            obj = object_in(collection, side.title()+' Shoe '+role, mesh)
            for bone, weights in zip(('foot', 'toe_base', 'knee'), groups):
                if not np.any(weights):
                    continue
                group = obj.vertex_groups.new(name=side+'_'+bone)
                for i in np.flatnonzero(weights > 0):
                    group.add([int(i)], float(weights[i]), 'REPLACE')
            obj.parent = rig
            obj.modifiers.new('Shoe skin', 'ARMATURE').object = rig
            objects.append(obj)
    body = next((obj for obj in rig.children if obj.get('ne_gnm_body')), None)
    if body is not None and kind != 'derby':
        _seat_feet(model, body, src.measures)
    return objects
