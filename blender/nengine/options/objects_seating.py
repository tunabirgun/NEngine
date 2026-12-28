# SPDX-License-Identifier: GPL-3.0-or-later
"""Option tables, measured limits and sourced presets for all 52 seating and bed objects."""
from math import ceil, floor, radians

from .finishes import FINISH_WOOD, enrich_spec
from .objects import COVER_TO_JS, METAL_TO_JS, STONE_TO_JS, WOOD_TO_JS, ObjectSpec

SEATING_HOME = 'Furniture/Seating and beds'

WOODS = ('Oak', 'Walnut', 'Mahogany', 'Ebony', 'Pine', 'Bamboo')
WOODS_LACQUER = ('Vermilion Lacquer', *WOODS)
METALS = ('Chrome', 'Stainless', 'Steel', 'Brass', 'Dark Bronze', 'Cast Iron', 'Silver')
STONES = ('Statuary Marble', 'Limestone', 'Travertine', 'Sandstone', 'Concrete', 'Pale Terrazzo')

# Curated finish palettes per material role (all distinct in colour and roughness).
COVERS_LEATHER = ('Leather', 'Velvet', 'Wool Twill', 'Linen', 'Oxblood', 'Olive', 'Navy Slate', 'Ochre', 'Parchment', 'Ivory', 'Espresso', 'Charcoal')
COVERS_FABRIC = ('Linen', 'Wool Twill', 'Velvet', 'Leather', 'Oxblood', 'Olive', 'Navy Slate', 'Parchment', 'Slate', 'Umber', 'Ochre', 'Charcoal')
COVERS_MESH = ('Charcoal', 'Slate', 'Espresso', 'Navy Slate', 'Wool Twill', 'Parchment')
COVERS_SHELL = ('Ember', 'Ivory', 'Charcoal', 'Ochre', 'Slate', 'Oxblood', 'Olive')
COVERS_CORD = ('Parchment', 'Charcoal', 'Espresso', 'Umber', 'Linen', 'Ochre')
COVERS_PIPING = ('Ochre', 'Parchment', 'Ivory', 'Espresso', 'Oxblood', 'Slate')
COVERS_SWATCH = ('Olive', 'Oxblood', 'Slate', 'Umber', 'Ochre', 'Parchment', 'Ivory', 'Charcoal', 'Velvet', 'Linen')


def _safe_dim_limits(base_dim, scale_lo, scale_hi):
    """Millimetre-rounded limits strictly inside the builder's valid scaleRange."""
    lo = ceil(base_dim * scale_lo * 1000.0 + 0.25) / 1000.0
    hi = floor(base_dim * scale_hi * 1000.0 - 0.25) / 1000.0
    return (round(lo, 3), round(hi, 3))


def _with_default(choices, default):
    if default in choices:
        return choices
    return (default, *choices)


def _chair_post_build(base_width, scale_axes, mat_roles):
    """Apply Blender-extra width scaling and material overrides without altering defaults."""
    def apply(K, root, values):
        from ..engine.library.seating.kit import finishOf
        w = values.get('width')
        if w is not None and abs(w - base_width) > 1e-6:
            s = w / base_width
            sx = s if 'x' in scale_axes else 1.0
            sz = s if 'z' in scale_axes else 1.0
            root.scale.set(sx, 1.0, sz)
        overrides = {}
        for field_name, (parts, finish_kind, lookup, default_label) in mat_roles.items():
            choice = values.get(field_name)
            if choice is not None and choice != default_label:
                mat = finishOf(K, finish_kind, lookup[choice])
                for pname in parts:
                    overrides[pname] = mat
        if overrides:
            def recolor(o):
                if getattr(o, 'isMesh', False):
                    short = (o.name or '').rsplit('.', 1)[-1]
                    if short in overrides:
                        o.material = overrides[short]
            root.traverse(recolor)
    return apply


def _piano_bench_post_build(_K, root, _values):
    """Seat the two side adjustment knobs flush into the recessed apron (closes 20 mm JS gap)."""
    def fix_knob(o):
        if getattr(o, 'isMesh', False) and (o.name or '').endswith('.knob'):
            if o.position.x > 0.0:
                o.position.x -= 0.022
            elif o.position.x < 0.0:
                o.position.x += 0.022
    root.traverse(fix_knob)


def _seating_spec(
    Field,
    *,
    kind,
    label,
    subgroup,
    factory,
    default_preset,
    dim_axis,
    dim_label,
    base_dim,
    scale_range,
    dim_presets,
    dim_tip,
    sources,
    wood=None,
    metal=None,
    cover=None,
    cover_label='Upholstery',
    cover_choices=COVERS_FABRIC,
    cover_omit_default=False,
    seat_height=None,
    pose=None,
):
    """Create one ObjectSpec for a piece in `library/seating` (`chairs.py` or `sofas.py`)."""
    dim_default = round(base_dim, 3)
    dim_limits = _safe_dim_limits(base_dim, scale_range[0], scale_range[1])
    rows = []
    measure = {}

    if seat_height is not None:
        sh_limits, sh_default, sh_presets, sh_tip = seat_height
        rows.append(Field('seat_height', 'Seat Height', 'm', sh_limits, sh_default, 'Size', 2, sh_presets, sh_tip))
        measure['seat_height'] = ('seat_height', sh_default)

    dim_key = 'height' if dim_axis == 'z' else 'width'
    rows.append(Field(dim_key, dim_label, 'm', dim_limits, dim_default, 'Size', 2, dim_presets, dim_tip))
    measure[dim_key] = (dim_axis, base_dim)

    if wood is not None:
        w_default, w_choices, w_presets, w_tip = wood
        rows.append(Field('wood', 'Wood', 'choice', _with_default(w_choices, w_default), w_default,
                          'Finish', 2, w_presets, w_tip))

    if metal is not None:
        m_default, m_choices, m_presets, m_tip = metal
        rows.append(Field('metal', 'Metal', 'choice', _with_default(m_choices, m_default), m_default,
                          'Finish', 2, m_presets, m_tip))

    if cover is not None:
        c_default, c_presets, c_tip = cover
        rows.append(Field('cover', cover_label, 'choice', _with_default(cover_choices, c_default), c_default,
                          'Finish', 2, c_presets, c_tip))

    if pose is not None:
        p_name, p_label, p_unit, p_limits, p_default, p_level, p_presets, p_tip, _ = pose
        rows.append(Field(p_name, p_label, p_unit, p_limits, p_default, 'Pose', p_level, p_presets, p_tip))

    def to_js(values):
        opts = {}
        val = values[dim_key]
        if abs(val - dim_default) > 1e-6:
            opts['scale'] = round(val / base_dim, 6)
        if seat_height is not None:
            opts['seatHeight'] = round(values['seat_height'], 6)
        if wood is not None:
            opts['wood'] = WOOD_TO_JS[values['wood']]
        if metal is not None:
            opts['metal'] = METAL_TO_JS[values['metal']]
        if cover is not None:
            if not (cover_omit_default and values['cover'] == cover[0]):
                opts['cover'] = COVER_TO_JS[values['cover']]
        api = {}
        if pose is not None:
            p_name, _, p_unit, _, _, _, _, _, api_method = pose
            raw_p = values[p_name]
            if abs(raw_p) > 1e-9:
                api[api_method] = round(raw_p / 100.0 if p_unit == '%' else raw_p, 6)
        return opts, {}, api

    return ObjectSpec(
        kind=kind,
        label=label,
        home=SEATING_HOME,
        subgroup=subgroup,
        route=f'library/seating/{factory}',
        factory=factory,
        default_preset=default_preset,
        fields=tuple(rows),
        to_js=to_js,
        measure=measure,
        sources=sources,
    )


def build_seating_specs(Field):
    """Build all 52 seating and bed ObjectSpecs using the shared Field dataclass."""
    specs = []
    S = lambda **kw: specs.append(_seating_spec(Field, **kw))

    # ── Chairs (21) ──────────────────────────────────────────────────────────

    S(
        kind='lion_leg_chair', label='Lion-Leg Chair', subgroup='Chairs', factory='createLionLegChair',
        default_preset='New Kingdom (Met 36.3.152)',
        dim_axis='z', dim_label='Height', base_dim=0.530000, scale_range=(0.994286, 1.12),
        dim_presets={'Palace Ebony': 0.560, 'Tall Reception': 0.590},
        dim_tip='Scale the chair proportionally from the floor (0.530 m tall in Met 36.3.152)',
        wood=('Walnut', WOODS, {'Palace Ebony': 'Ebony', 'Tall Reception': 'Oak'},
              'Choose the timber for the carved lion legs, rails and slatted back'),
        cover=('Linen', {'Palace Ebony': 'Parchment', 'Tall Reception': 'Ochre'},
               'Choose the woven seat cord colour'),
        cover_label='Seat Cord', cover_choices=COVERS_FABRIC,
        sources=('The Metropolitan Museum of Art, Hatnefer\'s chair, ca. 1491-1473 BCE, 36.3.152',),
    )

    S(
        kind='klismos', label='Klismos', subgroup='Chairs', factory='createKlismos',
        default_preset='Classical Revival (Met 2001.207)',
        dim_axis='z', dim_label='Height', base_dim=0.913100, scale_range=(0.88, 1.12),
        dim_presets={'Compact Dining': 0.840, 'Salon Ebony': 0.960},
        dim_tip='Scale the klismos proportionally from the floor (0.913 m tall in Met 2001.207)',
        wood=('Walnut', WOODS, {'Compact Dining': 'Oak', 'Salon Ebony': 'Ebony'},
              'Choose the timber for the sabre legs and curved crest rail'),
        cover=('Parchment', {'Compact Dining': 'Linen', 'Salon Ebony': 'Leather'},
               'Choose the seat upholstery finish'),
        cover_label='Seat', cover_choices=COVERS_FABRIC,
        sources=('The Metropolitan Museum of Art, "Klismos" chair, ca. 1937, 2001.207',),
    )

    S(
        kind='horseshoe_folding_chair', label='Horseshoe Folding Chair', subgroup='Chairs',
        factory='createHorseshoeFoldingChair', default_preset='Ming Jiaoyi (Met 69.217)',
        dim_axis='z', dim_label='Height', base_dim=0.966500, scale_range=(0.892824, 1.097741),
        dim_presets={'Study Rosewood': 1.020, 'Folded for Travel': 0.967},
        dim_tip='Scale the unfolded chair proportionally from the floor (0.966 m tall in Met 69.217)',
        wood=('Mahogany', WOODS, {'Study Rosewood': 'Ebony', 'Folded for Travel': 'Walnut'},
              'Choose the timber for the horseshoe rail, splat and crossed legs'),
        cover=('Linen', {'Study Rosewood': 'Leather', 'Folded for Travel': 'Parchment'},
               'Choose the woven seat sling finish'),
        cover_label='Seat Sling', cover_choices=COVERS_FABRIC,
        pose=('fold', 'Fold', '%', (0.0, 100.0), 0.0, 2, {'Folded for Travel': 85.0},
              'Fold the crossed legs closed while keeping the floor bars grounded', 'setFold'),
        sources=('The Metropolitan Museum of Art, Folding chair (jiaoyi), 13th-14th century, 69.217',),
    )

    S(
        kind='savonarola', label='Savonarola Chair', subgroup='Chairs', factory='createSavonarola',
        default_preset='Florentine Walnut (Met 1975.1.2076)',
        dim_axis='z', dim_label='Height', base_dim=0.818000, scale_range=(0.88, 1.12),
        dim_presets={'Low Study': 0.760, 'Hall Oak': 0.890},
        dim_tip='Scale the X-slat armchair proportionally from the floor (0.818 m tall in Met 1975.1.2076)',
        wood=('Walnut', WOODS, {'Low Study': 'Mahogany', 'Hall Oak': 'Oak'},
              'Choose the timber for the interleaved S-slats, arms and crest'),
        sources=('The Metropolitan Museum of Art, Folding armchair (sedia a Savonarola), late 15th c., 1975.1.2076',),
    )

    S(
        kind='glastonbury', label='Glastonbury Chair', subgroup='Chairs', factory='createGlastonbury',
        default_preset='Tudor Oak (V&A W.232-1923)',
        dim_axis='z', dim_label='Height', base_dim=1.050808, scale_range=(0.88, 1.12),
        dim_presets={'Chancel Dark': 1.120, 'Low Cloister': 0.960},
        dim_tip='Scale the pegged X-frame chair proportionally from the floor (1.051 m tall in V&A W.232-1923)',
        wood=('Oak', WOODS, {'Chancel Dark': 'Walnut', 'Low Cloister': 'Pine'},
              'Choose the timber for the pegged frame, elbowed arms and panelled back'),
        sources=('Victoria and Albert Museum, Glastonbury armchair, mid-16th century, W.232-1923',),
    )

    S(
        kind='windsor', label='Windsor Armchair', subgroup='Chairs', factory='createWindsor',
        default_preset='English Comb-Back (V&A W.11-1969)',
        dim_axis='z', dim_label='Height', base_dim=1.083357, scale_range=(0.88, 1.12),
        dim_presets={'American Tall (Met 2015.501)': 1.191, 'Parlour Low': 0.990},
        dim_tip='Scale the comb-back Windsor proportionally (1.083 m tall in V&A W.11-1969; 1.191 m matches Met 2015.501 seat height 0.457 m)',
        wood=('Walnut', WOODS, {'American Tall (Met 2015.501)': 'Oak', 'Parlour Low': 'Mahogany'},
              'Choose the timber for the saddled seat, splayed legs, spindles and comb'),
        sources=(
            'Victoria and Albert Museum, Windsor chair, ca. 1750, W.11-1969',
            'The Metropolitan Museum of Art, Comb-back Windsor armchair, ca. 1770, 2015.501 (seat 0.457 m)',
        ),
    )

    S(
        kind='chippendale', label='Chippendale Side Chair', subgroup='Chairs', factory='createChippendale',
        default_preset='Rococo Mahogany (Met 64.101.983)',
        dim_axis='z', dim_label='Height', base_dim=1.000383, scale_range=(0.88, 1.12),
        dim_presets={'Walnut Dining': 0.950, 'Drawing Room Gold': 1.050},
        dim_tip='Scale the cabriole side chair proportionally from the floor (1.000 m tall in Met 64.101.983)',
        wood=('Mahogany', WOODS, {'Walnut Dining': 'Walnut', 'Drawing Room Gold': 'Ebony'},
              'Choose the timber for the carved cabriole legs, serpentine crest and pierced splat'),
        cover=('Velvet', {'Walnut Dining': 'Leather', 'Drawing Room Gold': 'Ochre'},
               'Choose the upholstery of the drop-in slip seat'),
        cover_label='Slip Seat', cover_choices=COVERS_FABRIC,
        sources=('The Metropolitan Museum of Art, Side chair, ca. 1755-60, 64.101.983',),
    )

    S(
        kind='shaker_chair', label='Shaker Dining Chair', subgroup='Chairs', factory='createShakerChair',
        default_preset='Low-Back (Met 66.10.5)',
        dim_axis='z', dim_label='Height', base_dim=0.658000, scale_range=(0.979100, 1.104394),
        dim_presets={'Dark Walnut & Oxblood': 0.690, 'Maple & Linen': 0.720},
        dim_tip='Scale the low-back dining chair proportionally from the floor (0.658 m tall in Met 66.10.5)',
        wood=('Oak', WOODS, {'Dark Walnut & Oxblood': 'Walnut', 'Maple & Linen': 'Pine'},
              'Choose the timber for the slender turned posts, rungs and curved slats'),
        cover=('Slate', {'Dark Walnut & Oxblood': 'Oxblood', 'Maple & Linen': 'Linen'},
               'Choose the woven cotton tape seat colour'),
        cover_label='Tape Seat', cover_choices=COVERS_FABRIC,
        sources=('The Metropolitan Museum of Art, Shaker side chair, 1840-60, 66.10.5',),
    )

    S(
        kind='ladder_rocker', label='Ladder-Back Rocker', subgroup='Chairs', factory='createLadderRocker',
        default_preset='Shaker Parlor',
        dim_axis='z', dim_label='Height', base_dim=1.139986, scale_range=(0.88, 1.12),
        dim_presets={'Leaning Back': 1.140, 'Compact Porch Oak': 1.040},
        dim_tip='Scale the four-slat rocking chair proportionally at level rest (1.140 m tall)',
        wood=('Mahogany', WOODS, {'Leaning Back': 'Walnut', 'Compact Porch Oak': 'Oak'},
              'Choose the timber for the runners, mushroom-capped arms and ladder back'),
        cover=('Umber', {'Leaning Back': 'Olive', 'Compact Porch Oak': 'Linen'},
               'Choose the woven seat tape colour'),
        cover_label='Seat Tape', cover_choices=COVERS_FABRIC,
        pose=('rock', 'Rock', 'rad', (-0.2, 0.2), 0.0, 2, {'Leaning Back': -0.14},
              'Roll the chair along its circular runners without slipping', 'setRock'),
        sources=('NEngine composite Shaker ladder-back rocker design (measured body rocking period)',),
    )

    S(
        kind='bentwood_chair', label='Bentwood Cafe Chair', subgroup='Chairs', factory='createBentwoodChair',
        default_preset='Thonet 214',
        dim_axis='z', dim_label='Height', base_dim=0.840034, scale_range=(0.88, 1.12),
        dim_presets={'1881 High-Back (MoMA 461.2008)': 0.930, 'Bistro Ebony': 0.800},
        dim_tip='Scale the steamed bentwood chair proportionally (0.840 m tall in Thonet 214; 0.930 m matches MoMA 461.2008)',
        wood=('Walnut', WOODS, {'1881 High-Back (MoMA 461.2008)': 'Mahogany', 'Bistro Ebony': 'Ebony'},
              'Choose the timber finish for the steam-bent hoops and splayed legs'),
        cover=('Linen', {'1881 High-Back (MoMA 461.2008)': 'Parchment', 'Bistro Ebony': 'Oxblood'},
               'Choose the caned or upholstered seat inset finish'),
        cover_label='Seat Inset', cover_choices=COVERS_FABRIC,
        sources=(
            'Gebruder Thonet, Bentwood chair 214 product specification (0.84 m tall)',
            'The Museum of Modern Art, Michael Thonet Chair no. 14, 1881, 461.2008 (0.93 m tall)',
        ),
    )

    S(
        kind='tub_chair', label='Tub Club Chair', subgroup='Chairs', factory='createTubChair',
        default_preset='Club Leather (V&A W.7-1994)',
        dim_axis='z', dim_label='Height', base_dim=0.828000, scale_range=(0.88, 1.12),
        dim_presets={'Velvet Study': 0.860, 'Compact Reading': 0.760},
        dim_tip='Scale the upholstered tub chair proportionally from the floor (0.828 m tall in V&A W.7-1994)',
        wood=('Ebony', WOODS, {'Velvet Study': 'Mahogany', 'Compact Reading': 'Oak'},
              'Choose the timber finish for the four tapered feet'),
        cover=('Leather', {'Velvet Study': 'Oxblood', 'Compact Reading': 'Wool Twill'},
               'Choose the upholstery of the curved wrap and loose seat cushion'),
        cover_label='Upholstery', cover_choices=COVERS_LEATHER,
        sources=('Victoria and Albert Museum, Armchair, 1952, W.7-1994',),
    )

    S(
        kind='strap_tube_chair', label='Tubular-Steel Strap Chair', subgroup='Chairs', factory='createStrapTubeChair',
        default_preset='Model B3 Chrome (V&A W.2-2005)',
        dim_axis='z', dim_label='Height', base_dim=0.723182, scale_range=(0.892308, 1.12),
        dim_presets={'Bauhaus Canvas': 0.723, 'Warm Bronze & Tan': 0.760},
        dim_tip='Scale the tubular-steel strap chair proportionally from the floor (0.723 m tall in V&A W.2-2005)',
        metal=('Chrome', METALS, {'Bauhaus Canvas': 'Stainless', 'Warm Bronze & Tan': 'Dark Bronze'},
               'Choose the metal finish for the bent 20 mm steel frame'),
        cover=('Leather', {'Bauhaus Canvas': 'Linen', 'Warm Bronze & Tan': 'Ochre'},
               'Choose the taut seat, back and arm sling finish'),
        cover_label='Straps', cover_choices=COVERS_LEATHER,
        sources=(
            'Victoria and Albert Museum, Club chair model B3, 1925-26, W.2-2005',
            'Knoll, Wassily chair product specification',
        ),
    )

    S(
        kind='pavilion_chair', label='Pavilion Lounge Chair', subgroup='Chairs', factory='createPavilionChair',
        default_preset='Classic Leather (MoMA 552.1953)',
        dim_axis='z', dim_label='Height', base_dim=0.775962, scale_range=(0.88, 1.12),
        dim_presets={'1929 Pavilion Ivory': 0.776, 'Espresso Lounge': 0.820},
        dim_tip='Scale the crossed-bar lounge chair proportionally from the floor (0.776 m tall in Knoll/MoMA spec)',
        metal=('Chrome', METALS, {'1929 Pavilion Ivory': 'Chrome', 'Espresso Lounge': 'Stainless'},
               'Choose the metal finish for the crossed flat-bar frame'),
        cover=('Leather', {'1929 Pavilion Ivory': 'Ivory', 'Espresso Lounge': 'Espresso'},
               'Choose the leather finish for the quilted seat and back cushions'),
        cover_label='Cushions', cover_choices=COVERS_LEATHER,
        sources=(
            'The Museum of Modern Art, Barcelona chair, designed 1929, 552.1953',
            'Knoll, Barcelona chair product specification',
        ),
    )

    S(
        kind='shell_lounge', label='Moulded-Plywood Lounge Chair', subgroup='Chairs', factory='createShellLounge',
        default_preset='Classic 670 (MoMA 336.1960)',
        dim_axis='z', dim_label='Height', base_dim=0.810696, scale_range=(0.88, 1.12),
        dim_presets={'Tall Edition': 0.860, 'Turned Ebony': 0.811},
        dim_tip='Scale the three-shell swivel lounge chair proportionally (0.811 m classic height; 0.860 m tall edition)',
        wood=('Walnut', WOODS, {'Tall Edition': 'Mahogany', 'Turned Ebony': 'Ebony'},
              'Choose the outer veneer timber for the three moulded plywood shells'),
        cover=('Leather', {'Tall Edition': 'Parchment', 'Turned Ebony': 'Espresso'},
               'Choose the leather finish for the buttoned pads and arm cushions'),
        cover_label='Leather Pads', cover_choices=COVERS_LEATHER,
        pose=('swivel', 'Swivel', 'rad', (-radians(180), radians(180)), 0.0, 3, {'Turned Ebony': radians(28)},
              'Turn the seat and shell assembly on its five-star column', 'setSwivel'),
        sources=(
            'The Museum of Modern Art, Lounge chair and ottoman, 1956, 336.1960.a-b',
            'Herman Miller, Eames lounge chair and ottoman product specification (standard and tall editions)',
        ),
    )

    S(
        kind='s_cantilever', label='S-Cantilever Chair', subgroup='Chairs', factory='createSCantilever',
        default_preset='Panton Ember (MoMA 339.1969)',
        dim_axis='z', dim_label='Height', base_dim=0.815304, scale_range=(0.88, 1.12),
        dim_presets={'Classic Ivory': 0.830, 'Matte Charcoal': 0.780},
        dim_tip='Scale the one-piece cantilever chair proportionally from the floor (0.815 m tall in MoMA 339.1969)',
        cover=('Ember', {'Classic Ivory': 'Ivory', 'Matte Charcoal': 'Charcoal'},
               'Choose the moulded shell finish'),
        cover_label='Shell Finish', cover_choices=COVERS_SHELL, cover_omit_default=True,
        sources=(
            'The Museum of Modern Art, Verner Panton Stacking side chair, 1959-60, 339.1969',
            'Victoria and Albert Museum, Panton chair, 1960, CIRC.74-1969',
        ),
    )

    S(
        kind='zaisu', label='Zaisu Floor Chair', subgroup='Chairs', factory='createZaisu',
        default_preset='Bent Ply (1963)',
        dim_axis='z', dim_label='Height', base_dim=0.395501, scale_range=(0.88, 1.12),
        dim_presets={'Natural Pine': 0.370, 'Tall Lacquered': 0.430},
        dim_tip='Scale the legless floor chair proportionally from the floor (0.396 m tall)',
        wood=('Walnut', WOODS, {'Natural Pine': 'Pine', 'Tall Lacquered': 'Ebony'},
              'Choose the bent plywood finish'),
        sources=('Tendo Mokko zaisu floor chair (1963), measured specification (0.33 x 0.50 x 0.40 m)',),
    )

    S(
        kind='task_chair', label='Mesh Task Chair', subgroup='Chairs', factory='createTaskChair',
        default_preset='Size B Standard',
        dim_axis='x', dim_label='Width', base_dim=0.683987, scale_range=(0.921786, 1.055357),
        dim_presets={'Size A Compact': 0.654, 'Size C Wide': 0.718},
        dim_tip='Scale the chair frame across arms (Size A 0.654 m, Size B 0.684 m, Size C 0.718 m)',
        seat_height=(
            (0.376, 0.500), 0.440, {'Size A Compact': 0.406, 'Size C Wide': 0.480},
            'Raise or lower the gas column within the published 0.376 to 0.500 m range',
        ),
        cover=('Charcoal', {'Size A Compact': 'Slate', 'Size C Wide': 'Espresso'},
               'Choose the taut suspension mesh colour'),
        cover_label='Mesh', cover_choices=COVERS_MESH,
        pose=('swivel', 'Swivel', 'rad', (-radians(180), radians(180)), 0.0, 3, {'Size C Wide': radians(-20)},
              'Swivel the seat and backrest on the gas column', 'setSwivel'),
        sources=('Herman Miller, New Aeron chairs technical specifications (Sizes A, B, C; seat lift 0.376-0.500 m)',),
    )

    S(
        kind='knotted_chair', label='Knotted-Fibre Chair', subgroup='Chairs', factory='createKnottedChair',
        default_preset='Natural Cord (V&A W.49-2005)',
        dim_axis='z', dim_label='Height', base_dim=0.726729, scale_range=(0.88, 1.12),
        dim_presets={'Carbon Charcoal': 0.727, 'Tall Umber': 0.790},
        dim_tip='Scale the resin-stiffened knotted chair proportionally from the floor (0.727 m tall in V&A W.49-2005)',
        cover=('Parchment', {'Carbon Charcoal': 'Charcoal', 'Tall Umber': 'Umber'},
               'Choose the knotted fibre cord colour'),
        cover_label='Cord', cover_choices=COVERS_CORD,
        sources=('Victoria and Albert Museum, Knotted chair, 1996, W.49-2005',),
    )

    # Three furniture.py chairs (seatY in JS + Blender-extra width & finish options, defaults unchanged)
    specs.append(ObjectSpec(
        kind='study_chair', label='Study Chair', home=SEATING_HOME, subgroup='Chairs',
        route='library/furniture/createStudyChair', factory='createStudyChair', default_preset='Standard',
        fields=(
            Field('seat_height', 'Seat Height', 'm', (0.380, 0.500), 0.450, 'Size', 2,
                  {'Low Desk': 0.420, 'Tall Desk': 0.480},
                  'Raise or lower the seat slab and leather pad above the floor (EN 1729 adult 0.45-0.48 m)'),
            Field('width', 'Width', 'm', (0.360, 0.500), 0.420, 'Size', 2,
                  {'Low Desk': 0.400, 'Tall Desk': 0.460},
                  'Set the overall seat width across the legs and slats', extra=True),
            Field('wood', 'Wood', 'choice', WOODS, 'Walnut', 'Finish', 2,
                  {'Low Desk': 'Oak', 'Tall Desk': 'Mahogany'},
                  'Choose the timber finish for the frame, seat and back slats', extra=True),
            Field('cover', 'Seat Pad', 'choice', COVERS_LEATHER, 'Leather', 'Finish', 2,
                  {'Low Desk': 'Wool Twill', 'Tall Desk': 'Oxblood'},
                  'Choose the upholstery of the padded seat cushion', extra=True),
        ),
        to_js=lambda v: ({'seatY': round(v['seat_height'], 6)}, {}, {}),
        measure={'seat_height': ('seat_y', 0.450), 'width': ('x', 0.420)},
        sources=('EN 1729 / NEngine standard study furniture ergonomics',),
        post_build=_chair_post_build(
            0.420, ('x',),
            {
                'wood': (('legFront', 'legBack', 'topRail', 'lowRail', 'rung', 'seat', 'slat'), 'wood', WOOD_TO_JS, 'Walnut'),
                'cover': (('pad',), 'cover', COVER_TO_JS, 'Leather'),
            },
        ),
    ))

    specs.append(ObjectSpec(
        kind='armchair', label='Club Armchair', home=SEATING_HOME, subgroup='Chairs',
        route='library/furniture/createArmchair', factory='createArmchair', default_preset='Club',
        fields=(
            Field('seat_height', 'Seat Height', 'm', (0.360, 0.480), 0.420, 'Size', 2,
                  {'Deep Lounge': 0.380, 'Upright Reading': 0.460},
                  'Set the height of the loose seat cushion top above the floor'),
            Field('width', 'Width', 'm', (0.640, 0.880), 0.731, 'Size', 2,
                  {'Deep Lounge': 0.800, 'Upright Reading': 0.690},
                  'Set the full width across the rolled arms', extra=True),
            Field('cover', 'Upholstery', 'choice', COVERS_LEATHER, 'Leather', 'Finish', 2,
                  {'Deep Lounge': 'Velvet', 'Upright Reading': 'Oxblood'},
                  'Choose the upholstery covering the body, rolled arms and cushion', extra=True),
            Field('wood', 'Feet', 'choice', WOODS, 'Walnut', 'Finish', 3,
                  {'Deep Lounge': 'Ebony', 'Upright Reading': 'Mahogany'},
                  'Choose the timber finish for the four turned feet', extra=True),
        ),
        to_js=lambda v: ({'seatY': round(v['seat_height'], 6)}, {}, {}),
        measure={'seat_height': ('seat_y', 0.420), 'width': ('x', 0.730891)},
        sources=('EN 1729 / NEngine standard study furniture ergonomics',),
        post_build=_chair_post_build(
            0.730891, ('x',),
            {
                'cover': (('base', 'cushion', 'arm', 'armRoll', 'back', 'backRoll'), 'cover', COVER_TO_JS, 'Leather'),
                'wood': (('foot',), 'wood', WOOD_TO_JS, 'Walnut'),
            },
        ),
    ))

    specs.append(ObjectSpec(
        kind='hover_chair', label='Hover Chair', home=SEATING_HOME, subgroup='Chairs',
        route='library/furniture/createHoverChair', factory='createHoverChair', default_preset='Standard',
        fields=(
            Field('seat_height', 'Seat Height', 'm', (0.340, 0.560), 0.440, 'Size', 2,
                  {'Low Lounge': 0.370, 'High Perch': 0.520},
                  'Set the floating seat height above the grounded induction base'),
            Field('width', 'Diameter', 'm', (0.520, 0.740), 0.620, 'Size', 2,
                  {'Low Lounge': 0.680, 'High Perch': 0.560},
                  'Set the overall diameter of the induction base and floating seat shell', extra=True),
            Field('metal', 'Base Finish', 'choice', METALS, 'Dark Bronze', 'Finish', 2,
                  {'Low Lounge': 'Chrome', 'High Perch': 'Cast Iron'},
                  'Choose the metal finish for the grounded induction plinth', extra=True),
            Field('cover', 'Seat Cushion', 'choice', COVERS_FABRIC, 'Wool Twill', 'Finish', 2,
                  {'Low Lounge': 'Leather', 'High Perch': 'Velvet'},
                  'Choose the upholstery of the inner seat pan', extra=True),
        ),
        to_js=lambda v: ({'seatY': round(v['seat_height'], 6)}, {}, {}),
        measure={'seat_height': ('seat_y', 0.440), 'width': ('x', 0.620)},
        sources=('EN 1729 / NEngine standard study furniture ergonomics',),
        allow_floating=('keel', 'pan', 'back', 'field'),
        post_build=_chair_post_build(
            0.620, ('x', 'z'),
            {
                'metal': (('base',), 'metal', METAL_TO_JS, 'Dark Bronze'),
                'cover': (('pan',), 'cover', COVER_TO_JS, 'Wool Twill'),
            },
        ),
    ))

    # ── Stools & Ottomans (10) ───────────────────────────────────────────────

    S(
        kind='egyptian_folding_stool', label='Egyptian Folding Stool', subgroup='Stools & Ottomans',
        factory='createEgyptianFoldingStool', default_preset='New Kingdom (Met 12.182.49)',
        dim_axis='z', dim_label='Height', base_dim=0.324203, scale_range=(0.903025, 1.12),
        dim_presets={'Tall Walnut': 0.355, 'Folded Flat': 0.324},
        dim_tip='Scale the unfolded stool proportionally from the floor (0.324 m tall in Met 12.182.49)',
        wood=('Ebony', WOODS, {'Tall Walnut': 'Walnut', 'Folded Flat': 'Mahogany'},
              'Choose the timber for the crossed goose-head legs and dished rails'),
        cover=('Leather', {'Tall Walnut': 'Parchment', 'Folded Flat': 'Leather'},
               'Choose the leather sling finish'),
        cover_label='Sling', cover_choices=COVERS_LEATHER,
        pose=('fold', 'Fold', '%', (0.0, 100.0), 0.0, 2, {'Folded Flat': 90.0},
              'Fold the crossed frames together while keeping the floor bars grounded', 'setFold'),
        sources=('The Metropolitan Museum of Art, Folding stool, ca. 1550-1300 BCE, 12.182.49',),
    )

    S(
        kind='iron_curule', label='Iron Curule Stool', subgroup='Stools & Ottomans',
        factory='createIronCurule', default_preset='Forged Iron (V&A 696-1904)',
        dim_axis='z', dim_label='Height', base_dim=0.530000, scale_range=(0.88, 1.1032),
        dim_presets={'Bronze Magistrate': 0.565, 'Folded': 0.530},
        dim_tip='Scale the unfolded X-stool proportionally from the floor (0.530 m tall in V&A 696-1904)',
        metal=('Cast Iron', METALS, {'Bronze Magistrate': 'Dark Bronze', 'Folded': 'Steel'},
               'Choose the metal finish for the forged S-curved legs and rails'),
        cover=('Leather', {'Bronze Magistrate': 'Oxblood', 'Folded': 'Leather'},
               'Choose the slung seat finish'),
        cover_label='Sling', cover_choices=COVERS_LEATHER,
        pose=('fold', 'Fold', '%', (0.0, 100.0), 0.0, 2, {'Folded': 90.0},
              'Fold the crossed iron frames inward while keeping the floor bars grounded', 'setFold'),
        sources=('Victoria and Albert Museum, Folding stool, 11th century, 696-1904',),
    )

    S(
        kind='milking_stool', label='Milking Stool', subgroup='Stools & Ottomans',
        factory='createMilkingStool', default_preset='Vernacular Pine',
        dim_axis='z', dim_label='Height', base_dim=0.300000, scale_range=(0.88, 1.12),
        dim_presets={'Low Hearth Oak': 0.270, 'Workshop Walnut': 0.330},
        dim_tip='Scale the three-legged stool proportionally from the floor (0.300 m tall)',
        wood=('Pine', WOODS, {'Low Hearth Oak': 'Oak', 'Workshop Walnut': 'Walnut'},
              'Choose the timber for the thick round slab seat and three splayed legs'),
        sources=('NEngine European vernacular three-legged milking stool design',),
    )

    S(
        kind='asesedwa', label='Asesedwa Stool', subgroup='Stools & Ottomans',
        factory='createAsesedwa', default_preset='Asante Prestige (Met 1979.206.263)',
        dim_axis='z', dim_label='Height', base_dim=0.371000, scale_range=(0.900403, 1.12),
        dim_presets={'Dark Carved': 0.395, 'Compact Ceremonial': 0.345},
        dim_tip='Scale the carved block stool proportionally from the floor (0.371 m tall in Met 1979.206.263)',
        wood=('Oak', WOODS, {'Dark Carved': 'Ebony', 'Compact Ceremonial': 'Mahogany'},
              'Choose the carved timber finish of the crescent seat, openwork drum and base'),
        sources=('The Metropolitan Museum of Art, Asesedwa (prestige stool), early to mid-19th c., 1979.206.263',),
    )

    S(
        kind='shell_ottoman', label='Moulded-Plywood Ottoman', subgroup='Stools & Ottomans',
        factory='createShellOttoman', default_preset='Classic 671 (MoMA 336.1960)',
        dim_axis='x', dim_label='Width', base_dim=0.664518, scale_range=(0.88, 1.044697),
        dim_presets={'Parchment & Palisander': 0.665, 'Compact Footstool': 0.600},
        dim_tip='Scale the moulded-plywood footstool proportionally (0.665 m wide in Herman Miller 671 spec)',
        wood=('Walnut', WOODS, {'Parchment & Palisander': 'Mahogany', 'Compact Footstool': 'Ebony'},
              'Choose the outer veneer timber for the moulded shell'),
        cover=('Leather', {'Parchment & Palisander': 'Parchment', 'Compact Footstool': 'Espresso'},
               'Choose the buttoned cushion leather finish'),
        cover_label='Cushion', cover_choices=COVERS_LEATHER,
        sources=(
            'The Museum of Modern Art, Lounge chair and ottoman, 1956, 336.1960.a-b',
            'Herman Miller, Eames lounge chair and ottoman product specification',
        ),
    )

    S(
        kind='loop_bar_stool', label='Loop Bar Stool', subgroup='Stools & Ottomans',
        factory='createLoopBarStool', default_preset='Bar Height (V&A W.37-2008)',
        dim_axis='x', dim_label='Width', base_dim=0.370000, scale_range=(0.886338, 1.105122),
        dim_presets={'Kitchen Counter': 0.370, 'High Bar Ebony': 0.390},
        dim_tip='Scale the stool frame width proportionally (0.370 m wide in V&A W.37-2008)',
        seat_height=(
            (0.620, 0.800), 0.720, {'Kitchen Counter': 0.660, 'High Bar Ebony': 0.790},
            'Adjust the gas-lift seat height between counter (0.62 m) and high bar (0.80 m)',
        ),
        wood=('Walnut', WOODS, {'Kitchen Counter': 'Oak', 'High Bar Ebony': 'Ebony'},
              'Choose the timber veneer for the contoured ply seat'),
        metal=('Chrome', METALS, {'Kitchen Counter': 'Stainless', 'High Bar Ebony': 'Chrome'},
               'Choose the metal finish for the base, column and footrest loop'),
        pose=('swivel', 'Swivel', 'rad', (-radians(180), radians(180)), 0.0, 3, {'High Bar Ebony': radians(30)},
              'Swivel the seat and footrest loop on the central column', 'setSwivel'),
        sources=('Victoria and Albert Museum, LEM bar stool, 1999, W.37-2008',),
    )

    specs.append(ObjectSpec(
        kind='lecture_stool', label='Lecture Stool', home=SEATING_HOME, subgroup='Stools & Ottomans',
        route='library/furniture/createLectureStool', factory='createLectureStool', default_preset='Counter',
        fields=(
            Field('seat_height', 'Seat Height', 'm', (0.540, 0.720), 0.620, 'Size', 2,
                  {'Low Workshop': 0.550, 'Drafting': 0.700},
                  'Set the round oak seat height while keeping all four legs joined to the brass foot ring'),
            Field('width', 'Diameter', 'm', (0.290, 0.440), 0.346, 'Size', 2,
                  {'Low Workshop': 0.320, 'Drafting': 0.380},
                  'Set the overall footprint diameter across the seat, legs and foot ring', extra=True),
            Field('wood', 'Wood', 'choice', WOODS, 'Walnut', 'Finish', 2,
                  {'Low Workshop': 'Oak', 'Drafting': 'Ebony'},
                  'Choose the timber finish for the round seat and splayed legs', extra=True),
            Field('metal', 'Foot Ring', 'choice', METALS, 'Brass', 'Finish', 3,
                  {'Low Workshop': 'Cast Iron', 'Drafting': 'Chrome'},
                  'Choose the metal finish for the circular footrest ring', extra=True),
        ),
        to_js=lambda v: ({'seatY': round(v['seat_height'], 6)}, {}, {}),
        measure={'seat_height': ('z', 0.620), 'width': ('x', 0.346)},
        sources=('NEngine standard counter and drafting stool heights (0.55-0.70 m)',),
        post_build=_chair_post_build(
            0.346, ('x', 'z'),
            {
                'wood': (('seat', 'leg', 'pad'), 'wood', WOOD_TO_JS, 'Walnut'),
                'metal': (('footRing',), 'metal', METAL_TO_JS, 'Brass'),
            },
        ),
    ))

    specs.append(ObjectSpec(
        kind='drum_throne', label='Drum Throne', home=SEATING_HOME, subgroup='Stools & Ottomans',
        route='library/music_instrument/createDrumThrone', factory='createDrumThrone', default_preset='Standard 13-Inch',
        fields=(
            Field('seat_height', 'Seat Height', 'm', (0.420, 0.660), 0.500, 'Size', 2,
                  {'Low Pocket': 0.450, 'High Studio': 0.600},
                  'Adjust the spindle height from the floor to the top of the round cushion'),
            Field('seat_diameter', 'Seat Diameter', 'm', (0.260, 0.440), 0.330, 'Size', 2,
                  {'Low Pocket': 0.300, 'High Studio': 0.380},
                  'Set the diameter of the padded round top (0.33 m is a standard 13-inch throne)'),
            Field('cushion', 'Seat Cover', 'choice', ('Leather', 'Velvet', 'Wool Twill', 'Oxblood'), 'Leather',
                  'Finish', 2, {'Low Pocket': 'Wool Twill', 'High Studio': 'Velvet'},
                  'Choose the upholstery of the round padded seat'),
            Field('metal', 'Hardware', 'choice', ('Chrome', 'Brass', 'Steel', 'Cast Iron'), 'Chrome',
                  'Finish', 3, {'Low Pocket': 'Cast Iron', 'High Studio': 'Brass'},
                  'Choose the metal finish for the tripod legs, braces and spindle'),
        ),
        to_js=lambda v: (
            {'seatY': round(v['seat_height'], 6), 'radius': round(v['seat_diameter'] / 2.0, 6)},
            {'cushion': COVER_TO_JS[v['cushion']], 'chrome': METAL_TO_JS[v['metal']]},
            {},
        ),
        measure={'seat_height': ('z', 0.500)},
        sources=('Standard 12-to-15 inch acoustic drum throne dimensions (0.30-0.38 m top, 0.42-0.66 m lift)',),
    ))

    specs.append(ObjectSpec(
        kind='pouf', label='Upholstered Pouf', home=SEATING_HOME, subgroup='Stools & Ottomans',
        route='createPouf', factory='createPouf', default_preset='Parlor Drum',
        fields=(
            Field('diameter', 'Diameter', 'm', (0.370, 0.840), 0.571, 'Size', 2,
                  {'Low Footstool': 0.420, 'Wide Floor Seat': 0.740},
                  'Set the full barrel diameter across the widest part of the pouf'),
            Field('height', 'Height', 'm', (0.260, 0.500), 0.380, 'Size', 2,
                  {'Low Footstool': 0.300, 'Wide Floor Seat': 0.440},
                  'Set the height from the floor to the crowned centre of the top'),
            Field('swatch', 'Fabric', 'choice', COVERS_SWATCH, 'Olive', 'Finish', 2,
                  {'Low Footstool': 'Oxblood', 'Wide Floor Seat': 'Slate'},
                  'Choose the outer upholstery fabric colour'),
            Field('piping', 'Piping', 'choice', COVERS_PIPING, 'Ochre', 'Finish', 3,
                  {'Low Footstool': 'Parchment', 'Wide Floor Seat': 'Ivory'},
                  'Choose the contrast cord colour running round the top seam'),
        ),
        to_js=lambda v: ({
            'radius': 0.28 if abs(v['diameter'] - 0.571) < 1e-6 else round(v['diameter'] / 2.04, 6),
            'height': round(v['height'], 6),
            'swatch': COVER_TO_JS[v['swatch']],
            'pipingSwatch': COVER_TO_JS[v['piping']],
        }, {}, {}),
        measure={'diameter': ('x', 0.571199), 'height': ('z', 0.380)},
        sources=('Standard upholstered drum pouf and footstool dimensions (0.40-0.75 m diameter)',),
    ))

    specs.append(ObjectSpec(
        kind='bean_bag', label='Bean Bag', home=SEATING_HOME, subgroup='Stools & Ottomans',
        route='createBeanBag', factory='createBeanBag', default_preset='Lounge',
        fields=(
            Field('width', 'Width', 'm', (0.620, 1.180), 0.856, 'Size', 2,
                  {'Compact Study': 0.680, 'Oversized Floor': 1.100},
                  'Set the full width across the slumped pear-shaped sack'),
            Field('height', 'Height', 'm', (0.340, 0.640), 0.480, 'Size', 2,
                  {'Compact Study': 0.380, 'Oversized Floor': 0.600},
                  'Set the resting height from the floor to the top crown'),
            Field('swatch', 'Fabric', 'choice', COVERS_SWATCH, 'Umber', 'Finish', 2,
                  {'Compact Study': 'Slate', 'Oversized Floor': 'Charcoal'},
                  'Choose the woven outer cover colour'),
        ),
        to_js=lambda v: ({
            'radius': 0.42 if abs(v['width'] - 0.856) < 1e-6 else round(v['width'] / 2.037013, 6),
            'height': round(v['height'], 6),
            'swatch': COVER_TO_JS[v['swatch']],
        }, {}, {}),
        measure={'width': ('x', 0.855545), 'height': ('z', 0.480)},
        sources=('Standard adult and compact floor bean bag dimensions (0.68-1.10 m diameter)',),
    ))

    # ── Sofas & Benches (12) ─────────────────────────────────────────────────

    S(
        kind='cassapanca', label='Cassapanca Chest-Bench', subgroup='Sofas & Benches', factory='createCassapanca',
        default_preset='Palazzo Four-Seat (Met 12.135.8)',
        dim_axis='x', dim_label='Width', base_dim=2.911000, scale_range=(0.88, 1.116627),
        dim_presets={'Compact Hall': 2.600, 'Grand Gallery': 3.200},
        dim_tip='Scale the Renaissance chest-bench proportionally (2.911 m wide in Met 12.135.8)',
        wood=('Walnut', WOODS, {'Compact Hall': 'Oak', 'Grand Gallery': 'Mahogany'},
              'Choose the timber for the stepped plinth, panelled chest, scroll arms and crest'),
        sources=('The Metropolitan Museum of Art, Bench (cassapanca), mid-16th century, 12.135.8',),
    )

    S(
        kind='backed_bench', label='Backed Bench', subgroup='Sofas & Benches', factory='createBackedBench',
        default_preset='Italian Trestle (Met 38.168.1)',
        dim_axis='x', dim_label='Width', base_dim=2.438000, scale_range=(0.88, 1.12),
        dim_presets={'Entryway Oak': 2.180, 'Refectory Long': 2.700},
        dim_tip='Scale the trestle bench proportionally (2.438 m wide in Met 38.168.1)',
        wood=('Walnut', WOODS, {'Entryway Oak': 'Oak', 'Refectory Long': 'Mahogany'},
              'Choose the timber for the shaped trestle boards, plank seat and crest'),
        sources=('The Metropolitan Museum of Art, Bench, 16th century, 38.168.1',),
    )

    S(
        kind='panelled_settle', label='Panelled Oak Settle', subgroup='Sofas & Benches', factory='createPanelledSettle',
        default_preset='Jacobean Two-Seat (V&A W.60-1925)',
        dim_axis='x', dim_label='Width', base_dim=1.010000, scale_range=(0.904455, 1.12),
        dim_presets={'Cottage Pine': 0.930, 'Fireside Walnut': 1.120},
        dim_tip='Scale the high-backed box settle proportionally (1.010 m wide in V&A W.60-1925)',
        wood=('Oak', WOODS, {'Cottage Pine': 'Pine', 'Fireside Walnut': 'Walnut'},
              'Choose the timber for the framed chest, turned front posts and fielded back panels'),
        sources=('Victoria and Albert Museum, Settle, 1600-50, W.60-1925',),
    )

    S(
        kind='camelback_settee', label='Camel-Back Settee', subgroup='Sofas & Benches', factory='createCamelbackSettee',
        default_preset='American Georgian (Met 25.115.1)',
        dim_axis='x', dim_label='Width', base_dim=1.559595, scale_range=(0.913043, 1.017212),
        dim_presets={'English Parlour (V&A 676-1890)': 1.480, 'Drawing Room': 1.585},
        dim_tip='Scale the serpentine-back settee proportionally (1.560 m wide in Met 25.115.1)',
        wood=('Mahogany', WOODS, {'English Parlour (V&A 676-1890)': 'Walnut', 'Drawing Room': 'Mahogany'},
              'Choose the timber for the carved cabriole front legs and rear legs'),
        cover=('Indigo', {'English Parlour (V&A 676-1890)': 'Oxblood', 'Drawing Room': 'Olive'},
               'Choose the upholstery covering the serpentine back, rolled arms and cushion'),
        cover_label='Upholstery', cover_choices=COVERS_FABRIC,
        sources=(
            'The Metropolitan Museum of Art, Settee, 1740-60, 25.115.1',
            'Victoria and Albert Museum, Settee, ca. 1740, 676:1 to 3-1890',
        ),
    )

    S(
        kind='ottoman_divan', label='Ottoman Divan', subgroup='Sofas & Benches', factory='createOttomanDivan',
        default_preset='Oxblood Platform',
        dim_axis='x', dim_label='Width', base_dim=2.300000, scale_range=(0.88, 1.027826),
        dim_presets={'Alcove Compact': 2.050, 'Sala Slate': 2.360},
        dim_tip='Scale the low wall divan proportionally (2.300 m wide)',
        wood=('Walnut', WOODS, {'Alcove Compact': 'Mahogany', 'Sala Slate': 'Oak'},
              'Choose the timber for the arched front platform and recessed plinth'),
        cover=('Oxblood', {'Alcove Compact': 'Umber', 'Sala Slate': 'Navy Slate'},
               'Choose the main woven upholstery for the mattress and alternating back cushions'),
        cover_label='Upholstery', cover_choices=COVERS_FABRIC,
        sources=('Ottoman wall divan reconstruction from daybed proportions (V&A W.64-1938)',),
    )

    S(
        kind='iron_garden_bench', label='Cast-Iron Garden Bench', subgroup='Sofas & Benches',
        factory='createIronGardenBench', default_preset='Victorian Fern (V&A M.938-1983)',
        dim_axis='x', dim_label='Width', base_dim=1.916000, scale_range=(0.88, 1.12),
        dim_presets={'Conservatory Bronze': 1.720, 'Park Avenue Long': 2.120},
        dim_tip='Scale the cast-iron fern bench proportionally (1.916 m wide in V&A M.938-1983)',
        wood=('Oak', WOODS, {'Conservatory Bronze': 'Mahogany', 'Park Avenue Long': 'Walnut'},
              'Choose the timber for the five contoured seat slats'),
        metal=('Cast Iron', METALS, {'Conservatory Bronze': 'Dark Bronze', 'Park Avenue Long': 'Cast Iron'},
               'Choose the metal finish for the cast fern arches, legs and scrolled ends'),
        sources=(
            'Victoria and Albert Museum, Bench, ca. 1870, M.938-1983',
            'Victoria and Albert Museum, Cast-iron armchair, ca. 1835, W.10-1986',
        ),
    )

    S(
        kind='church_pew', label='Church Pew', subgroup='Sofas & Benches', factory='createChurchPew',
        default_preset='Gothic Revival Oak (V&A W.27-1983)',
        dim_axis='x', dim_label='Width', base_dim=2.730000, scale_range=(0.88, 1.12),
        dim_presets={'Chapel Pine': 2.450, 'Nave Long Walnut': 3.000},
        dim_tip='Scale the four-seat pew proportionally (2.730 m wide in V&A W.27-1983)',
        wood=('Oak', WOODS, {'Chapel Pine': 'Pine', 'Nave Long Walnut': 'Walnut'},
              'Choose the timber for the carved trefoil ends, plank seat, back and book ledge'),
        sources=('Victoria and Albert Museum, Pew, ca. 1877, W.27-1983',),
    )

    S(
        kind='chesterfield', label='Chesterfield Sofa', subgroup='Sofas & Benches', factory='createChesterfield',
        default_preset='Three-Seater Club',
        dim_axis='x', dim_label='Width', base_dim=1.936000, scale_range=(0.88, 1.12),
        dim_presets={'Two-Seater Oxblood': 1.720, 'Library Velvet': 2.140},
        dim_tip='Scale the deep-buttoned Chesterfield proportionally (1.936 m wide three-seater spec)',
        wood=('Ebony', WOODS, {'Two-Seater Oxblood': 'Mahogany', 'Library Velvet': 'Walnut'},
              'Choose the timber finish for the four turned bun feet'),
        cover=('Leather', {'Two-Seater Oxblood': 'Oxblood', 'Library Velvet': 'Velvet'},
               'Choose the upholstery covering the rolled surround, diamond quilting and three seat cushions'),
        cover_label='Upholstery', cover_choices=COVERS_LEATHER,
        sources=('Chesterfield 3-seater leather sofa product specification (1.94 x 0.93 x 0.70 m)',),
    )

    S(
        kind='foam_wedge', label='Folded-Foam Sofa', subgroup='Sofas & Benches', factory='createFoamWedge',
        default_preset='Three-Seater Medium',
        dim_axis='x', dim_label='Width', base_dim=1.740000, scale_range=(0.88, 1.12),
        dim_presets={'Wide Three-Seater': 1.940, 'Compact Oxblood': 1.540},
        dim_tip='Scale the pleated all-foam sofa proportionally (1.740 m medium spec; 1.940 m near the 1.98 m large model)',
        cover=('Umber', {'Wide Three-Seater': 'Charcoal', 'Compact Oxblood': 'Oxblood'},
               'Choose the pleated upholstery fabric colour'),
        cover_label='Upholstery', cover_choices=COVERS_FABRIC,
        sources=('Togo sofa product specifications (1.74 m medium and 1.98 m wide models)',),
    )

    specs.append(ObjectSpec(
        kind='piano_bench', label='Piano Bench', home=SEATING_HOME, subgroup='Sofas & Benches',
        route='library/music_instrument/createPianoBench', factory='createPianoBench', default_preset='Parlor',
        fields=(
            Field('width', 'Seat Width', 'm', (0.520, 1.150), 0.780, 'Size', 2,
                  {'Concert Solo': 0.560, 'Duet': 1.060},
                  'Set the padded seat width between outside edges, excluding the side adjustment knobs'),
            Field('depth', 'Depth', 'm', (0.300, 0.460), 0.360, 'Size', 2,
                  {'Concert Solo': 0.340, 'Duet': 0.380},
                  'Set the front-to-back depth of the padded seat'),
            Field('seat_height', 'Seat Height', 'm', (0.430, 0.560), 0.480, 'Size', 2,
                  {'Concert Solo': 0.490, 'Duet': 0.480},
                  'Set the height from the floor to the top of the padded cushion'),
            Field('wood', 'Wood', 'choice', ('Walnut', 'Ebony', 'Mahogany', 'Oak', 'Pine'), 'Walnut',
                  'Finish', 2, {'Concert Solo': 'Ebony', 'Duet': 'Mahogany'},
                  'Choose the timber finish for the tapered legs and apron'),
            Field('cushion', 'Cushion', 'choice', ('Leather', 'Velvet', 'Linen', 'Oxblood', 'Olive'), 'Leather',
                  'Finish', 3, {'Concert Solo': 'Leather', 'Duet': 'Velvet'},
                  'Choose the upholstery of the tufted seat pad'),
        ),
        to_js=lambda v: (
            {'width': round(v['width'], 6), 'depth': round(v['depth'], 6), 'seatY': round(v['seat_height'], 6)},
            {'wood': WOOD_TO_JS[v['wood']], 'cushion': COVER_TO_JS[v['cushion']]},
            {},
        ),
        measure={'depth': ('y', 0.360), 'seat_height': ('z', 0.480)},
        sources=('Standard solo (0.56 m), parlor (0.78 m) and duet (1.06 m) piano bench dimensions',),
        post_build=_piano_bench_post_build,
    ))

    specs.append(ObjectSpec(
        kind='park_bench', label='Park Bench', home=SEATING_HOME, subgroup='Sofas & Benches',
        route='library/outdoor/createParkBench', factory='createParkBench', default_preset='Promenade Three-Seat',
        fields=(
            Field('seats', 'Seats', 'count', (2, 3), 3, 'Size', 2,
                  {'Garden Two-Seat': 2, 'Esplanade Long': 3},
                  'Choose two end frames (2 seats) or an added centre cast-iron support (3 seats)'),
            Field('width', 'Width', 'm', (1.100, 2.300), 1.840, 'Size', 2,
                  {'Garden Two-Seat': 1.320, 'Esplanade Long': 2.150},
                  'Set the full timber slat width from end to end'),
            Field('depth', 'Depth', 'm', (0.575, 0.650), 0.591, 'Size', 2,
                  {'Garden Two-Seat': 0.580, 'Esplanade Long': 0.620},
                  'Set the overall front-to-back depth across the scrolled cast-iron frames'),
            Field('seat_height', 'Seat Height', 'm', (0.380, 0.500), 0.440, 'Size', 2,
                  {'Garden Two-Seat': 0.430, 'Esplanade Long': 0.460},
                  'Set the height from the pavement to the contoured seat crown'),
            Field('wood', 'Slats', 'choice', ('Oak', 'Walnut', 'Mahogany', 'Pine'), 'Oak',
                  'Finish', 3, {'Garden Two-Seat': 'Pine', 'Esplanade Long': 'Mahogany'},
                  'Choose the timber finish for the contoured seat and backrest slats'),
            Field('metal', 'Frame', 'choice', ('Cast Iron', 'Dark Bronze', 'Steel'), 'Cast Iron',
                  'Finish', 3, {'Garden Two-Seat': 'Dark Bronze', 'Esplanade Long': 'Cast Iron'},
                  'Choose the metal finish for the scrolled legs, armrests and tie bar'),
        ),
        to_js=lambda v: (
            {
                'seats': int(v['seats']),
                'width': round(v['width'], 6),
                'depth': 0.62 if abs(v['depth'] - 0.591) < 1e-6 else round(v['depth'] + 0.028796, 6),
                'seatY': round(v['seat_height'], 6),
            },
            {'wood': WOOD_TO_JS[v['wood']], 'iron': METAL_TO_JS[v['metal']]},
            {},
        ),
        measure={'width': ('x', 1.840), 'depth': ('y', 0.591204)},
        sources=('Classic 4-foot (1.32 m) and 6-foot (1.84 m) municipal cast-iron and timber park benches',),
    ))

    specs.append(ObjectSpec(
        kind='stone_bench', label='Stone Bench', home=SEATING_HOME, subgroup='Sofas & Benches',
        route='createStoneBench', factory='createStoneBench', default_preset='Classical Marble',
        fields=(
            Field('width', 'Width', 'm', (0.900, 2.400), 1.650, 'Size', 2,
                  {'Cloister Limestone': 1.200, 'Courtyard Sandstone': 2.200},
                  'Set the full width of the moulded stone seat slab'),
            Field('depth', 'Depth', 'm', (0.360, 0.640), 0.480, 'Size', 2,
                  {'Cloister Limestone': 0.420, 'Courtyard Sandstone': 0.560},
                  'Set the front-to-back depth of the stone slab'),
            Field('height', 'Height', 'm', (0.360, 0.540), 0.450, 'Size', 2,
                  {'Cloister Limestone': 0.440, 'Courtyard Sandstone': 0.460},
                  'Set the height from the paving to the top of the seat slab'),
            Field('material', 'Stone', 'choice', STONES, 'Statuary Marble', 'Finish', 2,
                  {'Cloister Limestone': 'Limestone', 'Courtyard Sandstone': 'Sandstone'},
                  'Choose the carved stone material'),
        ),
        to_js=lambda v: ({
            'width': round(v['width'], 6),
            'depth': round(v['depth'], 6),
            'height': round(v['height'], 6),
            'material': STONE_TO_JS[v['material']],
        }, {}, {}),
        measure={'width': ('x', 1.650), 'depth': ('y', 0.480), 'height': ('z', 0.450)},
        sources=('Classical portico and cloister carved stone bench proportions (0.90-2.40 m)',),
    ))

    # ── Daybeds, Chaises & Beds (9) ──────────────────────────────────────────

    S(
        kind='roman_couch', label='Roman Couch (Lectus)', subgroup='Daybeds, Chaises & Beds',
        factory='createRomanCouch', default_preset='Imperial Dining (Met 17.190.2076)',
        dim_axis='x', dim_label='Width', base_dim=2.130401, scale_range=(0.88, 1.006970),
        dim_presets={'Compact Triclinium': 1.900, 'Atrium Ebony': 2.140},
        dim_tip='Scale the Roman dining couch proportionally (2.130 m long in Met 17.190.2076)',
        wood=('Walnut', WOODS, {'Compact Triclinium': 'Mahogany', 'Atrium Ebony': 'Ebony'},
              'Choose the timber for the stacked turned legs, rails and curved fulcrum'),
        cover=('Umber', {'Compact Triclinium': 'Oxblood', 'Atrium Ebony': 'Ochre'},
               'Choose the woven wool finish for the mattress and bolster'),
        cover_label='Mattress', cover_choices=COVERS_FABRIC,
        sources=('The Metropolitan Museum of Art, Couch and footstool with bone carvings, 1st-2nd c. CE, 17.190.2076',),
    )

    S(
        kind='luohan_bed', label='Luohan Bed', subgroup='Daybeds, Chaises & Beds', factory='createLuohanBed',
        default_preset='Ming Huanghuali (Liang Yi LYMF-037)',
        dim_axis='x', dim_label='Width', base_dim=1.972072, scale_range=(0.938875, 1.094444),
        dim_presets={'Grand Pavilion (17th c.)': 2.150, 'Scholar Compact': 1.860},
        dim_tip='Scale the three-railed Ming daybed proportionally (1.972 m in LYMF-037; 2.150 m near 2.17 m 17th-c. example)',
        wood=('Mahogany', WOODS, {'Grand Pavilion (17th c.)': 'Walnut', 'Scholar Compact': 'Oak'},
              'Choose the timber for the hoof legs, cusped apron and three-sided railings'),
        cover=('Parchment', {'Grand Pavilion (17th c.)': 'Linen', 'Scholar Compact': 'Umber'},
               'Choose the woven rattan mat finish'),
        cover_label='Mat', cover_choices=COVERS_FABRIC,
        sources=(
            'Liang Yi Museum, Luohan bed, LYMF-037 (1.97 m wide)',
            'Large 17th-century huanghuali luohanchuang (2.17 m wide, cited in SEATING_SOURCES)',
        ),
    )

    S(
        kind='caned_daybed', label='Caned Daybed', subgroup='Daybeds, Chaises & Beds', factory='createCanedDaybed',
        default_preset='Baroque Ebony (V&A W.64-1938)',
        dim_axis='x', dim_label='Width', base_dim=1.963236, scale_range=(0.88, 1.12),
        dim_presets={'Country Walnut': 1.800, 'Long Gallery Oak': 2.120},
        dim_tip='Scale the eight-legged caned daybed proportionally (1.963 m long in V&A W.64-1938)',
        wood=('Ebony', WOODS, {'Country Walnut': 'Walnut', 'Long Gallery Oak': 'Oak'},
              'Choose the timber for the eight turned legs, stretchers and raked crest'),
        cover=('Linen', {'Country Walnut': 'Parchment', 'Long Gallery Oak': 'Ochre'},
               'Choose the caned deck and headrest panel tone'),
        cover_label='Caning', cover_choices=COVERS_FABRIC,
        sources=('Victoria and Albert Museum, Daybed, 1730-40, W.64-1938',),
    )

    S(
        kind='chaise_longue', label='Chaise Longue', subgroup='Daybeds, Chaises & Beds', factory='createChaiseLongue',
        default_preset='Louis XV Slate (V&A W.9-1942)',
        dim_axis='x', dim_label='Width', base_dim=1.766000, scale_range=(0.88, 1.12),
        dim_presets={'Salon Velvet': 1.880, 'Boudoir Compact': 1.600},
        dim_tip='Scale the winged chaise longue proportionally (1.766 m long in V&A W.9-1942)',
        wood=('Oak', WOODS, {'Salon Velvet': 'Mahogany', 'Boudoir Compact': 'Walnut'},
              'Choose the carved show-wood finish for the crest, rail and cabriole legs'),
        cover=('Slate', {'Salon Velvet': 'Oxblood', 'Boudoir Compact': 'Parchment'},
               'Choose the upholstery covering the winged surround, cushion and bolster'),
        cover_label='Upholstery', cover_choices=COVERS_FABRIC,
        sources=('Victoria and Albert Museum, Chaise longue, 18th century, W.9-1942',),
    )

    S(
        kind='grecian_couch', label='Grecian Couch', subgroup='Daybeds, Chaises & Beds', factory='createGrecianCouch',
        default_preset='Regency Mahogany (Met 66.221.1)',
        dim_axis='x', dim_label='Width', base_dim=1.852006, scale_range=(0.979100, 1.12),
        dim_presets={'Empire Velvet': 1.980, 'Ebony Parlour': 1.820},
        dim_tip='Scale the scrolled Grecian couch proportionally (1.852 m long in Met 66.221.1)',
        wood=('Mahogany', WOODS, {'Empire Velvet': 'Walnut', 'Ebony Parlour': 'Ebony'},
              'Choose the timber for the continuous scrolled frame and sabre legs'),
        cover=('Ochre', {'Empire Velvet': 'Oxblood', 'Ebony Parlour': 'Slate'},
               'Choose the upholstery for the fitted pad, low back and bolster'),
        cover_label='Upholstery', cover_choices=COVERS_FABRIC,
        sources=('The Metropolitan Museum of Art, Couch, ca. 1837, 66.221.1',),
    )

    S(
        kind='charpai', label='Charpai', subgroup='Daybeds, Chaises & Beds', factory='createCharpai',
        default_preset='Lacquered Red (V&A 01342(IS))',
        dim_axis='x', dim_label='Width', base_dim=1.800000, scale_range=(0.902222, 1.067083),
        dim_presets={'Courtyard Walnut': 1.660, 'Broad Veranda': 1.900},
        dim_tip='Scale the square laced string bed proportionally (1.800 m square in V&A 01342(IS) estimate)',
        wood=('Vermilion Lacquer', WOODS_LACQUER, {'Courtyard Walnut': 'Walnut', 'Broad Veranda': 'Mahogany'},
              'Choose the finish for the four turned legs'),
        cover=('Parchment', {'Courtyard Walnut': 'Linen', 'Broad Veranda': 'Umber'},
               'Choose the woven cotton webbing and tension cord colour'),
        cover_label='Webbing', cover_choices=COVERS_FABRIC,
        sources=(
            'Victoria and Albert Museum, Charpai, mid-19th century, 01342(IS)',
            'Victoria and Albert Museum, Charpai leg, ca. 1880, IS.763C-1883',
        ),
    )

    S(
        kind='tube_chaise', label='Tubular-Steel Chaise', subgroup='Daybeds, Chaises & Beds', factory='createTubeChaise',
        default_preset='LC4 Neutral (MoMA 223.1950)',
        dim_axis='x', dim_label='Width', base_dim=1.584000, scale_range=(0.88, 1.12),
        dim_presets={'Upright Reading': 1.584, 'Full Recline': 1.640},
        dim_tip='Scale the reclining chaise proportionally at neutral angle (1.584 m long in MoMA 223.1950)',
        metal=('Chrome', METALS, {'Upright Reading': 'Chrome', 'Full Recline': 'Stainless'},
               'Choose the finish for the curved tubular-steel cradle'),
        cover=('Leather', {'Upright Reading': 'Parchment', 'Full Recline': 'Espresso'},
               'Choose the contoured mattress cover finish'),
        cover_label='Mattress', cover_choices=COVERS_LEATHER,
        pose=('recline', 'Recline', 'rad', (-0.2, 0.24), 0.0, 2,
              {'Upright Reading': -0.16, 'Full Recline': 0.20},
              'Slide the cradle along its arc: negative sits upright, positive raises the feet', 'setRecline'),
        sources=('The Museum of Modern Art, Chaise longue (LC/4), 1928, 223.1950',),
    )

    S(
        kind='steel_daybed', label='Steel-Legged Daybed', subgroup='Daybeds, Chaises & Beds',
        factory='createSteelDaybed', default_preset='Barcelona Couch (MoMA 416.1976)',
        dim_axis='x', dim_label='Width', base_dim=1.986000, scale_range=(0.88, 1.12),
        dim_presets={'Gallery Ivory': 1.986, 'Compact Study': 1.800},
        dim_tip='Scale the tufted daybed proportionally (1.986 m long in Knoll/MoMA spec)',
        wood=('Mahogany', WOODS, {'Gallery Ivory': 'Walnut', 'Compact Study': 'Ebony'},
              'Choose the timber finish for the perimeter frame under the quilted mattress'),
        cover=('Leather', {'Gallery Ivory': 'Ivory', 'Compact Study': 'Charcoal'},
               'Choose the leather finish for the quilted mattress and loose bolster'),
        cover_label='Mattress', cover_choices=COVERS_LEATHER,
        sources=(
            'The Museum of Modern Art, Barcelona couch, designed 1930, 416.1976',
            'Barcelona couch product specification (1.98 x 0.99 m)',
        ),
    )

    specs.append(ObjectSpec(
        kind='feather_bed', label='Feather Bed', home=SEATING_HOME, subgroup='Daybeds, Chaises & Beds',
        route='createFeatherBed', factory='createFeatherBed', default_preset='Study Daybed',
        fields=(
            Field('width', 'Width', 'm', (1.150, 2.100), 1.480, 'Size', 2,
                  {'Narrow Cot': 1.200, 'Grand Box Bed': 1.950},
                  'Set the outside width of the timber bedstead and headboard'),
            Field('depth', 'Depth', 'm', (0.800, 1.380), 0.873, 'Size', 2,
                  {'Narrow Cot': 0.810, 'Grand Box Bed': 1.200},
                  'Set the front-to-back depth across the bedstead frame'),
            Field('height', 'Mattress Height', 'm', (0.460, 0.680), 0.540, 'Size', 2,
                  {'Narrow Cot': 0.480, 'Grand Box Bed': 0.640},
                  'Set the height from the floor to the mattress edge before its 18 mm crown'),
            Field('mattress', 'Mattress', 'm', (0.120, 0.220), 0.160, 'Construction', 3,
                  {'Narrow Cot': 0.130, 'Grand Box Bed': 0.220},
                  'Set the loft thickness of the goose-down feather mattress'),
            Field('with_pillow', 'Pillow', 'bool', (False, True), True, 'Construction', 2,
                  {'Narrow Cot': False, 'Grand Box Bed': True},
                  'Include a loose down pillow at the head of the mattress'),
            Field('wood', 'Frame Wood', 'choice', ('Walnut', 'Oak', 'Mahogany', 'Ebony', 'Pine'), 'Walnut',
                  'Finish', 2, {'Narrow Cot': 'Pine', 'Grand Box Bed': 'Mahogany'},
                  'Choose the timber finish for the legs, rails, deck and low headboard'),
            Field('swatch', 'Ticking', 'choice', ('Parchment', 'Ivory', 'Linen', 'Slate', 'Olive', 'Umber'), 'Parchment',
                  'Finish', 3, {'Narrow Cot': 'Linen', 'Grand Box Bed': 'Ivory'},
                  'Choose the woven ticking colour of the feather mattress and pillow'),
            Field('piping', 'Piping', 'choice', COVERS_PIPING, 'Ochre', 'Finish', 3,
                  {'Narrow Cot': 'Slate', 'Grand Box Bed': 'Oxblood'},
                  'Choose the contrast piping cord colour along the mattress rim'),
        ),
        to_js=lambda v: ({
            'width': round(v['width'], 6),
            'depth': 0.88 if abs(v['depth'] - 0.873) < 1e-6 else round(v['depth'] + 0.007, 6),
            'height': round(v['height'], 6),
            'mattressHeight': round(v['mattress'], 6),
            'wood': WOOD_TO_JS[v['wood']],
            'swatch': COVER_TO_JS[v['swatch']],
            'pipingSwatch': COVER_TO_JS[v['piping']],
            'withPillow': bool(v['with_pillow']),
        }, {}, {}),
        measure={'width': ('x', 1.480), 'depth': ('y', 0.873)},
        sources=('Traditional European single/daybed and deep feather-mattress proportions',),
    ))

    # C10/C11: Visual preset names across all 52 seating & bed objects (museum IDs strictly on exact JS defaults)
    # plus Blender-extra Overall Size, Main Colour & Second Colour controls (all 52 already carry real finish choices).
    c11_names = {
        'lion_leg_chair': ('New Kingdom (Met 36.3.152)', {'Palace Ebony': 'Ebony & Parchment Cord', 'Tall Reception': 'Tall Oak & Ochre Cord'}),
        'klismos': ('Classical Revival (Met 2001.207)', {'Compact Dining': 'Compact Oak & Linen', 'Salon Ebony': 'Tall Ebony & Leather'}),
        'horseshoe_folding_chair': ('Ming Jiaoyi (Met 69.217)', {'Study Rosewood': 'Tall Ebony & Leather', 'Folded for Travel': 'Walnut & Parchment, Folded'}),
        'savonarola': ('Florentine Walnut (Met 1975.1.2076)', {'Low Study': 'Compact Mahogany X-Frame', 'Hall Oak': 'Tall Oak X-Frame'}),
        'glastonbury': ('Tudor Oak (V&A W.232-1923)', {'Chancel Dark': 'Tall Walnut Panelled', 'Low Cloister': 'Compact Pine Panelled'}),
        'windsor': ('English Comb-Back (V&A W.11-1969)', {'American Tall (Met 2015.501)': 'Tall Oak Comb-Back', 'Parlour Low': 'Low Mahogany Comb-Back'}),
        'chippendale': ('Rococo Mahogany (Met 64.101.983)', {'Walnut Dining': 'Compact Walnut & Leather', 'Drawing Room Gold': 'Tall Ebony & Ochre Seat'}),
        'shaker_chair': ('Low-Back Oak (Met 66.10.5)', {'Maple & Linen': 'Pale Pine & Linen'}),
        'ladder_rocker': ('Mahogany & Umber Rocker', {'Leaning Back': 'Walnut & Olive, Tilted Back', 'Compact Porch Oak': 'Compact Oak & Linen'}),
        'bentwood_chair': ('Thonet 214 Walnut', {'1881 High-Back (MoMA 461.2008)': 'Tall Mahogany & Parchment', 'Bistro Ebony': 'Compact Ebony & Oxblood'}),
        'tub_chair': ('Ebony & Leather (V&A W.7-1994)', {'Velvet Study': 'Tall Mahogany & Oxblood', 'Compact Reading': 'Compact Oak & Wool Twill'}),
        'strap_tube_chair': ('Chrome & Leather (V&A W.2-2005)', {'Bauhaus Canvas': 'Stainless & Natural Linen', 'Warm Bronze & Tan': 'Dark Bronze & Ochre Straps'}),
        'pavilion_chair': ('Chrome & Leather (MoMA 552.1953)', {'1929 Pavilion Ivory': 'Chrome & Ivory Cushions', 'Espresso Lounge': 'Tall Stainless & Espresso'}),
        'shell_lounge': ('Walnut & Leather (MoMA 336.1960)', {'Tall Edition': 'Tall Mahogany & Parchment', 'Turned Ebony': 'Ebony & Espresso, Turned'}),
        's_cantilever': ('Ember Shell (MoMA 339.1969)', {'Classic Ivory': 'Tall Ivory Shell', 'Matte Charcoal': 'Compact Charcoal Shell'}),
        'zaisu': ('Bent Walnut Floor Chair', {'Natural Pine': 'Compact Natural Pine', 'Tall Lacquered': 'Tall Ebony Floor Chair'}),
        'task_chair': ('Charcoal Mesh, Medium', {'Size A Compact': 'Compact Slate Mesh, Low', 'Size C Wide': 'Wide Espresso Mesh, Turned'}),
        'knotted_chair': ('Natural Cord (V&A W.49-2005)', {'Carbon Charcoal': 'Charcoal Knotted Cord', 'Tall Umber': 'Tall Umber Knotted Cord'}),
        'study_chair': ('Walnut & Leather Chair', {'Low Desk': 'Low Oak & Wool Twill', 'Tall Desk': 'Tall Mahogany & Oxblood'}),
        'armchair': ('Leather & Walnut Armchair', {'Deep Lounge': 'Low Wide Velvet & Ebony', 'Upright Reading': 'Tall Oxblood & Mahogany'}),
        'hover_chair': ('Dark Bronze & Wool Hover', {'Low Lounge': 'Low Wide Chrome & Leather', 'High Perch': 'Tall Cast Iron & Velvet'}),
        'egyptian_folding_stool': ('Ebony & Leather (Met 12.182.49)', {'Tall Walnut': 'Tall Walnut & Parchment', 'Folded Flat': 'Mahogany & Leather, Folded'}),
        'iron_curule': ('Forged Iron (V&A 696-1904)', {'Bronze Magistrate': 'Tall Dark Bronze & Oxblood', 'Folded': 'Steel & Leather, Folded'}),
        'milking_stool': ('Natural Pine Three-Legged', {'Low Hearth Oak': 'Low Oak Three-Legged', 'Workshop Walnut': 'Tall Walnut Three-Legged'}),
        'asesedwa': ('Carved Oak (Met 1979.206.263)', {'Dark Carved': 'Tall Carved Ebony', 'Compact Ceremonial': 'Compact Carved Mahogany'}),
        'shell_ottoman': ('Walnut & Leather (MoMA 336.1960)', {'Parchment & Palisander': 'Mahogany & Parchment', 'Compact Footstool': 'Compact Ebony & Espresso'}),
        'loop_bar_stool': ('Walnut & Chrome (V&A W.37-2008)', {'Kitchen Counter': 'Low Oak & Stainless', 'High Bar Ebony': 'Tall Ebony & Chrome, Turned'}),
        'lecture_stool': ('Walnut & Brass Stool', {'Low Workshop': 'Low Oak & Cast Iron', 'Drafting': 'Tall Ebony & Chrome'}),
        'drum_throne': ('Leather & Chrome Throne', {'Low Pocket': 'Low Wool Twill & Cast Iron', 'High Studio': 'Tall Wide Velvet & Brass'}),
        'pouf': ('Olive & Ochre Piping Pouf', {'Low Footstool': 'Compact Oxblood & Parchment', 'Wide Floor Seat': 'Wide Slate & Ivory Piping'}),
        'bean_bag': ('Umber Woven Bean Bag', {'Compact Study': 'Compact Slate Bean Bag', 'Oversized Floor': 'Large Charcoal Bean Bag'}),
        'cassapanca': ('Walnut Four-Seat (Met 12.135.8)', {'Compact Hall': 'Compact Oak Chest-Bench', 'Grand Gallery': 'Wide Mahogany Chest-Bench'}),
        'backed_bench': ('Walnut Trestle (Met 38.168.1)', {'Entryway Oak': 'Compact Oak Trestle', 'Refectory Long': 'Long Mahogany Trestle'}),
        'panelled_settle': ('Panelled Oak (V&A W.60-1925)', {'Cottage Pine': 'Compact Pine Settle', 'Fireside Walnut': 'Wide Walnut Settle'}),
        'camelback_settee': ('Mahogany & Indigo (Met 25.115.1)', {'English Parlour (V&A 676-1890)': 'Compact Walnut & Oxblood', 'Drawing Room': 'Wide Mahogany & Olive'}),
        'ottoman_divan': ('Walnut & Oxblood Divan', {'Alcove Compact': 'Compact Mahogany & Umber', 'Sala Slate': 'Wide Oak & Navy Slate'}),
        'iron_garden_bench': ('Iron & Oak (V&A M.938-1983)', {'Conservatory Bronze': 'Compact Bronze & Mahogany', 'Park Avenue Long': 'Long Cast Iron & Walnut'}),
        'church_pew': ('Gothic Oak (V&A W.27-1983)', {'Chapel Pine': 'Compact Pine Pew', 'Nave Long Walnut': 'Long Walnut Pew'}),
        'chesterfield': ('Leather & Ebony Three-Seater', {'Two-Seater Oxblood': 'Compact Oxblood & Mahogany', 'Library Velvet': 'Wide Velvet & Walnut'}),
        'foam_wedge': ('Umber Pleated Sofa', {'Wide Three-Seater': 'Wide Charcoal Pleated Sofa', 'Compact Oxblood': 'Compact Oxblood Pleated'}),
        'piano_bench': ('Walnut & Leather Bench', {'Concert Solo': 'Compact Ebony & Leather', 'Duet': 'Wide Mahogany & Velvet'}),
        'park_bench': ('Oak & Cast Iron Three-Seat', {'Garden Two-Seat': 'Short Pine & Bronze Two-Seat', 'Esplanade Long': 'Long Mahogany & Cast Iron'}),
        'stone_bench': ('Statuary Marble Bench', {'Cloister Limestone': 'Compact Limestone Bench', 'Courtyard Sandstone': 'Long Sandstone Bench'}),
        'roman_couch': ('Walnut & Umber (Met 17.190.2076)', {'Compact Triclinium': 'Compact Mahogany & Oxblood', 'Atrium Ebony': 'Long Ebony & Ochre Couch'}),
        'luohan_bed': ('Mahogany & Mat (Liang Yi LYMF-037)', {'Grand Pavilion (17th c.)': 'Wide Walnut & Linen Bed', 'Scholar Compact': 'Compact Oak & Umber Bed'}),
        'caned_daybed': ('Ebony & Cane (V&A W.64-1938)', {'Country Walnut': 'Compact Walnut & Parchment', 'Long Gallery Oak': 'Long Oak & Ochre Cane'}),
        'chaise_longue': ('Oak & Slate (V&A W.9-1942)', {'Salon Velvet': 'Long Mahogany & Oxblood', 'Boudoir Compact': 'Compact Walnut & Parchment'}),
        'grecian_couch': ('Mahogany & Ochre (Met 66.221.1)', {'Empire Velvet': 'Long Walnut & Oxblood', 'Ebony Parlour': 'Compact Ebony & Slate'}),
        'charpai': ('Red Lacquer (V&A 01342(IS))', {'Courtyard Walnut': 'Compact Walnut & Linen', 'Broad Veranda': 'Wide Mahogany & Umber'}),
        'tube_chaise': ('Chrome & Leather (MoMA 223.1950)', {'Upright Reading': 'Chrome & Parchment, Upright', 'Full Recline': 'Stainless & Espresso, Reclined'}),
        'steel_daybed': ('Mahogany & Leather (MoMA 416.1976)', {'Gallery Ivory': 'Walnut & Ivory Leather', 'Compact Study': 'Compact Ebony & Charcoal'}),
        'feather_bed': ('Walnut & Parchment Daybed', {'Narrow Cot': 'Narrow Pine & Linen, Bare', 'Grand Box Bed': 'Wide Mahogany & Ivory Bed'}),
    }
    return tuple(
        enrich_spec(
            s, Field,
            palette=FINISH_WOOD,
            default_preset=c11_names[s.kind][0],
            rename_existing=c11_names[s.kind][1],
            presets_map={},
            add_finish=False,
        )
        for s in specs
    )
