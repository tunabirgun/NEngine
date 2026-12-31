# SPDX-License-Identifier: GPL-3.0-or-later
"""Directional JONSWAP (Introduction to Physical Oceanography §16.4), FFT ocean
synthesis (Simulating Ocean Water, 2001) and isotropic LEAN mapping (I3D 2010).
"""
from math import ceil, cos, radians, sin, sqrt, tau
from tempfile import NamedTemporaryFile

import bpy
import numpy as np

from ..engine.kinematics.water_waves import GRAVITY as G, WATER_KINEMATIC_TENSION as T
from ..library.nodes import Graph, drive, image

# Metres per tile, wavelength interval, rotation, spread exponent, slope gain, pixel fade.
BANDS = ((173., 1.9, 60., 17., 9, 1.15, 1.2, 6.), (42., .47, 1.9, -31., 13, 1.35, .15, .6),
         (15.7, .17, .47, 49., 18, 1.9, .06, .16), (5.3, .07, .17, -8., 9, 7., .018, .05))


def jonswap(i, n, speed, toward, fetch, depth, swell, seed, fps, reflections=()):
    """Complex amplitudes, angular speeds and wave vectors on a rotated periodic grid."""
    side, low, high, angle, spread, gain, *_ = BANDS[i]
    freq = np.fft.fftfreq(n, side / (tau*n))
    u, v = np.meshgrid(freq, freq)
    k = np.maximum(np.hypot(u, v), 1e-9)
    length, th = tau/k, np.tanh(k*depth)
    w = np.sqrt((G*k + T*k**3)*th)
    group = ((G + 3*T*k*k)*th + (G*k + T*k**3)*depth*(1-th*th)) / (2*w)
    a = np.arctan2(v, u) + radians(angle)
    density = np.zeros_like(k)
    if speed >= .3:
        peak = 22*(G*G/(speed*fetch))**(1/3)
        sigma = np.where(w < peak, .07, .09)
        bump = np.exp(-.5*((w/peak-1)/sigma)**2)
        s = .076*(speed**2/(G*fetch))**.22 * G*G/w**5 * np.exp(-1.25*(peak/w)**4) * 3.3**bump
        direction = radians(toward-90)
        lobe = lambda b: (.5 + .5*np.cos(a-b))**spread
        back = sum(power for _, power in reflections) * (1. if i < 2 else .25)
        area = tau*np.mean(np.cos(freq*side/n/2)**(2*spread))
        bounced = sum(power*lobe(2*wall-direction) for wall, power in reflections)
        density = s*((1-back)*lobe(direction) + bounced*(1. if i < 2 else .25)) / area
    # Attenuate the short-period tail before sampling it at the shot's frame rate.
    band = (length >= low) & (length < high)
    energy = density*group/k * np.minimum(1., length/1.6)**.2 * np.minimum(1., length/.45)**1.3
    amplitude = (tau/side)*gain*np.sqrt(energy*band)*np.clip((tau*fps/w-3.)/6., 0., 1.)
    rng = np.random.default_rng([seed % 2**32, i])
    noise = lambda: rng.standard_normal(k.shape) + 1j*rng.standard_normal(k.shape)
    h = amplitude * noise()
    if i == 0 and swell and swell.height:
        if not low <= swell.wavelength <= high:
            raise ValueError('Give a swell wavelength from 1.9 to 60 metres')
        k0 = tau/swell.wavelength
        peak = sqrt((G*k0 + T*k0**3)*np.tanh(k0*depth))
        bell = np.exp(-.5*((w/peak-1)/.16)**2) * (.5+.5*np.cos(a-radians(swell.toward-90)))**8
        waves = noise()*np.sqrt(bell*band*group/k)
        h += waves*(swell.height/(sqrt(8.)*np.linalg.norm(waves)))  # Hs = 4 sigma, independent of wind gain.
    return h, w, u, v, k


def _atlas(i, n, count, fps, chop, loop, spectrum):
    """Packed, padded frames store sx, sy, sx²+sy² and height."""
    h, w, u, v, k = spectrum
    side, _, _, angle, *_ = BANDS[i]
    if loop:
        unit = tau*fps/count
        w = np.maximum(1., np.rint(w/unit))*unit
    c, s = cos(radians(angle)), sin(radians(angle))
    cols, pitch = ceil(sqrt(count)), n+2
    data = np.zeros((ceil(count/cols)*pitch, cols*pitch, 4 if not i else 3), 'f2')
    yy, xx = np.indices((n, n))
    inv = lambda f: np.fft.ifft2(f).real * n*n
    for frame in range(count):
        a = h*np.exp(-1j*w*frame/fps)
        x, y, z = inv(1j*u*a), inv(1j*v*a), inv(a)
        if chop:
            # Transform slopes by the inverse horizontal Jacobian, then
            # invert the particle map at the fixed texel positions.
            d = chop*a/k
            du, dv, cross = 1.-inv(u*u*d), 1.-inv(v*v*d), -inv(u*v*d)
            det = np.maximum(.25, du*dv-cross**2)
            x, y = (dv*x-cross*y)/det, (du*y-cross*x)/det
            soft = np.sqrt(1.+(x*x+y*y)/.36)
            f = np.stack((inv(1j*u*d), inv(1j*v*d), x/soft, y/soft, z), -1)
            tx, ty = xx, yy
            for _ in range(4):
                ix, iy = np.floor(tx).astype(int), np.floor(ty).astype(int)
                fx, fy = (tx-ix)[..., None], (ty-iy)[..., None]
                row = lambda j: (1-fx)*f[j%n, ix%n] + fx*f[j%n, (ix+1)%n]
                dx, dy, x, y, z = np.moveaxis((1-fy)*row(iy) + fy*row(iy+1), -1, 0)
                tx, ty = xx - dx*n/side, yy - dy*n/side
        rgba = np.stack((c*x-s*y, s*x+c*y, x*x+y*y, z)[:data.shape[2]], -1)
        r, b = (j*pitch for j in divmod(frame, cols))
        data[r:r+pitch, b:b+pitch] = np.pad(rgba, ((1, 1), (1, 1), (0, 0)), mode='wrap')
    # Blender packs generated floats as 32-bit. Use its bundled OpenEXR for actual HALF channels.
    import OpenEXR
    with NamedTemporaryFile(dir=bpy.app.tempdir, suffix='.exr', delete_on_close=False) as tmp:
        tmp.close()
        OpenEXR.File({}, {'RGB' if i else 'RGBA': np.ascontiguousarray(data[::-1])}).write(tmp.name)
        tex = bpy.data.images.load(tmp.name)
        tex.name, tex.alpha_mode, tex.colorspace_settings.name = f'Water band {i}', 'CHANNEL_PACKED', 'Non-Color'
        tex.pack()
        tex.packed_files[0].filepath = tex.filepath_raw = f'//{tex.name}.exr'
    return tex


def _read(g, i, tex, n, count, pos, frame, step, drift, mesh=False):
    """Identical bilinear lookup and subframe interpolation for geometry and shading."""
    m, v = g.math, g.vec
    side, _, _, turn, *_ = BANDS[i]
    pos = v('SUBTRACT', pos, v('SCALE', drift, frame))
    frame = m('DIVIDE', frame, step)
    rot = g.node('ShaderNodeVectorRotate', {0: pos, 'Angle': -radians(turn)}, rotation_type='Z_AXIS')
    uv = v('SCALE', v('FRACTION', v('SCALE', rot.outputs[0], 1./side)), n)
    local = v('ADD', uv if mesh else v('FLOOR', uv), (1.5,)*3)
    cols = ceil(sqrt(count))
    unit = (1./tex.size[0], 1./tex.size[1], 0.)
    mix = lambda a, b, f: g.node('ShaderNodeMix', {0: f, 4: a, 5: b}, data_type='VECTOR').outputs[1]
    if not mesh:
        x, y, _ = g.split(v('FRACTION', uv))
    def read(f):
        j = m('MODULO', f, count)
        cell = g.xyz(m('MODULO', j, cols), m('FLOOR', m('DIVIDE', j, cols)), 0.)
        p = v('ADD', v('SCALE', cell, n+2), local)
        if mesh:
            return g.node('GeometryNodeImageTexture', {0: tex, 1: v('MULTIPLY', p, unit)}).outputs['Alpha']
        # A wrapped UV derivative would select a coarse mip along every tile edge.
        def tap(dx, dy):
            at = v('MULTIPLY', v('ADD', p, (dx, dy, 0.)), unit)
            return g.node('ShaderNodeTexImage', {0: at}, image=tex, interpolation='Closest').outputs[0]
        return mix(mix(tap(0,0), tap(1,0), x), mix(tap(0,1), tap(1,1), x), y)
    j, f = m('FLOOR', frame), m('FRACT', frame)
    a, b = read(j), read(m('ADD', j, 1.))
    if mesh:
        return m('MULTIPLY_ADD', m('SUBTRACT', b, a), f, a)
    return mix(a, b, f)


def pixel_width(g, scene):
    """Metres on horizontal water per pixel. Follow resolution, percentage and lens edits."""
    size = g.value('Camera pixel scale')
    driver = size.driver_add('default_value').driver
    for name, prop in zip('xypabflwho', (
            'render.resolution_x', 'render.resolution_y', 'render.resolution_percentage',
            'render.pixel_aspect_x', 'render.pixel_aspect_y', 'camera.data.sensor_fit', 'camera.data.lens',
            'camera.data.sensor_width', 'camera.data.sensor_height', 'camera.data.ortho_scale')):
        var = driver.variables.new()
        var.name = name
        t = var.targets[0]
        t.id_type, t.id, t.data_path = 'SCENE', scene, prop
        t.use_fallback_value, t.fallback_value = True, 1.
    ortho = scene.camera and scene.camera.data.type == 'ORTHO'
    span = 'o' if ortho else '((h if f==2 else w)/l)'
    driver.expression = f'100*{span}/(p*(x if f==1 else y*b/a if f==2 else max(x,y*b/a)))+0*frame'
    m = g.math
    width = size if ortho else m('MULTIPLY', size, g.node('ShaderNodeCameraData').outputs['View Distance'])
    dip = m('ABSOLUTE', g.split(g.node('ShaderNodeNewGeometry').outputs['Incoming'])[2])
    pixel = m('DIVIDE', width, m('MAXIMUM', dip, .001))
    pixel.node.name = 'Water pixel metres'
    return pixel


def _gust(g, obj, wind, clock, start, seconds):
    """Sample once along the patch centreline. The front reaches each point
    after its projected distance divided by the engine's front speed.
    """
    field = wind.field
    centre = np.array(obj.location)
    delay = wind.direction / field.frontSpeed
    half = np.max(np.abs(np.array(obj.bound_box) @ delay))
    span = seconds + 2. * half
    n = min(16384, int(np.ceil(span * wind.fps)) + 1)
    times = wind.seconds(start) + np.linspace(-half, seconds + half, n)
    power = [field.sample(centre[0], 10., -centre[1], t).along / field.speed for t in times]
    rgba = np.ones((1, n, 4), 'f4')
    rgba[0, :, 0] = np.clip(power, 0., 2.)
    strip = image('Water gusts', rgba)
    pos = g.node('ShaderNodeNewGeometry').outputs['Position']
    lag = g.vec('DOT_PRODUCT', g.vec('SUBTRACT', pos, tuple(centre)), tuple(delay))
    time = g.math('ADD', g.math('SUBTRACT', clock, lag), half)
    u = g.math('MULTIPLY_ADD', time, (n - 1.) / (span * n), .5 / n)
    read = g.node('ShaderNodeTexImage', {0: g.xyz(u, .5, 0.)}, image=strip, extension='EXTEND')
    return g.math('MULTIPLY_ADD', g.split(read.outputs[0])[0], .35, .65)


def filter_slopes(scene, obj, start, seconds, fps, wind, params, chop, n, reflections, current, slicks, lee):
    """Only the longest band lifts the grid. The .16 roughness cap is an artistic
    choice for distant reflections. Uncapped slope variance can call for about .43.
    """
    g = Graph(obj.active_material.node_tree)
    m, v = g.math, g.vec
    pixel = pixel_width(g, scene)
    pos = g.node('ShaderNodeTexCoord').outputs['Object']
    frame = g.value('Water frame')
    last = seconds*fps
    drive(frame, f'min({float(last)},max(0,frame-({float(start)})))')
    drift = (current[0]/fps, current[1]/fps, 0.)
    gust = _gust(g, obj, wind, m('DIVIDE', frame, fps), start, seconds) if wind and wind.field.speed else 1.
    calm, bearing = 0., radians(90.-params[1])
    turn = lambda p, a: g.node('ShaderNodeVectorRotate', {0: p, 'Angle': a}, rotation_type='Z_AXIS').outputs[0]
    fade = lambda x, a, b, lo, hi: g.node('ShaderNodeMapRange', {0:x, 1:a, 2:b, 3:lo, 4:hi},
                                         interpolation_type='SMOOTHSTEP').outputs[0]
    if slicks:
        streak = turn(v('SUBTRACT', pos, v('SCALE', drift, frame)), bearing)
        p = v('ADD', v('MULTIPLY', streak, (1/70,1/11,0.)), g.xyz(0.,0.,m('MULTIPLY', frame, .012/fps)))
        noise = g.node('ShaderNodeTexNoise', {0:p, 'Scale':1., 'Detail':3.5, 'Distortion':.5}, name='Slicks')
        calm = fade(noise.outputs[0], .54, .68, 0., slicks)
    for boat, length, beam, _, height in lee:
        angle = g.value('Wind across hull')
        driver = angle.driver_add('default_value').driver
        yaw = driver.variables.new()
        yaw.type, yaw.name = 'TRANSFORMS', 'yaw'
        yaw.targets[0].id, yaw.targets[0].transform_type = boat, 'ROT_Z'
        driver.expression = f'yaw+({bearing})'
        p = g.node('ShaderNodeTexCoord', object=boat).outputs['Object']
        down, off, _ = g.split(turn(p, angle))
        half = m('ADD', *(m('MULTIPLY', d/2, m('ABSOLUTE', m(op,angle))) for d,op in ((beam,'SINE'),(length,'COSINE'))))
        strip = fade(m('DIVIDE', m('ABSOLUTE',off), half), .7, 1.12, .85, 0.)
        decay = m('EXPONENT', m('DIVIDE', m('MAXIMUM',down,0.), -8.*height))
        calm = m('MAXIMUM', calm, m('MULTIPLY', strip, m('MULTIPLY', decay, fade(down,0.,beam/3,0.,1.))))
    variance, slope = .0003, (0., 0., 0.)
    for i, (*_, low, high) in enumerate(BANDS):
        # Six samples per second give the swell 24 seconds at every tile size.
        step = max(1., fps/6.) if not i else 1.
        count = min(ceil(last/step)+1, (12-i)**2)
        spec = jonswap(i, n, *params, fps, reflections)
        if i == 0 and (params[0] >= .3 or (params[4] and params[4].height)) and np.linalg.norm(spec[0]) < 1e-8:
            raise ValueError('No resolvable swell. Supply a swell in the 1.9 to 60 metre band')
        tex = _atlas(i, n, count, fps/step, chop, (count-1)*step < last, spec)
        if i == 0:
            tree = bpy.data.node_groups.new('Water height', 'GeometryNodeTree')
            for d in ('INPUT', 'OUTPUT'):
                tree.interface.new_socket(name='Geometry', in_out=d, socket_type='NodeSocketGeometry')
            geo = Graph(tree)
            t = geo.math('SUBTRACT', geo.node('GeometryNodeInputSceneTime').outputs['Frame'], start)
            t = geo.math('MINIMUM', last, geo.math('MAXIMUM', t, 0.))
            z = _read(geo, i, tex, n, count, geo.node('GeometryNodeInputPosition').outputs[0], t, step, drift, True)
            gain = geo.node('GeometryNodeInputNamedAttribute', {'Name': 'Wave weight'}, data_type='FLOAT')
            offset = geo.xyz(0., 0., geo.math('MULTIPLY', z, gain.outputs[0]))
            surface = geo.node('GeometryNodeSetPosition', {0: geo.node('NodeGroupInput').outputs[0], 'Offset': offset})
            geo.node('NodeGroupOutput', {0: surface.outputs[0]})
            obj.modifiers.new('Waves', 'NODES').node_group = tree
        moments = _read(g, i, tex, n, count, pos, frame, step, drift)
        gain = fade(pixel, low, high, 1., 0.)
        scale = gust if i else 1.
        if i and (slicks or lee):
            scale = m('MULTIPLY', gust, m('MULTIPLY_ADD', calm, -(0.,.45,.8,.92)[i], 1.))
        resolved = v('SCALE', v('MULTIPLY', moments, (1., 1., 0.)), m('MULTIPLY', gain, scale))
        slope = v('ADD', slope, resolved)
        total = m('MULTIPLY', g.split(moments)[2], m('MULTIPLY', scale, scale))
        variance = m('ADD', variance, m('SUBTRACT', total, v('DOT_PRODUCT', resolved, resolved)))
    variance.node.name = 'Slope variance'
    local = v('NORMALIZE', v('SUBTRACT', (0., 0., 1.), slope))
    normal = g.node('ShaderNodeVectorTransform', {0: local}, vector_type='NORMAL',
                    convert_from='OBJECT', convert_to='WORLD', name='Filtered sea normal')
    bsdf = g.tree.nodes['Principled BSDF']
    g.connect(normal.outputs[0], bsdf.inputs['Normal'])
    rough = m('POWER', m('MULTIPLY', .69, m('MAXIMUM', variance, .0003)), .25)
    g.connect(m('MINIMUM', .16, rough), bsdf.inputs['Roughness'])
