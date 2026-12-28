# SPDX-License-Identifier: GPL-3.0-or-later
"""Reusable procedural timber material driven by per-board mesh attributes."""
import bpy
import numpy as np

from ..library.nodes import Graph


def _mix_f(g, factor, a, b):
    return g.node('ShaderNodeMix', {0: factor, 2: a, 3: b},
                  data_type='FLOAT', clamp_factor=True).outputs[0]


def _mix_vec(g, factor, a, b):
    return g.node('ShaderNodeMix', {0: factor, 4: a, 5: b},
                  data_type='VECTOR', clamp_factor=True).outputs[1]


def _ramp(g, value, lo, hi, out_lo=0.0, out_hi=1.0, smooth=True):
    mode = 'SMOOTHSTEP' if smooth else 'LINEAR'
    return g.node('ShaderNodeMapRange', {0: value, 1: lo, 2: hi, 3: out_lo, 4: out_hi},
                  interpolation_type=mode, clamp=True).outputs[0]


def timber_material(name='Timber', colour=(0.072, 0.043, 0.028), wear=0.0):
    """Build one procedural timber material reading board axis, offset and tone."""
    mat = bpy.data.materials.new(name)
    mat['ne_surface'] = 'timber'
    bsdf = mat.node_tree.nodes['Principled BSDF']
    g = Graph(mat.node_tree)
    m, v = g.math, g.vec

    def attr(attr_name, output):
        return g.node('ShaderNodeAttribute', attribute_name=attr_name).outputs[output]

    wear_val = g.value('Wear', wear)
    pos = g.node('ShaderNodeTexCoord').outputs['Object']
    n_world = g.node('ShaderNodeNewGeometry').outputs['Normal']
    n_obj = g.node('ShaderNodeVectorTransform', {0: n_world},
                   vector_type='VECTOR', convert_from='WORLD', convert_to='OBJECT').outputs[0]

    # Per-board grain axis (defaults to Z-up when the mesh carries no attribute).
    raw_axis = attr('timber_axis', 'Vector')
    axis = v('NORMALIZE', v('ADD', raw_axis, v('SCALE', (0.0, 0.0, 1.0),
             m('LESS_THAN', v('LENGTH', raw_axis), 0.01))))
    offset = attr('timber_offset', 'Vector')
    raw_tone = attr('timber_tone', 'Fac')
    tone = m('ADD', raw_tone, m('LESS_THAN', raw_tone, 0.001))

    # Decompose object-space metres into along-grain scalar and cross-section vector.
    p = v('ADD', pos, offset)
    along = v('DOT_PRODUCT', p, axis)
    across = v('SUBTRACT', p, v('SCALE', axis, along))

    # End grain where the surface normal aligns with the board's grain axis.
    end_dot = m('ABSOLUTE', v('DOT_PRODUCT', v('NORMALIZE', n_obj), axis))
    end_mask = _ramp(g, end_dot, 0.55, 0.88)

    # Silky multi-scale longitudinal wood fibres (main figure along each board).
    fibre_p = v('ADD', across, v('SCALE', axis, m('MULTIPLY', along, 0.038)))
    fibre_broad = g.node('ShaderNodeTexNoise', {
        'Vector': fibre_p, 'Scale': 14.0, 'Detail': 4.0, 'Roughness': 0.58, 'Distortion': 0.25,
    }).outputs['Fac']
    fibre_med = g.node('ShaderNodeTexNoise', {
        'Vector': fibre_p, 'Scale': 42.0, 'Detail': 6.0, 'Roughness': 0.64, 'Distortion': 0.14,
    }).outputs['Fac']
    fibre_fine = g.node('ShaderNodeTexNoise', {
        'Vector': v('ADD', across, v('SCALE', axis, m('MULTIPLY', along, 0.025))),
        'Scale': 115.0, 'Detail': 4.0, 'Roughness': 0.60,
    }).outputs['Fac']

    # Restrained organic cathedral figure (modulated so it never looks striped).
    wander_p = v('ADD', across, v('SCALE', axis, m('MULTIPLY', along, 0.12)))
    macro = g.node('ShaderNodeTexNoise', {
        'Vector': wander_p, 'Scale': 3.2, 'Detail': 3.0, 'Roughness': 0.55,
    }).outputs['Fac']
    warp = m('SUBTRACT', macro, 0.5)
    ring_p = v('ADD', across, v('SCALE', axis, m('MULTIPLY', along, 0.08)))
    ring_wave = g.node('ShaderNodeTexWave', {
        'Vector': ring_p, 'Scale': 10.5, 'Distortion': 7.5, 'Detail': 3.5, 'Detail Scale': 1.4,
    }, wave_type='RINGS', rings_direction='SPHERICAL', wave_profile='SIN').outputs['Fac']
    ring_long = m('MULTIPLY', ring_wave, m('MULTIPLY_ADD', macro, 0.65, 0.25))

    # Cut end grain: fine natural 2-3 mm growth rings and subtle cross-cut pores (restrained on crowns).
    end_rings = g.node('ShaderNodeTexWave', {
        'Vector': v('ADD', across, (0.04, 0.03, 0.02)), 'Scale': 38.0,
        'Distortion': 2.2, 'Detail': 2.5, 'Detail Scale': 1.3,
    }, wave_type='RINGS', rings_direction='SPHERICAL', wave_profile='SIN').outputs['Fac']
    end_cells = g.node('ShaderNodeTexNoise', {
        'Vector': across, 'Scale': 165.0, 'Detail': 3.0, 'Roughness': 0.60,
    }).outputs['Fac']

    # Fine open vessel pores: longitudinal dashes on long grain, cross-cut pits on end grain.
    pore_long_p = v('ADD', across, v('SCALE', axis, m('MULTIPLY', along, 0.09)))
    pore_long = _ramp(g, g.node('ShaderNodeTexNoise', {
        'Vector': pore_long_p, 'Scale': 135.0, 'Detail': 2.0,
    }).outputs['Fac'], 0.66, 0.85)
    pore_end = _ramp(g, end_cells, 0.56, 0.82)
    pores = _mix_f(g, end_mask, pore_long, pore_end)

    # Blend long-grain fibres + soft figure vs restrained end-grain rings + cross-cut cells.
    long_mix = m('ADD', m('MULTIPLY', fibre_broad, 0.28),
                 m('ADD', m('MULTIPLY', fibre_med, 0.36),
                   m('ADD', m('MULTIPLY', fibre_fine, 0.22), m('MULTIPLY', ring_long, 0.14))))
    end_mix = m('ADD', 0.28, m('ADD', m('MULTIPLY', end_rings, 0.24), m('MULTIPLY', end_cells, 0.22)))
    grain = _mix_f(g, end_mask, long_mix, end_mix)
    grain = _ramp(g, m('ADD', grain, m('MULTIPLY', warp, 0.24)), 0.23, 0.77)

    # Rich warm earlywood to deep latewood figure; wear softens figure contrast.
    early = _mix_vec(g, wear_val, (1.26, 1.18, 1.07), (1.15, 1.11, 1.05))
    late = _mix_vec(g, wear_val, (0.50, 0.42, 0.35), (0.64, 0.58, 0.52))
    wood_rgb = _mix_vec(g, grain, late, early)

    # Darken open pores, subtle end-grain stain absorption and shelf/corner recesses via AO.
    pore_shade = m('SUBTRACT', 1.0, m('MULTIPLY', pores, 0.38))
    end_shade = m('SUBTRACT', 1.0, m('MULTIPLY', end_mask, 0.16))
    ao = g.node('ShaderNodeAmbientOcclusion', {'Distance': 0.16},
                samples=16, inside=False, only_local=False).outputs['AO']
    recess = _ramp(g, m('POWER', ao, 1.65), 0.0, 1.0, 0.24, 1.0, smooth=False)
    scale = m('MULTIPLY', tone, m('MULTIPLY', m('MULTIPLY', pore_shade, end_shade), recess))
    factor = v('SCALE', wood_rgb, scale)

    # Final multiply node keeps inputs[0] unlinked for colour edits and signature checks.
    tint = g.node('ShaderNodeVectorMath', {1: factor}, operation='MULTIPLY', name='Timber')
    g.connect(tint.outputs[0], bsdf.inputs['Base Color'])

    # Satin cabinet polish on rubbed long grain; rougher pores, end grain, plinth and wear.
    plinth_mask = _ramp(g, tone, 0.28, 0.55)
    base_rough = m('MULTIPLY_ADD', wear_val, 0.40, 0.36)
    rough = m('ADD', base_rough, m('ADD', m('MULTIPLY', pores, 0.16),
              m('ADD', m('MULTIPLY', end_mask, 0.26),
                m('MULTIPLY', m('SUBTRACT', 1.0, plinth_mask), 0.28))))
    rough = m('ADD', rough, m('MULTIPLY', m('SUBTRACT', 0.5, grain), 0.10))
    g.connect(_ramp(g, rough, 0.18, 0.94, 0.18, 0.94, smooth=False), bsdf.inputs['Roughness'])

    # Hand-rubbed wax/varnish sheen on polished timber, reduced on end grain, plinth and wear.
    polish = m('MULTIPLY', m('MULTIPLY', m('SUBTRACT', 1.0, wear_val),
               m('SUBTRACT', 1.0, end_mask)), plinth_mask)
    g.connect(m('MULTIPLY', polish, 0.28), bsdf.inputs['Coat Weight'])
    g.connect(m('MULTIPLY_ADD', wear_val, 0.28, 0.17), bsdf.inputs['Coat Roughness'])
    bsdf.inputs['Specular IOR Level'].default_value = 0.5

    # Tactile micro-relief from fine fibres, end cells and open pores (filtered against motion shimmer).
    long_h = m('SUBTRACT', m('ADD', m('MULTIPLY', fibre_fine, 0.40), m('MULTIPLY', fibre_med, 0.22)),
               m('MULTIPLY', pores, 0.48))
    end_h = m('SUBTRACT', m('MULTIPLY', end_rings, 0.16), m('MULTIPLY', pore_end, 0.34))
    bump = g.node('ShaderNodeBump', {
        'Height': _mix_f(g, end_mask, long_h, end_h), 'Distance': 0.0012,
        'Filter Width': 1.4,
        'Strength': m('MULTIPLY_ADD', wear_val, -0.04, 0.13),
    })
    g.connect(bump.outputs[0], bsdf.inputs['Normal'])

    update_timber(mat, colour, wear)
    return mat


def update_timber(mat, colour, wear):
    """Apply user colour and wear (0..1) without rebuilding the node graph."""
    fade = max(0.0, min(1.0, float(wear)))
    # Warm aged fade keeps dark timber warm instead of washing it to cool grey.
    warm = (0.045, 0.032, 0.020)
    base = tuple(min(1.0, c * (1.0 - 0.24 * fade) + fade * w) for c, w in zip(colour, warm))
    mat.diffuse_color = (*base, 1.0)
    nodes = mat.node_tree.nodes
    nodes['Timber'].inputs[0].default_value = base
    nodes['Wear'].outputs[0].default_value = fade
    rough = 0.40 + fade * 0.44
    mat.roughness = nodes['Principled BSDF'].inputs['Roughness'].default_value = rough


def tag_boards(mesh, axes, offsets, tones):
    """Store per-board grain direction, offset and tone on mesh vertices."""
    for name, kind, values in (
        ('timber_axis', 'FLOAT_VECTOR', axes),
        ('timber_offset', 'FLOAT_VECTOR', offsets),
        ('timber_tone', 'FLOAT', tones),
    ):
        attr = mesh.attributes.get(name) or mesh.attributes.new(name, kind, 'POINT')
        field = 'vector' if kind == 'FLOAT_VECTOR' else 'value'
        attr.data.foreach_set(field, np.asarray(values, dtype=np.float32).ravel())
