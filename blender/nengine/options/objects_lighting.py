# SPDX-License-Identifier: GPL-3.0-or-later
"""Option tables, measured limits and sourced presets for all 34 lighting fixtures and fireplaces."""
from .finishes import (
    COL_AMBER, COL_CELADON, COL_CHARCOAL, COL_COBALT, COL_CREAM, COL_CRIMSON, COL_EMERALD,
    COL_FOREST, COL_GOLD, COL_IVORY, COL_MAHOGANY, COL_NAVY, COL_OCHRE,
    COL_OXBLOOD, COL_PEWTER, COL_PLUM, COL_ROSE, COL_SAGE, COL_SAND, COL_SLATE,
    COL_TEAL, COL_TERRACOTTA, COL_VERDIGRIS, COL_WALNUT,
    FINISH_ARCH, FINISH_LAMP, FINISH_STONE, M, enrich_spec,
)
from .objects import ObjectSpec

LAMPS_HOME = 'Lighting/Lamps and candles'
FIREPLACE_HOME = 'Lighting/Fireplaces'

STONE_CHOICES = ('Dark Slate', 'Weathered Granite', 'Warm Limestone', 'Charcoal Ashlar')
STONE_TO_HEX = {
    'Dark Slate': '#333136',
    'Weathered Granite': '#525055',
    'Warm Limestone': '#7A7264',
    'Charcoal Ashlar': '#222126',
}

WAX_CHOICES = ('Honey Beeswax', 'Ivory Tallow', 'Bleached White', 'Deep Crimson')
WAX_TO_HEX = {
    'Honey Beeswax': '#E4D4AF',
    'Ivory Tallow': '#EAE3CF',
    'Bleached White': '#F2EFE6',
    'Deep Crimson': '#8C2D2B',
}

BRASS_CHOICES = ('Tarnished Brass', 'Burnished Gold', 'Antique Bronze', 'Pewter')
BRASS_TO_HEX = {
    'Tarnished Brass': '#FFFFFF',
    'Burnished Gold': '#E6C378',
    'Antique Bronze': '#8B6B46',
    'Pewter': '#9A9EA2',
}


def _gothic_fireplace_seat_logs(K, root, values):
    """Bridge wide andiron bars with two forged-iron hearth grate crossbars so logs never float."""
    bars = []
    iron_mat = None
    hearth_top = None
    logs_z = []

    def visit(o):
        nonlocal iron_mat, hearth_top
        nm = o.name or ''
        if nm.endswith('.andironBarL') or nm.endswith('.andironBarR'):
            bars.append(o)
            iron_mat = o.material
        elif nm.endswith('.log0') or nm.endswith('.log1'):
            logs_z.append(float(o.position.z))

    root.traverse(visit)
    if len(bars) == 2 and iron_mat is not None:
        g = bars[0].parent
        x0 = min(float(bars[0].position.x), float(bars[1].position.x))
        x1 = max(float(bars[0].position.x), float(bars[1].position.x))
        span = (x1 - x0) + 0.022
        y = float(bars[0].position.y)
        zs = sorted(logs_z) if len(logs_z) >= 2 else [float(bars[0].position.z) - 0.04, float(bars[0].position.z) + 0.04]
        for idx, z in enumerate(zs[:2]):
            K.box(g, iron_mat, 0.5 * (x0 + x1), y, z, span, 0.020, 0.020).name = f'{g.name}.grateBar{idx}'


def _gas_lamp_post_build(K, root, values):
    """Connect gas mantle to burner tray with a brass gas jet stem and apply optional glow dimming."""
    head = None
    mantle = None

    def visit(o):
        nonlocal head, mantle
        nm = o.name or ''
        if nm.endswith('.head'):
            head = o
        elif nm.endswith('.mantle'):
            mantle = o

    root.traverse(visit)
    if head is not None:
        K.cylOn(head, K.m.brass, 0.0, 0.026, 0.0, 0.008, 0.038, 12).name = f'{head.name}.burnerStem'
    if mantle is not None and values.get('glow', 100.0) != 100.0:
        mat = mantle.material.clone()
        mat.emissiveIntensity = float(getattr(mat, 'emissiveIntensity', 1.0)) * (float(values['glow']) / 100.0)
        mantle.material = mat


def _hanging_spec(
    Field,
    *,
    kind,
    label,
    default_preset,
    drop_default,
    drop_limits,
    drop_offset,
    drop_presets,
    sources,
    travel=False,
    max_lower=0.0,
    burn_secs=0,
    rigid=False,
    allow_joinery=(),
):
    swing_lim = (-0.15, 0.15) if rigid else (-0.28, 0.28)
    p1_name, p2_name = list(drop_presets.keys())
    fields = [
        Field('drop', 'Drop', 'm', drop_limits, drop_default, 'Size', 2, drop_presets,
              'Set the overall drop from the ceiling hook to the lowest point of the fixture'),
        Field('lit', 'Brightness', '%', (0.0, 100.0), 100.0, 'Light', 2,
              {p1_name: 100.0, p2_name: 45.0},
              'Dim or extinguish the lamps, flames or luminous diffuser'),
        Field('swing', 'Swing Angle', 'rad', swing_lim, 0.0, 'Pose', 3,
              {},
              'Tilt the suspended fixture about its ceiling pivot'),
    ]
    if travel and max_lower > 0.0:
        fields.append(Field(
            'lowered', 'Lowered', 'm', (0.0, max_lower), 0.0, 'Pose', 2,
            {p2_name: round(max_lower * 0.5, 2)},
            'Pay out chain to lower the chandelier for lighting or trimming',
        ))
    if burn_secs > 0:
        fields.append(Field(
            'burn', 'Candle Burn', '%', (0.0, 80.0), 0.0, 'Light', 3,
            {p2_name: 40.0},
            'Shorten the candles proportionally along their burnable length',
        ))

    def to_js(v):
        opts = {
            'variant': kind,
            'drop': round(v['drop'] + drop_offset, 4),
        }
        if travel and max_lower > 0.0:
            opts['lowering'] = max_lower
        return opts

    def api_calls(v):
        calls = [
            ('setLevel', round(v['lit'] / 100.0, 4)),
            ('setSwing', (round(v['swing'], 6), 0.0)),
        ]
        if travel and max_lower > 0.0:
            calls.append(('setLowered', round(v['lowered'] / max_lower, 6)))
        if burn_secs > 0:
            calls.append(('setBurn', round((v['burn'] / 100.0) * burn_secs, 2)))
        return calls

    return ObjectSpec(
        kind=kind,
        label=label,
        home=LAMPS_HOME,
        subgroup='Chandeliers & Pendants',
        route=f'hanging_light/createHangingLight/{kind}',
        factory='createHangingLight',
        default_preset=default_preset,
        fields=tuple(fields),
        to_js=to_js,
        api_calls=api_calls,
        measure={'drop': ('z', 1.0)},
        sources=sources,
        origin='ceiling',
        allow_joinery=tuple(allow_joinery) + ((('canopy', 'line'),) if (travel and max_lower > 0.0) else ()),
        group_tag='lighting',
    )


def _holder_spec(
    Field,
    *,
    kind,
    label,
    default_preset,
    burn_secs,
    sources,
    origin='floor',
    spacing=None,
):
    fields = []
    if spacing is not None:
        s_def, s_lim, s_pre = spacing
        fields.append(Field(
            'spacing', 'Pair Spacing', 'm', s_lim, s_def, 'Size', 2, s_pre,
            'Set the centre-to-centre distance between the matched candlesticks',
        ))
    p1_name = 'Dimmed Taper'
    p2_name = 'Half-Burned'
    if spacing is not None:
        p1_name, p2_name = list(spacing[2].keys())
    fields.extend([
        Field('lit', 'Brightness', '%', (0.0, 100.0), 100.0, 'Light', 2,
              {p1_name: 45.0, p2_name: 85.0},
              'Dim or snuff the candle flames'),
        Field('burn', 'Candle Burn', '%', (0.0, 80.0), 0.0, 'Light', 2,
              {p1_name: 20.0, p2_name: 55.0},
              'Burn the beeswax tapers down toward their sockets'),
    ])

    def to_js(v):
        opts = {'variant': kind}
        if spacing is not None:
            opts['spacing'] = v['spacing']
        return opts

    def api_calls(v):
        return [
            ('setLevel', round(v['lit'] / 100.0, 4)),
            ('setBurn', round((v['burn'] / 100.0) * burn_secs, 2)),
        ]

    return ObjectSpec(
        kind=kind,
        label=label,
        home=LAMPS_HOME,
        subgroup='Candle Holders',
        route=f'candle_holder/createCandleHolder/{kind}',
        factory='createCandleHolder',
        default_preset=default_preset,
        fields=tuple(fields),
        to_js=to_js,
        api_calls=api_calls,
        measure={},
        sources=sources,
        origin=origin,
        group_tag='lighting',
    )


def build_lighting_specs(Field):
    """Return all 34 ObjectSpec rows for Chandeliers, Lamps, Candle Holders and Fireplaces."""
    specs = []

    # ── 16 Hanging Lights & Chandeliers (hanging_lights.js) ──────────────────

    specs.append(_hanging_spec(
        Field,
        kind='polycandelon',
        label='Byzantine Polycandelon',
        default_preset='Byzantine Bronze (Met 2002.483.7)',
        drop_default=1.563,
        drop_limits=(0.38, 2.60),
        drop_offset=0.037,
        drop_presets={'Low Vault': 0.85, 'Nave Drop': 2.15},
        travel=True,
        max_lower=0.90,
        sources=('The Metropolitan Museum of Art, 2002.483.7, polycandelon with crosses, 500–700',),
    ))

    specs.append(_hanging_spec(
        Field,
        kind='iron_ring',
        label='Wrought-Iron Candle Ring',
        default_preset='Gothic Iron (V&A 5990-1857)',
        drop_default=2.20,
        drop_limits=(1.05, 3.40),
        drop_offset=0.0,
        drop_presets={'Hall Beam': 1.45, 'High Choir': 2.95},
        travel=True,
        max_lower=1.00,
        burn_secs=38290,
        sources=('Victoria and Albert Museum, 5990-1857, wrought-iron chandelier, 1450–1500',),
    ))

    specs.append(_hanging_spec(
        Field,
        kind='cross_beam',
        label='Timber Cross Chandelier',
        default_preset='Medieval Hall Cross',
        drop_default=1.885,
        drop_limits=(0.68, 3.20),
        drop_offset=0.015,
        drop_presets={'Low Refectory': 1.15, 'Great Hall': 2.65},
        travel=True,
        max_lower=1.00,
        burn_secs=39172,
        sources=('Medieval northern European timber cross candle chandelier reconstruction',),
    ))

    specs.append(_hanging_spec(
        Field,
        kind='latten_branch',
        label='Latten Branch Chandelier',
        default_preset='Flemish Latten (V&A 2398-1855)',
        drop_default=2.095,
        drop_limits=(1.05, 3.40),
        drop_offset=0.0048,
        drop_presets={'Parlour Drop': 1.45, 'Chapel Drop': 2.85},
        travel=True,
        max_lower=1.00,
        burn_secs=30654,
        sources=('Victoria and Albert Museum, 2398-1855, latten chandelier, 1480–1520',),
    ))

    specs.append(_hanging_spec(
        Field,
        kind='brass_ball',
        label='Dutch Brass Chandelier',
        default_preset='English 1732 (V&A 133-1897)',
        drop_default=3.00,
        drop_limits=(1.35, 4.50),
        drop_offset=0.0,
        drop_presets={'Drawing Room': 1.95, 'Church Nave': 3.90},
        travel=True,
        max_lower=1.20,
        burn_secs=44298,
        sources=('Victoria and Albert Museum, 133:1 to 27-1897, brass chandelier, 1732',),
    ))

    specs.append(_hanging_spec(
        Field,
        kind='cut_crystal',
        label='Cut-Crystal Chandelier',
        default_preset='Georgian 1760 (V&A C.5-1931)',
        drop_default=2.813,
        drop_limits=(1.62, 4.20),
        drop_offset=0.087,
        drop_presets={'Salon Ceiling': 2.10, 'Ballroom Vault': 3.60},
        travel=True,
        max_lower=1.20,
        burn_secs=38290,
        sources=('Victoria and Albert Museum, C.5:1-1931, cut-glass chandelier, 1760–65',),
    ))

    specs.append(_hanging_spec(
        Field,
        kind='mosque_lamp',
        label='Enamelled Mosque Lamp',
        default_preset='Mamluk 14th c. (Met 91.1.1539)',
        drop_default=1.90,
        drop_limits=(0.84, 3.20),
        drop_offset=0.0,
        drop_presets={'Alcove Chain': 1.25, 'Dome Suspension': 2.65},
        travel=True,
        max_lower=0.90,
        sources=('The Metropolitan Museum of Art, 91.1.1539, enamelled glass mosque lamp, 14th century',),
    ))

    specs.append(_hanging_spec(
        Field,
        kind='gasolier',
        label='Five-Arm Gasolier',
        default_preset='Victorian 1845 (MotH 7/1996-1)',
        drop_default=1.45,
        drop_limits=(0.94, 2.60),
        drop_offset=0.0,
        drop_presets={'Low Study': 1.10, 'High Parlour': 2.05},
        rigid=True,
        sources=('Museum of the Home, London, 7/1996-1, five-arm gasolier, ca. 1845',),
    ))

    specs.append(_hanging_spec(
        Field,
        kind='leaded_bowl',
        label='Leaded Glass Dome',
        default_preset='Art Nouveau 1905 (Met 1974.214.1)',
        drop_default=1.15,
        drop_limits=(0.56, 2.40),
        drop_offset=0.0,
        drop_presets={'Over Table': 0.85, 'High Dining': 1.75},
        sources=('The Metropolitan Museum of Art, 1974.214.1a-ii, leaded glass chandelier, ca. 1900–1910',),
    ))

    specs.append(_hanging_spec(
        Field,
        kind='deco_tiers',
        label='Art Deco Tiered Pendant',
        default_preset='Frosted Chrome 1930s',
        drop_default=0.95,
        drop_limits=(0.47, 2.20),
        drop_offset=0.0,
        drop_presets={'Close Flush': 0.58, 'Lobby Drop': 1.55},
        rigid=True,
        sources=('Victoria and Albert Museum, CIRC.487-1970, press-moulded glass light fitting, 1930–1940',),
    ))

    specs.append(_hanging_spec(
        Field,
        kind='layered_leaf',
        label='Copper-Leaf Pendant',
        default_preset='Danish 1958 (V&A M.38-1992)',
        drop_default=1.19,
        drop_limits=(0.66, 2.40),
        drop_offset=0.0099,
        drop_presets={'Dining Low': 0.90, 'Atrium High': 1.85},
        sources=('Victoria and Albert Museum, M.38-1992, copper leaf lamp, designed 1958',),
    ))

    specs.append(_hanging_spec(
        Field,
        kind='sputnik',
        label='Starburst Chandelier',
        default_preset='Vienna 1963 (Lobmeyr Met)',
        drop_default=1.301,
        drop_limits=(0.62, 2.50),
        drop_offset=-0.0006,
        drop_presets={'Living Room': 0.95, 'Foyer Drop': 1.95},
        rigid=True,
        sources=('J. & L. Lobmeyr, Met Auditorium series, design 1963',),
    ))

    specs.append(_hanging_spec(
        Field,
        kind='paper_lantern',
        label='Ribbed Paper Lantern',
        default_preset='Gifu Washi 1951 (Akari 75A)',
        drop_default=1.291,
        drop_limits=(0.78, 2.50),
        drop_offset=0.0087,
        drop_presets={'Low Tatami': 0.95, 'Studio Loft': 1.90},
        allow_joinery=(('line', 'wire'),),
        sources=('Published sizes of the Akari spherical paper lanterns, 1951',),
    ))

    specs.append(_hanging_spec(
        Field,
        kind='enamel_pendant',
        label='Enamel Factory Pendant',
        default_preset='Industrial Shade 1920s',
        drop_default=1.291,
        drop_limits=(0.40, 2.40),
        drop_offset=0.0088,
        drop_presets={'Low Bench': 0.80, 'Workshop Truss': 1.95},
        sources=('Standard European and American enamelled-steel factory pendant pattern, 1910 onwards',),
    ))

    specs.append(_hanging_spec(
        Field,
        kind='batten',
        label='Fluorescent Batten',
        default_preset='British 1963 (V&A CIRC.380-1963)',
        drop_default=0.605,
        drop_limits=(0.27, 1.80),
        drop_offset=-0.0052,
        drop_presets={'Close Ceiling': 0.35, 'Drafting Drop': 1.15},
        sources=('Victoria and Albert Museum, CIRC.380-1963, fluorescent light, 1963',),
    ))

    specs.append(_hanging_spec(
        Field,
        kind='led_ring',
        label='Suspended LED Ring',
        default_preset='Contemporary Ring 90 (SLV)',
        drop_default=1.50,
        drop_limits=(0.16, 2.80),
        drop_offset=0.0,
        drop_presets={'Office Low': 0.85, 'Double-Height': 2.25},
        sources=('SLV Medo Ring 90 product specification, 2012 onwards',),
    ))

    # ── 7 Candle Holders (hanging_lights/holders.js) ─────────────────────────

    specs.append(_holder_spec(
        Field,
        kind='chamberstick_brass',
        label='Brass Chamberstick',
        default_preset='Georgian Brass (V&A M.108-1924)',
        burn_secs=26933,
        sources=('Victoria and Albert Museum, M.108-1924, brass chamberstick, ca. 1700–1750',),
    ))

    specs.append(_holder_spec(
        Field,
        kind='candlestick_baluster',
        label='Baluster Candlestick',
        default_preset='Cast Brass 1720 (V&A M.262-1926)',
        burn_secs=38001,
        sources=('Victoria and Albert Museum, M.262-1926, cast brass baluster candlestick, ca. 1710–1730',),
    ))

    specs.append(_holder_spec(
        Field,
        kind='candlestick_pair',
        label='Matched Candlestick Pair',
        default_preset='Neoclassical Silver (Met 1974.356.663)',
        burn_secs=38001,
        spacing=(0.26, (0.15, 0.48), {'Close Table': 0.18, 'Mantel Wide': 0.42}),
        sources=('The Metropolitan Museum of Art, 1974.356.663, pair of neoclassical column candlesticks, late 18th c.',),
    ))

    specs.append(_holder_spec(
        Field,
        kind='candelabrum_three',
        label='Three-Light Candelabrum',
        default_preset='Silver 1785 (V&A M.45-1956)',
        burn_secs=38001,
        sources=('Victoria and Albert Museum, M.45-1956, three-light silver candelabrum, ca. 1785',),
    ))

    specs.append(_holder_spec(
        Field,
        kind='candelabrum_five',
        label='Five-Light Candelabrum',
        default_preset='Empire Gilt-Bronze (Met 33.120.328)',
        burn_secs=41896,
        sources=('The Metropolitan Museum of Art, 33.120.328, five-light gilt-bronze candelabrum, ca. 1800',),
    ))

    specs.append(_holder_spec(
        Field,
        kind='wall_sconce',
        label='Two-Branch Wall Sconce',
        default_preset='Brass Reflector 1700 (V&A M.74-1914)',
        burn_secs=30762,
        origin='wall',
        sources=('Victoria and Albert Museum, M.74-1914, brass two-branch wall sconce, ca. 1700',),
    ))

    specs.append(_holder_spec(
        Field,
        kind='torchere',
        label='Tripod Floor Torchere',
        default_preset='Baroque Bronze (Met 1977.102.1)',
        burn_secs=79150,
        sources=('The Metropolitan Museum of Art, 1977.102.1, tripod floor candelabrum torchere, 17th–18th c.',),
    ))

    # ── 6 Gothic Hearth & Lighting Fixtures (gothic_study.js) ────────────────

    specs.append(ObjectSpec(
        kind='gothic_fireplace',
        label='Gothic Stone Fireplace',
        home=FIREPLACE_HOME,
        subgroup='Fireplaces',
        route='gothic_study/createGothicFireplace',
        factory='createGothicFireplace',
        default_preset='Tudor Study Hearth',
        fields=(
            Field('width', 'Mantel Width', 'm', (1.16, 2.10), 1.48, 'Size', 2,
                  {'Compact Parlour': 1.24, 'Great Hall': 1.92},
                  'Set the overall width across the carved mantel shelf'),
            Field('depth', 'Hearth Depth', 'm', (0.62, 0.92), 0.665, 'Size', 2,
                  {'Compact Parlour': 0.62, 'Great Hall': 0.84},
                  'Set the overall projection from chimney breast back to hearthstone lip'),
            Field('height', 'Mantel Height', 'm', (1.25, 2.05), 1.56, 'Size', 2,
                  {'Compact Parlour': 1.36, 'Great Hall': 1.88},
                  'Set the overall height from floor to top of the mantel shelf'),
            Field('glow', 'Ember Glow', '%', (0.0, 100.0), 65.0, 'Light', 2,
                  {'Compact Parlour': 35.0, 'Great Hall': 95.0},
                  'Adjust the brightness of the banked ember bed under the split logs'),
            Field('stone', 'Stone Finish', 'choice', STONE_CHOICES, 'Dark Slate', 'Finish', 3,
                  {'Compact Parlour': 'Warm Limestone', 'Great Hall': 'Charcoal Ashlar'},
                  'Select the ashlar stone colour for the chimney breast'),
        ),
        to_js=lambda v: {
            'width': round(v['width'] - 0.16, 4),
            'depth': round(v['depth'] - 0.105, 4),
            'height': v['height'],
            'glow': round(v['glow'] / 100.0, 4),
            'stoneColor': STONE_TO_HEX[v['stone']],
        },
        measure={'width': ('x', 1.0), 'depth': ('y', 1.0), 'height': ('z', 1.0)},
        post_build=_gothic_fireplace_seat_logs,
        sources=('19th-century Gothic Revival carved stone Tudor-arch fireplace mantel',),
        group_tag='lighting',
    ))

    specs.append(ObjectSpec(
        kind='dripping_chamberstick',
        label='Dripping Chamberstick',
        home=LAMPS_HOME,
        subgroup='Candle Holders',
        route='gothic_study/createDrippingChamberstick',
        factory='createDrippingChamberstick',
        default_preset='Midnight Study Beeswax',
        fields=(
            Field('candle_height', 'Candle Height', 'm', (0.11, 0.24), 0.145, 'Size', 2,
                  {'Burnt Stub': 0.115, 'Fresh Tall Taper': 0.22},
                  'Set the height of the wax candle above the saucer socket'),
            Field('lit', 'Lit', 'bool', (False, True), True, 'Light', 2,
                  {'Burnt Stub': False, 'Fresh Tall Taper': True},
                  'Light or snuff the candle flame and wax subsurface glow'),
            Field('brass', 'Holder Finish', 'choice', BRASS_CHOICES, 'Tarnished Brass', 'Finish', 3,
                  {'Burnt Stub': 'Antique Bronze', 'Fresh Tall Taper': 'Burnished Gold'},
                  'Tint the turned brass saucer and finger-ring handle'),
            Field('wax', 'Wax Colour', 'choice', WAX_CHOICES, 'Honey Beeswax', 'Finish', 3,
                  {'Burnt Stub': 'Ivory Tallow', 'Fresh Tall Taper': 'Deep Crimson'},
                  'Choose the beeswax or dyed tallow colour'),
        ),
        to_js=lambda v: {
            'candleHeight': v['candle_height'],
            'lit': v['lit'],
            **({'brassColor': BRASS_TO_HEX[v['brass']]} if v['brass'] != 'Tarnished Brass' else {}),
            'waxColor': WAX_TO_HEX[v['wax']],
        },
        sources=('19th-century Victorian brass chamberstick with hand-dipped dripping taper',),
        group_tag='lighting',
    ))

    specs.append(ObjectSpec(
        kind='parlor_oil_lamp',
        label='Parlour Oil Lamp',
        home=LAMPS_HOME,
        subgroup='Table & Floor Lamps',
        route='gothic_study/createParlorOilLamp',
        factory='createParlorOilLamp',
        default_preset='Bright Opaline Globe',
        fields=(
            Field('level', 'Wick Brightness', '%', (0.0, 100.0), 100.0, 'Light', 2,
                  {'Low Night Wick': 25.0, 'Extinguished': 0.0},
                  'Turn the brass wick wheel from extinguished to full glowing flame'),
        ),
        to_js=lambda v: {
            'level': round(v['level'] / 100.0, 4),
            'lit': v['level'] > 0.5,
        },
        sources=('Late 19th-century Victorian duplex parlour oil lamp with opaline globe and glass chimney',),
        group_tag='lighting',
    ))

    specs.append(ObjectSpec(
        kind='gothic_mantel_candelabrum',
        label='Gothic Mantel Candelabrum',
        home=LAMPS_HOME,
        subgroup='Candle Holders',
        route='gothic_study/createGothicCandelabrum/mantel',
        factory='createGothicCandelabrum',
        default_preset='Tarnished Brass Trio',
        fields=(
            Field('lit', 'Lit', 'bool', (False, True), True, 'Light', 2,
                  {'Unlit Daytime': False, 'Crimson Vigil': True},
                  'Light or snuff all three dripping tapers'),
            Field('wax', 'Wax Colour', 'choice', WAX_CHOICES, 'Honey Beeswax', 'Finish', 2,
                  {'Unlit Daytime': 'Bleached White', 'Crimson Vigil': 'Deep Crimson'},
                  'Choose the taper wax colour'),
        ),
        to_js=lambda v: {
            'variant': 'mantel',
            'lit': v['lit'],
            'waxColor': WAX_TO_HEX[v['wax']],
        },
        sources=('19th-century Gothic Revival three-branch brass mantel candelabrum',),
        group_tag='lighting',
    ))

    specs.append(ObjectSpec(
        kind='gothic_floor_candelabrum',
        label='Gothic Floor Candelabrum',
        home=LAMPS_HOME,
        subgroup='Candle Holders',
        route='gothic_study/createGothicCandelabrum/floor',
        factory='createGothicCandelabrum',
        default_preset='Wrought-Iron Sanctuary',
        fields=(
            Field('lit', 'Lit', 'bool', (False, True), True, 'Light', 2,
                  {'Unlit Daytime': False, 'Altar Ivory': True},
                  'Light or snuff the five standing tapers'),
            Field('wax', 'Wax Colour', 'choice', WAX_CHOICES, 'Honey Beeswax', 'Finish', 2,
                  {'Unlit Daytime': 'Ivory Tallow', 'Altar Ivory': 'Bleached White'},
                  'Choose the taper wax colour'),
        ),
        to_js=lambda v: {
            'variant': 'floor',
            'lit': v['lit'],
            'waxColor': WAX_TO_HEX[v['wax']],
        },
        sources=('19th-century Gothic Revival forged-iron five-light floor candelabrum',),
        group_tag='lighting',
    ))

    specs.append(ObjectSpec(
        kind='gothic_wall_sconce',
        label='Gothic Wall Sconce',
        home=LAMPS_HOME,
        subgroup='Candle Holders',
        route='gothic_study/createGothicWallSconce',
        factory='createGothicWallSconce',
        default_preset='Trefoil Brass Sconce',
        fields=(
            Field('lit', 'Lit', 'bool', (False, True), True, 'Light', 2,
                  {'Unlit Corridor': False, 'Crimson Taper': True},
                  'Light or snuff the wall-sconce taper'),
            Field('wax', 'Wax Colour', 'choice', WAX_CHOICES, 'Honey Beeswax', 'Finish', 2,
                  {'Unlit Corridor': 'Ivory Tallow', 'Crimson Taper': 'Deep Crimson'},
                  'Choose the taper wax colour'),
        ),
        to_js=lambda v: {
            'lit': v['lit'],
            'waxColor': WAX_TO_HEX[v['wax']],
        },
        sources=('19th-century Gothic Revival hammered brass trefoil wall sconce',),
        origin='wall',
        group_tag='lighting',
    ))

    # ── 5 Study, Hospitality & Outdoor Lamps (props.js, settings_outdoor) ───

    specs.append(ObjectSpec(
        kind='banker_lamp',
        label='Banker Desk Lamp',
        home=LAMPS_HOME,
        subgroup='Table & Floor Lamps',
        route='prop/createBankerLamp',
        factory='createBankerLamp',
        default_preset='Emerald Shade Lit',
        fields=(
            Field('glow', 'Shade Glow', '%', (0.0, 100.0), 100.0, 'Light', 2,
                  {'Dimmed Reading': 35.0, 'Switched Off': 0.0},
                  'Switch or dim the glow through the cased-green banker shade'),
        ),
        to_js=lambda v: {},
        api_calls=lambda v: [('setGlow', round(v['glow'] / 100.0, 4))],
        sources=('Early 20th-century Emeralite-pattern brass banker desk lamp',),
        group_tag='lighting',
    ))

    specs.append(ObjectSpec(
        kind='tallow_candle',
        label='Tallow Chamber Candle',
        home=LAMPS_HOME,
        subgroup='Candle Holders',
        route='prop/createTallowCandle',
        factory='createTallowCandle',
        default_preset='Standard Taper (18 cm)',
        fields=(
            Field('height', 'Overall Height', 'm', (0.11, 0.30), 0.183, 'Size', 2,
                  {'Low Stub': 0.125, 'Tall Vigil': 0.275},
                  'Set the overall height from saucer base to flame tip'),
        ),
        to_js=lambda v: {'height': round(v['height'] - 0.033, 4)},
        measure={'height': ('z', 1.0)},
        sources=('18th-century dipped tallow candle in brass saucer chamberstick',),
        group_tag='lighting',
    ))

    specs.append(ObjectSpec(
        kind='victorian_gas_lamp',
        label='Victorian Gas Lamp',
        home=LAMPS_HOME,
        subgroup='Outdoor Lanterns',
        route='prop/createVictorianGasLamp',
        factory='createVictorianGasLamp',
        default_preset='Cast-Iron Post Standard',
        fields=(
            Field('mount', 'Mounting', 'choice', ('Post Standard', 'Wall Bracket'), 'Post Standard', 'Form', 2,
                  {'Wall Bracket Lantern': 'Wall Bracket', 'Extinguished Dusk Post': 'Post Standard'},
                  'Switch between a floor-standing cast-iron post and a wall-mounted bracket'),
            Field('glow', 'Mantle Glow', '%', (0.0, 100.0), 100.0, 'Light', 2,
                  {'Wall Bracket Lantern': 100.0, 'Extinguished Dusk Post': 0.0},
                  'Dim or switch off the gas mantle glow (Blender extra)', extra=True),
        ),
        to_js=lambda v: {'mount': 'bracket' if v['mount'] == 'Wall Bracket' else 'post'},
        post_build=_gas_lamp_post_build,
        origin=lambda v: 'wall' if v['mount'] == 'Wall Bracket' else 'floor',
        sources=('19th-century British cast-iron gas street standard and wall bracket lantern',),
        group_tag='lighting',
    ))

    specs.append(ObjectSpec(
        kind='ember_lantern',
        label='Hand Ember Lantern',
        home=LAMPS_HOME,
        subgroup='Table & Floor Lamps',
        route='prop/createEmberLantern',
        factory='createEmberLantern',
        default_preset='Raised Bail Lit',
        fields=(
            Field('glow', 'Ember Brightness', '%', (0.0, 100.0), 100.0, 'Light', 2,
                  {'Banked Coals': 30.0, 'Tabletop Rest': 75.0},
                  'Adjust the brightness of the enclosed glowing ember core'),
            Field('bail', 'Bail Handle Angle', 'rad', (-1.40, 1.40), 0.0, 'Pose', 2,
                  {'Banked Coals': 0.65, 'Tabletop Rest': 1.35},
                  'Fold the wire carrying bail down around the lantern cap'),
        ),
        to_js=lambda v: {},
        api_calls=lambda v: [
            ('setEmber', round(v['glow'] / 100.0, 4)),
            ('setBail', round(v['bail'], 6)),
        ],
        sources=('Traditional four-pane bronze hand lantern with hinged wire bail',),
        group_tag='lighting',
    ))

    specs.append(ObjectSpec(
        kind='stone_lantern',
        label='Carved Stone Lantern',
        home=LAMPS_HOME,
        subgroup='Outdoor Lanterns',
        route='outdoor/createStoneLantern',
        factory='createStoneLantern',
        default_preset='Garden Kasuga (1.52 m)',
        fields=(
            Field('height', 'Height', 'm', (0.85, 2.20), 1.52, 'Size', 2,
                  {'Pathside Low': 1.05, 'Shrine Tall': 2.00},
                  'Set the overall height from pedestal foot to lotus jewel finial'),
            Field('lit', 'Lantern Glow', '%', (0.0, 100.0), 100.0, 'Light', 2,
                  {'Pathside Low': 65.0, 'Shrine Tall': 0.0},
                  'Adjust the oil flame brightness inside the pierced stone firebox'),
        ),
        to_js=lambda v: {
            'height': v['height'],
            'lit': round(v['lit'] / 100.0, 4),
        },
        measure={'height': ('z', 1.0)},
        allow_floating=('flame',),
        sources=('Traditional Japanese granite pedestal lantern (tōrō), Kasuga proportions',),
        group_tag='lighting',
    ))

    # C10/C11: Rich visual presets (materials from shared MATERIAL_CATALOG, shade & kelvin colours,
    # pure visual names with zero invented places, swing == 0 in every preset, defaults bit-identical to JS).
    c10_map = {
        'polycandelon': (
            'Byzantine Bronze (Met 2002.483.7)',
            {'Low Vault': 'Burnished Gold, Short Chain', 'Nave Drop': 'Aged Copper, Long Chain, Dim'},
            {
                'Burnished Gold, Short Chain': {'finish': M('gold'), 'shade_colour': COL_AMBER, 'light_kelvin': 2200},
                'Aged Copper, Long Chain, Dim': {'finish': M('copper'), 'main_colour': COL_VERDIGRIS, 'shade_colour': COL_TEAL, 'light_kelvin': 2000},
            },
        ),
        'iron_ring': (
            'Gothic Iron (V&A 5990-1857)',
            {'Hall Beam': 'Aged Brass Ring, Short Chain', 'High Choir': 'Blackened Iron, Crimson Wax, Long'},
            {
                'Aged Brass Ring, Short Chain': {'finish': M('brass'), 'shade_colour': COL_IVORY, 'light_kelvin': 2400},
                'Blackened Iron, Crimson Wax, Long': {'finish': M('castIron'), 'shade_colour': COL_CRIMSON, 'light_kelvin': 2000},
            },
        ),
        'cross_beam': (
            'Oak Cross Beam, Iron Chains',
            {'Low Refectory': 'Dark Walnut Cross, Short Chain', 'Great Hall': 'Ebonised Beam, Crimson Wax, Long'},
            {
                'Dark Walnut Cross, Short Chain': {'finish': M('walnut'), 'second_colour': COL_GOLD, 'shade_colour': COL_CREAM, 'light_kelvin': 2300},
                'Ebonised Beam, Crimson Wax, Long': {'finish': M('oak'), 'main_colour': COL_CHARCOAL, 'shade_colour': COL_OXBLOOD, 'light_kelvin': 2000},
            },
        ),
        'latten_branch': (
            'Flemish Latten (V&A 2398-1855)',
            {'Parlour Drop': 'Antique Silver, Short Chain', 'Chapel Drop': 'Dark Bronze, Long Chain, Half Burn'},
            {
                'Antique Silver, Short Chain': {'finish': M('silver'), 'shade_colour': COL_IVORY, 'light_kelvin': 2600},
                'Dark Bronze, Long Chain, Half Burn': {'finish': M('bronzeDark'), 'shade_colour': COL_AMBER, 'light_kelvin': 2100},
            },
        ),
        'brass_ball': (
            'English Brass 1732 (V&A 133-1897)',
            {'Drawing Room': 'Antique Silver, Short Chain', 'Church Nave': 'Aged Bronze, Long Chain, Half Burn'},
            {
                'Antique Silver, Short Chain': {'finish': M('silver'), 'shade_colour': COL_CREAM, 'light_kelvin': 2600},
                'Aged Bronze, Long Chain, Half Burn': {'finish': M('bronzeDark'), 'shade_colour': COL_CRIMSON, 'light_kelvin': 2050},
            },
        ),
        'cut_crystal': (
            'Georgian Crystal (V&A C.5-1931)',
            {'Salon Ceiling': 'Burnished Gold Frame, Short Chain', 'Ballroom Vault': 'Silvered Frame, Long Chain, Dim'},
            {
                'Burnished Gold Frame, Short Chain': {'finish': M('gold'), 'shade_colour': COL_AMBER, 'light_kelvin': 2400},
                'Silvered Frame, Long Chain, Dim': {'finish': M('silver'), 'shade_colour': COL_IVORY, 'light_kelvin': 3200},
            },
        ),
        'mosque_lamp': (
            'Mamluk Enamel (Met 91.1.1539)',
            {'Alcove Chain': 'Burnished Gold Chains, Cobalt Glow', 'Dome Suspension': 'Aged Bronze Chains, Amber Long Drop'},
            {
                'Burnished Gold Chains, Cobalt Glow': {'finish': M('gold'), 'shade_colour': COL_COBALT, 'light_kelvin': 3400},
                'Aged Bronze Chains, Amber Long Drop': {'finish': M('bronzeDark'), 'shade_colour': COL_AMBER, 'light_kelvin': 2100},
            },
        ),
        'gasolier': (
            'Victorian Gasolier (MotH 7/1996-1)',
            {'Low Study': 'Aged Copper & Amber Globes, Short', 'High Parlour': 'Dark Bronze & Ivory Globes, Long'},
            {
                'Aged Copper & Amber Globes, Short': {'finish': M('copper'), 'shade_colour': COL_AMBER, 'light_kelvin': 2200},
                'Dark Bronze & Ivory Globes, Long': {'finish': M('bronzeDark'), 'shade_colour': COL_CREAM, 'light_kelvin': 2600},
            },
        ),
        'leaded_bowl': (
            'Art Nouveau Dome (Met 1974.214.1)',
            {'Over Table': 'Aged Copper & Emerald Glass, Short', 'High Dining': 'Dark Bronze & Amber Glass, Long'},
            {
                'Aged Copper & Emerald Glass, Short': {'finish': M('copper'), 'shade_colour': COL_EMERALD, 'light_kelvin': 2600},
                'Dark Bronze & Amber Glass, Long': {'finish': M('bronzeDark'), 'shade_colour': COL_AMBER, 'light_kelvin': 2150},
            },
        ),
        'deco_tiers': (
            'Frosted Chrome Tiered Pendant',
            {'Close Flush': 'Burnished Gold & Warm Cream, Short', 'Lobby Drop': 'Blackened Bronze & Amber, Long'},
            {
                'Burnished Gold & Warm Cream, Short': {'finish': M('gold'), 'shade_colour': COL_CREAM, 'light_kelvin': 2500},
                'Blackened Bronze & Amber, Long': {'finish': M('bronzeDark'), 'shade_colour': COL_AMBER, 'light_kelvin': 2200},
            },
        ),
        'layered_leaf': (
            'Copper Leaf 1958 (V&A M.38-1992)',
            {'Dining Low': 'Brushed Stainless Leaves, Short', 'Atrium High': 'Burnished Gold Leaves, Long Drop'},
            {
                'Brushed Stainless Leaves, Short': {'finish': M('stainless'), 'shade_colour': COL_IVORY, 'light_kelvin': 3400},
                'Burnished Gold Leaves, Long Drop': {'finish': M('gold'), 'shade_colour': COL_AMBER, 'light_kelvin': 2300},
            },
        ),
        'sputnik': (
            'Brass Starburst Chandelier (1963)',
            {'Living Room': 'Polished Chrome Rods, Short Stem', 'Foyer Drop': 'Blackened Iron & Warm Amber, Long'},
            {
                'Polished Chrome Rods, Short Stem': {'finish': M('chrome'), 'shade_colour': COL_IVORY, 'light_kelvin': 3800},
                'Blackened Iron & Warm Amber, Long': {'finish': M('castIron'), 'shade_colour': COL_AMBER, 'light_kelvin': 2200},
            },
        ),
        'paper_lantern': (
            'Ribbed Washi Paper Lantern',
            {'Low Tatami': 'Warm Amber Washi, Short Cord', 'Studio Loft': 'Pale Celadon Washi, Long Cord'},
            {
                'Warm Amber Washi, Short Cord': {'shade_colour': COL_AMBER, 'second_colour': COL_WALNUT, 'light_kelvin': 2200},
                'Pale Celadon Washi, Long Cord': {'shade_colour': COL_CELADON, 'second_colour': COL_CHARCOAL, 'light_kelvin': 3400},
            },
        ),
        'enamel_pendant': (
            'Dark Enamel Factory Pendant',
            {'Low Bench': 'Forest Green Enamel, Short Cord', 'Workshop Truss': 'Aged Copper Shade, Long Cord'},
            {
                'Forest Green Enamel, Short Cord': {'main_colour': COL_FOREST, 'shade_colour': COL_CREAM, 'light_kelvin': 2800},
                'Aged Copper Shade, Long Cord': {'finish': M('copper'), 'shade_colour': COL_AMBER, 'light_kelvin': 2300},
            },
        ),
        'batten': (
            'Steel Batten 1963 (V&A CIRC.380-1963)',
            {'Close Ceiling': 'Brushed Stainless, Cool Daylight', 'Drafting Drop': 'Dark Iron Housing, Warm Tube, Long'},
            {
                'Brushed Stainless, Cool Daylight': {'finish': M('stainless'), 'light_kelvin': 5200},
                'Dark Iron Housing, Warm Tube, Long': {'finish': M('castIron'), 'shade_colour': COL_CREAM, 'light_kelvin': 2700},
            },
        ),
        'led_ring': (
            'White Suspended LED Ring',
            {'Office Low': 'Antique Brass Ring, Warm 2700 K', 'Double-Height': 'Matte Black Ring, Crisp 4800 K'},
            {
                'Antique Brass Ring, Warm 2700 K': {'finish': M('brass'), 'shade_colour': COL_CREAM, 'light_kelvin': 2500},
                'Matte Black Ring, Crisp 4800 K': {'finish': M('castIron'), 'light_kelvin': 4800},
            },
        ),
        'chamberstick_brass': (
            'Georgian Brass (V&A M.108-1924)',
            {'Dimmed Taper': 'Antique Silver, Crimson Taper', 'Half-Burned': 'Dark Bronze, Half-Burned Ivory'},
            {
                'Antique Silver, Crimson Taper': {'finish': M('silver'), 'shade_colour': COL_CRIMSON, 'light_kelvin': 2100},
                'Dark Bronze, Half-Burned Ivory': {'finish': M('bronzeDark'), 'shade_colour': COL_IVORY, 'light_kelvin': 2300},
            },
        ),
        'candlestick_baluster': (
            'Cast Brass 1720 (V&A M.262-1926)',
            {'Dimmed Taper': 'Antique Silver, Slate Taper', 'Half-Burned': 'Pewter Baluster, Half-Burned Wax'},
            {
                'Antique Silver, Slate Taper': {'finish': M('silver'), 'shade_colour': COL_SLATE, 'light_kelvin': 2200},
                'Pewter Baluster, Half-Burned Wax': {'finish': M('plinthTrim'), 'shade_colour': COL_AMBER, 'light_kelvin': 2000},
            },
        ),
        'candlestick_pair': (
            'Silver Pair (Met 1974.356.663)',
            {'Close Table': 'Burnished Gold Pair, Close Spacing', 'Mantel Wide': 'Dark Bronze Pair, Crimson Wax, Wide'},
            {
                'Burnished Gold Pair, Close Spacing': {'finish': M('gold'), 'shade_colour': COL_CREAM, 'light_kelvin': 2300},
                'Dark Bronze Pair, Crimson Wax, Wide': {'finish': M('bronzeDark'), 'shade_colour': COL_CRIMSON, 'light_kelvin': 2000},
            },
        ),
        'candelabrum_three': (
            'Silver 1785 (V&A M.45-1956)',
            {'Dimmed Taper': 'Burnished Gold Trio, Warm Dimmed', 'Half-Burned': 'Dark Bronze Trio, Crimson Half-Burn'},
            {
                'Burnished Gold Trio, Warm Dimmed': {'finish': M('gold'), 'shade_colour': COL_IVORY, 'light_kelvin': 2200},
                'Dark Bronze Trio, Crimson Half-Burn': {'finish': M('bronzeDark'), 'shade_colour': COL_CRIMSON, 'light_kelvin': 2000},
            },
        ),
        'candelabrum_five': (
            'Gilt-Bronze 1800 (Met 33.120.328)',
            {'Dimmed Taper': 'Antique Silver Five-Light, Dimmed', 'Half-Burned': 'Blackened Iron, Crimson Half-Burn'},
            {
                'Antique Silver Five-Light, Dimmed': {'finish': M('silver'), 'shade_colour': COL_CREAM, 'light_kelvin': 2300},
                'Blackened Iron, Crimson Half-Burn': {'finish': M('castIron'), 'shade_colour': COL_OXBLOOD, 'light_kelvin': 2000},
            },
        ),
        'wall_sconce': (
            'Brass Sconce 1700 (V&A M.74-1914)',
            {'Dimmed Taper': 'Antique Silver Sconce, Dimmed', 'Half-Burned': 'Aged Copper Sconce, Half-Burned'},
            {
                'Antique Silver Sconce, Dimmed': {'finish': M('silver'), 'shade_colour': COL_IVORY, 'light_kelvin': 2200},
                'Aged Copper Sconce, Half-Burned': {'finish': M('copper'), 'shade_colour': COL_CRIMSON, 'light_kelvin': 2000},
            },
        ),
        'torchere': (
            'Baroque Bronze (Met 1977.102.1)',
            {'Dimmed Taper': 'Burnished Gold Tripod, Dimmed', 'Half-Burned': 'Cast-Iron Tripod, Crimson Half-Burn'},
            {
                'Burnished Gold Tripod, Dimmed': {'finish': M('gold'), 'shade_colour': COL_CREAM, 'light_kelvin': 2300},
                'Cast-Iron Tripod, Crimson Half-Burn': {'finish': M('castIron'), 'shade_colour': COL_CRIMSON, 'light_kelvin': 2000},
            },
        ),
        'gothic_fireplace': (
            'Dark Slate Tudor Fireplace',
            {'Compact Parlour': 'Warm Sandstone Hearth, Compact', 'Great Hall': 'Pale Marble Hearth, Wide Stoked'},
            {
                'Warm Sandstone Hearth, Compact': {'finish': M('sandstone'), 'second_colour': COL_CHARCOAL},
                'Pale Marble Hearth, Wide Stoked': {'finish': M('marble'), 'second_colour': COL_GOLD},
            },
        ),
        'dripping_chamberstick': (
            'Tarnished Brass, Honey Beeswax',
            {'Burnt Stub': 'Antique Bronze, Unlit Ivory Stub', 'Fresh Tall Taper': 'Burnished Gold, Tall Crimson Taper'},
            {
                'Antique Bronze, Unlit Ivory Stub': {'finish': M('bronzeDark'), 'light_kelvin': 2000},
                'Burnished Gold, Tall Crimson Taper': {'finish': M('gold'), 'light_kelvin': 2100},
            },
        ),
        'parlor_oil_lamp': (
            'Brass & Opaline Globe, Lit',
            {'Low Night Wick': 'Aged Copper & Amber Globe, Low', 'Extinguished': 'Antique Silver & Emerald Globe, Off'},
            {
                'Aged Copper & Amber Globe, Low': {'finish': M('copper'), 'shade_colour': COL_AMBER, 'light_kelvin': 2100},
                'Antique Silver & Emerald Globe, Off': {'finish': M('silver'), 'shade_colour': COL_EMERALD, 'light_kelvin': 2700},
            },
        ),
        'gothic_mantel_candelabrum': (
            'Tarnished Brass Trio, Beeswax',
            {'Unlit Daytime': 'Antique Silver Trio, Unlit White', 'Crimson Vigil': 'Blackened Iron Trio, Crimson Wax'},
            {
                'Antique Silver Trio, Unlit White': {'finish': M('silver')},
                'Blackened Iron Trio, Crimson Wax': {'finish': M('castIron'), 'light_kelvin': 2000},
            },
        ),
        'gothic_floor_candelabrum': (
            'Cast-Iron Five-Light, Beeswax',
            {'Unlit Daytime': 'Aged Brass Five-Light, Unlit Ivory', 'Altar Ivory': 'Dark Bronze Five-Light, White Wax'},
            {
                'Aged Brass Five-Light, Unlit Ivory': {'finish': M('brass')},
                'Dark Bronze Five-Light, White Wax': {'finish': M('bronzeDark'), 'light_kelvin': 2300},
            },
        ),
        'gothic_wall_sconce': (
            'Hammered Brass Sconce, Beeswax',
            {'Unlit Corridor': 'Cast-Iron Sconce, Unlit Ivory', 'Crimson Taper': 'Burnished Gold Sconce, Crimson Wax'},
            {
                'Cast-Iron Sconce, Unlit Ivory': {'finish': M('castIron')},
                'Burnished Gold Sconce, Crimson Wax': {'finish': M('gold'), 'light_kelvin': 2050},
            },
        ),
        'banker_lamp': (
            'Brass & Emerald Glass Shade, Lit',
            {'Dimmed Reading': 'Dark Bronze & Amber Shade, Dimmed', 'Switched Off': 'Polished Chrome & Cobalt Shade, Off'},
            {
                'Dark Bronze & Amber Shade, Dimmed': {'finish': M('bronzeDark'), 'shade_colour': COL_AMBER, 'light_kelvin': 2200},
                'Polished Chrome & Cobalt Shade, Off': {'finish': M('chrome'), 'shade_colour': COL_COBALT, 'light_kelvin': 3800},
            },
        ),
        'tallow_candle': (
            'Brass Saucer, 18 cm Tallow Taper',
            {'Low Stub': 'Dark Bronze Saucer, Short Stub', 'Tall Vigil': 'Antique Silver, Tall Crimson Taper'},
            {
                'Dark Bronze Saucer, Short Stub': {'finish': M('bronzeDark'), 'shade_colour': COL_IVORY, 'light_kelvin': 2000},
                'Antique Silver, Tall Crimson Taper': {'finish': M('silver'), 'shade_colour': COL_CRIMSON, 'light_kelvin': 2100},
            },
        ),
        'victorian_gas_lamp': (
            'Cast-Iron Gas Post, Lit',
            {'Wall Bracket Lantern': 'Aged Copper Wall Bracket, Warm', 'Extinguished Dusk Post': 'Forest Green Post, Extinguished'},
            {
                'Aged Copper Wall Bracket, Warm': {'finish': M('copper'), 'shade_colour': COL_AMBER, 'light_kelvin': 2100},
                'Forest Green Post, Extinguished': {'finish': M('castIron'), 'main_colour': COL_FOREST, 'second_colour': COL_GOLD},
            },
        ),
        'ember_lantern': (
            'Dark Bronze Lantern, Raised Bail',
            {'Banked Coals': 'Aged Brass Lantern, Banked Glow', 'Tabletop Rest': 'Verdigris Copper, Lowered Bail'},
            {
                'Aged Brass Lantern, Banked Glow': {'finish': M('brass'), 'shade_colour': COL_AMBER, 'light_kelvin': 2000},
                'Verdigris Copper, Lowered Bail': {'finish': M('copper'), 'main_colour': COL_VERDIGRIS, 'light_kelvin': 2400},
            },
        ),
        'stone_lantern': (
            'Grey Granite Lantern, Lit',
            {'Pathside Low': 'Warm Sandstone Lantern, Low', 'Shrine Tall': 'Dark Slate Lantern, Tall Unlit'},
            {
                'Warm Sandstone Lantern, Low': {'finish': M('sandstone'), 'shade_colour': COL_AMBER, 'light_kelvin': 2200},
                'Dark Slate Lantern, Tall Unlit': {'finish': M('slate'), 'second_colour': COL_SAGE},
            },
        ),
    }
    return [
        enrich_spec(
            s, Field,
            palette=FINISH_ARCH if s.kind == 'gothic_fireplace' else (FINISH_STONE if s.kind == 'stone_lantern' else FINISH_LAMP),
            default_preset=c10_map[s.kind][0],
            rename_existing=c10_map[s.kind][1],
            presets_map=c10_map[s.kind][2],
            is_lamp=(s.kind != 'gothic_fireplace'),
        )
        for s in specs
    ]
