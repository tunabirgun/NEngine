# SPDX-License-Identifier: MIT
# Translated from src/library/props.js. Do not edit.
"""NEngine Tactile Props Catalog (1:1 Metres)

Every prop rests on local y = 0, tags its own footprint with `tagProp`, and exposes
seek-safe pure mechanical setters on `prop.userData.api` and named anchors on
`prop.userData.anchors`.

Tactile kinematics hooks:
- `createEmberLantern`: coupled pendulum swing `setSwing(rx, rz)` around the bail grip
  anchor (`0.000 mm` hand-palm slip) plus bail rest hinge `setBail(angle)`
- `createManuscriptFolio`: Hong, Card, & Chen (2006) isometric conical page-curl mesh
  via `setPageTurn(progress)` / `setConicalPage(theta, rho, apexY)` / `setLeaf(angle)`
"""
import math
from ..js import (Float32Array, Obj, default, div, fields, freeze_data, irange, length as js_length, merge, rem, take,
    text, undefined)
from ..core import three as T
from ..validation.spatial_tags import tagProp
from ..core.math import clamp, hash01
from ..core.emitter_tags import createEmissiveControl, createEmitterState, paintGlow, tagEmitter
from ..kinematics.index import evalConicalPageSchedule, evalConicalPagePoint
from .common import uid, seat, expose, gripAnchor
from .bodies import bodySpec
from .anchors import tagAnchors
from .physical import SUSPENSION_DAMPING, compoundPendulum, defineVariants, designRow

from .placement import (placePropSafely, stackProp, resolveSurface)
from .instruments import *

pi = math.pi
tau = math.pi * 2

def begin(K=undefined, parent=undefined, prefix=undefined, opts=undefined, *_):
    name = uid(prefix, opts.name)
    return Obj(name=name, g=seat(K.anchor(parent, name), opts), m=K.m)

def lightSpec(color, intensity, distance, decay=1.6):
    return Obj(color=color, intensity=intensity, distance=distance, decay=decay)

# ── Lighting practicals ──────────────────────────────────────────────────────
def createBankerLamp(K=undefined, parent=undefined, opts=undefined, *_):
    """Brass banker's lamp with an emerald-tinted glass trough shade and pull chain."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "BankerLamp", opts)
    name, g, m = src.name, src.g, src.m
    glass = m.lampGlass.clone()
    glass.name = "lampGlass"
    K.lathe(g, m.brass, [[0, 0], [0.085, 0], [0.088, 0.008], [0.07, 0.02], [0.03, 0.028], [0.014, 0.04], [0, 0.04]], 0,
        0, 0, 28).name = f"{text(name)}.base"
    K.cylOn(g, m.brass, 0, 0.035, -0.03, 0.008, 0.27, 12).name = f"{text(name)}.stem"
    K.rod(g, m.brass, [0, 0.3, -0.03], [0, 0.3, 0.0], 0.007, 10).name = f"{text(name)}.neck"
    K.rod(g, m.brass, [-0.13, 0.3, 0], [0.13, 0.3, 0], 0.006, 10).name = f"{text(name)}.yoke"
    K.egg(g, glass, 0, 0.31, 0.005, 0.14, 0.05, 0.068, 20).name = f"{text(name)}.shade"
    for sx in [-1, 1]:
        K.cyl(g, m.brass, sx * 0.138, 0.31, 0.005, 0.014, 0.012, 12).rotation.z = pi / 2
    K.rod(g, m.gold, [0.06, 0.275, 0.04], [0.06, 0.2, 0.04], 0.0012, 6).name = f"{text(name)}.chain"
    K.egg(g, m.gold, 0.06, 0.196, 0.04, 0.005, 0.007, 0.005, 8).name = f"{text(name)}.pull"
    light = K.anchor(g, f"{text(name)}.light", 0, 0.262, 0.012)
    tagProp(g, merge(Obj(id=name, key=True), bodySpec(g, PROP_VARIANTS["lamp.banker"])))
    tagAnchors(g, Obj(handle=Obj(name="pullChain", at=[0.06, 0.196, 0.04], y=[0, 0, 1], z=[0, -1, 0], kind="chain",
        motion="pull", arm=0, min=0, max=0.012, radius=0.005, length=0.014, handPose="writing_pinch")))
    look = lightSpec("#DFBA88", 1.7, 2.8)
    def fn(u=undefined, *_):
        glass.emissiveIntensity = 0.3 * u
    state = createEmitterState(fn)
    # A 40 W class lamp under an opaque-topped trough: light leaves downward.
    tagEmitter(g, Obj(source="tungsten", anchor=light, axis=[0, -1, 0], lumens=420, state=state, look=look))
    def setGlow(u, *_):
        glass.emissiveIntensity = 0.3 * max(0, u)
        state.set(u)
    return expose(g, Obj(setGlow=setGlow), Obj(light=light), Obj(light=look))

def createTallowCandle(K=undefined, parent=undefined, opts=undefined, *_):
    """Tallow candle in a brass chamberstick. `setFlame(t)` is a pure flicker of scale and lean;
    `lightGain(t)` is the light output matching that authored motion. An emitter pool instead
    drives mesh and light together from the burner size.
    """
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "TallowCandle", opts)
    name, g, m = src.name, src.g, src.m
    height = opts.height
    if height is undefined:
        height = 0.15
    K.lathe(g, m.brass, [[0, 0], [0.058, 0], [0.062, 0.012], [0.058, 0.016], [0.05, 0.008], [0.02, 0.008], [0.02,
        0.035], [0.0145, 0.035], [0.0145, 0.012], [0, 0.012]], 0, 0, 0, 24).name = f"{text(name)}.stick"
    loop = K.ring(g, m.brass, 0.073, 0.022, 0, 0.014, 0.003, 16)
    loop.rotation.set(0, 0, 0)
    loop.name = f"{text(name)}.loop"
    K.cylOn(g, m.wax, 0, 0.012, 0, 0.0125, height - 0.012, 14).name = f"{text(name)}.candle"
    K.cylOn(g, m.ink2, 0, height, 0, 0.0012, 0.007, 6).name = f"{text(name)}.wick"
    flame = K.dynamic(g, f"{text(name)}.flame", 0, height + 0.006, 0)
    flame.userData.nxAnimated = True
    K.egg(flame, m.ember, 0, 0.013, 0, 0.0058, 0.014, 0.0058, 10).name = f"{text(name)}.flameBody"
    light = K.anchor(g, f"{text(name)}.light", 0, height + 0.03, 0)

    def setFlame(t, *_):
        flame.scale.set(1, 1 + 0.08 * math.sin(tau * 3.1 * t) + 0.05 * math.sin(tau * 7.3 * t + 1.3), 1)
        flame.rotation.z = 0.06 * math.sin(tau * 1.7 * t + 0.4)

    def lightGain(t=undefined, *_):
        return 1 + 0.7 * (0.08 * math.sin(tau * 3.1 * t) + 0.05 * math.sin(tau * 7.3 * t + 1.3))
    burning = createEmissiveControl(flame.children[0])

    def burn(f=undefined, level=undefined, glow=undefined, *_):
        if level is undefined:
            level = 1
        if glow is undefined:
            glow = None
        u = max(1e-3, level)
        burning.drive(f, min(1, level), glow)
        flame.visible = level > 0
        flame.scale.set(f.width * u, f.height * u, f.width * u)
        flame.rotation.set(f.leanX, 0, f.leanZ)

    tagProp(g, merge(Obj(id=name, key=bool(opts.key)), bodySpec(g, PROP_VARIANTS["lamp.chamberstick"])))
    tagAnchors(g, Obj(ember=Obj(at=[0, height, 0], y=[0, 0, 1], z=[0, 1, 0], radius=0.0035, burnable=height - 0.035),
        grips=Obj(at=[0.079, 0.022, 0], y=[0, 1, 0], z=[1, 0, 0], radius=0.012, length=0.028, hands=1, role="support",
        handPose="writing_pinch")))
    look = lightSpec("#E8A060", 0.9, 1.9)
    tagEmitter(g, Obj(source="tallow_candle", anchor=light, look=look, drive=burn))
    return expose(g, Obj(setFlame=setFlame, lightGain=lightGain), Obj(light=light, flame=flame), Obj(light=look))

def createVictorianGasLamp(K=undefined, parent=undefined, opts=undefined, *_):
    """Cast-iron gas lamp: floor-standing post by default, or wall bracket with `mount: 'bracket'`."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "VictorianGasLamp", opts)
    name, g, m = src.name, src.g, src.m
    bracket = opts.mount == "bracket"
    head = K.anchor(g, f"{text(name)}.head", 0, 0.1 if bracket else 1.68, 0.26 if bracket else 0)
    if bracket:
        plate = K.cyl(g, m.castIron, 0, 0, 0.008, 0.06, 0.016, 16)
        plate.rotation.x = pi / 2
        plate.name = f"{text(name)}.backplate"
        K.pipe(g, m.castIron, [[0, 0, 0.012], [0, -0.03, 0.12], [0, 0.04, 0.22], [0, 0.1, 0.26]], 0.009,
            8).name = f"{text(name)}.arm"
    else:
        K.lathe(g, m.castIron, [[0, 0], [0.14, 0], [0.14, 0.03], [0.09, 0.06], [0.05, 0.2], [0.035, 0.3], [0.03, 1.6],
            [0.045, 1.64], [0.03, 1.68], [0, 1.68]], 0, 0, 0, 20).name = f"{text(name)}.post"
        K.rod(g, m.castIron, [-0.16, 1.56, 0], [0.16, 1.56, 0], 0.01, 8).name = f"{text(name)}.ladderBar"
    K.lathe(head, m.castIron, [[0, 0], [0.085, 0], [0.09, 0.012], [0.07, 0.03], [0, 0.03]], 0, 0, 0,
        16).name = f"{text(name)}.tray"
    for sx in [-1, 1]:
        for sz in [-1, 1]:
            K.rod(head, m.castIron, [sx * 0.062, 0.03, sz * 0.062], [sx * 0.085, 0.3, sz * 0.085], 0.005,
                6).name = f"{text(name)}.rib"
        K.box(head, m.clearGlass, sx * 0.0735, 0.165, 0, 0.003, 0.26, 0.12).name = f"{text(name)}.pane"
        K.box(head, m.clearGlass, 0, 0.165, sx * 0.0735, 0.12, 0.26, 0.003).name = f"{text(name)}.pane"
    mantle = K.cylOn(head, m.gasGlow, 0, 0.06, 0, 0.026, 0.13, 12)
    mantle.name = f"{text(name)}.mantle"
    K.lathe(head, m.castIron, [[0, 0.3], [0.12, 0.3], [0.1, 0.32], [0.03, 0.39], [0.012, 0.42], [0, 0.43]], 0, 0, 0,
        16).name = f"{text(name)}.roof"
    light = K.anchor(head, f"{text(name)}.light", 0, 0.14, 0)
    tagProp(g, merge(Obj(id=name, key=not bracket, mounted=bracket), bodySpec(g,
        PROP_VARIANTS["lamp.gas_bracket" if bracket else "lamp.gas_standard"])))
    look = lightSpec("#DDB877", 2.3, 4.4)
    glowing = createEmissiveControl(mantle)
    tagEmitter(g, Obj(source="gas_mantle", anchor=light, look=look, state=createEmitterState(glowing.dim),
        drive=glowing.drive))
    return expose(g, Obj(), Obj(light=light), Obj(light=look, height=0.53 if bracket else 2.11))

def createEmberLantern(K, parent, opts=undefined, *_):
    """Hand lantern with an ember core, bail handle, and physical pendulum pivot at `anchors.grip`.

    - `setSwing(rx, rz)` swings the entire lantern body cleanly under the pinned hand grip
      (pair with `evalCoupledPendulum` for zero-slip acceleration-coupled carry swing).
    - `setBail(angle)` lowers the wire bail about its cap ears when seated on a table
      (pair with `evalSettleMotion`).
    """
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "EmberLantern", opts)
    name, g, m = src.name, src.g, src.m
    gripHeight = 0.352
    bailHingeY = 0.212
    core = m.ember.clone()
    core.name = "emberCore"

    # Pendulum pivot sits at the bail top (0, gripHeight, 0) so `setSwing(rx, rz)` rotates the
    # lantern around the carrying palm without shifting `anchors.grip` by a single micron.
    pendulum = K.dynamic(g, f"{text(name)}.pendulum", 0, gripHeight, 0)
    pendulum.rotation.order = "XZY"
    body = K.anchor(pendulum, f"{text(name)}.body", 0, -gripHeight, 0)

    K.lathe(body, m.bronzeDark, [[0, 0], [0.06, 0], [0.062, 0.012], [0.05, 0.022], [0, 0.022]], 0, 0, 0,
        20).name = f"{text(name)}.base"
    for sx in [-1, 1]:
        for sz in [-1, 1]:
            K.rod(body, m.bronzeDark, [sx * 0.042, 0.02, sz * 0.042], [sx * 0.042, 0.2, sz * 0.042], 0.004,
                6).name = f"{text(name)}.post"
        K.box(body, m.clearGlass, sx * 0.042, 0.11, 0, 0.003, 0.17, 0.076).name = f"{text(name)}.pane"
        K.box(body, m.clearGlass, 0, 0.11, sx * 0.042, 0.076, 0.17, 0.003).name = f"{text(name)}.pane"
    K.cylOn(body, m.castIron, 0, 0.022, 0, 0.022, 0.018, 12).name = f"{text(name)}.cup"
    K.egg(body, core, 0, 0.068, 0, 0.02, 0.028, 0.02, 12).name = f"{text(name)}.ember"
    K.lathe(body, m.bronzeDark, [[0, 0.2], [0.066, 0.2], [0.06, 0.215], [0.03, 0.25], [0.014, 0.262], [0, 0.262]], 0, 0,
        0, 20).name = f"{text(name)}.cap"

    # Wire bail hinged at the lantern cap ears so tabletop settle can drop the bail naturally.
    bailPivot = K.dynamic(body, f"{text(name)}.bailPivot", 0, bailHingeY, 0)
    K.pipe(bailPivot, m.bronzeDark, [[-0.056, 0, 0], [-0.052, 0.088, 0], [0, gripHeight - bailHingeY, 0], [0.052, 0.088,
        0], [0.056, 0, 0]], 0.004, 8).name = f"{text(name)}.bail"

    grip = gripAnchor(K, g, f"{text(name)}.grip", 0, gripHeight, 0, "handle_grip")
    light = K.anchor(body, f"{text(name)}.light", 0, 0.09, 0)

    def fn(u=undefined, *_):
        core.emissiveIntensity = 0.85 * u
    state = createEmitterState(fn)

    def setEmber(u=undefined, *_):
        core.emissiveIntensity = 0.85 * max(0, u)
        state.set(u)

    def setSwing(rx=undefined, rz=undefined, *_):
        if rx is undefined:
            rx = 0
        if rz is undefined:
            rz = 0
        pendulum.rotation.set(clamp(rx, -0.68, 0.68), 0, clamp(rz, -0.68, 0.68))

    def setBail(angle=undefined, *_):
        if angle is undefined:
            angle = 0
        bailPivot.rotation.x = clamp(angle, -1.45, 1.45)

    tagProp(g, merge(Obj(id=name, key=True, held=bool(opts.held)), bodySpec(g, PROP_VARIANTS["lamp.ember_lantern"])))
    swing = compoundPendulum(g.userData.nx.physics, [0, gripHeight, 0])
    tagAnchors(g, Obj(grips=Obj(node=grip, y=[1, 0, 0], z=[0, 1, 0], radius=0.006, length=0.08, hands=1, role="support",
        handPose="handle_grip"), suspension=Obj(at=[0, gripHeight, 0], y=[0, 1, 0], z=[0, 0, 1],
        length=js_length(swing), equivalentLength=swing.equivalentLength, rigid=True,
        zeta=SUSPENSION_DAMPING.hand.value, maxAngle=0.68), ember=Obj(node=body, at=[0, 0.096, 0], y=[0, 0, 1], z=[0, 1,
        0], radius=0.02)))
    look = lightSpec("#D98A4E", 1.6, 2.6)
    tagEmitter(g, Obj(source="beeswax_candle", anchor=light, state=state, look=look, drive=lambda f, level=undefined,
        glow=undefined, *_: glow and paintGlow(core, glow, f.gain * level)))
    return expose(g, Obj(setEmber=setEmber, setSwing=setSwing, setBail=setBail), Obj(grip=grip, light=light,
        pendulum=pendulum, bail=bailPivot), Obj(light=look, gripHeight=gripHeight, pendulumLength=0.26))

# ── Study and craft ─────────────────────────────────────────────────────────
def createManuscriptFolio(K=undefined, parent=undefined, opts=undefined, *_):
    """Open leather folio with two ruled leaves, growing ink strokes (`setInk`), and an
    isometric conical page-curl sheet (`setPageTurn` / `setConicalPage` / `setLeaf`)
    powered by Hong, Card, & Chen (2006) zero-stretch kinematics.
    """
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "ManuscriptFolio", opts)
    name, g, m = src.name, src.g, src.m
    pageW = 0.212
    pageD = 0.296
    pageTop = 0.014
    lines = 7

    K.roundedSlab(g, m.leather, 0, 0, 0, 0.46, 0.006, 0.32, 0.008).name = f"{text(name)}.cover"
    for sx in [-1, 1]:
        K.boxOn(g, m.ruledPaper, sx * 0.109, 0.006, 0, pageW, 0.008, pageD).name = f"{text(name)}.leaf"
    K.boxOn(g, m.recess, 0, 0.006, 0, 0.006, 0.006, pageD).name = f"{text(name)}.gutter"

    strokes = []
    for i in range(lines):
        z = -0.1 + i * 0.0185
        stroke = K.dynamic(g, f"{text(name)}.stroke.{i}", 0.022, pageTop, z)
        bar = K.boxOn(stroke, m.ink2, 0.5, 0, 0, 1, 0.0006, 0.0022)
        bar.name = f"{text(name)}.ink"
        bar.userData.nxNoCollide = True
        bar.userData.nxAnimated = True
        stroke.visible = False
        strokes.append(Obj(stroke=stroke, z=z, length=0.168 * (0.72 + 0.28 * hash01(name, i))))

    def setInk(u, *_):
        for i in range(lines):
            part = clamp(u - i, 0, 1)
            strokes[i].stroke.visible = part > 1e-4
            strokes[i].stroke.scale.x = max(1e-4, part * js_length(strokes[i]))

    # Subdivided parametric page sheet for isometric conical page deformation (0.000% stretch).
    segU = 14
    segV = 10
    cols = segU + 1
    rows = segV + 1
    vertCount = cols * rows
    positions = Float32Array(vertCount * 3)
    uvs = Float32Array(vertCount * 2)
    indices = []

    for iv in range(segV + 1):
        v = div(iv, segV)
        for iu in range(segU + 1):
            u = div(iu, segU)
            idx = iv * cols + iu
            positions[idx * 3] = u * pageW
            positions[idx * 3 + 1] = 0
            positions[idx * 3 + 2] = pageD * 0.5 - v * pageD
            uvs[idx * 2] = u
            uvs[idx * 2 + 1] = v
    for iv in range(segV):
        for iu in range(segU):
            a = iv * cols + iu
            b = a + 1
            c = a + cols
            d = c + 1
            indices.extend([a, b, d, a, d, c])

    pageGeo = T.BufferGeometry()
    posAttr = T.Float32BufferAttribute(positions, 3)
    pageGeo.setAttribute("position", posAttr)
    pageGeo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    pageGeo.setIndex(indices)
    pageGeo.computeVertexNormals()

    pageMat = m.ruledPaper.clone()
    pageMat.side = T.DoubleSide
    pageMat.name = "ruledPaperTurn"

    leaf = K.dynamic(g, f"{text(name)}.turningLeaf", 0, pageTop + 0.0012, 0)
    sheet = K.mesh(leaf, pageGeo, pageMat, 0, 0, 0)
    sheet.name = f"{text(name)}.leafSheet"
    sheet.userData.nxOpen = "sheet"
    sheet.userData.nxNoCollide = True
    sheet.userData.nxNoBake = True
    sheet.userData.nxDynamicGeometry = True
    sheet.userData.nxAnimated = True
    sheet.frustumCulled = False
    leaf.visible = False

    pageCorner = K.anchor(leaf, f"{text(name)}.pageCorner", pageW * 0.92, 0, pageD * (0.5 - 0.86))
    _ptOut = [0, 0, 0]
    _schedOut = Obj(theta=pi * 0.5, rho=0, apexY=-pageD)
    _pageDims = Obj(width=pageW, height=pageD)
    lastTheta = math.nan
    lastRho = math.nan
    lastApex = math.nan

    def setConicalPage(theta, rho, apexY, *_):
        nonlocal lastTheta, lastRho, lastApex
        active = rho > 0.015 and rho < pi - 0.015
        leaf.visible = active
        if theta == lastTheta and rho == lastRho and apexY == lastApex:
            return
        lastTheta = theta
        lastRho = rho
        lastApex = apexY

        # Keep `pageCorner` anchor synchronized to the exact conical corner at every progress in [0, 1],
        # even near flat rest (`!active`), without dirtying vertex buffers when the sheet is hidden.
        evalConicalPagePoint(0.92, 0.86, theta, rho, apexY, _pageDims, _ptOut)
        pageCorner.position.set(_ptOut[0], max(0, _ptOut[2]), pageD * 0.5 - _ptOut[1])

        if not active:
            return

        arr = posAttr.array
        for iv in range(segV + 1):
            v = div(iv, segV)
            for iu in range(segU + 1):
                u = div(iu, segU)
                evalConicalPagePoint(u, v, theta, rho, apexY, _pageDims, _ptOut)
                k = (iv * cols + iu) * 3
                arr[k] = _ptOut[0]
                arr[k + 1] = max(0, _ptOut[2])
                arr[k + 2] = pageD * 0.5 - _ptOut[1]
        posAttr.needsUpdate = True
        pageGeo.computeVertexNormals()
        pageGeo.computeBoundingSphere()

    def setPageTurn(progress, *_):
        u = clamp(progress, 0, 1)
        evalConicalPageSchedule(u, pageD, None, _schedOut)
        setConicalPage(_schedOut.theta, _schedOut.rho, _schedOut.apexY)

    def setLeaf(angle, *_):
        setPageTurn(clamp(angle / pi, 0, 1))

    page = K.anchor(g, f"{text(name)}.page", 0.109, pageTop, 0)
    tagProp(g, merge(Obj(id=name, key=True), bodySpec(g, PROP_VARIANTS["book.manuscript_folio"])))
    tagAnchors(g, Obj(page=Obj(at=[0, pageTop, 0], y=[0, 1, 0], z=[0, 0, 1], leafWidth=pageW, leafHeight=pageD,
        grammage=0.08, stiffness=3.8e-4, openAngle=pi)))
    return expose(g, Obj(setInk=setInk, setLeaf=setLeaf, setPageTurn=setPageTurn, setConicalPage=setConicalPage),
        Obj(page=page, turningLeaf=leaf, pageCorner=pageCorner), Obj(pageTop=pageTop, pageWidth=pageW, pageDepth=pageD,
        lines=[Obj(x0=0.022, z=s.z, length=js_length(s)) for s in strokes]))

def createFountainPen(K, parent, opts=undefined, *_):
    """Fountain pen. Lies along local +X at rest; `anchors.nib` and `anchors.grip` drive writing IK."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "FountainPen", opts)
    name, g, m = src.name, src.g, src.m
    r = 0.0058
    length = 0.138
    axis = K.anchor(g, f"{text(name)}.axis", -length / 2, r + 0.0003, 0)
    axis.rotation.z = -pi / 2
    K.lathe(axis, m.gold, [[0, 0], [0.0012, 0.002], [0.003, 0.016], [0, 0.016]], 0, 0, 0, 10).name = f"{text(name)}.nib"
    K.cylOn(axis, m.ink2, 0, 0.016, 0, 0.0045, 0.024, 12).name = f"{text(name)}.section"
    K.cylOn(axis, m.ink2, 0, 0.04, 0, r, 0.085, 14).name = f"{text(name)}.barrel"
    K.cylOn(axis, m.gold, 0, 0.058, 0, r + 0.0003, 0.004, 14).name = f"{text(name)}.band"
    K.lathe(axis, m.ink2, [[0, 0.125], [r, 0.125], [0.005, 0.134], [0, 0.138]], 0, 0, 0, 12).name = f"{text(name)}.end"
    nib = K.anchor(axis, f"{text(name)}.nibTip", 0, 0, 0)
    grip = gripAnchor(K, axis, f"{text(name)}.grip", 0, 0.034, 0, "writing_pinch")
    tagProp(g, merge(Obj(id=name, held=bool(opts.held)), bodySpec(g, PROP_VARIANTS["device.fountain_pen"])))
    tagAnchors(g, Obj(grips=Obj(node=grip, y=[0, 1, 0], z=[0, 0, 1], radius=0.005, length=0.04, hands=1, role="operate",
        handPose="writing_pinch")))
    return expose(g, Obj(), Obj(nib=nib, grip=grip, axis=axis), Obj(length=length, gripAlong=0.034))

def createTypewriter(K=undefined, parent=undefined, opts=undefined, *_):
    """Desk typewriter with sliding carriage and three key rows."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "Typewriter", opts)
    name, g, m = src.name, src.g, src.m
    for sx in [-1, 1]:
        for sz in [-1, 1]:
            K.cylOn(g, m.ink2, sx * 0.13, 0, sz * 0.12, 0.012, 0.008, 10).name = f"{text(name)}.foot"
    K.boxOn(g, m.castIron, 0, 0.008, 0, 0.32, 0.07, 0.3).name = f"{text(name)}.body"
    K.boxOn(g, m.castIron, 0, 0.078, -0.08, 0.3, 0.05, 0.13).name = f"{text(name)}.housing"
    K.boxOn(g, m.gold, 0, 0.128, -0.02, 0.2, 0.004, 0.006).name = f"{text(name)}.badge"

    rows = [[0.03, 0.098], [0.066, 0.089], [0.102, 0.08]]
    for z, y in rows:
        for i in range(10):
            x = -0.126 + i * 0.028
            K.cylOn(g, m.steel, x, 0.078, z, 0.0022, y - 0.078, 6).name = f"{text(name)}.stem"
            K.cylOn(g, m.ink, x, y, z, 0.0085, 0.004, 12).name = f"{text(name)}.key"
    K.boxOn(g, m.ink, 0, 0.079, 0.134, 0.16, 0.006, 0.014).name = f"{text(name)}.spaceBar"

    carriage = K.dynamic(g, f"{text(name)}.carriage", 0, 0, 0)
    platen = K.cyl(carriage, m.ink2, 0, 0.152, -0.09, 0.021, 0.31, 16)
    platen.rotation.z = pi / 2
    platen.name = f"{text(name)}.platen"
    for sx in [-1, 1]:
        K.cyl(carriage, m.steel, sx * 0.168, 0.152, -0.09, 0.016, 0.022, 14).rotation.z = pi / 2
    sheet = K.box(carriage, m.ruledPaper, 0, 0.245, -0.118, 0.21, 0.17, 0.003)
    sheet.rotation.x = -0.2
    sheet.name = f"{text(name)}.sheet"
    K.rod(carriage, m.steel, [-0.15, 0.176, -0.068], [0.15, 0.176, -0.068], 0.003, 6).name = f"{text(name)}.bail"

    def setCarriage(u, *_):
        carriage.position.x = 0.055 * (1 - 2 * clamp(u, 0, 1))

    homeL = K.anchor(g, f"{text(name)}.homeL", -0.07, 0.093, 0.066)
    homeR = K.anchor(g, f"{text(name)}.homeR", 0.07, 0.093, 0.066)
    tagProp(g, merge(Obj(id=name, key=True, instrument=True), bodySpec(g, PROP_VARIANTS["device.typewriter"])))
    # Three rows fall 18 mm over 72 mm toward the typist, so the key plane tilts with them.
    slope = math.atan2(rows[0][1] - rows[2][1], rows[2][0] - rows[0][0])
    tagAnchors(g, Obj(keyPlane=Obj(at=[0, rows[1][1] + 0.004, rows[1][0]], y=[0, math.cos(slope), math.sin(slope)],
        z=[0, -math.sin(slope), math.cos(slope)], rowPitch=0.036, keyPitch=0.028, rows=len(rows), columns=10,
        travel=0.012)))
    return expose(g, Obj(setCarriage=setCarriage), Obj(homeL=homeL, homeR=homeR, carriage=carriage), Obj(keyTopY=0.093,
        rowPitch=0.036))

def createCoffeeCupAndSaucer(K, parent, opts=undefined, *_):
    """Porcelain cup nested on its saucer (declared nested stack). `anchors.steam` serves curl-noise steam."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "CoffeeSaucer", opts)
    name, g, m = src.name, src.g, src.m
    well = 0.006
    K.lathe(g, m.porcelain, [[0, 0], [0.04, 0], [0.075, 0.012], [0.076, 0.016], [0.072, 0.016], [0.04, well], [0,
        well]], 0, 0, 0, 28).name = f"{text(name)}.saucer"

    cupName = f"{text(name)}.cup"
    cup = K.dynamic(g, cupName, 0, well, 0)
    K.turnHollow(cup, m.porcelain, [[0, 0], [0.022, 0], [0.024, 0.004], [0.036, 0.03], [0.04, 0.06], [0.041, 0.064]],
        [[0.038, 0.064], [0.037, 0.06], [0.033, 0.03], [0.02, 0.008], [0, 0.008]], 0, 0, 0, 28).name = f"{cupName}.body"
    handle = K.ring(cup, m.porcelain, 0.052, 0.034, 0, 0.016, 0.0035, 18)
    handle.rotation.set(0, 0, 0)
    handle.name = f"{cupName}.handle"
    K.cylOn(cup, m.coffee, 0, 0.05, 0, 0.0335, 0.002, 20).name = f"{cupName}.coffee"

    grip = gripAnchor(K, cup, f"{cupName}.grip", 0.058, 0.046, 0, "cup_cradle")
    steam = K.anchor(cup, f"{cupName}.steam", 0, 0.07, 0)
    rim = K.anchor(cup, f"{cupName}.rim", 0, 0.064, 0.039)
    tagProp(cup, merge(Obj(id=cupName, key=True, stackParentId=name, stackKind="nested"), bodySpec(cup,
        PROP_VARIANTS["vessel.coffee_cup"])))
    tagAnchors(cup, Obj(grips=Obj(node=grip, y=[0, 1, 0], z=[1, 0, 0], radius=0.01, length=0.03, hands=1,
        role="operate", handPose="cup_cradle"), vessel=Obj(at=[0, 0.064, 0], y=[0, 1, 0], z=[0, 0, 1], radius=0.038,
        depth=0.056, profile=[[0.02, -0.056], [0.033, -0.034], [0.037, -0.004], [0.038, 0]])))
    expose(cup, Obj(), Obj(grip=grip, steam=steam, rim=rim), Obj(rimY=0.064, rimRadius=0.041, bodyRadius=0.038,
        restY=well))
    tagProp(g, merge(Obj(id=name, stackTop=Obj(y=well, radius=0.035, kind="nested")), bodySpec(g,
        PROP_VARIANTS["vessel.saucer"])))
    return expose(g, Obj(), Obj(cup=cup, grip=grip, steam=steam), Obj(cupId=cupName))

# Fore-edge hold: palm on the edge opposite the spine, gripping along its height.
def bookGrip(w=undefined, t=undefined, d=undefined):
    return Obj(at=[w / 2, t / 2, 0], y=[0, 0, 1], z=[1, 0, 0], radius=t / 2, length=d, hands=1, role="support",
        handPose="book_hold")

def bookBody(K=undefined, g=undefined, name=undefined, material=undefined, w=undefined, t=undefined, d=undefined):
    board = 0.003
    K.boxOn(g, material, 0, 0, 0, w, board, d).name = f"{text(name)}.boardLower"
    K.boxOn(g, material, 0, t - board, 0, w, board, d).name = f"{text(name)}.boardUpper"
    K.boxOn(g, material, -w / 2 + 0.002, board, 0, 0.004, t - 2 * board, d).name = f"{text(name)}.spine"
    K.boxOn(g, K.m.pages, 0.0005, board, 0, w - 0.011, t - 2 * board, d - 0.008).name = f"{text(name)}.pages"

def createBookStack(K, parent, opts=undefined, *_):
    """Staggered stack of closed books with declared per-book stack relationships and anti-coplanar yaws."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "BookStack", opts)
    name, g, m = src.name, src.g, src.m
    count = opts.count
    if count is undefined:
        count = 3
    sizes = [[0.24, 0.036, 0.17], [0.21, 0.03, 0.15], [0.18, 0.026, 0.125], [0.16, 0.022, 0.11]]
    cloth = [m.bookOxblood, m.bookSlate, m.bookOlive, m.leather]
    yaws = [0, 0.122, -0.105, 0.14]
    shifts = [[0, 0], [0.008, -0.006], [-0.006, 0.008], [0.004, 0.004]]
    def rect(w, d, *_):
        return Obj(minX=-w / 2, maxX=w / 2, minZ=-d / 2, maxZ=d / 2)
    books = [g]
    y = sizes[0][1]
    below = name

    for i in irange(1, min(count, len(sizes))):
        w, t, d = take(sizes[i], 3)
        id = f"{text(name)}.book.{i}"
        b = K.anchor(g, id, shifts[i][0], y, shifts[i][1])
        b.rotation.y = yaws[i]
        bookBody(K, b, id, cloth[i], w, t, d)
        tagProp(b, merge(Obj(id=id, stackParentId=below, stackKind="book", stackTop=Obj(y=t, rect=rect(w, d),
            kind="book")), bodySpec(b, PROP_VARIANTS["book.cloth_octavo"])))
        tagAnchors(b, Obj(grips=bookGrip(w, t, d)))
        books.append(b)
        below = id
        y += t
    bookBody(K, g, name, cloth[0], *sizes[0])
    tagProp(g, merge(Obj(id=name, key=bool(opts.key), stackTop=Obj(y=sizes[0][1], rect=rect(sizes[0][0], sizes[0][2]),
        kind="book")), bodySpec(g, PROP_VARIANTS["book.cloth_octavo"])))
    tagAnchors(g, Obj(grips=bookGrip(*sizes[0])))
    return expose(g, Obj(), Obj(top=books[len(books) - 1]), Obj(height=y, books=len(books)))

def createBookRow(K=undefined, parent=undefined, opts=undefined, *_):
    """Upright shelf row of books with deterministic volume widths, heights, and depths."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "BookRow", opts)
    name, g, m = src.name, src.g, src.m
    count, maxHeight = fields(opts, count=7, maxHeight=0.27)
    cloth = [m.bookOxblood, m.bookSlate, m.bookOlive, m.leather, m.walnut]
    specs = []
    total = 0

    for i in irange(count):
        t = 0.024 + 0.022 * hash01(name, i * 3 + 1)
        specs.append(Obj(t=t, h=min(maxHeight, 0.19 + 0.075 * hash01(name, i * 3 + 2)), d=0.145 + 0.03 * hash01(name,
            i * 3 + 3)))
        total += t

    x = -total / 2
    for i, b in enumerate(specs):
        cx = x + b.t / 2
        z = -0.0875 + b.d / 2
        K.boxOn(g, cloth[rem(i, len(cloth))], cx, 0, z, b.t - 0.0012, b.h, b.d).name = f"{text(name)}.volume"
        K.boxOn(g, m.gold, cx, b.h * 0.72, z + b.d / 2 + 0.0004, b.t - 0.008, 0.004,
            0.0012).name = f"{text(name)}.tooling"
        x += b.t

    tagProp(g, merge(Obj(id=name, shelfRow=opts.shelfRow or None), bodySpec(g, PROP_VARIANTS["book.shelf_row"])))
    return expose(g, Obj(), Obj(), Obj(width=total, depth=0.175))

def createClayTablet(K=undefined, parent=undefined, opts=undefined, *_):
    """Incised clay tablet."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "ClayTablet", opts)
    name, g, m = src.name, src.g, src.m
    K.roundedSlab(g, m.clay, 0, 0, 0, 0.13, 0.022, 0.095, 0.02).name = f"{text(name)}.slab"
    for i in range(5):
        row = K.boxOn(g, m.coal, (hash01(name, i) - 0.5) * 0.008, 0.022, -0.03 + i * 0.015, 0.088 + 0.012 * hash01(name,
            i + 9), 0.0012, 0.0035)
        row.name = f"{text(name)}.row"
    tagProp(g, merge(Obj(id=name, key=bool(opts.key)), bodySpec(g, PROP_VARIANTS["book.clay_tablet"])))
    return expose(g, Obj(), Obj(), Obj(thickness=0.0232))

def createPocketWatch(K, parent, opts=undefined, *_):
    """Open-faced gold pocket watch with chain. `setTime(hours)` sets the hands purely."""
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "PocketWatch", opts)
    name, g, m = src.name, src.g, src.m
    K.lathe(g, m.gold, [[0, 0], [0.022, 0], [0.026, 0.004], [0.026, 0.009], [0.023, 0.012], [0, 0.012]], 0, 0, 0,
        28).name = f"{text(name)}.case"
    K.cylOn(g, m.porcelain, 0, 0.012, 0, 0.0215, 0.0012, 28).name = f"{text(name)}.dial"
    for i in range(12):
        a = i * tau / 12
        K.boxOn(g, m.ink2, math.sin(a) * 0.018, 0.0132, -math.cos(a) * 0.018, 0.001, 0.0004, 0.003).rotation.y = -a
    hour = K.dynamic(g, f"{text(name)}.hour", 0, 0.0138, 0)
    minute = K.dynamic(g, f"{text(name)}.minute", 0, 0.0146, 0)
    K.boxOn(hour, m.ink2, 0, 0, -0.0055, 0.0018, 0.0006, 0.011).name = f"{text(name)}.hourHand"
    K.boxOn(minute, m.ink2, 0, 0, -0.008, 0.0012, 0.0006, 0.016).name = f"{text(name)}.minuteHand"
    crown = K.cyl(g, m.gold, 0, 0.006, -0.03, 0.004, 0.008, 10)
    crown.rotation.x = pi / 2
    K.ring(g, m.gold, 0, 0.006, -0.041, 0.007, 0.0014, 16).name = f"{text(name)}.bow"
    K.pipe(g, m.gold, [[0, 0.0016, -0.048], [0.02, 0.0016, -0.07], [0.05, 0.0016, -0.06], [0.07, 0.0016, -0.085]],
        0.0013, 6).name = f"{text(name)}.chain"

    def setTime(hours, *_):
        hour.rotation.y = -tau * (hours / 12)
        minute.rotation.y = -tau * (hours - math.floor(hours))

    setTime(default(opts.hours, 10.17))
    tagProp(g, merge(Obj(id=name, key=bool(opts.key)), bodySpec(g, PROP_VARIANTS["device.pocket_watch"])))
    return expose(g, Obj(setTime=setTime), Obj(hour=hour, minute=minute), Obj())

PROP_CATALOG = freeze_data(Obj(createBankerLamp=createBankerLamp, createTallowCandle=createTallowCandle,
    createVictorianGasLamp=createVictorianGasLamp, createEmberLantern=createEmberLantern,
    createManuscriptFolio=createManuscriptFolio, createFountainPen=createFountainPen, createTypewriter=createTypewriter,
    createCoffeeCupAndSaucer=createCoffeeCupAndSaucer, createBookStack=createBookStack, createBookRow=createBookRow,
    createClayTablet=createClayTablet, createPocketWatch=createPocketWatch))

# Variant rows of the prop factories. Flames, ink strokes and drinks have no body.
PROP_VARIANTS = defineVariants([designRow(Obj(id="lamp.banker", family="lamp", form="table",
    label="Brass banker's lamp", factory="createBankerLamp", anchors=["handle"], eraStart=1909, eraEnd=None,
    culture=["american"], style="bankers", size=[0.288, 0.176, 0.36], kg=6, materials=["brass", "sodaGlass"],
    body=Obj(mesh=Obj(shade=Obj(mode="shell", thickness=0.004))))), designRow(Obj(id="lamp.chamberstick", family="lamp",
    form="table", label="Tallow candle in a chamberstick", factory="createTallowCandle", anchors=["ember", "grips"],
    eraStart=1600, eraEnd=1900, culture=["european"], style="chamberstick", size=[0.152, 0.124, 0.183],
    range=Obj(w=[0.14, 0.16], d=[0.11, 0.13], h=[0.08, 0.34]), kg=1.15, materials=["brass", "tallow"],
    body=Obj(mesh=Obj(candle=Obj(material="tallow"), wick=Obj(mode="skip"), flameBody=Obj(mode="skip"))))),
    designRow(Obj(id="lamp.gas_standard", family="lamp", form="floor", label="Standing gas lamp",
    factory="createVictorianGasLamp", eraStart=1885, eraEnd=1915, culture=["british"], style="victorian", size=[0.32,
    0.28, 2.11], kg=35, materials=["castIron", "sodaGlass"], body=Obj(mesh=Obj(post=Obj(mode="shell", thickness=0.008),
    tray=Obj(mode="shell", thickness=0.004), roof=Obj(mode="shell", thickness=0.003), mantle=Obj(mode="skip"))))),
    designRow(Obj(id="lamp.gas_bracket", family="lamp", form="wall", label="Wall-bracket gas lamp",
    factory="createVictorianGasLamp", options=Obj(mount="bracket"), eraStart=1885, eraEnd=1915, culture=["british"],
    style="victorian", size=[0.24, 0.38, 0.59], kg=7, materials=["castIron", "sodaGlass"],
    body=Obj(mesh=Obj(tray=Obj(mode="shell", thickness=0.004), roof=Obj(mode="shell", thickness=0.003),
    mantle=Obj(mode="skip"))))), designRow(Obj(id="lamp.ember_lantern", family="lamp", form="hand",
    label="Hand lantern with an ember", factory="createEmberLantern", eraStart=1700, eraEnd=1900, culture=["european"],
    style="glazed_box", size=[0.132, 0.132, 0.355], kg=1.7, materials=["bronze", "sodaGlass", "castIron", "charcoal"],
    body=Obj(mesh=Obj(base=Obj(mode="shell", thickness=0.0015), cap=Obj(mode="shell", thickness=0.0012),
    ember=Obj(material="charcoal"))))), designRow(Obj(id="book.manuscript_folio", family="book", form="open",
    label="Open leather folio", factory="createManuscriptFolio", eraStart=1600, eraEnd=None, culture=["european"],
    style="folio", size=[0.46, 0.32, 0.014], kg=1.6, materials=["leather", "paper", "linen"],
    body=Obj(mesh=Obj(gutter=Obj(material="linen"), ink=Obj(mode="skip"))))), designRow(Obj(id="device.fountain_pen",
    family="device", form="pen", label="Fountain pen", factory="createFountainPen", anchors=["grips"], eraStart=1884,
    eraEnd=None, culture=["american", "european"], style="capless", size=[0.138, 0.012, 0.012], kg=0.012,
    materials=["ebonite", "brass"], body=Obj(mesh=Obj(section=Obj(material="ebonite", fill=0.6),
    barrel=Obj(material="ebonite", fill=0.6), end=Obj(material="ebonite", fill=0.6), band=Obj(fill=0.1))))),
    designRow(Obj(id="device.typewriter", family="device", form="desktop", label="Desk typewriter",
    factory="createTypewriter", anchors=["keyPlane"], eraStart=1895, eraEnd=1960, culture=["american", "european"],
    style="frontstrike", size=[0.358, 0.3, 0.329], kg=9.5, materials=["castIron", "steel", "bakelite", "rubber",
    "brass", "paper"], body=Obj(mesh=Obj(body=Obj(fill=0.13), housing=Obj(fill=0.15), foot=Obj(material="rubber"),
    platen=Obj(material="rubber"), key=Obj(material="bakelite"), spaceBar=Obj(material="bakelite"))))),
    designRow(Obj(id="vessel.coffee_cup", family="vessel", form="cup", label="Porcelain coffee cup",
    factory="createCoffeeCupAndSaucer", anchors=["vessel", "grips"], eraStart=1750, eraEnd=None, culture=["european"],
    style="handled", size=[0.113, 0.082, 0.064], kg=0.14, materials=["porcelain"],
    body=Obj(mesh=Obj(coffee=Obj(mode="skip"))))), designRow(Obj(id="vessel.saucer", family="vessel", form="cup",
    label="Porcelain saucer", factory="createCoffeeCupAndSaucer", anchors=[], eraStart=1750, eraEnd=None,
    culture=["european"], style="plain", size=[0.152, 0.152, 0.016], kg=0.235, materials=["porcelain"])),
    designRow(Obj(id="book.cloth_octavo", family="book", form="codex", label="Cloth-bound volume lying flat",
    factory="createBookStack", eraStart=1830, eraEnd=None, culture=["european"], style="cloth_case", size=[0.24, 0.17,
    0.036], range=Obj(w=[0.15, 0.25], d=[0.1, 0.18], h=[0.02, 0.04]), kg=1.08, materials=["cardboard", "paper"])),
    designRow(Obj(id="book.shelf_row", family="book", form="row", label="Shelf row of bound volumes",
    factory="createBookRow", eraStart=1830, eraEnd=None, culture=["european"], style="mixed_binding", size=[0.24, 0.175,
    0.25], range=Obj(w=[0.03, 1.4], d=[0.14, 0.19], h=[0.18, 0.3]), kg=6.6, materials=["paper", "cardboard", "leather"],
    body=Obj(mesh=Obj(volume=Obj(density=760), tooling=Obj(fill=0.1))))), designRow(Obj(id="book.clay_tablet",
    family="book", form="tablet", label="Incised clay tablet", factory="createClayTablet", anchors=[], eraStart=-2100,
    eraEnd=75, culture=["mesopotamian"], style="cuneiform", size=[0.13, 0.095, 0.023], kg=0.5, materials=["clay"],
    body=Obj(mesh=Obj(row=Obj(mode="skip"))))), designRow(Obj(id="device.pocket_watch", family="device", form="pocket",
    label="Open-faced pocket watch", factory="createPocketWatch", eraStart=1750, eraEnd=1930, culture=["european"],
    style="open_face", size=[0.097, 0.112, 0.015], kg=0.18, materials=["brass", "porcelain"],
    body=Obj(mesh=Obj(case=Obj(fill=0.35)), material=Obj(ink2=Obj(mode="skip")))))])
