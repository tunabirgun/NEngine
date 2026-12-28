# SPDX-License-Identifier: GPL-3.0-or-later
"""Bring plans and objects of the translated engine (`nengine.engine`) into a Blender scene."""
from hashlib import blake2b
from math import isfinite
import re
from types import SimpleNamespace
import weakref

import bpy
from mathutils import Color
import numpy as np

from .. import own
from ..engine.characters.clothing import restClothes
from ..engine.characters.figures import RIG
from ..engine.js import undefined
from ..library import LUMENS_PER_WATT
from ..library.shading import weighted_normals
from ..solver import Walk
from ..solver.rig import limb, matrix
from .materials import SPECS, material as procedural_material, resolve_name, tag_wood_mesh
from .rig import C, CONVERT, bake, material, object_in

# Exact sRGB byte (0..255) -> scene-linear LUT for fast, pixel-faithful engine texture means.
_SRGB_LUT = np.array(
    [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in (i / 255.0 for i in range(256))],
    dtype=np.float64,
)
_TEX_STATS_CACHE = weakref.WeakKeyDictionary()

SPINE = ('root', 'hips', 'lumbar', 'thoracic', 'cervical', 'head')
LIMBS = ('thigh', 'shin', 'hip', 'knee', 'ankle', 'toe', 'upper', 'forearm', 'shoulder', 'elbow', 'wrist', 'hand')
FINGERS = tuple(f'{digit}{k}' for digit in ('thumb', 'index', 'middle', 'ring', 'little') for k in (1, 2, 3))


def size(figure):
    """Height of a figure relative to the add-on's body, which is 1.72 m tall."""
    return figure.scale*RIG.height/1.72


def place(node, scale):
    """World matrix of an engine node as a rigid motion of the 1.72 m body."""
    m = np.array(node.matrixWorld.elements).reshape(4, 4).T
    return matrix(m[:3, 3]/scale, m[:3, :3]/np.linalg.norm(m[:3, :3], axis=0))


def fingers(hand, scale):
    """Matrix of every part of a finger: z along it, y out of its back, as `solver.hands` has them."""
    root, flip = np.array(hand.root.matrixWorld.elements).reshape(4, 4).T, (-hand.side, 1, 1)  # the frame is a right hand
    points, ways, pads = (np.array(getattr(hand.frame, n)).reshape(5, -1, 3)*flip for n in ('points', 'dirs', 'pads'))
    turn = place(hand.root, scale)[:3, :3]
    for name, at, z, y in zip(FINGERS, points[:, :3].reshape(-1, 3), ways.reshape(-1, 3), -pads.reshape(-1, 3)):
        yield name, matrix((root @ (*at, 1))[:3]/scale, turn @ np.column_stack((np.cross(y, z), y, z)))


def joints(figure):
    """Matrix of every bone, read from the engine's figure as it stands now."""
    figure.root.updateWorldMatrix(True, True)
    scale = size(figure)

    def at(node):
        return place(node, scale)

    out = {name: at(getattr(figure, name)) for name in SPINE}
    for side, leg, arm in zip('RL', figure.legs, figure.arms):
        for chain, names in ((leg, ('thigh', 'shin', 'hip', 'knee')), (arm, ('upper', 'forearm', 'shoulder', 'elbow'))):
            # Joints come from the engine. The turn of a limb about its own length does not: the engine lets it spin.
            limb(out, side, names, *(at(node)[:3, 3] for node in (chain.start, chain.joint, chain.end)))
            for name, node in zip(names[2:], (chain.shoulder, chain.joint)):
                out[name+side] = at(node)
        out.update({'ankle'+side: at(leg.end), 'toe'+side: at(leg.toePivot),
                    'wrist'+side: at(arm.end), 'hand'+side: at(arm.rig.root)})
        if arm.rig.articulated:
            out |= {f'hand{side}_{name}': m for name, m in fingers(arm.rig, scale)}
    return out


def player(figure, plan):
    """Function that shows a plan at a time in seconds.

    The engine has three forms: `apply(seconds)` also moves objects, `at(seconds)` and `pose` only give a pose.
    `pose` counts frames where the plan has an `endFrame`, otherwise seconds. A plain function shows itself.
    """
    if callable(plan):
        return plan
    if plan.apply is not undefined:
        return plan.apply
    give = plan.pose if plan.pose is not undefined else plan.at
    pace = 60 if plan.endFrame is not undefined else 1
    return lambda t: figure.applyPose(give(t*pace))


class Act:
    """Part of a translated plan, in the form `rig.bake` reads: any frame alone, in any order."""

    def __init__(self, figure, plan, start=0.0, end=None, fps=60, breaks=()):
        if end is None:
            end = plan.endFrame/60 if plan.endFrame is not undefined else plan.duration
        self.figure, self.play, self.start, self.fps = figure, player(figure, plan), start, fps
        self.end = round((end-start)*fps)
        self.breaks = {(t-start)*fps for t in breaks if start < t < end}
        self.seen = {}

    def show(self, frame):
        self.play(self.start + frame/self.fps)

    def read(self, frame):
        self.show(frame)
        self.seen[frame] = joints(self.figure)
        return self.seen[frame]

    def pose(self, frame):
        return SimpleNamespace(joints=dict(self.seen.get(frame) or self.read(frame)))


def bound(rig):
    """The engine's joints when the body was bound. Files from before `ne_rest` use the first pose of the walk."""
    kept = rig.data.get('ne_rest')
    return {n: np.reshape(m, (4, 4)) for n, m in kept.items()} if kept else Walk().pose(0).joints


def rest_pose(rig):
    """Frame of every bone at rest. Bones without a joint of the engine, for example added fingers, use their own."""
    known = bound(rig)
    return {b.name: known.get(b.name, np.array(CONVERT.inverted() @ b.matrix_local)) for b in rig.data.bones}


def whole(act, bind, parents, engine):
    """Function that gives a pose of the act with a joint for every bone of `bind`.

    Bones that the plan does not have, or that have no frame of the engine, keep their place on their parent.
    """
    given = act.pose(0).joints.keys() & set(engine)
    still = [(n, parents[n], np.linalg.solve(bind[parents[n]], bind[n])) for n in bind if n not in given]

    def pose(frame):
        now = act.pose(frame)
        for name, parent, place_on in still:
            now.joints[name] = now.joints[parent] @ place_on
        now.joints = {name: now.joints[name] for name in bind}
        return now

    return pose


def perform(rig, act):
    """Key the add-on's person with a translated plan and return the new action."""
    from ..options.animation import part_bounds  # imports this package
    bind = rest_pose(rig)
    pose = whole(act, bind, {b.name: b.parent and b.parent.name for b in rig.data.bones}, bound(rig))
    plan = SimpleNamespace(end=act.end, breaks=act.breaks, pose=pose)
    restClothes(act.figure, lambda: bake(rig, plan, bind, part_bounds(rig)))  # bones do not wait for the engine's cloth
    rig.scale = (size(act.figure),)*3
    rig.animation_data.action.name = 'Translated Plan'
    return own.stamp(rig.animation_data.action)


def _is_stock_atelier_tex(tex):
    """True when tex is an unpainted lazy stock texture from core/atelier.py."""
    img = getattr(tex, 'image', None)
    if not img or img is undefined:
        return False
    if 'data' in getattr(img, '__dict__', ()):
        return False
    getters = getattr(img, '__dict__', {}).get('__getters__')
    getter = getters.get('data') if isinstance(getters, dict) else None
    return bool(getter and getattr(getter, '__module__', '').endswith('.atelier'))


def _read_tex_rgba_readonly(tex):
    """Return an `(H, W, 4)` uint8 array for a Three.js DataTexture WITHOUT mutating lazy `K.tex` images."""
    img = getattr(tex, 'image', None)
    if not img or img is undefined:
        return None
    w = int(getattr(img, 'width', 0) or 0)
    h = int(getattr(img, 'height', 0) or 0)
    if w <= 0 or h <= 0:
        return None
    d = img.__dict__
    if 'data' in d:
        buf = d['data']
        if buf is None or buf is undefined or len(buf) < w * h * 4:
            return None
        return np.asarray(buf, dtype=np.uint8).reshape(h, w, 4)
    # Lazy stock K.tex: read the closure's painter read-only so `img.__dict__['data']` stays absent!
    getters = d.get('__getters__')
    getter = getters.get('data') if isinstance(getters, dict) else None
    if getter is None or not getter.__closure__:
        return None
    free = dict(zip(getter.__code__.co_freevars, (c.cell_contents for c in getter.__closure__)))
    # Lazy surface_craft DataTexture: closure holds zero-arg numpy producer `data()`.
    data_fn = free.get('data')
    if callable(data_fn):
        arr = data_fn()
        return np.asarray(arr, dtype=np.uint8).reshape(h, w, 4)
    # Lazy stock K.tex DataTexture: closure holds `(w, h, fill)` where `fill._numpy` is a pure numpy painter.
    fill = free.get('fill')
    if fill is None or fill is undefined:
        return None
    fn_np = getattr(fill, '_numpy', None)
    if fn_np is not None:
        buf = fn_np(w, h)
        return np.asarray(buf, dtype=np.uint8).reshape(h, w, 4)
    # Pure Python fill fallback: 16x16 stratified sample (< 0.5 ms, never populates img.__dict__['data']).
    sw, sh = min(w, 16), min(h, 16)
    xs = np.linspace(0, max(0, w - 1), sw, dtype=int)
    ys = np.linspace(0, max(0, h - 1), sh, dtype=int)
    out = np.empty((sh, sw, 4), dtype=np.uint8)
    for iy, y in enumerate(ys):
        for ix, x in enumerate(xs):
            px = fill(int(x), int(y), w, h)
            out[iy, ix, 0] = max(0, min(255, int(round(px[0]))))
            out[iy, ix, 1] = max(0, min(255, int(round(px[1]))))
            out[iy, ix, 2] = max(0, min(255, int(round(px[2]))))
            out[iy, ix, 3] = 255
    return out


def _tex_stats(tex, *, masonry=False):
    """Cached exact linear mean RGB, scalar channel mean, and optional `(stone, mortar)` for coursed masonry."""
    if not tex or tex is undefined:
        return None
    try:
        cached = _TEX_STATS_CACHE.get(tex)
    except TypeError:
        cached = None
    if cached is not None and (not masonry or 'mortar' in cached):
        return cached
    arr = _read_tex_rgba_readonly(tex)
    if arr is None or arr.size == 0:
        return None
    lin = _SRGB_LUT[arr[:, :, :3]]
    mean = tuple(float(v) for v in lin.mean(axis=(0, 1)))
    info = dict(cached) if cached else {'mean': mean}
    info['mean'] = mean
    info['scalar'] = float(arr[:, :, 0].mean()) / 255.0
    if masonry and 'mortar' not in info:
        # Detect horizontal bed-joint rows (mortar runs full width across coursed stone/brick/tile textures).
        luma = 0.2126 * lin[:, :, 0] + 0.7152 * lin[:, :, 1] + 0.0722 * lin[:, :, 2]
        row_l = luma.mean(axis=1)
        med = float(np.median(row_l))
        if med > 1e-5:
            dark_rows = row_l < med * 0.80
            light_rows = row_l > med * 1.24
            m_rows = dark_rows if dark_rows.sum() >= light_rows.sum() else light_rows
            n_m = int(m_rows.sum())
            if 1 <= n_m <= max(1, int(0.35 * len(row_l))):
                mortar_rgb = tuple(float(v) for v in lin[m_rows].mean(axis=(0, 1)))
                m_l = 0.2126 * mortar_rgb[0] + 0.7152 * mortar_rgb[1] + 0.0722 * mortar_rgb[2]
                # Exclude pixels near mortar luminance (both bed and vertical head joints) to get pure stone mean.
                mid_l = 0.5 * (med + m_l)
                stone_mask = (luma > mid_l) if m_l < med else (luma < mid_l)
                if stone_mask.mean() > 0.45:
                    info['stone'] = tuple(float(v) for v in lin[stone_mask].mean(axis=0))
                    info['mortar'] = mortar_rgb
        info.setdefault('stone', mean)
        info.setdefault('mortar', None)
    try:
        _TEX_STATS_CACHE[tex] = info
    except TypeError:
        pass
    return info


def colour(look):
    """Exact linear mean colour of a translated material, including its texture map without mutating lazy K.tex."""
    rgb = tuple(look.color.toArray()) if getattr(look, 'color', None) and look.color is not undefined else (1.0, 1.0, 1.0)
    tex = getattr(look, 'map', None)
    stats = _tex_stats(tex) if tex and tex is not undefined else None
    if stats is not None:
        rgb = tuple(float(a * b) for a, b in zip(rgb, stats['mean']))
    return rgb


def _float_attr(obj, name, fallback=None):
    val = getattr(obj, name, undefined)
    if val is None or val is undefined:
        return fallback
    f = float(val)
    return f if isfinite(f) else fallback


def _pack_tex(tex, label, srgb=True):
    """Pack a Three.js DataTexture into a Blender image only when bespoke artwork is needed."""
    arr = _read_tex_rgba_readonly(tex)
    if arr is None or arr.size == 0:
        return None
    if bool(getattr(tex, 'flipY', False)):
        arr = arr[::-1].copy()
    h, w, _ = arr.shape
    bl = bpy.data.images.new(label, w, h, alpha=True, is_data=not srgb)
    bl.colorspace_settings.name = 'sRGB' if srgb else 'Non-Color'
    bl.pixels.foreach_set((arr.astype(np.float32) / 255.0).ravel())
    bl.pack()
    return own.stamp(bl)


_ARTWORK_TOKENS = (
    'spine', 'cover', 'blotter', 'dial', 'clockface', 'painting', 'portrait', 'sign',
    'label', 'plaque', 'screen', 'display', 'poster', 'chart', 'rug', 'parquet',
    'sheet.', 'paving', 'inlay', 'stained', 'newspaper', 'scroll', 'endband', 'headscarf',
)

_HAIR_RE = re.compile(r'(?<![a-z])(hair|beard|moustache|mustache|eyebrow|brow|sideburn|bun|braid|ponytail)(?![a-z])')
_GARMENT_TOKENS = (
    'garment.', 'shirt', 'jumper', 'sweater', 'knit', 'cardigan', 'coat', 'jacket',
    'trouser', 'skirt', 'dress', 'robe', 'sleeve', 'collar', 'lapel', 'cuff',
    'pelvis', 'torso', 'waistcoat', 'scarf', 'tunic', 'vest', 'hat', 'beret',
    'stocking', 'sock', 'glove', 'cloak', 'shawl', 'headscarf',
)
_FOOTWEAR_TOKENS = ('shoevamp', 'toecap', 'shoe', 'boot', 'midsole', 'outsole', 'heel', 'tongue')
_SKIN_TOKENS = ('.skin', 'skin', 'skull', 'neck', 'mitt', 'thumb', 'finger', 'palm', 'wrist', 'ear', 'nose')
_PAINTED_WOOD_HINTS = (
    'swatch.', 'paint', 'enamel', 'lacquer', 'sash', 'mullion', 'casing', 'frame', 'rail',
    'stile', 'moulding', 'trim', 'panel', 'skirting', 'plinth', 'baseboard', 'cornice', 'door', 'shutter',
)
_SPECIES_TOKENS = (
    'oak', 'walnut', 'mahogany', 'pine', 'ebony', 'bamboo', 'floorboard', 'wainscot',
    'teak', 'cherry', 'birch', 'cedar', 'maple', 'beech', 'ashwood', 'timber', 'plank', 'wood',
)
_UPHOLSTERY_PART_NAMES = frozenset((
    'seat', 'pad', 'cushion', 'mattress', 'pillow', 'bolster', 'sling', 'strap',
    'cover', 'wrap', 'deck', 'beanbag', 'piping', 'band',
    'quilt', 'shade', 'curtain', 'drape', 'rug', 'tape', 'fabric',
))
_DARK_CLOTH_SWATCHES = frozenset((
    'slate', 'umber', 'espresso', 'charcoal', 'accent', 'oxblood', 'olive', 'ember',
))

# Extra object finish names (arch STOCK, vessel FINISHES, finish.*/glass.* prefixes) mapped locally.
_FINISH_ALIASES = {
    'darkTimber': 'walnut', 'cypress': 'pine', 'cherry': 'mahogany', 'aged_cherry': 'mahogany',
    'statuary': 'marble', 'travertine': 'sandstone', 'terrazzoPale': 'terrazzo',
    'sculpture_stone': 'sandstone', 'limestone': 'sandstone', 'concrete': 'plinthSlab', 'granite': 'plinthSlab',
    'brickPlain': 'brick', 'mudBrick': 'brick', 'greyTile': 'tile',
    'limewash': 'plaster', 'earthPlaster': 'plaster', 'pitted_white': 'plaster', 'basalt': 'plinthSlab',
    'terracotta_pale': 'clay', 'earthenware': 'clay', 'earth': 'clay',
    'attic_clay': 'clay', 'red_stoneware': 'clay', 'slip_white': 'clay', 'oxide': 'clay',
    'attic_black': 'porcelain', 'celadon': 'porcelain', 'celadon_grey': 'porcelain',
    'porcelain_white': 'porcelain', 'cobalt': 'porcelain', 'turquoise': 'porcelain',
    'tin_white': 'porcelain', 'grey_glaze': 'porcelain', 'latticino_white': 'porcelain',
    'cameo_dark': 'porcelain', 'enamel_green': 'porcelain', 'enamel_white': 'porcelain',
    'cameo_amber': 'amber', 'amberGlass': 'amber',
    'favrile': 'brass', 'favrile_feather': 'brass', 'latten': 'brass', 'gilt': 'gold',
    'bronze_paint': 'bronzeDark', 'copper_dark': 'copper', 'black_iron': 'castIron',
    'stainlessSteel': 'stainless', 'silver_plate': 'silver', 'white_metal': 'plastic',
    'hearth_stone': 'ashlar', 'hearth_slate': 'slate',
    'tatami': 'linen', 'tatamiTurned': 'linen', 'shojiPaper': 'paper',
    'folio_oxblood': 'bookOxblood', 'folio_umber': 'leather', 'folio_indigo': 'bookSlate',
    'hearth_char': 'ebony', 'hearth_soot': 'slateBoard', 'recess': 'slateBoard',
    'glassEdge': 'clearGlass', 'glassSheen': 'fresnelGlass', 'potMetal': 'clearGlass',
    'gothic_rain_glass': 'fresnelGlass', 'gothic_rain_streak': 'clearGlass',
    'screenGlass': 'plasticGloss', 'screenSheet': 'coal',
    'floor_cavity': 'ebony', 'floor_glow': 'ember', 'gothic_spandrel': 'slate',
    'gothic_treeline': 'bark', 'gothic_vista_manor_wing': 'ashlar', 'gothic_vista_tunnel': 'slateBoard',
    'tallow': 'wax', 'beeswax': 'wax',
    'enamel': 'plasticGloss', 'lacquer': 'plasticGloss', 'bakedEnamel': 'plasticGloss',
}


def _resolve_finish(name):
    """Resolve an engine finish/material name (including finish.* and glass.* prefixes) via materials.resolve_name."""
    raw = str(name or '').strip()
    if raw.startswith('finish.'):
        raw = raw[7:]
    if raw.startswith('glass.'):
        gl = raw.lower()
        return 'crystalGlass' if 'crystal' in gl else ('opticalGlass' if 'optical' in gl else 'clearGlass')
    if raw in _FINISH_ALIASES:
        return _FINISH_ALIASES[raw]
    low = raw.lower()
    for k, target in _FINISH_ALIASES.items():
        if k.lower() == low:
            return target
    return resolve_name(raw)


def _has_bespoke_artwork(look, part_name):
    """True when the engine painted non-repeating artwork (book spines/covers, blotters, signs, headscarf prints)."""
    tex = getattr(look, 'map', None)
    if not tex or tex is undefined or _is_stock_atelier_tex(tex):
        return False
    look_name = str(getattr(look, 'name', '') or '')
    low = f'{look_name} {part_name}'.lower()
    # Character hair uses our procedural NE_Hair shader rather than baking a low-res 2D strand bitmap.
    if _HAIR_RE.search(low):
        return False
    if any(tok in low for tok in _ARTWORK_TOKENS):
        return True
    if look_name in SPECS:
        return False
    # ClampToEdgeWrapping (1001 in Three.js) marks non-tiling painted faces, except clamped wood/metal/stone/glass.
    wrap = getattr(tex, 'wrapS', None)
    if wrap == 1001:
        if look_name:
            resolved = _resolve_finish(look_name)
            if resolved != 'coal' and SPECS[resolved].family in ('wood', 'metal', 'stone', 'glass'):
                return False
        return True
    return False


def _part_surface_hint(part_name):
    """Identify specialised woven or inlaid part roles so swatches & cloth get the right procedural weave."""
    if not part_name:
        return ''
    low = str(part_name).lower()
    short = low.rsplit('.', 1)[-1]
    if 'cane' in low or 'rattan' in low or short == 'mat':
        return 'cane'
    if 'mesh' in low:
        return 'mesh'
    if any(tok in low for tok in ('cord', 'knot', 'rope', 'web')):
        return 'cord'
    if any(tok in low for tok in ('inlay', 'bone')):
        return 'bone'
    return ''


def _metal_by_color(look, rough):
    rgb = tuple(look.color.toArray()) if getattr(look, 'color', None) and look.color is not undefined else (0.5, 0.5, 0.5)
    if rgb[0] > rgb[2] * 1.25:
        return 'brass' if rgb[1] > rgb[2] * 1.15 else 'copper'
    return 'castIron' if max(rgb) < 0.08 else ('chrome' if rough < 0.28 else 'steel')


def _classify_garment(low):
    if 'velvet' in low:
        return 'velvet', None
    if any(tok in low for tok in ('jumper', 'sweater', 'knit', 'cardigan', 'scarf', 'shawl')):
        return 'woolTwill', 'knit'
    if any(tok in low for tok in ('shirt', 'blouse', 'collar', 'cuff')):
        return ('linen', None) if 'linen' in low else ('linen', 'cotton')
    if any(tok in low for tok in ('jacket', 'coat', 'trouser', 'waistcoat', 'lapel', 'suit')):
        return 'suit', None
    if any(tok in low for tok in ('wool', 'tweed', 'felt', 'cloak', 'hat')):
        return 'woolTwill', None
    return 'linen', None


def _classify_surface(look, part_name):
    """Return `(canonical_name, surface_override)` honouring exact `SPECS` names first, keeping
    `garment.*` as cloth, hair as `NE_Hair`, `swatch.*` upholstery as cloth and painted woodwork smooth."""
    look_name = str(getattr(look, 'name', '') or '')
    part_s = str(part_name or '')
    low_look = look_name.lower()
    low_part = part_s.lower()
    low = f'{low_look} {low_part}'
    short = low_part.rsplit('.', 1)[-1]
    hint = _part_surface_hint(part_s)
    has_map = bool(getattr(look, 'map', None) and look.map is not undefined)
    rough = _float_attr(look, 'roughness', 0.65)
    metal = _float_attr(look, 'metalness', 0.0) or 0.0
    transp = bool(getattr(look, 'transparent', False)) or (_float_attr(look, 'transmission', 0.0) or 0.0) > 0.1

    # 1. Exact K.m stock material name ALWAYS wins (e.g. StudyChair `oak`, ArtisanTable `apronEnd` `oak`).
    if look_name in SPECS:
        return look_name, None

    if look_name == 'screenLit':
        return ('plasticGloss' if rough < 0.45 else 'coal'), None

    # 2. Hair & facial hair (word-boundary regex so `chair` never matches `hair`!) -> NE_Hair.
    if _HAIR_RE.search(low_look) or (not look_name and metal < 0.25 and not transp and _HAIR_RE.search(low_part)):
        return 'coal', 'hair'

    # 3. Headscarf -> fine woven linen (keeps bespoke motif image_map if present).
    if 'headscarf' in low:
        return 'linen', None

    # 4. Explicit `garment.*` materials: NEVER misclassify `garment.stone` / `garment.slate` as stone!
    if low_look.startswith('garment.'):
        return _classify_garment(low)

    # 5. Footwear -> leather (checked before generic garment tokens so `toeCap` never matches cloth).
    if not low_look.startswith(('finish.', 'glass.', 'swatch.')) and metal < 0.35 and any(tok in low for tok in _FOOTWEAR_TOKENS):
        return 'leather', None

    # 6. Theme swatches (`swatch.ember`, `swatch.slate`, `swatch.parchment`, ...):
    #    upholstery/woven parts become cloth, metallic swatches become metal, painted woodwork stays smooth neutral.
    if low_look.startswith('swatch.'):
        sw = look_name[7:].split('.', 1)[0].lower()
        if metal >= 0.45:
            return _metal_by_color(look, rough), None
        if hint == 'bone':
            return 'marble', None
        if hint in ('cane', 'cord'):
            return 'linen', None
        if hint == 'mesh':
            return 'woolTwill', None
        if short in _UPHOLSTERY_PART_NAMES or (short in ('arm', 'back', 'body') and rough >= 0.75):
            cloth = 'woolTwill' if (sw in _DARK_CLOTH_SWATCHES or (rough >= 0.89 and sw not in ('parchment', 'ivory', 'linen', 'taupe'))) else 'linen'
            return cloth, None
        if rough < 0.36:
            return 'plasticGloss', None
        return 'plastic', 'painted_wood'

    # 7. Transparent water -> clear glass surface.
    if transp and 'water' in low:
        return 'clearGlass', None

    # 8. Explicit `finish.*` / `glass.*` prefixes and known engine material aliases.
    if low_look.startswith(('finish.', 'glass.')):
        resolved = _resolve_finish(look_name)
        if resolved != 'coal' or 'coal' in low_look:
            return resolved, None
        if low_look.startswith('finish.') and rough < 0.45 and metal < 0.25:
            return 'porcelain', None

    if look_name:
        resolved = _resolve_finish(look_name)
        if resolved != 'coal' or 'coal' in low_look:
            return resolved, None

    # 9. Unnamed / unmapped clothing meshes on figures.
    if metal < 0.25 and not transp and not any(sp in low_look for sp in _SPECIES_TOKENS) and any(tok in low for tok in _GARMENT_TOKENS):
        return _classify_garment(low)

    # 10. Character skin -> smooth skin neutral with soft warm SSS (no noisy mineral grain).
    if (not look_name or 'skin' in low_look) and not has_map and metal < 0.1 and any(tok in low for tok in _SKIN_TOKENS):
        return 'coal', 'skin'

    # 11. Painted woodwork without an exposed timber species stays smooth neutral.
    if not has_map and metal < 0.25 and not transp:
        if any(tok in low_look for tok in ('paint', 'enamel', 'lacquer')):
            return 'plastic', 'painted_wood'
        if not look_name and any(tok in low_part for tok in _PAINTED_WOOD_HINTS) and not any(sp in low_part for sp in _SPECIES_TOKENS):
            return 'plastic', 'painted_wood'

    # 12. Part-name finish fallback.
    if part_s:
        resolved = _resolve_finish(part_s)
        if resolved != 'coal' or 'coal' in low_part:
            return resolved, None

    # 13. Physical fallback (glass, emitter, metal, or restrained matte/satin neutral).
    if transp:
        return ('opticalGlass' if (_float_attr(look, 'transmission', 0.0) or 0.0) > 0.5 else 'clearGlass'), None
    em = getattr(look, 'emissive', None)
    em_i = _float_attr(look, 'emissiveIntensity', 0.0) or 0.0
    if em and em is not undefined and em_i > 0.1 and max(em.toArray()) > 0.05:
        return 'amber', None
    if metal >= 0.45:
        return _metal_by_color(look, rough), None
    return ('plasticGloss' if rough < 0.34 else 'coal'), None


def _infer_material_name(look, part_name):
    """Choose the best of the 68 procedural material names for an engine material."""
    return _classify_surface(look, part_name)[0]


def _tune_cloth_surface(mat, hint, rough):
    """Adjust NE_Cloth sockets for woven cane, taut mesh or twisted cord without adding node groups."""
    if not hint or mat.get('ne_family') != 'cloth' or not mat.node_tree:
        return
    fam = mat.node_tree.nodes.get('NE_Family')
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    if fam is None:
        return
    if hint == 'cane':
        fam.inputs['Pitch'].default_value = 0.0075
        fam.inputs['Twill'].default_value = 0.35
        fam.inputs['Velvet'].default_value = 0.0
        fam.inputs['Sheen'].default_value = 0.14
        fam.inputs['Slub'].default_value = 0.25
        fam.inputs['Roughness'].default_value = min(float(rough), 0.48)
        mat['ne_base_roughness'] = float(fam.inputs['Roughness'].default_value)
        if bsdf is not None:
            bsdf.inputs['Specular IOR Level'].default_value = 0.38
    elif hint == 'mesh':
        fam.inputs['Pitch'].default_value = 0.0032
        fam.inputs['Twill'].default_value = 0.0
        fam.inputs['Velvet'].default_value = 0.0
        fam.inputs['Sheen'].default_value = 0.28
        fam.inputs['Slub'].default_value = 0.04
        fam.inputs['Roughness'].default_value = min(float(rough), 0.58)
        mat['ne_base_roughness'] = float(fam.inputs['Roughness'].default_value)
    elif hint == 'cord':
        fam.inputs['Pitch'].default_value = 0.0035
        fam.inputs['Twill'].default_value = 0.75
        fam.inputs['Velvet'].default_value = 0.0
        fam.inputs['Sheen'].default_value = 0.20
        fam.inputs['Slub'].default_value = 0.45
        fam.inputs['Roughness'].default_value = min(float(rough), 0.76)
        mat['ne_base_roughness'] = float(fam.inputs['Roughness'].default_value)


def _configure_storm_sky_eevee(mat):
    """Build quiet dark midnight-blue storm sky behind leaded casement windows (matches STORM_SKY_FRAGMENT)."""
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    bsdf = nodes.get('Principled BSDF')
    if bsdf is None:
        return
    for inp_name in ('Base Color', 'Roughness', 'Coat Weight', 'Coat Roughness', 'Emission Color', 'Emission Strength'):
        if inp_name in bsdf.inputs:
            for lk in list(bsdf.inputs[inp_name].links):
                links.remove(lk)
    bsdf.inputs['Base Color'].default_value = (0.004, 0.006, 0.014, 1.0)
    bsdf.inputs['Roughness'].default_value = 0.98
    bsdf.inputs['Specular IOR Level'].default_value = 0.0
    if 'Coat Weight' in bsdf.inputs:
        bsdf.inputs['Coat Weight'].default_value = 0.0

    # Vertical horizon -> zenith gradient + drifting thunderhead clouds + subtle upper moonlit rift.
    tc = nodes.new('ShaderNodeTexCoord')
    sep = nodes.new('ShaderNodeSeparateXYZ')
    links.new(tc.outputs['UV'], sep.inputs['Vector'])

    grad_mr = nodes.new('ShaderNodeMapRange')
    grad_mr.clamp = True
    grad_mr.interpolation_type = 'SMOOTHSTEP'
    grad_mr.inputs['From Min'].default_value = 0.06
    grad_mr.inputs['From Max'].default_value = 0.90
    links.new(sep.outputs['Y'], grad_mr.inputs['Value'])

    sky_mix = nodes.new('ShaderNodeMix')
    sky_mix.data_type = 'RGBA'
    sky_mix.inputs[6].default_value = (0.0075, 0.0125, 0.0290, 1.0)  # quiet midnight horizon blue
    sky_mix.inputs[7].default_value = (0.0022, 0.0038, 0.0095, 1.0)  # deeper zenith indigo
    links.new(grad_mr.outputs['Result'], sky_mix.inputs[0])

    noise = nodes.new('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = 3.6
    noise.inputs['Detail'].default_value = 4.0
    noise.inputs['Roughness'].default_value = 0.55
    links.new(tc.outputs['UV'], noise.inputs['Vector'])

    ramp = nodes.new('ShaderNodeValToRGB')
    e0, e1 = ramp.color_ramp.elements[0], ramp.color_ramp.elements[1]
    e0.position, e0.color = 0.28, (0.0018, 0.0028, 0.0068, 1.0)  # dark thunderhead underside
    e1.position, e1.color = 0.78, (0.0125, 0.0210, 0.0500, 1.0)  # cool silver-blue cloud rim
    links.new(noise.outputs['Fac'], ramp.inputs['Fac'])

    cloud_mix = nodes.new('ShaderNodeMix')
    cloud_mix.data_type = 'RGBA'
    cloud_mix.inputs[0].default_value = 0.55
    links.new(sky_mix.outputs[2], cloud_mix.inputs[6])
    links.new(ramp.outputs['Color'], cloud_mix.inputs[7])

    # Veiled upper moonlit rift near UV (0.58, 0.74).
    dist = nodes.new('ShaderNodeVectorMath')
    dist.operation = 'DISTANCE'
    links.new(tc.outputs['UV'], dist.inputs[0])
    dist.inputs[1].default_value = (0.58, 0.74, 0.0)
    moon_mr = nodes.new('ShaderNodeMapRange')
    moon_mr.clamp = True
    moon_mr.interpolation_type = 'SMOOTHERSTEP'
    moon_mr.inputs['From Min'].default_value = 0.0
    moon_mr.inputs['From Max'].default_value = 0.36
    moon_mr.inputs['To Min'].default_value = 1.0
    moon_mr.inputs['To Max'].default_value = 0.0
    links.new(dist.outputs['Value'], moon_mr.inputs['Value'])

    moon_add = nodes.new('ShaderNodeMix')
    moon_add.data_type = 'RGBA'
    moon_add.blend_type = 'ADD'
    moon_add.inputs[7].default_value = (0.0150, 0.0240, 0.0520, 1.0)
    links.new(moon_mr.outputs['Result'], moon_add.inputs[0])
    links.new(cloud_mix.outputs[2], moon_add.inputs[6])

    links.new(moon_add.outputs[2], bsdf.inputs['Emission Color'])
    bsdf.inputs['Emission Strength'].default_value = 1.0 / float(LUMENS_PER_WATT)
    mat['ne_sky_rgb'] = (0.008, 0.013, 0.030)


def _configure_transparent_eevee(mat, *, side, flat_shading, canonical, spec, base_col, rough, opacity, look_name, part_name):
    """Configure see-through EEVEE shader matching Three.js alpha blending without black refraction artifacts.

    Replaces EEVEE DITHERED+use_raytrace_refraction on translated transparent materials (which blocks
    overlapping glass layers and samples the black lighting world behind studio scenes) with clean
    BLENDED alpha mixing, luminous lead-crystal Fresnel edges, and un-faded facet specular sparks.
    Preserves DITHERED depth-writing on mostly-opaque glowing milk-glass oil-lamp globes (opacity >= 0.65),
    keeping Alpha=1.0 on `lampGlass` for zero stochastic dither grain.
    """
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    bsdf = nodes.get('Principled BSDF')
    out_node = next((n for n in nodes if n.type == 'OUTPUT_MATERIAL'), None)
    if bsdf is None or out_node is None:
        return
    fam = nodes.get('NE_Family')
    lname = (look_name or '').lower()
    pname = (part_name or '').lower()
    body_alpha = max(0.02, min(0.99, float(opacity if opacity is not None else 0.5)))
    col = tuple(float(c) for c in (base_col if base_col is not None else spec.color)[:3])

    # Mostly-opaque glowing milk-glass globes (e.g. parlor_oil_lamp globe at opacity=0.80) keep DITHERED
    # depth-writing so enclosed BLENDED flames stay cleanly inside; lampGlass keeps Alpha=1.0 (zero dither grain).
    if spec.family == 'emitter' and body_alpha >= 0.65:
        mat.surface_render_method = 'DITHERED'
        mat.use_raytrace_refraction = False
        mat.use_transparent_shadow = True
        mat.use_backface_culling = (side == 0)
        bsdf.inputs['Alpha'].default_value = 1.0 if canonical == 'lampGlass' else body_alpha
        return

    mat.surface_render_method = 'BLENDED'
    mat.use_raytrace_refraction = False
    mat.use_transparent_shadow = True
    mat.use_transparency_overlap = True
    mat.use_backface_culling = (side == 0)

    if 'Thickness' in out_node.inputs:
        for lk in list(out_node.inputs['Thickness'].links):
            links.remove(lk)
    for lk in list(out_node.inputs['Surface'].links):
        links.remove(lk)

    if spec.family == 'glass':
        is_cut = bool(flat_shading) or ('cut' in lname)
        is_blown = lname.startswith('glass.')
        is_liquid = lname.startswith('liquid.') or pname.endswith('.liquid') or pname.endswith('.water') or 'water' in lname
        is_rain = look_name in ('gothic_rain_glass', 'gothic_rain_streak', 'glassSheen')
        is_night = canonical == 'nightGlass'
        is_stained = canonical == 'potMetal' or 'stained' in lname or body_alpha >= 0.90

        if is_cut:
            rim_alpha, rim_pow = max(body_alpha, 0.88), 2.5
        elif is_blown:
            rim_alpha, rim_pow = max(body_alpha, 0.78), 3.0
        elif is_night or is_rain:
            rim_alpha, rim_pow = min(0.22, max(body_alpha + 0.08, 0.14)), 4.0
        elif is_liquid or is_stained:
            rim_alpha, rim_pow = body_alpha, 4.0
        else:
            rim_alpha, rim_pow = min(0.65, max(body_alpha + 0.18, 0.28)), 3.8

        eff_rough = 0.14 if is_cut else max(0.03, min(0.22 if (is_night or is_rain) else 0.55,
                                                      float(rough) if rough is not None else 0.08))
        if fam is not None:
            if 'Base Alpha' in fam.inputs:
                fam.inputs['Base Alpha'].default_value = body_alpha
            if 'Rim Alpha' in fam.inputs:
                fam.inputs['Rim Alpha'].default_value = rim_alpha
            if 'Roughness' in fam.inputs:
                fam.inputs['Roughness'].default_value = eff_rough

        for inp_name in ('Base Color', 'Roughness', 'Alpha', 'Transmission Weight', 'Metallic'):
            if inp_name in bsdf.inputs:
                for lk in list(bsdf.inputs[inp_name].links):
                    links.remove(lk)

        surf_col = tuple(min(1.0, max(c, 0.86)) for c in col) if is_cut else col
        bsdf.inputs['Base Color'].default_value = (*surf_col, 1.0)
        bsdf.inputs['Metallic'].default_value = 0.0
        bsdf.inputs['Transmission Weight'].default_value = 0.0
        bsdf.inputs['Alpha'].default_value = 1.0
        bsdf.inputs['IOR'].default_value = 1.56 if is_cut else (1.333 if is_liquid else 1.52)
        bsdf.inputs['Specular IOR Level'].default_value = 0.85 if is_cut else 0.65
        bsdf.inputs['Roughness'].default_value = eff_rough
        if 'Coat Weight' in bsdf.inputs:
            bsdf.inputs['Coat Weight'].default_value = 1.0 if (is_cut or is_blown) else 0.35
            bsdf.inputs['Coat Roughness'].default_value = 0.02

        tr = nodes.new('ShaderNodeBsdfTransparent')
        tr.inputs['Color'].default_value = (1.0, 1.0, 1.0, 1.0)
        mix = nodes.new('ShaderNodeMixShader')
        if rim_alpha > body_alpha + 1e-3:
            lw = nodes.new('ShaderNodeLayerWeight')
            lw.inputs['Blend'].default_value = 0.5
            pw = nodes.new('ShaderNodeMath')
            pw.operation = 'POWER'
            pw.use_clamp = True
            links.new(lw.outputs['Facing'], pw.inputs[0])
            pw.inputs[1].default_value = rim_pow
            amp = nodes.new('ShaderNodeMath')
            amp.operation = 'MULTIPLY'
            links.new(pw.outputs[0], amp.inputs[0])
            amp.inputs[1].default_value = rim_alpha - body_alpha
            tot = nodes.new('ShaderNodeMath')
            tot.operation = 'ADD'
            tot.use_clamp = True
            links.new(amp.outputs[0], tot.inputs[0])
            tot.inputs[1].default_value = body_alpha
            links.new(tot.outputs[0], mix.inputs[0])
        else:
            mix.inputs[0].default_value = body_alpha
        links.new(tr.outputs[0], mix.inputs[1])
        links.new(bsdf.outputs[0], mix.inputs[2])
        surface_sock = mix.outputs[0]

        # Crisp un-faded specular sparks (matches Three.js GLINT_GLSL without darkening transmitted light).
        if is_cut:
            sp1 = nodes.new('ShaderNodeBsdfGlossy')
            sp1.inputs['Color'].default_value = (0.95, 0.98, 1.0, 1.0)
            sp1.inputs['Roughness'].default_value = 0.025
            add1 = nodes.new('ShaderNodeAddShader')
            links.new(surface_sock, add1.inputs[0])
            links.new(sp1.outputs[0], add1.inputs[1])

            sp2 = nodes.new('ShaderNodeBsdfGlossy')
            sp2.inputs['Color'].default_value = (0.24, 0.26, 0.28, 1.0)
            sp2.inputs['Roughness'].default_value = 0.085
            add2 = nodes.new('ShaderNodeAddShader')
            links.new(add1.outputs[0], add2.inputs[0])
            links.new(sp2.outputs[0], add2.inputs[1])
            surface_sock = add2.outputs[0]
        elif (is_blown or canonical in ('clearGlass', 'fresnelGlass')) and body_alpha < 0.70 and not (is_liquid or is_night or is_rain or is_stained):
            sp = nodes.new('ShaderNodeBsdfGlossy')
            sp.inputs['Color'].default_value = (0.35, 0.37, 0.39, 1.0)
            sp.inputs['Roughness'].default_value = 0.04
            add_s = nodes.new('ShaderNodeAddShader')
            links.new(surface_sock, add_s.inputs[0])
            links.new(sp.outputs[0], add_s.inputs[1])
            surface_sock = add_s.outputs[0]
    else:
        # Non-glass see-through surfaces (e.g. frosted gasolier globes, sheer curtains): preserve full
        # procedural shading/emission on Principled BSDF and alpha-blend cleanly at exact engine opacity.
        for lk in list(bsdf.inputs['Alpha'].links):
            links.remove(lk)
        bsdf.inputs['Alpha'].default_value = 1.0
        tr = nodes.new('ShaderNodeBsdfTransparent')
        tr.inputs['Color'].default_value = (1.0, 1.0, 1.0, 1.0)
        mix = nodes.new('ShaderNodeMixShader')
        mix.inputs[0].default_value = body_alpha
        links.new(tr.outputs[0], mix.inputs[1])
        links.new(bsdf.outputs[0], mix.inputs[2])
        surface_sock = mix.outputs[0]

    # Soft tinted transparent shadow pass matching effective opacity.
    lp = nodes.new('ShaderNodeLightPath')
    sh_tr = nodes.new('ShaderNodeBsdfTransparent')
    sh_col = tuple(min(1.0, (1.0 - body_alpha) + body_alpha * (0.45 + 0.50 * c)) for c in col)
    sh_tr.inputs['Color'].default_value = (*sh_col, 1.0)
    sh_mix = nodes.new('ShaderNodeMixShader')
    links.new(lp.outputs['Is Shadow Ray'], sh_mix.inputs[0])
    links.new(surface_sock, sh_mix.inputs[1])
    links.new(sh_tr.outputs[0], sh_mix.inputs[2])
    links.new(sh_mix.outputs[0], out_node.inputs['Surface'])


def surface_of(look, part_name, force_vcol=False):
    """Extract all procedural material options and a deterministic recipe digest without allocating Blender data."""
    part_s = str(part_name or '')
    canonical, surface_override = _classify_surface(look, part_s)
    spec = SPECS[canonical]
    look_name = str(getattr(look, 'name', '') or '')
    raw_col = tuple(look.color.toArray()) if getattr(look, 'color', None) and look.color is not undefined else None
    tex = getattr(look, 'map', None)
    has_map = bool(tex and tex is not undefined)
    artwork = _has_bespoke_artwork(look, part_s)
    mortar_col = None

    # Preserve exact engine colours (custom themes, surface_craft textures, painted wood & mortar joints)
    # WITHOUT mutating lazy K.tex images.
    if artwork:
        base_col = raw_col if raw_col is not None else (1.0, 1.0, 1.0)
    elif has_map:
        is_masonry = (spec.family == 'masonry' and surface_override is None)
        stats = _tex_stats(tex, masonry=is_masonry)
        tint = raw_col if raw_col is not None else (1.0, 1.0, 1.0)
        if stats is not None:
            if is_masonry and stats.get('mortar') is not None:
                base_col = tuple(min(1.0, float(s * t)) for s, t in zip(stats['stone'], tint))
                mortar_col = tuple(min(1.0, float(m * t)) for m, t in zip(stats['mortar'], tint))
            else:
                base_col = tuple(min(1.0, float(m * t)) for m, t in zip(stats['mean'], tint))
        else:
            base_col = tuple(min(1.0, float(s * t)) for s, t in zip(spec.color, tint))
    else:
        base_col = raw_col if raw_col is not None else spec.color

    rough = _float_attr(look, 'roughness', spec.roughness)
    r_tex = getattr(look, 'roughnessMap', None)
    has_rmap = bool(r_tex and r_tex is not undefined)
    if canonical in ('nightGlass', 'fresnelGlass'):
        # JS atelier.js sets nightGlass roughness=0.96 with opacity=0.045; keep crisp clear window glass
        # roughness in Blender so horizontal panes (e.g. underfloor drive covers) never turn opaque grey.
        rough = spec.roughness
    elif has_rmap and not artwork and not _is_stock_atelier_tex(r_tex):
        r_stats = _tex_stats(r_tex)
        if r_stats is not None:
            rough = max(0.02, min(0.98, rough * r_stats['scalar']))
    elif (canonical == 'wetSlate' or has_rmap) and has_map and not artwork and rough >= 0.99:
        rough = spec.roughness

    # Respect JS metalness directly (never inflate brushed metals and crush diffuse bounce).
    metal = _float_attr(look, 'metalness', None)

    em = getattr(look, 'emissive', None)
    em_i = _float_attr(look, 'emissiveIntensity', 0.0) or 0.0
    em_rgb = tuple(em.toArray()) if em and em is not undefined else (0.0, 0.0, 0.0)
    is_basic = bool(getattr(look, 'isMeshBasicMaterial', False) or getattr(look, 'type', '') == 'MeshBasicMaterial')
    is_shader = bool(getattr(look, 'isShaderMaterial', False) or type(look).__name__ == 'ShaderMaterial')
    has_vcol = bool(getattr(look, 'vertexColors', False)) or bool(force_vcol)
    is_sky = False
    if is_shader:
        uniforms = getattr(look, 'uniforms', None)
        has_u = uniforms is not None and uniforms is not undefined
        body_c = getattr(getattr(uniforms, 'uBody', None), 'value', None) if has_u else None
        core_c = getattr(getattr(uniforms, 'uCore', None), 'value', None) if has_u else None
        u_col = getattr(getattr(uniforms, 'uColor', None), 'value', None) if has_u else None
        if body_c is undefined:
            body_c = None
        if core_c is undefined:
            core_c = None
        if u_col is undefined:
            u_col = None
        if 'sky' in look_name.lower():
            is_sky = True
            canonical = 'night'
            spec = SPECS[canonical]
            surface_override = None
            base_col = (0.008, 0.012, 0.024)
            rough = 0.96
            em_rgb, em_i = (0.036, 0.056, 0.105), 1.0
        elif body_c is not None and hasattr(body_c, 'toArray'):
            base_col = tuple(body_c.toArray())
            em_rgb, em_i = base_col, 4.5
            canonical = 'gasGlow'
            spec = SPECS[canonical]
            surface_override = None
        elif core_c is not None:
            base_col = (1.0, 0.62, 0.22)
            em_rgb, em_i = base_col, 4.0
            canonical = 'gasGlow'
            spec = SPECS[canonical]
            surface_override = None
        elif u_col is not None and hasattr(u_col, 'toArray'):
            base_col = tuple(u_col.toArray())
            em_rgb, em_i = None, 0.0
            canonical = 'coal'
            spec = SPECS[canonical]
            surface_override = None
        else:
            base_col = (0.04, 0.05, 0.07)
            em_rgb, em_i = None, 0.0
            canonical = 'coal'
            spec = SPECS[canonical]
            surface_override = None
    elif look_name == 'glassSheen':
        # Vertex-coloured low-alpha window sky sheen; avoid bright white MeshBasicMaterial bloom.
        base_col = (0.55, 0.65, 0.78)
        em_rgb, em_i = None, 0.0
        canonical = 'fresnelGlass'
        spec = SPECS[canonical]
        surface_override = None
    elif is_basic and has_vcol:
        # Unlit vertex-coloured meshes (e.g. screenShapes): emit per-vertex Col directly.
        em_rgb, em_i = (0.0, 0.0, 0.0), 1.0
    elif is_basic and raw_col is not None and max(raw_col) > 0.05:
        em_rgb, em_i = raw_col, max(em_i, 1.8)
    elif max(em_rgb) <= 1e-4:
        em_rgb, em_i = None, 0.0
    elif em_i <= 1e-4:
        # Preserve non-zero emission colour even when strength is 0 so animated emitters glow in hue.
        em_i = 0.0
    elif canonical == 'wax' and em_i > 0.08:
        # JS candle wax uses a top-of-taper glow mask; clamp uniform Blender emission so tinted tapers keep hue.
        em_i = 0.05

    transmission = _float_attr(look, 'transmission', 0.0) or 0.0
    is_liquid = look_name.startswith('liquid.') or part_s.lower().endswith('.liquid')
    transp = bool(getattr(look, 'transparent', False)) or transmission > 0.1
    opacity = _float_attr(look, 'opacity', 1.0)
    if look_name == 'glassSheen':
        transp = True
        opacity = 0.08
    elif is_liquid and opacity >= 0.85:
        # Nearly opaque liquids (e.g. red wine at opacity 0.94) render cleanly inside BLENDED glass vessels.
        transp = False
        opacity = 1.0
        if spec.family == 'glass':
            canonical = 'coffee'
            spec = SPECS[canonical]
    elif transmission > 0.25 and opacity > 0.85:
        # Three.js MeshPhysicalMaterial glass uses transmission with opacity=1.0; lower EEVEE BLENDED alpha.
        opacity = max(0.24, min(opacity, 1.0 - 0.68 * transmission))
    if not transp and spec.family != 'glass':
        opacity = 1.0

    images = {}
    tex_xform = None
    if artwork:
        for key, end, tx in (
            ('image_map', 'albedo', look.map),
            ('rough_map', 'rough', getattr(look, 'roughnessMap', None)),
            ('bump_map', 'bump', getattr(look, 'bumpMap', None)),
        ):
            if tx and tx is not undefined:
                images[key] = tx, end
        rep = getattr(tex, 'repeat', None)
        off = getattr(tex, 'offset', None)
        tex_xform = (
            getattr(tex, 'wrapS', None),
            float(getattr(rep, 'x', 1.0) if rep is not None else 1.0),
            float(getattr(rep, 'y', 1.0) if rep is not None else 1.0),
            float(getattr(off, 'x', 0.0) if off is not None else 0.0),
            float(getattr(off, 'y', 0.0) if off is not None else 0.0),
            float(getattr(tex, 'rotation', 0.0) or 0.0),
        )

    default_settings = None
    # Bright orange engine `K.m.ember` accents keep ash=0 so their warm orange albedo isn't hidden by white ash.
    if canonical == 'ember' and base_col is not None and max(base_col) > 0.25:
        default_settings = {'ash': 0.0}

    em_strength_arg = em_i if (em_rgb is not None and (em_i > 0.0 or spec.family != 'emitter')) else None
    options = dict(
        color=base_col,
        roughness=rough,
        metalness=metal,
        emissive=em_rgb,
        emissive_strength=em_strength_arg,
        opacity=opacity if transp else None,
        transparent=transp if (transp or spec.family == 'glass') else False,
        bump_scale=_float_attr(look, 'bumpScale', 0.002) or 0.002,
        mortar_color=mortar_col,
        surface_override=surface_override,
        label=look_name or part_s or canonical,
    )
    hint = _part_surface_hint(part_s)
    side = int(getattr(look, 'side', 0) or 0)
    flat_shading = bool(getattr(look, 'flatShading', False))
    sheer = bool(getattr(look, 'transparent', False)) and ('solid' if getattr(look, 'depthWrite', True) else 'overlay')

    recipe = blake2b(
        repr((
            canonical, hint, sheer, is_sky, is_basic, has_vcol, raw_col,
            transp, side, flat_shading, tex_xform, default_settings, sorted(options.items()),
        )).encode(),
        digest_size=12,
    )
    for tx, _ in images.values():
        arr = _read_tex_rgba_readonly(tx)
        if arr is not None:
            recipe.update(arr.tobytes())

    return SimpleNamespace(
        part=part_s,
        name=canonical,
        options=options,
        images=images,
        hint=hint,
        sheer=sheer,
        recipe=recipe.hexdigest(),
        look_name=look_name,
        is_sky=is_sky,
        is_basic=is_basic,
        has_vcol=has_vcol,
        raw_col=raw_col,
        transp=transp,
        side=side,
        flat_shading=flat_shading,
        tex_xform=tex_xform,
        default_settings=default_settings,
    )


def _translated_material(look, part_name, surface=None, settings=None, force_vcol=False):
    """Build a procedural EEVEE material preserving exact engine colours, mortar joints, roughness, glass and tints."""
    s = surface or surface_of(look, part_name, force_vcol=force_vcol)
    spec = SPECS[s.name]
    images = {
        key: _pack_tex(tx, f"{s.options['label']}_{end}", srgb=(end == 'albedo'))
        for key, (tx, end) in s.images.items()
    }
    merged_settings = None
    if s.default_settings or settings:
        merged_settings = {**(s.default_settings or {}), **(settings or {})}

    mat = procedural_material(s.name, **s.options, **images, settings=merged_settings)
    if s.options['color'] is not None:
        mat['ne_base_color'] = tuple(float(c) for c in s.options['color'][:3])

    img_map = images.get('image_map')
    if s.is_sky and mat.node_tree:
        _configure_storm_sky_eevee(mat)

    if s.transp and not (s.images and img_map is not None) and mat.node_tree:
        _configure_transparent_eevee(
            mat,
            side=s.side,
            flat_shading=s.flat_shading,
            canonical=s.name,
            spec=spec,
            base_col=s.options['color'],
            rough=s.options['roughness'],
            opacity=s.options['opacity'],
            look_name=s.look_name,
            part_name=s.part,
        )

    if s.name == 'ruledPaper' and mat.node_tree:
        # Honour Three.js mesh UVs (e.g. K.cyl swaps u/v so polygraph drum lines run upright along the axis).
        fam = mat.node_tree.nodes.get('NE_Family')
        if fam is not None and 'Planar' in fam.inputs:
            nodes, links = mat.node_tree.nodes, mat.node_tree.links
            tc = nodes.new('ShaderNodeTexCoord')
            links.new(tc.outputs['UV'], fam.inputs['Planar'])

    if spec.family == 'metal' and mat.node_tree:
        # Keep open flat brushed brass & steel bright and clean in neutral light while preserving crevice patina.
        fam = mat.node_tree.nodes.get('NE_Family')
        if fam is not None and 'Tarnish Amount' in fam.inputs and s.name in ('brass', 'steel', 'stainless', 'chrome', 'gold', 'silver'):
            fam.inputs['Tarnish Amount'].default_value = min(float(fam.inputs['Tarnish Amount'].default_value), 0.14)

    if img_map is not None and mat.node_tree:
        art_node = mat.node_tree.nodes.get('NE_Artwork')
        if art_node is not None and s.tex_xform is not None:
            wrap_s, rx, ry, ox, oy, rot = s.tex_xform
            art_node.extension = 'EXTEND' if wrap_s == 1001 else 'REPEAT'
            if abs(rx - 1.0) > 1e-4 or abs(ry - 1.0) > 1e-4 or abs(ox) > 1e-4 or abs(oy) > 1e-4 or abs(rot) > 1e-4:
                nodes, links = mat.node_tree.nodes, mat.node_tree.links
                tc = nodes.new('ShaderNodeTexCoord')
                mp = nodes.new('ShaderNodeMapping')
                mp.inputs['Location'].default_value = (ox, oy, 0.0)
                mp.inputs['Rotation'].default_value = (0.0, 0.0, rot)
                mp.inputs['Scale'].default_value = (rx, ry, 1.0)
                links.new(tc.outputs['UV'], mp.inputs['Vector'])
                links.new(mp.outputs['Vector'], art_node.inputs['Vector'])
        if s.transp:
            bsdf_node = mat.node_tree.nodes.get('Principled BSDF')
            if art_node is not None and bsdf_node is not None and 'Alpha' in bsdf_node.inputs:
                mat.node_tree.links.new(art_node.outputs['Alpha'], bsdf_node.inputs['Alpha'])
                mat.surface_render_method = 'BLENDED'

    if s.has_vcol and s.look_name != 'glassSheen' and mat.node_tree:
        nodes, links = mat.node_tree.nodes, mat.node_tree.links
        bsdf = nodes.get('Principled BSDF')
        if bsdf is not None:
            vc = nodes.new('ShaderNodeVertexColor')
            vc.layer_name = 'Col'
            if s.is_basic:
                for inp_name in ('Base Color', 'Roughness', 'Coat Weight', 'Coat Roughness', 'Emission Color', 'Emission Strength'):
                    for lk in list(bsdf.inputs[inp_name].links):
                        links.remove(lk)
                bsdf.inputs['Base Color'].default_value = (0.0, 0.0, 0.0, 1.0)
                bsdf.inputs['Specular IOR Level'].default_value = 0.0
                bsdf.inputs['Coat Weight'].default_value = 0.0
                bsdf.inputs['Roughness'].default_value = 1.0
                if s.raw_col is not None and any(abs(c - 1.0) > 1e-4 for c in s.raw_col):
                    tint_mix = nodes.new('ShaderNodeMix')
                    tint_mix.data_type = 'RGBA'
                    tint_mix.blend_type = 'MULTIPLY'
                    tint_mix.inputs[0].default_value = 1.0
                    tint_mix.inputs[6].default_value = (*s.raw_col, 1.0)
                    links.new(vc.outputs['Color'], tint_mix.inputs[7])
                    links.new(tint_mix.outputs[2], bsdf.inputs['Emission Color'])
                else:
                    links.new(vc.outputs['Color'], bsdf.inputs['Emission Color'])
                bsdf.inputs['Emission Strength'].default_value = 1.0 / float(LUMENS_PER_WATT)
            else:
                mix = nodes.new('ShaderNodeMix')
                mix.data_type = 'RGBA'
                mix.blend_type = 'MULTIPLY'
                mix.inputs[0].default_value = 1.0
                bc = bsdf.inputs['Base Color']
                if bc.is_linked:
                    src = bc.links[0].from_socket
                    links.remove(bc.links[0])
                    links.new(src, mix.inputs[6])
                else:
                    mix.inputs[6].default_value = tuple(bc.default_value)
                links.new(vc.outputs['Color'], mix.inputs[7])
                links.new(mix.outputs[2], bc)

    _tune_cloth_surface(mat, s.hint, s.options['roughness'])
    if s.sheer:
        mat['transparent'], mat['depthWrite'] = True, (s.sheer == 'solid')
        if mat['depthWrite'] and mat.surface_render_method == 'DITHERED':
            mat.use_transparency_overlap = False
        elif not mat['depthWrite'] and mat.get('ne_family') == 'emitter':
            mat.surface_render_method = 'BLENDED'
            mat.show_transparent_back = False
    return own.stamp(mat)


def _hex_srgb(code):
    s = code.lstrip('#')
    vals = [int(s[i:i + 2], 16) / 255.0 for i in (0, 2, 4)]
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in vals)


def objects(node, collection, act=None, *, include_hidden=False, pairs=None):
    """Blender meshes for a translated object, one for each visible mesh, with procedural EEVEE materials.

    Respects visibility of the root object and its descendants, applies face-area weighted normals,
    and with `act` follows the plan keyed on every half frame, with its scale and visibility where they change.
    """
    if getattr(node, 'visible', True) is False and act is None and not include_hidden:
        return []
    node.updateWorldMatrix(True, True)
    made, looks = [], {}
    part_index = 0

    def add(part):
        nonlocal part_index
        if not getattr(part, 'isMesh', False) or not part.geometry.attributes.position:
            return
        g = part.geometry
        points = np.array(g.attributes.position.array, 'f').reshape(-1, 3)
        index = np.array(g.index.array if g.index else range(len(points)), 'i')
        look = part.material[0] if isinstance(part.material, (list, tuple)) else part.material
        if getattr(look, 'colorWrite', True) is False:
            return
        # GLSL ShaderMaterial flame proxies carry unit-metre template vertices shrunk in the GPU vertex shader;
        # rescale to realistic burner flame proportions (~24 x 42 mm) when translating to static Blender meshes.
        u_core = getattr(getattr(look, 'uniforms', None), 'uCore', None)
        if (
            (getattr(look, 'isShaderMaterial', False) or type(look).__name__ == 'ShaderMaterial')
            and u_core is not None and u_core is not undefined
        ):
            points = points.copy()
            points[:, 0] *= 0.032
            points[:, 2] *= 0.032
            points[:, 1] *= 0.135
        mesh = bpy.data.meshes.new(part.name or 'Mesh')
        mesh.from_pydata(points @ C.T, [], index.reshape(-1, 3))
        if getattr(g.attributes, 'uv', None) and g.attributes.uv is not undefined:
            uv_raw = np.array(g.attributes.uv.array, 'f').reshape(-1, 2)
            mesh.uv_layers.new(name='UVMap').data.foreach_set('uv', uv_raw[index].ravel())
        if getattr(g.attributes, 'color', None) and g.attributes.color is not undefined:
            c_attr = g.attributes.color
            item_sz = int(getattr(c_attr, 'itemSize', 3) or 3)
            raw_c = np.asarray(c_attr.array, dtype=np.float32)[:len(points) * item_sz].reshape(len(points), item_sz)
            rgba = np.ones((len(points), 4), dtype=np.float32)
            rgba[:, :min(4, item_sz)] = raw_c[:, :min(4, item_sz)]
            ca = mesh.color_attributes.new(name='Col', type='FLOAT_COLOR', domain='POINT')
            ca.data.foreach_set('color', np.ascontiguousarray(rgba, dtype=np.float32).ravel())
        mesh.shade_smooth()
        hint = _part_surface_hint(part.name or '')
        look_key = (id(look), hint)
        if look_key not in looks:
            looks[look_key] = _translated_material(look, part.name or '')
        mat = looks[look_key]
        mesh.materials.append(mat)
        if mat.get('ne_family') == 'wood':
            # Orient grain along the board's longest physical axis with per-part pith seed & tone.
            i = part_index
            b_pts = points @ C.T
            span = b_pts.max(axis=0) - b_pts.min(axis=0)
            long_ax = int(np.argmax(span))
            ax_vec = np.zeros(3, dtype=np.float32)
            ax_vec[long_ax] = 1.0
            axes = np.broadcast_to(ax_vec, (len(mesh.vertices), 3))
            off = np.broadcast_to(
                np.array((((i * 1.37) % 7.1) + 0.15, ((i * 2.53) % 8.9) + 0.11, ((i * 3.71) % 6.3) + 0.13), dtype=np.float32),
                (len(mesh.vertices), 3),
            )
            tone = np.full(len(mesh.vertices), 0.92 + 0.16 * (((i * 37 + 13) % 11) / 10.0), dtype=np.float32)
            tag_wood_mesh(mesh, axes=axes, offsets=off, tones=tone)
        part_index += 1
        own.stamp(mesh)
        obj = object_in(collection, part.name or 'Mesh', mesh)
        obj.rotation_mode = 'QUATERNION'
        weighted_normals(obj)
        # NEngine marks shadow-exempt meshes (lamp globes, chimneys, flames) via userData.nxNoShadow = True.
        no_shadow = bool(getattr(getattr(part, 'userData', None), 'nxNoShadow', False))
        if mat.surface_render_method == 'BLENDED' or no_shadow:
            obj.visible_shadow = False
        if getattr(look, 'transparent', False):
            depth_write = bool(getattr(look, 'depthWrite', True))
            mat['transparent'] = True
            mat['depthWrite'] = depth_write
            if depth_write and mat.surface_render_method == 'DITHERED':
                mat.use_transparency_overlap = False
            elif not depth_write and mat.get('ne_family') == 'emitter':
                mat.surface_render_method = 'BLENDED'
                mat.show_transparent_back = False
                obj.visible_shadow = False
        made.append((obj, part))

    def put(obj, world):
        before = obj.rotation_quaternion.copy()
        obj.matrix_world = CONVERT @ type(CONVERT)(world.tolist()) @ CONVERT.inverted()
        obj.rotation_quaternion.make_compatible(before)

    def state(part):
        shown, at = True, part
        while at is not None:
            shown, at = shown and at.visible, None if at is node else at.parent
        return np.array(part.matrixWorld.elements).reshape(4, 4).T, bool(shown)

    if include_hidden:
        node.traverse(add)
    else:
        node.traverseVisible(add)
    for obj, part in made:
        put(obj, state(part)[0])
    if act:
        parts, played = [], []
        node.traverse(parts.append)
        for k in range(2*act.end+1):
            act.show(k/2)
            node.updateWorldMatrix(True, True)
            played.append({id(p): state(p) for p in parts if getattr(p, 'isMesh', False)})
        first = {id(p) for _, p in made}
        for part in parts:
            if id(part) not in first and any(now[id(part)][1] for now in played if id(part) in now):
                add(part)
        for obj, part in made:
            worlds, shown = zip(*(now[id(part)] for now in played))
            sizes = np.linalg.norm(np.array(worlds)[:, :3, :3], axis=1)
            paths = ('location', 'rotation_quaternion') + (('scale',) if np.ptp(sizes, axis=0).max() > 1e-6 else ())
            for k, world in enumerate(worlds):
                put(obj, world)
                for path in paths:
                    obj.keyframe_insert(path, frame=1+k/2)
                if not all(shown) and (not k or shown[k] != shown[k-1]):
                    obj.hide_viewport = obj.hide_render = not shown[k]
                    for path in ('hide_viewport', 'hide_render') if any(shown) else ():
                        obj.keyframe_insert(path, frame=1+k/2)
    if pairs is not None:
        pairs.extend(made)
    return [obj for obj, _ in made]
