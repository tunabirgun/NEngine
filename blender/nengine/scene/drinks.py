# SPDX-License-Identifier: GPL-3.0-or-later
"""Repeated, independently seekable tumbler sips for the two drinking activities."""
from dataclasses import dataclass
from math import acos, atan, ceil, exp, isfinite, pi, sin, sqrt
import re

import numpy as np

from ..engine.characters.drinking import FLUID_APPEARANCE, applyDrinkSequence, createFluidVesselVisual
from ..engine.core import three as T
from ..engine.core.math import glide
from ..engine.js import Obj
from ..engine.kinematics.fluid_dynamics import FLUID_PRESETS, VESSEL_PROFILES, vesselHeightForFill


@dataclass(frozen=True)
class _Foam:
    depth: float
    color: str
    half_life: float


@dataclass(frozen=True)
class _Fizz:
    trails: int
    beads: int
    radius: float
    rate: float
    wander: float
    color: str


@dataclass(frozen=True)
class _Drink:
    color: str
    roughness: float
    opacity: float
    damping: float
    seconds: float
    sip_seconds: float
    skew: float
    sip_ml: int
    foam: _Foam | None = None
    gas: _Fizz | None = None


def _classic(key, seconds, sip_seconds, skew, sip_ml):
    look = FLUID_APPEARANCE[key]
    return _Drink(look.color, look.roughness, look.opacity, FLUID_PRESETS[key].viscosityDamping,
                  seconds, sip_seconds, skew, sip_ml)


# Match src/library/vessels/beverages.js and src/kinematics/fluid_dynamics.js.
# Keep the first five Blender enum slots and their cycle lengths stable for saved scenes.
DRINKS = {
    'water': _classic('water', 5.4, .4, 0, 19),
    'coffee': _classic('coffee', 5.4, .48, .04, 9),
    'tea': _Drink('#6E260A', .1, .84, .06, 5.4, .48, -.04, 11),
    'liquor': _Drink('#C87526', .09, .72, .075, 5.4, .43, -.09, 8),
    'beer': _Drink('#CF7617', .14, .76, .115, 5.4, .448, .08, 18,
                   _Foam(.009, '#FFF1CA', 46),
                   gas=_Fizz(13, 4, .0009, .84, .0032, '#FFE4A2')),
    'wine': _classic('wine', 5.7, .45, -.08, 12),
    'whiskey': _classic('whiskey', 5.9, .43, -.12, 7),
    'vodka': _Drink('#DFE7EA', .045, .29, .07, 4.8, .43, -.15, 6),
    'rum': _Drink('#8D411C', .12, .8, .085, 5.8, .43, -.06, 7),
    'lager': _Drink('#E9A429', .095, .64, .1, 5.1, .448, .08, 20,
                    _Foam(.0065, '#FFF7DF', 32),
                    gas=_Fizz(14, 5, .00078, 1.05, .0022, '#FFF1BF')),
    'stout': _Drink('#351B13', .24, .96, .15, 5.9, .49, .18, 15,
                    _Foam(.012, '#D6AD7A', 98),
                    gas=_Fizz(24, 5, .00035, .39, .0012, '#CAA478')),
    'espresso': _Drink('#321509', .15, 1, .12, 5.2, .48, .12, 6,
                       _Foam(.0032, '#BB6E32', 28)),
    'cappuccino': _Drink('#A56537', .29, 1, .19, 6.0, .51, .26, 9,
                         _Foam(.014, '#FFF3D9', 74)),
    'latte': _Drink('#D4A475', .24, 1, .13, 5.8, .5, .16, 11,
                    _Foam(.004, '#F8E4C6', 49)),
    'hotChocolate': _Drink('#613221', .27, 1, .17, 6.2, .53, .32, 8,
                           _Foam(.0025, '#B57D54', 20)),
    'matcha': _Drink('#738B34', .3, .98, .107, 5.7, .48, .09, 10,
                     _Foam(.0045, '#B8C970', 24)),
    'milk': _Drink('#FFF7E8', .21, 1, .095, 5.1, .47, .13, 16),
    'oatMilk': _Drink('#E5D2AF', .26, .97, .125, 5.5, .47, .19, 15),
    'orangeJuice': _Drink('#F68F11', .28, .95, .11, 5.3, .47, .17, 17),
    'appleJuice': _Drink('#E6A02D', .11, .66, .072, 5.0, .4, .055, 18),
    'lemonade': _Drink('#F5E382', .15, .73, .067, 5.1, .4, .025, 17),
    'smoothie': _Drink('#B94C64', .49, 1, .22, 6.5, .55, .48, 10),
    'milkshake': _Drink('#F2C1B2', .39, 1, .245, 6.8, .58, .59, 8,
                        _Foam(.008, '#FFE7DA', 81)),
    'ayran': _Drink('#EAEDE2', .32, 1, .145, 5.6, .5, .24, 14,
                    _Foam(.011, '#FCFFF6', 38)),
    'sparklingWater': _Drink('#BCE1EA', .045, .38, .062, 5.2, .46, 0, 16,
                             gas=_Fizz(15, 4, .00093, 1.46, .0055, '#F1FDFF')),
    'cola': _Drink('#4B1D0C', .11, .92, .088, 5.5, .46, .08, 14,
                   _Foam(.005, '#E1B385', 2.8),
                   gas=_Fizz(17, 4, .00105, 1.28, .0045, '#E5B679')),
    'gingerAle': _Drink('#E6B954', .083, .55, .082, 5.3, .46, .08, 15,
                        gas=_Fizz(12, 5, .00082, 1.19, .0037, '#FFF0BC')),
    'champagne': _Drink('#EED687', .065, .49, .092, 5.9, .46, .08, 10,
                        gas=_Fizz(6, 11, .00056, .95, .00012, '#FFFADE')),
    'whiteWine': _Drink('#E7D79D', .085, .51, .058, 5.6, .44, -.11, 13),
    'roseWine': _Drink('#E88777', .098, .63, .061, 5.7, .44, -.095, 12),
    # Aniseed oil falls out of solution when water is added: milky, faintly blue.
    'raki': _Drink('#E9EEEC', .16, .93, .072, 5.6, .43, -.05, 9),
    'turkishCoffee': _Drink('#24100A', .2, 1, .13, 5.6, .5, .16, 6,
                            _Foam(.0022, '#8A5A34', 60)),
    'cider': _Drink('#CD821F', .13, .69, .098, 5.4, .46, .08, 16,
                    _Foam(.002, '#F7E7BC', 6),
                    gas=_Fizz(9, 4, .00071, .9, .0028, '#FFE1A1')),
}
_GLASS = VESSEL_PROFILES.tumbler
_SIDES = 64
_ANGLES = np.linspace(-pi, pi, _SIDES, endpoint=False) + pi / _SIDES
# An equal-area polygon keeps a brim-full mesh at the engine's frustum capacity.
_SCALE = sqrt((2 * pi / _SIDES) / sin(2 * pi / _SIDES))
_BASE = _SCALE * _GLASS.rBottom
_RIM = _SCALE * _GLASS.rTop
_FLARE = (_RIM - _BASE) / (_GLASS.yMax - _GLASS.yMin)


def drink_label(key):
    return 'Rosé Wine' if key == 'roseWine' else re.sub(r'([A-Z])', r' \1', key).title()


def _section(level, slope):
    """Cut the inner frustum with y = level - slope*z, in the engine's Y-up frame."""
    p = _GLASS
    angles = _ANGLES
    # If the far floor emerges, spread both rings over just the wet arc.
    if slope and level - abs(slope) * _BASE < p.yMin:
        half = acos(min(1., (p.yMin - level) / (abs(slope) * _BASE)))
        angles = _ANGLES * (half / pi) + (pi if slope < 0 else 0)
    x, z = np.sin(angles), -np.cos(angles)
    radius = (_BASE + _FLARE * (level - p.yMin)) / (1 + _FLARE * slope * z)
    bottom = np.column_stack((_BASE * x, np.full(_SIDES, p.yMin), _BASE * z))
    top = np.column_stack((radius * x, level - slope * radius * z, radius * z))
    return np.vstack((bottom.mean(axis=0), bottom, top, top.mean(axis=0)))


def _liquid(fill, pitch, faces):
    """Solve for the plane that encloses the requested volume in the actual keyed mesh."""
    p = _GLASS
    if pitch == 0:
        return _section(vesselHeightForFill(p, fill), 0.)
    target = fill * p.capacityMl * 1e-6

    def volume(level, slope):
        a, b, c = _section(level, slope)[faces].transpose(1, 0, 2)
        return np.einsum('ij,ij->', a, np.cross(b, c)) / 6

    # If the plane reaches the rim, keep it there and limit its slope instead
    # of losing volume before the planned sip.
    rim = p.yMax - abs(pitch) * _RIM
    if volume(rim, pitch) < target:
        low, high = 0., abs(pitch)
        for _ in range(20):
            mid = (low + high) / 2
            if volume(p.yMax - mid * _RIM, mid) > target:
                low = mid
            else:
                high = mid
        return _section(p.yMax - low * _RIM, low if pitch >= 0 else -low)
    low, high = p.yMin - abs(pitch) * _BASE, rim
    for _ in range(20):
        mid = (low + high) / 2
        if volume(mid, pitch) < target:
            low = mid
        else:
            high = mid
    return _section((low + high) / 2, pitch)


def _foam(kit, mesh, faces, foam):
    # An open skin on the top and upper wall, with no second closed drink volume.
    geo = T.BufferGeometry()
    geo.setAttribute('position', T.Float32BufferAttribute((_SIDES * 2 + 1) * 3, 3))
    geo.setIndex((faces[(faces != 0).all(axis=1)] - 1).ravel().tolist())
    head = T.Mesh(geo, kit.mat(foam.color, .78, 0))
    head.name = mesh.name.removesuffix('.liquid') + ' head'
    mesh.add(head)
    points = np.asarray(geo.attributes.position.array).reshape(-1, 3)

    def update(coords, thickness):
        head.visible = thickness > .00001
        points[:] = coords[1:]
        top = points[_SIDES:-1]
        bottom = points[:_SIDES]
        fraction = np.minimum(1., thickness / np.maximum(1e-8, top[:, 1] - bottom[:, 1]))
        bottom[:] = top + (bottom - top) * fraction[:, None]
        points[:, (0, 2)] *= 1.0003
        points[_SIDES:, 1] += .00002

    return update


def _bubbles(kit, mesh, gas):
    """One fixed-topology shape track for the entire glass."""
    count = gas.trails * gas.beads
    template = T.IcosahedronGeometry(1, 0)
    vertices = np.asarray(template.attributes.position.array).reshape(-1, 3)
    unit, index = np.unique(vertices, axis=0, return_inverse=True)
    geo = T.BufferGeometry()
    geo.setAttribute('position', T.Float32BufferAttribute(count * unit.size, 3))
    slots = np.arange(count)
    geo.setIndex((index.ravel() + len(unit) * slots[:, None]).ravel().tolist())
    bubbles = T.Mesh(geo, kit.mat(gas.color, .09, 0, Obj(transparent=True, opacity=.72, depthWrite=False)))
    bubbles.name = mesh.name.removesuffix('.liquid') + ' bubbles'
    mesh.add(bubbles)
    points = np.asarray(geo.attributes.position.array).reshape(count, len(unit), 3)

    # Stable nucleation sites and staggered rise phases, as in vessels/beverages.js.
    site, bead = np.divmod(slots, gas.beads)
    angle = 2.399963 * site
    radius = .84 * _BASE * np.sqrt((site * .73) % 1)
    start = np.column_stack((radius * np.cos(angle), np.full(count, _GLASS.yMin), radius * np.sin(angle)))
    speed = gas.rate * (.8 + .4 * ((site * .67) % 1))
    phase = (site * .618034) % 1

    def update(coords, thickness, seconds):
        # Use the solved surface, which can be shallower than the requested tilt at the rim.
        top = coords[_SIDES + 1:-1]
        span = top[np.argmax(top[:, 2])] - top[np.argmin(top[:, 2])]
        up = np.array([0., span[2], -span[1]])
        up /= np.linalg.norm(up)
        ceiling = coords[-1] @ up - thickness
        rise = ceiling - start @ up
        u = (seconds * speed + phase + bead / gas.beads) % 1
        centres = start + (rise * u)[:, None] * up
        drift = 2 * pi * (u + bead * .38 + phase)
        centres[:, 0] += gas.wander * u * np.cos(drift)
        centres[:, 2] += gas.wander * u * np.sin(drift)
        height = centres[:, 1] - _GLASS.yMin
        wall = .95 * (_BASE + _FLARE * height) - np.hypot(centres[:, 0], centres[:, 2])
        gap = np.minimum(np.minimum(wall, height), ceiling - centres @ up)
        size = gas.radius * (.34 + .66 * u) * np.minimum(1., np.minimum(u, 1 - u) * 12)
        size = np.maximum(0., np.minimum(size, .8 * gap))
        # Inactive slots collapse inside the glass. Topology never changes during a bake.
        centres[gap < 0] = (coords[0] + coords[-1]) / 2
        bubbles.visible = mesh.visible and bool(np.any(size > 0))
        points[:] = centres[:, None, :] + size[:, None, None] * unit

    return update


def drink_take(stage, figure, base, surface_y, *, fluid='water', fill=.72, sips=1, sip_ml=None):
    p = _GLASS
    if fluid not in DRINKS:
        raise ValueError('Choose a drink from ' + ', '.join(DRINKS))
    if (not isinstance(sips, int) or isinstance(sips, bool) or not 1 <= sips <= 32
            or not isfinite(fill) or not 0 < fill <= 1):
        raise ValueError('Choose 1 to 32 sips and an initial fill in (0, 1]')
    amount = min(.24, fill * .4) if sip_ml is None else sip_ml / p.capacityMl
    if not isfinite(amount) or amount <= 0:
        raise ValueError('Sip size must be positive and finite')
    count = sips if sips * amount <= fill else ceil(fill / amount)
    kit = stage.kit
    glass = kit.anchor(stage.root, 'Tumbler')
    shell = kit.mat('#D1E4E2', .12, 0, Obj(transparent=True, opacity=.24, depthWrite=False))
    # Leave room between the transparent shell and the keyed boundary to avoid coplanar faces.
    gap = .00015
    outline = [[0, 0], [p.baseOuterRadius, 0], [p.rimOuterRadius, p.yMax],
               [p.rTop + gap, p.yMax], [p.rBottom + gap, p.yMin - gap], [0, p.yMin - gap]]
    kit.lathe(glass, shell, outline, 0, 0, 0, _SIDES).name = 'Glass'
    finish = DRINKS[fluid]
    paint = kit.mat(finish.color, finish.roughness, 0, Obj(transparent=finish.opacity < 1,
                    opacity=finish.opacity, depthWrite=finish.opacity == 1))
    paint.name = 'liquid.' + fluid
    mesh = createFluidVesselVisual(kit, glass, Obj(fill=fill, segments=_SIDES, material=paint)).mesh
    mesh.name = drink_label(fluid) + '.liquid'
    points = np.asarray(mesh.geometry.attributes.position.array).reshape(-1, 3)
    faces = np.asarray(mesh.geometry.index.array).reshape(-1, 3)
    foam = _foam(kit, mesh, faces, finish.foam) if finish.foam else None
    bubbles = _bubbles(kit, mesh, finish.gas) if finish.gas else None

    def evaluate(seconds):
        seconds = max(0., min(count * finish.seconds, seconds))
        cycle = seconds / finish.seconds
        i = min(int(cycle), count - 1)
        u = cycle - i
        initial = max(0., fill - i * amount)
        sip = min(initial, amount)
        # Keep the engine's lip pivot. A thicker drink drains later within the sip.
        t = max(0., min(1., .5 + (u - .575) * finish.seconds / finish.sip_seconds))
        current = initial - sip * glide(0., 1., t - finish.skew * t * (1 - t))
        tilt = atan((p.yMax - vesselHeightForFill(p, current)) / p.rTop)
        result = applyDrinkSequence(figure, base, Obj(
            u=u, duration=finish.seconds, preset='tumbler', vessel=glass, surfaceY=surface_y,
            fillStart=current, sipAmount=0., maxTilt=tilt, hold='wrap_body',
            damping=finish.damping, sloshTaps=1))
        state = result.fluidState
        mesh.visible = state.fill > 1e-8
        mesh.userData.neVolumeMl = state.volumeMl
        up = T.Vector3(0, 1, 0).applyQuaternion(glass.quaternion.clone().invert())
        pitch = up.z / up.y
        # Small damped return wave after the glass is set down.
        age = max(0., (u - .87) * finish.seconds)
        phase = state.slosh.omega1 * age
        pitch += .025 * np.sin(phase) * exp(-finish.damping * phase) * (1 - glide(.94, 1., u))
        points[:] = _liquid(state.fill, pitch, faces) if mesh.visible else _section(p.yMin + .0001, 0.)
        thickness = 0.
        if foam:
            thickness = finish.foam.depth * 2 ** (-seconds / finish.foam.half_life) * min(1., state.fill * 6)
            foam(points, thickness)
        if bubbles:
            bubbles(points, thickness, seconds)
        return result

    return stage.result(count * finish.seconds, evaluate)
