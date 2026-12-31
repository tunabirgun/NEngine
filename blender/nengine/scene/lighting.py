# SPDX-License-Identifier: GPL-3.0-or-later
"""Physical room lighting, calibrated Look light presets, practical light switching via own.py,
hemisphere wide-sun fill, and light linking against wall leaks."""
from math import log2
import math
import re

import bmesh
import bpy
from mathutils import Matrix, Vector
import numpy as np

from .. import own
from ..engine.core.light_sources import LIGHT_SOURCES
from ..library import LUMENS_PER_WATT
from ..library.nodes import Graph


PRACTICAL_KINDS = ('candle', 'hearth', 'lamp', 'lantern', 'window', 'daylight_portal')
VIEW = ('view_transform', 'look', 'exposure', 'use_white_balance', 'white_balance_temperature', 'white_balance_tint')


def _dir_from_az_el(azimuth_deg, elevation_deg):
    """Return Blender SUN light emission direction (-Z) matching Three.js (azimuth, elevation).

    Three.js `direction(az, el)` points toward the light: `[cos(el)*sin(az), sin(el), cos(el)*cos(az)]`.
    Under Blender `CONVERT` `(x, y, z)_three -> (x, -z, y)_blender`, the SUN emission vector (-Z) is
    `(-cos(el)*sin(az), +cos(el)*cos(az), -sin(el))`.
    """
    az = math.radians(float(azimuth_deg))
    el = math.radians(float(elevation_deg))
    ce = math.cos(el)
    return (-ce * math.sin(az), ce * math.cos(az), -math.sin(el))


def _kelvin_rgb(kelvin):
    """Smooth approximate Planckian linear RGB normalised to unit luminance (1800 K .. 10000 K)."""
    t = max(1800.0, min(10000.0, float(kelvin))) / 100.0
    if t <= 66.0:
        r = 1.0
        g = max(0.0, min(1.0, (99.4708025861 * math.log(t) - 161.1195681661) / 255.0))
        b = 0.0 if t <= 19.0 else max(0.0, min(1.0, (138.5177312231 * math.log(t - 10.0) - 305.0447927307) / 255.0))
    else:
        r = max(0.0, min(1.0, (329.698727446 * ((t - 60.0) ** -0.1332047592)) / 255.0))
        g = max(0.0, min(1.0, (288.1221695283 * ((t - 60.0) ** -0.0755148492)) / 255.0))
        b = 1.0
    # Convert sRGB curve to linear and normalise by peak channel.
    lin = tuple((c / 12.92) if c <= 0.04045 else (((c + 0.055) / 1.055) ** 2.4) for c in (r, g, b))
    lum = max(1e-4, 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2])
    return tuple(c / lum for c in lin)


def _warmth_to_kelvin(warmth_pct):
    """Map Warmth percentage (0 % = cold 9000 K .. 50 % = neutral 5600 K .. 100 % = candle 1900 K)."""
    w = max(0.0, min(100.0, float(warmth_pct))) / 100.0
    # Smooth log-reciprocal (mired) interpolation so perceptual warmth steps feel uniform.
    mired_cold = 1e6 / 9000.0
    mired_warm = 1e6 / 1900.0
    return 1e6 / (mired_cold + w * (mired_warm - mired_cold))


def _warmth_tint(warmth_pct, ref_warmth_pct):
    """Relative linear RGB tint when Warmth shifts away from a preset's reference warmth."""
    if abs(float(warmth_pct) - float(ref_warmth_pct)) < 0.25:
        return (1.0, 1.0, 1.0)
    cur = _kelvin_rgb(_warmth_to_kelvin(warmth_pct))
    ref = _kelvin_rgb(_warmth_to_kelvin(ref_warmth_pct))
    raw = tuple(max(0.25, min(2.2, cur[i] / max(ref[i], 0.08))) for i in range(3))
    lum = max(1e-4, 0.2126 * raw[0] + 0.7152 * raw[1] + 0.0722 * raw[2])
    return tuple(c / lum for c in raw)


def _mul_rgb(rgb, tint, gain=1.0):
    return tuple(max(0.0, float(rgb[i]) * float(tint[i]) * float(gain)) for i in range(3))


# Seven distinct, calibrated Look light presets:
#   - Calm (default): exact NEngine flat calm light (`MOODS.archivalDaylight` + `archivalPaperTheme`)
#   - Day: bright sunlit daylight, blue sky lighter than shaded walls, crisp sun shadows, room lit from window
#   - Evening: low warm golden sun with long shadows, warm-horizon-to-blue sky, practical lamps already on
#   - Candlelight: dark room lit by flames & lamps with distance falloff, minimal corner fill
#   - Street at Night: dark sky darker than lit walls, streetlamp & shop window pools on wet ground
#   - Studio: bright neutral light-grey surroundings with large soft key, fill and rim
#   - Moonlight: cold dim silvery-blue night, one clear shadow direction, no lamps on, dark blue gradient sky
LIGHT_PRESETS = {
    'Calm': {
        'label': 'Calm',
        'description': "Engine's flat calm light: clear archival brightness, gentle fill and soft shadows",
        'fields': ('light_strength', 'light_warmth', 'light_direction', 'light_shadow_softness', 'light_fill'),
        'defaults': {
            'strength': 100.0, 'warmth': 52.0, 'direction_deg': -34.915,
            'shadow_softness': 45.0, 'fill': 100.0, 'time_of_day': 50.0,
        },
        'needs_practicals': False,
        'practicals': {'candle': 0.0, 'hearth': 0.0, 'lamp': 0.0, 'lantern': 0.0, 'window': 0.0, 'daylight_portal': 0.0},
        'sky_horizon': (0.905, 0.862, 0.776),
        'sky_mid': (0.918, 0.876, 0.790),
        'sky_zenith': (0.930, 0.890, 0.806),
        'sky_bg_strength': 1.00,
        'sky_glossy_strength': 0.19,
        'hemi_sky': (0.863, 0.807, 0.708),     # MOODS.archivalDaylight #EFE8DB
        'hemi_ground': (0.342, 0.292, 0.223),  # MOODS.archivalDaylight #9E9382
        'hemi_intensity': 0.70,
        'suns': (
            ('Key',  (1.000, 0.913, 0.776), 1.22, 16.0, -35.0, 54.0, True),   # #FFF5E4
            ('Fill', (0.392, 0.491, 0.617), 0.29, 46.0, 130.0, 26.0, False),  # #A8BACE
        ),
        'view_transform': 'Standard',
        'stops': 0.0,
        'temperature': 6500.0,
        'tone_curve': True,
        'shoulder_start': 0.80,
        'shoulder_cap': 0.98,
        'line_strength': 0.36,
        'contact_strength': 0.068,
    },
    'Day': {
        'label': 'Day',
        'description': 'Bright clear daylight: sunlit walls, blue sky lighter than shade, crisp sun shadows and window light',
        'fields': ('light_strength', 'light_warmth', 'light_direction', 'light_shadow_softness', 'light_fill', 'light_time_of_day'),
        'defaults': {
            'strength': 100.0, 'warmth': 48.0, 'direction_deg': 54.0,
            'shadow_softness': 12.0, 'fill': 100.0, 'time_of_day': 54.0,
        },
        'needs_practicals': False,
        'practicals': {'candle': 0.0, 'hearth': 0.0, 'lamp': 0.0, 'lantern': 0.0, 'window': 0.0, 'daylight_portal': 1.05},
        'portal_color': (0.78, 0.89, 1.00),
        'sky_horizon': (0.56, 0.78, 1.00),
        'sky_mid': (0.32, 0.61, 0.96),
        'sky_zenith': (0.14, 0.40, 0.88),
        'sky_bg_strength': 1.90,
        'sky_glossy_strength': 1.05,
        'hemi_sky': (0.62, 0.82, 1.00),
        'hemi_ground': (0.50, 0.44, 0.36),
        'hemi_intensity': 1.45,
        'suns': (
            ('Sun',     (1.00, 0.95, 0.86), 5.80,  1.2,   54.0, 44.0, True),
            ('SkyFill', (0.62, 0.82, 1.00), 0.78, 52.0, -126.0, 32.0, False),
        ),
        'view_transform': 'AgX',
        'stops': 0.62,
        'temperature': 6300.0,
        'tone_curve': False,
        'shoulder_start': 0.78,
        'shoulder_cap': 0.98,
        'line_strength': 0.56,
        'contact_strength': 0.12,
    },
    'Evening': {
        'label': 'Evening',
        'description': 'Low golden sun throwing long shadows under a warm horizon and blue sky, with lamps already on',
        'fields': ('light_strength', 'light_warmth', 'light_direction', 'light_shadow_softness', 'light_fill', 'light_time_of_day'),
        'defaults': {
            'strength': 100.0, 'warmth': 82.0, 'direction_deg': -62.0,
            'shadow_softness': 22.0, 'fill': 85.0, 'time_of_day': 76.0,
        },
        'needs_practicals': False,
        'practicals': {'candle': 0.95, 'hearth': 0.90, 'lamp': 1.05, 'lantern': 1.10, 'window': 1.00, 'daylight_portal': 0.45},
        'portal_color': (1.00, 0.56, 0.24),
        'sky_horizon': (1.00, 0.34, 0.07),
        'sky_mid': (0.72, 0.32, 0.28),
        'sky_zenith': (0.07, 0.20, 0.58),
        'sky_bg_strength': 1.48,
        'sky_glossy_strength': 0.75,
        'hemi_sky': (0.36, 0.50, 0.86),
        'hemi_ground': (0.54, 0.28, 0.14),
        'hemi_intensity': 0.64,
        'suns': (
            ('LowSun',   (1.00, 0.45, 0.13), 4.50,  2.4, -62.0, 13.5, True),
            ('DuskFill', (0.40, 0.58, 0.96), 0.50, 48.0, 118.0, 28.0, False),
        ),
        'view_transform': 'AgX',
        'stops': 0.14,
        'temperature': 6200.0,
        'tone_curve': False,
        'shoulder_start': 0.68,
        'shoulder_cap': 0.94,
        'line_strength': 0.62,
        'contact_strength': 0.12,
    },
    'Candlelight': {
        'label': 'Candlelight',
        'description': 'Dark room or lane lit by its own flames and lamps with distance falloff and minimal corner fill',
        'fields': ('light_strength', 'light_warmth', 'light_shadow_softness', 'light_fill'),
        'defaults': {
            'strength': 100.0, 'warmth': 95.0, 'direction_deg': -34.915,
            'shadow_softness': 55.0, 'fill': 35.0, 'time_of_day': 90.0,
        },
        'needs_practicals': True,
        'no_lamp_note': 'Candlelight: no marked lamps or candles in this scene; add practical lights to illuminate it.',
        'practicals': {'candle': 1.50, 'hearth': 1.40, 'lamp': 0.68, 'lantern': 0.72, 'window': 0.72, 'daylight_portal': 0.0},
        'sky_horizon': (0.015, 0.010, 0.008),
        'sky_mid': (0.010, 0.007, 0.005),
        'sky_zenith': (0.006, 0.004, 0.003),
        'sky_bg_strength': 0.30,
        'sky_glossy_strength': 0.0,
        'hemi_sky': (0.56, 0.40, 0.24),
        'hemi_ground': (0.24, 0.16, 0.10),
        'hemi_intensity': 0.06,
        'suns': (),
        'view_transform': 'AgX',
        'stops': 0.12,
        'temperature': 5100.0,
        'tone_curve': False,
        'shoulder_start': 0.62,
        'shoulder_cap': 0.90,
        'line_strength': 0.68,
        'contact_strength': 0.14,
    },
    'Street at Night': {
        'label': 'Street at Night',
        'description': 'Dark blue-slate night sky darker than lit walls, warm streetlamp and window pools on wet ground',
        'fields': ('light_strength', 'light_warmth', 'light_shadow_softness', 'light_fill'),
        'defaults': {
            'strength': 100.0, 'warmth': 76.0, 'direction_deg': -34.915,
            'shadow_softness': 48.0, 'fill': 45.0, 'time_of_day': 94.0,
        },
        'needs_practicals': True,
        'no_lamp_note': 'Street at Night: no marked street lamps or lit windows in this scene; add practical lights to illuminate it.',
        'practicals': {'candle': 0.40, 'hearth': 0.30, 'lamp': 1.15, 'lantern': 1.50, 'window': 1.40, 'daylight_portal': 0.0},
        'sky_horizon': (0.036, 0.060, 0.112),
        'sky_mid': (0.022, 0.040, 0.078),
        'sky_zenith': (0.012, 0.024, 0.052),
        'sky_bg_strength': 0.60,
        'sky_glossy_strength': 0.36,
        'hemi_sky': (0.24, 0.42, 0.78),
        'hemi_ground': (0.10, 0.13, 0.20),
        'hemi_intensity': 0.26,
        'suns': (
            ('NightSkyRim', (0.40, 0.60, 0.98), 0.60, 35.0, 144.0, 38.0, False),
        ),
        'view_transform': 'AgX',
        'stops': 0.26,
        'temperature': 6900.0,
        'tone_curve': False,
        'shoulder_start': 0.62,
        'shoulder_cap': 0.90,
        'line_strength': 0.68,
        'contact_strength': 0.14,
    },
    'Studio': {
        'label': 'Studio',
        'description': 'Bright neutral light-grey surroundings with large soft key, fill and rim for inspecting objects',
        'fields': ('light_strength', 'light_warmth', 'light_direction', 'light_shadow_softness', 'light_fill'),
        'defaults': {
            'strength': 100.0, 'warmth': 44.0, 'direction_deg': -46.0,
            'shadow_softness': 82.0, 'fill': 110.0, 'time_of_day': 50.0,
        },
        'needs_practicals': False,
        'practicals': {'candle': 0.0, 'hearth': 0.0, 'lamp': 0.0, 'lantern': 0.0, 'window': 0.0, 'daylight_portal': 0.0},
        'sky_horizon': (0.44, 0.46, 0.49),
        'sky_mid': (0.54, 0.56, 0.59),
        'sky_zenith': (0.64, 0.66, 0.69),
        'sky_bg_strength': 1.28,
        'sky_glossy_strength': 0.40,
        'hemi_sky': (0.94, 0.96, 1.00),
        'hemi_ground': (0.62, 0.63, 0.66),
        'hemi_intensity': 1.22,
        'suns': (
            ('StudioKey',  (0.99, 0.99, 1.00), 3.45, 28.0, -46.0, 48.0, True),
            ('StudioFill', (0.92, 0.96, 1.00), 1.55, 54.0, 118.0, 26.0, False),
            ('StudioRim',  (1.00, 1.00, 1.00), 1.65, 16.0, 162.0, 34.0, False),
        ),
        'view_transform': 'AgX',
        'stops': 0.42,
        'temperature': 6600.0,
        'tone_curve': False,
        'shoulder_start': 0.76,
        'shoulder_cap': 0.96,
        'line_strength': 0.56,
        'contact_strength': 0.11,
    },
    'Moonlight': {
        'label': 'Moonlight',
        'description': 'Cold dim silvery-blue night with one clear shadow direction, no lamps on and dark blue gradient sky',
        'fields': ('light_strength', 'light_warmth', 'light_direction', 'light_shadow_softness', 'light_fill', 'light_time_of_day'),
        'defaults': {
            'strength': 100.0, 'warmth': 16.0, 'direction_deg': 36.0,
            'shadow_softness': 16.0, 'fill': 48.0, 'time_of_day': 4.0,
        },
        'needs_practicals': False,
        'practicals': {'candle': 0.0, 'hearth': 0.0, 'lamp': 0.0, 'lantern': 0.0, 'window': 0.0, 'daylight_portal': 0.0},
        'sky_horizon': (0.055, 0.088, 0.155),
        'sky_mid': (0.030, 0.052, 0.104),
        'sky_zenith': (0.014, 0.026, 0.058),
        'sky_bg_strength': 0.92,
        'sky_glossy_strength': 0.08,
        'hemi_sky': (0.38, 0.50, 0.68),
        'hemi_ground': (0.14, 0.17, 0.22),
        'hemi_intensity': 0.40,
        'suns': (
            ('MoonKey', (0.74, 0.83, 0.96), 2.35, 1.6, 36.0, 36.0, True),
        ),
        'view_transform': 'AgX',
        'stops': -0.04,
        'temperature': 6500.0,
        'tone_curve': False,
        'shoulder_start': 0.62,
        'shoulder_cap': 0.90,
        'line_strength': 0.68,
        'contact_strength': 0.14,
    },
}


def light_preset_fields(name):
    """Return the tuple of light setting field names relevant to light preset `name`."""
    spec = LIGHT_PRESETS.get(name, LIGHT_PRESETS['Calm'])
    return ('light', *spec['fields'])


def light_preset_note(scene):
    """Return the one-line status note from the last `apply_light_preset` call (empty when none)."""
    return str(scene.get('ne_light_note', '') or '') if scene is not None else ''


def in_lumens(scene):
    """True if the scene is exposed for lamps in lumens. Blender's own lamps are in watts, at an exposure near 0."""
    return scene.view_settings.exposure > 6


def _owned_block(data):
    """True if `data` carries our own.py mark matching its base name (and is not linked)."""
    return bool(
        data is not None
        and not data.library
        and own.MARK in data
        and data.get(own.MARK, '').partition(' ')[2] == own._base(data.name)
    )


def _lamp_state(ld):
    """Snapshot of key lamp properties so user edits are detected even if own.py lacks Light hashing."""
    curve = own.energy_curve(ld)
    energy = ld.get('ne_base_energy', 0.) if curve is not None and not curve.mute else ld.energy
    return (
        f'{ld.type}|{float(energy):.6f}|{float(ld.color[0]):.6f}|{float(ld.color[1]):.6f}|'
        f'{float(ld.color[2]):.6f}|{int(bool(ld.use_shadow))}|{float(getattr(ld, "angle", 0.0)):.6f}|'
        f'{float(getattr(ld, "shadow_soft_size", 0.0)):.6f}'
        + ''.join(f'|{float(getattr(ld, key, 0.0)):.8f}' for key in (
            'exposure', 'specular_factor', 'diffuse_factor', 'volume_factor',
            'use_shadow_jitter', 'shadow_jitter_overblur', 'shadow_filter_radius', 'shadow_maximum_resolution',
        ))
    )


def _stamp_lamp(ld):
    if own.energy_curve(ld) is not None:
        ld['ne_power_curve'] = True
    ld['ne_lamp_state'] = _lamp_state(ld)
    ld['ne_light_graph'] = own.digest(ld.node_tree) if ld.node_tree else ''
    return own.stamp(ld)


def _stock_light_tree(tree):
    """Recognize Blender's original light shader in files saved before graph stamps."""
    if len(tree.nodes) != 2 or len(tree.links) != 1:
        return False
    link = tree.links[0]
    emit, output = link.from_node, link.to_node
    if (emit.type != 'EMISSION' or output.type != 'OUTPUT_LIGHT' or output.target != 'ALL' or emit.mute or output.mute
            or link.is_muted or link.from_socket.identifier != 'Emission' or link.to_socket.identifier != 'Surface'
            or any(n.label or n.keys() for n in (emit, output))):
        return False
    return (tuple(emit.inputs['Color'].default_value) == (1., 1., 1., 1.)
            and emit.inputs['Strength'].default_value == 1.
            and ('Weight' not in emit.inputs or emit.inputs['Weight'].default_value == 0.))


def _lamp_edited(ld, *, legacy_specular=1.0):
    if own.changed(ld):
        return True
    tree = ld.node_tree
    if tree and (tree.animation_data or any(link.is_muted for link in tree.links)
                 or any(node.mute or node.label or node.keys() for node in tree.nodes)):
        return True
    if 'ne_light_graph' in ld:
        if ld['ne_light_graph'] != (own.digest(tree) if tree else ''):
            return True
    elif tree and not _stock_light_tree(tree):
        return True
    prev = ld.get('ne_lamp_state')
    if not isinstance(prev, str):
        return False
    p = prev.split('|')
    c = _lamp_state(ld).split('|')
    if len(p) == 8:  # The earlier preset stamp recorded only these fields.
        if (ld.exposure != 0 and own.energy_curve(ld) is None) or ld.specular_factor != legacy_specular:
            return True
        c = c[:8]
    if len(p) != len(c) or p[0] != c[0] or p[5] != c[5]:
        return True
    return any(abs(float(a) - float(b)) > 1e-4 for a, b in zip(p[1:5] + p[6:], c[1:5] + c[6:]))


def _rot_changed(rot, saved):
    if saved is None or len(saved) != 3:
        return True
    return any(abs(float(a) - float(b)) > 1e-4 for a, b in zip(rot, saved))


def mark_practical(obj, kind='lamp', *, base_energy=None, base_emission=None, toggle_visibility=False):
    """Mark an add-on-created practical light or emitter mesh through `nengine.own` so Look light
    presets can switch it on/off and scale its strength cleanly without touching user lights."""
    if kind not in PRACTICAL_KINDS:
        raise ValueError(f'Unknown practical kind: {kind!r} (expected one of {PRACTICAL_KINDS})')
    if obj is None or obj.data is None:
        return obj
    obj['ne_practical'] = kind
    obj['ne_practical_toggle_vis'] = bool(toggle_visibility)
    if obj.type == 'LIGHT':
        ld = obj.data
        if 'ne_practical_switched' not in ld:
            ld['ne_practical_switched'] = False
        ld['ne_base_energy'] = float(ld.energy if base_energy is None else base_energy)
        ld['ne_base_color'] = tuple(float(c) for c in ld.color[:3])
        if hasattr(ld, 'shadow_soft_size'):
            ld['ne_base_soft_size'] = float(ld.shadow_soft_size)
        _stamp_lamp(ld)
    elif obj.type == 'MESH':
        if 'ne_practical_switched' not in obj:
            obj['ne_practical_switched'] = False
        if own.MARK not in obj.data:
            own.stamp(obj.data)
        for slot in obj.material_slots:
            mat = slot.material
            if mat is None or not mat.node_tree:
                continue
            if 'ne_practical_switched' not in mat:
                mat['ne_practical_switched'] = False
            tree = mat.node_tree
            if base_emission is not None:
                mat['ne_base_emission'] = float(base_emission)
            elif 'ne_base_emission' not in mat:
                fam = tree.nodes.get('NE_Family')
                if fam is not None:
                    for sock_name in ('Emit Strength', 'Strength'):
                        if sock_name in fam.inputs:
                            mat['ne_base_family_emission'] = float(fam.inputs[sock_name].default_value)
                            break
                    if 'Heat' in fam.inputs:
                        mat['ne_base_family_heat'] = float(fam.inputs['Heat'].default_value)
                if tree.nodes.get('NE_EmberHeat') is not None:
                    mat['ne_base_ember_heat'] = float(tree.nodes['NE_EmberHeat'].outputs[0].default_value)
                elif tree.nodes.get('NE_WaxGlowStrength') is not None:
                    mat['ne_base_wax_glow'] = float(tree.nodes['NE_WaxGlowStrength'].outputs[0].default_value)
                elif tree.nodes.get('NE_WickGlow') is not None:
                    mat['ne_base_wick_glow'] = float(tree.nodes['NE_WickGlow'].outputs[0].default_value)
                else:
                    bsdf = next((n for n in tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
                    if bsdf is not None and not bsdf.inputs['Emission Strength'].is_linked:
                        mat['ne_base_emission'] = float(bsdf.inputs['Emission Strength'].default_value)
                    else:
                        em = next((n for n in tree.nodes if n.type == 'EMISSION'), None)
                        if em is not None and not em.inputs['Strength'].is_linked:
                            mat['ne_base_emission'] = float(em.inputs['Strength'].default_value)
            own.stamp(mat)
    return obj


def _set_material_practical_gain(mat, factor):
    """Scale emission of an add-on-owned untouched practical material cleanly and preserve its stamp."""
    if not _owned_block(mat) or not mat.node_tree or not own.free(mat, users=mat.users):
        return
    tree = mat.node_tree
    changed_any = False
    fam = tree.nodes.get('NE_Family')
    if fam is not None and 'ne_base_family_emission' in mat:
        for sock_name in ('Emit Strength', 'Strength'):
            if sock_name in fam.inputs:
                fam.inputs[sock_name].default_value = float(mat['ne_base_family_emission']) * factor
                changed_any = True
                break
    if fam is not None and 'ne_base_family_heat' in mat and 'Heat' in fam.inputs:
        fam.inputs['Heat'].default_value = float(mat['ne_base_family_heat']) * factor
        changed_any = True
    if 'ne_base_wax_glow' in mat and tree.nodes.get('NE_WaxGlowStrength') is not None:
        tree.nodes['NE_WaxGlowStrength'].outputs[0].default_value = float(mat['ne_base_wax_glow']) * factor
        changed_any = True
    if 'ne_base_wick_glow' in mat and tree.nodes.get('NE_WickGlow') is not None:
        tree.nodes['NE_WickGlow'].outputs[0].default_value = float(mat['ne_base_wick_glow']) * (1.0 if factor > 1e-4 else 0.0)
        changed_any = True
    if 'ne_base_ember_heat' in mat and tree.nodes.get('NE_EmberHeat') is not None:
        tree.nodes['NE_EmberHeat'].outputs[0].default_value = float(mat['ne_base_ember_heat']) * factor
        changed_any = True
    if 'ne_base_emission' in mat:
        val = float(mat['ne_base_emission']) * factor
        bsdf = next((n for n in tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
        if bsdf is not None and not bsdf.inputs['Emission Strength'].is_linked:
            bsdf.inputs['Emission Strength'].default_value = val
            changed_any = True
        else:
            em = next((n for n in tree.nodes if n.type == 'EMISSION'), None)
            if em is not None and not em.inputs['Strength'].is_linked:
                em.inputs['Strength'].default_value = val
                changed_any = True
    if changed_any:
        own.stamp(mat)
    return changed_any


def _fixture_users(scene):
    """Include lights seen through collection instances, including nested ones."""
    objects = set(scene.objects)
    pending = list(objects)
    seen = set()
    while pending:
        obj = pending.pop()
        collection = obj.instance_collection if obj.instance_type == 'COLLECTION' else None
        if collection and collection not in seen:
            seen.add(collection)
            for member in collection.all_objects:
                if member not in objects:
                    objects.add(member)
                    pending.append(member)
    return objects


def _switch_practicals(scene, spec, *, strength_mul=1.0, warmth_tint=(1.0, 1.0, 1.0), soft_mul=1.0,
                       restore=False):
    """Switch scene practical lights and emitters marked via `own.py`; never moves, deletes or alters user lights."""
    factors = spec.get('practicals', {})
    portal_col = spec.get('portal_color')
    active_lights = 0
    seen_mats = set()
    seen_lights = set()
    fixtures = [o for o in (_fixture_users(scene) if restore else scene.objects)
                if o.get('ne_practical') in PRACTICAL_KINDS and o.data]
    if not fixtures:
        return 0
    # Reuse linked data only when every consumer is an editable fixture with
    # the same purpose inside this scene. A single object can span scenes.
    # A linked copy may have inherited an active preset. Only the last
    # removal releases its saved values. A fake user has no visible consumer.
    # An unmarked consumer can block a change but cannot release a preset.
    # Only another active, marked owner can take over that responsibility.
    others = {o for other in bpy.data.scenes if other != scene and (not restore or 'ne_light_preset' in other)
              for o in _fixture_users(other) if o.type in {'MESH', 'LIGHT'}
              and (not restore or (o.is_editable and o.get('ne_practical') in PRACTICAL_KINDS
                                   and _owned_block(o.data)))}
    elsewhere = {o.data for o in others}

    def controlled(piece):
        return not restore or piece.get('ne_practical_switched', 'ne_light_preset' in scene)

    uses, roles, material_roles, shared_materials = {}, {}, {}, set()
    for obj in fixtures:
        data, role = obj.data, obj['ne_practical']
        uses[data] = uses.get(data, 0) + 1
        if not restore and (roles.setdefault(data, role) != role or not obj.is_editable):
            elsewhere.add(data)
        if obj.type == 'MESH':
            for slot in obj.material_slots:
                mat = slot.material
                if mat and material_roles.setdefault(mat, role) != role and not restore:
                    shared_materials.add(mat)
    if not restore:
        elsewhere.update(data for data, count in uses.items() if data.users - int(data.use_fake_user) > count)
    if material_roles:
        local = set(fixtures)
        for obj in (others if restore else bpy.data.objects):
            if obj.type == 'MESH' and (obj not in local or obj.data in elsewhere):
                shared_materials.update(s.material for s in obj.material_slots if s.material in material_roles)
    for obj in fixtures:
        kind = obj.get('ne_practical')
        if not obj.is_editable or not obj.data.is_editable or obj.data in elsewhere:
            continue
        if not _owned_block(obj.data):
            continue
        raw_factor = float(factors.get(kind, 0.0))
        eff = max(0.0, raw_factor * float(strength_mul))

        if obj.type == 'LIGHT':
            ld = obj.data
            if ld in seen_lights or not controlled(ld) or _lamp_edited(ld):
                continue
            curve = own.energy_curve(ld)
            if curve is not None and not ld.get('ne_power_curve'):
                from .flames import original_dark_candle
                if not original_dark_candle(obj, scene, curve):
                    continue
            seen_lights.add(ld)
            if 'ne_base_energy' not in ld:
                ld['ne_base_energy'] = float(ld.energy)
            if 'ne_base_color' not in ld:
                ld['ne_base_color'] = tuple(float(c) for c in ld.color[:3])
            base_e = float(ld['ne_base_energy'])
            base_c = tuple(ld['ne_base_color'])

            # Check if an animation driver controls energy (e.g. flickering candle flames).
            anim = ld.animation_data
            e_drivers = [fc for fc in (anim.drivers if anim and anim.drivers else ()) if fc.data_path == 'energy']
            if eff <= 1e-4:
                for fc in e_drivers:
                    fc.mute = True
                ld.energy = 0.0
                ld.exposure = 0.0
            else:
                if kind != 'daylight_portal':
                    active_lights += 1
                if e_drivers:
                    for fc in e_drivers:
                        fc.mute = False
                    ld.energy = base_e
                    ld.exposure = log2(max(1e-4, eff))
                else:
                    ld.energy = base_e * eff
                    ld.exposure = 0.0

            if kind == 'daylight_portal' and portal_col is not None:
                ld.color = _mul_rgb(portal_col, warmth_tint)
            else:
                ld.color = _mul_rgb(base_c, warmth_tint)

            if hasattr(ld, 'shadow_soft_size') and 'ne_base_soft_size' in ld:
                ld.shadow_soft_size = max(0.002, float(ld['ne_base_soft_size']) * float(soft_mul))
            ld['ne_practical_switched'] = not restore
            _stamp_lamp(ld)

        elif obj.type == 'MESH':
            if obj.get('ne_practical_toggle_vis') and controlled(obj):
                hidden = eff <= 1e-4
                obj.hide_render = hidden
                obj.hide_viewport = hidden
                obj['ne_practical_switched'] = not restore
            for slot in obj.material_slots:
                mat = slot.material
                if mat is not None and mat not in seen_mats and mat not in shared_materials:
                    seen_mats.add(mat)
                    if controlled(mat) and _set_material_practical_gain(mat, eff):
                        mat['ne_practical_switched'] = not restore

    return active_lights


def _camera_back(camera_or_back):
    if hasattr(camera_or_back, 'matrix_world'):
        return camera_or_back.matrix_world.to_quaternion() @ Vector((0.0, 0.0, 1.0))
    return Vector(camera_or_back).normalized()


def _camera_side(scene):
    """Which side of the set the camera looks from, in quarter turns. The presets are made for a camera at -Y."""
    if scene.camera is None:
        return 0.0
    scene.view_layers[0].update()
    look = -_camera_back(scene.camera)
    return round(math.atan2(-look.x, look.y) / (math.pi / 2)) * (math.pi / 2)


def hemisphere_light(
    scene,
    collection,
    sky_color,
    ground_color,
    intensity=1.0,
    *,
    photometric=True,
    name='Room light',
    black_world=True,
):
    """Replace world ambient light with two 180-degree specular-free suns (above and below).

    Matches Three.js HemisphereLight exactly (`ground + (sky - ground) * (0.5 + 0.5 * cos(theta))`)
    without the grey/brown mirror veil that a bright World shader casts onto dark glossy materials.
    """
    if black_world:
        old = scene.world
        if not own.free(old):
            scene.world = old.copy() if old else bpy.data.worlds.new('Night')
        world = scene.world
        world.node_tree.nodes.clear()
        g = Graph(world.node_tree)
        bg = g.node('ShaderNodeBackground', {0: (0.0, 0.0, 0.0, 1.0), 1: 0.0}).outputs[0]
        g.node('ShaderNodeOutputWorld', {0: bg})
        own.stamp(world)
        own.let_go(old)

    scale = float(LUMENS_PER_WATT) if photometric else 1.0
    made = []
    for suffix, color, turn, z in (
        ('from above', sky_color, 0.0, 7.0),
        ('from below', ground_color, math.pi, -1.0),
    ):
        label = f'{name} {suffix}'
        ld = bpy.data.lights.new(label, 'SUN')
        ld.angle = math.pi
        ld.use_shadow = False
        ld.specular_factor = 0.0
        ld.color = tuple(float(c) for c in color[:3])
        ld.energy = float(intensity) / scale
        _stamp_lamp(ld)
        obj = bpy.data.objects.new(label, ld)
        obj.rotation_euler.x = turn
        obj.location = (0.0, 0.0, z)
        obj['ne_hemisphere'] = suffix
        obj['ne_turned'] = tuple(obj.rotation_euler)
        collection.objects.link(obj)
        made.append(obj)
    return tuple(made)


def _preset_lamp(obj):
    return (obj.type == 'LIGHT' and obj.data is not None and own.MARK in obj.data
            and ('ne_light_preset' in obj or 'ne_hemisphere' in obj))


def _preset_collection(scene, *, create=True):
    """Give a scene its own preset group without detaching unrelated members of a copy."""
    parent = scene.collection
    for col in list(parent.children):
        if own.MARK not in col or not col.get('ne_light_preset'):
            continue
        if col.users == 1 and col.is_editable:
            return col
        for obj in col.objects:
            if not _preset_lamp(obj) and obj.name not in parent.objects:
                parent.objects.link(obj)
        for child in col.children:
            if child.name not in parent.children:
                parent.children.link(child)
        parent.children.unlink(col)
    if not create:
        return None
    col = bpy.data.collections.new('NE_LightPreset')
    col['ne_light_preset'] = True
    own.stamp(col)
    parent.children.link(col)
    return col


def _object_state(obj):
    """Only reuse a generated lamp with its original identity and transform."""
    basis = [*obj.location, *obj.rotation_euler, *obj.scale,
             *obj.delta_location, *obj.delta_rotation_euler, *obj.delta_scale]
    return repr((obj.name, obj.data.name, obj.rotation_mode, obj.hide_viewport, obj.hide_render,
                 tuple(round(float(v), 6) for v in basis)))


def _reusable_lamp(obj):
    if (obj.keys() and set(obj.keys()) - {'ne_hemisphere', 'ne_light_preset', 'ne_turned', 'ne_preset_state'}
            or set(obj.data.keys()) - {own.MARK, 'ne_lamp_state', 'ne_light_graph'}):
        return False
    if (obj.users != 1 or obj.data.users != 1 or not obj.is_editable or not obj.data.is_editable
            or obj.animation_data or obj.data.animation_data or obj.parent or obj.constraints
            or obj.asset_data or obj.data.asset_data or obj.light_linking.receiver_collection
            or obj.light_linking.blocker_collection):
        return False
    if 'ne_preset_state' in obj:
        if obj['ne_preset_state'] != _object_state(obj):
            return False
    else:
        # Older scenes stored the rotation and the data name only. Require
        # every other property to match the original stock rig.
        z = {'from above': 7.0, 'from below': -1.0}.get(obj.get('ne_hemisphere'), 0.0)
        if (own._base(obj.name) != own._base(obj.data.name) or obj.rotation_mode != 'XYZ'
                or _rot_changed(obj.rotation_euler, obj.get('ne_turned'))
                or obj.hide_viewport or obj.hide_render or tuple(obj.location) != (0, 0, z)
                or tuple(obj.scale) != (1, 1, 1) or tuple(obj.delta_scale) != (1, 1, 1)
                or any(obj.delta_location) or any(obj.delta_rotation_euler)):
            return False
    legacy_specular = 0. if obj.get('ne_hemisphere') else 1.
    return _owned_block(obj.data) and not _lamp_edited(obj.data, legacy_specular=legacy_specular)


def _own_lamps(col):
    """Detach edited lamps from the preset alone. Keep them in the file or their other collections."""
    ours = []
    for obj in [o for o in col.objects if _preset_lamp(o)]:
        if _reusable_lamp(obj):
            ours.append(obj)
        else:
            col.objects.unlink(obj)
            if not obj.users and obj.is_editable:
                obj.use_fake_user = True
    return ours


def preset_shadow_lamps(scene):
    """Only intact shadow casters in a rig exclusive to this scene."""
    for col in scene.collection.children:
        if not col.get('ne_light_preset') or not _owned_block(col) or col.users != 1:
            continue
        for obj in col.objects:
            if _preset_lamp(obj) and obj.data.use_shadow and _reusable_lamp(obj):
                yield obj


def night_shadows(scene=None, *, select=None, radius=2., hour=None):
    """Opt in to EEVEE lamp jitter and PCF filtering (Blender Manual, Light Settings).

    Jitter redraws shadow maps per sample. One production measured 25-30% longer
    frames. Use select(lamp) to limit the cost. Returns changed names and skips.
    """
    from .made import made
    from .render_speed import _is_eevee, _iter_scene_objects

    scene = scene or bpy.context.scene
    if not _is_eevee(scene) or not scene.eevee.use_shadows or not math.isfinite(radius) or radius <= 0:
        raise ValueError('Enable EEVEE shadows and give a positive filter radius')
    visible = set(_iter_scene_objects(scene, render_only=True))
    other = {o.data for s in bpy.data.scenes if s != scene for o in _fixture_users(s) if o.type == 'LIGHT'}
    chosen, skipped, changed = {}, {}, []
    for obj in _iter_scene_objects(scene):
        if obj.type != 'LIGHT':
            continue
        data = obj.data
        if obj not in visible:
            skipped[obj.name] = 'hidden'
        elif data.type == 'SUN' or not data.use_shadow or data.energy <= 0:
            skipped[obj.name] = 'sun, off or shadowless'
        elif select and not select(obj):
            skipped[obj.name] = 'not selected'
        elif not obj.is_editable or not data.is_editable or data in other:
            skipped[obj.name] = 'read-only or used in another scene'
        elif own.MARK in data and _lamp_edited(data):
            skipped[obj.name] = 'edited fixture'
        else:
            chosen.setdefault(data, []).append(obj)
    for data, lamps in chosen.items():
        if data.users - int(data.use_fake_user) != len(lamps):
            skipped.update((o.name, 'shared with an excluded lamp') for o in lamps)
            continue
        data.use_shadow_jitter = True
        data.shadow_filter_radius = radius
        if own.MARK in data:
            _stamp_lamp(data)
        for lamp in lamps:
            made(lamp, 'night shadows', content=_lamp_state(data), **({} if hour is None else {'hour': hour}))
            changed.append(lamp.name)
    return {'changed': sorted(changed), 'skipped': skipped}


def _remove_lamps(col, lamps):
    for obj in lamps:
        data = obj.data
        col.objects.unlink(obj)
        if not obj.users:
            # Zero users can still leave a lamp in a previously evaluated view layer.
            bpy.data.objects.remove(obj)
            own.let_go(data)


def _build_sky_world(world, spec, *, scale, warmth_tint=(1.0, 1.0, 1.0), sky_gain=1.0, tod_warm=0.0):
    """Build a vertical sky-gradient World shader for camera/window-transmission rays and selective glossy
    reflections, keeping diffuse world light at zero so hemisphere suns stay veil-free."""
    world.node_tree.nodes.clear()
    g = Graph(world.node_tree)
    m = g.math

    horizon = _mul_rgb(spec['sky_horizon'], warmth_tint)
    mid = _mul_rgb(spec.get('sky_mid', spec['sky_horizon']), warmth_tint)
    zenith = _mul_rgb(spec['sky_zenith'], warmth_tint)
    if tod_warm > 1e-3:
        # Low sun shifts horizon warmly toward amber without washing out the upper blue sky.
        horizon = (
            min(1.0, horizon[0] * (1.0 + 0.55 * tod_warm)),
            max(0.0, horizon[1] * (1.0 - 0.18 * tod_warm)),
            max(0.0, horizon[2] * (1.0 - 0.48 * tod_warm)),
        )

    tc = g.node('ShaderNodeTexCoord')
    _, win_y, _ = g.split(tc.outputs['Window'])
    _, _, gen_z = g.split(tc.outputs['Generated'])

    # Blend screen Y with ray elevation so BOTH perspective and steep isometric ortho cameras show the sky gradient.
    z_cam = g.node('ShaderNodeMapRange', {0: gen_z, 1: -0.22, 2: 0.28, 3: 0.0, 4: 1.0}, clamp=True).outputs[0]
    t_cam = m('ADD', m('MULTIPLY', win_y, 0.65), m('MULTIPLY', z_cam, 0.35))

    ramp_cam = g.node('ShaderNodeValToRGB', {0: t_cam})
    els = ramp_cam.color_ramp.elements
    els[0].position, els[0].color = 0.08, (*horizon, 1.0)
    els[1].position, els[1].color = 0.88, (*zenith, 1.0)
    e_mid = ramp_cam.color_ramp.elements.new(0.42)
    e_mid.color = (*mid, 1.0)

    bg_cam = g.node('ShaderNodeBackground', {
        0: ramp_cam.outputs['Color'],
        1: float(spec['sky_bg_strength']) * float(sky_gain) / scale,
    }).outputs[0]

    # Glossy reflection ray samples true upper hemisphere sky (so wet street puddles mirror blue/sunset sky),
    # while diffuse rays stay strictly black (zero grey/brown world veil on dark timber!).
    gloss_str = float(spec.get('sky_glossy_strength', 0.0)) * float(sky_gain) / scale
    if gloss_str > 1e-9:
        t_env = g.node('ShaderNodeMapRange', {0: gen_z, 1: -0.05, 2: 0.55, 3: 0.0, 4: 1.0}, clamp=True).outputs[0]
        ramp_env = g.node('ShaderNodeValToRGB', {0: t_env})
        ee = ramp_env.color_ramp.elements
        ee[0].position, ee[0].color = 0.0, (*horizon, 1.0)
        ee[1].position, ee[1].color = 0.85, (*zenith, 1.0)
        em = ramp_env.color_ramp.elements.new(0.38)
        em.color = (*mid, 1.0)
        bg_gloss = g.node('ShaderNodeBackground', {0: ramp_env.outputs['Color'], 1: gloss_str}).outputs[0]
    else:
        bg_gloss = g.node('ShaderNodeBackground', {0: (0.0, 0.0, 0.0, 1.0), 1: 0.0}).outputs[0]

    bg_diff = g.node('ShaderNodeBackground', {0: (0.0, 0.0, 0.0, 1.0), 1: 0.0}).outputs[0]
    lp = g.node('ShaderNodeLightPath')
    # Only Camera Ray sees the full backdrop sky (`bg_cam`); Glossy Ray sees the calibrated reflection sky
    # (`bg_gloss`), and Diffuse / Transmission cubemap rays never leak bright backdrop into dark materials.
    non_cam = g.node('ShaderNodeMixShader', {0: lp.outputs['Is Glossy Ray'], 1: bg_diff, 2: bg_gloss}).outputs[0]
    final = g.node('ShaderNodeMixShader', {0: lp.outputs['Is Camera Ray'], 1: non_cam, 2: bg_cam}).outputs[0]
    g.node('ShaderNodeOutputWorld', {0: final})


def apply_light_preset(
    scene,
    name='Calm',
    *,
    photometric=True,
    strength=None,
    warmth=None,
    direction=None,
    shadow_softness=None,
    fill=None,
    time_of_day=None,
    turn=None,
):
    """Apply one of the seven calibrated Look light presets (`Calm`, `Day`, `Evening`, `Candlelight`,
    `Street at Night`, `Studio`, `Moonlight`) without moving, deleting or altering user-owned lights or World.

    With `photometric`, lamps are in lumens and the exposure fits them. With `photometric=False`, lamps are in watts
    near exposure 0 so user lamps in ordinary scenes do not burn out.
    `strength` is in percent (100 % = preset default; 0..1000 % allowed).
    Marked practical lights (`mark_practical` / `candle_flame`) are switched on or off and scaled per preset.
    For a scene with no marked practicals, `Candlelight` and `Street at Night` add no fake lamps and record
    a one-line notice in `scene['ne_light_note']` (also readable via `light_preset_note(scene)`).
    """
    if name not in LIGHT_PRESETS:
        raise ValueError(f'Unknown light preset: {name!r} (expected one of {tuple(LIGHT_PRESETS)})')
    spec = LIGHT_PRESETS[name]
    dflt = spec['defaults']

    str_pct = dflt['strength'] if strength is None else max(0.0, min(1000.0, float(strength)))
    warm_pct = dflt['warmth'] if warmth is None else max(0.0, min(100.0, float(warmth)))
    dir_deg = dflt['direction_deg'] if direction is None else math.degrees(float(direction))
    soft_pct = dflt['shadow_softness'] if shadow_softness is None else max(0.0, min(100.0, float(shadow_softness)))
    fill_pct = dflt['fill'] if fill is None else max(0.0, min(250.0, float(fill)))
    tod_pct = dflt['time_of_day'] if time_of_day is None else max(0.0, min(100.0, float(time_of_day)))

    strength_mul = str_pct / max(1.0, dflt['strength'])
    fill_mul = fill_pct / max(1.0, dflt['fill'])
    ref_soft = float(dflt['shadow_softness'])
    if soft_pct >= ref_soft:
        soft_up = (soft_pct - ref_soft) / max(1.0, 100.0 - ref_soft)
        soft_mul = 1.0 + 3.5 * (soft_up ** 1.3)
        soft_filter = 1.2 + 2.4 * soft_up
    else:
        soft_dn = soft_pct / max(1.0, ref_soft)
        soft_mul = 0.15 + 0.85 * soft_dn
        soft_filter = 0.6 + 0.6 * soft_dn
    warmth_rgb = _warmth_tint(warm_pct, dflt['warmth'])
    az_delta = dir_deg - dflt['direction_deg']

    # Time of Day modulation for solar / lunar elevation presets (Day, Evening, Moonlight).
    el_delta = 0.0
    tod_warm = 0.0
    if 'light_time_of_day' in spec['fields'] and abs(tod_pct - dflt['time_of_day']) > 0.25:
        hour = (tod_pct / 100.0) * 24.0
        ref_hour = (dflt['time_of_day'] / 100.0) * 24.0
        if name == 'Moonlight':
            # Midnight (0 h / 24 h) is highest moon; moving toward dawn/dusk lowers elevation.
            dist_mid = min(hour, 24.0 - hour)
            ref_mid = min(ref_hour, 24.0 - ref_hour)
            el_delta = max(-22.0, min(26.0, (ref_mid - dist_mid) * 4.5))
        else:
            # 12:00 is highest sun; 06:00 / 18:00 approaches horizon.
            el_cur = max(5.0, 62.0 * math.cos(math.radians(min(84.0, abs(hour - 12.0) * 14.5))))
            el_ref = max(5.0, 62.0 * math.cos(math.radians(min(84.0, abs(ref_hour - 12.0) * 14.5))))
            el_delta = el_cur - el_ref
            tod_warm = max(0.0, min(1.0, (24.0 - el_cur) / 18.0))

    scale = float(LUMENS_PER_WATT) if photometric else 1.0
    view = scene.view_settings
    if 'ne_light_preset' not in scene:
        scene['ne_light_before'] = {'threshold': scene.eevee.light_threshold, **{p: getattr(view, p) for p in VIEW}}
        if scene.world:
            scene['ne_world_before'] = scene.world

    # 1. Replace ONLY our own stamped World (leaving any user World untouched in the file!).
    old_world = scene.world
    prev_mist = (
        (float(old_world.mist_settings.start), float(old_world.mist_settings.depth),
         old_world.mist_settings.falloff, old_world.get('ne_mist'))
        if old_world is not None else None
    )
    if not own.free(old_world):
        world = bpy.data.worlds.new(f'NE_World_{name}')
        scene.world = world
    else:
        world = old_world
        world.name = f'NE_World_{name}'
    if prev_mist is not None:
        world.mist_settings.start = prev_mist[0]
        world.mist_settings.depth = prev_mist[1]
        world.mist_settings.falloff = prev_mist[2]
        if prev_mist[3] is not None:
            world['ne_mist'] = tuple(prev_mist[3])
    sky_gain = strength_mul if abs(strength_mul - 1.0) > 1e-4 else 1.0
    _build_sky_world(world, spec, scale=scale, warmth_tint=warmth_rgb, sky_gain=sky_gain, tod_warm=tod_warm)
    own.stamp(world)
    own.let_go(old_world)

    # 2. Refill ONLY our own untouched stamped lights inside `NE_LightPreset` (never touches user lights!).
    col = _preset_collection(scene)
    spare, made = _own_lamps(col), []
    side_rot = Matrix.Rotation(float(turn) + _camera_side(scene), 3, 'Z') if turn is not None else None

    hemi_sky = _mul_rgb(spec['hemi_sky'], warmth_rgb)
    hemi_gnd = _mul_rgb(spec['hemi_ground'], warmth_rgb)
    hemi_energy = float(spec['hemi_intensity']) * fill_mul * strength_mul / scale

    lamp_rows = [
        (f'NE_{name}_Hemi from above', hemi_sky, hemi_energy, 180.0, (0.0, 0.0, -1.0), (0.0, 0.0, 7.0), False, 'from above'),
        (f'NE_{name}_Hemi from below', hemi_gnd, hemi_energy, 180.0, (0.0, 0.0, 1.0), (0.0, 0.0, -1.0), False, 'from below'),
    ]
    for s_name, s_col, s_int, s_ang, s_az, s_el, s_shad in spec['suns']:
        sun_col = _mul_rgb(s_col, warmth_rgb)
        if s_shad and tod_warm > 1e-3:
            sun_col = (sun_col[0], sun_col[1] * (1.0 - 0.25 * tod_warm), sun_col[2] * (1.0 - 0.50 * tod_warm))
        sun_gain = strength_mul if s_shad else (fill_mul * strength_mul)
        if s_shad:
            if soft_pct >= ref_soft:
                soft_up = (soft_pct - ref_soft) / max(1.0, 100.0 - ref_soft)
                ang_deg = max(0.4, min(68.0, float(s_ang) + (52.0 - float(s_ang)) * (soft_up ** 1.4)))
            else:
                soft_dn = soft_pct / max(1.0, ref_soft)
                ang_deg = max(0.4, 0.4 + (float(s_ang) - 0.4) * soft_dn)
        else:
            ang_deg = max(0.4, min(68.0, float(s_ang)))
        eff_az = s_az + (az_delta if 'light_direction' in spec['fields'] else 0.0)
        eff_el = max(4.0, min(82.0, s_el + (el_delta if s_shad else 0.0)))
        s_dir = Vector(_dir_from_az_el(eff_az, eff_el))
        if side_rot is not None:
            s_dir = side_rot @ s_dir
        lamp_rows.append((
            f'NE_{name}_{s_name}', sun_col, float(s_int) * sun_gain / scale,
            ang_deg, tuple(s_dir), (0.0, 0.0, 0.0), bool(s_shad), None,
        ))

    for label, l_col, l_energy, ang_deg, l_dir, l_loc, l_shad, hemi_tag in lamp_rows:
        if spare:
            ob = spare.pop(0)
            ld = ob.data
            ob.name = ld.name = label
        else:
            ld = bpy.data.lights.new(label, 'SUN')
            ob = bpy.data.objects.new(label, ld)
            col.objects.link(ob)
        ld.color = tuple(float(c) for c in l_col[:3])
        ld.energy = float(l_energy)
        ld.angle = math.radians(float(ang_deg))
        ld.specular_factor = 0.0 if hemi_tag is not None else 1.0
        ld.use_shadow = bool(l_shad)
        ld.use_shadow_jitter = bool(l_shad and ang_deg > 0.6)
        if l_shad:
            ld.shadow_jitter_overblur = 5.0
            ld.shadow_filter_radius = soft_filter
            ld.shadow_maximum_resolution = 0.002
        _stamp_lamp(ld)
        ob.location = l_loc
        if hemi_tag == 'from above':
            ob.rotation_euler = (0.0, 0.0, 0.0)
        elif hemi_tag == 'from below':
            ob.rotation_euler = (math.pi, 0.0, 0.0)
        else:
            ob.rotation_euler = Vector(l_dir).to_track_quat('-Z', 'Y').to_euler()
        if hemi_tag is not None:
            ob['ne_hemisphere'] = hemi_tag
        else:
            ob.pop('ne_hemisphere', None)
        ob['ne_light_preset'] = name
        ob['ne_turned'] = tuple(ob.rotation_euler)
        ob['ne_preset_state'] = _object_state(ob)
        made.append(ob)
    _remove_lamps(col, spare)
    own.stamp(col)

    # 3. Switch marked practical lights & emitters via own.py (never touches user lights).
    active_practicals = _switch_practicals(
        scene, spec, strength_mul=strength_mul, warmth_tint=warmth_rgb, soft_mul=soft_mul,
    )
    if spec.get('needs_practicals') and active_practicals == 0:
        note = spec['no_lamp_note']
        if any(o.type == 'LIGHT' and o.get('ne_practical') in PRACTICAL_KINDS for o in _fixture_users(scene)):
            note = 'No lamps were switched on. Check shared or edited lights and the preset strength.'
        scene['ne_light_note'] = note
        print(note, flush=True)
    else:
        scene['ne_light_note'] = ''

    # 4. Calibrated view transform, exposure and white balance.
    view.view_transform = spec['view_transform']
    view.look = 'None'
    view.exposure = (log2(LUMENS_PER_WATT) if photometric else 0.0) + float(spec['stops'])
    if spec['view_transform'] == 'Standard' and abs(float(spec['temperature']) - 6500.0) < 1.0:
        view.use_white_balance = False
    else:
        view.use_white_balance = True
        view.white_balance_temperature = float(spec['temperature'])
        view.white_balance_tint = 0.0
    scene.eevee.light_threshold = 0.000001
    scene['ne_light_preset'] = name
    return tuple(made)


def remove_light_preset(scene):
    """Take our lamps away and bring back the World, practicals and exposure from before."""
    # Also release a lamp if its last linked preset scene was deleted.
    _switch_practicals(scene, {'practicals': {k: 1.0 for k in PRACTICAL_KINDS}}, restore=True)
    if 'ne_light_preset' not in scene:
        return
    col = _preset_collection(scene, create=False)
    if col is not None:
        _remove_lamps(col, _own_lamps(col))
        if not col.objects and not col.children and col.users == 1 and _owned_block(col):
            scene.collection.children.unlink(col)
            if col.users == 0:
                bpy.data.collections.remove(col)
    old = scene.world
    if old and _owned_block(old) and not own.changed(old):
        scene.world = scene.get('ne_world_before')
        own.let_go(old)
    before = scene.get('ne_light_before')
    if before is not None:
        scene.eevee.light_threshold = before['threshold']
        for name in VIEW:
            setattr(scene.view_settings, name, before[name])
    for name in ('ne_light_preset', 'ne_light_before', 'ne_world_before', 'ne_light_note'):
        scene.pop(name, None)


def link_receivers(light_obj, targets, state='EXCLUDE', name=None):
    """Link a light's receiver collection to INCLUDE or EXCLUDE the given objects."""
    old = light_obj.light_linking.receiver_collection
    if old and own.free(old):
        group = old
        for o in list(group.objects):
            group.objects.unlink(o)
    else:
        group = bpy.data.collections.new(name or f'{light_obj.name} {state.lower()}s')
    for o in targets:
        if o is not None and o.name not in group.objects:
            group.objects.link(o)
    for c in group.collection_objects:
        c.light_linking.link_state = state
    light_obj.light_linking.receiver_collection = group
    own.let_go(old)
    return own.stamp(group)


def exclude_blockers(light_obj, blockers, name=None):
    """Prevent `blockers` from casting shadows for `light_obj` via light-linking blocker exclusion."""
    col_name = name or f'Not in the way of {light_obj.name}'
    blockers = [o for o in blockers if o is not None]
    group = own.find(bpy.data.collections, col_name)
    if group is None or set(group.objects) != set(blockers):
        group = bpy.data.collections.new(col_name)
        for o in blockers:
            if o.name not in group.objects:
                group.objects.link(o)
        for c in group.collection_objects:
            c.light_linking.link_state = 'EXCLUDE'
        own.stamp(group)
    old, light_obj.light_linking.blocker_collection = light_obj.light_linking.blocker_collection, group
    own.let_go(old)
    return group


def own_fixture(light_obj, fixture_objects, flags=(), name=None):
    """Let a flame shine cleanly through its own wax, brass cup, glass globe or hearth logs."""
    return exclude_blockers(light_obj, [*fixture_objects, *flags], name=name)


def split_front(obj, axis):
    """Split polygons facing `axis` into a separate sibling object so lights can link to them alone."""
    if bpy.context.view_layer:
        bpy.context.view_layer.update()
    front = obj.copy()
    front.data = obj.data.copy()
    front.name = obj.name + '.front'
    for c in obj.users_collection:
        c.objects.link(front)
    look = Vector(axis).normalized()
    for target, keep in ((front, True), (obj, False)):
        if not keep:
            target.data = target.data.copy()
        bm = bmesh.new()
        bm.from_mesh(target.data)
        turn = target.matrix_world.to_3x3()
        drop = [f for f in bm.faces if ((turn @ f.normal).normalized().dot(look) > 0.99) != keep]
        if drop:
            bmesh.ops.delete(bm, geom=drop, context='FACES')
        bm.to_mesh(target.data)
        bm.free()
    return front


def room_reflection_probe(collection, location=(0.0, 0.0, 0.5), *, radius=3.5, clip_start=0.06, name='RoomGlassProbe'):
    """Place an EEVEE sphere reflection probe so refracted glass rays that exit screen space
    sample the surrounding room's actual colours instead of a flat grey fallback."""
    lp = bpy.data.lightprobes.new(name, 'SPHERE')
    lp.influence_type = 'ELIPSOID'
    lp.influence_distance = float(radius)
    lp.falloff = 0.25
    lp.clip_start = float(clip_start)
    lp.clip_end = max(12.0, float(radius) * 4.0)
    own.stamp(lp)
    obj = bpy.data.objects.new(name, lp)
    obj.location = Vector(location)
    collection.objects.link(obj)
    return obj


def cut_behind(lights, objects, camera_or_back):
    """Exclude via light linking every mesh whose camera-facing surfaces all face away from a light.

    Shadowless EEVEE lights still leak glossy mirror reflections through walls whose back faces
    point at the light. Excluding unreachable objects stops those leaks completely.
    """
    if bpy.context.view_layer:
        bpy.context.view_layer.update()
    back = np.array(_camera_back(camera_or_back), dtype=np.float64)
    faces = []
    for o in objects:
        if o is None or o.type != 'MESH' or not len(o.data.polygons):
            continue
        me = o.data
        turn = np.array(o.matrix_world, dtype=np.float64)
        rot = turn[:3, :3]
        if abs(np.linalg.det(rot)) < 1e-12:
            continue
        n = np.empty(len(me.polygons) * 3, 'f4')
        p = np.empty(len(me.polygons) * 3, 'f4')
        me.polygons.foreach_get('normal', n)
        me.polygons.foreach_get('center', p)
        n = n.reshape(-1, 3) @ np.linalg.inv(rot)
        p = p.reshape(-1, 3) @ rot.T + turn[:3, 3]
        seen = (n @ back) > 0.0
        faces.append((o, n[seen], p[seen]))

    excluded = {}
    for lamp in lights:
        at = np.array(lamp.matrix_world.translation, dtype=np.float64)
        away = [o for o, n, p in faces if len(n) and ((at - p) * n).sum(1).max() <= 0.0]
        link_receivers(lamp, away, state='EXCLUDE', name=f'{lamp.name} cannot reach')
        excluded[lamp.name] = away
    return excluded


def spot_sphere_share(light_data):
    """Fraction of the full sphere illuminated by a spot cone; Blender counts spot power omnidirectionally."""
    if getattr(light_data, 'type', None) == 'SPOT':
        return (1.0 - math.cos(float(light_data.spot_size) / 2.0)) / 2.0
    return 1.0


def _source_lumens_range(kind):
    if not isinstance(kind, str) or not kind:
        raise ValueError(f'Unknown or non-flux light source kind: {kind!r}')
    spec = getattr(LIGHT_SOURCES, kind, None)
    if spec is None or getattr(spec, 'lumensRange', None) is None:
        raise ValueError(f'Unknown or non-flux light source kind: {kind!r}')
    return float(spec.lumensRange[0]), float(spec.lumensRange[1])


def audit_lamp_lumens(
    scene=None,
    *,
    scale=1.0,
    kinds=(),
    default_kind=('led_warm', 1),
    max_lumens=None,
    limit=True,
    skip=None,
    objects=None,
):
    """Audit and optionally clamp lamp output against `engine/core/light_sources.py`.

    `scale` divides scene watt-to-lumen scaling when all practical lamps share one exposure multiplier.
    `kinds` is an iterable of `(regex_or_pattern, source_kind, count)` entries mapping lamp names
    to `LIGHT_SOURCES` keys and fixture counts; unmatched lamps use `default_kind`.
    `max_lumens` optionally overrides the catalogue upper bound per lamp (`{source_kind: lumens}`).
    Writes `ne_lumens` and `ne_lamp` onto each checked light datablock and returns rows of
    `(name, kind, count, round_lumens, round_limit, status)`.
    """
    if not math.isfinite(scale) or float(scale) <= 0.0:
        raise ValueError('scale must be positive and finite')
    d_kind, d_count = default_kind
    _source_lumens_range(d_kind)
    if not math.isfinite(d_count) or float(d_count) <= 0.0:
        raise ValueError('default_kind count must be positive')

    compiled = []
    for pat, kind, count in kinds:
        _source_lumens_range(kind)
        if not math.isfinite(count) or float(count) <= 0.0:
            raise ValueError(f'Invalid fixture count for {kind!r}: {count!r}')
        rx = pat if isinstance(pat, re.Pattern) else re.compile(pat)
        compiled.append((rx, kind, count))

    overrides = dict(max_lumens or {})
    pool = list(objects) if objects is not None else list((scene or bpy.context.scene).objects)
    rows = []
    seen_data = set()
    for obj in pool:
        if obj is None or obj.type != 'LIGHT' or obj.data is None or obj.data.type == 'SUN':
            continue
        if obj.get('ne_water_glint') or (skip is not None and skip(obj)):
            continue
        data = obj.data
        r, g, b = data.color[:3]
        lum = 0.2126 * float(r) + 0.7152 * float(g) + 0.0722 * float(b)
        lm = float(data.energy) * float(LUMENS_PER_WATT) * lum / float(scale) * spot_sphere_share(data)
        kind, count = next(((k, n) for rx, k, n in compiled if rx.search(obj.name)), (d_kind, d_count))
        low, high = _source_lumens_range(kind)
        upper = float(overrides[kind]) if kind in overrides else high
        top = float(count) * upper
        if lm > top and limit:
            if data not in seen_data and lm > 0.0:
                data.energy *= top / lm
            rows.append((obj.name, kind, count, round(lm), round(top), 'LOWERED'))
            lm = top
        elif lm > top:
            rows.append((obj.name, kind, count, round(lm), round(top), 'OVER'))
        else:
            rows.append((obj.name, kind, count, round(lm), round(top), 'low' if lm < low else ''))
        seen_data.add(data)
        data['ne_lumens'] = float(lm)
        data['ne_lamp'] = str(kind)
    return rows
