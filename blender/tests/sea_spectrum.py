# SPDX-License-Identifier: GPL-3.0-or-later
"""Numerically exercise the connected water shader, including drivers and packed texels."""
from functools import lru_cache
from math import cos, radians, sin, tau
import operator
from types import SimpleNamespace

import bpy
from mathutils import Vector
import numpy as np

from nengine.scene import sea
from nengine.scene.rig import object_in
from nengine.scene.waves import BANDS, jonswap
from nengine.scene.wind import Wind


def rotate(p, a):
    x, y, z = p
    return np.array((x*cos(a) - y*sin(a), x*sin(a) + y*cos(a), z))


@lru_cache(maxsize=12)
def pixels(image):
    w, h = image.size
    a = np.empty((h, w, 4), 'f4')
    image.pixels.foreach_get(a.ravel())
    return a


def bilinear(tex, uv):
    h, w = tex.shape[:2]
    x, y = uv[:2] * (w, h) - .5
    a, b = int(np.floor(x)), int(np.floor(y))
    x, y = x-a, y-b
    def row(j):
        return tex[j % h, a % w, :3]*(1-x) + tex[j % h, (a+1) % w, :3]*x
    return row(b)*(1-y) + row(b+1)*y


def shader(tree, position, distance, dip, noise=.5):
    live = tree.evaluated_get(bpy.context.evaluated_depsgraph_get())
    ops = dict(ADD=operator.add, MULTIPLY=operator.mul, SCALE=operator.mul, DIVIDE=operator.truediv,
               SUBTRACT=operator.sub, POWER=operator.pow, MODULO=operator.mod, MINIMUM=min, MAXIMUM=max,
               FRACT=lambda x: x%1, FLOOR=np.floor, ABSOLUTE=abs, SINE=np.sin, COSINE=np.cos,
               SQRT=np.sqrt, EXPONENT=np.exp,
               MULTIPLY_ADD=lambda a, b, c: a*b+c, DOT_PRODUCT=np.dot, FRACTION=lambda x: x%1,
               NORMALIZE=lambda x: x/np.linalg.norm(x))

    def value(i):
        if i.is_linked:
            return read(i.links[0].from_socket)
        return np.asarray(i.default_value) if hasattr(i.default_value, '__len__') else i.default_value

    @lru_cache(None)
    def read(socket):
        node = socket.node
        k, inp = node.type, node.inputs
        if k == 'VALUE':
            return live.nodes[node.name].outputs[0].default_value
        if k == 'CAMERA':
            assert socket.name == 'View Distance'
            return distance
        if k == 'TEX_COORD':
            assert socket.name == 'Object'
            if node.object:
                return np.array(node.object.matrix_world.inverted() @ Vector(position))
            return np.asarray(position)
        if k == 'TEX_NOISE':
            return noise
        if k == 'NEW_GEOMETRY':
            return np.array((0., np.sqrt(1-dip*dip), dip)) if socket.name == 'Incoming' else np.array(position)
        if k == 'VECTOR_ROTATE':
            assert node.rotation_type == 'Z_AXIS'
            return rotate(value(inp[0]), value(inp['Angle']))
        if k == 'VECT_TRANSFORM':
            assert node.convert_to == 'WORLD' and node.convert_from == 'OBJECT'
            return value(inp[0])  # Unrotated test mesh.
        if k == 'TEX_IMAGE':
            tex, uv = pixels(node.image), value(inp[0])
            if node.interpolation == 'Closest':
                h, w = tex.shape[:2]
                return tex[int(uv[1]*h)%h, int(uv[0]*w)%w, :3].astype(float)
            return bilinear(tex, uv)
        if k == 'MIX' and node.data_type == 'VECTOR':
            f = value(inp[0])
            return (1.-f)*value(inp[4]) + f*value(inp[5])
        if k == 'COMBXYZ':
            return np.array([value(i) for i in inp])
        if k == 'SEPXYZ':
            return value(inp[0])['XYZ'.index(socket.name)]
        if k == 'MAP_RANGE':
            x, lo, hi, a, b = (value(inp[j]) for j in range(5))
            u = np.clip((x-lo)/(hi-lo), 0., 1.)
            return a + (b-a)*(u*u*(3.-2.*u) if node.interpolation_type == 'SMOOTHSTEP' else u)
        if k in ('MATH', 'VECT_MATH'):
            out = ops[node.operation](*(value(i) for i in inp if i.enabled))
            return np.clip(out, 0., 1.) if getattr(node, 'use_clamp', False) else out
        raise AssertionError(node.bl_idname)
    return read


def spectrum():
    # Compare the seeded slope power with its autocorrelation at non-zero lags.
    powers = []
    for i, (side, low, high, *_) in enumerate(BANDS):
        args = (i, 256, 5.2, 282., 4000., 20., None, 1)
        h, w, u, v, k = jonswap(*args, 24.)
        assert np.array_equal(h, jonswap(*args, 24.)[0])
        assert not np.array_equal(h, jonswap(*args[:-1], 8, 24.)[0])
        assert not jonswap(i, 256, 0., 282., 4000., 20., None, 1, 24.)[0].any()
        assert np.allclose(w**2, (9.81*k + 7.28e-5*k**3)*np.tanh(k*20.))
        p = abs(h*k)**2
        # Compare like wavelengths. Exclude swell beyond 12 m and the short
        # capillary tail, which would otherwise inflate the participation count.
        mask = (p > p.max()*1e-5) & (tau/k >= .17) & (tau/k < 12.)
        powers.append(p*mask)
        assert np.all((p == 0) | ((tau/k >= low) & (tau/k < high)))
        if i == 2:
            t = np.fft.fftfreq(256)*side
            dist = np.hypot(t, t[:, None])
            score = np.fft.fft2(p).real[(dist >= 4) & (dist <= 12)].max()/p.sum()
            assert score < .14 and np.count_nonzero(p) > 10000, score
        if i == 3:
            unfiltered = jonswap(*args, 240.)[0]
            band = (tau/k > .10) & (tau/k < .14)
            gain = np.linalg.norm(h[band])/np.linalg.norm(unfiltered[band])
            assert .4 < gain < .75, gain
    n = np.sum(powers)**2 / np.sum(np.square(powers))
    assert n > 3100, n
    print('PASS effective waves %.1f, mid-band peak similarity %.4f, short-period gain %.3f' % (n, score, gain))


def directions():
    swell = SimpleNamespace(height=.13, wavelength=10., toward=205.)
    for swell.wavelength in (2., 10., 30., 60.):
        h = jonswap(0, 192, 0., 0., 4000., 20., swell, 1, 24.)[0]
        assert abs(np.linalg.norm(h)*np.sqrt(8.) - swell.height) < 1e-6
    args = (0, 192, 5.2, 45., 4000., 20., None, 1, 24.)
    h, _, u, v, _ = jonswap(*args)
    angle = np.arctan2(v,u)+radians(BANDS[0][3])
    def share(h, heading):
        return np.linalg.norm(h[np.cos(angle-radians(heading-90))>.82])**2/np.linalg.norm(h)**2
    assert share(h, 135.) < .03
    for wall, reflected in ((0.,135.), (90.,315.), (35.,205.)):
        bounced = jonswap(*args, ((radians(wall), .9),))[0]
        assert share(bounced, reflected) > .66
    print('PASS independent swell height, open water and oriented wall reflection')


def shelter(scene):
    wall = object_in(scene.collection, 'Wall', None)
    boat = object_in(scene.collection, 'Windbreak', None)
    boat.location.xy = (2., 1.)
    cfg = dict(spectrum='jonswap', wind=5.2, toward=90., fetch=4000., depth=20., swell=False,
               choppiness=0., current=(.1,0.), resolution=32, seconds=.25, tile_size=192,
               start=1, reflection=.6, walls=[(wall,30.)], slicks=.7, hulls=[(boat,6.,2.,0.,1.2)])
    a = sea.bake_sea(**cfg)
    wall.rotation_euler.z = radians(90.)
    b = sea.bake_sea(**cfg)
    def tile(w):
        return next(n.image for n in w.active_material.node_tree.nodes if n.type == 'TEX_IMAGE')
    assert not np.array_equal(pixels(tile(a)),pixels(tile(b))) and a['nengine_hash'] != b['nengine_hash']
    scene.frame_set(1)
    tree = a.active_material.node_tree
    var = tree.nodes['Slope variance'].outputs[0]
    streak = tree.nodes['Slicks'].inputs[0].links[0].from_socket
    def variance(x, y, noise=.25):
        return shader(tree,(x,y,0.),800.,.01,noise)(var)
    point = (4.,3.,0.)
    calm = variance(-4.,-3.,.8)
    assert calm < variance(-4.,-3.)  # The same waves inside and outside a slick.
    uv = shader(tree,point,20.,.4)(streak)
    assert np.allclose(uv, (4./70.,3./11.,0.))
    lee = variance(*point[:2])
    boat.rotation_euler.z = radians(90.)
    bpy.context.view_layer.update()
    assert lee < variance(*point[:2])  # The beam now shelters a narrower strip.
    downstream = variance(5.,1.)
    boat.location.x = 7.
    bpy.context.view_layer.update()
    assert downstream < variance(5.,1.)
    scene.frame_set(7)
    moved = shader(tree,point,20.,.4)(streak)
    assert np.allclose(moved-uv, (-.025/70.,0.,.003))
    print('PASS drifting slicks, moving and rotating hull shelter, wall orientation')


def wave_sum(spec, t, p):
    """Direct Fourier sums on four grid corners, independent of FFT, atlas and node UVs."""
    total = np.zeros(4)
    for (h, w, u, v, _), (side, _, _, turn, *_) in zip(spec, BANDS):
        n = len(h)
        x, y, _ = rotate(p, -radians(turn))*n/side
        for a in (np.floor(x), np.floor(x)+1):
            for b in (np.floor(y), np.floor(y)+1):
                weight = (1.-abs(x-a))*(1.-abs(y-b))
                h0 = h*np.exp(1j*((u*a + v*b)*side/n-w*t))
                sx, sy = -np.sum(u*h0.imag), -np.sum(v*h0.imag)
                z = np.sum(h0.real) if side == BANDS[0][0] else 0.
                sample = [*rotate((sx, sy, z), radians(turn)), sx*sx+sy*sy]
                total += weight*np.array(sample, 'f2').astype(float)
    return total


def footprint(scene, tree, f):
    scene.frame_set(f)
    cam = scene.camera
    # Ground distance between the two rays half a pixel either side of the optical axis.
    frustum = cam.data.view_frame(scene=scene)
    step = np.ptp([p.y for p in frustum])*100/scene.render.resolution_percentage/scene.render.resolution_y
    def ground(offset):
        ray = cam.matrix_world.to_3x3() @ Vector((0., offset*step, frustum[0].z))
        return np.array(ray, float)*(-cam.location.z/ray.z)
    actual = np.linalg.norm(ground(.5)-ground(-.5))
    t = np.linalg.norm(ground(0.))
    read = shader(tree, (0., 0., 0.), t, cam.location.z/t)
    size = read(tree.nodes['Water pixel metres'].outputs[0])
    assert abs(size/actual-1.) < .001, ('projected width', size, actual)
    return size


def filtered(scene):
    camera = bpy.data.cameras.new('Projection')
    scene.camera = cam = object_in(scene.collection, 'Projection', camera)
    cam.location.z, cam.rotation_euler.x = 27., radians(73.)
    camera.sensor_fit = 'VERTICAL'
    camera.angle_y = 2*np.arctan(65/89)
    r = scene.render
    r.resolution_x, r.resolution_y, r.resolution_percentage = 2880, 3840, 25
    cfg = dict(wind=5.2, toward=282., depth=20., fetch=4000., spectrum='jonswap', seed=1, swell=False,
               start=1, seconds=.5, choppiness=0., width=14000., length=14000., resolution=128)
    water = sea.bake_sea(**cfg)
    tree = water.active_material.node_tree
    vertices = np.array([v.co for v in water.data.vertices])
    assert np.allclose(np.max(abs(vertices), axis=0), (7000., 7000., 0.))
    assert np.min(np.diff(np.unique(vertices[:, 0]))) <= .5
    # A flat horizon cell is visible water but cannot support an animated boat.
    marker = object_in(scene.collection, 'Distant marker', None)
    sea.float_on(marker, water)
    marker.location.x = 250.
    assert sea.sea_surface(water, 250., 0.)[0] == 0.
    assert sea.check_floats(water, [1]) == [(marker.name, 1)]
    marker.location.x = .25
    assert not sea.check_floats(water, [1])
    taps = [n for n in tree.nodes if n.type == 'TEX_IMAGE']
    assert len(taps) == 32 and all(n.interpolation == 'Closest' for n in taps), 'mip seam'
    bands = {n.image for n in taps}
    assert len(bands) == 4 and all(im.packed_file for im in bands)
    for im in bands:
        # The EXR header must specify HALF channel type (1), even when Blender decodes to float.
        header = im.packed_file.data[:180]
        assert b'channels\0chlist\0' in header and im.use_half_precision
        assert all(bytes((code,0,1,0,0,0)) in header for code in b'RGB')
    large = footprint(scene, tree, 1)
    r.resolution_percentage = 100
    camera.keyframe_insert('lens', frame=1)
    camera.lens *= 2.
    camera.keyframe_insert('lens', frame=10)
    full = footprint(scene, tree, 1)
    tele = footprint(scene, tree, 10)
    assert np.allclose((large/full, full/tele), (4., 2.), rtol=1e-5)
    assert abs(full*np.sin(radians(17))**2/27.-.00038038) < 2e-8
    spec = [jonswap(i, 256, 5.2, 282., 4000., 20., None, 1, 24.) for i in range(4)]
    b = tree.nodes['Principled BSDF']
    normal = b.inputs['Normal'].links[0].from_socket
    roughness = b.inputs['Roughness'].links[0].from_socket
    for f in (1, 9):
        scene.frame_set(f)
        t = (f-1)/24.
        drift = np.array([sin(radians(282.)), -cos(radians(282.)), 0.])*5.2*.02*t
        for p in ((0., 0., 0.), (.5, -1., 0.)):
            sx, sy, z, square = wave_sum(spec, t, np.array(p)-drift)
            read = shader(tree, p, 1., 1.)
            actual = read(normal)
            target = np.array((-sx, -sy, 1.))
            assert np.allclose(actual, target/np.linalg.norm(target), atol=2e-5), ('wave sum', actual, target)
            assert abs(z - sea.sea_surface(water, *p[:2])[0]) < 4e-6  # Single-precision atlas coordinates.
            far = shader(tree, p, 1500., .02)
            assert np.allclose(far(normal), (0., 0., 1.), atol=1e-6), 'unfiltered long waves'
            seen = far(tree.nodes['Slope variance'].outputs[0])
            assert abs(seen-(.0003+square)) < 1e-5, ('slope squares', seen, square)
            assert .12 <= far(roughness) <= .16001
    # Cross a wrapped X and Y boundary, not just the centre of a tile.
    scene.frame_set(1)
    for sign in (-1., 1.):
        p = rotate((5.3+sign*.003, -sign*.005, 0.), radians(-8.))
        x, y, _, _ = wave_sum(spec, 0., p)
        target = np.array((-x, -y, 1.))
        actual = shader(tree, p, 1., 1.)(normal)
        assert np.allclose(actual, target/np.linalg.norm(target), atol=2e-5), ('tile border', actual, target)
    assert np.ptp([sea.sea_surface(water, .3, .25, f)[0] for f in range(1,14)]) > .02
    sea.trails(water, sea.horizon_profile([(.5, (1., .75, .2), 7.)], width=64))
    assert 'Water Trail Seconds' not in tree.nodes
    assert any(link.to_node.type == 'VECT_TRANSFORM' and link.to_node.convert_to == 'CAMERA'
               for link in tree.nodes['Filtered sea normal'].outputs[0].links)
    print('PASS coverage, projection at 25%, 100% and animated lens, near and far normal')
    pixels.cache_clear()


def looped(scene):
    """Cross the 24 s boundary mid-shot and compare the actual mesh with independent wave sums."""
    args = (5.2, 282., 4000., 20., None, 1)
    w = sea.bake_sea(spectrum='jonswap', wind=args[0], toward=args[1], fetch=args[2], depth=args[3],
                     start=1, seconds=25., resolution=32, tile_size=192, choppiness=0., swell=False,
                     current=(.09,.012))
    h, omega, u, v, k = jonswap(0, 192, *args, 24.)
    rounded = np.rint(omega*24./tau)*tau/24.
    assert np.linalg.norm(h*(rounded/omega-1.))/np.linalg.norm(h) < .03
    def expected(sample, p):
        return wave_sum([(h,rounded,u,v,k)], sample/6., p)[2]
    z = {}
    for f in (1, 145, 573, 575, 576, 577, 578, 579, 581, 601):
        p = -np.array((.09,.012,0.))*(f-1)/24.
        a, t = divmod(f-1, 4)
        target = expected(a,p)*(1.-t/4.) + expected(a+1,p)*t/4.
        z[f] = sea.sea_surface(w, 0., 0., f)[0]
        assert abs(target-z[f]) < 1e-5, ('loop boundary', f, target, z[f])
    assert abs(z[1]-z[145]) > .001 and abs(z[1]-z[577]) > .001
    tree = w.active_material.node_tree
    images = {n.image for n in tree.nodes if n.type == 'TEX_IMAGE'}
    assert sorted(im.size[0] for im in images) == [194*i for i in range(9,13)]
    print('PASS 25 s shot, four-frame height interpolation, loop boundary and current')
