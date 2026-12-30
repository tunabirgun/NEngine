# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/atlas.js. Do not edit.
"""NEngine Sheet Atlas

One texture and three materials for a whole street of painted things.
"""
import math
from ...js import (Map, Obj, RangeError, Set, Uint8Array, assign, at as js_at, default, div, fields, fixed, fold, get,
    irange, iround, join, merge, nil, power, rem, same, sign, sort, take, text, truthy, undefined)
from ...core import three as T
from .raster import Sheet, rgb, hex

GUTTER = 6

def createSheetAtlas(K, opts=undefined):
    """Collects painted faces and flat colours of any number of objects into one texture.

      const atlas = createSheetAtlas(K);
      createSign(K, wall, { variant: 'tin_board', text: 'Bakery', atlas });
      atlas.finish(wall);

    Everything drawn through one atlas shares three materials: matte, metal and decal. `finish(...roots)`
    paints the texture, sets the UVs and merges the static pieces under each root; call it once, last.
    """
    opts = default(opts, Obj())
    width = opts.width
    if width is undefined:
        width = 2048
    atlas = Obj(owner=None)
    regions = []
    swatches = Map()
    bound = []
    map = T.DataTexture(Uint8Array(4), 1, 1, T.RGBAFormat)
    assign(map, Obj(colorSpace=T.SRGBColorSpace, magFilter=T.LinearFilter, minFilter=T.LinearMipmapLinearFilter,
        generateMipmaps=True, anisotropy=8))
    opt = Obj(map=map, unique=True)
    mats = Obj(matte=K.mat("#FFFFFF", 0.82, 0.02, merge(opt, name="sheet.matte")), metal=K.mat("#FFFFFF", 0.46, 0.42,
        merge(opt, name="sheet.metal")), decal=K.mat("#FFFFFF", 0.88, 0.0, merge(opt, name="sheet.decal",
        transparent=True, depthWrite=False, polygonOffset=True, polygonOffsetFactor=-2, polygonOffsetUnits=-4)))

    def face(w, h=undefined, paint=undefined, opts=undefined, *_):
        """Registers a painted face of w x h metres. paint(sheet) runs in finish()."""
        opts = default(opts, Obj())
        ppm = opts.ppm
        if ppm is undefined:
            ppm = 300
        r = Obj(w=w, h=h, ppm=ppm, paint=paint, owner=atlas.owner)
        regions.append(r)
        return r

    def swatch(colour, *_):
        c = colour.lower() if isinstance(colour, str) else hex(colour)
        if not swatches.has(c):
            swatches.set(c, face(0.04, 0.04, lambda s=undefined, *_: s.each(lambda *_: rgb(c)), Obj(ppm=150)))
        return swatches.get(c)

    def region(x, *_):
        return swatch(x) if isinstance(x, str) or isinstance(x, list) else x

    def piece(parent, geo=undefined, ranges=undefined, mat=undefined, x=undefined, y=undefined, z=undefined,
            solid=undefined, *_):
        """Mesh with a region per draw range. ranges: [[firstVertex, count, region, flat]]; flat pins the UV to the region centre."""
        if mat is undefined:
            mat = "matte"
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        if solid is undefined:
            solid = True
        mesh = K.mesh(parent, geo, mats[mat], x, y, z)
        if solid:
            K.solid(mesh)
        else:
            mesh.userData.nxOpen = "sheet"
        bound.append(Obj(geo=geo, ranges=ranges, mesh=mesh))
        return mesh

    def box(parent=undefined, colour=undefined, x=undefined, y=undefined, z=undefined, w=undefined, h=undefined,
            d=undefined, opts=undefined, *_):
        """Box; faces: { px, nx, py, ny, pz, nz } override the flat colour with a region."""
        faces, metal = fields(opts, faces=Obj(), metal=False)
        geo = T.BoxGeometry(w, h, d)
        order = ["px", "nx", "py", "ny", "pz", "nz"]
        return piece(parent, geo, [[i * 4, 4, region(colour) if nil(js_at(faces, k)) else js_at(faces, k),
            not js_at(faces, k)] for i, k in enumerate(order)], "metal" if metal else "matte", x, y, z)

    def flat(parent=undefined, geo=undefined, colour=undefined, opts=undefined, *_):
        metal, x, y, z = fields(opts, metal=False, x=0, y=0, z=0)
        return piece(parent, geo, [[0, geo.attributes.position.count, region(colour), True]],
            "metal" if metal else "matte", x, y, z)

    def cyl(parent=undefined, colour=undefined, x=undefined, y=undefined, z=undefined, r=undefined, l=undefined,
            opts=undefined, *_):
        segs, top, metal = fields(opts, segs=12, top=r, metal=False)
        return flat(parent, T.CylinderGeometry(top, r, l, segs), colour, Obj(metal=metal, x=x, y=y, z=z))

    def rod(parent=undefined, colour=undefined, a=undefined, b=undefined, r=undefined, opts=undefined, *_):
        if r is undefined:
            r = 0.01
        segs, metal = fields(opts, segs=8, metal=True)
        A = T.Vector3(*a)
        B = T.Vector3(*b)
        d = B.clone().sub(A)
        l = d.length()
        m = flat(parent, T.CylinderGeometry(r, r, l, segs), colour, Obj(metal=metal))
        m.position.copy(A).addScaledVector(d, 0.5)
        m.quaternion.setFromUnitVectors(T.Vector3(0, 1, 0), d.normalize())
        return m

    def tube(parent, colour=undefined, points=undefined, r=undefined, opts=undefined, *_):
        """Bent tube with closed ends."""
        if r is undefined:
            r = 0.012
        segs, steps, metal = fields(opts, segs=8, steps=undefined, metal=True)
        if steps is undefined:
            steps = len(points) * 5
        probe = T.Group()
        m = K.pipe(probe, mats.metal, [p if isinstance(p, list) else [get(p, "x"), get(p, "y"), get(p,
            "z")] for p in points], r, segs, False, steps)
        return flat(parent, m.geometry, colour, Obj(metal=metal))

    def lathe(parent, colour, profile=undefined, x=undefined, y=undefined, z=undefined, opts=undefined, *_):
        segs, metal = fields(opts, segs=16, metal=True)
        m = K.lathe(T.Group(), mats.metal, profile, 0, 0, 0, segs)
        return flat(parent, m.geometry, colour, Obj(metal=metal, x=x, y=y, z=z))

    def cutOut(parent, colour, contours, depth, opts=undefined, *_):
        """Flat letters or marks cut from sheet and stood off: contours in metres, v down."""
        metal, x, y, z = fields(opts, metal=False, x=0, y=0, z=0)
        outer = []
        inner = []
        def signed(c):
            def fn(s, item, i):
                a, b = take(item, 2)
                u, v = take(c[rem(i + 1, len(c))], 2)
                return s + a * v - u * b
            return fold(c, fn, 0)
        def inside(item, c=undefined):
            px, py = take(item, 2)
            r = False
            i = 0
            j = len(c) - 1
            while i < len(c):
                xi, yi = take(c[i], 2)
                xj, yj = take(c[j], 2)
                if (yi > py) != (yj > py) and px < div((xj - xi) * (py - yi), yj - yi) + xi:
                    r = not r
                j = (i := i + 1) - 1
            return r
        main = sign(signed(sort([*contours], lambda a, b: abs(signed(b)) - abs(signed(a)))[0]))
        for c in contours:
            (outer if sign(signed(c)) == main else inner).append(c)
        def vec(c=undefined, *_):
            return [T.Vector2(u, -v) for u, v, *_ in c]
        def fn(c):
            s = T.Shape(vec(c))
            s.holes = [T.Path(vec(k)) for k in [k for k in inner if inside(k[0], c)]]
            return s
        shapes = [fn(v) for v in outer]
        geo = T.ExtrudeGeometry(shapes, Obj(depth=depth, bevelEnabled=False, curveSegments=1))
        K.ensureOutward(geo)
        return flat(parent, geo, colour, Obj(metal=metal, x=x, y=y, z=z))

    def decal(parent, w, h, paint, opts=undefined, *_):
        """Painted sheet with soft or broken edges, `lift` metres off the surface; faces +Z. Never writes depth."""
        x, y, z, lift, ppm = fields(opts, x=0, y=0, z=0, lift=0.003, ppm=220)
        r = face(w, h, paint, Obj(ppm=ppm)) if callable(paint) else paint
        return piece(parent, T.PlaneGeometry(w, h), [[0, 4, r, False]], "decal", x, y, z + lift, False)

    def ground(parent, x, y=undefined, z=undefined, opts=undefined, *_):
        """Frame for work on the ground: local x and y lie on the surface, z is its normal. pitchX/pitchZ follow a slope (radians, rise per +x / +z)."""
        yaw, pitchX, pitchZ, n = fields(opts, yaw=0, pitchX=0, pitchZ=0, name="ground")
        g = K.anchor(parent, n, x, y, z)
        m = T.Matrix4().makeBasis(T.Vector3(math.cos(pitchX), math.sin(pitchX), 0), T.Vector3(0, -math.sin(pitchZ),
            -math.cos(pitchZ)), T.Vector3(-math.sin(pitchX), math.cos(pitchX) * math.cos(pitchZ),
            -math.sin(pitchZ)).normalize())
        g.quaternion.setFromRotationMatrix(m).multiply(T.Quaternion().setFromAxisAngle(T.Vector3(0, 0, 1), yaw))
        return g

    def anchor(parent=undefined, n=undefined, x=undefined, y=undefined, z=undefined, yaw=undefined, *_):
        if yaw is undefined:
            yaw = 0
        g = K.anchor(parent, n, x, y, z)
        g.rotation.y = yaw
        return g

    def pack():
        list_ = sort([Obj(r=r, s=Sheet(r.w, r.h, r.ppm)) for r in regions], lambda a,
            b: got if truthy(got := b.s.H - a.s.H) else b.s.W - a.s.W)
        shelves = []
        top = 0
        for e in list_:
            W = e.s.W + 2 * GUTTER
            H = e.s.H + 2 * GUTTER
            if W > width:
                raise RangeError(f"createSheetAtlas: a face {fixed(e.r.w, 2)} m wide does not fit {text(width)} px at {text(e.r.ppm)} px/m")
            shelf = next((k for k in shelves if k.x + W <= width and k.h >= H), undefined)
            if not shelf:
                shelves.append((shelf := Obj(x=0, y=top, h=H)))
                top += H
            assign(e.r, Obj(px=shelf.x + GUTTER, py=shelf.y + GUTTER, W=e.s.W, H=e.s.H))
            shelf.x += W
        height = power(2, math.ceil(math.log2(max(64, top))))
        if height > 4096:
            raise RangeError(f"createSheetAtlas: faces need {text(top)} px of height; lower ppm or use a second atlas")
        return Obj(list=list_, height=height)

    def lettering(geo=undefined, first=undefined, count=undefined, mesh=undefined, r=undefined, *_):
        """Tells the owner of a face where its lettering stands: the corners of its box on the drawn surface, in the frame of the object."""
        uv = geo.attributes.uv
        p = geo.attributes.position
        def at(i=undefined, *_):
            return T.Vector3().fromBufferAttribute(p, i)
        end = first + count
        r.owner.root.updateWorldMatrix(True, True)
        local = r.owner.root.matrixWorld.clone().invert().multiply(mesh.matrixWorld)
        n = T.Vector3()
        way = T.Vector3()
        seen = Set()
        i = first
        while i < end:
            # one box for each side that carries the face, as on a board painted on both sides
            n.fromBufferAttribute(geo.attributes.normal, i)
            key = join([iround(n[a]) for a in ["x", "y", "z"]])
            if seen.has(key):
                i += 1
                continue
            seen.add(key)
            own = []
            k = first
            while k < end:
                if way.fromBufferAttribute(geo.attributes.normal, k).dot(n) > 0.7:
                    own.append(k)
                k += 1
            a = own[0]
            b = a
            c = a
            wide = 0
            off = 0
            for k in own:
                d = math.hypot(uv.getX(k) - uv.getX(a), uv.getY(k) - uv.getY(a))
                if d > wide:
                    wide = d
                    b = k
            def cross(k, *_):
                return (uv.getX(b) - uv.getX(a)) * (uv.getY(k) - uv.getY(a)) - (uv.getY(b) - uv.getY(a)) * (uv.getX(k)
                    - uv.getX(a))
            for k in own:
                if abs(cross(k)) > off:
                    off = abs(cross(k))
                    c = k
            if off < 1e-6:
                i += 1
                continue
            A = at(a)
            B = at(b).sub(A)
            C = at(c).sub(A)
            det = cross(c)
            def point(u, v=undefined, *_):
                x = u - uv.getX(a)
                y = v - uv.getY(a)
                s = div(x * (uv.getY(c) - uv.getY(a)) - y * (uv.getX(c) - uv.getX(a)), det)
                t = div((uv.getX(b) - uv.getX(a)) * y - (uv.getY(b) - uv.getY(a)) * x, det)
                return A.clone().addScaledVector(B, s).addScaledVector(C, t).applyMatrix4(local).toArray()
            u0, v0, u1, v1 = take(r.letters, 4)
            r.owner.field([point(div(u0, r.w), 1 - div(v0, r.h)), point(div(u1, r.w), 1 - div(v0, r.h)), point(div(u0,
                r.w), 1 - div(v1, r.h))])
            i += 1

    def finish(*targets):
        """Paints and uploads the texture, sets UVs, merges static pieces under each root."""
        targets = list(targets)
        src = pack()
        list_, height = src.list, src.height
        data = Uint8Array(width * height * 4)
        for item in list_:
            r, s = item.r, item.s
            r.paint(s)
            if r.owner:
                c = s.contrast()
                if c is not None:
                    r.owner.note(c, s.margin())
                r.letters = s.lettered()
            for y in irange(-GUTTER, r.H + GUTTER):
                for x in irange(-GUTTER, r.W + GUTTER):
                    # edge colour runs into the gutter so mipmaps stay clean
                    i = (min(r.H - 1, max(0, y)) * r.W + min(r.W - 1, max(0, x))) * 4
                    j = ((height - 1 - (r.py + y)) * width + r.px + x) * 4
                    data[j] = s.data[i]
                    data[j + 1] = s.data[i + 1]
                    data[j + 2] = s.data[i + 2]
                    data[j + 3] = s.data[i + 3]
        for item_2 in bound:
            geo, ranges, mesh = item_2.geo, item_2.ranges, item_2.mesh
            for item_3 in ranges:
                first, count, r, isFlat = take(item_3, 4)
                if not isFlat and get(r.owner, "root") and truthy(r.letters):
                    lettering(geo, first, count, mesh, r)
        map.image = Obj(data=data, width=width, height=height)
        map.needsUpdate = True
        for item_4 in bound:
            geo, ranges = item_4.geo, item_4.ranges
            uv = geo.attributes.uv
            for item_5 in ranges:
                first, count, r, isFlat = take(item_5, 4)
                i = first
                while i < first + count:
                    u = 0.5 if isFlat else uv.getX(i)
                    v = 0.5 if isFlat else uv.getY(i)
                    uv.setXY(i, div(r.px + u * r.W, width), 1 - div(r.py + (1 - v) * r.H, height))
                    i += 1
        def flags(o):
            paint = same(o.material, mats.decal)
            o.castShadow = not paint
            o.receiveShadow = True
            o.userData.nxShadowSet = True  # keeps later blanket shadow passes from unlighting the decals
            o.userData.nxNoShadow = True
            if paint:
                o.userData.nxNoOcclude = True
        for item_6 in bound:
            mesh = item_6.mesh
            flags(mesh)
        for root in targets:
            K.bakeStaticGroup(root)
        triangles = 0
        draws = 0
        for root in targets:
            def fn(o, *_):
                nonlocal draws, triangles
                if not get(o, "isMesh"):
                    return
                flags(o)
                draws += 1
                triangles += (o.geometry.index.count if truthy(o.geometry.index)
                    else o.geometry.attributes.position.count) / 3
            root.traverse(fn)
        return Obj(triangles=triangles, draws=draws, texture=[width, height], faces=len(regions))

    return assign(atlas, Obj(K=K, T=T, mats=mats, bound=bound, face=face, swatch=swatch, region=region, piece=piece,
        box=box, flat=flat, cyl=cyl, rod=rod, tube=tube, lathe=lathe, cutOut=cutOut, decal=decal, ground=ground,
        anchor=anchor, finish=finish))

