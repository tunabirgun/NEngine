# SPDX-License-Identifier: MIT
# Translated from src/library/birds.js. Do not edit.
"""NEngine Sculptural Perching Birds Catalog (1:1 Metres)

Articulated, watertight 2-manifold perching birds (`raven`, `crow`, `pigeon`, `owl`)
designed in a clean sculptural architectural aesthetic:
  - Floor/perch datum strictly at `y = 0` beneath the gripping talons (local +Z forward).
  - Sculpted avian torso, ruffling throat/breast hackles, two-joint articulated neck & head
    with curved beak and rotating eyelids, two-joint folding-to-spreading wings with layered
    covert, secondary, and fanned primary feathers, diamond/wedge fanned tail rectrices,
    and digitigrade 3-front/1-rear gripping talons.
  - Frame-pure `api.setPose(pose)` and `api.evalIdle(t, opts)` with zero per-frame allocations
    and bit-exact 3-order seek parity.
"""
import math
from ..js import (Float32Array, Float64Array, Obj, RangeError, at, default, div, fill as js_fill, freeze_data, get,
    irange, iround, join, keys, length, merge, nil, power, put, rem, take, text, truthy, undefined, whole)
from ..core import three as T
from ..core.math import clamp, lerp
from .common import expose, markDynamic, seat, uid
from .anchors import tagAnchors
from .surface_craft import makeWoodMaterial
from .vessels.forms import beadGeometry, revolveGeometry, sweepGeometry, turnedGeometry

PI = math.pi
TAU = PI * 2
sin = math.sin
cos = math.cos

BIRD_DEFAULT_POSE = freeze_data(Obj(headYaw=0, headPitch=0, headRoll=0, wingSpread=0, wingFlap=0, tailFan=0.12,
    ruffle=0.08, crouch=0, blink=0, beakOpen=0))

BIRD_CATALOG = freeze_data(Obj(raven=freeze_data(Obj(species="raven", label="Common Raven (Corvus corax)", length=0.62,
    wingspan=0.90, height=0.34, scale=1.0, torsoPitch=0.44, torsoSlim=0.88, torsoStretch=1.14, headScale=[0.96, 0.94,
    1.06], beakLength=0.066, beakDepth=0.036, beakCurve=0.021, tailLength=0.265, wingLength=0.43, wingStyle="carved",
    legHeight=0.088, hackleScale=1.12, earTufts=False, facialDisc=False, colors=freeze_data(Obj(plumage="#191B22",
    sheen="#232838", hackle="#15171E", beak="#121317", leg="#161518", eye="#0E0D10", eyelid="#1C1E25")),
    roughness=freeze_data(Obj(plumage=0.54, sheen=0.52, beak=0.38, leg=0.48)))), crow=freeze_data(Obj(species="crow",
    label="Carrion Crow (Corvus corone)", length=0.46, wingspan=0.92, height=0.27, scale=0.8, torsoPitch=0.5,
    headScale=[0.96, 0.96, 0.96], beakLength=0.056, beakDepth=0.019, beakCurve=0.01, tailLength=0.175, wingLength=0.43,
    legHeight=0.072, hackleScale=0.55, earTufts=False, facialDisc=False, colors=freeze_data(Obj(plumage="#1F2026",
    sheen="#282C38", hackle="#1B1C22", beak="#16171B", leg="#19181A", eye="#181412", glint="#8A8478",
    eyelid="#202228")), roughness=freeze_data(Obj(plumage=0.48, sheen=0.38, beak=0.3, leg=0.64)))),
    pigeon=freeze_data(Obj(species="pigeon", label="Rock Dove (Columba livia)", length=0.34, wingspan=0.64, height=0.21,
    scale=0.62, torsoPitch=0.58, headScale=[0.84, 0.88, 0.86], beakLength=0.028, beakDepth=0.011, beakCurve=0.005,
    tailLength=0.125, wingLength=0.295, legHeight=0.056, hackleScale=0.35, earTufts=False, facialDisc=False,
    colors=freeze_data(Obj(plumage="#626A75", sheen="#8F96A0", hackle="#3D5652", beak="#2F2C2B", leg="#7C4B48",
    eye="#7C4D26", glint="#C4B9A6", eyelid="#5A616C")), roughness=freeze_data(Obj(plumage=0.66, sheen=0.52, beak=0.42,
    leg=0.6)))), owl=freeze_data(Obj(species="owl", label="Horned Owl (Bubo)", length=0.44, wingspan=0.96, height=0.36,
    scale=0.86, torsoPitch=0.82, headScale=[1.32, 1.18, 1.12], beakLength=0.032, beakDepth=0.018, beakCurve=0.014,
    tailLength=0.145, wingLength=0.44, legHeight=0.074, hackleScale=0.72, earTufts=True, facialDisc=True,
    colors=freeze_data(Obj(plumage="#635040", sheen="#7C6854", hackle="#9B8A72", beak="#2C2824", leg="#584B3E",
    eye="#B48332", glint="#D4CBB8", eyelid="#5A483A")), roughness=freeze_data(Obj(plumage=0.78, sheen=0.72, beak=0.36,
    leg=0.78))))))

def featherBladeGeometry(K, L, W, thick=0.005, curveZ=0, archY=0.012):
    """Watertight tapered airfoil feather blade along local +X (length `L`), width along -Z (`W`),
    thickness along Y (`T`), with slight natural arch.
    """
    segsU = 8
    segsR = 8
    positions = []
    uvs = []
    indices = []

    for i in range(segsU + 1):
        u = div(i, segsU)
        x = u * L
        # Taper gently from quill root -> broad vane -> rounded lance tip (never zero radius).
        widthEnv = max(0.08, sin(PI * power(u, 0.72)) * (1 - 0.12 * u) + 0.12 * (1 - u))
        thickEnv = max(0.18, 1 - 0.65 * u)
        hw = W * 0.5 * widthEnv
        ht = thick * 0.5 * thickEnv
        yC = archY * sin(PI * u) - 0.006 * u * u
        zC = curveZ * u * u - hw * 0.35

        for j in range(segsR):
            a = div(j, segsR) * TAU
            cz = cos(a) * hw
            sy = sin(a) * ht
            positions.extend([x, yC + sy, zC + cz])
            uvs.extend([u, div(j, segsR)])

    for i in range(segsU):
        for j in range(segsR):
            k = (j + 1) % segsR
            a = i * segsR + j
            b = i * segsR + k
            c = (i + 1) * segsR + k
            d = (i + 1) * segsR + j
            indices.extend([a, b, c, a, c, d])

    # Root cap (i = 0) and tip cap (i = segsU).
    rootPole = whole(len(positions) / 3)
    positions.extend([0, 0, -W * 0.04])
    uvs.extend([0, 0.5])
    for j in range(segsR):
        k = (j + 1) % segsR
        indices.extend([rootPole, k, j])

    tipPole = whole(len(positions) / 3)
    positions.extend([L, -0.006, curveZ - W * 0.02])
    uvs.extend([1, 0.5])
    tipRing = segsU * segsR
    for j in range(segsR):
        k = (j + 1) % segsR
        indices.extend([tipPole, tipRing + j, tipRing + k])

    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(positions, 3))
    geo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    geo.setIndex(indices)
    geo.computeVertexNormals()
    K.ensureOutward(geo)
    return geo

def buildTorsoGeometry(K, rx, len_, rz, carved=False):
    """Watertight sculptural avian torso (oriented along local +Y, rotated onto the perched spine).
    Broad keel breast on +Z, sleek arched mantle on -Z, tapered rump at y = 0.
    """
    profile = [[0, 0, 0, 1], [rx * 0.24, len_ * 0.04, rz * 0.22, 0], [rx * 0.54, len_ * 0.16, rz * 0.52, 0], [rx * 0.84,
        len_ * 0.34, rz * 0.84, 0], [rx * 1.0, len_ * 0.54, rz * 1.04, 0], [rx * 0.94, len_ * 0.72, rz * 0.96, 0],
        [rx * 0.72, len_ * 0.88, rz * 0.74, 0], [rx * 0.42, len_ * 0.97, rz * 0.42, 0], [0, len_, 0, 1]]
    def warp(p, row, th, *_):
        v = clamp(div(p[1], len_), 0, 1)
        # Forward keel prominence on chest (+Z) and smooth spinal contour along upper back (-Z).
        front = max(0, cos(th))
        back = max(0, -cos(th))
        p[2] += rz * 0.22 * front * sin(PI * power(v, 0.85))
        if carved:
            # Integrated continuous dorsal mantle arch (zero separate ledge on the upper back).
            arch = power(sin(PI * clamp((v - 0.14) / 0.82, 0, 1)), 1.45)
            p[2] -= rz * 0.10 * back * arch
        else:
            p[2] += rz * 0.08 * back * sin(PI * v)
    return revolveGeometry(K, profile, Obj(segs=24, warp=warp))

def buildFoot(K, parent, legMat, beakMat, s, name):
    """Builds one gripping foot (3 forward curved toes + 1 rear hallux) whose pad underside
    kisses y = 0 with 0.00 mm clearance so perched birds sit solidly on any perch anchor.
    """
    foot = K.anchor(parent, f"{text(name)}.foot", 0, 0, 0)
    padR = 0.0048 * s
    # Ankle pad resting directly flush on y = 0.
    pad = K.solid(K.mesh(foot, beadGeometry(padR * 1.3, padR * 0.8, padR * 1.4, 10), legMat, 0, padR * 0.8, 0))
    pad.name = f"{text(name)}.pad"

    toeSpecs = [
# [yaw, length, clawDrop] — tighter corvid toe splay so every toe grips a narrow stone crest or branch solidly!
# hallux rear gripping toe
[-0.26, 0.038 * s, 0.005 * s], [0.0, 0.048 * s, 0.006 * s], [0.26, 0.038 * s, 0.005 * s], [PI, 0.032 * s, 0.004 * s],
]

    for i in range(len(toeSpecs)):
        yaw, len_, drop = take(toeSpecs[i], 3)
        dirX = sin(yaw)
        dirZ = cos(yaw)
        pts = [[dirX * 0.003 * s, 0.0036 * s, dirZ * 0.003 * s], [dirX * len_ * 0.42, 0.0048 * s, dirZ * len_ * 0.42],
            [dirX * len_ * 0.82, 0.0036 * s, dirZ * len_ * 0.82], [dirX * len_, 0.0024 * s, dirZ * len_]]
        toeGeo = sweepGeometry(K, pts, Obj(width=lambda u=undefined, *_: (0.0064 - 0.0024 * u) * s, thick=lambda u,
            *_: (0.0054 - 0.0018 * u) * s, side=[cos(yaw), 0, -sin(yaw)], radial=8, tubular=10))
        toe = K.solid(K.mesh(foot, toeGeo, legMat))
        toe.name = f"{text(name)}.toe{i}"

        # Curved gripping talon claw tip pressing right onto the perch plane y = 0.0004.
        clawPts = [[dirX * len_ * 0.94, 0.0032 * s, dirZ * len_ * 0.94], [dirX * (len_ + 0.008 * s), max(0.0014 * s,
            0.0032 * s - drop * 0.35), dirZ * (len_ + 0.008 * s)], [dirX * (len_ + 0.012 * s), max(0.0009 * s,
            0.0022 * s - drop * 0.55), dirZ * (len_ + 0.012 * s)]]
        clawGeo = sweepGeometry(K, clawPts, Obj(width=lambda u=undefined, *_: max(0.0012 * s,
            (0.0042 - 0.0028 * u) * s), thick=lambda u, *_: max(0.0012 * s, (0.0044 - 0.003 * u) * s), side=[cos(yaw),
            0, -sin(yaw)], radial=6, tubular=6))
        claw = K.solid(K.mesh(foot, clawGeo, beakMat))
        claw.name = f"{text(name)}.claw{i}"
    return foot

def buildWing(K=undefined, parent=undefined, side=undefined, spec=undefined, plumageMat=undefined, sheenMat=undefined,
        name=undefined, *_):
    """Builds one two-joint articulated wing (`shoulder` -> `elbow` -> `hand`) for `side` (-1 right, +1 left)
    inside `torsoTilt` local space (+Y toward neck, -Y toward tail, -Z dorsal back, ±X lateral).

    Folded (`wingSpread = 0`) wraps sleekly along the flank pointing toward the tail (-Y);
    spread (`wingSpread = 1`) extends smoothly along ±X with continuous overlapping plumage.
    """
    s = spec.scale
    tag = "wingL" if side > 0 else "wingR"
    upperLen = spec.wingLength * 0.34
    foreLen = spec.wingLength * 0.36
    handLen = spec.wingLength * 0.44

    # Mount high on the upper mantle/shoulder flank so folded wings hug the body seamlessly.
    shoulder = K.anchor(parent, f"{text(name)}.{tag}.shoulder", side * 0.052 * s, 0.168 * s, -0.012 * s)

    # Scapular / shoulder rounding cap bridging torso to wing root cleanly in both folded & spread poses.
    capMesh = K.solid(K.mesh(shoulder, beadGeometry(0.018 * s, 0.026 * s, 0.016 * s, 12), sheenMat, side * 0.004 * s,
        -0.004 * s, 0.002 * s))
    capMesh.name = f"{text(name)}.{tag}.shoulderCap"

    # Upper arm covert shell (humerus): starts cleanly inside shoulder so zero dorsal horn protrudes when folded.
    upperGeo = featherBladeGeometry(K, upperLen * 1.04, 0.072 * s, 0.020 * s, 0, 0.008 * s)
    upperGeo.rotateX(PI * 0.5)  # blade width lies in XY plane (trailing edge toward -Y, thickness along Z)
    if side < 0:
        upperGeo.scale(-1, 1, 1)
        K.flipWinding(upperGeo)
        K.ensureOutward(upperGeo)
    upperMesh = K.solid(K.mesh(shoulder, upperGeo, sheenMat, side * 0.004 * s, -0.006 * s, 0.002 * s))
    upperMesh.name = f"{text(name)}.{tag}.covert"

    elbow = K.anchor(shoulder, f"{text(name)}.{tag}.elbow", side * (upperLen * 0.86), 0, 0)

    # Forearm covert overlapping elbow smoothly (zero bowtie pinch when spread, flush dorsal edge when folded).
    foreCovertGeo = featherBladeGeometry(K, foreLen * 1.12, 0.078 * s, 0.016 * s, 0, 0.007 * s)
    foreCovertGeo.rotateX(PI * 0.5)
    if side < 0:
        foreCovertGeo.scale(-1, 1, 1)
        K.flipWinding(foreCovertGeo)
        K.ensureOutward(foreCovertGeo)
    foreMesh = K.solid(K.mesh(elbow, foreCovertGeo, sheenMat, -side * 0.012 * s, -0.005 * s, 0))
    foreMesh.name = f"{text(name)}.{tag}.foreCovert"

    # 5 layered secondary flight feathers trailing toward -Y (tail) when spread, folding flat when tucked.
    secondaries = []
    for i in range(5):
        f = div(i, 4)
        len_ = (0.145 + 0.028 * sin(PI * f)) * s
        fGeo = featherBladeGeometry(K, len_, 0.036 * s, 0.006 * s, 0, 0.006 * s)
        fGeo.rotateX(PI * 0.5)
        if side < 0:
            fGeo.scale(-1, 1, 1)
            K.flipWinding(fGeo)
            K.ensureOutward(fGeo)
        piv = K.anchor(elbow, f"{text(name)}.{tag}.sec{i}", side * (0.008 + f * foreLen * 0.78), -0.018 * s,
            -0.004 * s - i * 0.0008 * s)
        fm = K.solid(K.mesh(piv, fGeo, plumageMat))
        fm.name = f"{text(name)}.{tag}.secMesh{i}"
        secondaries.append(Obj(piv=piv, f=f))

    # Hand / wrist pivot with 6 graduated primary flight feathers fanning smoothly.
    hand = K.anchor(elbow, f"{text(name)}.{tag}.hand", side * (foreLen * 0.88), 0, 0)
    primaries = []
    primCount = 6
    for i in range(primCount):
        f = div(i, primCount - 1)
        len_ = handLen * (0.76 + 0.24 * sin(PI * (0.28 + 0.56 * f)))
        w = (0.034 - 0.008 * f) * s
        pGeo = featherBladeGeometry(K, len_, w, 0.005 * s, 0, 0.006 * s)
        pGeo.rotateX(PI * 0.5)
        if side < 0:
            pGeo.scale(-1, 1, 1)
            K.flipWinding(pGeo)
            K.ensureOutward(pGeo)
        piv = K.anchor(hand, f"{text(name)}.{tag}.prim{i}", -side * 0.014 * s, -0.005 * s * i, -0.003 * s * i)
        pm = K.solid(K.mesh(piv, pGeo, sheenMat if i < 2 else plumageMat))
        pm.name = f"{text(name)}.{tag}.primMesh{i}"
        primaries.append(Obj(piv=piv, f=f))

    return Obj(shoulder=shoulder, elbow=elbow, hand=hand, secondaries=secondaries, primaries=primaries, side=side)

def liveLoft(K, parent, mat, name, N, R, fill, uvScale):
    """Closed live loft: N+1 stations of R loop points plus two cap centres; `fill(i, j, out)` writes one vertex. Allocation-free refresh."""
    n = (N + 1) * R + 2
    pos = Float32Array(n * 3)
    nor = Float32Array(n * 3)
    uv = Float32Array(n * 2)
    idx = []
    for i in irange(N):
        for j in irange(R):
            k = rem(j + 1, R)
            a = i * R + j
            b = i * R + k
            idx.extend([a, b, b + R, a, b + R, a + R])
    for j in irange(R):
        k = rem(j + 1, R)
        idx.extend([n - 2, k, j, n - 1, N * R + j, N * R + k])
    for i in irange(0, N, last=True):
        for j in irange(R):
            uv[(i * R + j) * 2] = div(i, N) * uvScale[0]
            uv[(i * R + j) * 2 + 1] = div(j if j < R / 2 else R - j, R) * uvScale[1]
    g = T.BufferGeometry()
    o = Float64Array(3)
    g.setAttribute("position", T.BufferAttribute(pos, 3))
    g.setAttribute("normal", T.BufferAttribute(nor, 3))
    g.setAttribute("uv", T.BufferAttribute(uv, 2))

    def place(*_):
        for i in irange(0, N, last=True):
            for j in irange(R):
                fill(i, j, o)
                q = (i * R + j) * 3
                pos[q] = o[0]
                pos[q + 1] = o[1]
                pos[q + 2] = o[2]
        for e in range(2):
            row = e * N * R
            c = (n - 2 + e) * 3
            for a in range(3):
                t = 0
                for j in irange(R):
                    t += pos[(row + j) * 3 + a]
                pos[c + a] = div(t, R)

    def refresh(*_):
        place()
        js_fill(nor, 0)
        for i in range(0, len(idx), 3):
            a = idx[i] * 3
            b = idx[i + 1] * 3
            c = idx[i + 2] * 3
            ux = pos[b] - pos[a]
            uy = pos[b + 1] - pos[a + 1]
            uz = pos[b + 2] - pos[a + 2]
            vx = pos[c] - pos[a]
            vy = pos[c + 1] - pos[a + 1]
            vz = pos[c + 2] - pos[a + 2]
            x = uy * vz - uz * vy
            y = uz * vx - ux * vz
            z = ux * vy - uy * vx
            nor[a] += x
            nor[a + 1] += y
            nor[a + 2] += z
            nor[b] += x
            nor[b + 1] += y
            nor[b + 2] += z
            nor[c] += x
            nor[c + 1] += y
            nor[c + 2] += z
        for i in range(0, len(nor), 3):
            l = got if truthy(got := math.sqrt(nor[i] ** 2 + nor[i + 1] ** 2 + nor[i + 2] ** 2)) else 1
            nor[i] /= l
            nor[i + 1] /= l
            nor[i + 2] /= l
        g.attributes.position.needsUpdate = True
        g.attributes.normal.needsUpdate = True
        g.boundingBox = None
        g.boundingSphere = None

    # Orient outward once from the signed volume of the first placement.
    place()
    vol = 0
    for i in range(0, len(idx), 3):
        a = idx[i] * 3
        b = idx[i + 1] * 3
        c = idx[i + 2] * 3
        vol += pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b
            + 2] * pos[c]) + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c])
    if vol < 0:
        i = 0
        while i < len(idx):
            a = idx[i]
            put(idx, i, idx[i + 2])
            put(idx, i + 2, a)
            i += 3
    g.setIndex(idx)
    refresh()
    mesh = K.solid(K.mesh(parent, g, mat, 0, 0, 0))
    mesh.name = name
    mesh.frustumCulled = False
    return refresh

def buildCarvedWing(K=undefined, parent=undefined, side=undefined, spec=undefined, plumageMat=undefined,
        sheenMat=undefined, name=undefined, torsoLen=undefined, *_):
    """Single-surface sculpted carved-wood wing morphing smoothly from snug folded flank to cambered soaring flight."""
    s = spec.scale
    L = spec.wingLength * 0.98
    tag = "wingL" if side > 0 else "wingR"
    N = 60
    M = 8
    R = 2 * M
    STEPS = 11
    A = []
    def sm(a, b, x):
        t = clamp(div(x - a, b - a), 0, 1)
        return t * t * (3 - 2 * t)
    for i in range(N + 1):
        A.append(Obj(p=Float64Array(3), c=Float64Array(3), n=Float64Array(3), len=0, th=0, k=0, u=i / N))
    def refresh(*_):
        pass
    lastSpread = math.nan
    lastFlap = math.nan

    def morph(spread, flapRad, *_):
        nonlocal lastSpread, lastFlap
        if spread == lastSpread and flapRad == lastFlap:
            return
        lastSpread = spread
        lastFlap = flapRad
        sx = side * lerp(0.044, 0.050, spread) * s
        sy = lerp(torsoLen * 0.70, torsoLen * 0.72, spread)
        sz = lerp(0.010, -0.016, spread) * s
        x = sx
        y = sy
        z = sz
        for i in range(N + 1):
            a = A[i]
            u = a.u
            w = sm(0, 1, clamp(spread * 1.30 - 0.30 * u, 0, 1))
            # Spine heading in torso plane: folded hugs flank then converges smoothly inward over lower back & tail root;
            # open extends out with wrist slightly forward and primary tip swept cleanly back.
            open = 0.16 - 0.80 * sm(0.36, 1.0, u)
            shut = -1.44 - 0.38 * sm(0.28, 0.92, u)
            ang = lerp(shut, open, w)
            foldedLift = 0.055 + 0.50 * sm(0.36, 0.78, u)
            lift = w * (0.20 - 0.26 * sm(0.1, 0.5, u) + 0.20 * sm(0.6, 1, u) + flapRad * (0.55 + 0.55 * u)) + (1
                - w) * foldedLift
            step = (1 if i else 0) * (L / N) * lerp(0.70, 1.0, w)
            ca = math.cos(ang)
            sa = math.sin(ang)
            cl = math.cos(lift)
            sl = math.sin(lift)
            bulge = (1 - w) * 0.016 * s * math.pi * math.cos(math.pi * min(1, u * 1.15)) * (1 / N if i else 0)
            x += side * (ca * cl * step + bulge)
            y += sa * cl * step
            z -= sl * step
            a.p[0] = x
            a.p[1] = y
            a.p[2] = z
            # Chord: open = square to spine toward tail; folded = wraps tightly around flank & hugs dorsal back within <= 8 mm.
            ox = side * sa * 0.92
            oy = -ca
            foldIn = sm(0.26, 0.88, u)
            fx = -side * lerp(0.54, 0.90, foldIn)
            fz = -lerp(0.84, 0.44, foldIn)
            cx = lerp(fx, ox, w)
            cy = lerp(-0.10, oy, w)
            cz = lerp(fz, 0.02, w)
            l = got if truthy(got := math.sqrt(cx * cx + cy * cy + cz * cz)) else 1
            cx = div(cx, l)
            cy = div(cy, l)
            cz = div(cz, l)
            tx = side * ca * cl
            ty = sa * cl
            tz = -sl
            nx = ty * cz - tz * cy
            ny = tz * cx - tx * cz
            nz = tx * cy - ty * cx
            l = (got_2 if truthy(got_2 := math.sqrt(nx * nx + ny * ny + nz * nz)) else 1) * (1 if side > 0 else -1)
            nx = div(nx, l)
            ny = div(ny, l)
            nz = div(nz, l)
            a.c[0] = cx
            a.c[1] = cy
            a.c[2] = cz
            a.n[0] = nx
            a.n[1] = ny
            a.n[2] = nz
            q = u * STEPS
            k = q - math.floor(min(q, STEPS - 1e-6))
            a.k = k
            tip = math.sqrt(max(0.0025, 1 - u ** 5))
            root = lerp(0.62, 1, sm(0, 0.16, u))
            plan = lerp(0.150, 0.088, sm(0.34, 0.96, u)) * s
            a.len = plan * tip * root * lerp(0.52, 1, w) * (1 - lerp(0.45, 1, w) * (0.05 + 0.13 * u) * power(min(1, k),
                2.4))
            a.th = lerp(0.0105, 0.0042, u) * s * max(0.35, tip)
            a.camb = 0.010 * s * w
            a.wrap = (1 - w) * 0.024 * s * (1 - 0.85 * sm(0.30, 0.95, u))
        refresh()

    shoulder = K.anchor(parent, f"{text(name)}.{tag}.shoulder", 0, 0, 0)
    elbow = K.anchor(shoulder, f"{text(name)}.{tag}.elbow", 0, 0, 0)
    hand = K.anchor(elbow, f"{text(name)}.{tag}.hand", 0, 0, 0)
    morph(0, 0)
    def fn(i=undefined, j=undefined, o=undefined, *_):
        a = A[i]
        top = j <= M
        v = j / M if top else (R - j) / M
        h = 1.4845 * math.sqrt(v) - 0.63 * v - 1.758 * v * v + 1.4215 * v ** 3 - 0.5075 * v ** 4 + 0.06 * v
        groove = 0.0016 * s * math.exp(-(a.k - 0.04) ** 2 / 0.006) * sm(0.25, 0.7, v) * (1 - v) * 3 if top else 0
        d = v * a.len
        off = (1 if top else -0.7) * a.th * h - groove - a.wrap * v * v + a.camb * 4 * v * (1 - v)
        for q in range(3):
            o[q] = a.p[q] + a.c[q] * d + a.n[q] * off
    refresh = liveLoft(K, parent, plumageMat, f"{text(name)}.{tag}.carved", N, R, fn, [L * 9, 1.6])
    return Obj(shoulder=shoulder, elbow=elbow, hand=hand, secondaries=[], primaries=[], side=side, morph=morph)

def buildCarvedTail(K, parent, spec, mat, name):
    """One carved tail wedge with shallow scalloped feather ends."""
    s = spec.scale
    N = 42
    M = 7
    R = 2 * M
    F = 7
    len_ = spec.tailLength * 0.96
    half = 0.1
    def fn(i=undefined, j=undefined, o=undefined, *_):
        a = i / N * 2 - 1
        top = j <= M
        v = j / M if top else (R - j) / M
        q = i / N * F
        k = abs(rem(q, 1) - 0.5) * 2 * (0 if i == N else 1) + (1 if i == N else 0)
        r = v * len_ * (1 - 0.13 * a * a) * (1 - 0.05 * k ** 3)
        ang = a * half
        rootW = 0.020 * s * a
        crown = 0.010 * s * (1 - a * a)
        t = 0.0052 * (1 - 0.55 * v) * min(1, math.sqrt(v * 6 + 0.1)) * min(1, math.sqrt((1 - v) * 9 + 0.03)) * (1 - 0.45
            * a ** 4) * s - (0.0011 * s * k ** 10 * v if top else 0)
        o[0] = rootW + math.sin(ang) * r
        o[1] = -math.cos(ang) * r
        o[2] = -crown + (-t if top else t * 0.7)
    refresh = liveLoft(K, parent, mat, f"{text(name)}.tailCarved", N, R, fn, [1.2, 2.4])
    lastFan = math.nan
    def set_(fan=undefined, *_):
        nonlocal lastFan, half
        if fan == lastFan:
            return
        lastFan = fan
        half = lerp(0.085, 0.46, fan)
        refresh()
    set_(0.12)
    return set_

def buildCarvedHackleBib(K, torsoRx, torsoLen, torsoRz, s):
    """Sculpted tapered carved-hackle breast bib blending the throat smoothly into the upper chest."""
    bibH = 0.095 * s
    profile = [[0, 0, 0, 1], [torsoRx * 0.34, bibH * 0.12, torsoRz * 0.24, 0], [torsoRx * 0.62, bibH * 0.36,
        torsoRz * 0.50, 0], [torsoRx * 0.74, bibH * 0.66, torsoRz * 0.62, 0], [torsoRx * 0.64, bibH * 0.90,
        torsoRz * 0.58, 0], [0, bibH, 0, 1]]
    def warp(p, row, th, *_):
        v = clamp(div(p[1], bibH), 0, 1)
        front = max(0, cos(th))
        # Subtle carved longitudinal hackle flutes along front throat, tapering flush into chest at bottom.
        flute = 0.0022 * s * sin(th * 9) * front * sin(PI * v)
        p[2] += flute + torsoRz * 0.14 * front * sin(PI * v)
        # Taper lower bib back slightly along chest slope so it merges seamlessly with zero step.
        p[2] -= torsoRz * 0.16 * (1 - v) * (1 - v)
    return revolveGeometry(K, profile, Obj(segs=24, warp=warp))

def createPerchingBird(K, parent, opts=undefined):
    """Creates an articulated, watertight sculptural perching bird (`raven`, `crow`, `pigeon`, `owl`).

    Local origin `(0, 0, 0)` lies at the exact perch contact plane beneath the gripping talons.
    Faces `+Z`. Exposes frame-pure `api.setPose(pose)` and `api.evalIdle(t, opts)`.
    """
    if opts is undefined:
        opts = Obj()
    speciesKey = opts.species or "raven"
    spec = at(BIRD_CATALOG, speciesKey)
    if not spec:
        raise RangeError(f"createPerchingBird: unknown species \"{text(speciesKey)}\" (expected {join(keys(BIRD_CATALOG), ", ")})")

    name = uid("Raven" if speciesKey == "raven" else f"Bird_{text(speciesKey)}", opts.name)
    g = markDynamic(seat(K.anchor(parent, name), opts))
    scaleMul = default(opts.scale, 1.0)
    if scaleMul != 1.0:
        g.scale.setScalar(scaleMul)
    s = spec.scale
    carved = (spec.wingStyle if nil(opts.wingStyle) else opts.wingStyle) == "carved"

    plumageMat = undefined
    sheenMat = undefined
    hackleMat = undefined
    beakMat = undefined
    legMat = undefined
    eyelidMat = undefined
    if opts.plumageMaterial:
        plumageMat = opts.plumageMaterial
        sheenMat = opts.plumageMaterial
        hackleMat = opts.plumageMaterial
    elif carved and not truthy(opts.color):
        # Rich hand-rubbed matte-satin carved ebony wood (grain running along U / wingspan; no bronze glare).
        ebonyWood = makeWoodMaterial(K, "ebony", Obj(tint="#D8CFC8", roughness=spec.roughness.plumage, metalness=0.01,
            name=f"{text(speciesKey)}_ebony_wood"))
        ebonyWood.roughnessMap = None
        plumageMat = ebonyWood
        sheenMat = ebonyWood
        hackleMat = ebonyWood
    else:
        plumageMat = K.mat(opts.color if truthy(opts.color) else spec.colors.plumage, spec.roughness.plumage,
            0.01 if carved else 0.14, Obj(name=f"{text(speciesKey)}_plumage"))
        sheenMat = K.mat(opts.sheenColor or spec.colors.sheen, spec.roughness.sheen, 0.02 if carved else 0.22,
            Obj(name=f"{text(speciesKey)}_sheen"))
        hackleMat = K.mat(spec.colors.hackle, spec.roughness.plumage + 0.04, 0.01 if carved else 0.1,
            Obj(name=f"{text(speciesKey)}_hackle"))
    if carved and not truthy(opts.color):
        darkEbonyBeak = makeWoodMaterial(K, "ebony", Obj(tint="#948B84", roughness=spec.roughness.beak, metalness=0.02,
            name=f"{text(speciesKey)}_ebony_beak"))
        darkEbonyBeak.roughnessMap = None
        darkEbonyLeg = makeWoodMaterial(K, "ebony", Obj(tint="#A29992", roughness=spec.roughness.leg, metalness=0.01,
            name=f"{text(speciesKey)}_ebony_leg"))
        darkEbonyLeg.roughnessMap = None
        beakMat = darkEbonyBeak
        legMat = darkEbonyLeg
        eyelidMat = plumageMat
    else:
        beakMat = K.mat(spec.colors.beak, spec.roughness.beak, 0.12, Obj(name=f"{text(speciesKey)}_beak"))
        legMat = K.mat(spec.colors.leg, spec.roughness.leg, 0.06, Obj(name=f"{text(speciesKey)}_leg"))
        eyelidMat = K.mat(spec.colors.eyelid, spec.roughness.plumage + 0.1, 0.04,
            Obj(name=f"{text(speciesKey)}_eyelid"))
    eyeMat = K.mat(spec.colors.eye, 0.06, 0.18, Obj(name=f"{text(speciesKey)}_eye"))

    # ── Grounded Feet & Digitigrade Legs ────────────────────────────────────────
    # Narrow natural perched corvid stance (±17 mm) so both feet plant squarely ON TOP of
    # narrow perches (classical bust crests, branches, window sills) with zero overhanging toes!
    footSpacing = default(opts.footSpacing, 0.017) * s
    footL = buildFoot(K, g, legMat, beakMat, s, f"{text(name)}.L")
    footR = buildFoot(K, g, legMat, beakMat, s, f"{text(name)}.R")
    footL.position.set(footSpacing, 0, 0)
    footR.position.set(-footSpacing, 0, 0)

    tarsusLen = spec.legHeight * 0.54
    tibiaLen = spec.legHeight * 0.56
    legs = []
    for side, foot in [[1, footL], [-1, footR]]:
        anklePivot = K.anchor(foot, f"{text(name)}.{"L" if side > 0 else "R"}.ankle", 0, 0.004 * s, 0)
        tarsus = K.cylOn(anklePivot, legMat, 0, 0, 0, 0.0048 * s, tarsusLen, 10, 0.0058 * s)
        tarsus.name = f"{text(name)}.{"L" if side > 0 else "R"}.tarsus"
        kneePivot = K.anchor(anklePivot, f"{text(name)}.{"L" if side > 0 else "R"}.knee", 0, tarsusLen, 0)
        tibia = K.cylOn(kneePivot, plumageMat, 0, 0, 0, 0.016 * s, tibiaLen, 12, 0.025 * s)
        tibia.name = f"{text(name)}.{"L" if side > 0 else "R"}.tibia"
        legs.append(Obj(anklePivot=anklePivot, kneePivot=kneePivot))

    # ── Body / Torso Assembly ───────────────────────────────────────────────────
    restHipY = spec.legHeight * 1.14
    bodyRoot = K.anchor(g, f"{text(name)}.body", 0, restHipY, -0.015 * s)
    torsoTilt = K.anchor(bodyRoot, f"{text(name)}.torsoTilt", 0, 0, 0)

    torsoLen = 0.25 * default(spec.torsoStretch, 1.0) * s
    torsoRx = 0.068 * default(spec.torsoSlim, 1.0) * s
    torsoRz = 0.072 * default(spec.torsoSlim, 1.0) * s
    torsoGeo = buildTorsoGeometry(K, torsoRx, torsoLen, torsoRz, carved)
    # Shift rump slightly behind hip so breast projects gracefully forward.
    torsoMesh = K.solid(K.mesh(torsoTilt, torsoGeo, plumageMat, 0, -0.03 * s, 0))
    torsoMesh.name = f"{text(name)}.torso"

    # Sculpted glossy mantle saddle over upper back (integrated directly into torso contour when carved).
    if not carved:
        mantleGeo = beadGeometry(torsoRx * 0.94, torsoLen * 0.36, torsoRz * 0.56, 14)
        mantleMesh = K.solid(K.mesh(torsoTilt, mantleGeo, sheenMat, 0, torsoLen * 0.54, -torsoRz * 0.48))
        mantleMesh.name = f"{text(name)}.mantle"

    # ── Layered Throat / Breast Hackles (Carved Tapered Bib vs Layered Feathers) ─
    hackleGroup = K.anchor(torsoTilt, f"{text(name)}.hackles", 0, torsoLen * 0.78, torsoRz * 0.44)
    hackleBlades = []
    if carved:
        bibPivot = K.anchor(torsoTilt, f"{text(name)}.hackleBibPivot", 0, torsoLen * 0.58, torsoRz * 0.24)
        bibGeo = buildCarvedHackleBib(K, torsoRx, torsoLen, torsoRz, s)
        bibMesh = K.solid(K.mesh(bibPivot, bibGeo, hackleMat, 0, 0, 0))
        bibMesh.name = f"{text(name)}.hackleBib"
        hackleBlades.append(Obj(piv=bibPivot, basePitch=0.04, scale=0.14))
    else:
        hScale = spec.hackleScale * s
        hackleGeo = featherBladeGeometry(K, 0.054 * hScale, 0.014 * hScale, 0.0044 * hScale, 0, 0.004 * hScale)
        for tier in range(2):
            count = 7 if tier == 0 else 6
            for i in range(count):
                f = div(i, count - 1) - 0.5
                ang = f * (2.1 if tier == 0 else 1.75)
                piv = K.anchor(hackleGroup, f"{text(name)}.hackle{tier}_{i}", sin(ang) * (0.031 - tier * 0.003) * s,
                    (0.016 - tier * 0.022 - abs(f) * 0.020) * s, cos(ang) * (0.022 + tier * 0.003) * s)
                hm = K.solid(K.mesh(piv, hackleGeo, hackleMat if tier == 0 else sheenMat))
                hm.name = f"{text(name)}.hackleMesh{tier}_{i}"
                hm.rotation.z = -PI * 0.5
                hm.rotation.y = PI * 0.5
                piv.rotation.y = ang
                hackleBlades.append(Obj(piv=piv, basePitch=0.24 + tier * 0.06 + 0.12 * abs(f), scale=1.0))

    # ── Articulated Neck & Head ────────────────────────────────────────────────
    neckPivot = K.anchor(torsoTilt, f"{text(name)}.neck", 0, torsoLen * 0.85, 0.014 * s)
    neckProfile = [[0, -0.044 * s], [0.034 * s, -0.028 * s], [0.045 * s, -0.004 * s], [0.041 * s, 0.022 * s],
        [0.036 * s, 0.050 * s], [0.032 * s, 0.068 * s], [0.022 * s, 0.080 * s], [0, 0.086 * s]] if carved else [[0,
        -0.01 * s], [0.044 * s, 0, None, 1], [0.038 * s, 0.032 * s], [0.033 * s, 0.064 * s], [0, 0.072 * s]]
    neckMesh = K.solid(K.mesh(neckPivot, turnedGeometry(K, neckProfile, 18), plumageMat))
    neckMesh.name = f"{text(name)}.neckMesh"

    headPivot = K.anchor(neckPivot, f"{text(name)}.head", 0, 0.062 * s, 0.012 * s)
    hsx, hsy, hsz = take(spec.headScale, 3)
    craniumGeo = beadGeometry((0.0375 if carved else 0.036) * s * hsx, (0.036 if carved else 0.034) * s * hsy,
        (0.048 if carved else 0.046) * s * hsz, 18)
    cranium = K.solid(K.mesh(headPivot, craniumGeo, plumageMat, 0, 0.013 * s, 0.005 * s))
    cranium.name = f"{text(name)}.cranium"

    # Distinct slightly flattened sculptural crown & nape feathers (subtly flush on carved wood).
    crownGeo = beadGeometry((0.030 if carved else 0.032) * s * hsx, (0.016 if carved else 0.018) * s * hsy,
        (0.041 if carved else 0.042) * s * hsz, 14)
    crown = K.solid(K.mesh(headPivot, crownGeo, sheenMat, 0, (0.028 if carved else 0.031) * s * hsy, 0.002 * s))
    crown.name = f"{text(name)}.crown"

    if spec.facialDisc:
        for sx in [-1, 1]:
            disc = K.solid(K.mesh(headPivot, beadGeometry(0.026 * s, 0.028 * s, 0.014 * s, 14), hackleMat,
                sx * 0.02 * s, 0.016 * s, 0.034 * s))
            disc.name = f"{text(name)}.disc{"L" if sx > 0 else "R"}"
    if spec.earTufts:
        for sx in [-1, 1]:
            tuftGeo = sweepGeometry(K, [[sx * 0.026 * s, 0.032 * s, 0.01 * s], [sx * 0.042 * s, 0.056 * s, 0.002 * s],
                [sx * 0.05 * s, 0.074 * s, -0.006 * s]], Obj(width=lambda u=undefined, *_: (0.014 - 0.01 * u) * s,
                thick=lambda u, *_: (0.009 - 0.006 * u) * s, side=[0, 0, 1], radial=8, tubular=8))
            K.solid(K.mesh(headPivot, tuftGeo, plumageMat)).name = f"{text(name)}.tuft{"L" if sx > 0 else "R"}"

    # Curved stout upper beak + articulated lower mandible.
    bLen = spec.beakLength
    bDep = spec.beakDepth
    bCur = spec.beakCurve
    beakBaseZ = 0.042 * s * hsz
    beakBaseY = 0.012 * s * hsy

    upperBeakGeo = sweepGeometry(K, [[0, beakBaseY + bDep * 0.16, beakBaseZ - 0.008 * s], [0, beakBaseY + bDep * 0.20,
        beakBaseZ + bLen * 0.38], [0, beakBaseY + bDep * 0.05 - bCur * 0.34, beakBaseZ + bLen * 0.76], [0,
        beakBaseY - bCur, beakBaseZ + bLen]], Obj(width=lambda u=undefined, *_: max(0.0024 * s,
        bDep * (0.66 if carved else 0.96) * (1 - 0.84 * power(u, 1.15))), thick=lambda u, *_: max(0.0022 * s,
        bDep * (0.84 if carved else 0.72) * (1 - 0.80 * power(u, 1.32))), side=[1, 0, 0], radial=10, tubular=12))
    upperBeak = K.solid(K.mesh(headPivot, upperBeakGeo, beakMat))
    upperBeak.name = f"{text(name)}.upperBeak"

    # Subtle nasal bristles along upper culmen base (classic raven feature).
    if speciesKey == "raven" or speciesKey == "crow":
        bristleGeo = sweepGeometry(K, [[0, beakBaseY + bDep * 0.44, beakBaseZ - 0.004 * s], [0, beakBaseY + bDep * 0.41,
            beakBaseZ + bLen * 0.36]], Obj(width=lambda u=undefined, *_: (0.014 - 0.008 * u) * s, thick=lambda u,
            *_: (0.006 - 0.003 * u) * s, side=[1, 0, 0], radial=8, tubular=6))
        K.solid(K.mesh(headPivot, bristleGeo, hackleMat)).name = f"{text(name)}.bristles"

    lowerMandiblePivot = K.anchor(headPivot, f"{text(name)}.lowerMandible", 0, beakBaseY - bDep * 0.18,
        beakBaseZ - 0.004 * s)
    lowerBeakGeo = sweepGeometry(K, [[0, 0, 0], [0, -0.002 * s, bLen * 0.45], [0, -bCur * 0.55, bLen * 0.86]],
        Obj(width=lambda u=undefined, *_: max(0.002 * s, bDep * (0.56 if carved else 0.78) * (1 - 0.84 * u)),
        thick=lambda u, *_: max(0.0018 * s, bDep * (0.52 if carved else 0.42) * (1 - 0.78 * u)), side=[1, 0, 0],
        radial=8, tubular=8))
    K.solid(K.mesh(lowerMandiblePivot, lowerBeakGeo, beakMat)).name = f"{text(name)}.lowerBeak"

    beakTipAnchor = K.anchor(headPivot, f"{text(name)}.beakTip", 0, beakBaseY - bCur, beakBaseZ + bLen)

    # Subtle sculpted supraorbital brow ridges & glossy dark obsidian eyes (natural specular, zero pasted dots!).
    eyelids = []
    eyeX = (0.022 if spec.facialDisc else 0.027) * s * hsx
    eyeY = 0.021 * s * hsy
    eyeZ = (0.042 if spec.facialDisc else 0.028) * s * hsz
    eyeR = (0.0092 if spec.facialDisc else 0.0058) * s
    for sx in [-1, 1]:
        sideName = "L" if sx > 0 else "R"
        eyePivot = K.anchor(headPivot, f"{text(name)}.eye{sideName}", sx * eyeX, eyeY, eyeZ)
        K.solid(K.mesh(eyePivot, beadGeometry(eyeR, eyeR, eyeR, 14), eyeMat)).name = f"{text(name)}.eyeball{sideName}"
        # Sculpted avian supraorbital brow ridge hooding the eye naturally.
        browGeo = sweepGeometry(K, [[sx * eyeR * 0.35, eyeR * 0.85, -eyeR * 0.9], [sx * eyeR * 0.72, eyeR * 0.98, 0.0],
            [sx * eyeR * 0.42, eyeR * 0.72, eyeR * 0.95]], Obj(width=0.0055 * s, thick=0.0042 * s, side=[0, 1, 0],
            radial=6, tubular=8))
        K.solid(K.mesh(eyePivot, browGeo, plumageMat)).name = f"{text(name)}.eyeBrow{sideName}"

        # Upper eyelid rotates forward-downward over the eyeball on blink (always valid scale = 1).
        lidPivot = K.anchor(eyePivot, f"{text(name)}.lid{sideName}", 0, 0, 0)
        lidGeo = beadGeometry(eyeR * 1.12, eyeR * 0.68, eyeR * 1.12, 10)
        K.solid(K.mesh(lidPivot, lidGeo, eyelidMat, 0, eyeR * 0.56, 0)).name = f"{text(name)}.eyelid{sideName}"
        eyelids.append(Obj(lidPivot=lidPivot, sx=sx))

    # ── Articulated Wings (Carved Single-Surface or Multi-Feather Two-Joint) ───
    wingBuilder = buildCarvedWing if carved else buildWing
    wingL = wingBuilder(K, torsoTilt, 1, spec, plumageMat, sheenMat, name, torsoLen)
    wingR = wingBuilder(K, torsoTilt, -1, spec, plumageMat, sheenMat, name, torsoLen)

    # ── Diamond / Wedge Corvid Tail (Carved Scalloped Wedge or 9 Rectrices) ────
    tailPivot = K.anchor(torsoTilt, f"{text(name)}.tail", 0, 0.008 * s, -0.016 * s)
    carvedTail = buildCarvedTail(K, tailPivot, spec, plumageMat, name) if carved else None
    tailFeathers = []
    tailCount = 0 if carvedTail else 9
    for i in range(tailCount):
        f = div(i, tailCount - 1) - 0.5  # -0.5 .. +0.5
        # Classic Corvus corax diamond/wedge tail: long central rectrices stepping cleanly down toward outer feathers.
        len_ = spec.tailLength * (1 - 0.34 * power(abs(f * 2), 1.15))
        tGeo = featherBladeGeometry(K, len_, 0.032 * s, 0.0048 * s, 0, 0.006 * s)
        tGeo.rotateX(PI * 0.5)
        piv = K.anchor(tailPivot, f"{text(name)}.tailF{i}", f * 0.026 * s, 0, -abs(f) * 0.003 * s)
        tm = K.solid(K.mesh(piv, tGeo, sheenMat if abs(f) < 0.22 else plumageMat))
        tm.name = f"{text(name)}.tailMesh{i}"
        tm.rotation.z = -PI * 0.5
        tailFeathers.append(Obj(piv=piv, f=f))

    # Mark every mesh nxNoBake so articulated rig stays dynamic and batching-safe.
    def fn(o, *_):
        if get(o, "isMesh"):
            o.userData.nxNoBake = True
            if carved and (o.name.endswith(".carved") or o.name.endswith(".tailCarved")):
                o.userData.nxDynamicVertices = True
    g.traverse(fn)

    # ── Frame-Pure Zero-Allocation Pose Setter ──────────────────────────────────
    poseScratch = merge(BIRD_DEFAULT_POSE)
    wings = [wingL, wingR]
    def idleOmega(loopPeriod, targetPeriod):
        if loopPeriod > 0:
            cycles = max(1, iround(div(loopPeriod, targetPeriod)))
            return TAU * cycles / loopPeriod
        return div(TAU, targetPeriod)

    def setPose(input=None, *_):
        headYaw = BIRD_DEFAULT_POSE.headYaw if nil(got := get(input, "headYaw")) else got
        headPitch = BIRD_DEFAULT_POSE.headPitch if nil(got_2 := get(input, "headPitch")) else got_2
        headRoll = BIRD_DEFAULT_POSE.headRoll if nil(got_3 := get(input, "headRoll")) else got_3
        wingSpread = clamp(BIRD_DEFAULT_POSE.wingSpread if nil(got_4 := get(input, "wingSpread")) else got_4, 0, 1)
        wingFlap = clamp(BIRD_DEFAULT_POSE.wingFlap if nil(got_5 := get(input, "wingFlap")) else got_5, -1, 1)
        tailFan = clamp(BIRD_DEFAULT_POSE.tailFan if nil(got_6 := get(input, "tailFan")) else got_6, 0, 1)
        ruffle = clamp(BIRD_DEFAULT_POSE.ruffle if nil(got_7 := get(input, "ruffle")) else got_7, 0, 1)
        crouch = clamp(BIRD_DEFAULT_POSE.crouch if nil(got_8 := get(input, "crouch")) else got_8, 0, 1)
        blink = clamp(BIRD_DEFAULT_POSE.blink if nil(got_9 := get(input, "blink")) else got_9, 0, 1)
        beakOpen = clamp(BIRD_DEFAULT_POSE.beakOpen if nil(got_10 := get(input, "beakOpen")) else got_10, 0, 1)

        # 1. Crouch leg flexion keeping feet locked strictly at y = 0.
        ankleBend = -0.34 - crouch * 0.42
        kneeBend = 0.72 + crouch * 0.76
        for i in range(len(legs)):
            legs[i].anklePivot.rotation.x = ankleBend
            legs[i].kneePivot.rotation.x = kneeBend
        hipY = restHipY - crouch * 0.042 * s
        hipZ = -0.015 * s + crouch * 0.018 * s
        bodyRoot.position.set(0, hipY, hipZ)

        # 2. Torso pitch (tilts more horizontal as bird crouches or spreads wings for flight).
        baseTorsoX = PI * 0.5 - spec.torsoPitch + crouch * 0.34 + wingSpread * 0.26
        torsoTilt.rotation.set(baseTorsoX, 0, 0)

        # 3. Two-joint neck + head counter-stabilization & orientation.
        neckCompX = -(baseTorsoX * 0.62)
        neckPivot.rotation.set(neckCompX + headPitch * 0.35, headYaw * 0.38, headRoll * 0.25)
        headPivot.rotation.set(headPitch * 0.65 - baseTorsoX * 0.32, headYaw * 0.62, headRoll * 0.75)

        # 4. Beak opening & eyelid blink (pure rotation, zero degenerate scaling).
        lowerMandiblePivot.rotation.x = beakOpen * 0.38
        for i in range(len(eyelids)):
            eyelids[i].lidPivot.rotation.x = -0.58 + blink * 1.12
            eyelids[i].lidPivot.rotation.z = eyelids[i].sx * (-0.32 + blink * 0.44)

        # 5. Hackle ruffling.
        for i in range(len(hackleBlades)):
            hb = hackleBlades[i]
            hb.piv.rotation.x = hb.basePitch + (ruffle * 0.55 + beakOpen * 0.16) * default(hb.scale, 1.0)

        # 6. Articulated two-joint wings inside `torsoTilt` space (+Y neck, -Y tail, -Z dorsal back, ±X lateral):
        # Folded (0): sleek tucked corvid flanks with layered overlapping primaries;
        # Spread (1): graceful cambered gull-dihedral soaring wing arc (inner wing rises slightly,
        # forearm arches smoothly, swept wrist with subtly upturned slotted primary tips!).
        flapRad = wingFlap * (0.12 + 0.52 * wingSpread)
        for wi in range(len(wings)):
            wing = wings[wi]
            if wing.morph:
                wing.morph(wingSpread, flapRad)
                continue
            sd = wing.side
            # Z rotation swings wing from ±X down along flank (-1.56) when perched, slight natural sweep-back (-0.08) in soaring flight.
            shRoll = sd * lerp(-1.56, -0.08, wingSpread)
            # Y rotation wraps folded wing smoothly against lateral flank (+0.62) without protruding dorsal points; in flight gives dihedral (+0.26) + flap!
            shYaw = sd * (lerp(0.62, 0.26, wingSpread) - flapRad)
            shPitch = lerp(0.12, -0.18, wingSpread) - wingFlap * 0.14 * wingSpread
            wing.shoulder.rotation.set(shPitch, shYaw, shRoll)
            wing.shoulder.position.set(sd * lerp(0.036, 0.056, wingSpread) * s, lerp(torsoLen * 0.62, torsoLen * 0.70,
                wingSpread), lerp(-0.008, -0.020, wingSpread) * s)

            # Z-fold wing compaction when perched so folded wingtips rest neatly above the tail base (strictly above y = 0).
            shFoldScale = lerp(0.52, 1.0, wingSpread)
            elFoldScale = lerp(0.66, 1.0, wingSpread)
            wing.shoulder.scale.set(shFoldScale, 1, 1)
            wing.elbow.scale.set(elFoldScale, 1, 1)

            # Cambered gull-wing bend at elbow in soaring flight (-0.28 downward camber + gentle rearward sweep)!
            elRoll = sd * lerp(-0.02, -0.14, wingSpread)
            elYaw = sd * (lerp(-0.04, -0.28, wingSpread) + flapRad * 0.28)
            wing.elbow.rotation.set(0, elYaw, elRoll)

            # Swept wrist / hand with slight aerodynamic washout & upturned soaring wingtips.
            haRoll = sd * lerp(-0.02, -0.18, wingSpread)
            haYaw = sd * (lerp(-0.04, 0.16, wingSpread) + flapRad * 0.36)
            wing.hand.rotation.set(0, haYaw, haRoll)

            # Secondaries tuck sleekly when folded, fan rearward (-Y) into a continuous cambered airfoil when spread.
            for i in range(length(wing.secondaries)):
                sc = wing.secondaries[i]
                sc.piv.rotation.z = sd * lerp(-0.04, -1.16 + 0.14 * sc.f, wingSpread)
                sc.piv.rotation.y = sd * lerp(0.02, 0.08, wingSpread)

            # Slotted primary flight feathers bundle into a sleek layered tip when folded, and splay with
            # subtle upward thermal curl at the outermost tips when soaring!
            for i in range(length(wing.primaries)):
                pr = wing.primaries[i]
                fanZ = lerp(-0.03 * pr.f, 0.18 - 0.72 * pr.f, wingSpread)
                pr.piv.rotation.z = sd * fanZ
                pr.piv.rotation.y = sd * lerp(0, 0.14 * (1 - pr.f), wingSpread)

        # 7. Tail balance pitch and broad corvid wedge fan (sleek downward-sweeping wedge when perched, strictly above y = 0!).
        tailPitch = 0.44 - wingSpread * 0.40 - crouch * 0.10
        tailPivot.rotation.set(tailPitch, 0, 0)
        if carvedTail:
            carvedTail(tailFan)
        else:
            maxFan = 0.05 + tailFan * 0.82
            for i in range(len(tailFeathers)):
                tf = tailFeathers[i]
                tf.piv.rotation.z = tf.f * maxFan

    def evalIdle(t=undefined, optsIdle=None, *_):
        """Frame-pure, zero-allocation perched idle motion.
        When `loopPeriod > 0`, all harmonic frequencies snap to exact integer cycles for bit-exact
        seamless loop closure.
        """
        loopPeriod = default(get(optsIdle, "loopPeriod"), 0)
        seed = default(get(optsIdle, "seed"), 0)
        ph = seed * 1.6180339887
        # Wrap time strictly onto [0, loopPeriod) when periodic so t = 0 and t = k * loopPeriod
        # are bit-identical and C^infinity continuous across every integer-harmonic channel.
        time = rem(rem(t, loopPeriod) + loopPeriod, loopPeriod) if loopPeriod > 0 else t

        wBreath = idleOmega(loopPeriod, 3.4)
        wLook1 = idleOmega(loopPeriod, 11.0)
        wLook2 = idleOmega(loopPeriod, 6.7)
        wRoll = idleOmega(loopPeriod, 22.0)
        wBlink = idleOmega(loopPeriod, 4.8)
        wRuffle = idleOmega(loopPeriod, 15.0)

        breath = 0.5 + 0.5 * sin(wBreath * time + ph)
        # Inquisitive corvid head turns: smooth plateaus with lively tilted curiosity.
        lookWave = sin(wLook1 * time + ph * 0.7) + 0.45 * sin(wLook2 * time + ph * 1.9)
        headYaw = clamp(lookWave * 0.34, -0.58, 0.58)
        headPitch = -0.06 + 0.12 * sin(wLook2 * time + ph * 1.1) - 0.04 * breath
        headRoll = 0.16 * sin(wRoll * time + ph * 2.3) * max(0, sin(wLook2 * time + ph))

        # Periodic crisp eye blink (~140 ms blink window every ~4.8 s).
        blinkCycle = rem(rem(wBlink * time + ph, TAU) + TAU, TAU)
        blinkWindow = sin(blinkCycle / 0.24 * PI) if blinkCycle < 0.24 else 0

        # Subtle throat hackle breathing & occasional feather settle.
        ruffleWave = max(0, sin(wRuffle * time + ph * 0.4))
        ruffle = 0.08 + 0.06 * breath + 0.24 * ruffleWave ** 8

        poseScratch.headYaw = headYaw
        poseScratch.headPitch = headPitch
        poseScratch.headRoll = headRoll
        poseScratch.wingSpread = 0.015 * ruffleWave ** 8
        poseScratch.wingFlap = 0
        poseScratch.tailFan = 0.1 + 0.06 * breath
        poseScratch.ruffle = ruffle
        poseScratch.crouch = 0.03 * breath
        poseScratch.blink = blinkWindow
        poseScratch.beakOpen = 0

        setPose(poseScratch)
        return poseScratch

    # Apply clean perched rest pose immediately so initial state is valid.
    setPose(BIRD_DEFAULT_POSE)

    perchAnchor = K.anchor(g, f"{text(name)}.perch", 0, 0, 0)
    tagAnchors(g, Obj(rest=[Obj(name="leftTalonContact", at=[footSpacing, 0, 0], y=[0, 1, 0], z=[0, 0, 1], kind="foot",
        width=0.04 * s, depth=0.07 * s), Obj(name="rightTalonContact", at=[-footSpacing, 0, 0], y=[0, 1, 0], z=[0, 0,
        1], kind="foot", width=0.04 * s, depth=0.07 * s)]))

    return expose(g, Obj(setPose=setPose, evalIdle=evalIdle), Obj(perch=perchAnchor, beakTip=beakTipAnchor,
        head=headPivot, leftFoot=footL, rightFoot=footR, tail=tailPivot), Obj(species=spec.species, label=spec.label,
        length=length(spec) * scaleMul, wingspan=spec.wingspan * scaleMul, height=spec.height * scaleMul))

def createRaven(K, parent, opts=undefined):
    """Convenience constructor for a sculptural glossy-black Common Raven (`length ~0.58 m`,
    `wingspan ~1.15 m`) ready to perch on a bust, cornice, or window sill.
    """
    if opts is undefined:
        opts = Obj()
    return createPerchingBird(K, parent, merge(opts, species="raven"))

