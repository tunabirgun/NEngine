# SPDX-License-Identifier: GPL-3.0-or-later
"""Native materials for unlit artwork, weather and moving elements."""
import json
import math

import bpy
from mathutils import Matrix, Vector
import numpy as np

from .. import own
from .nodes import Graph, drive, image


def weighted_normals(obj, *, weight=50, keep_sharp=False):
    """Add or update a face-area Weighted Normal modifier placed after any bending modifier.

    Three.js weights smooth vertex normals by triangle area; Blender defaults to corner angles.
    Thin bevels, feathers, lapels and deforming meshes need face-area weighting after deformation.
    """
    if not obj or obj.type != 'MESH':
        return None
    name = 'Normals by face area'
    mod = obj.modifiers.get(name) or next((m for m in obj.modifiers if m.type == 'WEIGHTED_NORMAL'), None)
    if mod is None:
        mod = obj.modifiers.new(name, 'WEIGHTED_NORMAL')
    mod.mode = 'FACE_AREA'
    mod.weight = int(weight)
    mod.keep_sharp = bool(keep_sharp)
    # Keep the Weighted Normal modifier last (after MESH_CACHE / ARMATURE / DISPLACE / NODES).
    idx = obj.modifiers.find(mod.name)
    if idx >= 0 and idx < len(obj.modifiers) - 1:
        obj.modifiers.move(idx, len(obj.modifiers) - 1)
    return mod


def compute_smooth_loop_normals(verts, tris, crease_deg=42.0):
    """Compute area-weighted per-loop normals welded across UV seams and poles while keeping sharp creases.

    Fixes turned bodies (LatheGeometry, SphereGeometry, CylinderGeometry, TorusGeometry) whose
    duplicated seam/pole vertices otherwise produce dark seam lines and pole wedges in Blender.
    """
    n_tris = len(tris)
    if not n_tris:
        return np.zeros((0, 3), dtype=np.float32)
    v = np.asarray(verts, dtype=np.float64)
    t = np.asarray(tris, dtype=np.int32)
    e1 = v[t[:, 1]] - v[t[:, 0]]
    e2 = v[t[:, 2]] - v[t[:, 0]]
    fw = np.cross(e1, e2)
    flen = np.linalg.norm(fw, axis=1, keepdims=True)
    fn = np.divide(fw, np.maximum(flen, 1e-20))

    # Quantize positions to 0.01 mm as 12-byte 1D keys (10x faster than 2D np.unique(axis=0))
    # so UV seam pairs (phi=0 / 2*pi) and pole fans share one spatial cluster.
    q = np.ascontiguousarray(np.round(v * 1e5), dtype=np.int32)
    q1d = q.view(np.dtype((np.void, 12))).ravel()
    _, v_cid = np.unique(q1d, return_inverse=True)
    n_clusters = int(v_cid.max()) + 1

    l_verts = t.ravel()
    l_cid = v_cid[l_verts]
    l_tri = np.repeat(np.arange(n_tris, dtype=np.int32), 3)

    # Fast vectorized pass: area-weighted sum of all incident face vectors per spatial cluster.
    csum = np.zeros((n_clusters, 3), dtype=np.float64)
    np.add.at(csum, l_cid, fw[l_tri])
    clen = np.linalg.norm(csum, axis=1, keepdims=True)
    cmean = np.divide(csum, np.maximum(clen, 1e-20))

    cos_cut = math.cos(math.radians(float(crease_deg)))
    dots = np.einsum('ij,ij->i', fn[l_tri], cmean[l_cid])

    # Identify clusters containing a genuine sharp crease or degenerate mean (e.g. box corners,
    # cylinder cap rims, stepped lathe collars) and split ONLY those into smooth groups.
    bad_loop = (dots < cos_cut) | (clen[l_cid, 0] < 1e-18)
    out = cmean[l_cid].copy()

    if bad_loop.any():
        bad_cids = np.unique(l_cid[bad_loop])
        order = np.argsort(l_cid, kind='mergesort')
        sorted_cids = l_cid[order]
        starts = np.searchsorted(sorted_cids, bad_cids, side='left')
        ends = np.searchsorted(sorted_cids, bad_cids, side='right')

        for s, e in zip(starts, ends):
            g_loops = order[s:e]
            m = len(g_loops)
            if m < 2:
                out[g_loops] = fn[l_tri[g_loops]]
                continue
            g_tris = l_tri[g_loops]
            g_fn = fn[g_tris]
            g_fw = fw[g_tris]
            adj = (g_fn @ g_fn.T) >= cos_cut
            # Fast transitive case (99%+ of creased edges/caps): direct matrix multiply avoids BFS.
            adj_f = adj.astype(np.float64)
            if ((adj_f @ adj_f) > 0.5).all() or np.array_equal((adj_f @ adj_f) > 0.5, adj):
                vecs = adj_f @ g_fw
                lens = np.linalg.norm(vecs, axis=1, keepdims=True)
                ok = lens[:, 0] > 1e-20
                res = g_fn.copy()
                res[ok] = vecs[ok] / lens[ok]
                out[g_loops] = res
                continue
            visited = np.zeros(m, dtype=bool)
            for start_i in range(m):
                if visited[start_i]:
                    continue
                comp = [start_i]
                visited[start_i] = True
                head = 0
                while head < len(comp):
                    cur = comp[head]
                    head += 1
                    nbrs = np.flatnonzero(adj[cur] & ~visited)
                    if len(nbrs):
                        visited[nbrs] = True
                        comp.extend(nbrs.tolist())
                idx_c = np.asarray(comp, dtype=np.int32)
                vec = g_fw[idx_c].sum(axis=0)
                nrm_len = float(np.linalg.norm(vec))
                if nrm_len > 1e-20:
                    vec /= nrm_len
                else:
                    vec = g_fn[idx_c[0]]
                out[g_loops[idx_c]] = vec

    return np.ascontiguousarray(out, dtype=np.float32)


def order_glass(objects, camera, *, step=0.2, solid_materials=None):
    """Lock back-to-front draw order for nested or overlapping BLENDED glass panes in EEVEE.

    Shifts each object's local origin along the camera view axis while moving its mesh vertices
    equally in the opposite direction so world-space vertex positions move by 0.0 mm.
    Also disables transparency overlap on depth-writing transparent materials.
    """
    solid_set = set(solid_materials or ())
    for mat in bpy.data.materials:
        if mat in solid_set or (mat.get('transparent') and mat.get('depthWrite')):
            mat.use_transparency_overlap = False
    if not objects or camera is None:
        return []
    if bpy.context.view_layer:
        bpy.context.view_layer.update()
    back = camera.matrix_world.to_quaternion() @ Vector((0.0, 0.0, 1.0))
    ordered = []
    for idx, obj in enumerate(objects):
        if obj is None or obj.type != 'MESH':
            continue
        if obj.data.users > 1:
            obj.data = obj.data.copy()
        # Shift origins monotonically back-to-front: earlier objects in `objects` get farther origins.
        shift = obj.matrix_world.to_3x3().inverted() @ (back * float(step) * (idx - len(objects)))
        obj.data.transform(Matrix.Translation(-shift))
        obj.matrix_basis = obj.matrix_basis @ Matrix.Translation(shift)
        ordered.append(obj)
    if bpy.context.view_layer:
        bpy.context.view_layer.update()
    return ordered


def _rain_panes_group():
    """Shared node group for 3-layer animated falling rain droplets and trails on window panes."""
    existing = own.find(bpy.data.node_groups, 'NE_RainPanes')
    if existing is not None:
        return existing
    tree = bpy.data.node_groups.new('NE_RainPanes', 'ShaderNodeTree')
    for name, stype, default in (
        ('Pos', 'NodeSocketVector', (0.0, 0.0, 0.0)),
        ('Phase', 'NodeSocketFloat', 0.0),
        ('Amount', 'NodeSocketFloat', 0.0),
        ('Lightning', 'NodeSocketFloat', 0.0),
    ):
        s = tree.interface.new_socket(name=name, in_out='INPUT', socket_type=stype)
        s.default_value = default
    tree.interface.new_socket(name='Emission', in_out='OUTPUT', socket_type='NodeSocketShader')
    tree.interface.new_socket(name='Height', in_out='OUTPUT', socket_type='NodeSocketFloat')

    g = Graph(tree)
    m = g.math
    gi = g.node('NodeGroupInput').outputs
    px, py, z = g.split(gi['Pos'])
    # Combine world X and Y so falling droplets work on any vertical window orientation.
    x = m('ADD', px, py)
    clock = gi['Phase']
    total = 0.0
    for layer, (cell, spacing, runs, thick) in enumerate(((0.045, 0.9, 16, 1.0), (0.027, 0.55, 9, 0.7), (0.019, 0.33, 4, 0.5))):
        col = m('DIVIDE', x, cell)
        hashed = g.node('ShaderNodeTexWhiteNoise', {
            'Vector': g.xyz(m('FLOOR', col), layer * 7.0 + 0.5, 0.0),
        }, noise_dimensions='3D').outputs['Color']
        a, b, c = g.split(hashed)[:3]
        turns = m('ADD', runs, m('FLOOR', m('MULTIPLY', a, runs * 0.8)))
        behind = m('MULTIPLY', spacing, m('FRACT', m('ADD', m('DIVIDE', z, spacing),
                   m('ADD', b, m('MULTIPLY', turns, clock)))))
        way = m('MULTIPLY', 0.16, m('SINE', m('ADD', m('MULTIPLY', z, 21.0), m('MULTIPLY', c, 6.28))))
        off = m('ABSOLUTE', m('MULTIPLY', cell, m('SUBTRACT', m('FRACT', col), m('ADD', 0.5, way))))
        head = m('MULTIPLY',
                 m('MULTIPLY', 0.7, m('SUBTRACT', 1.0, g.node('ShaderNodeMapRange', {0: off, 1: 0.0005, 2: 0.0058}, interpolation_type='SMOOTHSTEP').outputs[0])),
                 m('SUBTRACT', 1.0, g.node('ShaderNodeMapRange', {0: behind, 1: 0.004, 2: 0.02}, interpolation_type='SMOOTHSTEP').outputs[0]))
        trail = m('MULTIPLY',
                  m('SUBTRACT', 1.0, g.node('ShaderNodeMapRange', {0: off, 1: 0.001, 2: 0.0045}, interpolation_type='SMOOTHSTEP').outputs[0]),
                  m('MULTIPLY', 0.3, m('EXPONENT', m('DIVIDE', behind, -0.12))))
        wet = m('LESS_THAN', c, 0.42)
        total = m('ADD', total, m('MULTIPLY', m('MULTIPLY', wet, thick), m('MAXIMUM', head, trail)))
    masked = m('MULTIPLY', total, gi['Amount'])
    level = m('MULTIPLY', masked, m('ADD', 0.10, m('MULTIPLY', 0.9, gi['Lightning'])))
    glow = g.node('ShaderNodeEmission', {0: (0.55, 0.72, 1.0, 1.0), 1: level}).outputs[0]
    g.node('NodeGroupOutput', {'Emission': glow, 'Height': masked})
    return own.stamp(tree)


def attach_rain_panes(mat, *, amount=0.0, lightning=0.0, frames=None, photometric=False):
    """Attach (idempotently) the shared `NE_RainPanes` animated raindrop & trail layer to a glass material."""
    if not mat or not mat.node_tree:
        return None
    tree = mat.node_tree
    existing = tree.nodes.get('NE_RainPanes')
    if existing is not None:
        val = tree.nodes.get('Rain on panes')
        if val is not None:
            val.outputs[0].default_value = float(amount)
        lit = tree.nodes.get('Lightning')
        if lit is not None:
            lit.outputs[0].default_value = float(lightning)
        return existing

    out = next((n for n in tree.nodes if n.type == 'OUTPUT_MATERIAL'), None)
    if out is None or not out.inputs['Surface'].is_linked:
        return None
    g = Graph(tree)
    coord = g.node('ShaderNodeNewGeometry').outputs['Position']
    clock = g.value('Share of the film', 0.0)
    span = frames
    if span is None:
        scene = bpy.context.scene
        span = max(1, (scene.frame_end - scene.frame_start + 1) if scene else 5340)
    drive(clock, f'frame/{int(span)}')
    amt = g.value('Rain on panes', float(amount))
    lit = g.value('Lightning', float(lightning))
    rain_node = g.node('ShaderNodeGroup', {
        'Pos': coord, 'Phase': clock, 'Amount': amt, 'Lightning': lit,
    }, node_tree=_rain_panes_group(), name='NE_RainPanes')

    emit_sock = rain_node.outputs['Emission']
    if photometric:
        # Scale display-unit drop sparkle into photometric watts/(sr*m^2) when used under apply_look().
        from . import LUMENS_PER_WATT
        scaled = g.node('ShaderNodeEmission', {
            0: (0.55, 0.72, 1.0, 1.0),
            1: g.math('DIVIDE', g.math('MULTIPLY', rain_node.outputs['Height'],
                      g.math('ADD', 0.14, g.math('MULTIPLY', 0.9, lit))), float(LUMENS_PER_WATT)),
        }).outputs[0]
        emit_sock = scaled

    surf_in = out.inputs['Surface']
    prev_sock = surf_in.links[0].from_socket
    both = g.node('ShaderNodeAddShader', {0: prev_sock, 1: emit_sock}).outputs[0]
    g.connect(both, surf_in)
    mat['ne_rain_pane'] = True
    return rain_node


def weather(g, shader, params):
    m, v = g.math, g.vec
    world = g.node('ShaderNodeNewGeometry').outputs
    pos = world['Position']
    up = g.split(world['Normal'])[2]
    z = g.split(pos)[2]
    wet, fill, snow, dust = (g.value(name, level) for name, level in
                            zip(('Wetness', 'Puddles', 'Snow', 'Dust'), params['state']))
    height, band = params['ground']
    ground = m('LESS_THAN', m('ABSOLUTE', m('SUBTRACT', z, height)), band)
    mask = m('MULTIPLY', ground, m('GREATER_THAN', up, 0.9))
    noise = g.node('ShaderNodeTexNoise', {0: pos, 'Scale': 4.5}).outputs[0]
    puddle = 0
    for x, y, rx, ry in params['puddles']:
        dist = v('LENGTH', v('MULTIPLY', v('SUBTRACT', pos, (x, -y, 0)), (1/rx, 1/ry, 0)))
        edge = m('ADD', dist, m('MULTIPLY', 0.16, m('SUBTRACT', noise, 0.5)))
        puddle = m('MAXIMUM', puddle, m('LESS_THAN', edge, fill))
    puddle = m('MULTIPLY', puddle, mask)
    base, rough = shader.inputs['Base Color'], shader.inputs['Roughness']
    r = source(rough)
    porous = m('MINIMUM', 1, m('MAXIMUM', 0, m('MULTIPLY', 2.5, m('SUBTRACT', r, 0.5))))
    wet = m('MULTIPLY', wet, m('ADD', 0.45, m('MULTIPLY', 0.55, m('MAXIMUM', up, 0))))
    color = v('SCALE', source(base), m('SUBTRACT', 1, m('MULTIPLY', m('MULTIPLY', wet, porous), 0.35)))
    color = v('SCALE', color, m('SUBTRACT', 1, m('MULTIPLY', puddle, 0.45)))
    for amount, tint in [(dust, 'dust'), (snow, 'snow')]:
        film = m('MULTIPLY', m('GREATER_THAN', up, 0.7), m('MAXIMUM', 0, m('SUBTRACT', amount, m('MULTIPLY', noise, 0.35))))
        color = g.node('ShaderNodeMixRGB', {0: film, 1: color, 2: (*params[tint], 1)}).outputs[0]
    g.connect(color, base)
    r = m('ADD', r, m('MULTIPLY', wet, m('SUBTRACT', m('ADD', 0.24, m('MULTIPLY', porous, 0.38)), r)))
    g.connect(m('ADD', r, m('MULTIPLY', puddle, m('SUBTRACT', 0.07, r))), rough)
    g.connect(m('MAXIMUM', puddle, m('MULTIPLY', wet, 0.32)), shader.inputs['Coat Weight'])
    g.connect(0.07, shader.inputs['Coat Roughness'])
    if params['sand']:
        dx, dy, period, strength = params['sand']
        phase = v('DOT_PRODUCT', pos, (dx * math.tau/period, -dy * math.tau/period, 0))
        tilt = m('SINE', m('ADD', phase, m('MULTIPLY', 4, noise)))
        bump = g.node('ShaderNodeBump', {'Height': tilt, 'Distance': 0.006, 'Strength': strength})
        g.connect(bump.outputs[0], shader.inputs['Normal'])


def source(socket):
    if socket.is_linked:
        return socket.links[0].from_socket
    value = socket.default_value
    return tuple(value)[:3] if socket.type == 'RGBA' else value


def emission(g, color, strength, alpha=1, additive=False):
    out = next(n for n in g.tree.nodes if n.type == 'OUTPUT_MATERIAL')
    emit = g.node('ShaderNodeEmission', {0: color, 1: strength}).outputs[0]
    if additive or alpha != 1:
        transparent = g.node('ShaderNodeBsdfTransparent').outputs[0]
        if additive:
            g.connect(g.math('MULTIPLY', strength, alpha), emit.node.inputs[1])
            emit = g.node('ShaderNodeAddShader', {0: transparent, 1: emit}).outputs[0]
        else:
            emit = g.node('ShaderNodeMixShader', {0: alpha, 1: transparent, 2: emit}).outputs[0]
    g.connect(emit, out.inputs['Surface'])
    out.location = emit.node.location.x + 250, emit.node.location.y
    return out


def marks(g, mat, shader, kind, watts):
    m, v = g.math, g.vec
    def attr(name, output='Fac'):
        return g.node('ShaderNodeAttribute', attribute_name=name).outputs[output]
    density = attr('Density')
    mat.surface_render_method = 'BLENDED'
    if kind == 'smokeSheet':
        edge = g.node('ShaderNodeLayerWeight', {'Blend': 0.5}).outputs['Facing']
        emission(g, tuple(shader.inputs['Base Color'].default_value), watts, m('MULTIPLY', density,
                 m('ADD', 0.3, m('MULTIPLY', 0.7, m('POWER', edge, 2)))))
        return
    uv = g.node('ShaderNodeTexCoord').outputs['UV']
    q = v('SUBTRACT', v('SCALE', uv, 2), (1, 1, 0))
    x, y, _ = g.split(q)
    radius = v('LENGTH', q)
    if kind == 'ring':
        diff = m('ABSOLUTE', m('SUBTRACT', m('MULTIPLY', radius, 1.2), 1))
        falloff = m('SUBTRACT', 1, m('DIVIDE', diff, m('MAXIMUM', attr('Profile'), 0.045)))
    elif kind in ('streak', 'slick'):
        falloff = m('MULTIPLY', m('SUBTRACT', 1, m('POWER', m('ABSOLUTE', x), 2)),
                    m('SUBTRACT', 1, m('POWER', m('ABSOLUTE', y), 2)))
        if kind == 'slick':
            falloff = m('POWER', falloff, 2)
    elif kind in ('disc', 'bead'):
        falloff = m('MINIMUM', 1, m('MULTIPLY', 4, m('SUBTRACT', 1, radius)))
    else:
        falloff = m('POWER', m('MAXIMUM', 0, m('SUBTRACT', 1, m('MULTIPLY', radius, radius))), 2)
    tint = attr('Tint', 'Vector')
    alpha = m('MULTIPLY', density, m('MAXIMUM', 0, falloff))
    if kind == 'smokeCloud':
        # Four warped density maps from the source atlas. Thin folds disappear first.
        cx, cy, thin = g.split(attr('Parcel', 'Vector'))
        u = m('ADD', m('MULTIPLY', 0.245, x), m('MULTIPLY_ADD', cx, 0.5, 0.25))
        w = m('ADD', m('MULTIPLY', 0.245, y), m('MULTIPLY_ADD', cy, -0.5, 0.75))
        tex = next(n for n in g.tree.nodes if n.type == 'TEX_IMAGE')
        g.connect(g.xyz(u, w, 0), tex.inputs['Vector'])
        d = tex.outputs['Alpha']
        fade = m('SUBTRACT', m('ADD', d, 0.12), m('MULTIPLY', thin, 0.5))
        amount = g.node('ShaderNodeMapRange', {0: fade, 2: 0.45}, interpolation_type='SMOOTHSTEP').outputs[0]
        alpha = m('MULTIPLY', density, m('MULTIPLY', d, amount))
    elif kind in ('puff', 'vapor', 'trainSmokePuff', 'trainSteamPuff'):
        # Distort each parcel in its own rotating frame. Vary the slice across the plume.
        seed = m('ADD', attr('Profile'), m('MULTIPLY', 3.2, density))
        noise = g.node('ShaderNodeTexNoise', {0: q, 'W': seed, 'Scale': 1.45, 'Detail': 3,
                       'Distortion': 0.6}, noise_dimensions='4D').outputs[0]
        gain = 1.9 if kind == 'puff' else 4.4
        billow = m('MAXIMUM', 0, m('MULTIPLY_ADD', m('SUBTRACT', noise, 0.5), gain, 1))
        alpha = m('MULTIPLY', alpha, billow)
    emission(g, tint, watts, alpha)


def water(g, shader, basin, watts):
    # A short capillary ripple rides the displaced mesh. Closed texture orbits
    # keep both position and velocity continuous when the scene repeats.
    m, v = g.math, g.vec
    geom = g.node('ShaderNodeNewGeometry').outputs
    loc = g.node('ShaderNodeTexCoord').outputs['Object']
    clock = g.value('Ripple phase')
    drive(clock, phase(0.45, per_second=True))
    drift = g.xyz(m('SINE', clock), m('COSINE', clock), 0)
    coords = v('ADD', v('MULTIPLY', loc, (1, 2.8, 0.5)), v('SCALE', drift, 0.025 if basin else 0.065))
    noise = g.node('ShaderNodeTexNoise', {0: coords, 'Scale': 14 if basin else 6,
                   'Detail': 2.5, 'Roughness': 0.48, 'Distortion': 0.28}).outputs[0]
    n = g.node('ShaderNodeBump', {'Height': noise, 'Distance': 0.003 if basin else 0.012,
               'Strength': 0.45, 'Normal': geom['Normal']}).outputs[0]
    r = v('REFLECT', v('SCALE', geom['Incoming'], -1), n)
    mirror = g.node('ShaderNodeFresnel', {'IOR': 1.333, 'Normal': n}).outputs[0]
    # The source sky is outside the crop. A broad sky and narrow bright strip
    # remain in the glossy reflection even in a room with no environment map.
    sun = v('DOT_PRODUCT', r, (-0.338, 0.847, 0.410))
    lobe = m('POWER', m('MAXIMUM', sun, 0), 440 if basin else 160)
    sky = v('ADD', (0.13, 0.24, 0.45), v('SCALE', (2.4, 3.1, 3.8), lobe))
    if basin:
        depth = g.split(loc)[2]
    else:
        bed = g.node('ShaderNodeAttribute', attribute_name='Water depth').outputs['Fac']
        depth = m('ADD', bed, g.split(loc)[2])
    thin = m('EXPONENT', m('MULTIPLY', -14 if basin else -1.6, m('MAXIMUM', 0, depth)))
    color = g.node('ShaderNodeMixRGB', {0: thin, 1: (0.008, 0.028, 0.047, 1),
                   2: (0.035, 0.14, 0.145, 1)}).outputs[0]
    s = shader.inputs
    g.connect(color, s['Base Color'])
    g.connect(n, s['Normal'])
    s['IOR'].default_value = 1.333
    s['Metallic'].default_value = 0
    s['Roughness'].default_value = 0.09 if basin else 0.12
    s['Transmission Weight'].default_value = 0.36
    g.connect(v('SCALE', sky, mirror), s['Emission Color'])
    s['Emission Strength'].default_value = watts


def special(mat, shader, record, view, kind, watts):
    g = Graph(mat.node_tree)
    m, v = g.math, g.vec
    base = shader.inputs['Base Color']
    if 'weather' in mat:
        weather(g, shader, json.loads(mat['weather']))
    if mat.get('linearMap'):
        for n in g.tree.nodes:
            if n.type == 'TEX_IMAGE' and n.label == 'BASE COLOR':
                n.image.colorspace_settings.name = 'Non-Color'
    # The fixture illuminates the room. Its diffuser and wax have their own glow.
    if mat.name.startswith(('oil_lamp_globe', 'chamber_wax')):
        globe = mat.name.startswith('oil_lamp_globe')
        edge = g.node('ShaderNodeLayerWeight', {'Blend': 0.5}).outputs['Facing']
        strength = m('SUBTRACT', 1, m('MULTIPLY', 0.85 if globe else 0.32, edge))
        light = g.node('ShaderNodeEmission', {0: (1, 0.32, 0.052, 1), 1: m('MULTIPLY', watts * 1.7, strength)})
        weight = 0.003 if globe else 0.23
        mix = g.node('ShaderNodeMixShader', {0: weight, 1: light.outputs[0], 2: shader.outputs[0]})
        out = next(n for n in g.tree.nodes if n.type == 'OUTPUT_MATERIAL')
        g.connect(mix.outputs[0], out.inputs['Surface'])
        out.location.x = mix.location.x + 230
    if mat.get('unlit'):
        color = source(base)
        if 'glazing' in record:
            w, h = record['dimensions']
            rgba = np.frombuffer(view(record['glazing']), '<f2').astype('f').reshape(h, w, 4)
            tex = g.node('ShaderNodeTexImage', image=image('Stained glazing', rgba), extension='EXTEND')
            color = v('MULTIPLY', color, tex.outputs[0])
        elif isinstance(color, tuple):
            color = (*color, 1)
        emission(g, color, watts, source(shader.inputs['Alpha']), mat.get('additive'))
    elif kind and kind not in ('flame', 'waves', 'transform', 'ripple'):
        marks(g, mat, shader, kind, watts)
    elif mat.get('effect') == 'gothic_storm_sky':
        uv = g.node('ShaderNodeTexCoord').outputs['UV']
        time = g.value('Storm phase')
        drive(time, phase(1))
        drift = g.xyz(m('SINE', time), 0, m('COSINE', time))
        noise = g.node('ShaderNodeTexNoise', {0: v('ADD', v('SCALE', uv, 3.5), drift), 'Scale': 1.5, 'Detail': 5})
        ramp = g.node('ShaderNodeValToRGB', {0: noise.outputs[0]})
        dark, light = ramp.color_ramp.elements
        dark.position, dark.color = 0.28, (0.004, 0.006, 0.013, 1)
        light.position, light.color = 0.73, (0.068, 0.098, 0.16, 1)
        emission(g, ramp.outputs[0], watts)
    elif mat.get('effect') == 'fallingSheet':
        uv = g.node('ShaderNodeTexCoord').outputs['UV']
        x, y, _ = g.split(uv)
        y = m('SUBTRACT', 1, y)
        time = g.value('Run')
        drive(time, phase(3.1, per_second=True))
        run = m('ADD', m('SUBTRACT', time, m('MULTIPLY', 3.1*math.tau, y)), m('MULTIPLY', 5, x))
        stripe = m('COSINE', m('MULTIPLY', 12, x))
        alpha = m('ADD', 0.28, m('ADD', m('MULTIPLY', 0.08, stripe), m('MULTIPLY', 0.07, m('SINE', run))))
        emission(g, tuple(base.default_value), watts, alpha)
    elif mat.get('effect') == 'waterSheet' or kind == 'ripple':
        water(g, shader, kind == 'ripple', watts)
        mat.use_raytrace_refraction = True
    elif mat.get('rim') or ('glass' in mat.name.lower() or 'chimney' in mat.name.lower()) and shader.inputs['Alpha'].default_value < 1:
        alpha = shader.inputs['Alpha']
        facing = g.node('ShaderNodeLayerWeight', {'Blend': 0.5}).outputs['Facing']
        weight = m('POWER', facing, 4)
        a = source(alpha)
        body = m('ADD', a, m('MULTIPLY', weight, m('SUBTRACT', mat.get('rim', 0.8), a)))
        glass = g.value('Real glass')
        g.connect(body, alpha)
        clear = g.node('ShaderNodeBsdfGlass', {'Color': (0.91, 0.96, 1, 1), 'Roughness': 0.04, 'IOR': 1.52})
        mixed = g.node('ShaderNodeMixShader', {0: glass, 1: shader.outputs[0], 2: clear.outputs[0]})
        output = next(n for n in g.tree.nodes if n.type == 'OUTPUT_MATERIAL')
        g.connect(mixed.outputs[0], output.inputs['Surface'])
        output.location.x = mixed.location.x + 230
        mat.use_raytrace_refraction = True


def phase(cycles, per_second=False):
    scene = bpy.context.scene
    period = scene.frame_end - scene.frame_start + 1
    if per_second:
        cycles = max(1, round(cycles * period * scene.render.fps_base / scene.render.fps))
    return f'2*pi*{cycles}*(frame-{scene.frame_start})/{period}'
